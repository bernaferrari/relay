import { runComparisonKey, runTargetProfileId } from "./run-comparison-key.js";
import { runFailureSummary } from "./run-failure-summary.js";
import { readCommittedRunManifest } from "./run-manifest.js";
import {
  captureReviewQueueForRun,
  type CaptureReviewRun,
} from "../capture/capture-review-queue.js";
import { runSummaryLineage } from "./run-matrix-case.js";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { RunReview, RunSummary } from "@relay/protocol";
import { hasFlakyExecution, parseOptionalSourceRevision } from "@relay/protocol";

export type CatalogRecord = RunSummary & { dir: string };

export type CatalogSurfaceComparison = {
  runId: string;
  at: number;
  artifactCapturedAt: number;
};

export type CatalogSummaryCursor = {
  writtenAt: number;
  id: string;
};

export type CatalogSummaryPage = {
  summaries: RunSummary[];
  totalCount: number;
  nextCursor?: CatalogSummaryCursor;
};

const SURFACE_COMPARISON_KEY = /^surface-comparison-v1-[a-f0-9]{64}$/;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`Catalog ${field} must be a string`);
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return requiredText(value, field);
}

function database(root: string): DatabaseSync {
  const db = new DatabaseSync(join(root, ".catalog.sqlite"));
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      dir TEXT NOT NULL UNIQUE,
      action TEXT NOT NULL,
      title TEXT,
      status TEXT NOT NULL,
      outcome TEXT,
      review_json TEXT,
      platform TEXT,
      serial TEXT,
      batch_id TEXT,
      queued_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      duration_ms INTEGER,
      written_at INTEGER NOT NULL,
      frame_count INTEGER NOT NULL,
      artifact_count INTEGER NOT NULL,
      artifact_bytes INTEGER NOT NULL,
      storage_bytes INTEGER NOT NULL DEFAULT 0,
      evidence_complete INTEGER,
      pinned INTEGER NOT NULL DEFAULT 0,
      retention_class TEXT NOT NULL DEFAULT 'standard'
    );
    CREATE INDEX IF NOT EXISTS runs_written_at ON runs(written_at DESC);
    CREATE TABLE IF NOT EXISTS surface_comparisons (
      cache_key TEXT NOT NULL,
      run_id TEXT NOT NULL,
      artifact_captured_at INTEGER NOT NULL,
      run_written_at INTEGER NOT NULL,
      PRIMARY KEY (cache_key, run_id, artifact_captured_at)
    );
    CREATE INDEX IF NOT EXISTS surface_comparisons_exact_key
      ON surface_comparisons(cache_key, run_written_at DESC, artifact_captured_at DESC);
  `);
  const columns = db.prepare("PRAGMA table_info(runs)").all() as Array<{ name?: string }>;
  if (!columns.some((column) => column.name === "review_json")) {
    db.exec("ALTER TABLE runs ADD COLUMN review_json TEXT");
  }
  if (!columns.some((column) => column.name === "source_revision_json")) {
    db.exec("ALTER TABLE runs ADD COLUMN source_revision_json TEXT");
  }
  if (!columns.some((column) => column.name === "storage_bytes")) {
    db.exec("ALTER TABLE runs ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.some((column) => column.name === "source_test_json"))
    db.exec("ALTER TABLE runs ADD COLUMN source_test_json TEXT");
  if (!columns.some((column) => column.name === "capture_summary_json"))
    db.exec("ALTER TABLE runs ADD COLUMN capture_summary_json TEXT");
  if (!columns.some((column) => column.name === "matrix_case_json"))
    db.exec("ALTER TABLE runs ADD COLUMN matrix_case_json TEXT");
  if (!columns.some((column) => column.name === "failure_summary"))
    db.exec("ALTER TABLE runs ADD COLUMN failure_summary TEXT");
  if (!columns.some((column) => column.name === "upstream_flaky"))
    db.exec("ALTER TABLE runs ADD COLUMN upstream_flaky INTEGER");
  if (!columns.some((column) => column.name === "comparison_key"))
    db.exec("ALTER TABLE runs ADD COLUMN comparison_key TEXT");
  if (!columns.some((column) => column.name === "target_profile_id"))
    db.exec("ALTER TABLE runs ADD COLUMN target_profile_id TEXT");
  if (!columns.some((column) => column.name === "app_version"))
    db.exec("ALTER TABLE runs ADD COLUMN app_version TEXT");
  db.exec("PRAGMA user_version=9");
  return db;
}

const summaryMigrations = new Map<string, Promise<void>>();

const SUMMARY_MIGRATION_KEYS = [
  "capture-summary-v1",
  "matrix-case-v2",
  "failure-summary-v1",
  "run-comparison-v2",
] as const;
/** Screenshot counts re-read under the "first capture on a passing run" policy. */
const PASSING_RUN_POLICY_KEY = "capture-summary-explicit-review-v2";
const FLAKY_EXECUTION_KEY = "upstream-flaky-v1";

/** Only pre-migration code runs can have an unindexed runner verdict. */
async function reprojectFlakyExecutions(root: string) {
  const db = database(root);
  try {
    const rows = db
      .prepare(`
      SELECT id, dir, written_at FROM runs
      WHERE upstream_flaky IS NULL AND (action GLOB 'e2e:*' OR action GLOB 'playwright:*')
    `)
      .all() as Array<{ id: string; dir: string; written_at: number }>;
    const update = db.prepare(
      "UPDATE runs SET upstream_flaky=? WHERE id=? AND written_at=? AND upstream_flaky IS NULL",
    );
    for (const row of rows) {
      let run: { artifacts?: unknown; id?: unknown; writtenAt?: unknown };
      try {
        run = JSON.parse((await readCommittedRunManifest(row.dir)).raw);
      } catch {
        continue;
      }
      if (run?.id === row.id && run.writtenAt === row.written_at)
        update.run(Number(hasFlakyExecution(run.artifacts)), row.id, row.written_at);
    }
    db.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?, '1')").run(
      FLAKY_EXECUTION_KEY,
    );
  } finally {
    db.close();
  }
}

/**
 * Passing runs recorded before the review policy still list their first
 * screenshots as pending. Re-read only those rows; the manifest is parsed as
 * plain JSON because the queue needs captures and decisions, not evidence.
 */
async function reprojectPassingRunSummaries(root: string): Promise<void> {
  const db = database(root);
  try {
    const rows = db
      .prepare(
        "SELECT id, dir, capture_summary_json FROM runs WHERE outcome='passed' AND json_extract(capture_summary_json, '$.pending') > 0",
      )
      .all() as Array<{ id: string; dir: string; capture_summary_json: string }>;
    const update = db.prepare("UPDATE runs SET capture_summary_json=? WHERE id=?");
    for (const row of rows) {
      let run: CaptureReviewRun;
      try {
        run = JSON.parse((await readCommittedRunManifest(requiredText(row.dir, "dir"))).raw);
      } catch {
        continue;
      }
      const summary = JSON.stringify(captureReviewQueueForRun(run).summary);
      if (summary !== row.capture_summary_json) update.run(summary, requiredText(row.id, "id"));
    }
    db.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?, '1')").run(
      PASSING_RUN_POLICY_KEY,
    );
  } finally {
    db.close();
  }
}

/** Backfill retained committed manifests once, preserving pins and retention.
 * Pages then read the indexed projection without rescanning run directories. */
async function summaryDatabase(root: string): Promise<DatabaseSync> {
  const db = database(root);
  const recorded = (key: string) =>
    Boolean(db.prepare("SELECT value FROM metadata WHERE key=?").get(key));
  const backfill = !SUMMARY_MIGRATION_KEYS.every(recorded);
  const reproject = !recorded(PASSING_RUN_POLICY_KEY);
  const reindexFlaky = !recorded(FLAKY_EXECUTION_KEY);
  if (!backfill && !reproject && !reindexFlaky) return db;
  db.close();
  const key = resolve(root);
  let migration = summaryMigrations.get(key);
  if (!migration) {
    migration = (async () => {
      if (backfill) {
        await rebuildRunCatalog(root, { preserveExisting: true, backfillSummariesOnly: true });
        const migrated = database(root);
        try {
          const record = migrated.prepare(
            "INSERT OR REPLACE INTO metadata(key,value) VALUES(?, '1')",
          );
          for (const name of SUMMARY_MIGRATION_KEYS) record.run(name);
        } finally {
          migrated.close();
        }
      }
      if (reproject || backfill) await reprojectPassingRunSummaries(root);
      if (reindexFlaky) await reprojectFlakyExecutions(root);
    })();
    summaryMigrations.set(key, migration);
  }
  try {
    await migration;
  } finally {
    if (summaryMigrations.get(key) === migration) summaryMigrations.delete(key);
  }
  return database(root);
}

function rowToRecord(row: Record<string, unknown>): CatalogRecord {
  return {
    ...(row.comparison_key
      ? { comparisonKey: requiredText(row.comparison_key, "comparison_key") }
      : {}),
    ...(row.target_profile_id
      ? { targetProfileId: requiredText(row.target_profile_id, "target_profile_id") }
      : {}),
    ...(row.app_version ? { appVersion: requiredText(row.app_version, "app_version") } : {}),
    ...(row.upstream_flaky === 1 ? { flaky: true } : {}),
    ...(row.matrix_case_json
      ? { matrixCase: JSON.parse(requiredText(row.matrix_case_json, "matrix_case_json")) }
      : {}),
    ...(row.source_test_json
      ? { sourceTest: JSON.parse(requiredText(row.source_test_json, "source_test_json")) }
      : {}),
    ...(row.failure_summary
      ? { failureSummary: requiredText(row.failure_summary, "failure_summary") }
      : {}),
    ...(row.capture_summary_json
      ? {
          captureSummary: JSON.parse(
            requiredText(row.capture_summary_json, "capture_summary_json"),
          ),
        }
      : {}),
    id: requiredText(row.id, "id"),
    dir: requiredText(row.dir, "dir"),
    action: requiredText(row.action, "action"),
    ...(row.title ? { title: requiredText(row.title, "title") } : {}),
    status: requiredText(row.status, "status"),
    queuedAt: Number(row.queued_at),
    ...(row.started_at == null ? {} : { startedAt: Number(row.started_at) }),
    ...(row.finished_at == null ? {} : { finishedAt: Number(row.finished_at) }),
    ...(row.duration_ms == null ? {} : { durationMs: Number(row.duration_ms) }),
    ...(row.platform ? { platform: requiredText(row.platform, "platform") } : {}),
    ...(row.serial ? { serial: requiredText(row.serial, "serial") } : {}),
    ...(row.outcome ? { outcome: requiredText(row.outcome, "outcome") } : {}),
    ...(row.review_json
      ? { review: JSON.parse(requiredText(row.review_json, "review_json")) as RunReview }
      : {}),
    ...(row.source_revision_json
      ? {
          sourceRevision: parseOptionalSourceRevision(
            JSON.parse(requiredText(row.source_revision_json, "source_revision_json")),
          ),
        }
      : {}),
    ...(row.batch_id ? { batchId: requiredText(row.batch_id, "batch_id") } : {}),
    frameCount: Number(row.frame_count),
    writtenAt: Number(row.written_at),
    artifactCount: Number(row.artifact_count),
    artifactBytes: Number(row.artifact_bytes),
    storageBytes: Number(row.storage_bytes),
    ...(row.evidence_complete == null ? {} : { evidenceComplete: Boolean(row.evidence_complete) }),
    pinned: Boolean(row.pinned),
    retentionClass: row.retention_class === "protected" ? "protected" : "standard",
  };
}

async function committedDirectoryBytes(directory: string): Promise<number> {
  let total = 0;
  const visit = async (path: string): Promise<void> => {
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        await visit(child);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`run directory contains unsupported entry: ${child}`);
      }
      total += (await stat(child)).size;
      if (!Number.isSafeInteger(total)) throw new Error("run directory byte count is unsafe");
    }
  };
  await visit(directory);
  return total;
}

function indexedSurfaceComparisons(run: Record<string, unknown>): Array<{
  key: string;
  capturedAt: number;
}> {
  if (!Array.isArray(run.artifacts)) return [];
  const indexed: Array<{ key: string; capturedAt: number }> = [];
  for (const artifact of run.artifacts) {
    if (!artifact || typeof artifact !== "object") continue;
    const item = artifact as { kind?: unknown; capturedAt?: unknown; data?: unknown };
    if (
      item.kind !== "logical-scroll-surface-result" ||
      !item.data ||
      typeof item.data !== "object"
    ) {
      continue;
    }
    const cache = (item.data as { cache?: unknown }).cache;
    if (!cache || typeof cache !== "object") continue;
    const key = (cache as { key?: unknown }).key;
    if (typeof key !== "string" || !SURFACE_COMPARISON_KEY.test(key)) continue;
    const capturedAt = typeof item.capturedAt === "number" ? item.capturedAt : 0;
    if (!Number.isFinite(capturedAt)) continue;
    indexed.push({ key, capturedAt });
  }
  return indexed;
}

export async function indexRun(
  root: string,
  run: Record<string, unknown>,
  options: { backfillSummariesOnly?: boolean } = {},
): Promise<void> {
  await mkdir(root, { recursive: true });
  const storageBytes = await committedDirectoryBytes(String(run.dir));
  const db = database(root);
  let backfillTransaction = false;
  try {
    const lineage = runSummaryLineage(run);
    const comparisonKey = runComparisonKey(run) ?? null;
    const targetProfileId = runTargetProfileId(run) ?? null;
    const appVersion = optionalText(run.appVersion, "appVersion");
    // Lock before checking existence so a concurrent normal index cannot turn
    // this historical insert into an overwrite of current mutable Run state.
    if (options.backfillSummariesOnly) {
      db.exec("BEGIN IMMEDIATE");
      backfillTransaction = true;
      if (db.prepare("SELECT id FROM runs WHERE id=?").get(String(run.id))) {
        db.prepare(`
          UPDATE runs SET
            capture_summary_json=COALESCE(capture_summary_json, ?),
            source_test_json=?, matrix_case_json=?,
            comparison_key=CASE WHEN written_at=? THEN ? ELSE comparison_key END,
            target_profile_id=CASE WHEN written_at=? THEN ? ELSE target_profile_id END,
            app_version=CASE WHEN written_at=? THEN ? ELSE app_version END,
            upstream_flaky=CASE WHEN written_at=? THEN ? ELSE upstream_flaky END,
            failure_summary=CASE WHEN written_at=? AND outcome IS ? THEN ? ELSE failure_summary END
          WHERE id=?
        `).run(
          JSON.stringify(captureReviewQueueForRun(run as CaptureReviewRun).summary),
          JSON.stringify(lineage.sourceTest) ?? null,
          JSON.stringify(lineage.matrixCase) ?? null,
          Number(run.writtenAt),
          comparisonKey,
          Number(run.writtenAt),
          targetProfileId,
          Number(run.writtenAt),
          appVersion,
          Number(run.writtenAt),
          Number(hasFlakyExecution(run.artifacts)),
          Number(run.writtenAt),
          optionalText(run.outcome, "outcome"),
          runFailureSummary(run) ?? null,
          String(run.id),
        );
        db.exec("COMMIT");
        backfillTransaction = false;
        return;
      }
    }
    const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
    const frames = Array.isArray(run.frames) ? run.frames : [];
    const frameBytes = frames.reduce(
      (total, frame) =>
        total +
        (frame &&
        typeof frame === "object" &&
        typeof (frame as { bytes?: unknown }).bytes === "number"
          ? (frame as { bytes: number }).bytes
          : 0),
      0,
    );
    const artifactBytes =
      frameBytes +
      artifacts.reduce((total, artifact) => {
        if (!artifact || typeof artifact !== "object") return total;
        const data = (artifact as { data?: unknown }).data;
        if (!data || typeof data !== "object") return total;
        const files = (data as { files?: unknown }).files;
        if (!Array.isArray(files)) return total;
        return (
          total +
          files.reduce(
            (sum, file) =>
              sum +
              (file &&
              typeof file === "object" &&
              typeof (file as { bytes?: unknown }).bytes === "number"
                ? (file as { bytes: number }).bytes
                : 0),
            0,
          )
        );
      }, 0);
    const evidence = run.evidence as { finishedAt?: unknown } | undefined;
    db.prepare(`
      INSERT INTO runs (
        id, dir, action, title, status, outcome, review_json, platform, serial, batch_id,
        queued_at, started_at, finished_at, duration_ms, written_at, frame_count,
        artifact_count, artifact_bytes, storage_bytes, evidence_complete, source_revision_json, source_test_json, capture_summary_json, matrix_case_json, failure_summary, upstream_flaky, comparison_key, target_profile_id, app_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        dir=excluded.dir, action=excluded.action, title=excluded.title, status=excluded.status,
        outcome=excluded.outcome, review_json=excluded.review_json, platform=excluded.platform, serial=excluded.serial,
        batch_id=excluded.batch_id, queued_at=excluded.queued_at, started_at=excluded.started_at,
        finished_at=excluded.finished_at, duration_ms=excluded.duration_ms,
        written_at=excluded.written_at, frame_count=excluded.frame_count,
        artifact_count=excluded.artifact_count, artifact_bytes=excluded.artifact_bytes,
        storage_bytes=excluded.storage_bytes, evidence_complete=excluded.evidence_complete,
        source_revision_json=excluded.source_revision_json, source_test_json=excluded.source_test_json, capture_summary_json=excluded.capture_summary_json, matrix_case_json=excluded.matrix_case_json, failure_summary=excluded.failure_summary, upstream_flaky=excluded.upstream_flaky, comparison_key=excluded.comparison_key,
        target_profile_id=excluded.target_profile_id, app_version=excluded.app_version
    `).run(
      String(run.id),
      String(run.dir),
      String(run.action),
      optionalText(run.title, "title"),
      String(run.status),
      optionalText(run.outcome, "outcome"),
      run.review == null ? null : JSON.stringify(run.review),
      optionalText(run.platform, "platform"),
      optionalText(run.serial, "serial"),
      optionalText(run.batchId, "batch_id"),
      Number(run.queuedAt),
      run.startedAt == null ? null : Number(run.startedAt),
      run.finishedAt == null ? null : Number(run.finishedAt),
      run.durationMs == null ? null : Number(run.durationMs),
      Number(run.writtenAt),
      Number(run.frameCount ?? frames.length),
      artifacts.length,
      artifactBytes,
      storageBytes,
      evidence?.finishedAt ? 1 : 0,
      run.sourceRevision == null ? null : JSON.stringify(run.sourceRevision),
      JSON.stringify(lineage.sourceTest) ?? null,
      JSON.stringify(captureReviewQueueForRun(run as CaptureReviewRun).summary),
      JSON.stringify(lineage.matrixCase) ?? null,
      runFailureSummary(run) ?? null,
      Number(hasFlakyExecution(run.artifacts)),
      comparisonKey,
      targetProfileId,
      appVersion,
    );
    db.prepare("DELETE FROM surface_comparisons WHERE run_id=?").run(String(run.id));
    const insertSurfaceComparison = db.prepare(`
      INSERT INTO surface_comparisons(cache_key, run_id, artifact_captured_at, run_written_at)
      VALUES (?, ?, ?, ?)
    `);
    for (const comparison of indexedSurfaceComparisons(run)) {
      insertSurfaceComparison.run(
        comparison.key,
        String(run.id),
        comparison.capturedAt,
        Number(run.writtenAt),
      );
    }
    if (backfillTransaction) {
      db.exec("COMMIT");
      backfillTransaction = false;
    }
  } catch (error) {
    if (backfillTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

/** Exact-key accelerator for reusable immutable surface evidence. The canonical
 * run manifest remains authoritative; callers reload the selected immutable
 * manifest before considering its artifact. */
export async function catalogSurfaceComparisons(
  root: string,
  cacheKey: string,
): Promise<CatalogSurfaceComparison[]> {
  if (!SURFACE_COMPARISON_KEY.test(cacheKey)) return [];
  await mkdir(root, { recursive: true });
  const db = database(root);
  try {
    const rows = db
      .prepare(
        `SELECT run_id, artifact_captured_at, run_written_at
         FROM surface_comparisons WHERE cache_key=?
         ORDER BY run_written_at DESC, artifact_captured_at DESC LIMIT 32`,
      )
      .all(cacheKey) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      runId: String(row.run_id),
      at: Number(row.run_written_at),
      artifactCapturedAt: Number(row.artifact_captured_at),
    }));
  } finally {
    db.close();
  }
}

export async function catalogSummaries(
  root: string,
  limit = 40,
  actionPrefix?: string,
): Promise<RunSummary[]> {
  return (await catalogRecords(root, limit, actionPrefix)).map(
    ({ dir: _dir, ...summary }) => summary,
  );
}

/** Newest catalog rows with the directory each Run lives in. */
export async function catalogRecords(
  root: string,
  limit = 40,
  actionPrefix?: string,
): Promise<CatalogRecord[]> {
  await mkdir(root, { recursive: true });
  const db = await summaryDatabase(root);
  try {
    const rows = (
      actionPrefix
        ? db
            .prepare(
              "SELECT * FROM runs WHERE substr(action, 1, ?) = ? ORDER BY written_at DESC, id DESC LIMIT ?",
            )
            .all(actionPrefix.length, actionPrefix, limit)
        : db.prepare("SELECT * FROM runs ORDER BY written_at DESC, id DESC LIMIT ?").all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToRecord);
  } finally {
    db.close();
  }
}

/** Read one bounded, stable page from the rebuildable run-summary catalog. */
export async function catalogSummaryPage(
  root: string,
  limit = 40,
  actionPrefix?: string,
  cursor?: CatalogSummaryCursor,
  appMapId?: string,
): Promise<CatalogSummaryPage> {
  await mkdir(root, { recursive: true });
  const db = await summaryDatabase(root);
  try {
    const filter = appMapId
      ? " WHERE (json_extract(source_test_json, '$.appMapId') = ? OR substr(action, 1, ?) = ?)"
      : actionPrefix
        ? " WHERE substr(action, 1, ?) = ?"
        : "";
    const cursorFilter = cursor
      ? `${filter ? " AND" : " WHERE"} (written_at < ? OR (written_at = ? AND id < ?))`
      : "";
    const args: Array<string | number> = appMapId
      ? [appMapId, `app-map:${appMapId}:`.length, `app-map:${appMapId}:`]
      : actionPrefix
        ? [actionPrefix.length, actionPrefix]
        : [];
    if (cursor) args.push(cursor.writtenAt, cursor.writtenAt, cursor.id);
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS count FROM runs${filter}`)
      .get(...args.slice(0, appMapId ? 3 : actionPrefix ? 2 : 0)) as {
      count?: number;
    };
    const rows = db
      .prepare(
        `SELECT * FROM runs${filter}${cursorFilter} ORDER BY written_at DESC, id DESC LIMIT ?`,
      )
      .all(...args, Math.max(1, Math.min(Math.floor(limit), 200)) + 1) as Array<
      Record<string, unknown>
    >;
    const hasMore = rows.length > Math.max(1, Math.min(Math.floor(limit), 200));
    const pageRows = hasMore ? rows.slice(0, -1) : rows;
    const summaries = pageRows.map((row) => {
      const { dir: _dir, ...summary } = rowToRecord(row);
      return summary;
    });
    const last = pageRows.at(-1);
    return {
      summaries,
      totalCount: Number(totalRow.count ?? 0),
      ...(hasMore && last
        ? { nextCursor: { writtenAt: Number(last.written_at), id: String(last.id) } }
        : {}),
    };
  } finally {
    db.close();
  }
}

/**
 * Each saved Test's newest run across the whole history (a page of recent
 * runs misses Tests that ran last week). Keyed by App Map and Test.
 */
export async function catalogLatestRunPerTest(
  root: string,
  appMapId?: string,
): Promise<Array<Omit<CatalogRecord, "dir">>> {
  await mkdir(root, { recursive: true });
  const db = await summaryDatabase(root);
  try {
    const rows = db.prepare("SELECT * FROM runs ORDER BY written_at DESC, id DESC").all() as Array<
      Record<string, unknown>
    >;
    const seen = new Set<string>();
    const latest: Array<Omit<CatalogRecord, "dir">> = [];
    for (const row of rows) {
      const { dir: _dir, ...summary } = rowToRecord(row);
      const source = (summary as { sourceTest?: { appMapId?: string; testId?: string } })
        .sourceTest;
      const action = /^app-map:([^:]+):test:([^:]+)(?::|$)/u.exec(
        requiredText(row.action ?? "", "action"),
      );
      const app = source?.appMapId ?? action?.[1];
      const test = source?.testId ?? action?.[2];
      if (!app || !test || (appMapId && app !== appMapId)) continue;
      const key = `${app}\0${test}`;
      if (seen.has(key)) continue;
      seen.add(key);
      latest.push(summary);
    }
    return latest;
  } finally {
    db.close();
  }
}

export async function catalogRunDirectory(root: string, id: string): Promise<string | null> {
  await mkdir(root, { recursive: true });
  const db = database(root);
  try {
    const row = db.prepare("SELECT dir FROM runs WHERE id=?").get(id) as
      | { dir?: string }
      | undefined;
    return row?.dir ?? null;
  } finally {
    db.close();
  }
}

/** Resolve a quote's Run ids with one catalog open, including large batches. */
export async function catalogRunDirectories(
  root: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const directories = new Map<string, string>();
  if (!ids.length) return directories;
  await mkdir(root, { recursive: true });
  const db = database(root);
  try {
    const unique = [...new Set(ids)];
    const batchSize = 400;
    for (let offset = 0; offset < unique.length; offset += batchSize) {
      const batch = unique.slice(offset, offset + batchSize);
      const placeholders = batch.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT id, dir FROM runs WHERE id IN (${placeholders})`)
        .all(...batch) as Array<{ id: string; dir: string }>;
      for (const row of rows) directories.set(row.id, row.dir);
    }
    return directories;
  } finally {
    db.close();
  }
}

export async function setRunPinned(root: string, id: string, pinned: boolean): Promise<boolean> {
  await mkdir(root, { recursive: true });
  const db = database(root);
  try {
    return db.prepare("UPDATE runs SET pinned=? WHERE id=?").run(pinned ? 1 : 0, id).changes > 0;
  } finally {
    db.close();
  }
}

export async function rebuildRunCatalog(
  root: string,
  options: { preserveExisting?: boolean; backfillSummariesOnly?: boolean } = {},
): Promise<{ indexed: number; incomplete: number }> {
  await mkdir(root, { recursive: true });
  const db = database(root);
  if (!options.preserveExisting) {
    db.exec("DELETE FROM runs");
    db.exec("DELETE FROM surface_comparisons");
  }
  db.close();
  let indexed = 0;
  let incomplete = 0;
  for (const entry of await readdir(root)) {
    const dir = join(root, entry);
    try {
      if (!(await stat(dir)).isDirectory()) continue;
      const { raw } = await readCommittedRunManifest(dir);
      const run = JSON.parse(raw) as Record<string, unknown>;
      run.dir = dir;
      await indexRun(root, run, { backfillSummariesOnly: options.backfillSummariesOnly });
      indexed += 1;
    } catch {
      if (!entry.startsWith(".")) incomplete += 1;
    }
  }
  const checkedAt = Date.now();
  const metadata = database(root);
  metadata
    .prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES('last_integrity_check',?)")
    .run(String(checkedAt));
  metadata.close();
  return { indexed, incomplete };
}

export type RetentionPolicy = { maxAgeDays?: number; maxBytes?: number; dryRun?: boolean };

export async function applyRunRetention(
  root: string,
  policy: RetentionPolicy,
): Promise<{ disabled: boolean; candidates: RunSummary[]; deleted: string[] }> {
  if (!policy.maxAgeDays && !policy.maxBytes)
    return { disabled: true, candidates: [], deleted: [] };
  const db = database(root);
  const rows = db.prepare("SELECT * FROM runs ORDER BY written_at ASC").all() as Array<
    Record<string, unknown>
  >;
  const records = rows.map(rowToRecord);
  const cutoff = policy.maxAgeDays ? Date.now() - policy.maxAgeDays * 86_400_000 : -Infinity;
  let total = records.reduce((sum, run) => sum + run.storageBytes, 0);
  const candidates: CatalogRecord[] = [];
  for (const run of records) {
    if (run.pinned || run.retentionClass === "protected") continue;
    if (run.writtenAt < cutoff || (policy.maxBytes !== undefined && total > policy.maxBytes)) {
      candidates.push(run);
      total -= run.storageBytes;
    }
  }
  const deleted: string[] = [];
  if (!policy.dryRun) {
    const audit = join(root, "retention-audit.jsonl");
    for (const run of candidates) {
      const directory = resolve(run.dir);
      if (resolve(root, basename(directory)) !== directory) continue;
      await rm(directory, { recursive: true, force: true });
      db.prepare("DELETE FROM surface_comparisons WHERE run_id=?").run(run.id);
      db.prepare("DELETE FROM runs WHERE id=?").run(run.id);
      await writeFile(
        audit,
        `${JSON.stringify({ at: Date.now(), action: "delete", runId: run.id, dir: basename(directory) })}\n`,
        { flag: "a", mode: 0o600 },
      );
      deleted.push(run.id);
    }
  }
  db.close();
  return {
    disabled: false,
    candidates: candidates.map(({ dir: _dir, ...summary }) => summary),
    deleted,
  };
}

export async function runStorageHealth(root: string): Promise<{
  totalRuns: number;
  artifactBytes: number;
  storageBytes: number;
  incomplete: number;
  lastIntegrityCheck?: number;
}> {
  await mkdir(root, { recursive: true });
  const db = database(root);
  const totals = db
    .prepare(
      "SELECT COUNT(*) AS total, COALESCE(SUM(artifact_bytes),0) AS artifact_bytes, COALESCE(SUM(storage_bytes),0) AS storage_bytes FROM runs",
    )
    .get() as { total: number; artifact_bytes: number; storage_bytes: number };
  const checked = db
    .prepare("SELECT value FROM metadata WHERE key='last_integrity_check'")
    .get() as { value: string } | undefined;
  db.close();
  let incomplete = 0;
  for (const entry of await readdir(root)) {
    if (entry.startsWith(".")) continue;
    try {
      const info = await stat(join(root, entry));
      if (info.isDirectory()) await stat(join(root, entry, "run.json"));
    } catch {
      incomplete += 1;
    }
  }
  return {
    totalRuns: Number(totals.total),
    artifactBytes: Number(totals.artifact_bytes),
    storageBytes: Number(totals.storage_bytes),
    incomplete,
    ...(checked ? { lastIntegrityCheck: Number(checked.value) } : {}),
  };
}
