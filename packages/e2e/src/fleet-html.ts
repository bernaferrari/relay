import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type { Report } from "e2e";
import { rehearsalTarget, type FleetPlan } from "./fleet-plan.js";
import type { FleetPart } from "./fleet-report.js";
import { css, filter } from "./fleet-html-view.js";

type Case = Report["run"]["results"][number];
const escapeText = (s: string) => s.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const clock = (time: string | number) => {
  const d = new Date(time);
  return Number.isFinite(+d) ? d.toISOString().slice(11, 19) : "—";
};
function duration(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
}
function source(value: Case["source"] | undefined) {
  if (!value || !Number.isSafeInteger(value.line) || value.line < 1) return "";
  const file = basename(typeof value.file === "string" ? value.file : "");
  const safe = /^[\w.-]+\.e2e\.[cm]?[jt]sx?$/.test(file);
  return safe ? escapeText(file) + ":" + value.line : "Line " + value.line;
}
// Never interpolate a step label, assertion, command argument, error message or raw API name.
function operation(api: string) {
  if (api === "test.step") return "Test step";
  if (api.startsWith("expect")) return "Check";
  if (api.startsWith("agent.")) return "Agent action";
  const last = api.split(".").pop() ?? "";
  return [
    "click",
    "tap",
    "open",
    "press",
    "scroll",
    "fill",
    "type",
    "launch",
    "close",
    "screenshot",
    "waitFor",
    "focus",
  ].includes(last)
    ? last.charAt(0).toUpperCase() + last.slice(1)
    : "Action";
}
function timeline(result: Case) {
  const first = result.attempts.flatMap((a) => a.steps).find((s) => s.status === "failed");
  const hint = first
    ? `<span class="bad">First failure · ${operation(first.api)} ${source(first.error?.source ?? first.source)}</span>`
    : "";
  const details = result.attempts
    .map((attempt, i) => {
      const rows = attempt.steps
        .map(
          (step, j) => `<li class="${step.status === "failed" ? "bad" : ""}">
      <time>${clock(step.startedAt)}</time><span>${j + 1}. ${operation(step.api)}${step.status === "failed" ? " · Failed" : ""}</span>
      <code>${source(step.error?.source ?? step.source)}</code><span>${duration(step.durationMs)}</span></li>`,
        )
        .join("");
      const status =
        attempt.status === "passed"
          ? "Passed"
          : attempt.status === "failed"
            ? "Failed"
            : "Unverified";
      return `<h4>Attempt ${i + 1} · ${status} · ${clock(attempt.startedAt)} UTC · ${duration(attempt.durationMs)}</h4>
      ${rows ? `<ol>${rows}</ol>` : `<p>No steps were reported. ${source(attempt.error?.source)}</p>`}`;
    })
    .join("");
  return { hint, details, source: source(result.source) };
}
type Row = {
  state: "Review" | "Missing" | "Passed";
  slot: number;
  shard: number;
  duration: number;
  title: string;
  hint: string;
  details: string;
};
const colors = { Review: "bad", Missing: "warn", Passed: "good" };
function renderRow(r: Row, unit: string) {
  return `<details data-state="${r.state}" data-slot="${r.slot}">
    <summary><span class="title">${escapeText(r.title)}<small>${r.hint}</small></span><span class="status ${colors[r.state]}">${r.state}</span>
    <span>${r.slot ? unit + " " + r.slot : "—"}</span><span>${r.shard}</span><span>${duration(r.duration)}</span></summary>
    <div class="detail">${r.details}</div></details>`;
}
function meter(value: number, total: number, label: string, cls = "good") {
  return `<progress aria-label="${label}" class="${cls}" value="${Math.min(total, Math.max(0, value))}" max="${total}"></progress>`;
}

export class FleetPage {
  private readonly timelines = new Map<string, ReturnType<typeof timeline>>();
  capture(results: readonly Case[]) {
    for (const r of results) if (r.kind === "test") this.timelines.set(r.id, timeline(r));
  }
  async write(path: string, plan: FleetPlan, parts: FleetPart[], status: string) {
    if (!/\.html?$/i.test(path)) throw new Error("Choose a new .html file");
    const rows: Row[] = [];
    let finish = 0;
    for (const part of parts) {
      const { index } = part;
      const slot = plan.version === 2 ? plan.assignment[index - 1] : part.slot;
      const machine =
        Number.isInteger(slot) && slot > 0 && slot <= plan.machines ? Number(slot) : 0;
      if ("tests" in part) {
        finish = Math.max(finish, part.finishedAt);
        const blocked = part.late
          ? "Deadline missed"
          : part.infrastructure
            ? "Check setup and runner"
            : "";
        for (const test of part.tests) {
          const t = this.timelines.get(test.id);
          const clean = test.clean && !blocked;
          const hint = blocked || t?.hint || t?.source || "";
          rows.push({
            state: clean ? "Passed" : "Review",
            title: test.title,
            slot: machine,
            shard: index,
            duration: test.durationMs,
            hint,
            details: `<p>Shard ${index} · <code>shard-${index}/report.json</code> · ${t?.source ?? ""}</p>${t?.details || "<p>No attempt recorded.</p>"}`,
          });
        }
      } else {
        const reason =
          part.status === "pending"
            ? plan.version === 2
              ? "Job result missing"
              : "Waiting for a worker"
            : part.status === "invalid"
              ? "duplicate" in part
                ? "Duplicate execution ID"
                : "Report did not verify"
              : "Claimed, no final report";
        for (const id of plan.shards[index - 1].ids) {
          const key = /^[a-f0-9]{64}$/.test(id)
            ? id.slice(0, 10)
            : createHash("sha256").update(id).digest("hex").slice(0, 10);
          rows.push({
            state: "Missing",
            slot: machine,
            shard: index,
            duration: -1,
            title: "Test " + key,
            hint: reason,
            details: `<p>${reason}. Check <code>shard-${index}</code> before retrying. A missing report cannot confirm whether an action ran.</p>`,
          });
        }
      }
    }
    const priority = { Review: 0, Missing: 1, Passed: 2 };
    rows.sort((a, b) => priority[a.state] - priority[b.state] || b.duration - a.duration);
    const now = Date.now();
    const n = rows.length,
      passed = rows.filter((r) => r.state === "Passed").length,
      missing = rows.filter((r) => r.state === "Missing").length;
    const elapsed = (missing ? now : finish) - plan.createdAt;
    const budget = plan.deadline - plan.createdAt;
    const headline =
      status === "passed"
        ? "All checks passed"
        : status === "failed"
          ? "Review required"
          : "Run incomplete";
    const offline = plan.target === rehearsalTarget;
    const unit = offline ? "Slot" : "Mac";
    const workers = Array.from({ length: plan.machines }, (_, i) => {
      const cases = rows.filter((r) => r.slot === i + 1);
      const incomplete = cases.filter((r) => r.state === "Missing").length;
      const review = cases.filter((r) => r.state === "Review").length;
      return `<div class="worker"><strong>${unit} ${i + 1}</strong>${meter(cases.length - incomplete, cases.length || 1, unit + " " + (i + 1) + " reported tests")}
        <span>${cases.length - incomplete} / ${cases.length}</span>
        <span class="${review ? "bad" : incomplete ? "warn" : ""}">${review ? review + " to review" : incomplete ? incomplete + " missing" : cases.length ? "Complete" : "No claims"}</span></div>`;
    });
    const problemShards = parts
      .filter((p) => p.status === "failed" || p.status === "invalid")
      .map(
        (p) =>
          p.index +
          ("late" in p && p.late ? " (late)" : p.status === "invalid" ? " (invalid)" : ""),
      );
    const scriptHash = createHash("sha256").update(filter).digest("base64");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Relay · ${headline}</title><style>${css}</style></head>
    <body><header><div class="wrap"><b><i></i>Relay</b> <span>Desktop fleet</span><time>Snapshot · ${new Date(now).toISOString().slice(0, 10)} ${clock(now)} UTC</time></div></header>
    <main class="wrap"><div class="overview"><section>
    ${offline ? "<p>Offline rehearsal · No desktop app launched</p>" : ""}<h1>${headline}</h1><p>Build <code>${plan.artifactDigest.slice(0, 12)}</code> · ${plan.shards.length} shards</p>
    <div class="numbers"><b class="good">${passed}<small>Passed</small></b><b class="bad">${n - passed - missing}<small>Review</small></b><b class="warn">${missing}<small>Missing</small></b></div>
    <div class="budget"><strong>${duration(elapsed)} of ${Math.round(budget / 60000)} min</strong><span>${duration(Math.abs(budget - elapsed))} ${elapsed > budget ? "over budget" : missing ? "left" : "spare"}</span></div>
    ${meter(elapsed, budget, "Run window used", elapsed > budget ? "bad" : "blue")}</section>
    <section><h2>${offline ? "Local workers" : "Macs"} <small>${plan.machines}</small></h2><p>Reported tests / claimed tests</p><div class="workers">${workers.join("")}</div></section></div>
    ${problemShards.length ? `<p class="alert">Check shard reports · ${problemShards.join(", ")}</p>` : ""}
    <div class="toolbar"><h2>Tests <small id="count" aria-live="polite">${n}</small></h2>
    <div class="filters">${["All", "Review", "Missing", "Passed"].map((s) => `<button aria-pressed="${s === "All"}">${s}</button>`).join("")}</div>
    <select aria-label="Filter by ${unit}"><option value="">All ${offline ? "slots" : "Macs"}</option>${workers.map((_, i) => `<option value="${i + 1}">${unit} ${i + 1}</option>`).join("")}<option value="0">Unassigned</option></select>
    <input type="search" aria-label="Search tests" placeholder="Find test or source"></div>
    <div class="table"><div class="columns"><span>Test</span><span>Result</span><span>Worker</span><span>Shard</span><span>Duration</span></div>
    ${rows.map((row) => renderRow(row, unit)).join("")}<p id="empty" hidden>No matching tests. Try another filter.</p></div></main>
    <script>${filter}</script></body></html>`;
    await writeFile(path, html, { flag: "wx", mode: 0o600 });
  }
}
