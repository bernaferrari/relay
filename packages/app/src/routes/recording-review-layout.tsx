import type { ReactNode } from "react";

/** Keep the preview stable while the step list (and the editor inside it) scrolls. */
export function RecordingReviewLayout({
  outline,
  stage,
}: {
  outline: ReactNode;
  stage: ReactNode;
}) {
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[clamp(16rem,30%,22rem)_minmax(0,1fr)] gap-3 p-3 pt-0 @max-[760px]:grid-cols-1 @max-[760px]:grid-rows-[minmax(8rem,auto)_minmax(20rem,1fr)] @max-[760px]:overflow-y-auto">
        <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden @max-[760px]:max-h-64">
          {outline}
        </aside>
        <div className="min-h-0 min-w-0 overflow-hidden rounded-xl bg-muted/40">{stage}</div>
      </div>
    </div>
  );
}
