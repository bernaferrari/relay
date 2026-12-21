import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { access } from "node:fs/promises";

// A live agent speaks one JSON object per line. Only the evaluator knows the
// expected outcome. Never expose arbitrary device input or the host environment.
export async function benchmarkAgent({ root, url, change }) {
  const connector = resolve(root, "packages/mcp/dist/relay-mcp.js");
  await access(connector);
  const child = spawn(
    process.execPath,
    [connector, "--server", url, "--credential-source", "none", "--profile", "qa"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params, notify = false) {
    const current = ++id;
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: current }), method, params }) + "\n",
    );
    if (notify) return;
    for (;;) {
      const message = await responses.next();
      if (message.done) throw Error("Connector closed");
      const reply = JSON.parse(message.value);
      if (reply.id !== current) continue;
      if (reply.error) throw Error(reply.error.message);
      return reply.result;
    }
  }
  const interactive = process.argv.includes("--interactive");
  const input = interactive
    ? createInterface({ input: process.stdin })[Symbol.asyncIterator]()
    : undefined;
  const timer = setTimeout(() => {
    child.kill();
    process.stdin.destroy();
  }, 300000);
  try {
    const session = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "relay-live", version: "1" },
    });
    await rpc("notifications/initialized", {}, true);
    const allowed = new Set([
      "relay_get_guide",
      "relay_health",
      "relay_status",
      "relay_list_apps",
      "relay_list_tests",
      "relay_list_devices",
      "relay_get_test",
      "relay_run_test",
      "relay_get_verdict",
      "relay_inspect_failure",
    ]);
    const tools = (await rpc("tools/list", {})).tools
      .filter((t) => allowed.has(t.name))
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const emit = (value) => console.log(JSON.stringify(value));
    if (interactive) emit({ instructions: session.instructions, tools });
    const scores = [];
    for (const state of ["Done", "Declined", "Done"]) {
      change(state);
      const start = Date.now();
      const calls = [];
      let bytes = 0,
        run,
        inspected = false,
        answer;
      const call = async (name, args = {}) => {
        assert(allowed.has(name) && calls.length < 16, "Unlisted tool or call budget exceeded");
        if (name === "relay_run_test")
          assert(
            !run && args.targetId?.startsWith("browser-") && !args.confirm,
            "Use one explicit fixture browser run per round",
          );
        if (name === "relay_list_devices" || name === "relay_status") args.targetKind = "browser";
        calls.push(name);
        const result = await rpc("tools/call", { name, arguments: args });
        const reply = result.structuredContent ?? result.content;
        bytes += Buffer.byteLength(JSON.stringify(reply));
        if (name === "relay_run_test" && reply.result?.runId) run = reply.result;
        if (name === "relay_get_verdict" && run && args.runId === run.runId && reply.result)
          run = { ...run, status: reply.result.status, verdict: reply.result };
        if (
          name === "relay_inspect_failure" &&
          run &&
          args.runId === run.runId &&
          reply.result?.verdict?.failingStep
        )
          inspected = true;
        if (interactive) emit(reply);
        return reply.result;
      };
      if (input) {
        emit({
          round: scores.length + 1,
          task: "Test the saved checkout on the browser once. Inspect any failure. Return {answer:{runId,status,expected,saw}}. Use {tool,arguments} for calls.",
        });
        while (!answer) {
          const line = await input.next();
          assert(!line.done, "Agent disconnected");
          const action = JSON.parse(line.value);
          if (action.answer) answer = action.answer;
          else await call(action.tool, action.arguments);
        }
      } else {
        const status = await call("relay_status");
        const list = await call("relay_list_tests");
        await call("relay_run_test", {
          appMapId: list.appId,
          testId: list.tests[0].testId,
          targetId: status.targets[0].targetId,
        });
        await call("relay_get_verdict", { runId: run.runId });
        if (run.status === "failed") await call("relay_inspect_failure", { runId: run.runId });
        const failed = run.verdict.steps.find((s) => s.status === "failed");
        answer = {
          runId: run.runId,
          status: run.status,
          expected: failed?.expected,
          saw: failed?.saw,
        };
      }
      const failed = run?.verdict?.steps.find((s) => s.status === "failed");
      const correct = Boolean(
        run &&
        run.runId === answer.runId &&
        answer.status === run.status &&
        (state === "Done"
          ? run.status === "passed"
          : run.status === "failed" &&
            inspected &&
            failed?.screenshot &&
            answer.expected === "Done" &&
            answer.saw === "Declined"),
      );
      scores.push({ correct, calls, bytes, durationMs: Date.now() - start });
    }
    emit({
      mode: interactive ? "agent" : "scripted",
      scores,
      completed: scores.filter((s) => s.correct).length,
    });
    assert(
      scores.every((s) => s.correct),
      "Live checkout evaluation failed",
    );
  } finally {
    clearTimeout(timer);
    child.kill();
    await input?.return?.();
    if (interactive) process.stdin.pause();
  }
}
