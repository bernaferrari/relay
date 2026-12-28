import { labMessage } from "./envelope.js";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isVerificationPhoneAlias } from "@relay/protocol/qa-lab";

export type LabRole =
  | { role: "worker"; owner: string }
  | { role: "receiver"; alias: string }
  | { role: "backend" };

export class LabError extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code);
  }
}

type Body = Record<string, unknown>;
type Reservation = { seq: number; owner: string; lease: string | null };
type Fixture = { nonce: string; code: string; received: boolean };
type Reply = { status: number; body: Body };
const ok = { status: 200, body: { ok: true } };
const waiting = { status: 202, body: { status: "waiting" } };
const leaseMs = 45_000;
const waitMs = 15_000;
const deliveryMs = 120_000;

function keys(body: Body, ...names: string[]) {
  if (Object.keys(body).length !== names.length || names.some((name) => !Object.hasOwn(body, name)))
    throw new LabError(400, "invalid_body");
}

function uuid(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
    throw new LabError(400, "invalid_identifier");
  return value;
}

// Create the file privately before SQLite opens its journal. Only inspect
// existing files, as closing another handle may release POSIX record locks.
function ensurePrivateDatabase(path: string) {
  if (path === ":memory:") return;
  if (!path || path.startsWith("file:")) throw Error("Choose a local lab database path.");
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.mode & 0o077 || (process.getuid && process.getuid() !== stat.uid))
      throw Error("Choose a private lab database owned by this user with mode 0600.");
  }
}

/**
 * One broker process owns this local journal. Codes and receipt nonces never
 * enter SQLite. A surviving pending row without its in-memory fixture makes
 * an interrupted exchange fail closed, even if the lease is still current.
 */
export class LabJournal {
  readonly #db: DatabaseSync;
  readonly #readyUntil = new Map<string, number>();
  readonly #fixtures = new Map<string, Fixture>();

  constructor(
    path: string,
    private readonly receivers: ReadonlyMap<string, string>,
  ) {
    ensurePrivateDatabase(path);
    this.#db = new DatabaseSync(path, { timeout: 250 });
    try {
      this.#db.exec(`
        PRAGMA locking_mode = EXCLUSIVE;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS qa_queue (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, request TEXT UNIQUE NOT NULL,
          owner TEXT NOT NULL, lease TEXT UNIQUE, expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS qa_expiry ON qa_queue(expires);
        CREATE TABLE IF NOT EXISTS qa_names (
          seq INTEGER REFERENCES qa_queue(seq) ON DELETE CASCADE, alias TEXT NOT NULL,
          PRIMARY KEY(seq, alias)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS qa_by_alias ON qa_names(alias,seq);
        CREATE TABLE IF NOT EXISTS qa_pending (
          alias TEXT PRIMARY KEY, seq INTEGER NOT NULL REFERENCES qa_queue(seq) ON DELETE CASCADE,
          request TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS qa_seen (key BLOB PRIMARY KEY) WITHOUT ROWID;
      `);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close() {
    this.#fixtures.clear();
    this.#db.close();
  }

  // Keep only a compact marker after completion. Late retries cannot
  // resurrect an expired lease or generate a second message.
  #remember(kind: "claim" | "challenge", id: string) {
    const key = Buffer.from((kind === "claim" ? "01" : "02") + id.replaceAll("-", ""), "hex");
    return this.#db.prepare("INSERT OR IGNORE INTO qa_seen VALUES (?)").run(key).changes === 1;
  }

  #prune(at: number) {
    const expired = this.#db
      .prepare(`
      DELETE FROM qa_pending WHERE expires <= ? OR seq IN
        (SELECT seq FROM qa_queue WHERE expires <= ?) RETURNING request
    `)
      .all(at, at);
    for (const { request } of expired) this.#fixtures.delete(String(request));
    this.#db.prepare("DELETE FROM qa_queue WHERE expires <= ?").run(at);
  }

  sweep(now: () => number) {
    try {
      this.#prune(now());
    } catch {
      // Transactions also check expiry synchronously. A busy database
      // cannot extend a lease or release any code on this timer's behalf.
    }
  }

  #remove(seq: number) {
    const rows = this.#db
      .prepare("DELETE FROM qa_pending WHERE seq = ? RETURNING request")
      .all(seq);
    for (const { request } of rows) this.#fixtures.delete(String(request));
    this.#db.prepare("DELETE FROM qa_queue WHERE seq = ?").run(seq);
    return ok;
  }

  #alias(value: unknown) {
    if (!isVerificationPhoneAlias(value) || !this.receivers.has(value))
      throw new LabError(400, "unknown_alias");
    return value;
  }

  #ownedLease(owner: string, leaseId: unknown) {
    const row = this.#db
      .prepare("SELECT seq FROM qa_queue WHERE lease = ? AND owner = ?")
      .get(uuid(leaseId), owner);
    if (!row) throw new LabError(409, "lease_unavailable");
    return Number(row.seq);
  }

  #ownedRequest(owner: string, id: string) {
    const row = this.#db
      .prepare("SELECT seq,owner,lease FROM qa_queue WHERE request = ?")
      .get(id) as Reservation | undefined;
    if (row && row.owner !== owner) throw new LabError(409, "request_unavailable");
    return row;
  }

  #claim(owner: string, body: Body, at: number): Reply {
    keys(body, "requestId", "aliases");
    const id = uuid(body.requestId);
    if (!Array.isArray(body.aliases) || body.aliases.length < 1 || body.aliases.length > 16)
      throw new LabError(400, "invalid_aliases");
    const aliases = body.aliases.map((value) => this.#alias(value)).sort();
    if (new Set(aliases).size !== aliases.length) throw new LabError(400, "invalid_aliases");
    let row = this.#ownedRequest(owner, id);
    if (row) {
      const names = this.#db
        .prepare("SELECT alias FROM qa_names WHERE seq = ? ORDER BY alias")
        .all(row.seq)
        .map((entry) => entry.alias);
      if (names.length !== aliases.length || names.some((name, i) => name !== aliases[i]))
        throw new LabError(409, "request_changed");
    } else {
      if (!this.#remember("claim", id)) throw new LabError(409, "request_unavailable");
      const { lastInsertRowid } = this.#db
        .prepare("INSERT INTO qa_queue(request,owner,expires) VALUES(?,?,?)")
        .run(id, owner, at + waitMs);
      row = { seq: Number(lastInsertRowid), owner, lease: null };
      const insert = this.#db.prepare("INSERT INTO qa_names(seq,alias) VALUES(?,?)");
      for (const alias of aliases) insert.run(row.seq, alias);
    }

    // FIFO for each conflicting alias. Reserve all requested aliases together.
    // A disjoint job can always pass an older blocked waiter.
    if (
      !row.lease &&
      this.#db
        .prepare(`
      SELECT 1 FROM qa_names mine JOIN qa_names earlier ON earlier.alias = mine.alias
        WHERE mine.seq = ? AND earlier.seq < mine.seq LIMIT 1
    `)
        .get(row.seq)
    ) {
      this.#db.prepare("UPDATE qa_queue SET expires = ? WHERE seq = ?").run(at + waitMs, row.seq);
      return waiting;
    }
    const leaseId = row.lease ?? randomUUID();
    this.#db
      .prepare("UPDATE qa_queue SET lease=?,expires=? WHERE seq=?")
      .run(leaseId, at + leaseMs, row.seq);
    return { status: 200, body: { status: "held", leaseId } };
  }

  // The staging backend binds the sign-in session at ingress. It must
  // carry this public ID across asynchronous work or delivery retries.
  #reservation(alias: string) {
    const row = this.#db
      .prepare(`
      SELECT q.seq, q.request FROM qa_queue q JOIN qa_names n ON n.seq = q.seq
        WHERE n.alias=? AND q.lease IS NOT NULL
    `)
      .get(alias);
    if (!row) throw new LabError(409, "lease_required");
    return row;
  }

  #challenge(body: Body, at: number): Reply {
    keys(body, "alias", "requestId", "reservationId");
    const alias = this.#alias(body.alias);
    const id = uuid(body.requestId);
    const row = this.#reservation(alias);
    if (row.request !== uuid(body.reservationId)) throw new LabError(409, "reservation_changed");
    if ((this.#readyUntil.get(alias) ?? 0) <= at) throw new LabError(409, "receiver_offline");
    if (this.#db.prepare("SELECT 1 FROM qa_pending WHERE alias=?").get(alias))
      throw new LabError(409, "challenge_pending");
    if (!this.#remember("challenge", id)) throw new LabError(409, "request_unavailable");
    const nonce = randomBytes(16).toString("hex");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = at + deliveryMs;
    this.#db
      .prepare("INSERT INTO qa_pending(alias,seq,request,expires) VALUES(?,?,?,?)")
      .run(alias, Number(row.seq), id, expiresAt);
    this.#fixtures.set(id, { nonce, code, received: false });
    const message = labMessage(alias, nonce, code, this.receivers.get(alias)!);
    return { status: 200, body: { message, code, expiresAt } };
  }

  #receipt(receiver: string, body: Body) {
    keys(body, "alias", "nonce");
    if (body.alias !== receiver) throw new LabError(403, "forbidden");
    if (typeof body.nonce !== "string" || !/^[0-9a-f]{32}$/.test(body.nonce))
      throw new LabError(400, "invalid_receipt");
    const row = this.#db.prepare("SELECT request FROM qa_pending WHERE alias=?").get(receiver);
    const fixture = row && this.#fixtures.get(String(row.request));
    if (!fixture || fixture.received || fixture.nonce !== body.nonce)
      throw new LabError(409, "receipt_unavailable");
    fixture.received = true;
    return ok;
  }

  #consume(owner: string, body: Body): Reply {
    keys(body, "leaseId", "alias");
    const alias = this.#alias(body.alias);
    const seq = this.#ownedLease(owner, body.leaseId);
    if (!this.#db.prepare("SELECT 1 FROM qa_names WHERE seq=? AND alias=?").get(seq, alias))
      throw new LabError(409, "lease_unavailable");
    const pending = this.#db
      .prepare("SELECT request FROM qa_pending WHERE seq=? AND alias=?")
      .get(seq, alias);
    if (!pending) return waiting;
    const id = String(pending.request);
    const fixture = this.#fixtures.get(id);
    if (!fixture) throw new LabError(409, "challenge_interrupted");
    if (!fixture.received) return waiting;
    this.#db.prepare("DELETE FROM qa_pending WHERE request=?").run(id);
    this.#fixtures.delete(id);
    return { status: 200, body: { code: fixture.code } };
  }

  #dispatch(path: string, role: LabRole, body: Body, at: number): Reply {
    if (role.role === "backend" && path === "/v1/reservation") {
      keys(body, "alias");
      const row = this.#reservation(this.#alias(body.alias));
      return { status: 200, body: { reservationId: row.request } };
    }
    if (role.role === "backend" && path === "/v1/challenge") return this.#challenge(body, at);
    if (role.role === "receiver" && path === "/v1/ready") {
      keys(body, "alias");
      if (body.alias !== role.alias) throw new LabError(403, "forbidden");
      this.#readyUntil.set(role.alias, at + 30000);
      return ok;
    }
    if (role.role === "receiver" && path === "/v1/receipt") return this.#receipt(role.alias, body);
    if (role.role !== "worker") throw new LabError(403, "forbidden");
    switch (path) {
      case "/v1/claim":
        return this.#claim(role.owner, body, at);
      case "/v1/renew": {
        keys(body, "leaseId");
        const seq = this.#ownedLease(role.owner, body.leaseId);
        this.#db.prepare("UPDATE qa_queue SET expires = ? WHERE seq = ?").run(at + leaseMs, seq);
        return ok;
      }
      case "/v1/release":
        keys(body, "leaseId");
        return this.#remove(this.#ownedLease(role.owner, body.leaseId));
      case "/v1/cancel": {
        keys(body, "requestId");
        const id = uuid(body.requestId);
        const row = this.#ownedRequest(role.owner, id);
        if (row) return this.#remove(row.seq);
        // A cancelled request may still be in transit to the broker.
        this.#remember("claim", id);
        return ok;
      }
      case "/v1/consume":
        return this.#consume(role.owner, body);
      case "/v1/receivers": {
        keys(body);
        const rows = this.#db
          .prepare(`
          SELECT n.alias, count(q.lease) AS busy, count(*)-count(q.lease) AS queued
          FROM qa_queue q JOIN qa_names n ON n.seq=q.seq GROUP BY n.alias
        `)
          .all();
        const byName = new Map(rows.map((row) => [row.alias, row]));
        const receivers = [...this.receivers.keys()].sort().map((alias) => ({
          alias,
          ready: (this.#readyUntil.get(alias) ?? 0) > at,
          busy: Boolean(byName.get(alias)?.busy),
          queued: Number(byName.get(alias)?.queued ?? 0),
        }));
        return { status: 200, body: { receivers } };
      }
      case "/v1/status": {
        keys(body);
        const counts = this.#db
          .prepare(`
          SELECT count(lease) AS active, count(*)-count(lease) AS queued,
            (SELECT count(*) FROM qa_pending) AS pending FROM qa_queue
        `)
          .get();
        return { status: 200, body: { ...counts } };
      }
      default:
        throw new LabError(403, "forbidden");
    }
  }

  handle(path: string, role: LabRole, body: Body, now: () => number): Reply {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const at = now();
      this.#prune(at);
      const reply = this.#dispatch(path, role, body, at);
      this.#db.exec("COMMIT");
      return reply;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
