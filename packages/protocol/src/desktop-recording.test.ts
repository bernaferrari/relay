import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { desktopEventSchema, macTestSchema, type MacTest } from "./desktop-recording.js";
import { desktopCuaBlocks, desktopCuaSource, desktopTestSource } from "./desktop-replay.js";

const example: MacTest = {
  app: "com.apple.calculator",
  role: "text",
  label: "15",
  steps: [
    { kind: "press", key: "Escape" },
    ...["Seven", "Add", "Eight", "Equals"].map((label) => ({
      kind: "click" as const,
      target: { by: "id" as const, role: "button" as const, label },
    })),
  ],
};
function replay(spec: MacTest, app: object) {
  return runInNewContext("(async()=>{" + desktopCuaSource(spec) + "})()", {
    cua: {
      getApp: async (bundle: string) => {
        assert.equal(bundle, spec.app);
        return app;
      },
    },
  });
}
test("never accepts raw typed text, extra fields or arbitrary shortcuts over capture IPC", () => {
  const event = (step: unknown) => desktopEventSchema.safeParse({ kind: "step", step }).success;
  assert(event({ kind: "input", text: "" }));
  assert(event({ kind: "gap" }));
  assert(!event({ kind: "input", text: "private" }));
  assert(!event({ kind: "input", text: "", value: "secret" }));
  assert(!event({ kind: "press", key: "Meta+v" }));
  for (const step of [
    { kind: "input", text: "" },
    { kind: "gap" },
    { kind: "press", key: "Meta+v" },
  ])
    assert(!macTestSchema.safeParse({ ...example, steps: [step] }).success);
});
test("CUA re-reads each control, including compact names, and verifies the display", async () => {
  const actions: (string | number)[] = [];
  const trees = [
    "12 button Description: 7, ID: Seven",
    "23 button Add",
    "19 button Description: 8, ID: Eight",
    "27 button Equals",
    "7 text Description: Edit field, Value: 15",
  ];
  await replay(example, {
    getAXState: async (opts: { emit?: boolean }) => (opts.emit === false ? trees.shift() : ""),
    pressKey: (key: string) => actions.push(key),
    click: (index: number) => actions.push(index),
  });
  assert.deepEqual(actions, ["Escape", 12, 23, 19, 27]);
  assert.match(desktopTestSource(example), /screen\.getByTestId\("Seven"\)\.tap\(\)/);
  assert.match(
    desktopTestSource(example),
    /expect\(screen.getByText\("15", { exact: true }\)\).toBeVisible/,
  );
});
test("CUA checks compact picker values without using them as click targets", async () => {
  const label = "Ubuntu, select operating system";
  const picker = "75 pop up button " + label;
  const options = "\n  78 Ubuntu, Value: 1\n  79 Windows, Value: 0\n  80 macOS, Value: 0";
  let open = false;
  const app = {
    getAXState: () => picker + (open ? options : ""),
    click: (index: number) => {
      assert.equal(index, 75);
      open = true;
    },
    pressKey: (key: string) => {
      assert.equal(key, "Escape");
      open = false;
    },
  };
  const spec = { app: example.app, role: "button" as const, label };
  await replay(
    {
      ...spec,
      steps: [
        { kind: "click", target: { by: "button", label } },
        { kind: "check", role: "menuitem", label: "Ubuntu" },
        { kind: "check", role: "menuitem", label: "Windows" },
        { kind: "check", role: "menuitem", label: "macOS" },
        { kind: "press", key: "Escape" },
        { kind: "check", role: "menuitem", label: "Ubuntu", state: "hidden" },
      ],
    },
    app,
  );
  assert.equal(open, false);
  open = true;
  await assert.rejects(
    replay(
      {
        ...spec,
        steps: [{ kind: "click", target: { by: "menuitem", label: "Ubuntu" } }],
      },
      app,
    ),
    /found 0/,
  );
  await assert.rejects(
    replay(
      {
        ...spec,
        steps: [{ kind: "check", role: "menuitem", label: "Ubuntu", state: "hidden" }],
      },
      app,
    ),
    /to be hidden/,
  );
  await replay(spec, { getAXState: () => "75 button Description: " + label + ", ID: picker" });
});
test("ambiguity and mismatched assertions stop replay", async () => {
  await assert.rejects(
    replay(example, {
      pressKey: () => {},
      getAXState: async () => "12 button 7, ID: Seven\n13 button 7, ID: Seven",
    }),
    /found 2/,
  );
  await assert.rejects(
    replay({ ...example, steps: undefined }, { getAXState: async () => "7 text Value: 150" }),
    /found 0/,
  );
});
test("physical clicks must be reviewed, in bounds and scaled to the CUA window", async () => {
  const target = { by: "point" as const, x: 50, y: 8, width: 100, height: 100 };
  const spec: MacTest = { ...example, physicalInput: true, steps: [{ kind: "click", target }] };
  assert.throws(() => desktopTestSource({ ...spec, physicalInput: undefined }));
  assert.throws(() =>
    desktopCuaSource({ ...spec, steps: [{ kind: "click", target: { ...target, x: 100 } }] }),
  );
  const data = new DataView(new ArrayBuffer(24));
  data.setUint32(0, 0x89504e47);
  data.setUint32(16, 200);
  data.setUint32(20, 200);
  const actions: number[][] = [];
  const app = {
    getScreenshot: () => new Uint8Array(data.buffer),
    getAXState: () => "7 text Value: 15",
    click: (point: number[]) => actions.push([...point]),
  };
  await replay(spec, app);
  assert.deepEqual(actions, [[100, 16]]);
  data.setUint32(20, 180);
  await assert.rejects(replay(spec, app), /Window size changed/);
});
test("generated code quotes reviewed input and CUA checks focus before typing", async () => {
  const text = '"); throw Error("bad") //';
  const spec: MacTest = { ...example, steps: [{ kind: "input", text }] };
  assert(desktopTestSource(spec).includes(JSON.stringify(text)));
  await assert.rejects(
    replay(spec, { getAXState: () => "The focused UI element is 8 text field Password" }),
    /focused text field/,
  );
  const actions: string[] = [];
  await replay(spec, {
    getAXState: () => "The focused UI element is 8 text field (settable) Search\n7 text Value: 15",
    typeText: (value: string) => actions.push(value),
  });
  assert.deepEqual(actions, [text]);
});

test("isolates text entry from subsequent actions in copyable CUA blocks", () => {
  const blocks = desktopCuaBlocks({
    ...example,
    steps: [
      { kind: "press", key: "Tab" },
      { kind: "input", text: "hello" },
      { kind: "press", key: "Enter" },
    ],
  });
  assert.equal(blocks.length, 5);
  assert.doesNotMatch(blocks[4]!, /pressKey|typeText|app\.click/);
  assert.match(blocks[4]!, /await find\("text", "15"/);
  assert.match(blocks[0]!, /^var relayApp = await cua.getApp/);
  assert.match(blocks[2]!, /typeText/);
  assert.doesNotMatch(blocks[2]!, /pressKey/);
  assert.match(blocks[3]!, /pressKey\("Return"\)/);
});
