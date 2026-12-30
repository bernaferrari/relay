/** Wire flags are optional for older clients. Only foreground runs can collect images. */
export type LaunchOptions = { captureSteps?: true; background?: true; desktopTrace?: true };
export type Launch =
  | { background: true; captureSteps?: never; desktopTrace?: never }
  | { background?: never; captureSteps?: true; desktopTrace?: true };

export function resolveLaunch({ background, captureSteps, desktopTrace }: LaunchOptions): Launch {
  if (!background) return { captureSteps, desktopTrace };
  if (desktopTrace) throw Error("Window recording needs a foreground run.");
  if (captureSteps)
    throw Error(
      "Background runs cannot capture screenshots. Covered windows can show stale images.",
    );
  return { background: true };
}
