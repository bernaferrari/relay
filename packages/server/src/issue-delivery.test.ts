import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { RelayClient } from "@relay/client";
import {
  issueDeliveryInputSchemas,
  type IssueDelivery,
  type IssueDestination,
} from "@relay/protocol";
import { startServer } from "./index.js";
import { deliverIssue, issueProviders } from "./issue-delivery.js";
import { linkedIssues } from "./issue-receipts.js";
import { refreshIssueStatus } from "./issue-status.js";

const scope = { organizationId: "local", projectId: "default" };
const github = { provider: "github", destination: "acme/test" } as const;
const linear = { provider: "linear", destination: "bda052c2-89c1-42a5-b9f4-4ca082640c53" } as const;
const jira = { provider: "jira", destination: "acme-cloud/SHOP" } as const;
const jiraSettings = {
  ...jira,
  email: "qa@example.com",
  credential: "private-token",
  issueTypeId: "10005",
};
const slack = { provider: "slack", destination: "C010AA0B" } as const;
const providers = [github, linear, slack].map((target) => ({ target, credential: "server-key" }));
function draft(target: IssueDestination): IssueDelivery {
  return {
    target,
    source: { kind: "run", id: "run1" },
    title: "Checkout password=test-secret",
    body: 'Login \nAuthorization: Bearer test-header\napi_key="test-api"\nhttps://acme.test?key=test-query\n<!channel>\notp=123456',
    confirmation: "send-reviewed-draft",
  };
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-issue-test-"));
  const file = join(dir, "delivery.json");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    file,
    JSON.stringify({
      ...scope,
      providers: providers.map(({ target, credential }) => ({ ...target, credential })),
    }),
    { mode: 0o600 },
  );
  return { dir, file };
}

test("server credentials are scoped to the configured project and file permissions", async (t) => {
  const { file } = await fixture(t);
  assert.deepEqual(await issueProviders(scope, file), providers);
  assert.deepEqual(await issueProviders({ ...scope, projectId: "other" }, file), []);
  assert.deepEqual(await issueProviders({ ...scope, organizationId: "other" }, file), []);
  if (process.getuid) {
    await chmod(file, 0o644);
    await assert.rejects(issueProviders(scope, file), /permissions/u);
    await chmod(file, 0o600);
  }
  await writeFile(file, "server-key");
  await assert.rejects(
    issueProviders(scope, file),
    (error: Error) => !error.message.includes("server-key"),
  );
});

test("provider, destination and confirmation must match the reviewed intent", async (t) => {
  const { dir } = await fixture(t);
  const input = draft(github);
  const schema = issueDeliveryInputSchemas["issue.deliver"];
  for (const bad of [
    { confirmation: undefined },
    { title: "" },
    { body: "x".repeat(8193) },
    { url: "https://invalid.test" },
    { target: { ...github, destination: "a/.." } },
    { target: { ...github, destination: "acme/site?token=oops" } },
    { target: { ...slack, destination: "https://invalid.test" } },
    { target: { ...jira, destination: "acme.atlassian.net/SHOP" } },
    { target: { ...jira, destination: "acme@evil/APP" } },
    { target: { ...jira, destination: "acme/SHOP#123" } },
    { target: { ...jira, destination: "acme/../APP" } },
  ])
    assert.equal(schema.safeParse({ ...input, ...bad }).success, false);
  let sends = 0;
  await assert.rejects(
    deliverIssue(
      scope,
      providers,
      draft({ ...github, destination: "acme/changed" }),
      async () => {
        sends++;
        throw new Error();
      },
      dir,
    ),
    /destination has changed/u,
  );
  assert.equal(sends, 0);
});

test("three fixed provider APIs receive only sanitized content, with durable retry protection", async (t) => {
  const { dir } = await fixture(t);
  const calls: { url: string; init: RequestInit; body: string }[] = [];
  const transport: typeof fetch = async (url, init) => {
    assert.ok(typeof url === "string");
    assert.ok(init && typeof init.body === "string");
    calls.push({ url, init, body: init.body });
    if (url.includes("github")) return Response.json({ number: 5 }, { status: 201 });
    if (url.includes("linear"))
      return Response.json({
        data: { issueCreate: { success: true, issue: { identifier: "APP-2" } } },
      });
    return Response.json({ ok: true, channel: slack.destination, ts: "18000.112" });
  };
  for (const [target, reference] of [
    [github, "#5"],
    [linear, "APP-2"],
    [slack, "18000.112"],
  ] as const) {
    assert.deepEqual(await deliverIssue(scope, providers, draft(target), transport, dir), {
      reference,
      duplicate: false,
    });
    assert.deepEqual(await deliverIssue(scope, providers, draft(target), transport, dir), {
      reference,
      duplicate: true,
    });
  }
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "https://api.github.com/repos/acme/test/issues",
      "https://api.linear.app/graphql",
      "https://slack.com/api/chat.postMessage",
    ],
  );
  for (const { url, init, body } of calls) {
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      url.includes("linear") ? "server-key" : "Bearer server-key",
    );
    assert.doesNotMatch(body, /test-secret|test-header|test-api|test-query|123456|server-key/);
    assert.match(body, /\[redacted\]/);
  }
  assert.equal(JSON.parse(calls[1]!.body).variables.input.teamId, linear.destination);
  const payload = JSON.parse(calls[2]!.body);
  assert.equal(payload.channel, slack.destination);
  assert.equal(payload.mrkdwn, false);
  assert.equal(payload.unfurl_links, false);
  assert.doesNotMatch(payload.text, /<!channel>/);
});

test("refusals are retryable, ambiguous failures and concurrent sends never blindly retry", async (t) => {
  const { dir } = await fixture(t);
  for (const target of [linear, slack]) {
    const refused = () =>
      deliverIssue(
        scope,
        providers,
        draft(target),
        async () => Response.json({ ok: false, errors: ["secret-details"] }),
        dir,
      );
    await assert.rejects(refused(), /provider rejected/u);
    await assert.rejects(refused(), /provider rejected/u);
  }
  let calls = 0;
  const attempt = () =>
    deliverIssue(
      scope,
      providers,
      draft(github),
      async () => {
        calls++;
        throw new Error("secret-details");
      },
      dir,
    );
  const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.doesNotMatch(String(result.reason), /secret-details/);
    assert.match(String(result.reason), /10 minutes/);
  }
  assert.equal(calls, 1);
  assert.deepEqual(linkedIssues(scope, providers, draft(github).source, dir), []);
});

test("RelayClient discovery and reviewed delivery traverse the real authenticated routes", async (t) => {
  const { dir, file } = await fixture(t);
  const prev = {
    state: process.env.RELAY_STATE_DIR,
    config: process.env.RELAY_ISSUE_DELIVERY_FILE,
  };
  const local = globalThis.fetch;
  process.env.RELAY_STATE_DIR = dir;
  process.env.RELAY_ISSUE_DELIVERY_FILE = file;
  t.after(() => {
    globalThis.fetch = local;
    if (prev.state) process.env.RELAY_STATE_DIR = prev.state;
    else delete process.env.RELAY_STATE_DIR;
    if (prev.config) process.env.RELAY_ISSUE_DELIVERY_FILE = prev.config;
    else delete process.env.RELAY_ISSUE_DELIVERY_FILE;
  });
  const server = await startServer({ host: "127.0.0.1", port: 0 });
  try {
    const url = "http://127.0.0.1:" + server.port;
    let sent = 0;
    let reads = 0;
    globalThis.fetch = async (input, init) => {
      if (input === "https://api.github.com/repos/acme/test/issues/71") {
        assert.equal(init?.method, "GET");
        assert.equal(init.redirect, "error");
        reads++;
        return Response.json({ number: 71, state: "closed" });
      }
      assert.equal(input, "https://api.github.com/repos/acme/test/issues");
      sent++;
      return Response.json({ number: 71 }, { status: 201 });
    };
    function client(actorKind: "human" | "agent") {
      return new RelayClient(
        { url, ...scope, auth: { type: "none" }, actorId: actorKind + ":test", actorKind },
        { fetch: local },
      );
    }
    assert.deepEqual(await client("human").invoke("issue.destinations", {}), {
      destinations: [github, linear, slack],
    });
    await assert.rejects(client("agent").invoke("issue.deliver", draft(github)), /administrator/u);
    const anonymous = await local(url + "/issues/deliver", {
      method: "POST",
      body: JSON.stringify(draft(github)),
    });
    assert.equal(anonymous.status, 403);
    assert.equal(sent, 0);
    assert.deepEqual(await client("human").invoke("issue.deliver", draft(github)), {
      reference: "#71",
      duplicate: false,
    });
    assert.equal(sent, 1);
    const source = draft(github).source;
    const issue = { target: github, reference: "#71" };
    assert.deepEqual(await client("human").invoke("issue.links", source), { issues: [issue] });
    await assert.rejects(
      client("agent").invoke("issue.status", { ...issue, source }),
      /administrator/u,
    );
    for (const invalid of [{ reference: "#70" }, { source: { ...source, id: "run2" } }]) {
      await assert.rejects(
        client("human").invoke("issue.status", { ...issue, source, ...invalid }),
        /No linked issue/u,
      );
    }
    assert.equal(reads, 0);
    const status = await client("human").invoke("issue.status", { ...issue, source });
    assert.equal(status.name, "closed");
    assert.equal(typeof status.checkedAt, "number");
    assert.deepEqual(await client("human").invoke("issue.links", source), {
      issues: [{ ...issue, status }],
    });
    assert.equal(reads, 1);
    assert.equal(sent, 1);
  } finally {
    await server.close();
  }
});

test("Jira Cloud creation uses a server-owned site, API token, type and plain text document", async (t) => {
  const { dir, file } = await fixture(t);
  for (const invalid of [{ email: "invalid" }, { issueTypeId: "../xyz" }, { email: undefined }]) {
    await writeFile(
      file,
      JSON.stringify({ ...scope, providers: [{ ...jiraSettings, ...invalid }] }),
    );
    await assert.rejects(issueProviders(scope, file), /delivery file/u);
  }
  await writeFile(file, JSON.stringify({ ...scope, providers: [jiraSettings] }));
  const configured = await issueProviders(scope, file);
  assert.deepEqual(
    configured.map(({ target }) => target),
    [jira],
  );
  const calls: { url: string; init: RequestInit }[] = [];
  const transport: typeof fetch = async (url, init) => {
    assert.ok(typeof url === "string" && init);
    calls.push({ url, init });
    if (init?.method === "POST") return Response.json({ key: "SHOP-7" }, { status: 201 });
    return Response.json({
      key: "SHOP-7",
      fields: { project: { key: "SHOP" }, status: { name: "In review" } },
    });
  };
  const input = draft(jira);
  const { reference } = await deliverIssue(scope, configured, input, transport, dir);
  assert.equal(reference, "SHOP-7");
  const request = { source: input.source, target: jira, reference };
  const status = await refreshIssueStatus(scope, configured, request, transport, dir);
  assert.equal(status.name, "In review");
  assert.deepEqual(linkedIssues(scope, configured, input.source, dir), [
    { target: jira, reference, status },
  ]);
  assert.deepEqual(
    calls.map(({ url }) => url),
    [
      "https://acme-cloud.atlassian.net/rest/api/3/issue",
      "https://acme-cloud.atlassian.net/rest/api/3/issue/SHOP-7?fields=status,project",
    ],
  );
  for (const { init } of calls) {
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Basic " + Buffer.from("qa@example.com:private-token").toString("base64"),
    );
    assert.equal(init.redirect, "error");
  }
  const body = calls[0]!.init.body;
  assert.ok(typeof body === "string");
  assert.doesNotMatch(body, /test-secret|test-api|test-header|private-token|123456/);
  const { fields } = JSON.parse(body);
  assert.deepEqual(fields.project, { key: "SHOP" });
  assert.deepEqual(fields.issuetype, { id: "10005" });
  assert.equal(fields.description.type, "doc");
  assert.equal(fields.description.content[0].content[0].text, "Login ");
  assert.equal(fields.summary, "Checkout password=[redacted]");
  assert.equal(calls[1]!.init.method, "GET");
  assert.equal(calls[1]!.init.body, undefined);
  await assert.rejects(
    refreshIssueStatus(
      scope,
      configured,
      request,
      async () =>
        Response.json({
          key: "SHOP-7",
          fields: { project: { key: "OTHER" }, status: { name: "private-token" } },
        }),
      dir,
    ),
    /Could not refresh/u,
  );
  assert.deepEqual(linkedIssues(scope, configured, input.source, dir), [
    { target: jira, reference, status },
  ]);
});

test("Linear refresh only reads the linked team and source, retaining the last successful check", async (t) => {
  const { dir } = await fixture(t);
  const source = { kind: "batch", id: "batch1" } as const;
  const reference = "APP-2";
  const input = { source, reference, target: linear };
  await deliverIssue(
    scope,
    providers,
    { ...draft(linear), source },
    async () =>
      Response.json({ data: { issueCreate: { success: true, issue: { identifier: reference } } } }),
    dir,
  );
  const issue = {
    identifier: reference,
    state: { name: "Done" },
    team: { id: linear.destination },
  };
  const calls: { url: string; init: RequestInit }[] = [];
  const transport: typeof fetch = async (url, init) => {
    assert.ok(typeof url === "string" && init);
    calls.push({ url, init });
    return Response.json({ data: { issue } });
  };
  for (const otherScope of [
    { ...scope, projectId: "different" },
    { ...scope, organizationId: "other" },
  ]) {
    assert.deepEqual(linkedIssues(otherScope, providers, source, dir), []);
    await assert.rejects(
      refreshIssueStatus(otherScope, providers, input, transport, dir),
      /No linked issue/u,
    );
  }
  const change = { ...linear, destination: "119621d7-cdca-45d2-b382-a65c290c11c0" };
  await assert.rejects(
    refreshIssueStatus(
      scope,
      [{ target: change, credential: "new" }],
      { ...input, target: change },
      transport,
      dir,
    ),
    /No linked issue/u,
  );
  await assert.rejects(
    refreshIssueStatus(
      scope,
      providers,
      { ...input, source: { ...source, kind: "run" } },
      transport,
      dir,
    ),
    /No linked issue/u,
  );
  assert.equal(calls.length, 0);
  const status = await refreshIssueStatus(scope, providers, input, transport, dir);
  assert.equal(status.name, "Done");
  assert.equal(calls[0]!.url, "https://api.linear.app/graphql");
  assert.equal(calls[0]!.init.method, "POST");
  const raw = calls[0]!.init.body;
  assert.ok(typeof raw === "string");
  const body = JSON.parse(raw);
  assert.match(body.query, /^query /u);
  assert.deepEqual(body.variables, { id: reference });
  for (const result of [
    { data: { issue }, errors: [{ message: "private" }] },
    { data: { issue: { ...issue, team: { id: "other" } } } },
    { data: { issue: { ...issue, identifier: "APP-3" } } },
    { data: { issue: { ...issue, state: { name: "" } } } },
  ]) {
    await assert.rejects(
      refreshIssueStatus(scope, providers, input, async () => Response.json(result), dir),
      /Could not refresh/u,
    );
  }
  assert.deepEqual(linkedIssues(scope, providers, source, dir), [
    { target: linear, reference, status },
  ]);
  assert.equal(
    issueDeliveryInputSchemas["issue.status"].safeParse({ ...input, target: slack }).success,
    false,
  );
});

test("authenticated viewers cannot discover destinations, list links or refresh issues", async (t) => {
  const { dir, file } = await fixture(t);
  const env = {
    RELAY_STATE_DIR: dir,
    RELAY_ISSUE_DELIVERY_FILE: file,
    RELAY_AUTH_ORGANIZATION_ID: scope.organizationId,
    RELAY_AUTH_PROJECT_IDS: scope.projectId,
    RELAY_AUTH_ROLE: "viewer",
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const token = crypto.randomUUID();
  const server = await startServer({ host: "127.0.0.1", port: 0, token });
  try {
    const root = "http://127.0.0.1:" + server.port + "/issues";
    const headers = { authorization: "Bearer " + token };
    assert.deepEqual(await (await fetch(root + "/destinations", { headers })).json(), {
      destinations: [],
    });
    assert.equal((await fetch(root + "/links?kind=run&id=run1", { headers })).status, 403);
    for (const path of ["/status", "/deliver"]) {
      assert.equal((await fetch(root + path, { headers, method: "POST" })).status, 403);
    }
  } finally {
    await server.close();
  }
});

test("a receipt predating issue links is associated on an exact retry without resending", async (t) => {
  const { dir } = await fixture(t);
  const input = { ...draft(github), title: "Cart failure", body: "No submit button" };
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        scope.organizationId,
        scope.projectId,
        github.provider,
        github.destination,
        input.source.kind,
        input.source.id,
        input.title,
        input.body,
      ]),
    )
    .digest("hex");
  const db = new DatabaseSync(join(dir, "issue-receipts.sqlite"));
  try {
    db.exec(
      "CREATE TABLE receipts (digest TEXT PRIMARY KEY, started INTEGER NOT NULL, reference TEXT)",
    );
    db.prepare("INSERT INTO receipts VALUES (?, ?, ?)").run(digest, Date.now(), "#231");
  } finally {
    db.close();
  }
  assert.deepEqual(linkedIssues(scope, providers, input.source, dir), []);
  const receipt = await deliverIssue(
    scope,
    providers,
    input,
    async () => {
      throw new Error("unexpected provider request");
    },
    dir,
  );
  assert.deepEqual(receipt, { reference: "#231", duplicate: true });
  assert.deepEqual(linkedIssues(scope, providers, input.source, dir), [
    { target: github, reference: "#231" },
  ]);
});
