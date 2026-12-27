import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { AgentError } from "e2e";
import { approveBrowserSignIn, type TestAccountSession } from "./browser-sign-in.js";

// The reviewed recording contains no link or secret. Each logged-in worker has
// its own private session and receives one live link in memory, never on disk.
interface DesktopApproval {
  origin: string;
  approveButton: string;
  confirmationText: string;
  timeoutMs?: number;
}

const maxBytes = 16_384;
const blocked = (message: string) =>
  new AgentError("AUTH_CREDENTIAL_UNAVAILABLE", message, { blocked: true });

function approvalOrigin(link: string) {
  const url = URL.parse(link);
  if (
    !url ||
    Buffer.byteLength(link) > maxBytes ||
    /[\p{Cc}\p{Z}]/u.test(link) ||
    url.username ||
    url.password ||
    !(url.protocol === "https:" || (url.hostname === "127.0.0.1" && url.protocol === "http:"))
  )
    return undefined;
  return url.origin;
}

async function privatePaths() {
  const directory = process.env.RELAY_BROWSER_HOME ?? join(homedir(), ".relay", "browser-sign-in");
  const stat = await lstat(directory).catch(() => undefined);
  const socket = join(directory, "approval.sock");
  if (
    !isAbsolute(directory) ||
    !stat?.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    Buffer.byteLength(socket) >= 104
  )
    throw blocked("Set up a private browser sign-in directory for this worker (mode 0700).");
  return { socket, session: join(directory, "session.json") };
}

async function account(path: string, origin: string): Promise<TestAccountSession> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.nlink !== 1 ||
        stat.mode & 0o077 ||
        stat.size > maxBytes
      )
        throw Error();
      const data = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await file.read(data);
      if (bytesRead !== stat.size) throw Error();
      const value = JSON.parse(data.toString("utf8", 0, bytesRead));
      if (
        value?.origin === origin &&
        typeof value.name === "string" &&
        typeof value.value === "string"
      )
        return value;
    } finally {
      await file.close();
    }
  } catch {
    // Filesystem and JSON errors can contain a credential or a path.
  }
  throw blocked("Provide an owner-only session.json for this exact sign-in origin.");
}

// The first connection consumes the only opportunity to approve this attempt.
// Never remove or replace another receiver's socket, even after a hard kill.
async function receive(path: string, origin: string, timeout: number) {
  let peer: Socket | undefined;
  const server = createServer();
  let deadline: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () =>
        reject(blocked("The browser link was interrupted or outside the approved origin."));
      deadline = setTimeout(
        () =>
          reject(
            blocked("The browser handoff expired. Supply a fresh link while this step is waiting."),
          ),
        timeout,
      );
      server.on("error", () =>
        reject(blocked("This worker's browser handoff socket is busy or unavailable.")),
      );
      server.on("connection", (socket) => {
        if (peer) return socket.destroy();
        peer = socket;
        socket.on("error", fail);
        socket.on("close", fail);
        socket.write(origin + "\n");
        let input = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
          input += chunk;
          if (Buffer.byteLength(input) > maxBytes + 1) return fail();
          if (!input.includes("\n")) return;
          const link = input.slice(0, -1);
          if (!input.endsWith("\n") || approvalOrigin(link) !== origin) return fail();
          socket.removeAllListeners("data");
          socket.end("received\n", () => resolve(link));
        });
      });
      server.listen(path);
    });
  } finally {
    clearTimeout(deadline);
    peer?.destroy();
    if (server.listening) server.close();
  }
}

/** Call from the same desktop test between Sign in and a visible account check. */
export async function approveDesktopSignIn(options: DesktopApproval) {
  const { origin, timeoutMs = 60_000, approveButton, confirmationText } = options;
  if (
    approvalOrigin(origin) !== origin ||
    !approveButton.trim() ||
    !confirmationText.trim() ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 300_000
  )
    throw Error(
      "Review the exact origin, approval button, confirmation and browser handoff timeout.",
    );
  const paths = await privatePaths();
  const session = await account(paths.session, origin);
  const handoffUrl = await receive(paths.socket, origin, timeoutMs);
  await approveBrowserSignIn({
    origin,
    handoffUrl,
    approveButton,
    confirmationText,
    session: () => session,
  });
}

/** The local bridge never sends a URL until the waiting test identifies the same origin. */
export async function sendDesktopSignInLink(link: string) {
  const origin = approvalOrigin(link);
  if (!origin) throw Error("Supply a single HTTPS approval link, or a loopback test URL.");
  const { socket } = await privatePaths();
  const peer = connect(socket);
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(Error("No matching browser handoff is waiting on this worker."));
      peer.setTimeout(5_000, fail);
      peer.on("error", fail);
      peer.on("close", fail);
      peer.setEncoding("utf8");
      let buffer = "";
      let sent = false;
      peer.on("data", (chunk) => {
        buffer += chunk;
        if (buffer.length > maxBytes) return fail();
        if (!buffer.includes("\n")) return;
        if (sent) {
          if (buffer !== "received\n") return fail();
          return resolve();
        }
        if (buffer !== origin + "\n") return fail();
        sent = true;
        buffer = "";
        peer.write(link + "\n");
      });
    });
  } finally {
    peer.destroy();
  }
}
