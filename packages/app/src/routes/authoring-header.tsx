import type { ReactNode } from "react";

/** The same navigation and action hierarchy follows a test through authoring. */
export function AuthoringHeader({
  title,
  titleAccessory,
  phase,
  back,
  description,
  actions,
  center,
  heading,
  children,
}: {
  title: ReactNode;
  titleAccessory?: ReactNode;
  /** Replaces the visible title (an editable name, say); `title` stays as the page heading. */
  heading?: ReactNode;
  phase?: "setup" | "record" | "review";
  back?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** A mode switch that belongs to the whole page, centred in the header row. */
  center?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="shrink-0">
      <div className="relative flex min-h-14 items-center justify-between gap-4 px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {back ? (
            <>
              {/* Ghost padding is pulled back so the label aligns with the content edge. */}
              <div className="-ml-2 flex shrink-0">{back}</div>
              <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
            </>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <h1 className={heading ? "sr-only" : "truncate text-base font-semibold tracking-tight"}>
              {title}
            </h1>
            {heading}
            {titleAccessory}
            {phase ? (
              <ol className="sr-only" aria-label="Recording progress">
                {(
                  [
                    ["setup", "Set up"],
                    ["record", "Record"],
                    ["review", "Review"],
                  ] as const
                ).map(([id, label], index) => (
                  <li
                    key={id}
                    className={phase === id ? "flex items-center gap-3" : "sr-only"}
                    aria-current={phase === id ? "step" : undefined}
                  >
                    <span aria-hidden="true" className="text-border">
                      /
                    </span>
                    <span>{label}</span>
                    <span className="sr-only">Step {index + 1} of 3</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        </div>
        {center ? (
          <div className="sm:absolute sm:left-1/2 sm:-translate-x-1/2">{center}</div>
        ) : null}
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </div>
      {description ? (
        <div className="px-4 pb-3 text-xs text-muted-foreground">{description}</div>
      ) : null}
      {children ? <div className="border-t border-border/60 px-4 py-3">{children}</div> : null}
    </header>
  );
}
