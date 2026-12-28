import { closeSync, lstatSync, openSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import type { HostTransaction, StorageDriver } from "./host-storage.js";

function privateJournal(path: string) {
  if (path === ":memory:") return;
  if (typeof path !== "string" || !path || path.startsWith("file:"))
    throw Error("Expected a local coordinator database path.");
  const directory = statSync(dirname(path));
  if (!directory.isDirectory() || directory.mode & 0o022)
    throw Error("Use a private coordinator database directory.");
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Do not open and close an existing file descriptor. Doing so could
    // release another SQLite connection's POSIX record locks.
    const info = lstatSync(path);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw Error("Use a private coordinator database owned by this user, mode 0600.");
  }
}

// Waiting in sqlite3_busy_timeout would block a local transaction that
// needs the Node event loop in order to release the lock.
async function acquire(db: DatabaseSync, command: string) {
  const end = performance.now() + 15000;
  for (;;) {
    try {
      db.exec(command);
      return;
    } catch (error) {
      const code = (error as { errcode?: number }).errcode;
      if (code === undefined || ![5, 6].includes(code & 255) || performance.now() >= end)
        throw error;
      await sleep(12);
    }
  }
}

async function locked<T>(db: DatabaseSync, run: () => Promise<T>): Promise<T> {
  await acquire(db, "BEGIN IMMEDIATE");
  try {
    const result = await run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function migrate(db: DatabaseSync) {
  const found = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE name IN ('relay_host_version','relay_host_records')",
    )
    .all();
  if (!found.length) {
    db.exec(`
      CREATE TABLE relay_host_version (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL) STRICT;
      INSERT INTO relay_host_version VALUES (1,1);
      CREATE TABLE relay_host_records (key TEXT PRIMARY KEY, value BLOB NOT NULL) STRICT, WITHOUT ROWID;
    `);
    return;
  }
  if (
    found.length !== 2 ||
    db.prepare("SELECT version FROM relay_host_version WHERE id=1").get()?.version !== 1
  )
    throw Error("Unsupported or incomplete coordinator schema.");
}

export async function openSqlite(path: string): Promise<StorageDriver> {
  privateJournal(path);
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
    await acquire(db, "PRAGMA journal_mode=WAL");
    db.exec("PRAGMA synchronous=FULL");
    await locked(db, async () => migrate(db));
    const read = db.prepare("SELECT value FROM relay_host_records WHERE key=?");
    const write = db.prepare(
      "INSERT INTO relay_host_records(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    );
    const remove = db.prepare("DELETE FROM relay_host_records WHERE key=?");
    const keys = db.prepare(
      "SELECT key FROM relay_host_records WHERE key>=? AND key<? ORDER BY key",
    );
    const time = db.prepare("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS ms");
    const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
    const tx: HostTransaction = {
      async get(key) {
        const row = read.get(key);
        if (!row) return;
        if (!(row.value instanceof Uint8Array)) throw Error("Malformed coordinator record.");
        return decoder.decode(row.value);
      },
      async put(key, value) {
        write.run(key, Buffer.from(value));
      },
      async remove(key) {
        remove.run(key);
      },
      async keys(prefix) {
        return keys.all(prefix, prefix + "\x7f").map((row) => String(row.key));
      },
      async now() {
        return Number(time.get()!.ms);
      },
    };
    return {
      transaction: (fn) => locked(db, () => fn(tx)),
      async close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
