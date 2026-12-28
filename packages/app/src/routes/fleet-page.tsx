import { useMemo } from "react";
import { getRouteApi, useRouteContext } from "@tanstack/react-router";
import { createFleetService } from "../data/fleet-service";
import { FleetWorkspace } from "./fleet-workspace";

const route = getRouteApi("/fleet");

export function FleetPage() {
  const { platform } = useRouteContext({ from: "__root__" });
  const service = useMemo(() => createFleetService(platform), [platform]);
  const selection = route.useSearch();
  const navigate = route.useNavigate();
  return (
    <FleetWorkspace
      service={service}
      selection={selection}
      go={(view, item, filter) => {
        void navigate({ search: { view, item, filter }, resetScroll: false });
      }}
    />
  );
}
