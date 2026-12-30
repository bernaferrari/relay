import {
  type RecipeStep,
  type HumanCheckpointReason,
  sequenceAfterIsPlaceholder,
  isVerificationPhoneAlias,
  isLabSms,
  validPhoneCheckpoint,
  phoneCheckpointMessage,
} from "@relay/protocol";
import {
  isNumber,
  isObject,
  isString,
  parseTarget,
  stepErr,
} from "./recipe-validation-primitives.js";
import { parseCaptureSurfaceStep } from "./recipe-validation-support.js";
import { parseScreenshotReview } from "./recipe-validation-screenshot-review.js";

export function parseCheckpointStep(
  raw: Record<string, unknown>,
  kind: string,
  index: number,
): RecipeStep | undefined {
  switch (kind) {
    case "pause": {
      if (!isString(raw.message)) throw stepErr(index, "pause requires message: string");
      const reasons: HumanCheckpointReason[] = [
        "authentication",
        "consent",
        "verification",
        "captcha",
        "permission",
        "review",
        "other",
      ];
      if (raw.reason !== undefined && !reasons.includes(raw.reason as HumanCheckpointReason)) {
        throw stepErr(index, "pause.reason is invalid");
      }
      if (raw.resumeLabel !== undefined && !isString(raw.resumeLabel)) {
        throw stepErr(index, "pause.resumeLabel must be a string");
      }
      if (
        raw.timeoutMs !== undefined &&
        (!isNumber(raw.timeoutMs) ||
          !Number.isInteger(raw.timeoutMs) ||
          raw.timeoutMs < 1_000 ||
          raw.timeoutMs > 86_400_000)
      ) {
        throw stepErr(index, "pause.timeoutMs must be an integer from 1000 to 86400000");
      }
      let verifyAfter: Extract<RecipeStep, { kind: "pause" }>["verifyAfter"];
      if (raw.verifyAfter !== undefined) {
        if (!isObject(raw.verifyAfter)) {
          throw stepErr(index, "pause.verifyAfter must be an object");
        }
        const target = parseTarget(raw.verifyAfter.target, index, "pause.verifyAfter.target");
        if (!target.identifier && !target.ref && !target.label && !target.text) {
          throw stepErr(
            index,
            "pause.verifyAfter.target must have identifier, ref, label, or text",
          );
        }
        if (
          raw.verifyAfter.condition !== undefined &&
          raw.verifyAfter.condition !== "visible" &&
          raw.verifyAfter.condition !== "gone"
        ) {
          throw stepErr(index, 'pause.verifyAfter.condition must be "visible" or "gone"');
        }
        if (
          raw.verifyAfter.timeoutMs !== undefined &&
          (!isNumber(raw.verifyAfter.timeoutMs) ||
            !Number.isInteger(raw.verifyAfter.timeoutMs) ||
            raw.verifyAfter.timeoutMs < 1_000 ||
            raw.verifyAfter.timeoutMs > 900_000)
        ) {
          throw stepErr(
            index,
            "pause.verifyAfter.timeoutMs must be an integer from 1000 to 900000",
          );
        }
        verifyAfter = {
          target,
          ...(raw.verifyAfter.condition === "gone" ? { condition: "gone" as const } : {}),
          ...(isNumber(raw.verifyAfter.timeoutMs) ? { timeoutMs: raw.verifyAfter.timeoutMs } : {}),
        };
      }
      if (
        (raw.verificationPhone !== undefined || raw.labSms !== undefined) &&
        !validPhoneCheckpoint({
          verificationPhone: raw.verificationPhone,
          labSms: raw.labSms,
          reason: raw.reason,
          verifyAfter,
          optional: raw.optional,
        })
      )
        throw stepErr(index, phoneCheckpointMessage);
      return {
        kind: "pause",
        message: raw.message,
        ...(isLabSms(raw.labSms) ? { labSms: raw.labSms } : {}),
        ...(isVerificationPhoneAlias(raw.verificationPhone)
          ? { verificationPhone: raw.verificationPhone }
          : {}),
        ...(reasons.includes(raw.reason as HumanCheckpointReason)
          ? { reason: raw.reason as HumanCheckpointReason }
          : {}),
        ...(isString(raw.resumeLabel) && raw.resumeLabel.trim()
          ? { resumeLabel: raw.resumeLabel.trim() }
          : {}),
        ...(isNumber(raw.timeoutMs) ? { timeoutMs: raw.timeoutMs } : {}),
        ...(verifyAfter ? { verifyAfter } : {}),
      };
    }
    case "screenshot": {
      const review =
        raw.review === undefined ? undefined : parseScreenshotReview(raw.review, index);
      const step: Extract<RecipeStep, { kind: "screenshot" }> = {
        kind: "screenshot",
        ...(raw.caption !== undefined && isString(raw.caption) ? { caption: raw.caption } : {}),
        ...(review ? { review } : {}),
      };
      if (
        sequenceAfterIsPlaceholder({
          phase: step.review?.phase,
          lookFor: step.review?.lookFor,
          caption: step.caption,
          phases: step.review?.phases,
        })
      ) {
        throw stepErr(index, "Sequence after cannot be a loading placeholder");
      }
      return step;
    }
    case "capture-surface": {
      return parseCaptureSurfaceStep(raw, index);
    }
  }
}
