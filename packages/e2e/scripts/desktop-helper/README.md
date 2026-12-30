# Batch desktop helper

`withDesktopHelper(enabled, signal, batch)` can prepare one native Swift executable for a trusted batch of local desktop tests. It builds the repository's fixed accessibility helper once. Every test still starts its own process and owns its own application session. Use the same cancellation signal for the batch runner and compiler and await every worker before returning from the callback.

The callback receives an ephemeral lease when compilation succeeds and an absent lease when disabled or when the compiler is unavailable. `desktopCommand` selects the interpreter for an absent lease. A mismatched lease fails before launch. Never retry a failed action by silently switching executables.

The owner copies the Swift source into a new mode 0700 directory in `/private/tmp`. The worker derives the executable location from a constrained random identifier. It verifies the directory, executable type, ownership, permissions, link count and hashes of both the driver source and the built executable. The lease is internal to trusted local processes. Do not accept it from a caller's shell, project configuration, browser or coordinator. These checks detect changed files. They cannot protect against another malicious process running as the same account.

The batch removes the private directory on success, exceptions or normal cancellation. Abrupt machine loss or SIGKILL can leave an orphan under `/private/tmp/relay-e2e-helper-*`. There is no persistent executable cache. Compiled helpers may have different macOS Accessibility or Screen Recording permissions from interpreted scripts. Validate permissions on a dedicated runner before using the batch for real tests.

## Measure startup

Run from the repository root on macOS with the Swift toolchain installed.

```sh
node --import tsx packages/e2e/scripts/desktop-helper/timing.ts
RELAY_HELPER_PROBE=1 node --import tsx --test packages/e2e/scripts/desktop-helper/build.test.ts
```

Both probes give the helper empty standard input. It exits before resolving a target application. The timing probe reports compilation cost and three startup samples for each launcher, including process creation and shutdown. Its estimated break-even count includes the initial compiled launch penalty. It does not measure UI actions, test collection, or app startup.
