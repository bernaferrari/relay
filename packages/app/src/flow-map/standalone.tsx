/** @jsxImportSource react */
import "./standalone-theme/globals.css";
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import logo from "../../public/relay-icon.png?inline";
import { FlowMap } from "./flow-map";
import type { FlowCase } from "./model";
import { initialTarget, selectReport, summarize, type OfflineRun } from "./history";

const inventory: FlowCase[] = JSON.parse(document.getElementById("cases")!.textContent!);
const reports: OfflineRun[] = JSON.parse(document.getElementById("history")?.textContent || "[]");
const progress = document.getElementById("history")?.dataset.benchmark;
const runs = reports.map(summarize);
// Land on the latest finished report for a multi-run review. Interruptions
// remain in the timeline and the unfiltered inventory.
const latestComplete = reports.find((report) => report.status !== "interrupted");
const landing = inventory.some((c) =>
  c.steps.some((s) => s.from && s.to && s.status === "passed" && s.frame),
)
  ? "screens"
  : reports.length > 1 && latestComplete
    ? initialTarget(runs, inventory, latestComplete.id)
    : undefined;
const byId = new Map(reports.map((r) => [r.id, r]));
async function read(id: string) {
  const report = byId.get(id);
  if (!report) throw new Error("Run unavailable");
  return report.cases;
}

function Standalone() {
  const [current, select] = useState<string>();
  const cases = useMemo(
    () => selectReport(inventory, current ? byId.get(current) : undefined),
    [current],
  );
  return (
    <FlowMap
      name="Cursor IDE"
      logo={logo}
      initialReview={progress ? "quality" : landing}
      cases={cases}
      history={
        runs.length
          ? { current, select, runs, read, benchmark: progress, overview: "Latest per test" }
          : undefined
      }
    />
  );
}

createRoot(document.getElementById("root")!).render(<Standalone />);
