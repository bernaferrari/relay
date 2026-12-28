import { createHash, randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../http-error.js";
import type { AuditEntry, WebConfig, User } from "./access.js";

type Pending = { state: string; provider: string; verifier: string; nonce: string; until: number };
type Login = { user: User; until: number };
type RecordKind = "signin" | "session";
export const auditLimit = 50000;
const digest = (input: string) => createHash("sha256").update(input).digest("hex");
const keyFor = (kind: RecordKind, token: string) => digest(kind + ":" + token);
const csrf = (token: string) => digest("csrf:" + token);
const randomToken = () => randomBytes(32).toString("base64url");

function privateDatabase(directory: string | undefined) {
  if (!directory) return ":memory:";
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid?.())
    throw Error("Use a private, owner-only Fleet web state directory.");
  const path = join(directory, "fleet-web.sqlite");
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1 || file.uid !== info.uid || file.mode & 0o077))
      throw Error("Fleet web state must use private, regular files.");
  }
  return path;
}

function transaction<T>(db: DatabaseSync, run: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

// Never use the session cookie, CSRF token or OAuth transaction cookie as the
// persisted key. A policy change discards all old grants, including unfinished
// exchanges. A previous process cannot issue new grants against a changed policy.
function migrate(db: DatabaseSync, origin: string, policy: string) {
  transaction(db, () => {
    db.exec(`
   CREATE TABLE IF NOT EXISTS fleet_identity (id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,origin TEXT NOT NULL,policy TEXT NOT NULL) STRICT;
   CREATE TABLE IF NOT EXISTS fleet_sessions (key TEXT PRIMARY KEY, kind TEXT NOT NULL, actor TEXT, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT, WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS fleet_expiry ON fleet_sessions(expires);
   CREATE INDEX IF NOT EXISTS fleet_actor ON fleet_sessions(actor);
   CREATE TABLE IF NOT EXISTS fleet_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, actor TEXT, provider TEXT, resource TEXT, jobId TEXT) STRICT;
   CREATE INDEX IF NOT EXISTS fleet_audit_age ON fleet_audit(at);
  `);
    const existing = db.prepare("SELECT * FROM fleet_identity WHERE id=1").get();
    if (!existing) db.prepare("INSERT INTO fleet_identity VALUES (1,1,?,?)").run(origin, policy);
    else {
      if (existing.origin !== origin || existing.version !== 1)
        throw Error("This state directory belongs to a different Fleet origin or version.");
      if (existing.policy !== policy) {
        db.exec("DELETE FROM fleet_sessions");
        db.prepare("UPDATE fleet_identity SET policy=? WHERE id=1").run(policy);
      }
    }
  });
}

function parseSearch(params: URLSearchParams) {
  const q = params.get("q")?.trim() ?? "";
  const outcome = params.get("outcome") ?? "";
  const before = params.get("before") ?? String(Number.MAX_SAFE_INTEGER);
  const limit = params.get("limit") ?? "50";
  if (
    Array.from(params.keys()).some(
      (name) =>
        !["q", "outcome", "before", "limit"].includes(name) || params.getAll(name).length !== 1,
    ) ||
    q.length > 128 ||
    /[\p{Cc}\p{Cs}]/u.test(q) ||
    !["", "allowed", "denied", "failed"].includes(outcome) ||
    !/^[1-9]\d{0,15}$/.test(before) ||
    !Number.isSafeInteger(Number(before)) ||
    !/^[1-9]\d{0,2}$/.test(limit) ||
    Number(limit) > 100
  )
    throw new HttpError(400, "Check the audit filters.");
  return { q, outcome, before: Number(before), limit: Number(limit) };
}

function statements(db: DatabaseSync, config: WebConfig, policy: string, now: () => number) {
  const active = db.prepare("SELECT 1 FROM fleet_identity WHERE id=1 AND policy=?");
  const read = db.prepare(
    "SELECT data FROM fleet_sessions WHERE key=? AND expires>? AND EXISTS(SELECT 1 FROM fleet_identity WHERE id=1 AND policy=?)",
  );
  const consume = db.prepare(
    "DELETE FROM fleet_sessions WHERE key=? AND kind='signin' AND expires>? AND EXISTS(SELECT 1 FROM fleet_identity WHERE id=1 AND policy=?) RETURNING data",
  );
  const remove = db.prepare("DELETE FROM fleet_sessions WHERE key=?");
  const revoke = db.prepare("DELETE FROM fleet_sessions WHERE actor=?");
  const count = db.prepare("SELECT count(*) AS n FROM fleet_sessions WHERE kind=?");
  const add = db.prepare("INSERT INTO fleet_sessions VALUES(?,?,?,?,?)");
  const expire = db.prepare("DELETE FROM fleet_sessions WHERE expires<=?");
  const age = db.prepare("DELETE FROM fleet_audit WHERE at<=?");
  const trim = db.prepare("DELETE FROM fleet_audit WHERE id<=?");
  const record = db.prepare(
    "INSERT INTO fleet_audit(at,action,outcome,actor,provider,resource,jobId) VALUES(?,?,?,?,?,?,?)",
  );
  const search =
    db.prepare(`SELECT * FROM fleet_audit WHERE id<? AND at>? AND (?='' OR outcome=?) AND
  (?='' OR instr(lower(action || ' ' || ifnull(actor,'') || ' ' || ifnull(provider,'') || ' ' || ifnull(resource,'') || ' ' || ifnull(jobId,'')),lower(?))>0)
  ORDER BY id DESC LIMIT ?`);
  const oldest = () => now() - (config.auditDays ?? 30) * 86400000;
  function sweep() {
    if (!active.get(policy)) return;
    expire.run(now());
    age.run(oldest());
  }
  sweep();
  // Keep retention independent of traffic. Also enforce it on every read/write.
  const timer = setInterval(() => {
    try {
      sweep();
    } catch {
      /* Reads still enforce both deadlines. */
    }
  }, 3600000);
  timer.unref();
  // Commit the grant change and its audit entry together. A failed database
  // write must never leave a successful, unrecorded sign-in or revocation.
  function change<T>(apply: () => T, event?: AuditEntry) {
    return transaction(db, () => {
      if (!active.get(policy)) throw new HttpError(401, "Sign in to Fleet.");
      const result = apply();
      if (event) {
        const { lastInsertRowid } = record.run(
          now(),
          event.action,
          event.outcome,
          event.actor ?? null,
          event.provider ?? null,
          event.resource ?? null,
          event.jobId ?? null,
        );
        age.run(oldest());
        if (Number(lastInsertRowid) > auditLimit) trim.run(Number(lastInsertRowid) - auditLimit);
      }
      return result;
    });
  }
  function issue(kind: RecordKind, previous: string, value: Pending | Login, event?: AuditEntry) {
    const token = randomToken();
    const limit = kind === "session" ? 8192 : 2048;
    change(() => {
      expire.run(now());
      if (previous) remove.run(keyFor(kind, previous));
      if (Number(count.get(kind)?.n) >= limit)
        throw new HttpError(503, "Too many active sessions.");
      add.run(
        keyFor(kind, token),
        kind,
        "user" in value ? value.user.id : null,
        value.until,
        JSON.stringify(value),
      );
    }, event);
    return token;
  }
  return {
    session(token: string) {
      if (!token) return;
      const row = read.get(keyFor("session", token), now(), policy);
      if (row) return { ...(JSON.parse(String(row.data)) as Login), csrf: csrf(token) };
    },
    issue(previous: string, value: Login, event?: AuditEntry) {
      const token = issue("session", previous, value, event);
      return { token, session: { ...value, csrf: csrf(token) } };
    },
    begin: (previous: string, value: Pending) => issue("signin", previous, value),
    consume(token: string) {
      if (!token) return;
      const row = consume.get(keyFor("signin", token), now(), policy);
      if (row) return JSON.parse(String(row.data)) as Pending;
    },
    logout(session: string, signin: string, event: AuditEntry) {
      change(() => {
        remove.run(keyFor("session", session));
        if (signin) remove.run(keyFor("signin", signin));
      }, event);
    },
    revoke: (actor: string, event: AuditEntry) =>
      change(() => {
        expire.run(now());
        return Number(revoke.run(actor).changes);
      }, event),
    log: (event: AuditEntry) => change(() => undefined, event),
    search(params: URLSearchParams, actor: string) {
      const { q, outcome, before, limit } = parseSearch(params);
      const rows = search.all(before, oldest(), outcome, outcome, q, q, limit + 1);
      const entries = rows.slice(0, limit).map((row) => ({
        ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)),
        self: row.actor === actor,
      }));
      return { entries, ...(rows.length > limit && { next: Number(rows[limit - 1]?.id) }) };
    },
    close() {
      clearInterval(timer);
      db.close();
    },
  };
}

export function webState(config: WebConfig, origin: string, now: () => number) {
  const policy = digest("relay-web-v1:" + JSON.stringify(config));
  const db = new DatabaseSync(privateDatabase(config.stateDirectory), { timeout: 1500 });
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL",
    );
    migrate(db, origin, policy);
    return statements(db, config, policy, now);
  } catch (error) {
    db.close();
    throw error;
  }
}
