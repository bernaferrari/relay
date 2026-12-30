import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { forgetNativeAppLaunch, rememberNativeAppLaunch } from "../data/native-app-launch-context";
import type { DeviceProductService, ProductDevice } from "../data/device-product-service";
import { useIOSInstalledApps } from "./use-device-control-check";

export function useDeviceAppLaunch(
  deviceId: string,
  device: ProductDevice | undefined,
  onLaunched: () => void,
) {
  const { deviceService, queryClient } = useRouteContext({ from: "__root__" });
  const [appControlsOpen, setAppControlsOpen] = useState(false);
  const [iosAppDraft, setIosAppDraft] = useState("");
  const [iosRelaunch, setIosRelaunch] = useState(false);
  const selectedApp = useQuery<string>({
    queryKey: ["device-app-choice", deviceId],
    queryFn: () => queryClient.getQueryData<string>(["device-app-choice", deviceId]) ?? "",
    enabled: false,
    initialData: "",
    gcTime: Infinity,
    staleTime: Infinity,
  });
  const appIdentifier = selectedApp.data;
  const setAppIdentifier = (value: string) =>
    queryClient.setQueryData(["device-app-choice", deviceId], value);
  const currentLaunchTarget = useRef({
    service: deviceService,
    deviceId,
    serial: device?.serial,
  });
  currentLaunchTarget.current = { service: deviceService, deviceId, serial: device?.serial };
  const iosAppLaunch = useMutation({
    mutationFn: (input: {
      service: DeviceProductService;
      deviceId: string;
      serial: string;
      app: string;
      relaunch: boolean;
    }) => {
      if (!input.service.launchApp) throw new Error("Opening apps is unavailable.");
      return input.service.launchApp(input.serial, input.app, input.relaunch, {
        waitForForeground: false,
      });
    },
    onSuccess: (result, input) => {
      if (
        currentLaunchTarget.current.service !== input.service ||
        currentLaunchTarget.current.deviceId !== input.deviceId ||
        currentLaunchTarget.current.serial !== input.serial ||
        result.serial !== input.serial ||
        result.platform !== "ios"
      )
        return;
      rememberNativeAppLaunch(input.service, result);
      setAppIdentifier(result.observed?.matched ? result.app : "");
      onLaunched();
      setAppControlsOpen(false);
    },
  });
  useEffect(() => {
    setAppControlsOpen(false);
    setIosAppDraft("");
    setIosRelaunch(false);
    iosAppLaunch.reset();
  }, [deviceId]);
  const iosInstalledApps = useIOSInstalledApps(deviceService, device, appControlsOpen);

  function updateIosApp(value: string) {
    if (iosAppLaunch.isPending) return;
    setIosAppDraft(value);
    iosAppLaunch.reset();
  }
  function launch(name = iosAppDraft) {
    if (!device || !deviceService.launchApp) return;
    if (!name.trim() || iosAppLaunch.isPending) return;
    forgetNativeAppLaunch(deviceService, device.serial);
    iosAppLaunch.mutate({
      service: deviceService,
      deviceId,
      serial: device.serial,
      app: name.trim(),
      relaunch: iosRelaunch,
    });
  }
  return {
    appControlsOpen,
    setAppControlsOpen,
    appIdentifier,
    setAppIdentifier,
    iosAppLaunch,
    iosInstalledApps,
    iosRelaunch,
    setIosRelaunch,
    iosAppDraft,
    updateIosApp,
    launch,
  };
}
