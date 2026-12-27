import { createHash } from "node:crypto";
import {
  journeyAssociationSchema,
  stepRunsFromText,
  type AppMap,
  type AppMapObserved,
  type AppMapObservedScreen,
  type AppMapScenarioTest,
  type AppMapScenarioTestStep,
  type JourneyAssociation,
} from "@relay/protocol";
import { scenarioTests } from "./everyday-names.js";
import { UsageError } from "./errors.js";

const keyFor = (from: string, to: string) => JSON.stringify([from, to]);
const digest = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

// Validation steps can also take screenshots, extract values or wait.
// Only assertions can establish coverage of a stated expectation.
function isCheck(step: AppMapScenarioTestStep) {
  if (step.kind !== "validation") return false;
  const binding = step.binding;
  if (binding.status === "unresolved") return stepRunsFromText(step);
  if (binding.kind === "assertion") return true;
  return [
    "expect",
    "expect-set",
    "assert-content",
    "assert-layout",
    "media-check",
    "evaluate-semantic",
    "evaluate-visual",
  ].includes(binding.step.kind);
}

// A check must directly follow the landing in the same authored sequence. A
// branch, cleanup, or a different action can change the screen under test.
function inspectSteps(map: AppMap, test: AppMapScenarioTest) {
  const routes = new Map<string, boolean>();
  const titles = new Set<string>();
  let hasCheck = false;
  function visit(steps: AppMapScenarioTestStep[]) {
    let landing: string | undefined;
    for (const step of steps) {
      if (step.execution?.status === "disabled") continue;
      const { binding } = step;
      if (isCheck(step)) {
        hasCheck = true;
        if (landing) {
          const dest = map.connections[landing]?.destination;
          const assertion =
            binding.status === "resolved" && binding.kind === "assertion"
              ? binding.assertion
              : undefined;
          if (
            assertion?.kind !== "screen" ||
            (dest?.kind === "screen" && assertion.screenId === dest.screenId)
          )
            routes.set(landing, true);
        }
        continue;
      }
      landing = undefined;
      if (step.kind === "decision") {
        visit(step.thenSteps);
        visit(step.elseSteps ?? []);
      } else if (step.kind === "loop") {
        visit(step.steps);
      } else if (binding.status === "resolved" && binding.kind === "connections") {
        for (const id of binding.connectionIds) {
          landing = undefined;
          const connection = map.connections[id];
          if (connection?.state !== "ready" || connection.destination.kind !== "screen") continue;
          const from = map.screens[connection.fromScreenId];
          const to = map.screens[connection.destination.screenId];
          if (!from || !to) continue;
          titles.add(from.title);
          titles.add(to.title);
          landing = id;
          if (!routes.has(landing)) routes.set(landing, false);
        }
        if (step.kind === "instruction" && step.cleanup) landing = undefined;
      }
    }
  }
  visit(test.steps);
  return { routes, titles, hasCheck };
}

type PathGap = {
  id: string;
  from: string;
  to: string;
  fromKey: string;
  toKey: string;
  visits: number;
  // A visit counts the screen pair. It cannot tell two routes between them apart.
  uncheckedConnectionIds: string[];
  matchesChange: boolean;
  reason: "review-screen" | "link-route" | "add-check";
  testIds: string[];
  latestSourceFrame?: AppMapObservedScreen["frame"];
  latestDestinationFrame?: AppMapObservedScreen["frame"];
  draftFile?: string;
};

// File matching suggests a review queue. It never changes the selection used by CI.
const generic = new Set(
  "pages screen screens component components test tests route routes page view views index common button layout store main desktop app apps mobile src android swift browser default click select open check update works file press display confirm show create should".split(
    " ",
  ),
);
function words(name: string) {
  return new Set(
    name
      .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\d]+/u)
      .filter((word) => word.length >= 4 && /\p{L}/u.test(word) && !generic.has(word)),
  );
}

function indexFiles(files: string[]) {
  const entries = new Map<string, Set<string>>();
  for (const file of files) {
    if (file.trim() !== file || /\p{Cc}/u.test(file) || file.length > 1024) continue;
    for (const word of words(file.replace(/\.[^./]+$/u, ""))) {
      const set = entries.get(word) ?? new Set<string>();
      set.add(file);
      entries.set(word, set);
    }
  }
  return (titles: Iterable<string>) => {
    const matches = new Set<string>();
    for (const title of titles) {
      for (const word of words(title)) {
        for (const path of entries.get(word) ?? []) matches.add(path);
      }
    }
    return [...matches].sort();
  };
}

export function coverageGaps(map: AppMap, observed: AppMapObserved, changedFiles: string[] = []) {
  if (observed.appMapId !== map.id)
    throw new UsageError("Run evidence belongs to a different app.");
  const screens = new Map(observed.screens.map((screen) => [screen.key, screen]));
  const links = new Map<string, { tests: Set<string>; hasCheck: boolean }>();
  const testsWithoutChecks: { id: string; name: string }[] = [];
  const proposals: JourneyAssociation[] = [];
  const matchedFiles = new Set<string>();
  const match = indexFiles(changedFiles);
  const tests = scenarioTests(map).sort((a, b) => a.id.localeCompare(b.id));
  for (const test of tests) {
    const { routes, titles, hasCheck } = inspectSteps(map, test);
    if (!hasCheck) testsWithoutChecks.push({ id: test.id, name: test.name });
    for (const [key, checked] of routes) {
      const entry = links.get(key) ?? { tests: new Set<string>(), hasCheck: false };
      entry.tests.add(test.id);
      entry.hasCheck ||= checked;
      links.set(key, entry);
    }
    const files = match([test.name, ...titles]);
    if (!files.length || files.length > 512) continue;
    const proposed = journeyAssociationSchema.safeParse({
      id: "suggested-" + digest(map.id, test.id, ...files),
      appMapId: map.id,
      testId: test.id,
      confidence: "probable",
      review: { status: "proposed", revision: 1 },
      signals: {
        files,
        symbols: [],
        routes: [],
        resources: [],
        localizationKeys: [],
        apiContracts: [],
      },
      reason:
        "File paths share words with this Test name or its saved screens. Confirm the affected behavior before linking.",
    });
    if (!proposed.success) continue;
    proposals.push(proposed.data);
    for (const file of files) matchedFiles.add(file);
  }
  // Discovery creates draft connections before a saved Test has ever run.
  // Keep these at zero visits, never turn an authored path into run evidence.
  const pairs = new Map<
    string,
    { fromKey: string; toKey: string; visits: number; ids: string[] }
  >();
  for (const { fromKey, toKey, count } of observed.transitions) {
    pairs.set(keyFor(fromKey, toKey), { fromKey, toKey, visits: count, ids: [] });
  }
  for (const [id, connection] of Object.entries(map.connections)) {
    if (connection.destination.kind !== "screen") continue;
    const fromKey = connection.fromScreenId;
    const toKey = connection.destination.screenId;
    if (fromKey === toKey) continue;
    const key = keyFor(fromKey, toKey);
    const pair = pairs.get(key) ?? { fromKey, toKey, visits: 0, ids: [] as string[] };
    pair.ids.push(id);
    pairs.set(key, pair);
  }
  const paths: PathGap[] = [];
  for (const { fromKey, toKey, visits, ids } of pairs.values()) {
    const source = screens.get(fromKey);
    const dest = screens.get(toKey);
    if (!source || !dest)
      throw new UsageError("The map changed during inspection. Reload it and retry.");
    const uncheckedConnectionIds = ids.filter((id) => !links.get(id)?.hasCheck).sort();
    const testIds = [
      ...new Set(uncheckedConnectionIds.flatMap((id) => [...(links.get(id)?.tests ?? [])])),
    ].sort();
    const trusted = [source, dest].every(
      (screen) =>
        screen.screenId === screen.key &&
        !screen.addedByRuns &&
        screen.status !== "new" &&
        map.screens[screen.key]?.title === screen.title &&
        !map.screens[screen.key]?.handoff,
    );
    if (ids.length && !uncheckedConnectionIds.length && trusted) continue;
    const id = "gap-" + digest(map.id, source.key, dest.key);
    paths.push({
      id,
      from: source.title,
      to: dest.title,
      fromKey: source.key,
      toKey: dest.key,
      visits,
      uncheckedConnectionIds,
      matchesChange: trusted && match([source.title, dest.title]).length > 0,
      reason: !trusted ? "review-screen" : testIds.length ? "add-check" : "link-route",
      testIds,
      latestSourceFrame: source.frame,
      latestDestinationFrame: dest.frame,
      ...(trusted &&
      !testIds.length &&
      ids.length <= 1 &&
      !Object.hasOwn(map.tests, id) &&
      source.title !== dest.title
        ? { draftFile: id + ".yaml.draft" }
        : {}),
    });
  }
  paths.sort(
    (a, b) =>
      Number(b.matchesChange) - Number(a.matchesChange) ||
      b.visits - a.visits ||
      a.id.localeCompare(b.id),
  );
  return {
    appMapId: map.id,
    revision: map.revision,
    runsScanned: observed.runsScanned,
    paths,
    testsWithoutChecks,
    unseen: observed.screens
      .filter((s) => s.status === "untested")
      .map(({ key, title }) => ({ key, title })),
    reviewScreens: observed.screens
      .filter((s) => s.status === "new" || s.addedByRuns)
      .map(({ key, title, frame }) => ({ key, title, frame })),
    proposals,
    unmatchedFiles: changedFiles.filter((file) => !matchedFiles.has(file)),
  };
}
