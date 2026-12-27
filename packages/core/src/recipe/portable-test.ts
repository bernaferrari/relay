import { isDeepStrictEqual } from "node:util";
import { digestValue, redactSensitiveEvidenceValue } from "../evidence/redaction-primitives.js";
import { parseTestYaml, TestYamlError } from "./test-yaml.js";
import {
  parseLocalBrowserStep,
  type AppMap,
  type AppMapScenarioTest,
  type Connection,
  type RecipeStep,
} from "@relay/protocol";
import { stringify } from "yaml";

function unsupported(reason: string): never {
  throw new TestYamlError(
    `${reason} Keep this recording in its original workspace or write a separate browser test.`,
  );
}

// Never serialize an action, the recorded intent, a target definition or any
// evidence as-is. These may contain input, account details or local paths.
function publicText(value: string, where: string): string {
  if (
    !value.trim() ||
    redactSensitiveEvidenceValue(value) !== value ||
    /\[(?:private|redacted)\]|\{\{|(?:secret|authorization|password|token|api[-_]?key)\s*[:=]|relay-evidence:\/\//iu.test(
      value,
    )
  )
    unsupported(`${where} may contain private data.`);
  return value;
}

function website(value: string | undefined): string {
  const url = value && URL.parse(value);
  if (
    !url ||
    !/^https?:$/u.test(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new TestYamlError(
      "Provide --url with an HTTP or HTTPS starting page without credentials, query strings or fragments.",
    );
  return publicText(url.href, "The starting page");
}

function portableStep(step: RecipeStep, where: string): string | { check: string } {
  // Reparse and compare the *whole* operation. Never silently lose a
  // modifier, selector constraint, conditional, fallback or other behavior.
  const { id: _id, note: _note, group: _group, evidence: _evidence, ...action } = step;
  let intent: string;
  if (action.kind === "type" || action.kind === "clipboard")
    unsupported(`${where} contains input that Relay cannot export safely.`);
  if ((action.kind === "tap" || action.kind === "hover") && action.target.label) {
    const verb = action.kind === "tap" ? "Click" : "Hover";
    intent = `${verb} ${JSON.stringify(publicText(action.target.label, where))}`;
  } else if (action.kind === "press-key") {
    const key = action.key.replace(/^([a-z])|(?<=^arrow)[a-z]/gu, (c) => c.toUpperCase());
    intent = `Press ${JSON.stringify(key)}`;
  } else if (action.kind === "expect" && action.target.text && action.condition === "visible") {
    action.timeoutMs ??= 5000;
    const time = action.timeoutMs === 10000 ? "" : ` within ${action.timeoutMs}ms`;
    intent = `${JSON.stringify(publicText(action.target.text, where))} is visible${time}`;
  } else {
    unsupported(`${where} requires a named click, hover, single key or visible-text check.`);
  }
  const command = parseLocalBrowserStep(intent);
  if (command && "browserExact" in command && !("browserExact" in action))
    delete command.browserExact;
  if (!isDeepStrictEqual(command, action))
    unsupported(`${where} cannot be represented exactly as a local browser command.`);
  return action.kind === "expect" ? { check: intent } : intent;
}

function recordedBrowser(map: AppMap, first: Connection) {
  const entrance = first.recordingSource?.frames?.find((item) => item.role === "before");
  const profiles = Object.values(map.screenVariants)
    .filter(
      (variant) =>
        variant.screenId === first.fromScreenId &&
        entrance &&
        variant.evidenceIds.includes(entrance.evidenceId),
    )
    .map((variant) => variant.targetProfile);
  const [profile] = profiles;
  if (
    !profile ||
    profiles.some((entry) => entry.targetId !== profile.targetId || entry.platform !== "browser")
  )
    unsupported("Relay could not identify a single recorded browser.");
  if (
    profiles.some(
      ({ browserCaseProfile: browser }) =>
        browser?.authenticationFixtureId ||
        browser?.featureFlagFixtureId ||
        browser?.audioInputFixture ||
        browser?.offline ||
        browser?.networkProfile,
    )
  )
    unsupported("This browser uses a saved sign-in or custom fixtures.");
  return profile.targetId;
}

function recording(map: AppMap, test: AppMapScenarioTest) {
  if (
    test.originApplication ||
    test.family ||
    test.nativeRouteCompanions?.length ||
    test.startingState ||
    test.stubs?.length ||
    test.executionQueue ||
    test.requirementAction ||
    test.surfaceBindings?.length ||
    (test.capture && test.capture.mode !== "final-screen")
  )
    unsupported("This test uses setup or coverage settings that require the original workspace.");
  let first: Connection | undefined;
  let previous: Connection | undefined;
  const steps: (string | { check: string })[] = [];
  for (const [index, step] of test.steps.entries()) {
    const where = `Step ${index + 1}`;
    if (
      step.kind !== "instruction" ||
      step.cleanup ||
      step.execution ||
      step.binding.status !== "resolved" ||
      step.binding.connectionIds.length !== 1
    )
      unsupported(`${where} is not a single recorded action.`);
    const connection = map.connections[step.binding.connectionIds[0]!];
    const source = connection?.recordingSource;
    if (
      !connection ||
      !source ||
      connection.state !== "ready" ||
      connection.navigation ||
      connection.return ||
      connection.caseStackId ||
      connection.actionIntentBinding ||
      connection.coverage ||
      !connection.actions.length ||
      (previous &&
        (previous.destination.kind !== "screen" ||
          previous.destination.screenId !== connection.fromScreenId ||
          previous.recordingSource?.takeId !== source.takeId ||
          previous.recordingSource.takeRevision !== source.takeRevision))
    )
      unsupported(`${where} needs the original recorded path.`);
    first ??= connection;
    previous = connection;
    for (const action of connection.actions) {
      if (
        action.kind !== "recorded" ||
        action.takeId !== source.takeId ||
        action.takeRevision !== source.takeRevision ||
        action.optional ||
        action.when ||
        action.coverage ||
        !action.steps.length
      )
        unsupported(`${where} contains a conditional or edited action.`);
      for (const command of action.steps) steps.push(portableStep(command, where));
    }
  }
  if (!first) unsupported("There are no recorded steps to export.");
  return { steps, targetId: recordedBrowser(map, first) };
}

/** Export the demonstrated actions and explicit checks, never a reference
 * back to the source Test. Applying this file creates a separate Test. */
export async function portableTestYaml(
  map: AppMap,
  test: AppMapScenarioTest,
  websiteForTarget: (targetId: string) => Promise<string | undefined>,
  startUrl?: string,
): Promise<{ yaml: string; testId: string }> {
  const { steps, targetId } = recording(map, test);
  const url = startUrl ?? test.startUrl ?? (await websiteForTarget(targetId));
  const id = `portable-${digestValue(JSON.stringify([map.id, test.id])).slice(0, 24)}`;
  const yaml = stringify(
    {
      name: publicText(test.name, "The test name"),
      id,
      mode: "local",
      url: website(url),
      steps,
    },
    { lineWidth: 0 },
  );
  parseTestYaml(yaml);
  return { yaml, testId: id };
}
