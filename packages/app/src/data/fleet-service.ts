import type {
  FleetCommand,
  FleetInspection,
  FleetFocus,
  FleetChange,
  FleetEvent,
  FleetStatus,
  FleetCaseResults,
  FleetRole,
} from "@relay/protocol";
import type { Platform } from "../platform/types";
import { productClientForPlatform } from "./product-client";

export type FleetService = {
  webRole?: FleetRole;
  permissions?: string[];
  desktop?: { workers: string[]; request(worker: string, revision: number): Promise<string> };
  inspect?(focus: FleetFocus): Promise<FleetInspection>;
  manage?(change: FleetChange): Promise<{ code: string; expiresAt: number } | undefined>;
  cases?(jobId: string, index: number, digest: string): Promise<FleetCaseResults>;
  subscribe?(receive: (data: FleetStatus) => void, offline: () => void): () => void;
  status(): Promise<FleetStatus>;
  command(command: FleetCommand): Promise<{ ok: true; jobId?: string }>;
  events(jobId?: string): Promise<{ events: FleetEvent[] }>;
};

export function createFleetService(platform: Platform): FleetService {
  const client = async () => (await productClientForPlatform(platform)).client;
  return {
    status: async () => (await client()).invoke("e2e.fleet.status", {}),
    command: async (command) => (await client()).invoke("e2e.fleet.command", { command }),
    events: async (jobId) => (await client()).invoke("e2e.fleet.events", jobId ? { jobId } : {}),
  };
}
