import type { DatabaseSync } from "node:sqlite";
import type {
  ChangeProofPublicationReceipt,
  ChangeProofPublicationOutboxRecord,
  ChangeVerification,
} from "@relay/protocol";
import {
  changeProofPublicationOutbox,
  changeProofPublicationOutboxByLogicalKey,
  changeProofPublicationOutboxes,
  insertChangeProofPublicationOutbox,
  updateChangeProofPublicationOutbox,
  parseRowDocument,
} from "./collaboration-db.js";
import {
  changeProofExecution,
  changeProofExecutionByProof,
  changeProofExecutions,
  insertChangeProofExecution,
  updateChangeProofExecution,
  type ChangeProofExecutionUpdateGuard,
} from "../change/change-proof-execution-db.js";
import {
  changeProofConfirmation,
  changeProofConfirmations,
  consumeChangeProofConfirmation,
  insertChangeProofConfirmation,
  type ChangeProofConfirmationRecord,
} from "../change/change-proof-confirmation-db.js";
import type { ChangeProofExecutionRecord } from "../change/change-proof-execution.js";
import { documents } from "../app-map/app-map-store-helpers.js";
export type ChangeProofStore = {
  changeVerification(proofId: string): ChangeVerification | undefined;
  changeVerificationVersions(proofId: string): ChangeVerification[];
  changeVerifications(organizationId: string, projectId: string): ChangeVerification[];
  insertChangeVerification(proof: ChangeVerification): boolean;
  appendChangeVerification(
    expectedVersion: number,
    proof: ChangeVerification,
  ): "updated" | "stale" | "missing";
  changeProofPublications(
    proofId: string,
    provider: ChangeProofPublicationReceipt["provider"],
  ): ChangeProofPublicationReceipt[];
  insertChangeProofPublication(receipt: ChangeProofPublicationReceipt): boolean;
  changeProofPublicationOutbox(
    organizationId: string,
    projectId: string,
    id: string,
  ): ChangeProofPublicationOutboxRecord | undefined;
  changeProofPublicationOutboxes(
    organizationId?: string,
    projectId?: string,
  ): ChangeProofPublicationOutboxRecord[];
  changeProofPublicationOutboxByLogicalKey(
    organizationId: string,
    projectId: string,
    proofId: string,
    proofVersion: number,
    provider: ChangeProofPublicationOutboxRecord["provider"],
  ): ChangeProofPublicationOutboxRecord | undefined;
  insertChangeProofPublicationOutbox(record: ChangeProofPublicationOutboxRecord): boolean;
  updateChangeProofPublicationOutbox(record: ChangeProofPublicationOutboxRecord): boolean;
  changeProofExecution(
    organizationId: string,
    projectId: string,
    id: string,
  ): ChangeProofExecutionRecord | undefined;
  changeProofExecutionByProof(
    organizationId: string,
    projectId: string,
    proofId: string,
  ): ChangeProofExecutionRecord | undefined;
  changeProofExecutions(organizationId?: string, projectId?: string): ChangeProofExecutionRecord[];
  insertChangeProofExecution(record: ChangeProofExecutionRecord): boolean;
  updateChangeProofExecution(
    record: ChangeProofExecutionRecord,
    guard?: ChangeProofExecutionUpdateGuard,
  ): boolean;
  changeProofConfirmation(receiptId: string): ChangeProofConfirmationRecord | undefined;
  changeProofConfirmations(
    organizationId: string,
    projectId: string,
    proofId: string,
  ): ChangeProofConfirmationRecord[];
  insertChangeProofConfirmation(record: ChangeProofConfirmationRecord): boolean;
  consumeChangeProofConfirmation(
    receipt: ChangeProofConfirmationRecord["receipt"],
    consumedAt: number,
  ): boolean;
};

export function createChangeProofStore(db: DatabaseSync): ChangeProofStore {
  return {
    changeVerification(proofId) {
      return parseRowDocument<ChangeVerification>(
        db
          .prepare(
            `SELECT document FROM change_verification_versions
             WHERE proof_id = ? ORDER BY version DESC LIMIT 1`,
          )
          .get(proofId) as { document?: string } | undefined,
      );
    },
    changeVerificationVersions(proofId) {
      return documents<ChangeVerification>(
        db
          .prepare(
            `SELECT document FROM change_verification_versions
             WHERE proof_id = ? ORDER BY version`,
          )
          .all(proofId) as Array<{ document?: string }>,
      );
    },
    changeVerifications(organizationId, projectId) {
      return documents<ChangeVerification>(
        db
          .prepare(
            `SELECT versions.document
             FROM change_verification_versions AS versions
             INNER JOIN (
               SELECT proof_id, MAX(version) AS version
               FROM change_verification_versions
               WHERE organization_id = ? AND project_id = ?
               GROUP BY proof_id
             ) AS latest
               ON latest.proof_id = versions.proof_id AND latest.version = versions.version
             ORDER BY versions.updated_at DESC, versions.proof_id`,
          )
          .all(organizationId, projectId) as Array<{ document?: string }>,
      );
    },
    insertChangeVerification(proof) {
      return (
        db
          .prepare(
            `INSERT OR IGNORE INTO change_verification_versions(
              proof_id, version, organization_id, project_id, repository,
              base_sha, head_sha, state, document, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            proof.id,
            proof.version,
            proof.organizationId,
            proof.projectId,
            proof.change.repository,
            proof.change.baseSha,
            proof.change.headSha,
            proof.state,
            JSON.stringify(proof),
            proof.updatedAt,
          ).changes > 0
      );
    },
    appendChangeVerification(expectedVersion, proof) {
      const current = db
        .prepare(
          `SELECT version FROM change_verification_versions
           WHERE proof_id = ? ORDER BY version DESC LIMIT 1`,
        )
        .get(proof.id) as { version?: number } | undefined;
      if (!current) return "missing";
      if (Number(current.version) !== expectedVersion || proof.version !== expectedVersion + 1) {
        return "stale";
      }
      const inserted = db
        .prepare(
          `INSERT OR IGNORE INTO change_verification_versions(
            proof_id, version, organization_id, project_id, repository,
            base_sha, head_sha, state, document, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          proof.id,
          proof.version,
          proof.organizationId,
          proof.projectId,
          proof.change.repository,
          proof.change.baseSha,
          proof.change.headSha,
          proof.state,
          JSON.stringify(proof),
          proof.updatedAt,
        ).changes;
      return inserted > 0 ? "updated" : "stale";
    },
    changeProofPublications(proofId, provider) {
      return documents<ChangeProofPublicationReceipt>(
        db
          .prepare(
            `SELECT document FROM change_proof_publications
             WHERE proof_id = ? AND provider = ? ORDER BY sequence`,
          )
          .all(proofId, provider) as Array<{ document?: string }>,
      );
    },
    insertChangeProofPublication(receipt) {
      return (
        db
          .prepare(
            `INSERT OR IGNORE INTO change_proof_publications(
              proof_id, provider, sequence, organization_id, project_id,
              check_run_id, document, published_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            receipt.proofId,
            receipt.provider,
            receipt.sequence,
            receipt.organizationId,
            receipt.projectId,
            receipt.checkRunId,
            JSON.stringify(receipt),
            receipt.publishedAt,
          ).changes > 0
      );
    },
    changeProofPublicationOutbox(organizationId, projectId, id) {
      return changeProofPublicationOutbox(db, organizationId, projectId, id);
    },
    changeProofPublicationOutboxes(organizationId, projectId) {
      return changeProofPublicationOutboxes(db, organizationId, projectId);
    },
    changeProofPublicationOutboxByLogicalKey(
      organizationId,
      projectId,
      proofId,
      proofVersion,
      provider,
    ) {
      return changeProofPublicationOutboxByLogicalKey(
        db,
        organizationId,
        projectId,
        proofId,
        proofVersion,
        provider,
      );
    },
    insertChangeProofPublicationOutbox(record) {
      return insertChangeProofPublicationOutbox(db, record);
    },
    updateChangeProofPublicationOutbox(record) {
      return updateChangeProofPublicationOutbox(db, record);
    },
    changeProofExecution(organizationId, projectId, id) {
      return changeProofExecution(db, organizationId, projectId, id);
    },
    changeProofExecutionByProof(organizationId, projectId, proofId) {
      return changeProofExecutionByProof(db, organizationId, projectId, proofId);
    },
    changeProofExecutions(organizationId, projectId) {
      return changeProofExecutions(db, organizationId, projectId);
    },
    insertChangeProofExecution(record) {
      return insertChangeProofExecution(db, record);
    },
    updateChangeProofExecution(record, guard) {
      return updateChangeProofExecution(db, record, guard);
    },
    changeProofConfirmation(receiptId) {
      return changeProofConfirmation(db, receiptId);
    },
    changeProofConfirmations(organizationId, projectId, proofId) {
      return changeProofConfirmations(db, organizationId, projectId, proofId);
    },
    insertChangeProofConfirmation(record) {
      return insertChangeProofConfirmation(db, record);
    },
    consumeChangeProofConfirmation(receipt, consumedAt) {
      return consumeChangeProofConfirmation(db, receipt, consumedAt);
    },
  };
}
