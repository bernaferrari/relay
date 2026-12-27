import { stepErr } from "./recipe-validation-support.js";

const STEP_METADATA_FIELDS = [
  "id",
  "coverage",
  "group",
  "evidence",
  "recordedEntrance",
  "note",
  "reviewedExternalEffects",
  "optional",
  "check",
  "when",
  "leftoverSkip",
] as const;

const ORDINARY_STEP_FIELDS: Record<string, readonly string[]> = {
  tap: [
    "kind",
    "browserExact",
    "target",
    "expectedApp",
    "fallbackTargets",
    "navigationContract",
    "gesture",
    "tapCount",
    "intervalMs",
    "durationMs",
    ...STEP_METADATA_FIELDS,
  ],
  type: ["kind", "text", "target", "mode", ...STEP_METADATA_FIELDS],
  key: ["kind", "key", ...STEP_METADATA_FIELDS],
  sleep: ["kind", "ms", ...STEP_METADATA_FIELDS],
  swipe: ["kind", "from", "to", "durationMs", ...STEP_METADATA_FIELDS],
  "wait-for": ["kind", "target", "timeoutMs", ...STEP_METADATA_FIELDS],
  scroll: ["kind", "direction", "amount", "until", "maxAttempts", ...STEP_METADATA_FIELDS],
  hover: ["kind", "target", ...STEP_METADATA_FIELDS],
  select: ["kind", "target", "option", ...STEP_METADATA_FIELDS],
  "press-key": ["kind", "key", "modifiers", ...STEP_METADATA_FIELDS],
  drag: ["kind", "from", "to", ...STEP_METADATA_FIELDS],
  "upload-file": ["kind", "file", "target", ...STEP_METADATA_FIELDS],
  "switch-tab": ["kind", "index", "url", ...STEP_METADATA_FIELDS],
  expect: ["kind", "browserExact", "target", "condition", "timeoutMs", ...STEP_METADATA_FIELDS],
  screenshot: ["kind", "caption", "review", ...STEP_METADATA_FIELDS],
  "assert-layout": ["kind", "relation", "first", "second", "timeoutMs", ...STEP_METADATA_FIELDS],
  "capture-surface": [
    "kind",
    "screenId",
    "screenTitle",
    "variantId",
    "surfaceId",
    "baselineCaptureId",
    "reason",
    "maxScrolls",
    "forceRecapture",
    "baselineTrust",
    "baselineTrustReason",
    "documentOrigin",
    "documentOriginProof",
    "reviewedDocumentOrigin",
    "baseline",
    ...STEP_METADATA_FIELDS,
  ],
  tour: [
    "kind",
    "depth",
    "screenshot",
    "captureOrigin",
    "originVerifiedBySetup",
    "maxStops",
    "excludeLanguageRows",
    "originScreenId",
    "originTitle",
    "originFingerprint",
    "originAliases",
    "originObservations",
    "preludeStartFingerprint",
    "preludeStartAliases",
    "preludeSteps",
    "fallbackStops",
    "landmarkStops",
    "returnAfterLast",
    "scrollSearch",
    ...STEP_METADATA_FIELDS,
  ],
};

export function assertKnownStepFields(
  raw: Record<string, unknown>,
  index: number,
  kind: string,
): void {
  const allowed = ORDINARY_STEP_FIELDS[kind];
  if (!allowed) return;
  const known = new Set<string>(allowed);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw stepErr(index, `unknown field: ${key}`);
  }
}
