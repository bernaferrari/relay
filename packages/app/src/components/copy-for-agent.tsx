import { useState } from "react";
import { Button } from "@relay/ui-react/components/button";
import { Copy } from "lucide-react";
import { agentHandoff } from "../data/integration-product-service";
import type { ProductRunReportOverview } from "../data/run-report-model";

export function CopyForAgent({
  report,
  testId,
}: {
  report: ProductRunReportOverview;
  testId?: string;
}) {
  const [state, setState] = useState<"copied" | "manual">();
  const text = agentHandoff(report, testId);
  return (
    <div className="grid gap-1">
      <Button
        size="sm"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("manual");
          }
        }}
      >
        <Copy aria-hidden="true" />
        <span aria-live="polite">{state === "copied" ? "Copied" : "Copy for agent"}</span>
      </Button>
      {state === "manual" ? (
        <textarea
          aria-label="Copy this text for your agent"
          className="max-h-28 w-full rounded-md border p-2 text-xs"
          readOnly
          value={text}
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
    </div>
  );
}
