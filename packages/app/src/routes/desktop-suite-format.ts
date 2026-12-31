import type { Suite, preview } from "@relay/protocol/desktop-suite";

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remaining = seconds % 60;
  return (
    [hours && hours + "h", minutes && minutes + "m", remaining && remaining + "s"]
      .filter(Boolean)
      .join(" ") || "0s"
  );
}

export function describeSchedule(plan: ReturnType<typeof preview>) {
  const { startsUtc, suite } = plan;
  if (plan.repeatsDaily)
    return `${startsUtc.length} ${startsUtc.length === 1 ? "window" : "windows"} daily from ${startsUtc[0]} UTC`;
  const cadence = `Every ${duration(suite.periodMinutes * 60)} across midnight`;
  if (startsUtc.length > 6)
    return `${cadence}. ${startsUtc.length} starts on ${plan.scheduleDateUtc} from ${startsUtc[0]} to ${startsUtc.at(-1)} UTC`;
  return `${cadence}. Starts on ${plan.scheduleDateUtc} UTC at ${startsUtc.join(", ")}`;
}

export function downloadSuite(suite: Suite) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(suite, null, 2) + "\n"], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "suite.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
