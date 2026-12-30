import assert from "node:assert/strict";
import test from "node:test";
import { selectorAssessment } from "./offline-test-preflight-selector-assessment.js";

test("unavailable raw evidence cannot borrow a matching normalized observation or stale raw nodes", () => {
  const source = { reference: "relay-evidence://checkout" };
  const nodes = [
    {
      role: "button",
      label: "Pay",
      enabled: true,
      hittable: true,
      rect: { x: 0, y: 0, width: 100, height: 50 },
    },
  ];
  const input = {
    recipeId: "checkout",
    step: { kind: "tap" as const, target: { label: "Pay" } },
    observations: [{ nodes }],
  };
  assert.equal(selectorAssessment(input).selector.status, "resolved");
  for (const status of ["unbound", "unreadable", "missing"] as const) {
    const assessment = selectorAssessment({
      ...input,
      rawSources: [{ source, nodes }],
      rawEvidenceStatus: status,
    });
    assert.equal(assessment.selector.status, "raw-evidence-unavailable");
    assert.equal(assessment.selector.resolution, undefined);
    assert.deepEqual(assessment.rawEvidenceRecapture, { status, sources: [source] });
  }
});

test("a visible disabled heading can satisfy a presence check without proving a tap", () => {
  const input = {
    recipeId: "checkout",
    observations: [],
    rawSources: [
      {
        source: { reference: "relay-evidence://checkout" },
        nodes: [
          {
            role: "heading",
            label: "Details",
            visibleToUser: true,
            enabled: false,
            hittable: false,
          },
        ],
      },
    ],
  };
  const target = { label: "Details" };
  const presence = selectorAssessment({ ...input, step: { kind: "wait-for", target } });
  assert.equal(presence.selector.status, "resolved");
  assert.equal(presence.selector.resolution, undefined);
  const activation = selectorAssessment({ ...input, step: { kind: "tap", target } });
  assert.equal(activation.selector.status, "absent");
  assert.equal(activation.findings[0]?.severity, "blocker");
});
