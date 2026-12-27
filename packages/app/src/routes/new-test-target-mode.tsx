import { Button } from "@relay/ui-react/components/button";
import { Globe, Monitor, Smartphone } from "lucide-react";

const targets = [
  { value: "website", label: "Website", icon: Globe },
  { value: "device", label: "Phone or tablet", icon: Smartphone },
  { value: "desktop", label: "Desktop", icon: Monitor },
] as const;

type TargetMode = (typeof targets)[number]["value"];

/** Target choice stays reversible before recording starts. */
export function NewTestTargetMode({
  value,
  disabled,
  onChange,
}: {
  value: TargetMode;
  disabled: boolean;
  onChange(value: TargetMode): void;
}) {
  return (
    <div
      className="flex w-fit gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
      role="group"
      aria-label="Test target"
    >
      {targets.map(({ value: choice, label, icon: Icon }) => (
        <Button
          key={label}
          type="button"
          variant={value === choice ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={value === choice}
          aria-label={label}
          disabled={disabled}
          onClick={() => onChange(choice)}
        >
          <Icon aria-hidden="true" />
          <span className="max-md:sr-only">{label}</span>
        </Button>
      ))}
    </div>
  );
}
