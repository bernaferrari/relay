import type { WorkflowJsonValue } from "@relay/protocol";
import { HttpError } from "../http.js";

type JsonRecord = Record<string, WorkflowJsonValue>;

export function jsonRecord(value: WorkflowJsonValue | undefined): JsonRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

export function workflowNotFound(): never {
  throw new HttpError(404, "Workflow not found");
}
