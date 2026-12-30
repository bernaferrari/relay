/** Clients can omit each switch. The same rules apply during discovery and execution. */
export type E2ELaunchOptions = { captureSteps?: true; background?: true; desktopTrace?: true };
export type E2ELaunch =
  | { background: true; captureSteps?: never; desktopTrace?: never }
  | { background?: never; captureSteps?: true; desktopTrace?: true };

export function e2eLaunchIssue({ background, captureSteps, desktopTrace }: E2ELaunchOptions) {
  if (background && desktopTrace) return "Window recording needs a foreground run.";
  if (background && captureSteps)
    return "Background runs cannot capture screenshots. Covered windows can show stale images.";
}

export function resolveE2ELaunch(options: E2ELaunchOptions): E2ELaunch {
  const issue = e2eLaunchIssue(options);
  if (issue) throw new Error(issue);
  if (options.background) return { background: true };
  return { captureSteps: options.captureSteps, desktopTrace: options.desktopTrace };
}
