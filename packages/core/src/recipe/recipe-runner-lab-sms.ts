import { setTimeout as sleep } from "node:timers/promises";
import type { LabSms, StepTarget } from "@relay/protocol";
import type { LabLease } from "@relay/qa-lab";
import { pressNamedControl, replaceText, snapshot, type Device } from "../device/device-api.js";
import { isEditableNode } from "../device/text-entry-focus.js";
import { cooperativeCheckpoint } from "../execution/control.js";
import { nodeMatchesTarget } from "./recipe-target-match.js";

/** Inspect a fresh tree before each mutation. A missing control can still be
 * rendering, but duplicate labels, a mismatched role or a stale success
 * screen must never fall through to the currently focused input. */
export async function enterLabSms(
  device: Device,
  jobId: string,
  lease: LabLease,
  alias: string,
  fields: LabSms,
  proof: StepTarget,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  async function control(label: string, field: boolean) {
    const until = Math.min(deadline, Date.now() + 10000);
    while (Date.now() < until) {
      await cooperativeCheckpoint(jobId);
      lease.assertActive();
      const nodes = (await snapshot(device, { raw: true })).filter(
        (node) => node.visibleToUser !== false,
      );
      if (nodes.some((node) => nodeMatchesTarget(node, proof)))
        throw Error("Signed-in control was already present.");
      const matches = nodes.filter(
        (node) =>
          node.label === label &&
          (field
            ? isEditableNode(node)
            : !isEditableNode(node) && /button|link/i.test([node.type, node.role].join(" "))),
      );
      if (matches.length > 1) throw Error("Ambiguous lab control.");
      const node = matches[0];
      if (node && node.enabled !== false) {
        await cooperativeCheckpoint(jobId);
        lease.assertActive();
        if (Date.now() >= deadline) break;
        // Container text may duplicate the button name. Prefer a unique
        // live identifier and never cache it between screens.
        if (node.identifier && nodes.filter((n) => n.identifier === node.identifier).length === 1)
          return { identifier: node.identifier };
        return { label };
      }
      await sleep(150);
    }
    throw Error("Lab control was not ready.");
  }
  // Only the low-level, supervised driver sees the synthetic fixture. Never
  // expand it into a recipe command, a step argument, or an agent prompt.
  await lease.enter(
    alias,
    async (fixture) => {
      await replaceText(device, await control(fields.fieldLabel, true), fixture);
      if (fields.submitLabel)
        await pressNamedControl(device, await control(fields.submitLabel, false));
    },
    timeoutMs,
  );
}
