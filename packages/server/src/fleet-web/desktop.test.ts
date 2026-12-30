import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { admin, coordinatorFor, gateway, mock, origin } from "./identity-gateway.test-helper.js";

const url = "https://desktops.example.test/gateway/west";
const selection = { worker: "west", revision: 8 };
const ready = {
  id: "west",
  targets: ["macOS"],
  seenAt: 10,
  online: false,
  draining: true,
  controlRevision: 8,
};
const config = {
  origin,
  workspace: "Lab",
  access: "operator" as const,
  providers: [
    mock.google,
    {
      ...mock.okta,
      rules: [
        ...mock.okta.rules,
        { group: "Operators", role: "operator", permissions: ["desktop"] },
        { group: "Leads", role: "admin", permissions: ["desktop", "audit"] },
      ],
    },
  ],
  desktopGateways: [{ worker: "west", url }],
};

async function lab(t: TestContext) {
  const status = {
    access: "operator",
    now: 60000,
    workers: [{ ...ready }],
    jobs: [],
    incidents: [],
  };
  const { credential, calls, token } = await coordinatorFor(t, { status });
  const web = await gateway(t, { config: { ...config, credential } });
  async function login(groups: string[]) {
    const cookie = await web.signIn("okta", { groups });
    const view = await web.session(cookie);
    const post = async (payload: unknown = selection, headers: Record<string, string> = {}) =>
      web.send(
        "/api/desktop",
        cookie,
        {
          "content-type": "application/json",
          origin,
          "x-relay-csrf": view.csrf,
          ...headers,
        },
        "POST",
        JSON.stringify(payload),
      );
    return { cookie, view, post };
  }
  return { ...web, status, login, calls, token, credential };
}

test("only named desktop grants receive a URL after an audited POST and a fresh worker check", async (t) => {
  const site = await lab(t);
  const { view, post, cookie } = await site.login(["Operators"]);
  assert.equal(view.user.role, "operator");
  assert.deepEqual(view.desktopWorkers, ["west"]);
  assert.deepEqual(view.permissions, ["desktop"]);
  assert.ok(!JSON.stringify(view).includes(url));
  assert.equal((await site.send("/api/desktop", cookie)).status, 404);
  assert.equal((await site.send("/api/desktop", "", {}, "POST")).status, 401);
  assert.equal((await post(selection, { "x-relay-csrf": "wrong" })).status, 403);
  assert.equal((await post(selection, { origin: "https://forged.example.test" })).status, 403);
  assert.equal((await post({ ...selection, url: "https://forged.example.test" })).status, 400);
  assert.equal((await post({ ...selection, worker: "unlisted" })).status, 403);
  assert.equal(site.calls.length, 0);
  const status = await site.send("/api/status", cookie);
  assert.equal(status.status, 200);
  assert.ok(!status.body.includes(url));
  const reply = await post();
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body), { url });
  assert.match(reply.headers["cache-control"] ?? "", /no-store/);
  assert.equal(reply.headers["referrer-policy"], "no-referrer");
  assert.deepEqual(site.calls, [{ action: "status" }, { action: "status" }]);
  assert.equal(site.audit.at(-1)?.action, "desktop");
  assert.equal(site.audit.at(-1)?.resource, "west");
  assert.equal(site.audit.at(-1)?.outcome, "allowed");
  const lead = await site.login(["Leads"]);
  assert.equal((await lead.post()).status, 200);
  const audit = await site.send("/api/audit?q=desktop", lead.cookie);
  assert.equal(audit.status, 200);
  assert.ok(
    JSON.parse(audit.body).entries.some(
      (e: { action: string; outcome: string }) => e.action === "desktop" && e.outcome === "allowed",
    ),
  );
  for (const secret of [url, "desktops.example.test", view.csrf, site.token])
    assert.ok(!(audit.body + JSON.stringify(site.audit)).includes(secret));
});

test("default administrators, operators and viewers have no implicit desktop permission", async (t) => {
  const site = await lab(t);
  for (const cookie of [
    await site.signIn("google", admin),
    await site.signIn("google", { ...admin, email: "viewer@example.test" }),
    (await site.login(["QA"])).cookie,
    await site.signIn("okta", { sub: "reviewer-0123" }),
  ]) {
    const view = await site.session(cookie);
    assert.equal(view.desktopWorkers, undefined);
    assert.ok(!view.permissions.includes("desktop"));
    const reply = await site.send(
      "/api/desktop",
      cookie,
      { "content-type": "application/json", origin, "x-relay-csrf": view.csrf },
      "POST",
      JSON.stringify(selection),
    );
    assert.equal(reply.status, 403);
    assert.equal(site.audit.at(-1)?.outcome, "denied");
    assert.ok(!reply.body.includes(url));
  }
  assert.deepEqual(site.calls, []);
});

test("stale, active, retired and held workers never disclose a gateway", async (t) => {
  const site = await lab(t);
  const { post } = await site.login(["Operators"]);
  for (const override of [
    { controlRevision: 9 },
    { draining: false },
    { quarantined: true },
    { jobId: "work" },
    { index: 1 },
    { online: true },
    { targets: [] },
    { agent: { paired: true, profiles: ["stable"], seenAt: 100 } },
    { agent: { paired: false, profiles: [], invitedUntil: 70000 } },
  ]) {
    site.status.workers = [{ ...ready, ...override }];
    const reply = await post();
    assert.equal(reply.status, 409, JSON.stringify(override));
    assert.equal(site.audit.at(-1)?.outcome, "failed");
    assert.ok(!reply.body.includes(url));
  }
  site.status.workers = [ready, ready];
  assert.equal((await post()).status, 409);
  site.status.workers = [ready];
  site.status.access = "viewer";
  assert.equal((await post()).status, 403);
  site.status.access = "operator";
  Object.defineProperty(site.status, "now", {
    get() {
      site.advance(9 * 60 * 60 * 1000);
      return 60000;
    },
  });
  const expired = await post();
  assert.equal(expired.status, 401);
  assert.ok(!expired.body.includes(url));
  assert.equal(site.audit.at(-1)?.outcome, "denied");
});

test("rejects unsafe gateway URLs, ambiguous mappings and implicit deployment access", async (t) => {
  const valid = { ...config, credential: "/fixture.json" };
  for (const candidate of [
    "http://remote.test/",
    "https://user:password@remote.test/",
    "https://remote.test/?access_token=private",
    "https://remote.test/#secret",
    "https://remote.test/%2f",
    "https://remote.test/../path",
    "https://remote.test//next",
    "https://remote.test\\other",
    "javascript:alert(1)",
    origin + "/desktop",
    origin + "./desktop",
    "https://desktop..test/path",
    origin + ":9443/desktop",
  ])
    await assert.rejects(
      gateway(t, { config: { ...valid, desktopGateways: [{ worker: "west", url: candidate }] } }),
    );
  await assert.rejects(gateway(t, { config: { ...valid, access: "viewer" } }));
  await assert.rejects(
    gateway(t, { config: { ...valid, origin: undefined, providers: undefined } }),
  );
  await assert.rejects(
    gateway(t, {
      config: {
        ...valid,
        desktopGateways: [
          { worker: "west", url },
          { worker: "west", url: url + "/2" },
        ],
      },
    }),
  );
  await assert.rejects(
    gateway(t, {
      config: {
        ...valid,
        providers: [
          {
            ...mock.google,
            rules: [{ role: "reviewer", domain: "example.test", permissions: ["desktop"] }],
          },
        ],
      },
    }),
  );
});

test("an unconfigured Fleet host keeps ordinary operator sessions and routes unchanged", async (t) => {
  const { credential, calls } = await coordinatorFor(t, {});
  const { providers } = config;
  const site = await gateway(t, {
    config: { origin, workspace: "Ordinary", access: "operator", providers, credential },
  });
  const cookie = await site.signIn("okta", { groups: ["Operators"] });
  const view = await site.session(cookie);
  assert.equal(view.desktopWorkers, undefined);
  const reply = await site.send(
    "/api/desktop",
    cookie,
    { "content-type": "application/json", origin, "x-relay-csrf": view.csrf },
    "POST",
    JSON.stringify(selection),
  );
  assert.equal(reply.status, 404);
  assert.deepEqual(calls, []);
});
