export type IosMutationOperation =
  | "app-open"
  | "app-close"
  | "url-open"
  | "press"
  | "long-press"
  | "fill"
  | "type"
  | "swipe"
  | "scroll"
  | "back"
  | "home"
  | "clipboard-write"
  | "clipboard-paste"
  | "clipboard-copy"
  | "app-switcher"
  | "rotate"
  | "keyboard"
  | "alert"
  | "settings"
  | "video";

export type IosMutationAttemptDiagnostic = {
  /** Monotonic per-device token so callers never attach an older command. */
  sequence: number;
  operation: IosMutationOperation;
  /** Native XCTest commands issued for this user/agent intention. Always one. */
  nativeAttempts: 1;
  outcome: "completed" | "selector-miss" | "selector-rejected" | "outcome-unknown";
  retry: {
    attempts: 0;
    decision: "not-needed" | "safe-selector-fallback" | "blocked";
    reason:
      | "native-command-completed"
      | "selector-was-not-dispatched"
      | "native-selector-rejected"
      | "native-command-outcome-unknown";
  };
  intervention: {
    required: boolean;
    action: "none" | "capture-current-screen-before-any-retry";
  };
  /**
   * Cancellation was observed only after Relay began the one native attempt.
   * It is evidence, not proof that XCTest did not receive the command.
   */
  cancellation?: {
    observedAfterAttemptStarted: true;
  };
  at: number;
};

/** A native reply's structured dispatch proof outranks its human message. */
export class IosNativeMutationError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly dispatched: "no" | "unknown",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "IosNativeMutationError";
  }
}

/** A typed, reviewable stop rather than an optimistic second device command. */
export class IosMutationOutcomeUnknownError extends Error {
  readonly iosMutation: IosMutationAttemptDiagnostic;
  readonly cause: unknown;
  readonly supervisedMutation?: { serial: string; mutationId: string };

  constructor(
    diagnostic: IosMutationAttemptDiagnostic,
    cause: unknown,
    supervisedMutation?: { serial: string; mutationId: string },
  ) {
    super(
      `The iOS ${diagnostic.operation} may already have reached the device. Relay did not retry it. Capture the current screen, review the outcome, then explicitly choose retry or repair.`,
    );
    this.name = "IosMutationOutcomeUnknownError";
    this.iosMutation = diagnostic;
    this.cause = cause;
    this.supervisedMutation = supervisedMutation;
  }
}

/** A structured native refusal proves no gesture occurred, but does not
 * authorize a different selector, coordinate fallback or optional recovery. */
export class IosMutationRejectedError extends Error {
  constructor(
    readonly iosMutation: IosMutationAttemptDiagnostic,
    readonly cause: IosNativeMutationError,
  ) {
    super(
      `The iOS ${iosMutation.operation} was rejected before input: ${cause.code}: ${cause.message}. Relay stopped without retrying.`,
    );
    this.name = "IosMutationRejectedError";
  }
}
