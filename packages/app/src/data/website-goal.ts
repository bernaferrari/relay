import { APP_MAP_TEST_INTENT_LIMITS, parseLocalBrowserStep } from "@relay/protocol";

/** The preview and save path must agree before promising a run without a model. */
export function websiteGoal(goal: string) {
  const text = goal.trim();
  if (!text) return { kind: "empty" } as const;
  if (/^name:|\n\s*steps:/u.test(text)) return { kind: "yaml" } as const;
  if (text.length > 4_000)
    return { kind: "invalid", issue: "Use at most 4,000 characters for a description." } as const;
  const lines = goal.split(/\r?\n/u).map((line) => line.trim());
  const steps = lines.filter(Boolean);
  if (steps.length > APP_MAP_TEST_INTENT_LIMITS.maxSteps)
    return {
      kind: "invalid",
      issue: `Use at most ${APP_MAP_TEST_INTENT_LIMITS.maxSteps} steps.`,
    } as const;
  if (steps.some((line) => line.length > APP_MAP_TEST_INTENT_LIMITS.maxIntentLength))
    return { kind: "invalid", issue: "Use at most 2,000 characters per step." } as const;
  const firstOther = lines.findIndex((line) => line && !parseLocalBrowserStep(line));
  if (firstOther >= 0) return { kind: "description", line: firstOther + 1 } as const;
  return { kind: "local", steps } as const;
}
