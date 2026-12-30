# Preview tests affected by a change

Run from the Relay repository root with a reviewed E2E checkout. Discovery loads its executable config and test declarations. The preview never starts a test. It only reads Git and source files locally.

```sh
pnpm e2e:change-plan --project packages/e2e/examples/cursor-ide --since HEAD --trust-project
```

Use `HEAD` for local work or a locally available branch such as `origin/main` for a pull request. The plan includes the merge base, changed paths, selected inventory IDs and file paths, the number omitted, and the reason for the decision. Each `via` list names changed paths that reach that test. Keep paths private when sharing output.

## Apply the filter with E2E

In the project's `e2e.config.ts`, import the filter and add it to the exported config. This example uses a project under `packages/e2e/examples/`.

```ts
import { changeFilter } from "../../src/change-plan.ts";

export default {
  // Retain the project's existing targets and options.
  filters: [changeFilter],
};
```

Run the reviewed project with its pinned `e2e run --changed-since origin/main` command to opt in. The runner applies the filter to its own candidates and preserves serial groups. Leave off the flag for a full run. The preview is advisory. E2E resolves the change again at execution time and can reject an invalid Git ref before invoking a filter. Avoid combining filters when full-suite fallback is required.

## Selection boundaries

All tests and target variants in the same file stay together. The planner follows local ES imports and reexports, including literal dynamic imports, across files within the repository. It checks staged, unstaged and non-ignored untracked paths. Shared config changes, unknown or deleted paths, ambiguous imports, unsupported loaders and setup dependencies keep every candidate. Empty changes and an unavailable merge base also keep the full preview. Failed inventory collection stops planning.

Use this for fast feedback on projects with explicit imports. Static imports cannot describe shared backend state, hidden filesystem reads, remote flags, test-account changes, or a different installed binary. Keep full scheduled runs and release checks for those risks. The parser comes from the workspace Vite installation.
