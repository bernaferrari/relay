import { isIP } from "node:net";
import postgres, { type TransactionSql } from "postgres";
import type { HostTransaction, StorageDriver } from "./host-storage.js";

// Parse only the small, explicit URL dialect used by Relay. In particular,
// never pass connection string parameters to the driver's file or host options.
function connect(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const loopback = ["127.0.0.1", "::1", "localhost"].includes(host);
    const mode = url.searchParams.get("sslmode");
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !(isIP(host) || /^[a-zA-Z0-9.-]+$/.test(host)) ||
      !user ||
      !database ||
      database.includes("/") ||
      Array.from(user + password + database).some((char) => char.charCodeAt(0) < 32) ||
      url.hash ||
      url.port === "0" ||
      url.searchParams.size !== (mode === null ? 0 : 1) ||
      (mode !== null && mode !== "verify-full" && !(loopback && mode === "disable"))
    )
      throw Error();
    return postgres({
      host: [host],
      port: Number(url.port || 5432),
      database,
      user,
      password,
      ssl: !loopback || mode === "verify-full" ? { rejectUnauthorized: true } : false,
      max: 1,
      connect_timeout: 8,
      queue_timeout: 15,
      query_timeout: 30,
      onnotice: false,
      debug: false,
      prepare: false,
      fetch_types: false,
      connection: { application_name: "relay-coordinator" },
    });
  } catch {
    throw Error(
      "Use a PostgreSQL URL with a user, host and database. Remote hosts require verified TLS.",
    );
  }
}

async function lock(sql: TransactionSql) {
  await sql`SET LOCAL lock_timeout = '15s'`;
  await sql`SET LOCAL search_path = pg_catalog`;
  // One transaction-scoped lock per dedicated database. Acquiring it in
  // READ COMMITTED ensures subsequent statements see the previous commit.
  await sql`SELECT pg_advisory_xact_lock(1380273241,1)`;
}

async function migrate(sql: TransactionSql) {
  await lock(sql);
  const [schema] =
    await sql`SELECT to_regclass('public.relay_host_version') AS version, to_regclass('public.relay_host_records') AS records`;
  if (!schema.version && !schema.records) {
    await sql`CREATE TABLE public.relay_host_version (id integer PRIMARY KEY CHECK(id=1), version integer NOT NULL)`;
    await sql`INSERT INTO public.relay_host_version VALUES (1,1)`;
    await sql`CREATE TABLE public.relay_host_records (key text COLLATE "C" PRIMARY KEY, value bytea NOT NULL)`;
    return;
  }
  if (
    !schema.records ||
    !schema.version ||
    (await sql`SELECT version FROM public.relay_host_version WHERE id=1`)[0]?.version !== 1
  )
    throw Error("Unsupported or incomplete coordinator schema.");
}

function queries(sql: TransactionSql): HostTransaction {
  const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
  return {
    async get(key) {
      const [row] = await sql`SELECT value FROM public.relay_host_records WHERE key=${key}`;
      if (!row) return;
      if (!(row.value instanceof Uint8Array)) throw Error("Malformed coordinator record.");
      return decoder.decode(row.value);
    },
    async put(key, value) {
      await sql`INSERT INTO public.relay_host_records(key,value) VALUES (${key},${Buffer.from(value)}) ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
    },
    async remove(key) {
      await sql`DELETE FROM public.relay_host_records WHERE key=${key}`;
    },
    async keys(prefix) {
      const rows =
        await sql`SELECT key FROM public.relay_host_records WHERE key>=${prefix} AND key<${prefix + "\x7f"} ORDER BY key`;
      return rows.map((row) => String(row.key));
    },
    async now() {
      const [row] =
        await sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS ms`;
      return Number(row.ms);
    },
  };
}

export async function openPostgres(url: string): Promise<StorageDriver> {
  const db = connect(url);
  try {
    await db.begin("isolation level read committed", migrate);
  } catch {
    await db.end({ timeout: 1 }).catch(() => {});
    throw Error(
      "Unable to open coordinator PostgreSQL storage. Check connectivity, privileges and schema version.",
    );
  }
  return {
    async transaction<T>(fn: (tx: HostTransaction) => Promise<T>): Promise<T> {
      let callbackError: unknown;
      try {
        const { value } = await db.begin("isolation level read committed", async (sql) => {
          await lock(sql);
          try {
            return { value: await fn(queries(sql)) };
          } catch (error) {
            callbackError = error;
            throw error;
          }
        });
        return value;
      } catch (error) {
        // Never surface driver diagnostics, which can contain query values
        // or connection metadata. Preserve caller-defined domain failures.
        if (
          error === callbackError &&
          !(error instanceof postgres.PostgresError) &&
          !(error && typeof error === "object" && "code" in error && "query" in error)
        )
          throw error;
        throw Error(
          "Coordinator PostgreSQL transaction failed. Inspect the database before retrying.",
        );
      }
    },
    async close() {
      await db.end({ timeout: 5 });
    },
  };
}
