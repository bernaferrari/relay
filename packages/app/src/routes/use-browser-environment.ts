import { setupDestination } from "./browser-environment-model";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useRouteContext } from "@tanstack/react-router";
import { readSetupContinuation } from "../data/setup-continuation";

export function useBrowserEnvironment(profileId: string) {
  const { appResourcesService, browserSpacesService, suiteProfileService, queryClient, platform } =
    useRouteContext({
      from: "__root__",
    });
  const navigate = useNavigate();
  const rawSearch = useLocation({ select: (state) => state.search });
  const continuation =
    rawSearch && typeof rawSearch === "object" && "returnTo" in rawSearch
      ? readSetupContinuation(rawSearch.returnTo)
      : undefined;
  const spaces = useQuery({
    queryKey: ["browser-spaces"],
    queryFn: () => browserSpacesService.listSpaces(),
    staleTime: 10_000,
  });
  const space = spaces.data?.find((candidate) => candidate.id === profileId);
  const readiness = useQuery({
    queryKey: ["environments", profileId, "preflight"],
    queryFn: () => suiteProfileService.preflightEnvironment({ profileId }),
    enabled: Boolean(space),
    retry: false,
  });
  const open = useMutation({
    mutationFn: () => browserSpacesService.openSpace(profileId),
    onSuccess: (session) =>
      navigate({ to: "/devices/$deviceId", params: { deviceId: session.targetId } }),
  });
  const openExternal = useMutation({
    mutationFn: () =>
      browserSpacesService.openSpace({ spaceId: profileId, presentation: "external" }),
  });
  const lanes = useQuery({
    queryKey: ["app-resources", "account-lanes"],
    queryFn: () => appResourcesService.listAccountLanes?.() ?? Promise.resolve([]),
    staleTime: 10_000,
  });
  const openLane = useMutation({
    mutationFn: async (laneId: string) => {
      const session = await browserSpacesService.openSpace({
        spaceId: profileId,
        laneId,
        presentation: "embedded",
      });
      if (platform.openLaneTab && session.url) {
        await platform.openLaneTab({ url: session.url, laneId });
      }
      return session;
    },
    onSuccess: (session) =>
      navigate({ to: "/devices/$deviceId", params: { deviceId: session.targetId } }),
  });
  const remove = useMutation({
    mutationFn: () => browserSpacesService.removeSpace(profileId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["browser-spaces"] });
      if (continuation) await navigate(setupDestination(continuation));
      else await navigate({ to: "/devices" });
    },
  });

  return { continuation, spaces, space, readiness, open, openExternal, lanes, openLane, remove };
}
