import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { fleetSnapshotSchema } from "@relay/protocol/fleet";
import { privateConfig } from "@relay/qa-lab";
import { fingerprint, rehearsalTarget } from "../src/fleet-plan.js";
import { exportHost } from "../src/host-client.js";
import { readCredentials } from "../src/host-config.js";
import { hostClient, type HostCall, type HostRequest } from "../src/host-http.js";
import { hostName, isHash, type HostSnapshot } from "../src/host-model.js";
import { auditWindows, waitForHost } from "../src/host-schedule.js";
import { readSuite } from "../src/suite.js";

const usage = `pnpm e2e:host:ci gate --config OPERATOR --job ID --digest PLAN_SHA256 --out NEW_DIR [--wait-minutes 0..240]
pnpm e2e:host:ci audit --config VIEWER --name SUITE_ID --suite SUITE.json [--windows 1..56]
Both accept --web HTTPS_ORIGIN, --github and --notify PRIVATE_WEBHOOK.json.
Exit 0 passed, 1 verified failure, 2 setup or verification error, 3 incomplete.`;

type Run = { mode: "gate"; id: string; digest: string; out: string; minutes: number };
type Health = { mode: "audit"; id: string; suite: string; windows: number };
type Options = {
  config: string;
  web?: string;
  github: boolean;
  notify?: string;
  check: Run | Health;
};
type Result = {
  status: "passed" | "failed" | "incomplete" | "error";
  detail: string;
  focus?: string;
  windows?: { jobId: string; tests: number; status: string }[];
};
type Bulletin = {
  version: 1;
  mode: Run["mode"] | Health["mode"];
  label: string;
  status: Result["status"];
  detail: string;
  link?: string;
};

function required(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw Error();
  return value;
}
function integer(value: unknown, min: number, max: number) {
  const raw = required(value);
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw) || Number(raw) < min || Number(raw) > max) throw Error();
  return Number(raw);
}
function httpsAddress(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || /[\s\\]/u.test(raw))
    throw Error();
  return url;
}
export function options([mode, ...args]: string[]): Options {
  const common = ["config", "web", "notify"];
  if (mode !== "gate" && mode !== "audit") throw Error();
  const flags =
    mode === "gate" ? ["job", "digest", "out", "wait-minutes"] : ["name", "suite", "windows"];
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      ...Object.fromEntries(
        [...common, ...flags].map((name) => [name, { type: "string" as const }]),
      ),
      github: { type: "boolean" },
    } as Record<string, { type: "string" | "boolean" }>,
  });
  const names = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  if (names.length !== new Set(names).size) throw Error();
  const id = required(values[mode === "gate" ? "job" : "name"]);
  if (!hostName(id)) throw Error();
  const web = values.web === undefined ? undefined : required(values.web);
  if (web && httpsAddress(web).origin !== web) throw Error();
  const config = resolve(required(values.config));
  const notify = values.notify === undefined ? undefined : resolve(required(values.notify));
  const github = values.github === true;
  if (mode === "gate") {
    const digest = required(values.digest);
    if (!isHash(digest)) throw Error();
    return {
      config,
      web,
      notify,
      github,
      check: {
        mode,
        id,
        digest,
        out: resolve(required(values.out)),
        minutes: integer(values["wait-minutes"] ?? "0", 0, 240),
      },
    };
  }
  return {
    config,
    web,
    notify,
    github,
    check: {
      mode,
      id,
      suite: resolve(required(values.suite)),
      windows: integer(values.windows ?? "8", 1, 56),
    },
  };
}

// Match the exact reviewed plan before retrieving private evidence. Reject
// malformed status data before any coordinator field could reach a CI runner.
function guarded(call: HostCall, check: Run | Health): HostCall {
  return async <T>(request: HostRequest, signal?: AbortSignal) => {
    const result = await call<T>(request, signal);
    if (request.action === "status") {
      const { access, ...rest } = result as { access?: unknown };
      const snapshot = fleetSnapshotSchema.parse(rest);
      if (access !== "operator" && (check.mode === "gate" || access !== "viewer")) throw Error();
      if (request.jobId && (snapshot.jobs.length !== 1 || snapshot.jobs[0]!.id !== request.jobId))
        throw Error();
      if (
        check.mode === "gate" &&
        (snapshot.jobs[0]?.digest !== check.digest || snapshot.jobs[0]?.target === rehearsalTarget)
      )
        throw Error();
      for (const job of snapshot.jobs) {
        if (
          job.tests !== job.shards.reduce((sum, s) => sum + s.tests, 0) ||
          job.shards.some(
            (s, i) => s.index !== i + 1 || (job.status === "passed" && s.state !== "passed"),
          )
        )
          throw Error();
      }
    } else if (request.action === "manifest") {
      const manifest = result as { job: { id: string; digest: string }; plan: { target: string } };
      if (
        check.mode !== "gate" ||
        manifest.job.id !== check.id ||
        manifest.plan.target === rehearsalTarget ||
        manifest.job.digest !== check.digest
      )
        throw Error();
    } else if (request.action !== "evidence" || check.mode !== "gate") throw Error();
    return result;
  };
}

export async function verify(raw: HostCall, check: Run | Health): Promise<Result> {
  const call = guarded(raw, check);
  if (check.mode === "audit") {
    const suite = await readSuite(check.suite);
    const { windows } = await auditWindows(call, check.id, suite, check.windows);
    const failed = windows.filter((w) => w.status === "failed");
    const incomplete = windows.filter((w) => w.status !== "failed" && w.status !== "passed");
    const issue = incomplete[0] ?? failed[0];
    const detail =
      windows.length +
      " closed windows, " +
      (windows.length - failed.length - incomplete.length) +
      " passed, " +
      failed.length +
      " failed, " +
      incomplete.length +
      " missing or incomplete." +
      (issue ? " Check " + issue.jobId + " (" + issue.status + ")." : "");
    return {
      status: incomplete.length ? "incomplete" : failed.length ? "failed" : "passed",
      detail,
      focus: issue?.status === "missing" ? undefined : issue?.jobId,
      windows: windows.map(({ jobId, status, tests }) => ({ jobId, status, tests })),
    };
  }
  if (check.minutes > 0) {
    const deadline = AbortSignal.timeout(check.minutes * 60000);
    try {
      await waitForHost(call, check.id, deadline);
    } catch (error) {
      if (!deadline.aborted) throw error;
      return {
        status: "incomplete",
        detail: "Timed out waiting for the run. Check worker health and pending batches.",
        focus: check.id,
      };
    }
  } else {
    const job = (await call<HostSnapshot>({ action: "status", jobId: check.id })).jobs[0]!;
    if (job.status === "queued" || job.status === "running")
      return {
        status: "incomplete",
        detail: "The run is still active. Wait for completion before gating a release.",
        focus: check.id,
      };
  }
  const release = await exportHost(call, check.id, check.out);
  if (release.planDigest !== check.digest) throw Error();
  const status =
    release.status === "passed" ? "passed" : release.status === "failed" ? "failed" : "incomplete";
  if (
    status === "passed" &&
    (release.completedCases !== release.tests || release.uncleanCases !== 0)
  )
    throw Error();
  return {
    status,
    focus: check.id,
    detail:
      release.completedCases +
      " of " +
      release.tests +
      (release.tests === 1 ? " test reported, " : " tests reported, ") +
      release.uncleanCases +
      (release.uncleanCases === 1 ? " needs review." : " need review.") +
      (status === "incomplete"
        ? " Check worker holds and missing evidence."
        : status === "failed"
          ? " Review investigations before releasing."
          : ""),
  };
}

function bulletin({ web, check }: Options, result: Result): Bulletin {
  const link = web
    ? web + "/fleet?view=runs" + (result.focus ? "&item=" + encodeURIComponent(result.focus) : "")
    : undefined;
  return {
    version: 1,
    mode: check.mode,
    label: check.id,
    status: result.status,
    detail: result.detail,
    link,
  };
}
function title(message: Bulletin) {
  return "Relay Fleet " + message.mode + " · " + message.label + " · " + message.status;
}
async function githubSummary(message: Bulletin, windows: Result["windows"]) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (process.env.GITHUB_ACTIONS !== "true" || !path || !isAbsolute(path)) throw Error();
  const file = await open(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  );
  try {
    if (!(await file.stat()).isFile()) throw Error();
    const rows = windows
      ? "| Closed window | Tests | Result |\n| --- | ---: | --- |\n" +
        windows.map((w) => "| " + w.jobId + " | " + w.tests + " | " + w.status + " |").join("\n") +
        "\n\n"
      : "";
    await file.writeFile(
      "### " +
        title(message) +
        "\n\n" +
        message.detail +
        "\n\n" +
        rows +
        (message.link ? "[Open Fleet](" + message.link + ")\n" : ""),
    );
  } finally {
    await file.close();
  }
  if (message.status !== "passed")
    console.log("::error title=Relay Fleet::" + title(message) + ". " + message.detail);
}

// Delivery is explicit and independent of the result. Never forward private
// evidence, a provider error body, coordinator credentials or request headers.
async function notify(path: string, message: Bulletin, transport: typeof fetch) {
  const data = await privateConfig(path);
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !["url", "format", "token"].includes(k))
  )
    throw Error();
  const { url, format, token } = data as Record<string, unknown>;
  const endpoint = httpsAddress(required(url));
  if (format !== "json" && format !== "text") throw Error();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "idempotency-key": fingerprint(message),
  };
  if (token !== undefined) {
    const bearer = required(token);
    if (!/^[a-zA-Z0-9._~+/-]{1,4096}={0,2}$/.test(bearer)) throw Error();
    headers.authorization = "Bearer " + bearer;
  }
  const payload =
    format === "json"
      ? message
      : { text: [title(message), message.detail, message.link].filter(Boolean).join("\n") };
  const response = await transport(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
    credentials: "omit",
  });
  await response.body?.cancel();
  if (!response.ok) throw Error();
}

export async function publish(args: Options, result: Result, transport: typeof fetch = fetch) {
  const message = bulletin(args, result);
  let summary = "off",
    notification = "off";
  if (args.github) {
    try {
      await githubSummary(message, result.windows);
      summary = "written";
    } catch {
      summary = "failed";
    }
  }
  if (args.notify && result.status !== "passed") {
    try {
      await notify(args.notify, message, transport);
      notification = "sent";
    } catch {
      notification = "failed";
    }
  }
  const code = ({ passed: 0, failed: 1, error: 2, incomplete: 3 } as const)[message.status];
  return {
    message,
    windows: result.windows,
    summary,
    notification,
    code: summary === "failed" || notification === "failed" ? 2 : code,
  };
}
async function main() {
  if (process.argv.length === 3 && process.argv[2] === "--help") return console.log(usage);
  const args = options(process.argv.slice(2));
  let result: Result;
  try {
    result = await verify(hostClient(await readCredentials(args.config)), args.check);
  } catch {
    result = {
      status: "error",
      detail:
        "Verification failed. Check credentials, plan digest, coordinator availability, retention and output directory.",
      focus: args.check.mode === "gate" ? args.check.id : undefined,
    };
  }
  const outcome = await publish(args, result);
  console.log(JSON.stringify(outcome));
  process.exitCode = outcome.code;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(() => {
    console.error(usage);
    process.exitCode = 2;
  });
