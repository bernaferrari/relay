import { Button } from "@relay/ui-react/components/button";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { MouseEvent } from "react";
import type { OwnedTestRunResult } from "../data/start-owned-test-run";
import { RecordingProblem, needsNewRecording } from "./recording-shared";

export const staleTestMessage = "The saved test changed.";

export function TestStartProblem({
  testId,
  appMapId,
  deviceTest,
  site,
  error,
  recovery,
  closeSetup,
  reviewSetup,
}: {
  testId: string;
  appMapId?: string;
  deviceTest: boolean;
  site?: string;
  error: unknown;
  recovery?: OwnedTestRunResult["recovery"];
  closeSetup(): void;
  reviewSetup(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const queryClient = useQueryClient();
  const stale = error instanceof TypeError && error.message === staleTestMessage;
  return (
    <RecordingProblem
      className="mx-4 my-3 !mt-3 !max-w-none"
      operation="run"
      error={error}
      testContext={{ testId, appMapId }}
      recovery={
        stale
          ? {
              code: "test-document-changed",
              title: "Saved test changed",
              detail: staleTestMessage,
              recovery: "Reload to review its latest steps.",
              retryable: false,
            }
          : recovery
      }
      action={
        stale ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              closeSetup();
              void queryClient.invalidateQueries({
                queryKey: ["test-editor", testId, appMapId],
              });
            }}
          >
            Reload test
          </Button>
        ) : needsNewRecording(recovery) ? (
          <Button
            nativeButton={false}
            variant="outline"
            size="sm"
            render={
              <Link
                to="/tests/new"
                search={{
                  app: appMapId,
                  ...(deviceTest
                    ? { targetKind: "device" }
                    : {
                        site: site,
                      }),
                }}
              />
            }
          >
            Record new test
          </Button>
        ) : recovery?.sourceCode === "raw-evidence-variant-recapture-required" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              closeSetup();
            }}
          >
            Review steps
          </Button>
        ) : error || recovery?.code === "mutation-outcome-unknown" ? (
          <Button nativeButton={false} variant="outline" size="sm" render={<Link to="/runs" />}>
            Check run status
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={(event) => {
              reviewSetup(event);
            }}
          >
            Review run setup
          </Button>
        )
      }
    />
  );
}
