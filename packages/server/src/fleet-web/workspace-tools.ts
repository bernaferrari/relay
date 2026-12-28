import { constants } from "node:fs";
import { open, realpath, lstat } from "node:fs/promises";
import { join, isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  changeSchema,
  inviteSchema,
  fleetFocusSchema,
  inspectionSchema,
  type FleetMedia,
  type FleetFocus,
} from "@relay/protocol/fleet";
import { connection } from "../e2e/fleet-service.js";
import { HttpError } from "../http-error.js";
import type { Audit, WebConfig } from "./access.js";

type Tools = {
  req: IncomingMessage;
  res: ServerResponse;
  config: WebConfig;
  url: URL;
  user: { id: string; provider: string; permissions: readonly string[] };
  audit: Audit;
  refresh: () => void;
  requireSession?: () => void;
};
export function validateWorkspaceTools(config: WebConfig) {
  const dir = config.mediaRoot;
  if (dir !== undefined && (typeof dir !== "string" || !isAbsolute(dir) || resolve(dir) === "/"))
    throw Error("Use an absolute path to the private evidence directory.");
}

function result(res: ServerResponse, output: unknown) {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(output));
  return true;
}
const bad = () => new HttpError(400, "Invalid Fleet request.");
const denied = () => new HttpError(403, "This action is unavailable for this account.");
const unavailable = () => new HttpError(404, "No published evidence for this selection.");
const mismatch = () => new HttpError(409, "The selection changed. Refresh Fleet and try again.");

async function inspect(config: WebConfig, focus: FleetFocus) {
  const c = await connection(config);
  if (c?.mode !== "operator") throw denied();
  const job = c.snapshot.jobs.find((j) => j.id === focus.jobId && j.digest === focus.digest);
  const batch = job?.shards.find((s) => s.index === focus.index);
  if (!batch || job?.prunedAt !== undefined || !["passed", "failed"].includes(batch.state))
    throw mismatch();
  const data = inspectionSchema.safeParse(await c.send({ action: "inspect", focus }));
  if (
    !data.success ||
    Object.entries(focus).some(([key, value]) => data.data.focus[key as keyof FleetFocus] !== value)
  )
    throw mismatch();
  return data.data;
}
const mediaFile = (root: string, digest: string, report: string, file: FleetMedia) =>
  join(root, digest + "-" + report + "-" + file.hash);
async function privateRoot(path: string) {
  const dir = await realpath(path);
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.mode & 0o077 || (process.getuid && stat.uid !== process.getuid()))
    throw unavailable();
  return dir;
}
async function verifiedMedia(path: string, media: FleetMedia) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    const max =
      media.type === "text/plain" ? 262144 : media.type.startsWith("image/") ? 8388608 : 67108864;
    if (!info.isFile() || info.size < 1 || info.size > max || info.mode & 0o077 || info.nlink !== 1)
      throw unavailable();
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await fd.read(bytes, offset, info.size - offset, offset);
      if (!bytesRead) throw unavailable();
      offset += bytesRead;
    }
    if (createHash("sha256").update(bytes).digest("hex") !== media.hash) throw unavailable();
    return bytes;
  } finally {
    await fd.close();
  }
}
function sendMedia(req: IncomingMessage, res: ServerResponse, file: FleetMedia, bytes: Buffer) {
  const range = req.headers.range;
  let start = 0,
    end = bytes.length - 1;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    start = m?.[1] ? Number(m[1]) : Math.max(0, bytes.length - Number(m?.[2]));
    if (m?.[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (!m || !(m[1] || m[2]) || !Number.isSafeInteger(start) || start > end) {
      res.writeHead(416, { "Content-Range": "bytes */" + bytes.length });
      res.end();
      return true;
    }
    res.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + bytes.length);
  }
  res.writeHead(range ? 206 : 200, {
    "Content-Type": file.type,
    "Content-Length": end - start + 1,
  });
  res.end(bytes.subarray(start, end + 1));
  return true;
}
async function workerChange({ req, config, user, res, refresh, audit, requireSession }: Tools) {
  if (!user.permissions.includes("configure") || config.access !== "operator") throw denied();
  if (
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
    req.headers["content-encoding"]
  )
    throw bad();
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 2048) throw bad();
    parts.push(part);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.concat(parts).toString());
  } catch {
    throw bad();
  }
  const parsed = changeSchema.safeParse(raw);
  if (!parsed.success) throw bad();
  const change = parsed.data;
  const log = {
    actor: user.id,
    provider: user.provider,
    action: change.action,
    resource: change.worker,
  };
  try {
    const c = await connection(config);
    if (c?.mode !== "operator") throw denied();
    const worker = c.snapshot.workers.find((w) => w.id === change.worker);
    if (
      !worker ||
      worker.jobId ||
      worker.quarantined ||
      !worker.draining ||
      worker.online ||
      worker.controlRevision !== change.revision
    )
      throw mismatch();
    requireSession?.();
    const reply = await c.send(change);
    const output =
      change.action === "invite"
        ? inviteSchema.parse(reply)
        : reply.ok === true
          ? { ok: true }
          : undefined;
    if (!output) throw mismatch();
    audit({ ...log, outcome: "allowed" });
    refresh();
    return result(res, output);
  } catch (error) {
    audit({ ...log, outcome: "failed" });
    throw error;
  }
}
export async function workspaceTools(context: Tools) {
  const { req, res, config, url, user, audit } = context;
  if (req.method === "POST" && url.pathname === "/api/workers" && !url.search)
    return workerChange(context);
  if (req.method !== "GET" || !["/api/inspect", "/api/media"].includes(url.pathname)) return false;
  if (!user.permissions.includes("investigate")) throw denied();
  const { asset, ...query } = Object.fromEntries(url.searchParams);
  if (
    !/^[1-9]\d{0,2}$/.test(query.index ?? "") ||
    new Set(url.searchParams.keys()).size !== url.searchParams.size
  )
    throw bad();
  const input = fleetFocusSchema.safeParse({ ...query, index: Number(query.index) });
  if (!input.success) throw bad();
  const media = url.pathname === "/api/media";
  const permitted = user.permissions.includes("media") && config.mediaRoot;
  if (media && !permitted) throw denied();
  if (media ? !asset || !/^[a-f0-9]{64}$/.test(asset) : asset !== undefined) throw bad();
  const info = await inspect(config, input.data);
  context.requireSession?.();
  const root = permitted ? await privateRoot(permitted).catch(() => undefined) : undefined;
  if (!media) {
    const available: FleetMedia[] = [];
    if (root)
      for (const file of info.media) {
        const stat = await lstat(mediaFile(root, input.data.digest, info.reportHash, file)).catch(
          () => undefined,
        );
        if (stat?.isFile()) available.push(file);
      }
    context.requireSession?.();
    return result(res, { ...info, media: available });
  }
  const file = info.media.find((f) => f.hash === asset);
  if (!root || !file) throw unavailable();
  const bytes = await verifiedMedia(
    mediaFile(root, input.data.digest, info.reportHash, file),
    file,
  ).catch(() => {
    throw unavailable();
  });
  context.requireSession?.();
  audit({
    action: "media",
    outcome: "allowed",
    actor: user.id,
    provider: user.provider,
    jobId: input.data.jobId,
    resource: input.data.caseHash,
  });
  return sendMedia(req, res, file, bytes);
}
