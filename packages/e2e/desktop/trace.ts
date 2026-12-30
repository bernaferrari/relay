import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

type State = {
  at: number;
  id: string;
  controls: number;
  disabled: number;
  roles: Record<string, number>;
};
type Sample = { at: number; cpuPercent: number; rssBytes: number };
export type DesktopTrace = {
  version: 1;
  mode: "metadata" | "trace";
  startedAt: number;
  endedAt: number;
  platform: string;
  build?: string;
  samples: Sample[];
  states: State[];
  video?: {
    path: "desktop-window.mp4";
    startedAt: number;
    endedAt: number;
    coveredFrames?: number;
  };
  issue?: string;
};

export type NativeTrace = Pick<DesktopTrace, "samples" | "video" | "issue">;
type Observation = { role: string; parent: number; disabled: boolean; hidden: boolean };

const allowedRoles = new Set([
  "button",
  "textbox",
  "group",
  "text",
  "menuitem",
  "menu",
  "combobox",
  "link",
  "heading",
  "checkbox",
  "radio",
  "tablist",
  "image",
]);

// Do not even hash labels, values, test IDs, absolute coordinates or hidden
// children. A fingerprint represents an observed control layout, not identity.
export function stateOf(rows: readonly Observation[], at: number): State {
  const shape = createHash("sha256");
  const visible = new Map<number, number>();
  const roles: Record<string, number> = {};
  let controls = 0;
  let disabled = 0;
  for (const [i, row] of rows.entries()) {
    const parent = visible.get(row.parent) ?? -1;
    if (row.hidden || !allowedRoles.has(row.role)) {
      visible.set(i, parent);
      continue;
    }
    visible.set(i, controls++);
    if (row.disabled) disabled++;
    roles[row.role] = (roles[row.role] ?? 0) + 1;
    shape.update(parent + ":" + row.role + (row.disabled ? "-;" : "+;"));
  }
  return { at, id: shape.digest("hex").slice(0, 16), controls, disabled, roles };
}

function bundleVersion(value?: string) {
  return value && /^[0-9][a-zA-Z0-9.+_-]{0,47}$/.test(value) ? value : undefined;
}

const movie = "desktop-window.mp4";
export async function beginTrace(directory: string, enabled: boolean) {
  const startedAt = Date.now();
  const staging = enabled ? await mkdtemp(join(directory, ".capture-")) : undefined;
  const states: State[] = [];
  const trace: DesktopTrace = {
    version: 1,
    mode: enabled ? "trace" : "metadata",
    startedAt,
    endedAt: startedAt,
    platform: "macOS",
    samples: [],
    states,
  };
  let done = false;
  return {
    moviePath: staging ? join(staging, movie) : undefined,
    identify(info: { platform?: string; release?: string; build?: string }) {
      if (info.platform && /^macOS \d+\.\d+\.\d+ (arm64|x86_64)$/.test(info.platform))
        trace.platform = info.platform;
      const release = bundleVersion(info.release);
      const build = bundleVersion(info.build);
      trace.build =
        release && build && release !== build ? release + " (" + build + ")" : (release ?? build);
    },
    observe(rows: readonly Observation[]) {
      if ((!enabled && states.length) || states.length >= 512) return;
      const state = stateOf(rows, Date.now());
      if (state.controls && states.at(-1)?.id !== state.id) states.push(state);
    },
    async finish(result?: NativeTrace) {
      if (done) return;
      done = true;
      trace.endedAt = Date.now();
      let promoted = false;
      try {
        if (staging) {
          trace.samples = result?.samples.slice(0, 600) ?? [];
          if (result?.issue) trace.issue = result.issue;
          else if (result?.video) {
            const file = join(staging, movie);
            const info = await lstat(file);
            if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > 64 * 1024 ** 2)
              throw Error("Invalid desktop movie.");
            await chmod(file, 0o600);
            await link(file, join(directory, movie));
            promoted = true;
            trace.video = { ...result.video, path: movie };
          } else trace.issue = "Window recording ended before a verified frame was available.";
        }
        await writeFile(join(directory, "desktop-trace.json"), JSON.stringify(trace), {
          mode: 0o600,
          flag: "wx",
        });
      } catch (error) {
        if (promoted) await unlink(join(directory, movie));
        throw error;
      } finally {
        if (staging) await rm(staging, { recursive: true, force: true });
      }
    },
  };
}
