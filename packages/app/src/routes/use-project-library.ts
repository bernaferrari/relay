import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { busy } from "./e2e-project-list";
import { latestCases } from "./e2e-project-history";
import { type E2EProject, type E2EExecution } from "@relay/protocol";
import { launchProject, type Launch } from "../flow-map/project-launch";
import { createE2EProjectService } from "../data/e2e-project-service";

export function caseSearchText(test: E2EProject["tests"][number]) {
  return [test.titlePath.join(" "), test.title, test.target, test.file, test.agent, test.id].join(
    " ",
  );
}

export function matchingCount(project: E2EProject, search: string) {
  const all = project.name.toLocaleLowerCase().includes(search);
  return new Set(
    project.tests
      .filter((t) => all || caseSearchText(t).toLocaleLowerCase().includes(search))
      .map((t) => JSON.stringify([t.file, t.titlePath])),
  ).size;
}

const key = ["e2e-projects"] as const;

export function useProjectLibrary({
  onOpenChange,
  search,
  onCount,
  onMatchCount,
  initialProjectId,
}: {
  onOpenChange(value: boolean): void;
  search: string;
  onCount(count: number): void;
  onMatchCount?(count: number): void;
  initialProjectId?: string;
}) {
  const { platform, queryClient } = useRouteContext({ from: "__root__" });
  const service = useMemo(() => createE2EProjectService(platform), [platform]);
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<string | undefined>(initialProjectId);
  const [panel, setPanel] = useState<"tests" | "history">();
  const [source, setSource] = useState<{ file: string; text: string }>();
  const [choice, setChoice] = useState<{ projectId: string; id: string }>();
  const projects = useQuery({
    queryKey: key,
    queryFn: service.list,
    staleTime: 15000,
    refetchInterval: (q) => (q.state.data?.executions.some(busy) ? 2500 : false),
    retry: false,
  });
  const current = projects.data?.projects.find((p) => p.id === selected);
  const timeline = useMemo(() => {
    const groups = new Map<string, E2EExecution[]>();
    for (const entry of projects.data?.executions ?? []) {
      const group = groups.get(entry.projectId) ?? [];
      group.push(entry);
      groups.set(entry.projectId, group);
    }
    for (const group of groups.values()) group.sort((a, b) => b.startedAt - a.startedAt);
    return groups;
  }, [projects.data?.executions]);
  const saved = selected ? (timeline.get(selected) ?? []) : [];
  const live = saved.find(busy);
  const executionId =
    live?.id ?? (choice?.projectId === selected ? choice?.id : undefined) ?? saved[0]?.id;
  function selectedProjectId() {
    if (!current) throw new Error("Select a project first.");
    return current.id;
  }
  function selectedExecutionId() {
    if (!executionId) throw new Error("Select a run first.");
    return executionId;
  }
  const refreshLibrary = () => queryClient.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => service.open(path.trim()),
    retry: false,
    onSuccess: async ({ project }) => {
      await refreshLibrary();
      setSelected(project.id);
      setPanel("tests");
      setChoice(undefined);
      onOpenChange(false);
      setPath("");
    },
  });
  const refresh = useMutation({
    mutationFn: () => service.refresh(selectedProjectId()),
    retry: false,
    onSuccess: refreshLibrary,
  });
  const run = useMutation({
    mutationFn: (target: Launch) => launchProject(service, selectedProjectId(), target),
    retry: false,
    onSuccess: ({ execution }) => {
      queryClient.setQueryData([...key, "execution", execution.id], { execution });
      setChoice(execution);
      setPanel("history");
      void refreshLibrary();
    },
  });
  const readSource = useMutation({
    mutationFn: (file: string) => service.source(selectedProjectId(), file),
    retry: false,
    onSuccess: setSource,
  });
  const active = useQuery({
    queryKey: [...key, "execution", executionId],
    queryFn: () => service.execution(selectedExecutionId()),
    enabled: Boolean(executionId && selected),
    refetchInterval: (q) =>
      ["running", "importing"].includes(q.state.data?.execution.status ?? "") ? 750 : false,
    retry: false,
  });
  const stop = useMutation({
    mutationFn: () => service.cancel(selectedExecutionId()),
    retry: false,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: [...key, "execution", executionId] }),
  });
  const retry = useMutation({
    mutationFn: () => service.retryImport(selectedExecutionId()),
    retry: false,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [...key, "execution", executionId] });
      await refreshLibrary();
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    },
  });
  useEffect(() => {
    const items = projects.data?.projects ?? [];
    onCount(items.reduce((n, p) => n + matchingCount(p, ""), 0));
    onMatchCount?.(items.reduce((n, p) => n + matchingCount(p, search.toLocaleLowerCase()), 0));
  }, [projects.data, onCount, onMatchCount, search]);
  useEffect(() => {
    if (
      active.data?.execution.status === "complete" ||
      active.data?.execution.status === "import-incomplete"
    ) {
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["review"] });
      void refreshLibrary();
    }
  }, [active.data?.execution.status, queryClient]);
  const error =
    add.error ||
    refresh.error ||
    run.error ||
    readSource.error ||
    stop.error ||
    retry.error ||
    active.error;
  const running = active.data?.execution ?? saved.find((e) => e.id === executionId);
  const showHistory = panel === "history" || (panel === undefined && Boolean(live));
  const historyCount =
    saved.length + (running && !saved.some((item) => item.id === running.id) ? 1 : 0);
  const cases = useMemo(
    () => latestCases(current?.tests ?? [], saved, active.data?.execution),
    [current?.tests, saved, active.data?.execution],
  );
  const grouped = useMemo(() => {
    const counts = new Map<string, number>();
    const key = (test: E2EProject["tests"][number]) =>
      JSON.stringify([test.target, test.agent, test.serialId]);
    const tests = current?.tests ?? [];
    for (const test of tests)
      if (test.serialId) counts.set(key(test), (counts.get(key(test)) ?? 0) + 1);
    return new Set(
      tests.filter((t) => t.serialId && (counts.get(key(t)) ?? 0) > 1).map((t) => t.id),
    );
  }, [current?.tests]);
  const disabled =
    refresh.isPending || run.isPending || Boolean(live || (running && busy(running)));
  const matches = (projects.data?.projects ?? []).filter(
    (p) =>
      !search ||
      p.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()) ||
      matchingCount(p, search.toLocaleLowerCase()) > 0,
  );
  return {
    path,
    setPath,
    setSelected,
    setPanel,
    source,
    setSource,
    setChoice,
    projects,
    current,
    timeline,
    saved,
    live,
    executionId,
    add,
    refresh,
    run,
    readSource,
    active,
    stop,
    retry,
    error,
    running,
    showHistory,
    historyCount,
    cases,
    grouped,
    disabled,
    matches,
  };
}
