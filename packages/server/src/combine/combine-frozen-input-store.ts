import { join } from "node:path";

/** Every branch of the restart test owns a complete, disposable workspace. */
export function fixtureStore(root: string) {
  return {
    RELAY_STATE_DIR: join(root, "state"),
    RELAY_RUNS_DIR: join(root, "runs"),
    RELAY_WORKSPACE_ROOT: root,
    RELAY_TESTS_DIR: join(root, "tests"),
    AGENT_DEVICE_STATE_DIR: join(root, "agent-device"),
    AGENT_DEVICE_IOS_RUNNER_LEASE_DIR: join(root, "leases"),
    RELAY_FROZEN_INPUT_FIXTURE_ROOT: root,
  };
}
