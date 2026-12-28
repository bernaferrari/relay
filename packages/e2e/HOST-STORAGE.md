# Coordinator storage and recovery

Use **SQLite** for one coordinator, including a single Mac serving other Macs over HTTPS. Use **PostgreSQL** when the journal must live on a dedicated database server or several coordinator processes need to share it. Workers connect to the coordinator over HTTP on loopback or HTTPS across hosts. Only the coordinator and the backup operator need database access.

## Configure storage

The default `pnpm e2e:host init` creates a private directory and sets an absolute path to `coordinator.sqlite` in `server.json`. Use local storage, a directory owned by the service account with mode 0700 and a regular database file with mode 0600. Keep the SQLite database, WAL and shared-memory files together. Never place them on a shared volume or copy a live database file.

For PostgreSQL, create a dedicated UTF-8 database with a role that can connect, use and create tables in the `public` schema and read and write those tables. Restrict schema access to trusted administrators and that role. Put the following object into a private file supplied by your secret manager, replacing the placeholders and percent-encoding credentials in the URL.

```json
{ "postgres": "postgresql://relay_user@db.example.test:5432/relay?sslmode=verify-full" }
```

Set file permissions to 0600 and run this from the Relay checkout.

```sh
pnpm e2e:host init --dir "$HOME/relay-host" --workers 5 \
  --url https://relay.example.test --database "$HOME/.config/relay/database.json"
```

The server configuration contains a copy of this object. Protect it accordingly. For several coordinator processes, use the same role credentials, worker inventory and database on each host. Keep the URL out of shell arguments and logs. Remote connections require TLS with certificate verification. Use a DNS name matching the certificate and configure Node to trust your internal CA if needed. Loopback connections default to plaintext. The only accepted URL parameter is `sslmode=verify-full` or, on loopback, `sslmode=disable`.

On startup Relay creates the version 1 schema under a database lock. It refuses an incomplete or unknown version. SQLite acquires an immediate transaction and PostgreSQL uses a transaction-scoped advisory lock. Each coordinator operation sees a consistent view of the queue and commits or rolls back as a unit.

## Survive a coordinator outage

Run two or more coordinator processes against the same PostgreSQL primary. Use identical worker IDs, credentials, targets and shared resource names on each. Give workers one stable HTTPS origin. Each coordinator listens on loopback, so use a local reverse proxy on each host or run the processes on different ports behind one proxy. Route requests to healthy processes using `GET /health`, which checks database access. Avoid automatic retries of launch requests at the proxy.

A surviving process can renew an existing lease with the same worker credential, session and lease ID. The database records launch permission before the response goes out. A second launch request is rejected even if the first response was lost. A transient transport failure can retry renewal of that same lease. A rejected renewal or an exhausted local lease budget stops the worker. An expired reservation can return to the queue, while an interrupted launch holds its resources until an operator verifies the target and acknowledges the exact assignment.

The failover test runs two coordinator processes, races workers sharing one resource, kills the process that approved the launch and renews through the survivor. It exercises the HTTP protocol on one machine. Production routing, TLS termination, database replication and promotion are deployment responsibilities. Never promote a database missing committed launch records or allow two independent writable databases. If continuity is uncertain, stop workers and follow the recovery procedure below.

## Back up and restore

1. Pause scheduled submissions, drain workers and let active shards finish. The backup holds the writer lock while copying records. Long backups during a run can delay heartbeats beyond their deadline.
2. Create a new backup on a private filesystem with space for the journal. Use a unique filename for every backup.

```sh
pnpm e2e:host backup --config "$HOME/relay-host/server.json" --out "$HOME/backup/relay-01.snapshot"
```

3. Save the private configuration separately. The snapshot contains plans, assignments and submitted reports, which can include sensitive test output. Back up worker-local captures separately if needed. The SMS broker has its own journal.
4. Before restoring, stop the original coordinator processes and workers. Ensure they cannot reconnect to a second, independent queue. Create a fresh configuration pointing at an **empty** database. Either storage driver can restore the other driver's snapshot.

```sh
pnpm e2e:host restore --config "$HOME/recovery/server.json" --from "$HOME/backup/relay-01.snapshot"
pnpm e2e:host serve --config "$HOME/recovery/server.json"
```

5. Inspect the restored queue using `pnpm e2e:host status --config "$HOME/recovery/viewer.json"`. Recovery invalidates worker sessions, drains all enrolled workers and blocks incomplete work. Check the original target and any external side effects before acknowledging a held worker and enabling it. Use fresh reviewed plans for new work. A snapshot cannot establish what ran after it was taken.

Snapshots are private, unencrypted, versioned binary files. Relay streams sorted key/value records, then verifies a record count and SHA-256 checksum before committing a restore. Corruption, truncation, trailing bytes and duplicate keys roll back the entire operation. Store snapshots on trusted, encrypted media and exercise recovery regularly.

To run the storage and recovery tests, use `cd packages/e2e && node --import tsx --test src/host-storage.test.ts src/host-queue.test.ts`. With `initdb` and `pg_ctl` on PATH under an unprivileged account, the suite creates a temporary loopback PostgreSQL cluster. It never uses an existing server.
