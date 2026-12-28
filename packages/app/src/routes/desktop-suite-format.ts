import type { Suite } from "@relay/protocol/desktop-suite";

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
