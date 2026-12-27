import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { stringify } from "yaml";
import { parseTestYaml } from "@relay/core";
import type { AppMap, AppMapObserved } from "@relay/protocol";
import { UsageError } from "./errors.js";
import { table } from "./everyday-format.js";
import type { EverydayInvoke } from "./everyday-names.js";
import { coverageGaps } from "./gaps-coverage.js";
import { readGitChange } from "./verify-change-command.js";

const note =
  "Review these suggestions. Visits do not prove an outcome. The latest screen captures can come from different runs.";

function draft(app: string, path: ReturnType<typeof coverageGaps>["paths"][number]) {
  const source = [
    "# Review the starting state, actions and expected outcome before renaming to .yaml.",
    path.visits
      ? "# This screen pair appeared in run evidence. The actions are inferred."
      : "# This path appears on the map. There were no recent visits.",
    "# These suggested steps can use a model when run.",
    stringify({
      name: ("From " + path.from + " to " + path.to).slice(0, 200),
      id: path.id,
      app,
      steps: [
        { do: "Open the screen named " + JSON.stringify(path.from) },
        { do: "Navigate from " + JSON.stringify(path.from) + " to " + JSON.stringify(path.to) },
        { check: "The screen named " + JSON.stringify(path.to) + " is visible" },
      ],
    }),
  ].join("\n");
  parseTestYaml(source);
  return source;
}

export async function runGaps(
  map: AppMap,
  invoke: EverydayInvoke,
  cwd: string,
  flags: ReadonlyMap<string, string>,
) {
  const base = flags.get("--base");
  const git = base === undefined ? undefined : await readGitChange({ base, cwd });
  const observed = (await invoke("app-map.observed", { appMapId: map.id })) as AppMapObserved;
  const gaps = coverageGaps(map, observed, git?.changedFiles);
  const out = flags.get("--out");
  const plan = {
    schemaVersion: 1,
    reviewRequired: true,
    note,
    ...gaps,
    ...(git
      ? { git: { baseSha: git.baseSha, headSha: git.testedSha, changedFiles: git.changedFiles } }
      : {}),
    ...(out ? { directory: resolve(cwd, out) } : {}),
  };
  if (plan.directory) {
    const dir = plan.directory;
    await mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code === "EEXIST")
        throw new UsageError(
          "Choose a new folder for --out. Relay will not overwrite existing files.",
        );
      throw error;
    });
    for (const path of gaps.paths) {
      if (path.draftFile)
        await writeFile(resolve(dir, path.draftFile), draft(map.id, path), {
          flag: "wx",
          mode: 0o600,
        });
    }
    // Write the manifest last so a partial export cannot look complete.
    await writeFile(resolve(dir, "plan.json"), JSON.stringify(plan, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  return plan;
}

const guidance = {
  "review-screen": "Review screens",
  "link-route": "Record path",
  "add-check": "Add a check",
};

export function formatGaps(plan: Awaited<ReturnType<typeof runGaps>>) {
  const lines = [
    plan.appMapId +
      " · " +
      plan.runsScanned +
      " recent runs · " +
      plan.paths.length +
      " paths to review",
    "",
  ];
  if (plan.paths.length) {
    lines.push(
      table(
        ["NEXT STEP", "PATH", "VISITS", "TEST", ...(plan.git ? ["FILE MATCH"] : [])],
        plan.paths
          .slice(0, 20)
          .map((path) => [
            guidance[path.reason],
            path.from + " → " + path.to,
            path.visits,
            path.testIds.join(", ") || "—",
            ...(plan.git ? [path.matchesChange ? "Yes" : "—"] : []),
          ]),
      ),
      "",
    );
  }
  const compact = (items: string[]) =>
    items.slice(0, 8).join(", ") + (items.length > 8 ? " …" : "");
  if (plan.testsWithoutChecks.length)
    lines.push(
      "Tests without active checks · " + compact(plan.testsWithoutChecks.map((t) => t.name)),
    );
  if (plan.unseen.length)
    lines.push("No recent visit · " + compact(plan.unseen.map((s) => s.title)));
  if (plan.reviewScreens.length)
    lines.push("Review screen identities · " + compact(plan.reviewScreens.map((s) => s.title)));
  if (plan.git) {
    lines.push(
      "",
      "Proposed by file name · " +
        plan.proposals.length +
        " Tests · " +
        plan.unmatchedFiles.length +
        " files without a match",
    );
    if (plan.proposals.length)
      lines.push(
        table(
          ["TEST", "FILES"],
          plan.proposals.slice(0, 12).map((row) => [row.testId, row.signals.files.join(", ")]),
        ),
      );
    lines.push("Keep your required suite. Confirm each match before using it in a change plan.");
  }
  lines.push("", note);
  if (plan.directory)
    lines.push(
      "Saved plan.json and " +
        plan.paths.filter((p) => p.draftFile).length +
        " drafts in " +
        plan.directory,
    );
  else
    lines.push("Use --json for every item or --out <new-folder> for a plan and editable drafts.");
  return lines.join("\n").replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, " ");
}
