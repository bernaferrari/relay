import type { DatabaseSync } from "node:sqlite";
import type {
  DurableWorkflowAuditEvent,
  DurableWorkflowRecord,
  DurableWorkflowResourceRef,
} from "@relay/protocol";
import { parseRowDocument } from "./collaboration-db.js";
import { workflowRecordsByResources } from "../workflow/workflow-resource-queries.js";
import { documents } from "../app-map/app-map-store-helpers.js";
export type WorkflowStore = {
  workflowRecord(workflowId: string): DurableWorkflowRecord | undefined;
  workflowRecordsByResource(
    organizationId: string,
    projectId: string,
    workflowKind: DurableWorkflowRecord["kind"],
    resourceKind: DurableWorkflowResourceRef["kind"],
    resourceId: string,
  ): DurableWorkflowRecord[];
  workflowRecordsByResources(
    organizationId: string,
    projectId: string,
    workflowKind: DurableWorkflowRecord["kind"],
    resourceKind: DurableWorkflowResourceRef["kind"],
    resourceIds: readonly string[],
  ): DurableWorkflowRecord[];
  workflowRecordEvents(workflowId: string): DurableWorkflowAuditEvent[];
  insertWorkflowRecord(record: DurableWorkflowRecord, event: DurableWorkflowAuditEvent): boolean;
  compareAndSetWorkflowRecord(
    expectedVersion: number,
    record: DurableWorkflowRecord,
    event: DurableWorkflowAuditEvent,
  ): "updated" | "stale" | "missing";
};

export function createWorkflowStore(db: DatabaseSync): WorkflowStore {
  function appendEvent(event: DurableWorkflowAuditEvent) {
    db.prepare(
      `INSERT INTO workflow_record_events
         (workflow_id, sequence, version, document, created_at)
         VALUES (?, ?, ?, ?, ?)`,
    ).run(event.workflowId, event.sequence, event.version, JSON.stringify(event), event.at);
  }
  return {
    workflowRecord(workflowId) {
      return parseRowDocument<DurableWorkflowRecord>(
        db
          .prepare("SELECT document FROM workflow_records WHERE workflow_id = ?")
          .get(workflowId) as { document?: string } | undefined,
      );
    },
    workflowRecordsByResource(organizationId, projectId, workflowKind, resourceKind, resourceId) {
      return this.workflowRecordsByResources(
        organizationId,
        projectId,
        workflowKind,
        resourceKind,
        [resourceId],
      );
    },
    workflowRecordsByResources(organizationId, projectId, workflowKind, resourceKind, resourceIds) {
      return workflowRecordsByResources(
        db,
        organizationId,
        projectId,
        workflowKind,
        resourceKind,
        resourceIds,
      );
    },
    workflowRecordEvents(workflowId) {
      return documents<DurableWorkflowAuditEvent>(
        db
          .prepare(
            "SELECT document FROM workflow_record_events WHERE workflow_id = ? ORDER BY sequence",
          )
          .all(workflowId) as Array<{ document?: string }>,
      );
    },
    insertWorkflowRecord(record, event) {
      const inserted = db
        .prepare(
          `INSERT OR IGNORE INTO workflow_records
           (workflow_id, organization_id, project_id, kind, version, status, expires_at, document, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.workflowId,
          record.organizationId,
          record.projectId,
          record.kind,
          record.version,
          record.status,
          record.expiresAt,
          JSON.stringify(record),
          record.updatedAt,
        ).changes;
      if (!inserted) return false;
      appendEvent(event);
      return true;
    },
    compareAndSetWorkflowRecord(expectedVersion, record, event) {
      const existing = db
        .prepare("SELECT version FROM workflow_records WHERE workflow_id = ?")
        .get(record.workflowId) as { version?: number } | undefined;
      if (!existing) return "missing";
      const updated = db
        .prepare(
          `UPDATE workflow_records
           SET version = ?, status = ?, expires_at = ?, document = ?, updated_at = ?
           WHERE workflow_id = ? AND version = ? AND organization_id = ? AND project_id = ?`,
        )
        .run(
          record.version,
          record.status,
          record.expiresAt,
          JSON.stringify(record),
          record.updatedAt,
          record.workflowId,
          expectedVersion,
          record.organizationId,
          record.projectId,
        ).changes;
      if (!updated) return "stale";
      appendEvent(event);
      return "updated";
    },
  };
}
