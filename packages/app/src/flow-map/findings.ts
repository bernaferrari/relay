import type { EvidenceSummary } from "./model";

export const findings: Record<NonNullable<EvidenceSummary["finding"]>, [string, string]> = {
  background: [
    "Background interaction blocked",
    "Check window visibility and focus. Reproduce in a dedicated foreground session.",
  ],
  environment: [
    "Runner or environment",
    "Check the worker session, permissions and service availability before rerunning.",
  ],
  precondition: [
    "Unexpected starting state",
    "Check the selected window, pending drafts and open dialogs. Keep user changes intact.",
  ],
  automation: [
    "Control interaction",
    "Compare the recorded controls and locate the first action that stopped matching.",
  ],
  assertion: [
    "Expected state missing",
    "Compare with the last matching pass. Check the test expectation before filing a regression.",
  ],
  unknown: ["Needs investigation", "Open the retained run and inspect the first failing action."],
};
