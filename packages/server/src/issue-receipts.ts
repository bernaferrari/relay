import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { collaborationStateRoot } from "@relay/core";
import type {
  IssueDelivery,
  IssueDestination,
  IssueStatus,
  IssueStatusRequest,
  LinkedIssue,
} from "@relay/protocol";
import type { RequestContext } from "./security.js";

export type Scope = Pick<RequestContext, "organizationId" | "projectId">;
type Source = IssueDelivery["source"];

export function receiptDigest(
  scope: Scope,
  target: IssueDestination,
  source: Source,
  ...text: string[]
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        scope.organizationId,
        scope.projectId,
        target.provider,
        target.destination,
        source.kind,
        source.id,
        ...text,
      ]),
    )
    .digest("hex");
}

export function openReceipts(root: string) {
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "issue-receipts.sqlite"));
  try {
    // Legacy receipts are still valid for deduplication. Replaying the exact draft
    // supplies their missing source association without another provider request.
    db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS receipts (digest TEXT PRIMARY KEY, started INTEGER NOT NULL, reference TEXT);
      CREATE TABLE IF NOT EXISTS issue_links (
        digest TEXT PRIMARY KEY REFERENCES receipts(digest) ON DELETE CASCADE,
        source TEXT NOT NULL,
        status TEXT,
        checked INTEGER
      );
      CREATE INDEX IF NOT EXISTS issue_links_source ON issue_links(source);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function linkedIssues(
  scope: Scope,
  providers: readonly { target: IssueDestination }[],
  source: Source,
  root = collaborationStateRoot(),
): LinkedIssue[] {
  if (!providers.length) return [];
  const db = openReceipts(root);
  try {
    const list = db.prepare(`
      SELECT reference, status, checked FROM issue_links JOIN receipts USING (digest)
      WHERE source = ? AND reference IS NOT NULL ORDER BY started DESC, receipts.rowid DESC LIMIT 20
    `);
    const issues: LinkedIssue[] = [];
    for (const { target } of providers) {
      if (target.provider === "slack") continue;
      for (const row of list.all(receiptDigest(scope, target, source))) {
        if (typeof row.reference !== "string") continue;
        const status =
          typeof row.status === "string" && typeof row.checked === "number"
            ? { name: row.status, checkedAt: row.checked }
            : undefined;
        issues.push({ target, reference: row.reference, ...(status && { status }) });
      }
    }
    return issues;
  } finally {
    db.close();
  }
}

export function saveIssueStatus(
  scope: Scope,
  { target, source, reference }: IssueStatusRequest,
  status: IssueStatus,
  root: string,
) {
  const db = openReceipts(root);
  try {
    db.prepare(`
      UPDATE issue_links SET status = ?, checked = ?
      WHERE source = ? AND digest IN (SELECT digest FROM receipts WHERE reference = ?)
        AND (checked IS NULL OR checked <= ?)
    `).run(
      status.name,
      status.checkedAt,
      receiptDigest(scope, target, source),
      reference,
      status.checkedAt,
    );
  } finally {
    db.close();
  }
}
