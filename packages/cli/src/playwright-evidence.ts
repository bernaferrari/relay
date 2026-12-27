import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeTracePack, exportTracePack, readCompletedPersistedRun } from "@relay/core";
import type { importPlaywrightResults, PlaywrightTest } from "./playwright-import.js";

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Code tests have no App Map. Show the recorded attempts directly, using
 * only the closed trace pack for images. No scripts, links or external assets. */
function walkthrough(
  title: string,
  test: PlaywrightTest,
  pack: Awaited<ReturnType<typeof exportTracePack>>,
) {
  const files = new Map(pack.objects.map((item) => [item.path, item]));
  const refs = new Map(pack.completeness.artifacts?.map((ref) => [ref.path, ref]));
  const attempts = test.attempts
    .map((attempt, i) => {
      const steps = attempt.steps
        .map(
          (step) =>
            '<li><span class="' +
            (step.error ? "error" : "label") +
            '">' +
            (step.error ? "Failed" : step.skipped ? "Skipped" : escape(step.api)) +
            "</span> " +
            escape(step.title) +
            "</li>",
        )
        .join("");
      const images = attempt.screenshots
        .map((shot) => {
          const ref = shot.file && refs.get("frames/" + shot.file);
          const file =
            ref && ref.status === "embedded" && ref.objectPath && files.get(ref.objectPath);
          if (!file || file.encoding !== "base64" || typeof file.content !== "string")
            return "<p>Screenshot unavailable · " + escape(shot.name) + "</p>";
          return (
            '<figure><img alt="' +
            escape(shot.name) +
            '" src="data:image/png;base64,' +
            file.content +
            '"><figcaption>' +
            escape(shot.name) +
            "</figcaption></figure>"
          );
        })
        .join("");
      return (
        "<section><h2>Attempt " +
        (i + 1) +
        " · " +
        escape(attempt.status) +
        " · " +
        attempt.duration +
        " ms</h2>" +
        (steps ? "<ol>" + steps + "</ol>" : "") +
        (attempt.error ? "<pre>" + escape(attempt.error) + "</pre>" : "") +
        images +
        "</section>"
      );
    })
    .join("");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
:root{color-scheme:light dark}body{font:15px/1.55 system-ui,sans-serif;max-width:880px;margin:4vw auto;padding:0 5vw;overflow-wrap:anywhere}
header{margin-bottom:2rem}h1{font-size:1.6rem;line-height:1.25;letter-spacing:-.025em;margin:.3em 0}
h2{font-size:1.1rem}small,.label,figcaption{color:light-dark(#555962,#b9bcc4)}li{padding:3px 0}
section{border-top:1px solid #8886;padding:.5rem 0 1rem}.error,pre{color:light-dark(#98271f,#ffb4ad)}
pre{white-space:pre-wrap;background:#c44a4312;border-radius:8px;padding:1rem}
figure{margin:1.5rem 0}img{max-width:100%;display:block;border:1px solid #8886;border-radius:8px}figcaption{margin-top:.4rem}
</style>
<header><strong>Relay · Playwright · ${escape(test.outcome)}</strong><h1>${escape(title)}</h1>
<small>${escape(test.file)}:${test.line} · ${escape(pack.source.runId)}</small></header>${attempts}</html>`;
}

export async function exportPlaywrightEvidence(
  root: string,
  destination: string,
  imported: Awaited<ReturnType<typeof importPlaywrightResults>>,
) {
  for (const [i, item] of imported.runs.entries()) {
    const test = imported.tests[i]!;
    if (
      test.outcome === "skipped" ||
      (test.expectedStatus !== "passed" && test.outcome === "expected")
    )
      continue;
    const run = await readCompletedPersistedRun(join(root, item.id));
    if (!run || run.id !== item.id) throw new Error("Missing imported Playwright Run " + item.id);
    const tracePack = await exportTracePack(run);
    const dir = join(destination, item.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const options = { flag: "wx", mode: 0o600 };
    await writeFile(
      join(dir, "trace-pack.json"),
      JSON.stringify({ tracePack, analysis: analyzeTracePack(tracePack) }) + "\n",
      options,
    );
    await writeFile(
      join(dir, "walkthrough.html"),
      walkthrough(item.title, test, tracePack),
      options,
    );
  }
}
