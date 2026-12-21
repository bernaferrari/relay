import { spawnSync } from "node:child_process";

// Read listening sockets owned by common development runtimes. Never issue
// requests against a project until the user selects and starts a recording.
export function developmentPorts(output) {
  const ports = new Set();
  let runtime = false;
  for (const line of output.split("\n")) {
    if (line.startsWith("c"))
      runtime = /^c(node|bun|deno|ruby|python[\d.]*|php|vite|next-server)(?:$|\s)/iu.test(line);
    const match = runtime && /^n(?:127\.0\.0\.1|\[::1\]|\*):(\d+)$/u.exec(line);
    if (match && /^(30\d\d|4173|42\d\d|5[01]\d\d|8000|8080|9000)$/u.test(match[1]))
      ports.add(match[1]);
  }
  return [...ports].slice(0, 5);
}

export function localWebsites() {
  if (!process.getuid) return "";
  const result = spawnSync(
    "lsof",
    ["-nP", "-a", "-u", String(process.getuid()), "-iTCP", "-sTCP:LISTEN", "-Fcn"],
    { encoding: "utf8", timeout: 800 },
  );
  return developmentPorts(result.stdout ?? "").join(",");
}
