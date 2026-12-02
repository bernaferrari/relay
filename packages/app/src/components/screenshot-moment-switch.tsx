import { Button } from "@relay/ui-react/components/button";

/** Exactly one screenshot moment is selected; clicking it cannot clear selection. */
export function ScreenshotMomentSwitch<Value extends string>({
  items,
  value,
  onChange,
  label = "Screenshot moment",
  framed = true,
}: {
  /** Off when the switch already sits inside its own floating bar. */
  framed?: boolean;
  items: readonly { value: Value; label: string }[];
  value: Value;
  onChange(value: Value): void;
  label?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex shrink-0 gap-0.5 ${framed ? "rounded-lg border border-border bg-muted/40 p-0.5" : ""}`}
    >
      {items.map((item) => (
        <Button
          key={item.value}
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={value === item.value}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </Button>
      ))}
    </div>
  );
}
