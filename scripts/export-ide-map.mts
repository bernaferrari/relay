import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import type { FlowCase } from "../packages/app/src/flow-map/model.js";
import { mapUsage, writeIDEMap, type IDEHistory } from "../packages/e2e/scripts/ide-showcase.js";

function integrity(text: string) {
  return "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";
}

// Build from a fixed local entry point. Reports only provide inert, reviewed JSON.
export async function renderMap(
  cases: FlowCase[],
  history: IDEHistory,
  benchmark?: { attempted: number; planned: number },
) {
  const progress =
    benchmark &&
    Number.isSafeInteger(benchmark.attempted) &&
    Number.isSafeInteger(benchmark.planned)
      ? benchmark.attempted + "/" + benchmark.planned
      : undefined;
  const root = fileURLToPath(new URL("../packages/app/", import.meta.url));
  const result = await build({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      target: "es2022",
      write: false,
      cssCodeSplit: false,
      lib: {
        entry: resolve(root, "src/flow-map/standalone.tsx"),
        name: "RelayFlowMap",
        formats: ["iife"],
      },
    },
  });
  if (Array.isArray(result) && result.length !== 1) throw Error("Expected a single bundle.");
  const bundle = Array.isArray(result) ? result[0] : result;
  if (!("output" in bundle)) throw Error("Expected a single bundle.");
  const script = bundle.output.find((item) => item.type === "chunk");
  const sheet = bundle.output.find((item) => item.fileName.endsWith(".css"));
  if (
    !script ||
    sheet?.type !== "asset" ||
    bundle.output.length !== 2 ||
    script.imports.length ||
    script.dynamicImports.length
  ) {
    throw Error("Expected self-contained script and styles.");
  }
  const css = "html,body,#root{width:100%;height:100%;margin:0;overflow:hidden}\n" + sheet.source;
  const code = script.code;
  if (/<\/script/i.test(code) || /<\/style/i.test(css)) throw Error("Invalid inline bundle.");
  const data = JSON.stringify(cases).replaceAll("<", "\\u003c");
  const timeline = JSON.stringify(history).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src ${integrity(css)}; style-src-attr 'unsafe-inline'; script-src ${integrity(code)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cursor IDE · ${progress ? "Benchmark " + progress : "Relay test map"}</title>
<style>${css}</style></head>
<body><div id="root"></div>
<script id="cases" type="application/json">${data}</script>
<script id="history" type="application/json"${progress ? ' data-benchmark="' + progress + '"' : ""}>${timeline}</script>
<script>${code}</script></body></html>\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await writeIDEMap(process.argv.slice(2), renderMap);
  } catch (error) {
    console.error(
      error instanceof Error && error.message === mapUsage
        ? mapUsage
        : "Could not export the IDE map. Check the macOS reports, frame approvals and new output path.",
    );
    process.exitCode = 1;
  }
}
