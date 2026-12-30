import { createHash } from "node:crypto";
import type { JWTPayload } from "jose";

const roles = ["viewer", "reviewer", "operator", "admin"] as const;
export type FleetWebRole = (typeof roles)[number];

export class FleetIdentityDenied extends Error {
  constructor() {
    super("No Fleet access rule matched this account.");
  }
}

const google = "https://accounts.google.com";
const selectors = ["group", "domain", "email", "subject"] as const;
type Selector = (typeof selectors)[number];
const review = ["events", "investigate", "assign", "resolve"];
const operate = [...review, "rerun", "cancel"];
const grants: Record<FleetWebRole, string[]> = {
  viewer: [],
  reviewer: review,
  operator: operate,
  admin: [...operate, "drain", "enable", "acknowledge", "audit", "revoke", "media", "configure"],
};
export function permissionsFor(role: FleetWebRole) {
  return [...grants[role]];
}
type Rule = { role: FleetWebRole; selector: Selector; value: string; permissions: string[] };

function valid(test: unknown): asserts test {
  if (!test) throw new Error("Invalid Fleet identity provider configuration.");
}

function record(input: unknown, keys: readonly string[]): Record<string, unknown> {
  valid(
    input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.getPrototypeOf(input) === Object.prototype,
  );
  valid(Object.keys(input).every((key) => keys.includes(key)));
  return input as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  valid(
    typeof value === "string" &&
      value.length &&
      value.length <= max &&
      !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) &&
      value === value.trim(),
  );
  return value;
}

export function httpsEndpoint(value: unknown) {
  const candidate = text(value, 4096);
  valid(/^https:\/\/[^/]/u.test(candidate) && !/[\s\\#]/u.test(candidate));
  const url = URL.parse(candidate);
  valid(url && !url.username && !url.password);
  return url;
}

function domain(value: string) {
  return (
    value.length <= 253 &&
    value.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

// Treat mailbox names as exact. Only the domain is case-insensitive.
function mailbox(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 320 || !/^[\x21-\x7e]+$/.test(raw)) return;
  const parts = raw.split("@");
  const user = parts[0],
    host = parts[1];
  if (parts.length !== 2 || !user || !host || !domain(host)) return;
  return { email: user + "@" + host.toLowerCase(), domain: host.toLowerCase() };
}

function rule(input: unknown): Rule {
  const data = record(input, ["role", "permissions", ...selectors]);
  const selected = selectors.filter((s) => Object.hasOwn(data, s));
  const selector = selected[0];
  const role = roles.find((r) => r === data.role);
  valid(role && selector && selected.length === 1);
  let value = text(data[selector], 512);
  if (selector === "domain") {
    valid(domain(value));
    value = value.toLowerCase();
  } else if (selector === "email") {
    const address = mailbox(value);
    valid(address);
    value = address.email;
  } else if (selector === "subject") {
    valid(/^[\x21-\x7e]{1,255}$/.test(value));
  }
  const defaults = permissionsFor(role);
  // Desktop access requires a named grant, even for administrators.
  const allowed = role === "admin" || role === "operator" ? [...defaults, "desktop"] : defaults;
  const permissions = data.permissions === undefined ? defaults : data.permissions;
  valid(
    Array.isArray(permissions) &&
      permissions.length <= allowed.length &&
      new Set(permissions).size === permissions.length &&
      permissions.every((name) => allowed.includes(name)),
  );
  return { role, selector, value, permissions: [...permissions] };
}

function provider(input: unknown) {
  const data = record(input, [
    "id",
    "label",
    "issuer",
    "clientId",
    "clientSecret",
    "rules",
    "groupsClaim",
    "scopes",
    "tokenAuthMethod",
  ]);
  const id = text(data.id, 48);
  valid(/^[a-z][a-z0-9_-]{0,47}$/.test(id));
  const label = text(data.label, 64);
  const issuer = text(data.issuer, 2048);
  const url = httpsEndpoint(issuer);
  valid(!issuer.includes("?") && (issuer === url.href || issuer === url.origin));
  valid(url.hostname !== "accounts.google.com" || issuer === google);
  const clientId = text(data.clientId, 512);
  const clientSecret = text(data.clientSecret, 4096);
  const tokenAuthMethod =
    data.tokenAuthMethod === undefined
      ? issuer === google
        ? "client_secret_post"
        : "client_secret_basic"
      : data.tokenAuthMethod;
  valid(tokenAuthMethod === "client_secret_post" || tokenAuthMethod === "client_secret_basic");
  const groupsClaim = data.groupsClaim === undefined ? "groups" : text(data.groupsClaim, 512);
  valid(!["aud", "iss", "sub", "email", "nonce", "azp", "amr", "acr", "hd"].includes(groupsClaim));
  const scopes = new Set(["openid", "profile", "email"]);
  if (data.scopes !== undefined) {
    valid(Array.isArray(data.scopes) && data.scopes.length <= 16);
    for (const scope of data.scopes) {
      valid(/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(text(scope, 256)) && scope !== "offline_access");
      scopes.add(scope);
    }
  }
  valid(Array.isArray(data.rules) && data.rules.length > 0 && data.rules.length <= 1000);
  return {
    id,
    label,
    issuer,
    clientId,
    clientSecret,
    groupsClaim,
    tokenAuthMethod,
    scope: [...scopes].join(" "),
    rules: data.rules.map(rule),
  };
}
export type FleetProvider = ReturnType<typeof provider>;

export function parseProviders(input: unknown, origin: string) {
  valid(httpsEndpoint(origin).origin === origin);
  valid(Array.isArray(input) && input.length > 0 && input.length <= 32);
  const providers = input.map(provider);
  valid(new Set(providers.map((p) => p.id)).size === providers.length);
  valid(new Set(providers.map((p) => p.label.toLowerCase())).size === providers.length);
  return providers;
}

// A Google sign-in with an external email can retain email_verified after
// control of that address has changed. Workspace membership requires hd.
// https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
function verifiedEmail(p: FleetProvider, claims: JWTPayload) {
  if (claims.email_verified !== true) return;
  const address = mailbox(claims.email);
  if (p.issuer !== google || address?.domain === "gmail.com") return address;
  if (typeof claims.hd === "string" && claims.hd.toLowerCase() === address?.domain) return address;
}

export function principal(p: FleetProvider, claims: JWTPayload) {
  valid(typeof claims.sub === "string" && /^[\x21-\x7e]{1,255}$/.test(claims.sub));
  const address = verifiedEmail(p, claims);
  const raw = Object.hasOwn(claims, p.groupsClaim) ? claims[p.groupsClaim] : undefined;
  const groups =
    Array.isArray(raw) && raw.every((g) => typeof g === "string")
      ? new Set(raw)
      : new Set<string>();
  let highest = -1;
  const permissions = new Set<string>();
  // Provider rules are independent grants. No claim can supply a role directly.
  for (const entry of p.rules) {
    const matched =
      entry.selector === "subject"
        ? entry.value === claims.sub
        : entry.selector === "group"
          ? groups.has(entry.value)
          : entry.selector === "domain"
            ? entry.value === address?.domain &&
              (p.issuer !== google ||
                (typeof claims.hd === "string" && claims.hd.toLowerCase() === entry.value))
            : entry.value === address?.email;
    if (matched) {
      highest = Math.max(highest, roles.indexOf(entry.role));
      for (const name of entry.permissions) permissions.add(name);
    }
  }
  const role = roles[highest];
  if (!role) throw new FleetIdentityDenied();
  const id =
    "oidc-" +
    createHash("sha256")
      .update(JSON.stringify([p.issuer, claims.sub]))
      .digest("hex");
  return {
    id,
    name: address?.email ?? "Account " + id.slice(5, 15),
    role,
    permissions: [...permissions],
  };
}
