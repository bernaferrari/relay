import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { MacTest, DesktopStep } from "./desktop-recording.js";
import {
  desktopCuaBlocks,
  desktopCuaSource,
  desktopTestSource,
  recordedCursorChat,
} from "./desktop-replay.js";

const reply = "RELAY_OK_abc321";
const message = 'Say "' + reply + '" and nothing else.';
const steps: DesktopStep[] = [
  { kind: "click", target: { by: "button", label: "Log In" } },
  { kind: "click", target: { by: "button", label: "New Chat" } },
  { kind: "click", target: { by: "button", label: "Cloud, select environment" } },
  { kind: "click", target: { by: "menuitem", label: "This Mac" } },
  { kind: "click", target: { by: "textbox", label: "Prompt" } },
  { kind: "input", text: message },
  { kind: "click", target: { by: "button", label: "Send message" } },
];
const recording: MacTest = { app: "/Applications/Cursor.app", role: "text", label: reply, steps };

test("a reviewed login and chat use a fresh E2E profile and an explicit send", () => {
  const source = desktopTestSource(recording);
  assert.match(source, /waitForDesktopSession\(screen\)/);
  assert(source.includes(JSON.stringify(message)));
  assert.equal(source.match(/"Send message"/g)?.length, 1);
  assert(source.includes("transcript.getByText(reply, {exact: true})"));
  assert(!recordedCursorChat({ ...recording, steps: steps.slice(0, -1) }));
  assert(!recordedCursorChat({ ...recording, steps: [...steps, steps[6]!] }));
  assert(!recordedCursorChat({ ...recording, app: "/Applications/Other.app" }));
  assert(!recordedCursorChat({ ...recording, steps: [...steps, { kind: "press", key: "Enter" }] }));
  assert.equal(desktopCuaBlocks(recording).length, 7);
});
function simulate(options: { draft?: string; transcript?: string; local?: boolean } = {}) {
  const actions: number[] = [];
  const output: string[] = [];
  let id = 1;
  let draft = options.draft ?? "";
  const app = {
    getAXState() {
      switch (id) {
        case 1:
          return "1 button Log In";
        case 2:
          return "2 button New Chat";
        case 3:
          return "3 pop up button Cloud, select environment";
        case 4:
          return "4 This Mac";
        case 5:
          return [
            "5 combo box (settable) Description: Start from scratch, select project, Value: Start from scratch",
            "6 pop up button " +
              (options.local === false ? "Cloud" : "This Mac") +
              ", select environment",
            "7 text entry area (settable) Description: Prompt, Value: " + draft,
            "8 button Send message",
          ].join("\n");
        default:
          return (
            "9 container Chat transcript\n\t10 text " +
            message +
            "\n" +
            (options.transcript ?? "\t11 text " + reply + "\n\t12 button Copy message")
          );
      }
    },
    click(index: number) {
      assert.equal(index, id === 5 ? 8 : id);
      actions.push(index);
      id++;
    },
    setValue(index: number, value: string) {
      assert.equal(index, 7);
      assert.equal(draft, "");
      draft = value;
    },
  };
  const run = () =>
    runInNewContext("(async()=>{" + desktopCuaSource(recording) + "})()", {
      cua: { getApp: async () => app },
      nodeRepl: {
        write: (value: unknown) => {
          if (typeof value === "string") output.push(value);
        },
      },
    });
  return { actions, output, run };
}
test("CUA selects This Mac and verifies a distinct exact answer", async () => {
  const probe = simulate();
  await probe.run();
  assert.deepEqual(probe.actions, [1, 2, 3, 4, 8]);
  assert.deepEqual(probe.output, ["text " + reply]);
});
test("CUA refuses to send to Cloud or overwrite an existing draft", async () => {
  for (const opts of [{ draft: "occupied" }, { local: false }]) {
    const probe = simulate(opts);
    await assert.rejects(probe.run(), /draft|expected one/i);
    assert(!probe.actions.includes(8));
  }
});
test("a prompt echo, a partial match and a notification do not pass or cause another send", async () => {
  for (const transcript of [
    "\t11 text " + message,
    "\t11 text " + reply + "...",
    "11 text " + reply,
    "\t11 button Copy message\n\t12 text " + reply,
  ]) {
    const probe = simulate({
      transcript: transcript + "\n13 text " + reply + "\n14 button Copy message",
    });
    await assert.rejects(probe.run(), /exact reply/);
    assert.equal(probe.actions.filter((i) => i === 8).length, 1);
  }
});
