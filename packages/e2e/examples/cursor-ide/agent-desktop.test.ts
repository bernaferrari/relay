import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agentDesktop, type BackgroundTarget } from "../../desktop/agent-desktop.ts";

const area = { x: -810, y: 130, width: 750, height: 500 };
const control = { x: -707, y: 251, width: 107, height: 29 };
const target: BackgroundTarget = {
  ...area,
  pid: 531,
  windowId: 351,
  control: { ...control, role: "button", name: "Choose" },
};
const field: BackgroundTarget = {
  ...target,
  control: { ...control, role: "textbox", name: "Draft" },
};
const tap = { kind: "tap" } as const;
const press = { kind: "press", value: "Escape" } as const;
const fill = { kind: "fill", value: "private --headed value ✓" } as const;
const budget = { timeoutMs: 20_000, signal: new AbortController().signal };

type Call = {
  args: string[];
  home: string;
  privateMode: boolean;
  validInput: boolean;
  extra: string[];
};

// A process fixture speaks only the CLI's JSON envelope. It never touches the desktop.
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-headless-stub-"));
  const binary = join(dir, "agent-desktop");
  const options = join(dir, "fixture.json");
  const log = join(dir, "calls");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    binary,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const command = args[0];
const cfg = JSON.parse(fs.readFileSync(__dirname + '/fixture.json'));
const home = process.env.AGENT_DESKTOP_HOME;
const extra = Object.keys(process.env).filter(key=>!['PATH','HOME','TMPDIR','LANG','AGENT_DESKTOP_HOME','__CF_USER_TEXT_ENCODING'].includes(key));
const privateMode = (fs.statSync(home).mode & 0o777) === 0o700;
const input = fs.readFileSync(0,'utf8');
const validInput = input === (command === 'set-value' ? ${JSON.stringify(fill.value)} : '');
fs.appendFileSync(__dirname + '/calls',JSON.stringify({args,home,privateMode,extra,validInput})+'\\n');
const envelope = {command,ok:true,version:'2.7'};
const bounds = ${JSON.stringify(area)};
const app = {id:'w-351',pid:531,bounds,visible:true,is_focused:false,title:'unrelated private title'};
const node = {role:'button',name:'Choose',bounds:${JSON.stringify(control)},ref_id:'@sabc123:e14',available_actions:['Click'],...cfg.node};
const state = home+'/observed';
if (command === 'status') {
  envelope.data={platform:'macos',version:'1.4.1',session:{state:'unlocked'},state_root:home,state_root_privacy:{ok:true},tracing:false,permissions:{accessibility:{state:'granted'}},...cfg.status};
} else if(command === 'list-windows') {
  envelope.data = [{...app,...cfg.window}, {id:'w-71',pid:532,is_focused:true}];
  if(cfg.move && fs.existsSync(state)) envelope.data[0].bounds={...bounds,x:50};
} else if(command === 'snapshot') {
  fs.writeFileSync(state,'sensitive snapshot');
  envelope.data={complete:true,snapshot_id:'sabc123',window:{id:'w-351'},tree:{role:'window',bounds,children:[{role:'group',children:cfg.ambiguous?[node,node]:[node]}]},...cfg.snapshot};
} else {
  envelope.data = {disposition:{delivery:'delivered_unverified',retry:'unsafe'}};
  if(cfg.fail) {
    console.error('private adapter stderr '+home);
    envelope.ok=false;
    envelope.error={code:'POLICY_DENIED',message:'unrelated private title'};
    process.exitCode=1;
  }
  if(cfg.hang) {setInterval(()=>{},60000);return;}
  if(cfg.malformed) {console.log('sensitive non-JSON result');return;}
  if(cfg.unknown) envelope.data.disposition.delivery='unknown';
}
console.log(JSON.stringify(envelope));
`,
    { mode: 0o700 },
  );
  const session = agentDesktop(binary);
  t.after(() => session.close());
  async function configure(config: object) {
    await writeFile(options, JSON.stringify(config));
    await writeFile(log, "");
  }
  await configure({});
  async function calls() {
    const content = await readFile(log, "utf8");
    return content
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((row): Call => JSON.parse(row));
  }
  return { session, configure, calls };
}

test("semantic clicks, qualified empty-field writes and Escape are private and headless", async (t) => {
  const { session, configure, calls } = await fixture(t);
  await configure({ node: { role: "combobox" } });
  await session.deliver(target, tap, budget);
  const click = await calls();
  assert.deepEqual(
    click.map(({ args }) => args[0]),
    ["status", "list-windows", "snapshot", "list-windows", "click"],
  );
  assert.deepEqual(click[2].args.slice(1, 6), [
    "--window-id",
    "w-351",
    "--include-bounds",
    "--max-depth",
    "55",
  ]);
  assert.equal(click[4].args[1], "@sabc123:e14");
  assert.equal(new Set(click.map((entry) => entry.home)).size, 1);
  await assert.rejects(access(click[0].home), { code: "ENOENT" });
  await configure({
    node: {
      name: "Draft",
      role: "textfield",
      available_actions: ["SetValue"],
      states: ["focused"],
    },
  });
  await session.deliver(field, fill, budget);
  const write = await calls();
  assert.deepEqual(write.at(-1)?.args.slice(0, 3), ["set-value", "@sabc123:e14", "--stdin"]);
  assert.notEqual(write[0].home, click[0].home);
  await assert.rejects(access(write[0].home), { code: "ENOENT" });
  await configure({});
  await session.deliver({ ...target, control: undefined }, press, budget);
  const keys = await calls();
  assert.deepEqual(keys.at(-1)?.args, ["press", "escape", "--window-id", "w-351"]);
  for (const entry of [...click, ...write, ...keys]) {
    assert.ok(entry.privateMode && entry.validInput);
    assert.deepEqual(entry.extra, []);
    assert.doesNotMatch(entry.args.join(" "), /private|--headed|--force/);
  }
});

test("a control without semantic click uses its hit-tested window-relative center exactly once", async (t) => {
  const { session, configure, calls } = await fixture(t);
  await configure({ node: { role: "statictext", ref_id: null, available_actions: [] } });
  await session.deliver({ ...target, control: { ...target.control!, role: "text" } }, tap, budget);
  const entries = await calls();
  assert.deepEqual(entries.at(-1)?.args, [
    "mouse-click",
    "--window-id",
    "w-351",
    "--window-xy",
    "156,135",
  ]);
  assert.equal(entries.filter(({ args }) => args[0].includes("click")).length, 1);
});

test("locked, frontmost, stale, obscured, ambiguous and disabled targets never receive actions", async (t) => {
  const { session, configure, calls } = await fixture(t);
  for (const config of [
    { status: { session: { state: "locked" } } },
    { status: { permissions: { accessibility: { state: "denied" } } } },
    { window: { pid: 532 } },
    { window: { is_focused: true } },
    { window: { visible: false } },
    { window: { minimized: true } },
    { move: true },
    { snapshot: { complete: false } },
    { snapshot: { window: { id: "w-1" } } },
    { node: { name: "Different" } },
    { node: { bounds: { ...control, x: -700 } } },
    { node: { states: ["disabled"] } },
    { node: { ref_id: "@sother:e14" } },
    { ambiguous: true },
  ]) {
    await configure(config);
    await assert.rejects(
      session.deliver(target, tap, budget),
      /Unlock|Accessibility|background|in front/,
    );
    assert.ok(
      (await calls()).every(({ args }) => ["status", "list-windows", "snapshot"].includes(args[0])),
    );
  }
});

test("rejects nonempty, wrong-role or read-only fields, out-of-window clicks and unsupported keys", async (t) => {
  const { session, configure, calls } = await fixture(t);
  for (const override of [
    { value: "existing" },
    { role: "button" },
    { available_actions: ["Click"] },
    { states: ["readonly"] },
  ]) {
    await configure({
      node: { name: "Draft", role: "textfield", available_actions: ["SetValue"], ...override },
    });
    await assert.rejects(session.deliver(field, fill, budget), /empty, editable/);
    assert.equal((await calls()).at(-1)?.args[0], "snapshot");
  }
  await configure({});
  await assert.rejects(
    session.deliver({ ...target, control: { ...target.control!, x: 2 } }, tap, budget),
    /inside/,
  );
  await assert.rejects(
    session.deliver(target, { kind: "press", value: "cmd+q" }, budget),
    /Escape/,
  );
  assert.deepEqual(await calls(), []);
});

test("policy failures and uncertain delivery stay redacted and never retry or switch to coordinates", async (t) => {
  const { session, configure, calls } = await fixture(t);
  for (const config of [{ fail: true }, { unknown: true }, { malformed: true }]) {
    await configure(config);
    await assert.rejects(session.deliver(target, tap, budget), (error: Error) => {
      assert.match(error.message, config.fail ? /blocked this action/ : /not confirmed/);
      assert.doesNotMatch(error.message, /private|sensitive|relay-agent-desktop/);
      return true;
    });
    const entries = await calls();
    assert.deepEqual(
      entries.filter(({ args }) => args[0].includes("click")).map(({ args }) => args[0]),
      ["click"],
    );
    await assert.rejects(access(entries[0].home), { code: "ENOENT" });
  }
});

test("cancellation and close finish cleanup, reject overlap and never redeliver", async (t) => {
  const { session, configure, calls } = await fixture(t);
  await configure({ hang: true });
  const abort = new AbortController();
  const task = session.deliver(target, press, { ...budget, signal: abort.signal });
  const rejected = assert.rejects(task, /not confirmed/);
  await assert.rejects(session.deliver(target, tap, budget), /busy/);
  for (let i = 0; i < 200 && (await calls()).length < 3; i++) await delay(25);
  const entries = await calls();
  assert.equal(entries.at(-1)?.args[0], "press");
  abort.abort(Error("sensitive reason"));
  await rejected;
  await session.close();
  await assert.rejects(access(entries[0].home), { code: "ENOENT" });
  assert.equal((await calls()).length, 3);
  await assert.rejects(session.deliver(target, press, budget), /closed/);
});

test("a single deadline covers the whole request and missing binaries never leak their paths", async (t) => {
  const { session, configure } = await fixture(t);
  await configure({ hang: true });
  await assert.rejects(
    session.deliver(target, press, { ...budget, timeoutMs: 100 }),
    /not confirmed/,
  );
  const missing = agentDesktop("/sensitive/install/path/agent-desktop");
  await assert.rejects(missing.deliver(target, tap, budget), (error: Error) => {
    assert.doesNotMatch(error.message, /sensitive|install\/path/);
    return true;
  });
  await missing.close();
});

test("closing an active attempt waits for the CLI to exit and discards its private directory", async (t) => {
  const { session, configure, calls } = await fixture(t);
  await configure({ hang: true });
  const stopped = assert.rejects(session.deliver(target, press, budget), /not confirmed/);
  for (let i = 0; i < 200 && (await calls()).length < 3; i++) await delay(25);
  const entries = await calls();
  assert.equal(entries.at(-1)?.args[0], "press");
  await session.close();
  await assert.rejects(access(entries[0].home), { code: "ENOENT" });
  await stopped;
});
