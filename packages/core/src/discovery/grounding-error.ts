export type GroundingCandidate = {
  label?: string;
  identifier?: string;
  point?: { x: number; y: number };
  reason?: string;
};

export class GroundingError extends Error {
  readonly candidates: GroundingCandidate[];
  readonly code = "grounding_failed" as const;

  constructor(message: string, candidates: GroundingCandidate[] = []) {
    super(message);
    this.name = "GroundingError";
    this.candidates = candidates;
  }

  toJSON(): Record<string, unknown> {
    return {
      ok: false,
      code: this.code,
      error: this.message,
      candidates: this.candidates,
    };
  }
}
