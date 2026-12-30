import { expect, it } from "vitest";
import { recordingObservation } from "./recording-observation";

it("clears an applied input and retains the server explanation for ambiguous observations", () => {
  const lost = { kind: "unknown", message: "No change was visible" } as const;
  expect(recordingObservation(lost).issue).toContain("Recording paused");
  expect(recordingObservation({ ...lost, observed: "applied" })).toEqual({ kind: "confirmed" });
  for (const observed of ["uncertain", "not-observed"] as const) {
    expect(recordingObservation({ ...lost, observed })).toEqual({
      kind: "unknown",
      issue: lost.message,
    });
  }
});
