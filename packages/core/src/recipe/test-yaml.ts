/**
 * A Test as a small file people and agents can write by hand:
 *
 *   name: Create an API key
 *   url: https://shop.example/settings
 *   steps:
 *     - Open the API keys page
 *     - Create a new API key
 *     - check: The new key is listed
 *
 * A plain string is an Action; `check:` is a Check; `do:` is an explicit
 * Action. `app` (id or name) is optional when `url` names the website.
 * `id` keeps a Test stable across renames; without it the name is the key.
 */
import { randomUUID } from "node:crypto";
import { parseDocument, stringify } from "yaml";
import {
  APP_MAP_TEST_INTENT_LIMITS,
  localBrowserBinding,
  localBrowserStepForIntent,
  type AppMapScenarioTest,
  type AppMapScenarioTestStep,
  type RecipeNetworkStub,
} from "@relay/protocol";
import { validateRecipeSteps } from "./recipe-validation.js";
import { parseRecipeNetworkStubs } from "./recipe-network-stubs.js";

export type TestYamlStep = {
  kind: "instruction" | "validation";
  intent: string;
  recorded?: string;
  localBrowser?: true;
};

export type TestYaml = {
  name: string;
  mode?: "local";
  id?: string;
  app?: string;
  url?: string;
  stubs?: RecipeNetworkStub[];
  steps: TestYamlStep[];
};

export class TestYamlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestYamlError";
  }
}

const KEYS = new Set(["name", "id", "app", "url", "stubs", "steps", "mode"]);

function text(value: unknown, where: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TestYamlError(`${where} must be non-empty text.`);
  return value.trim();
}

export function parseTestYaml(source: string): TestYaml {
  const document = parseDocument(source, { prettyErrors: true });
  if (document.errors.length) throw new TestYamlError(document.errors[0]!.message);
  const value = document.toJS() as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TestYamlError("A test file needs `name` and `steps`.");
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !KEYS.has(key));
  if (unknown.length)
    throw new TestYamlError(
      `Unknown field${unknown.length === 1 ? "" : "s"} ${unknown.map((key) => `\`${key}\``).join(", ")}. Use name, app, url, id, stubs, steps, mode.`,
    );
  const name = text(record.name, "`name`");
  if (name.length > 200) throw new TestYamlError("`name` must be under 200 characters.");
  const url = record.url === undefined ? undefined : text(record.url, "`url`");
  if (url && !/^https?:\/\/\S+$/iu.test(url))
    throw new TestYamlError("`url` must start with http:// or https://");
  if (record.mode !== undefined && record.mode !== "local")
    throw new TestYamlError(
      "The only supported mode is `local`. Omit it for description-based tests.",
    );
  if (record.mode === "local") {
    const website = url && URL.parse(url);
    if (!website || website.username || website.password)
      throw new TestYamlError(
        "Local browser tests need a valid website (`url`) without credentials.",
      );
  }
  const app = record.app === undefined ? undefined : text(record.app, "`app`");
  const id = record.id === undefined ? undefined : text(record.id, "`id`");
  if (id && !/^[A-Za-z0-9][\w.-]{0,127}$/u.test(id))
    throw new TestYamlError("`id` may use letters, digits, dots, dashes and underscores.");
  let stubs: RecipeNetworkStub[] | undefined;
  try {
    stubs = parseRecipeNetworkStubs(record.stubs, "`stubs`");
  } catch (error) {
    throw new TestYamlError(error instanceof Error ? error.message : String(error));
  }
  if (!Array.isArray(record.steps) || !record.steps.length)
    throw new TestYamlError("`steps` must list at least one step.");
  if (record.steps.length > APP_MAP_TEST_INTENT_LIMITS.maxSteps)
    throw new TestYamlError(`Use at most ${APP_MAP_TEST_INTENT_LIMITS.maxSteps} steps.`);
  const steps = record.steps.map((raw, index): TestYamlStep => {
    const where = `Step ${index + 1}`;
    if (typeof raw === "string") return { kind: "instruction", intent: text(raw, where) };
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const entries = Object.entries(raw as Record<string, unknown>);
      if (entries.length === 2 && Object.hasOwn(raw, "recorded")) {
        const recorded = text((raw as Record<string, unknown>).recorded, where);
        const action = entries.find(([key]) => key === "do" || key === "check");
        if (action)
          return {
            kind: action[0] === "do" ? "instruction" : "validation",
            intent: text(action[1], where),
            recorded,
          };
      }
      if (entries.length === 1) {
        const [key, body] = entries[0]!;
        if (key === "check") return { kind: "validation", intent: text(body, where) };
        if (key === "do") return { kind: "instruction", intent: text(body, where) };
      }
    }
    throw new TestYamlError(`${where} must be text, \`check: …\`, or \`do: …\`.`);
  });
  for (const [index, step] of steps.entries())
    if (step.intent.length > APP_MAP_TEST_INTENT_LIMITS.maxIntentLength)
      throw new TestYamlError(
        `Step ${index + 1} must be under ${APP_MAP_TEST_INTENT_LIMITS.maxIntentLength + 1} characters.`,
      );
  if (record.mode === "local") {
    const commands = steps.map((step, index) => {
      const command = localBrowserStepForIntent(step.kind, step.intent);
      if (!command || step.recorded)
        throw new TestYamlError(
          `Step ${index + 1} needs a local browser command. Use Click "Save" or check: '"Saved" is visible'.`,
        );
      step.localBrowser = true;
      return command;
    });
    try {
      validateRecipeSteps(commands);
    } catch (error) {
      throw new TestYamlError(error instanceof Error ? error.message : String(error));
    }
  }
  if (!app && !url)
    throw new TestYamlError("Say which app (`app`) or which website the test opens (`url`).");
  return {
    name,
    ...(record.mode === "local" ? { mode: "local" as const } : {}),
    ...(id ? { id } : {}),
    ...(app ? { app } : {}),
    ...(url ? { url } : {}),
    ...(stubs?.length ? { stubs } : {}),
    steps,
  };
}

// The file format only represents a linear list. Guard replacement as well as
// export so an older file cannot erase branches added in the editor.
function requireLinearSteps(steps: readonly AppMapScenarioTestStep[]) {
  const unsupported = steps.find(
    (step) => step.kind !== "instruction" && step.kind !== "validation",
  );
  if (unsupported)
    throw new TestYamlError(
      `YAML cannot preserve a ${unsupported.kind} step. Edit this test in Relay or use a different test ID.`,
    );
}

function needsLocalStep(step: AppMapScenarioTestStep) {
  return (
    step.binding.status === "resolved" || ("cache" in step.binding && Boolean(step.binding.cache))
  );
}

function localStep(step: AppMapScenarioTestStep) {
  return step.binding.status === "unresolved" && step.binding.localBrowser === true;
}

/** Keep local replay bindings explicit without exporting session data. */
export function testToYaml(test: AppMapScenarioTest, appName: string, testId?: string): string {
  requireLinearSteps(test.steps);
  const local = test.steps.some(localStep);
  if (local && (!test.startUrl || !test.steps.every(localStep)))
    throw new TestYamlError(
      "A local browser file needs a website and only local steps. Edit this mixed test in Relay.",
    );
  const steps = test.steps.map((step) => {
    if (needsLocalStep(step))
      return { [step.kind === "validation" ? "check" : "do"]: step.intent, recorded: step.id };
    return step.kind === "validation" ? { check: step.intent } : step.intent;
  });
  return stringify(
    {
      name: test.name,
      ...(local ? { mode: "local" } : {}),
      ...(testId ? { id: testId } : {}),
      ...(!test.startUrl || test.steps.some(needsLocalStep) ? { app: appName } : {}),
      ...(test.startUrl ? { url: test.startUrl } : {}),
      ...(test.stubs?.length ? { stubs: structuredClone(test.stubs) } : {}),
      steps,
    },
    { lineWidth: 0 },
  );
}

/**
 * Steps for a Test written from a file. A step whose words and kind did not
 * change keeps whatever made it exact (a recording, a saved path), so editing
 * the file never throws that work away. Other steps run from their words.
 */
export function stepsFromYaml(
  testId: string,
  wanted: readonly TestYamlStep[],
  existing: readonly AppMapScenarioTestStep[] = [],
): AppMapScenarioTestStep[] {
  requireLinearSteps(existing);
  if (
    wanted.some((step) => step.localBrowser) &&
    existing.some((step) => !localStep(step) || step.execution?.status === "disabled")
  )
    throw new TestYamlError(
      "This ID belongs to a different or disabled test. Use a new ID to keep the original test intact.",
    );
  const reserved = new Set(wanted.map((step) => step.recorded).filter(Boolean));
  const available = [...existing];
  return wanted.map((step, index) => {
    const match = available.findIndex(
      (candidate) =>
        (step.recorded
          ? candidate.id === step.recorded && needsLocalStep(candidate)
          : !reserved.has(candidate.id)) &&
        localStep(candidate) === Boolean(step.localBrowser) &&
        candidate.kind === step.kind &&
        candidate.intent.trim() === step.intent,
    );
    if (match >= 0) return available.splice(match, 1)[0]!;
    if (step.recorded)
      throw new TestYamlError(
        `Step ${index + 1} needs its original recording. Apply the unchanged step in its original workspace or remove the recorded field to use a text instruction.`,
      );
    return {
      id: `${testId}-step-${index + 1}-${randomUUID().slice(0, 8)}`,
      kind: step.kind,
      intent: step.intent,
      binding: step.localBrowser
        ? localBrowserBinding()
        : {
            status: "unresolved",
            reason: "Runs from its description. Record it to make it faster and exact.",
            fromText: true,
          },
    } as AppMapScenarioTestStep;
  });
}
