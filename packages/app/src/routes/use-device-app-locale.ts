import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ProductDevice } from "../data/device-product-service";

export function useDeviceAppLocale(
  deviceId: string,
  device: ProductDevice | undefined,
  appIdentifier: string,
  onChanged: () => void,
) {
  const { deviceService } = useRouteContext({ from: "__root__" });
  const [localeSuccess, setLocaleSuccess] = useState<string>();
  const localeSelectionRef = useRef({ serial: "", packageName: "" });
  const appLocales = useQuery({
    queryKey: ["device-app-locales", device?.serial, appIdentifier],
    queryFn: () => {
      if (!device || !deviceService.listAppLocales)
        throw new Error("App languages are unavailable.");
      return deviceService.listAppLocales(device.serial, appIdentifier);
    },
    enabled: Boolean(
      device?.platform === "android" &&
      device.runnable &&
      appIdentifier &&
      deviceService.listAppLocales &&
      deviceService.setAppLocale,
    ),
    retry: false,
  });
  localeSelectionRef.current = { serial: device?.serial ?? "", packageName: appIdentifier };
  useEffect(() => setLocaleSuccess(undefined), [deviceId, appIdentifier]);
  const localeChange = useMutation({
    mutationFn: ({
      locale,
      serial,
      packageName,
    }: {
      locale: string;
      serial: string;
      packageName: string;
    }) => {
      if (!deviceService.setAppLocale) throw new Error("App languages are unavailable.");
      return deviceService.setAppLocale(serial, packageName, locale);
    },
    onSuccess: async (result, variables) => {
      if (
        localeSelectionRef.current.serial !== variables.serial ||
        localeSelectionRef.current.packageName !== variables.packageName
      )
        return;
      onChanged();
      setLocaleSuccess(result.observedLocale ?? variables.locale);
      await appLocales.refetch();
    },
  });
  function selectApp(packageName: string) {
    setLocaleSuccess(undefined);
    localeSelectionRef.current = { serial: device?.serial ?? "", packageName };
  }
  function changeLocale(locale: string) {
    if (!device) return;
    const selection = { serial: device.serial, packageName: appIdentifier };
    localeSelectionRef.current = selection;
    localeChange.mutate({ locale, ...selection });
  }
  return { appLocales, localeChange, localeSuccess, selectApp, changeLocale };
}
