import { writeSnapshot, restoreSnapshot } from "./host-storage-backup.js";
import { openSqlite } from "./host-storage-sqlite.js";

export type HostStorageConfig = { sqlite: string } | { postgres: string };

export interface HostTransaction {
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
  now(): Promise<number>;
}

export interface HostStorage {
  transaction<T>(fn: (tx: HostTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  backup(path: string): Promise<void>;
  restore(path: string): Promise<void>;
}

export type StorageDriver = Pick<HostStorage, "transaction" | "close">;

function keyOf(key: string, empty = false) {
  if (
    typeof key !== "string" ||
    (!empty && !key.length) ||
    key.length > 512 ||
    /[^\x20-\x7e]/u.test(key)
  )
    throw Error("Expected a printable ASCII coordinator record key of up to 512 bytes.");
  return key;
}

// Neither saved transaction handles nor a missed await may write into a
// later caller's transaction on the same connection.
async function scoped<T>(raw: HostTransaction, fn: (tx: HostTransaction) => Promise<T>) {
  let active = true;
  const check = () => {
    if (!active) throw Error("Coordinator transaction has ended.");
  };
  const tx: HostTransaction = {
    async get(key) {
      check();
      return raw.get(keyOf(key));
    },
    async put(key, value) {
      check();
      if (
        typeof value !== "string" ||
        Buffer.byteLength(value) > 64 * 1024 * 1024 ||
        /[\uD800-\uDFFF]/u.test(value)
      )
        throw Error("Expected a UTF-8 coordinator value up to 64 MiB.");
      return raw.put(keyOf(key), value);
    },
    async remove(key) {
      check();
      return raw.remove(keyOf(key));
    },
    async keys(prefix) {
      check();
      return raw.keys(keyOf(prefix, true));
    },
    async now() {
      check();
      return raw.now();
    },
  };
  try {
    return await fn(tx);
  } finally {
    active = false;
  }
}

export async function openHostStorage(config: HostStorageConfig): Promise<HostStorage> {
  if (
    !config ||
    typeof config !== "object" ||
    Object.keys(config).length !== 1 ||
    (!Object.hasOwn(config, "sqlite") && !Object.hasOwn(config, "postgres"))
  )
    throw Error("Configure exactly one coordinator database.");
  const driver =
    "sqlite" in config
      ? await openSqlite(config.sqlite)
      : await (await import("./host-storage-postgres.js")).openPostgres(config.postgres);

  // Each callback may await decisions between queries. Serialize locally
  // before trying to acquire the database's cross-process writer lock.
  let tail = Promise.resolve();
  let closing: Promise<void> | undefined;
  function transaction<T>(fn: (tx: HostTransaction) => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(Error("Coordinator storage is closed."));
    const task = tail.then(() => driver.transaction((tx) => scoped(tx, fn)));
    tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  return {
    transaction,
    close() {
      return (closing ??= tail.then(() => driver.close()));
    },
    backup: (path) => transaction((tx) => writeSnapshot(tx, path)),
    restore: (path) => transaction((tx) => restoreSnapshot(tx, path)),
  };
}
