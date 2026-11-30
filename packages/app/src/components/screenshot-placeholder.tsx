/** @jsxImportSource react */
import type { ReactNode } from "react";
import { ImageOff } from "lucide-react";

/**
 * One quiet stand-in wherever a screen would be: a dashed frame the size of a
 * screenshot, so an empty stage still reads as "a screen goes here", not a gap.
 */
export function ScreenshotPlaceholder({
  title,
  detail,
  action,
  size = "md",
}: {
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  size?: "sm" | "md";
}) {
  const small = size === "sm";
  return (
    <div
      data-slot="screenshot-placeholder"
      className="grid w-full justify-items-center gap-3 px-6 text-center"
      role="status"
    >
      {/* The same dashed screen outline the map uses for screens without a capture. */}
      <div
        aria-hidden="true"
        className={`grid aspect-9/19 place-items-center rounded-2xl border-2 border-dashed border-border bg-card/70 text-muted-foreground/70 ${small ? "w-12" : "w-20"}`}
      >
        <ImageOff className={small ? "size-4" : "size-5"} />
      </div>
      <div className="grid max-w-72 gap-1">
        <p className={`font-medium text-foreground ${small ? "text-xs" : "text-sm"}`}>{title}</p>
        {detail ? <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p> : null}
      </div>
      {action}
    </div>
  );
}
