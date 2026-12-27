import assert from "node:assert/strict";
import { test } from "node:test";
import {
  desktopEventSchema,
  macTestSchema,
  requiresPointer,
  supportsDesktopCua,
  type MacTest,
} from "./desktop-recording.js";
import { desktopCuaSource, desktopTestSource } from "./desktop-replay.js";

const sample: MacTest = { app: "org.example.desktop", role: "text", label: "Ready" };
const drag = {
  kind: "drag",
  width: 600,
  height: 320,
  path: [
    { x: 0, y: 0 },
    { x: 310, y: 152 },
    { x: 599, y: 319 },
  ],
} as const;
const browser = {
  kind: "browser",
  origin: "https://login.example.com",
  approveButton: "Use QA",
  confirmationText: "Connected",
} as const;

test("each drag point stays in the reviewed window, including the interior of a path", () => {
  const capture = (step: unknown) => desktopEventSchema.safeParse({ kind: "step", step }).success;
  assert(capture(drag));
  for (const path of [
    [],
    [drag.path[0]],
    [drag.path[0], drag.path[0]],
    Array.from({ length: 65 }, (_, x) => ({ x, y: 1 })),
    ...[
      { x: -1, y: 2 },
      { x: 600, y: 2 },
      { x: 0.5, y: 0 },
      { x: 1, y: 320 },
      { x: 2, y: 2, value: "private" },
    ].map((p) => [drag.path[0], p, drag.path[2]]),
  ]) {
    const step = { ...drag, path };
    assert(!capture(step));
    assert(!macTestSchema.safeParse({ ...sample, physicalInput: true, steps: [step] }).success);
  }
  const spec = macTestSchema.parse({ ...sample, physicalInput: true, steps: [drag] });
  assert(requiresPointer(spec.steps!));
  assert(!supportsDesktopCua(spec));
  assert.throws(() => desktopCuaSource(spec));
  assert.throws(() => desktopTestSource({ ...spec, physicalInput: undefined }));
  const code = desktopTestSource(spec);
  assert.match(code, /pointer\.drag\(/);
  assert(code.includes(JSON.stringify(drag.path)));
  assert(!code.includes("tapAt"));
});

test("a browser step pins the origin, excludes private URLs and requires a desktop postcondition", () => {
  const ok = (step: unknown, ...next: unknown[]) =>
    macTestSchema.safeParse({ ...sample, steps: [step, ...next] }).success;
  assert(ok(browser));
  assert(ok({ ...browser, origin: "http://127.0.0.1:12345" }));
  assert(!desktopEventSchema.safeParse({ kind: "step", step: browser }).success);
  for (const origin of [
    "https://user@example.org",
    "https://example.org/",
    "http://example.org",
    "https://example.org/?token=secret",
    "file:///tmp",
  ]) {
    assert(!ok({ ...browser, origin }));
  }
  assert(!ok({ ...browser, session: "secret" }));
  assert(!ok(browser, { kind: "press", key: "Enter" }));
  const signedIn = { kind: "check", role: "text", label: "QA" } as const;
  assert(!ok(browser, { ...signedIn, state: "hidden" }));
  const spec: MacTest = { ...sample, steps: [browser, signedIn, { kind: "press", key: "Enter" }] };
  assert(!supportsDesktopCua(spec));
  assert.throws(() => desktopCuaSource(spec));
  const code = desktopTestSource(spec);
  assert(code.includes("await approveDesktopSignIn("));
  assert(code.indexOf("Check QA") < code.indexOf("desktop.keyboard.press"));
});
