import { useEffect } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import {
  foldRecordingIntoTest,
  forgetRecordingInto,
  readRecordingInto,
  type RecordingInto,
} from "../data/record-into-test";
import { recordingQueryKeys } from "../data/recording-queries";
import { clearWorkflowPointerIfCurrent } from "../data/workflow-pointer";
import { PageLoading, RecordingProblem } from "./recording-shared";

/** Open the saved test, folding its steps into the destination when recording into a test. */
export function useSavedRecordingDestination({
  recordingId,
  committedTestId,
  targetId,
  saved,
}: {
  recordingId: string;
  committedTestId?: string;
  targetId?: string;
  saved: boolean;
}) {
  const { platform, queryClient, testEditorService } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const into = useQuery({
    queryKey: ["recording-into", recordingId],
    queryFn: async () => (await readRecordingInto(platform, recordingId)) ?? null,
    staleTime: Infinity,
  });
  const fold = useMutation({
    mutationFn: async ({
      recordedTestId,
      target,
    }: {
      recordedTestId: string;
      target: RecordingInto;
    }) => {
      const firstStepId = await foldRecordingIntoTest(testEditorService, {
        recordedTestId,
        into: target,
      });
      await forgetRecordingInto(platform, recordingId);
      await queryClient.invalidateQueries({ queryKey: ["test-editor", target.testId] });
      await queryClient.invalidateQueries({ queryKey: ["catalog", "tests"] });
      return { testId: target.testId, firstStepId };
    },
    onSuccess: ({ testId, firstStepId }) =>
      void navigate({
        to: "/tests/$testId",
        params: { testId },
        search: firstStepId ? { step: firstStepId } : {},
        replace: true,
      }),
  });
  useEffect(() => {
    if (!saved) return;
    void clearWorkflowPointerIfCurrent(platform, recordingId).then((cleared) => {
      if (cleared) {
        queryClient.setQueryData<string | null>(recordingQueryKeys.pointer, null);
        queryClient.setQueryData<string | null>(recordingQueryKeys.reconciledPointer, null);
      }
    });
  }, [platform, queryClient, recordingId, saved]);

  useEffect(() => {
    if (!saved || !committedTestId || into.isPending) return;
    if (into.data) {
      if (fold.isIdle) fold.mutate({ recordedTestId: committedTestId, target: into.data });
      return;
    }
    void navigate({
      to: "/tests/$testId",
      params: { testId: committedTestId },
      search: { target: targetId },
      replace: true,
    });
  }, [saved, committedTestId, targetId, navigate, into.data, into.isPending, fold]);

  return {
    into: into.data,
    progress: {
      error: fold.error,
      intoName: into.data?.testName,
      retrying: fold.isPending,
      onRetry() {
        if (committedTestId && into.data)
          fold.mutate({ recordedTestId: committedTestId, target: into.data });
      },
    },
  };
}

/** Keep saved-test navigation and record-into-test failures in one handoff. */
export function RecordingSaveProgress({
  error,
  intoName,
  onRetry,
  retrying,
}: {
  error?: unknown;
  retrying?: boolean;
  intoName?: string;
  onRetry(): void;
}) {
  return error ? (
    <RecordingProblem className="m-6" error={error} onRetry={onRetry} retrying={retrying} />
  ) : (
    <PageLoading label={intoName ? `Adding steps to ${intoName}…` : "Opening the saved test…"} />
  );
}
