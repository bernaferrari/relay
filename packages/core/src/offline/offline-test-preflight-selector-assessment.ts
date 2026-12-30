/**
 * Offline selector assessment for one compiled Test step.
 *
 * The caller owns recipe traversal and finding aggregation; this module owns
 * the immutable selector/raw-tree decision for one step.
 */
import type {
  AppMapCompiledRawAccessibilityTargetProfile,
  AppMapCompiledRawAccessibilityVariant,
  NormalizedSemanticNode,
  OfflineTestPreflightEvidenceSource,
  OfflineTestPreflightFinding,
  OfflineTestPreflightSelector,
  RecipeStep,
} from "@relay/protocol";
import { preflightSemanticActivation } from "../device/semantic-activation-preflight.js";
import type { SnapshotNode } from "../device/device.js";
import { nodeMatchesTarget } from "../recipe/recipe-target-match.js";
import { goneSelectorAssessment } from "./offline-test-preflight-gone-selector.js";
import {
  rawCandidateLedger,
  rawSourceMetadata,
  rawSourceReferences,
  type OfflineTestPreflightRawEvidenceStatus,
  type OfflineTestPreflightRawSource,
} from "./offline-test-preflight-raw.js";
import {
  rawVariantLabel,
  rawVariantScopeLabels,
  scopeRawSourcesToRuntimeVariant,
} from "./offline-test-preflight-variant-scope.js";
import {
  boundedCandidates,
  excludesDynamicContent,
  matchesTarget,
  revealPositions,
  targetDescription,
  targetSummary,
  uniqueReferences,
} from "./offline-test-preflight-selector-utils.js";

export type SelectorAssessment = {
  selector: OfflineTestPreflightSelector;
  findings: OfflineTestPreflightFinding[];
  rawEvidenceRecapture?: {
    status: OfflineTestPreflightRawEvidenceStatus;
    sources: OfflineTestPreflightEvidenceSource[];
    variantScope?: OfflineTestPreflightSelector["rawVariantScope"];
  };
};

type AssessmentInput = {
  recipeId: string;
  step: Extract<RecipeStep, { kind: "tap" | "reveal" | "expect" | "wait-for" }>;
  screenId?: string;
  screenTitle?: string;
  observations: readonly { nodes: NormalizedSemanticNode[] }[];
  rawSources?: readonly OfflineTestPreflightRawSource[];
  rawEvidenceReferences?: readonly string[];
  rawEvidenceStatus?: OfflineTestPreflightRawEvidenceStatus;
  rawEvidenceDeclared?: boolean;
  rawVariants?: readonly AppMapCompiledRawAccessibilityVariant[];
  rawTargetProfiles?: readonly AppMapCompiledRawAccessibilityTargetProfile[];
  selectedTargetProfileId?: string;
  postTextMutation?: boolean;
};

type Base = Omit<OfflineTestPreflightSelector, "status" | "evidence">;
type RawBase = Omit<OfflineTestPreflightSelector, "status">;
type AvailableSource = OfflineTestPreflightRawSource & { nodes: readonly SnapshotNode[] };
type VariantDecision = ReturnType<typeof scopeRawSourcesToRuntimeVariant>;

function checksGone(step: AssessmentInput["step"]): boolean {
  const { target } = step;
  return (
    step.kind === "expect" &&
    step.condition === "gone" &&
    !target.relation &&
    Boolean(target.identifier || target.label || target.text)
  );
}

function reviewedFallback(step: AssessmentInput["step"]) {
  return (
    step.target.point?.fallbackPolicy === "reviewed" ||
    Boolean(step.target.point?.relativeTo) ||
    (step.kind === "tap" && Boolean(step.fallbackTargets?.length))
  );
}

export function selectorAssessment(input: AssessmentInput): SelectorAssessment {
  const { recipeId, step, screenId, screenTitle, rawSources = [] } = input;
  const target = step.target;
  const description = targetDescription(target);
  const positions = step.kind === "reveal" ? revealPositions(step) : undefined;
  const selectorBase: Base = {
    recipeId,
    ...(step.id ? { recipeStepId: step.id } : {}),
    ...(screenId ? { screenId } : {}),
    stepKind: step.kind,
    target: targetSummary(target),
    ...(positions ? { revealPositions: positions } : {}),
  };
  if (excludesDynamicContent(screenTitle, step)) {
    return {
      selector: {
        ...selectorBase,
        status: "excluded-dynamic-content",
        evidence: { kind: "dynamic-content-policy", references: [] },
        detail:
          "Shared Conversations content is intentionally dynamic; only its reviewed shell and entry/exit controls are checked.",
      },
      findings: [],
    };
  }
  if (
    target.point &&
    !target.identifier &&
    !target.ref &&
    !target.label &&
    !target.text &&
    !target.relation
  ) {
    return {
      selector: {
        ...selectorBase,
        status: "point-only",
        evidence: { kind: "none", references: [] },
        detail:
          "Only a recorded coordinate is available; no semantic target can be replayed offline.",
      },
      findings: [
        {
          severity: "warning",
          code: "point-only-selector",
          recipeId,
          ...(step.id ? { recipeStepId: step.id } : {}),
          message: `${description} has only a coordinate fallback; it cannot be proven across layout or locale changes.`,
        },
      ],
    };
  }

  const metadata = rawSourceMetadata(rawSources, input.rawEvidenceReferences ?? []);
  if (
    !input.rawEvidenceStatus &&
    !input.rawEvidenceDeclared &&
    !rawSources.length &&
    !metadata.length
  )
    return assessObservations(input, selectorBase);
  return assessRawEvidence(input, selectorBase, metadata);
}

function assessObservations(input: AssessmentInput, selectorBase: Base): SelectorAssessment {
  const { recipeId, step, screenId, observations } = input;
  const target = step.target;
  const description = targetDescription(target);
  const hasReviewedFallback = reviewedFallback(step);
  const revealReferences = uniqueReferences(
    (selectorBase.revealPositions ?? []).map(
      (position) => `surface:${position.surfaceId}#capture:${position.captureId}`,
    ),
  );
  const normalizedReferences = [
    screenId ? `screen:${screenId}:observation` : "compiled:screen-observation",
  ];
  const evidence: OfflineTestPreflightSelector["evidence"] = revealReferences.length
    ? { kind: "reveal-plan", references: revealReferences }
    : { kind: "screen-observation", references: normalizedReferences };
  if (!observations.length) {
    return {
      selector: {
        ...selectorBase,
        status: "source-observation-missing",
        evidence: {
          kind: revealReferences.length ? "reveal-plan" : "none",
          references: revealReferences,
        },
        detail: "No frozen source accessibility observation is available for this selector.",
      },
      findings: [
        {
          severity: "warning",
          code: "source-observation-missing",
          recipeId,
          ...(step.id ? { recipeStepId: step.id } : {}),
          message: `${description} has no frozen source accessibility observation for offline verification.`,
        },
      ],
    };
  }

  // Preserve every occurrence. The normalized identity projection deliberately
  // omits geometry and parentage, so two identical rows are still ambiguous
  // offline; collapsing them would turn an unsafe activation into a fake pass.
  if (checksGone(step))
    return goneSelectorAssessment({
      base: selectorBase,
      evidence: { kind: "screen-observation", references: normalizedReferences },
      observations,
    });
  const matches = observations.flatMap((observation) => matchesTarget(observation.nodes, target));
  if (!matches.length) {
    return {
      selector: {
        ...selectorBase,
        status: "absent",
        evidence,
      },
      findings: [
        {
          severity: hasReviewedFallback ? "warning" : "blocker",
          code: "selector-absent",
          recipeId,
          ...(step.id ? { recipeStepId: step.id } : {}),
          message: `${description} is absent from every frozen source accessibility observation${hasReviewedFallback ? "; a reviewed fallback needs live confirmation" : ""}.`,
        },
      ],
    };
  }
  if (target.relation) {
    return {
      selector: {
        ...selectorBase,
        status: "needs-raw-tree",
        evidence,
        candidates: boundedCandidates(matches),
        detail:
          "The sibling relationship needs raw-tree structure before it can be proved offline.",
      },
      findings: [
        {
          severity: "warning",
          code: "selector-needs-raw-tree",
          recipeId,
          ...(step.id ? { recipeStepId: step.id } : {}),
          message: `${description} has a visible anchor, but its sibling relationship needs a raw accessibility tree to prove offline.`,
          candidates: boundedCandidates(matches),
        },
      ],
    };
  }
  if (matches.length > 1) {
    return {
      selector: {
        ...selectorBase,
        status: "ambiguous",
        evidence,
        candidates: boundedCandidates(matches),
        detail: `${matches.length} frozen semantic candidates matched.`,
      },
      findings: [
        {
          // The normalized evidence deliberately drops bounds and parentage. It
          // can flag repeated copy, but it cannot prove that two copies are two
          // independently tappable rows (Compose frequently emits a heading and
          // a row). Raw-tree geometry is required before this becomes a block.
          severity: "warning",
          code: "selector-ambiguous",
          recipeId,
          ...(step.id ? { recipeStepId: step.id } : {}),
          message: `${description} matches ${matches.length} frozen semantic candidates and needs raw-tree geometry to distinguish them${hasReviewedFallback ? "; a reviewed fallback also exists" : ""}.`,
          candidates: boundedCandidates(matches),
        },
      ],
    };
  }
  return {
    selector: {
      ...selectorBase,
      status: "resolved",
      evidence,
      candidates: boundedCandidates(matches),
    },
    findings: [],
  };
}

function assessRawEvidence(
  input: AssessmentInput,
  base: Base,
  metadata: OfflineTestPreflightEvidenceSource[],
): SelectorAssessment {
  const {
    rawSources = [],
    rawVariants,
    rawTargetProfiles,
    selectedTargetProfileId,
    screenId,
    step,
  } = input;
  const available = rawSources.filter((source): source is AvailableSource =>
    Boolean(source.nodes?.length),
  );
  const unavailable =
    input.rawEvidenceStatus ??
    (available.length ? undefined : rawSources.length ? "unreadable" : "missing");
  const decision = scopeRawSourcesToRuntimeVariant({
    sources: unavailable ? rawSources : available,
    target: step.target,
    ...(rawVariants ? { variants: rawVariants } : {}),
    ...(rawTargetProfiles ? { targetProfiles: rawTargetProfiles } : {}),
    ...(selectedTargetProfileId ? { selectedTargetProfileId } : {}),
  });
  const references = rawSourceReferences(metadata);
  const rawBase: RawBase = {
    ...base,
    evidence: {
      kind: "raw-accessibility-tree",
      references: references.length
        ? references
        : [
            screenId
              ? `screen:${screenId}:raw-accessibility-tree`
              : "compiled:raw-accessibility-tree",
          ],
      ...(metadata.length ? { sources: metadata } : {}),
    },
    ...(decision.scope ? { rawVariantScope: structuredClone(decision.scope) } : {}),
  };
  // A stale or unreadable source can establish provenance but never an activation.
  if (unavailable) {
    return (
      selectionFailure(rawBase, decision, selectedTargetProfileId, false) ??
      unavailableEvidence(rawBase, unavailable)
    );
  }
  const attempts = scopedAttempts(available, step.target, decision);
  const withLedger = { ...rawBase, ...attempts.ledger };
  return (
    selectionFailure(withLedger, decision, selectedTargetProfileId, true) ??
    assessPresence(withLedger, step, attempts.presenceSources) ??
    assessActivation(input, withLedger, decision, attempts)
  );
}

function rawBlocker(
  base: RawBase,
  status: OfflineTestPreflightSelector["status"],
  code: OfflineTestPreflightFinding["code"],
  detail: string,
  message: string,
): SelectorAssessment {
  return {
    selector: { ...base, status, detail },
    findings: [
      {
        severity: "blocker",
        code,
        recipeId: base.recipeId,
        ...(base.recipeStepId ? { recipeStepId: base.recipeStepId } : {}),
        ...(base.screenId ? { screenId: base.screenId } : {}),
        ...(base.evidence.sources ? { evidence: base.evidence.sources } : {}),
        message,
      },
    ],
  };
}

function selectionFailure(
  base: RawBase,
  decision: VariantDecision,
  selectedTargetProfileId: string | undefined,
  hasTree: boolean,
): SelectorAssessment | undefined {
  const candidates = rawVariantScopeLabels(decision.scope);
  const description = targetDescription(base.target);
  if (decision.state === "selection-required") {
    const detail = hasTree
      ? `Raw evidence spans multiple target/locale variants (${candidates || "unknown variants"}). Select a runtime target profile before Relay can prove this selector; it will not infer locale from visible text.`
      : `No raw accessibility tree can be scoped until a runtime target profile is selected from ${candidates || "the frozen Variants"}. Relay will not infer locale from visible text.`;
    return rawBlocker(
      base,
      "variant-selection-required",
      "raw-evidence-variant-selection-required",
      detail,
      `${description} cannot be proven until a runtime target profile is selected; frozen candidates are ${candidates || "unidentified"}.`,
    );
  }
  if (decision.state === "selection-missing") {
    return rawBlocker(
      base,
      "variant-incompatible",
      "raw-evidence-variant-recapture-required",
      `Selected runtime target profile ${selectedTargetProfileId} does not resolve to one frozen target identity for this screen. Retarget preflight to ${candidates || "a captured variant"}, or repair or recapture the selected profile.`,
      `${description} cannot resolve selected target profile ${selectedTargetProfileId} to one frozen target identity; retarget preflight, or repair or recapture that profile before relying on offline raw evidence.`,
    );
  }
}

function unavailableEvidence(
  base: RawBase,
  status: OfflineTestPreflightRawEvidenceStatus,
): SelectorAssessment {
  const selectedVariant = base.rawVariantScope?.selectedVariant;
  const detail =
    status === "missing"
      ? `No immutable raw accessibility tree is available for this selector${selectedVariant ? ` on selected runtime Variant ${rawVariantLabel(selectedVariant)}` : ""}.`
      : status === "unreadable"
        ? `The immutable raw accessibility tree failed its byte, hash, or JSON integrity check${selectedVariant ? ` for selected runtime Variant ${rawVariantLabel(selectedVariant)}` : ""}.`
        : `The immutable raw accessibility tree is not bound to this Variant's current observation${selectedVariant ? ` for selected runtime Variant ${rawVariantLabel(selectedVariant)}` : ""}.`;
  return {
    selector: { ...base, status: "raw-evidence-unavailable", detail },
    findings: [],
    rawEvidenceRecapture: {
      status,
      sources: base.evidence.sources ?? [],
      ...(base.rawVariantScope ? { variantScope: structuredClone(base.rawVariantScope) } : {}),
    },
  };
}

// Keep every tree in the diagnostic ledger, even when only a subset can
// establish presence or activation on the selected runtime variant.
function scopedAttempts(
  sources: AvailableSource[],
  target: AssessmentInput["step"]["target"],
  decision: VariantDecision,
) {
  const all = sources.map((source) => ({
    source,
    attempt: preflightSemanticActivation([...source.nodes], target),
  }));
  const resolutions = new Map(
    all.flatMap(({ source, attempt }) =>
      attempt.status === "proven" ? [[source, attempt.resolution] as const] : [],
    ),
  );
  const ledger = rawCandidateLedger({ sources, target, resolutions });
  const selected = decision.scope?.selectedVariant;
  const sameVariant = (source: AvailableSource) => {
    const variant = source.source.variant;
    return (
      decision.state !== "selected" ||
      Boolean(
        selected &&
        variant &&
        selected.id === variant.id &&
        selected.targetProfileId === variant.targetProfileId &&
        selected.targetId === variant.targetId &&
        selected.platform === variant.platform &&
        selected.viewport?.width === variant.viewport?.width &&
        selected.viewport?.height === variant.viewport?.height,
      )
    );
  };
  const stableMethod = target.relation ? "relation" : "identifier";
  const attempts = all.filter(
    ({ source, attempt }) =>
      decision.compatibleSources.includes(source) &&
      (sameVariant(source) ||
        attempt.status !== "proven" ||
        attempt.resolution.method === stableMethod),
  );
  return {
    attempts,
    presenceSources: attempts.map(({ source }) => source).filter(sameVariant),
    incompatibleProven: all.some(
      (entry) => entry.attempt.status === "proven" && !attempts.includes(entry),
    ),
    ledger: {
      ...(ledger.candidates.length ? { rawCandidates: ledger.candidates } : {}),
      ...(ledger.count ? { rawCandidateCount: ledger.count } : {}),
    },
  };
}

type ScopedAttempts = ReturnType<typeof scopedAttempts>;

// Presence and disappearance are read-only checks. A disabled control or
// paragraph can satisfy either check without supplying a unique tap point.
function assessPresence(
  base: RawBase,
  step: AssessmentInput["step"],
  sources: AvailableSource[],
): SelectorAssessment | undefined {
  if (!sources.length || step.target.relation) return undefined;
  if (checksGone(step)) {
    return goneSelectorAssessment({
      base,
      evidence: base.evidence,
      observations: sources.map((source) => ({
        nodes: source.nodes.map((node) => ({ ...node, role: node.role ?? node.type ?? "" })),
      })),
    });
  }
  if (step.kind !== "wait-for" && !(step.kind === "expect" && step.condition === "visible"))
    return undefined;
  const present = sources.some((source) =>
    source.nodes.some(
      (node) => node.visibleToUser !== false && nodeMatchesTarget(node, step.target),
    ),
  );
  if (!present)
    return rawBlocker(
      base,
      "absent",
      "selector-absent",
      "The target is missing from the recorded screen.",
      `${targetDescription(step.target)} is missing from the recorded screen.`,
    );
  return {
    selector: {
      ...base,
      status: "resolved",
      detail: "The target appears in the recording. Visibility is checked again during replay.",
    },
    findings: [],
  };
}

function assessActivation(
  input: AssessmentInput,
  base: RawBase,
  decision: VariantDecision,
  scoped: ScopedAttempts,
): SelectorAssessment {
  const { attempts, incompatibleProven } = scoped;
  const proven = attempts.find(({ attempt }) => attempt.status === "proven");
  if (proven?.attempt.status === "proven") {
    const { resolution } = proven.attempt;
    return {
      selector: {
        ...base,
        status: "resolved",
        resolution: {
          method: resolution.method,
          ...(resolution.activation ? { activation: resolution.activation } : {}),
          snapshotBounds: { ...resolution.bounds },
          provenance: structuredClone(proven.source.source),
        },
      },
      findings: [],
    };
  }
  if (decision.state === "selected" && (incompatibleProven || attempts.length === 0)) {
    const selected = decision.scope?.selectedVariant;
    const selectedLabel = selected
      ? rawVariantLabel(selected)
      : (input.selectedTargetProfileId ?? "selected profile");
    const incompatible = (decision.scope?.candidates ?? [])
      .filter((candidate) => candidate.compatibility === "incompatible")
      .map((candidate) => `${rawVariantLabel(candidate.variant)}: ${candidate.reason}`)
      .join(", ");
    const detail = incompatibleProven
      ? `Only an incompatible raw Variant proves this selector. ${selectedLabel} remains the selected runtime Variant; ${incompatible || "the candidate crosses an unproven variant boundary"}.`
      : `No compatible raw tree is available for selected runtime Variant ${selectedLabel}; ${incompatible || "capture or retarget is required"}.`;
    return rawBlocker(
      base,
      "variant-incompatible",
      "raw-evidence-variant-recapture-required",
      detail,
      `${targetDescription(input.step.target)} is not proven for selected runtime Variant ${selectedLabel}; recapture that Variant or retarget this selector to an explicit stable identifier/relation.`,
    );
  }
  return blockedActivation(input, base, scoped);
}

function blockedActivation(
  input: AssessmentInput,
  base: RawBase,
  scoped: ScopedAttempts,
): SelectorAssessment {
  const { step, postTextMutation, recipeId } = input;
  const { target } = step;
  const description = targetDescription(target);
  const hasReviewedFallback = reviewedFallback(step);
  const blocked = scoped.attempts
    .map(({ attempt }) => attempt)
    .filter((attempt) => attempt.status === "blocked");
  const ambiguous = blocked.find((attempt) => attempt.code === "ambiguous");
  const headingOnly = blocked.find((attempt) => attempt.code === "heading-only-noop");
  const detail = ambiguous?.detail ?? headingOnly?.detail ?? blocked[0]?.detail;
  const needsPostTextCheck =
    postTextMutation &&
    step.kind === "tap" &&
    !ambiguous &&
    !target.relation &&
    scoped.presenceSources.some((source) => {
      const matches = source.nodes.filter(
        (node) =>
          matchesTarget([{ ...node, role: node.role ?? node.type ?? "" }], target).length > 0,
      );
      const candidate = matches.length === 1 ? matches[0] : undefined;
      return Boolean(
        candidate?.enabled === false &&
        candidate.hittable === true &&
        candidate.rect &&
        candidate.rect.width > 0 &&
        candidate.rect.height > 0,
      );
    });
  return {
    selector: { ...base, status: ambiguous ? "ambiguous" : "absent", detail },
    findings: [
      {
        severity: needsPostTextCheck || hasReviewedFallback ? "warning" : "blocker",
        code: ambiguous ? "selector-ambiguous" : "selector-absent",
        recipeId,
        ...(step.id ? { recipeStepId: step.id } : {}),
        ...(base.evidence.sources ? { evidence: base.evidence.sources } : {}),
        message: needsPostTextCheck
          ? `${description} is disabled in the saved initial screen. A preceding text entry may enable it; Relay must resolve and check it again before clicking.`
          : `${description} cannot be activated from frozen raw accessibility evidence${detail ? `: ${detail}` : ""}${hasReviewedFallback ? "; a reviewed fallback needs live confirmation" : ""}.`,
      },
    ],
  };
}
