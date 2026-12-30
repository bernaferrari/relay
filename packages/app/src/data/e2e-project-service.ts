import type { Platform } from "../platform/types";
import type { MacTest } from "@relay/protocol";
import { productClientForPlatform } from "./product-client";
export function createE2EProjectService(platform: Platform) {
  const invoke = async <K extends import("@relay/protocol").OperationId>(
    id: K,
    input: import("@relay/protocol").OperationInput<K>,
  ) => (await productClientForPlatform(platform)).client.invoke(id, input);
  return {
    async movie(executionId: string, caseId: string, signal: AbortSignal) {
      if (!/^[a-z0-9-]+$/i.test(executionId) || !/^[a-f0-9]{64}$/.test(caseId))
        throw Error("Invalid recording");
      const { client } = await productClientForPlatform(platform);
      const response = await client.binaryResource(
        `/e2e/executions/${executionId}/videos/${caseId}`,
        { signal },
        64 * 1024 * 1024,
      );
      return new Blob([new Uint8Array(response.bytes)], { type: "video/mp4" });
    },
    list: () => invoke("e2e.project.list", {}),
    open: (path: string, createMacTest?: MacTest) =>
      invoke("e2e.project.open", {
        path,
        trust: "trusted-project",
        ...(createMacTest ? { createMacTest } : {}),
      }),
    refresh: (projectId: string) => invoke("e2e.project.refresh", { projectId }),
    source: (projectId: string, file: string) => invoke("e2e.project.source", { projectId, file }),
    run: (
      projectId: string,
      testId?: string,
      captureSteps?: true,
      background?: true,
      desktopTrace?: true,
    ) =>
      invoke("e2e.project.run", {
        projectId,
        ...(testId ? { testId } : {}),
        ...(captureSteps ? { captureSteps } : {}),
        ...(desktopTrace ? { desktopTrace } : {}),
        ...(background ? { background } : {}),
      }),
    execution: (executionId: string) => invoke("e2e.execution.get", { executionId }),
    cancel: (executionId: string) => invoke("e2e.execution.cancel", { executionId }),
    retryImport: (executionId: string) => invoke("e2e.execution.retry-import", { executionId }),
  };
}
