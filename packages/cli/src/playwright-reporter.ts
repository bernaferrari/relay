/** Loaded inside the project's Playwright process. Keep the runtime imports
 * independent of Relay so the suite uses its own Playwright installation. */
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestError,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";

const directory = process.env.RELAY_PLAYWRIGHT_REPORT_DIR!;
const privateMode = process.env.RELAY_PLAYWRIGHT_PRIVATE === "1";
const maxImage = 16 * 1024 * 1024;

function errorText(error?: TestError) {
  if (!error) return;
  if (privateMode) return "Playwright error details withheld by the redaction policy.";
  return stripVTControlCharacters(error.message || error.value || "Playwright error").slice(
    0,
    4096,
  );
}

function stepsFor(steps: TestStep[]) {
  const result = [];
  const stack = steps.slice().reverse();
  while (stack.length) {
    const step = stack.pop()!;
    stack.push(...step.steps.slice().reverse());
    if (!["expect", "test.step", "hook"].includes(step.category)) continue;
    result.push({
      title: privateMode ? step.category : step.title.slice(0, 500),
      api: step.category,
      error: errorText(step.error),
      start: step.startTime.getTime(),
      duration: Math.max(0, step.duration),
      skipped: step.annotations?.some((annotation) => annotation.type === "skip") ?? false,
    });
  }
  return result;
}

function screenshots(result: TestResult, outputDir: string) {
  if (privateMode) return [];
  return result.attachments
    .filter((item) => item.contentType === "image/png")
    .map((item, index) => {
      const name = item.name.slice(0, 200);
      if (index >= 25) return { name };
      try {
        let bytes = item.body;
        if (!bytes && item.path) {
          const src = realpathSync(item.path);
          const path = relative(realpathSync(outputDir), src);
          if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) return { name };
          const info = statSync(src);
          if (!info.isFile() || info.size > maxImage) return { name };
          bytes = readFileSync(src);
        }
        if (
          !bytes ||
          bytes.length > maxImage ||
          bytes.length < 24 ||
          bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
        )
          return { name };
        const file = randomUUID() + ".png";
        writeFileSync(join(directory, file), bytes, { flag: "wx", mode: 0o600 });
        return { name, file };
      } catch {
        return { name };
      }
    });
}

export default class RelayPlaywrightReporter implements Reporter {
  private suite?: Suite;
  private version?: string;
  private errors: string[] = [];

  printsToStdio() {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite) {
    this.suite = suite;
    this.version = config.version;
  }

  onError(error: TestError) {
    if (this.errors.length < 10) this.errors.push(errorText(error)!);
  }

  onEnd(result: FullResult) {
    const tests =
      this.suite?.allTests().map((test) => {
        const project = test.parent.project()!;
        return {
          id: test.id,
          title: test.titlePath().slice(2).join(" › "),
          file: relative(process.cwd(), test.location.file),
          line: test.location.line,
          target: project.name || project.use.browserName || "default",
          outcome: test.outcome(),
          expectedStatus: test.expectedStatus,
          attempts: test.results.map((attempt) => ({
            status: attempt.status,
            error: errorText(attempt.error),
            start: attempt.startTime.getTime(),
            duration: Math.max(0, attempt.duration),
            steps: stepsFor(attempt.steps),
            screenshots: screenshots(attempt, project.outputDir),
          })),
        };
      }) ?? [];
    const report = {
      tests,
      errors: this.errors,
      version: this.version,
      status: result.status,
      start: result.startTime.getTime(),
    };
    writeFileSync(join(directory, "results.json"), JSON.stringify(report), {
      mode: 0o600,
      flag: "wx",
    });
  }
}
