import { randomBytes, randomUUID } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { privateConfig } from "@relay/qa-lab";
import { hostClient, type HostCall } from "./host-http.js";
import { readCredentials, validateCredentials } from "./host-config.js";
import { ensureHost, hostName } from "./host-model.js";
import { sha } from "./fleet-plan.js";

export async function enroll(url: string, worker: string, code: string, out: string) {
  ensureHost(
    hostName(worker) && isAbsolute(out) && /^[\w-]{43}$/.test(code),
    "Check the coordinator, worker ID, code and absolute output path.",
  );
  const token = randomBytes(32).toString("base64url");
  const auth = validateCredentials({ url, token: code });
  // Persist before rotation. A lost reply must never destroy the new worker
  // credential or trigger a second enrollment automatically.
  const fd = await open(out, "wx", 0o600);
  try {
    await fd.writeFile(JSON.stringify({ url: auth.url, token }) + "\n");
    await fd.sync();
  } finally {
    await fd.close();
  }
  const reply = await hostClient(auth)<{ ok: boolean }>({
    action: "pair",
    worker,
    proof: sha(token),
  });
  ensureHost(reply.ok === true);
}

type Profile = {
  id: string;
  checkout: string;
  target: string;
  project: string;
  artifact: string;
  directory: string;
  isolation: "workspace" | "dedicated";
};
type Config = {
  credential: string;
  profiles: Profile[];
  initial: string;
  trust: "trusted-project";
};
export function agentConfig(value: unknown) {
  const data = value as Config;
  ensureHost(
    data?.trust === "trusted-project" &&
      typeof data.credential === "string" &&
      isAbsolute(data.credential) &&
      Array.isArray(data.profiles) &&
      data.profiles.length > 0 &&
      data.profiles.length <= 32,
  );
  const profiles = new Map<string, Profile>();
  for (const profile of data.profiles) {
    ensureHost(
      profile &&
        hostName(profile.id) &&
        !profiles.has(profile.id) &&
        typeof profile.target === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(profile.target) &&
        ["workspace", "dedicated"].includes(profile.isolation) &&
        [profile.checkout, profile.project, profile.artifact, profile.directory].every(
          (p) => typeof p === "string" && !p.includes("\0") && isAbsolute(p),
        ),
      "Check worker profile names and absolute paths.",
    );
    profiles.set(profile.id, profile);
  }
  ensureHost(profiles.has(data.initial), "Choose a locally approved initial profile.");
  return { profiles, initial: data.initial, credential: data.credential };
}
// Only the machine administrator supplies paths. Fleet can request a name,
// never a command, repository URL, environment variable or download.
export async function prepareProfile(profile: Profile, credential: string) {
  const checkout = await realpath(profile.checkout);
  const script = join(checkout, "packages/e2e/scripts/host.ts");
  ensureHost((await realpath(script)) === script && (await stat(script)).isFile());
  const artifact = await stat(profile.artifact);
  ensureHost(
    (await stat(profile.project)).isDirectory() && (artifact.isFile() || artifact.isDirectory()),
  );
  const loader = pathToFileURL(createRequire(script).resolve("tsx")).href;
  const args = [
    "--import",
    loader,
    script,
    "work",
    "--config",
    credential,
    "--target",
    profile.target,
    "--project",
    profile.project,
    "--artifact",
    profile.artifact,
    "--out",
    profile.directory,
    "--isolation",
    profile.isolation,
    "--trust-project",
    "--watch",
  ];
  return () => {
    const child = spawn(process.execPath, args, {
      cwd: checkout,
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        E2E_TELEMETRY_DISABLED: "1",
      },
    });
    const exited = new Promise<number>((done) => {
      child.once("close", (status) => done(status ?? 3));
      child.once("error", () => done(3));
    });
    return {
      exited,
      stop: () => {
        const stopped = child.kill("SIGTERM");
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 30000);
        timer.unref();
        void exited.then(() => clearTimeout(timer));
        return stopped;
      },
    };
  };
}

type Prepared = Awaited<ReturnType<typeof prepareProfile>>;
type State = { desired: string; paused: boolean; held: boolean; busy: boolean };
export async function supervise(
  config: ReturnType<typeof agentConfig>,
  call: HostCall,
  signal: AbortSignal,
  prepare = prepareProfile,
  waitMs = 5000,
) {
  const session = randomUUID();
  // The coordinator uses the first profile if preflight fails on the first
  // heartbeat. Never fall back to a different build based on array order.
  const profiles = [
    config.initial,
    ...[...config.profiles.keys()].filter((p) => p !== config.initial),
  ];
  let current: string | undefined,
    desired = config.initial,
    issue: "profile" | "start" | "preflight" | undefined;
  let start: Prepared | undefined,
    child: ReturnType<Prepared> | undefined,
    failedAt = 0;
  try {
    while (!signal.aborted) {
      if (!child && (!start || current !== desired)) {
        current = undefined;
        start = undefined;
        const profile = config.profiles.get(desired);
        if (!profile) issue = "profile";
        else
          try {
            start = await prepare(profile, config.credential);
            current = profile.id;
            issue = undefined;
          } catch {
            issue = "preflight";
          }
      }
      let state: State;
      try {
        state = await call<State>({ action: "agent", session, profiles, current, issue }, signal);
        if (
          !hostName(state.desired) ||
          ![state.paused, state.held, state.busy].every((v) => typeof v === "boolean")
        )
          throw Error();
      } catch {
        if (!signal.aborted) await sleep(waitMs, undefined, { signal });
        continue;
      }
      desired = state.desired;
      if (state.paused && issue === "start" && !child) {
        start = undefined;
      }
      if (
        !signal.aborted &&
        !state.paused &&
        !state.held &&
        !state.busy &&
        !child &&
        current === desired &&
        start &&
        Date.now() - failedAt > 30000
      ) {
        try {
          child = start();
          issue = undefined;
          void child.exited.then((code) => {
            child = undefined;
            if (code !== 0) {
              issue = "start";
              failedAt = Date.now();
            } else issue = undefined;
          });
        } catch {
          issue = "start";
          failedAt = Date.now();
        }
      }
      await sleep(waitMs, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    const running = child;
    if (running) {
      running.stop();
      await running.exited;
    }
  }
}
export async function runAgent(file: string, signal: AbortSignal) {
  const config = agentConfig(await privateConfig(file));
  await supervise(config, hostClient(await readCredentials(config.credential)), signal);
}
