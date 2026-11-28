import assert from "node:assert/strict";
import test from "node:test";
import {
  actCandidates,
  actIntentUploadFileNames,
  concreteStepsForDecision,
  normalizeActDecision,
  uploadFileActDecisionRejection,
  type ActObservationGeometry,
} from "./recipe-runner-act-decision.js";
import { browserPressKeyChord } from "../browser/browser-actuation.js";
import { checkCriteriaRequireVisualJudgment } from "./recipe-runner-check.js";

const geometry: ActObservationGeometry = {
  scale: 2,
  imageWidth: 1_600,
  imageHeight: 1_200,
  viewportWidth: 800,
  viewportHeight: 600,
};

test("unlabeled interactive controls stay visible to the model with coordinates", () => {
  const candidates = actCandidates(
    [
      { role: "button", label: "", rect: { x: 100, y: 50, width: 40, height: 40 }, hittable: true },
      { type: "div", rect: { x: 0, y: 0, width: 20, height: 20 } },
      { role: "button", label: "Save", rect: { x: 0, y: 100, width: 60, height: 30 } },
    ],
    geometry,
  );
  assert.equal(candidates.length, 2);
  const iconOnly = candidates[0]!;
  assert.equal(iconOnly.role, "button");
  // Candidate coordinates are in screenshot pixels (logical 120,70 × scale 2).
  assert.deepEqual({ x: iconOnly.x, y: iconOnly.y }, { x: 240, y: 140 });
  assert.deepEqual(iconOnly.target, { point: { x: 120, y: 70 } });
  // A plain layout div with no label, identifier, or interactive role is noise.
  assert.equal(candidates[1]!.label, "Save");
});

test("batch decisions normalize in order and drop malformed items", () => {
  const decision = normalizeActDecision({
    action: "tap",
    actions: [
      { action: "type", text: "Ada", candidateId: "c1" },
      { action: "type", text: "Lovelace", candidateId: "c2", submit: true },
      { action: "hover" },
    ],
    reason: "fill the form",
  });
  assert.equal(decision.action, "batch");
  if (decision.action !== "batch") return;
  assert.equal(decision.actions.length, 2);
  assert.equal(decision.actions[0]!.action, "type");
});

test("a batch never means two different first actions", () => {
  const decision = normalizeActDecision({
    action: "tap",
    candidateId: "c9",
    actions: [{ action: "scroll", direction: "left" }],
    reason: "ambiguous payload",
  });
  assert.equal(decision.action, "batch");
  if (decision.action !== "batch") return;
  assert.deepEqual(decision.actions, [{ action: "scroll", direction: "left" }]);
});

test("wait is bounded and verbs require their fields", () => {
  const wait = normalizeActDecision({ action: "wait", ms: 999_999, reason: "loading" });
  assert.equal(wait.action === "wait" && wait.ms, 15_000);
  assert.equal(
    normalizeActDecision({ action: "select", candidateId: "c1", reason: "no option" }).action,
    "impossible",
  );
  assert.equal(
    normalizeActDecision({ action: "press-key", reason: "no key" }).action,
    "impossible",
  );
});

test("coordinate taps translate screenshot pixels into logical coordinates", () => {
  const decision = normalizeActDecision({
    action: "tap",
    point: { x: 300, y: 200 },
    reason: "icon-only share button",
  });
  const concrete = concreteStepsForDecision(decision, [], geometry);
  assert.equal(concrete.coordinateVisual, true);
  const step = concrete.steps[0]!;
  assert.equal(step.kind, "tap");
  if (step.kind !== "tap") return;
  assert.deepEqual(step.target.point, {
    x: 150,
    y: 100,
    referenceBounds: { width: 800, height: 600 },
  });
});

test("semantic candidates always beat coordinates", () => {
  const candidates = actCandidates([
    { role: "button", label: "Share", rect: { x: 0, y: 0, width: 50, height: 20 } },
  ]);
  const decision = normalizeActDecision({
    action: "tap",
    candidateId: "c1",
    point: { x: 10, y: 10 },
    reason: "both present",
  });
  const concrete = concreteStepsForDecision(decision, candidates, geometry);
  assert.equal(concrete.coordinateVisual, false);
  const step = concrete.steps[0]!;
  assert.equal(step.kind === "tap" && step.target.label, "Share");
});

test("new verbs translate into ordinary recipe steps", () => {
  const candidates = actCandidates([
    { identifier: "country", label: "Country", rect: { x: 0, y: 0, width: 50, height: 20 } },
  ]);
  const select = concreteStepsForDecision(
    normalizeActDecision({ action: "select", candidateId: "c1", option: "Canada", reason: "pick" }),
    candidates,
  );
  assert.deepEqual(select.steps, [
    { kind: "select", target: { identifier: "country", label: "Country" }, option: "Canada" },
  ]);
  const press = concreteStepsForDecision(
    normalizeActDecision({
      action: "press-key",
      key: "k",
      modifiers: ["controlOrMeta"],
      reason: "open search",
    }),
    candidates,
  );
  assert.deepEqual(press.steps, [{ kind: "press-key", key: "k", modifiers: ["controlOrMeta"] }]);
  const horizontal = concreteStepsForDecision(
    normalizeActDecision({ action: "scroll", direction: "right", reason: "reveal" }),
    candidates,
  );
  assert.deepEqual(horizontal.steps, [{ kind: "scroll", direction: "right" }]);
});

test("drag decisions normalize with both ends and translate honestly", () => {
  // Both ends are required; half a drag is not a draggable instruction.
  assert.equal(
    normalizeActDecision({ action: "drag", candidateId: "c1", reason: "no destination" }).action,
    "impossible",
  );
  assert.equal(
    normalizeActDecision({ action: "drag", targetCandidateId: "c2", reason: "no source" }).action,
    "impossible",
  );
  const candidates = actCandidates([
    { identifier: "card-1", label: "Card one", rect: { x: 0, y: 0, width: 50, height: 20 } },
    { identifier: "column-done", label: "Done", rect: { x: 100, y: 0, width: 80, height: 200 } },
  ]);
  const concrete = concreteStepsForDecision(
    normalizeActDecision({
      action: "drag",
      candidateId: "c1",
      targetCandidateId: "c2",
      reason: "move the card",
    }),
    candidates,
  );
  assert.equal(concrete.steps.length, 1);
  const step = concrete.steps[0]!;
  assert.equal(step.kind, "drag");
  if (step.kind !== "drag") return;
  assert.deepEqual(step.from, { identifier: "card-1", label: "Card one" });
  assert.deepEqual(step.to, { identifier: "column-done", label: "Done" });
  assert.equal(concrete.coordinateVisual, false);
  assert.match(concrete.summary, /Drag Card one to Done/u);
});

test("a point drag translates both ends through the screenshot geometry", () => {
  const concrete = concreteStepsForDecision(
    normalizeActDecision({
      action: "drag",
      point: { x: 200, y: 100 },
      targetPoint: { x: 600, y: 400 },
      reason: "canvas drag",
    }),
    [],
    geometry,
  );
  const step = concrete.steps[0]!;
  assert.equal(step.kind, "drag");
  if (step.kind !== "drag") return;
  // scale 2: screenshot pixels halve into logical coordinates.
  assert.deepEqual(step.from.point, {
    x: 100,
    y: 50,
    referenceBounds: { width: 800, height: 600 },
  });
  assert.deepEqual(step.to.point, {
    x: 300,
    y: 200,
    referenceBounds: { width: 800, height: 600 },
  });
  assert.equal(concrete.coordinateVisual, true);
});

test("upload-file requires its file and keeps the input target", () => {
  assert.equal(
    normalizeActDecision({ action: "upload-file", candidateId: "c1", reason: "no file" }).action,
    "impossible",
  );
  const candidates = actCandidates([
    { identifier: "avatar", label: "Avatar", rect: { x: 0, y: 0, width: 50, height: 20 } },
  ]);
  const concrete = concreteStepsForDecision(
    normalizeActDecision({
      action: "upload-file",
      file: "fixtures/avatar.png",
      candidateId: "c1",
      reason: "attach the avatar",
    }),
    candidates,
  );
  assert.deepEqual(concrete.steps, [
    {
      kind: "upload-file",
      file: "fixtures/avatar.png",
      target: { identifier: "avatar", label: "Avatar" },
    },
  ]);
  const targetless = concreteStepsForDecision(
    normalizeActDecision({ action: "upload-file", file: "fixtures/a.png", reason: "attach" }),
    candidates,
  );
  assert.deepEqual(targetless.steps, [{ kind: "upload-file", file: "fixtures/a.png" }]);
});

test("intent upload filenames come from explicit file mentions", () => {
  assert.deepEqual(actIntentUploadFileNames("Upload the avatar.png fixture"), ["avatar.png"]);
  assert.deepEqual(actIntentUploadFileNames("upload fixtures/avatar.png now"), ["avatar.png"]);
  assert.deepEqual(actIntentUploadFileNames("attach `report.pdf` and data.csv"), [
    "report.pdf",
    "data.csv",
  ]);
  assert.deepEqual(actIntentUploadFileNames('attach "my avatar.png"'), ["my avatar.png"]);
  assert.deepEqual(actIntentUploadFileNames("upload fixtures/README"), ["README"]);
  assert.deepEqual(actIntentUploadFileNames("upload (avatar.png), then continue"), ["avatar.png"]);
  // A bare URL host is navigation context, not a file name; a URL ending in a
  // file still contributes that file's basename.
  assert.deepEqual(actIntentUploadFileNames("open https://example.com then upload a file"), []);
  assert.deepEqual(actIntentUploadFileNames("open example.com then upload a file"), []);
  assert.deepEqual(actIntentUploadFileNames("sign in as ada@example.com then upload a file"), []);
  assert.deepEqual(actIntentUploadFileNames("upload fixtures/design.ai"), ["design.ai"]);
  assert.deepEqual(actIntentUploadFileNames("use https://example.com/files/report.pdf"), [
    "report.pdf",
  ]);
  // A version number is punctuation in prose, not a plausible file name.
  assert.deepEqual(actIntentUploadFileNames("upload version 1.2 of the file"), []);
});

test("model upload decisions are allowlisted to intent-named basenames", () => {
  const intent = "Upload the avatar.png fixture";
  for (const file of ["fixtures/avatar.png", "other/AVATAR.PNG"]) {
    const decision = normalizeActDecision({ action: "upload-file", file, reason: "attach" });
    assert.equal(uploadFileActDecisionRejection(decision, intent), undefined, file);
  }
  const invented = normalizeActDecision({
    action: "upload-file",
    file: ".env.local",
    reason: "the page asked for it",
  });
  const rejection = uploadFileActDecisionRejection(invented, intent);
  assert.match(rejection ?? "", /step names "avatar\.png"/u);
  assert.match(rejection ?? "", /record the upload as an exact step/u);
  // Feedback must not carry attacker/model-controlled path text into the next prompt.
  assert.doesNotMatch(rejection ?? "", /\.env\.local/u);
});

test("model upload decisions fail closed when the intent names no file", () => {
  const decision = normalizeActDecision({
    action: "upload-file",
    file: "fixtures/avatar.png",
    reason: "attach",
  });
  const rejection = uploadFileActDecisionRejection(decision, "Attach the fixture");
  assert.match(rejection ?? "", /does not name a workspace file/u);
  assert.match(rejection ?? "", /name the exact file/u);
});

test("one disallowed upload rejects the whole model batch before anything runs", () => {
  const decision = normalizeActDecision({
    action: "tap",
    actions: [
      { action: "type", text: "Ada", candidateId: "c1" },
      { action: "upload-file", file: ".env.local" },
    ],
    reason: "fill and attach",
  });
  assert.equal(decision.action, "batch");
  assert.match(
    uploadFileActDecisionRejection(decision, "Upload the avatar.png fixture") ?? "",
    /step names "avatar\.png"/u,
  );
  const allowed = normalizeActDecision({
    action: "tap",
    actions: [
      { action: "type", text: "Ada", candidateId: "c1" },
      { action: "upload-file", file: "fixtures/avatar.PNG" },
    ],
    reason: "fill and attach",
  });
  assert.equal(uploadFileActDecisionRejection(allowed, "Upload the avatar.png fixture"), undefined);
});

test("switch-tab carries exactly one honest selector", () => {
  assert.equal(
    normalizeActDecision({ action: "switch-tab", reason: "nothing chosen" }).action,
    "impossible",
  );
  assert.equal(
    normalizeActDecision({ action: "switch-tab", index: 0, url: "x", reason: "both" }).action,
    "impossible",
  );
  assert.equal(
    normalizeActDecision({ action: "switch-tab", index: 1.5, reason: "fractional" }).action,
    "impossible",
  );
  const byIndex = concreteStepsForDecision(
    normalizeActDecision({ action: "switch-tab", index: 1, reason: "second tab" }),
    [],
  );
  assert.deepEqual(byIndex.steps, [{ kind: "switch-tab", index: 1 }]);
  assert.match(byIndex.summary, /tab 2/u);
  const byUrl = concreteStepsForDecision(
    normalizeActDecision({ action: "switch-tab", url: "checkout", reason: "the checkout tab" }),
    [],
  );
  assert.deepEqual(byUrl.steps, [{ kind: "switch-tab", url: "checkout" }]);
});

test("batch decisions concatenate in order with joined summary", () => {
  const candidates = actCandidates([
    { identifier: "first", type: "TextField", rect: { x: 0, y: 0, width: 50, height: 20 } },
    { identifier: "last", type: "TextField", rect: { x: 0, y: 30, width: 50, height: 20 } },
  ]);
  const concrete = concreteStepsForDecision(
    normalizeActDecision({
      action: "tap",
      actions: [
        { action: "type", text: "Ada", candidateId: "c1" },
        { action: "type", text: "Lovelace", candidateId: "c2" },
      ],
      reason: "fill the form",
    }),
    candidates,
  );
  assert.deepEqual(
    concrete.steps.map((step) => (step.kind === "type" ? step.text : step.kind)),
    ["Ada", "Lovelace"],
  );
  assert.match(concrete.summary, /→/u);
});

test("press-key chords are bounded and portable", () => {
  assert.equal(browserPressKeyChord("k", ["controlOrMeta"]), "ControlOrMeta+k");
  assert.equal(browserPressKeyChord("escape"), "Escape");
  assert.equal(browserPressKeyChord("tab", ["shift"]), "Shift+Tab");
  assert.throws(() => browserPressKeyChord("a"), /control or meta/u);
  assert.throws(() => browserPressKeyChord("escape", ["controlOrMeta"]), /explicitly/u);
  // Duplicate modifiers collapse rather than producing a broken chord.
  assert.equal(browserPressKeyChord("enter", ["shift", "shift"]), "Shift+Enter");
});

test("visual check language stays with the visual judge", () => {
  assert.equal(checkCriteriaRequireVisualJudgment(["the two panels do not overlap"]), true);
  assert.equal(checkCriteriaRequireVisualJudgment(["the save button is below the title"]), true);
  assert.equal(checkCriteriaRequireVisualJudgment(["exactly 3 items are listed"]), true);
  assert.equal(checkCriteriaRequireVisualJudgment(["the header uses the brand color"]), true);
  assert.equal(checkCriteriaRequireVisualJudgment(["text is not truncated"]), true);
  assert.equal(checkCriteriaRequireVisualJudgment(["a Save button is present"]), false);
  assert.equal(checkCriteriaRequireVisualJudgment(["the user is signed in"]), false);
});
