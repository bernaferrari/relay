import { useDeviceAppLaunch } from "./use-device-app-launch";
import { useDeviceLivePreview } from "./use-device-live-preview";
import { useDeviceAppLocale } from "./use-device-app-locale";
/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@relay/ui-react/components/sheet";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Link,
  getRouteApi,
  useLocation,
  useRouteContext,
  useNavigate,
} from "@tanstack/react-router";
import { Circle } from "lucide-react";
import { WorkbenchPage, PageHeader } from "../components/page-layout";
import { EmptyState, RecoveryState } from "../components/product-patterns";
import { deviceSummaryLine } from "../data/device-label";
import { deviceQueryKeys, deviceLivePreviewAvailable } from "../data/device-product-service";
import { InstalledAppChoice } from "../components/installed-app-choice";
import { SelectField } from "../components/filter-select";
import { readSetupContinuation } from "../data/setup-continuation";
import { PageLoading } from "./recording-shared";
import { localeLabel, supportedLocaleChoice } from "../lib/locale-label";
import { DeviceLivePreview } from "./device-live-preview";
import { IOSAppLaunchForm } from "./device-app-launch-form";
import { forgetNativeAppLaunch } from "../data/native-app-launch-context";

const routeApi = getRouteApi("/devices/$deviceId");

export function DevicePage() {
  const { deviceId } = routeApi.useParams();
  const navigate = useNavigate();
  const rawSearch = useLocation({ select: (state) => state.search });
  const returnTo =
    rawSearch && typeof rawSearch === "object" && "returnTo" in rawSearch
      ? readSetupContinuation(rawSearch.returnTo)
      : undefined;
  // Device repair only ever originates from the New Test setup flow.
  const recordingContinuation = returnTo?.kind === "record-test" ? returnTo : undefined;
  const { deviceService, browserSpacesService, queryClient } = useRouteContext({
    from: "__root__",
  });
  const device = useQuery({
    queryKey: deviceQueryKeys.device(deviceId),
    queryFn: () => deviceService.get(deviceId),
    staleTime: 5_000,
  });
  const preview = useDeviceLivePreview(deviceId, device);
  const apps = useDeviceAppLaunch(deviceId, device.data, preview.reconnectAfterLaunch);
  const boot = useMutation({
    mutationFn: () => {
      if (!device.data?.avdName || !deviceService.startEmulator)
        throw new Error("This emulator is unavailable.");
      return deviceService.startEmulator(device.data.avdName);
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: deviceQueryKeys.devices });
      await navigate({ to: "/devices/$deviceId", params: { deviceId: result.serial } });
    },
  });
  const recover = useMutation({
    mutationFn: async () => {
      if (!device.data) throw new TypeError("This device is no longer available.");
      if (device.data.platform === "browser") {
        await browserSpacesService.openSpace(device.data.id);
        return { ready: true, summary: "Browser is ready." };
      }
      forgetNativeAppLaunch(deviceService, device.data.serial);
      return deviceService.recover(device.data.serial, "connect");
    },
    onSuccess: async () => {
      preview.dismissUnsentInput();
      await queryClient.invalidateQueries({ queryKey: deviceQueryKeys.devices });
      preview.reconnect();
    },
  });
  const { appLocales, localeChange, localeSuccess, selectApp, changeLocale } = useDeviceAppLocale(
    deviceId,
    device.data,
    apps.appIdentifier,
    preview.reconnect,
  );
  const appControlsSupported = Boolean(
    device.data?.runnable &&
    device.data.platform === "android" &&
    deviceService.launchApp &&
    deviceService.listInstalledApps,
  );
  const appLanguagesSupported = Boolean(deviceService.listAppLocales && deviceService.setAppLocale);
  const showDeviceControls = Boolean(
    appControlsSupported ||
    (device.data?.platform === "ios" &&
      deviceLivePreviewAvailable(device.data) &&
      deviceService.launchApp),
  );
  const reconnecting =
    recover.isPending ||
    (Boolean(preview.target.data) &&
      preview.liveAttempt > 0 &&
      preview.liveStatus === "connecting");

  if (device.data?.status === "needs-attention" && device.data.avdName) {
    return (
      <WorkbenchPage className="flex h-full min-h-0 flex-col">
        <PageHeader
          crumbs={[{ label: "Devices", to: "/devices" }, { label: device.data.name }]}
          title={device.data.name}
          description="Android emulator"
        />
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyState
            title={boot.isPending ? "Starting emulator…" : "This emulator is stopped"}
            detail={
              boot.isPending
                ? "The device will open here when it is ready."
                : "Start it to open an app, choose a language, or record a test."
            }
            action={
              <Button onClick={() => boot.mutate()} disabled={boot.isPending}>
                {boot.isPending ? "Starting…" : "Start emulator"}
              </Button>
            }
          />
        </div>
        {boot.error ? (
          <p role="alert" className="py-3 text-center text-sm text-destructive">
            {boot.error.message}
          </p>
        ) : null}
      </WorkbenchPage>
    );
  }

  return (
    <Sheet
      open={apps.appControlsOpen}
      onOpenChange={(open) => {
        if (open && !apps.iosAppLaunch.isPending) apps.iosAppLaunch.reset();
        apps.setAppControlsOpen(open);
      }}
    >
      <WorkbenchPage className="flex h-full min-h-0 flex-col !pb-4 [&>header]:shrink-0">
        <PageHeader
          crumbs={[{ label: "Devices", to: "/devices" }, { label: device.data?.name ?? "Device" }]}
          title={device.data?.name ?? "Device"}
          description={device.data ? deviceSummaryLine(device.data) : undefined}
          actions={
            <>
              {showDeviceControls ? (
                <SheetTrigger render={<Button disabled={recover.isPending || preview.liveBusy} />}>
                  Open app
                </SheetTrigger>
              ) : null}
              {recordingContinuation ? (
                <Button
                  variant="ghost"
                  nativeButton={false}
                  render={
                    <Link
                      to="/tests/new"
                      search={{
                        ...(recordingContinuation?.appId
                          ? { app: recordingContinuation.appId }
                          : {}),
                        ...(recordingContinuation?.targetId
                          ? { target: recordingContinuation.targetId }
                          : {}),
                      }}
                    />
                  }
                >
                  Back to test setup
                </Button>
              ) : null}
              {device.data?.status === "needs-attention" ? (
                <Button
                  variant="default"
                  onClick={() => (device.data?.avdName ? boot.mutate() : recover.mutate())}
                  disabled={recover.isPending || boot.isPending}
                >
                  {device.data?.avdName
                    ? boot.isPending
                      ? "Starting…"
                      : "Start emulator"
                    : recover.isPending
                      ? "Reconnecting…"
                      : "Reconnect device"}
                </Button>
              ) : device.data && !device.isError ? (
                <Button
                  variant="secondary"
                  nativeButton={false}
                  disabled={apps.iosAppLaunch.isPending}
                  render={
                    <Link
                      to="/tests/new"
                      search={{
                        ...(recordingContinuation?.appId
                          ? { app: recordingContinuation.appId }
                          : {}),
                        target: preview.target.data?.targetId ?? device.data.serial,
                        targetKind: device.data.platform === "browser" ? "browser" : "device",
                        ...(apps.appIdentifier ? { originApplication: apps.appIdentifier } : {}),
                      }}
                    />
                  }
                >
                  <Circle aria-hidden="true" /> Record test
                </Button>
              ) : null}
            </>
          }
        />

        {device.isPending ? <PageLoading label="Checking this device…" /> : null}
        {boot.error ? (
          <p role="alert" className="py-2 text-sm text-destructive">
            {boot.error.message}
          </p>
        ) : null}
        {recover.data && !recover.data.ready ? (
          <p className="py-2 text-sm text-muted-foreground" role="status">
            <strong className="font-medium">Device still needs attention.</strong>{" "}
            {device.data?.recovery ?? recover.data.summary}
          </p>
        ) : null}
        {recover.data?.ready && !device.isError ? (
          <p className="sr-only" aria-live="polite">
            Device is ready.
          </p>
        ) : null}

        {device.isError ? (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <EmptyState
              title="Relay could not check this device"
              detail="The connection may have changed. Check again without losing your place."
              tone="notice"
              action={
                <Button
                  variant="default"
                  disabled={device.isFetching}
                  onClick={async () => {
                    await device.refetch();
                    await preview.target.refetch();
                    if (apps.appIdentifier) await appLocales.refetch();
                    preview.reconnect();
                  }}
                >
                  {device.isFetching ? "Checking…" : "Try again"}
                </Button>
              }
            />
          </div>
        ) : null}

        {!device.isPending && !device.isError && !device.data ? (
          <EmptyState
            title="This device is no longer available"
            detail="It may have been disconnected or renamed. Return to Devices to see what Relay can use now."
            action={
              <Button nativeButton={false} variant="default" render={<Link to="/devices" />}>
                View Devices
              </Button>
            }
          />
        ) : null}

        {device.data && !device.isError ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            {deviceLivePreviewAvailable(device.data) ? (
              <DeviceLivePreview
                browserTools={preview.session.current?.browserTools}
                inputScope={`${device.data.id}:${preview.liveAttempt}:${preview.browserContext?.sessionId ?? "native"}`}
                platform={device.data.platform}
                canvas={preview.canvas}
                onCanvasChange={preview.onCanvasChange}
                target={preview.target.data ?? undefined}
                browserContext={preview.browserContext}
                status={preview.liveStatus}
                issue={
                  preview.visibleInputIssue?.message ??
                  preview.liveIssue ??
                  (recover.error ? "Couldn’t reconnect to the device." : undefined)
                }
                issueAction={
                  preview.visibleInputIssue ? (
                    preview.visibleInputIssue.reconnect ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => recover.mutate()}
                        disabled={recover.isPending}
                      >
                        {recover.isPending ? "Reconnecting…" : "Reconnect"}
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={preview.dismissInputIssue}>
                        Dismiss
                      </Button>
                    )
                  ) : recover.error ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => recover.mutate()}
                      disabled={recover.isPending}
                    >
                      {recover.isPending ? "Reconnecting…" : "Reconnect"}
                    </Button>
                  ) : undefined
                }
                busy={preview.liveBusy || reconnecting}
                busyLabel={reconnecting ? "Enabling control…" : preview.busyLabel}
                control={preview.control}
                reconnect={() => {
                  recover.mutate();
                }}
                send={preview.send}
                pending={preview.target.isPending}
                reconnecting={reconnecting}
                talkBack={
                  device.data?.platform === "browser"
                    ? {
                        ...preview.talkBack,
                        inspection: {
                          overlayItems: preview.browserAccessibility?.review.items ?? [],
                          bounds: preview.browserAccessibility?.bounds,
                        },
                      }
                    : preview.talkBack
                }
              />
            ) : (
              <RecoveryState
                layout="centered"
                className="min-h-64"
                title={device.data.avdName ? "Emulator is not running" : "Device needs attention"}
                detail={device.data.recovery ?? "Connect the device to see its screen here."}
                action={
                  <Button
                    onClick={() => (device.data?.avdName ? boot.mutate() : recover.mutate())}
                    disabled={boot.isPending || recover.isPending}
                  >
                    {device.data.avdName
                      ? boot.isPending
                        ? "Starting…"
                        : "Start emulator"
                      : recover.isPending
                        ? "Reconnecting…"
                        : "Reconnect"}
                  </Button>
                }
              />
            )}
            {showDeviceControls ? (
              <SheetContent className="gap-0 overflow-hidden data-[side=right]:w-full sm:data-[side=right]:w-96 motion-reduce:transition-none">
                <SheetHeader className="pr-12">
                  <SheetTitle>Open an app</SheetTitle>
                  <SheetDescription>
                    {device.data.platform === "android"
                      ? appLanguagesSupported
                        ? "Choose an app and its supported language."
                        : "Choose an app to open on this device."
                      : "Choose an app to open on this device."}
                  </SheetDescription>
                </SheetHeader>
                <aside
                  className="grid min-h-0 min-w-0 content-start gap-5 overflow-y-auto px-4 pb-6"
                  aria-label="Device controls"
                  tabIndex={0}
                >
                  {appControlsSupported ? (
                    <section className="grid gap-4" aria-label="App controls">
                      <div className="grid gap-4">
                        <div className="grid min-w-0 gap-2 text-sm [&>label]:font-medium">
                          <InstalledAppChoice
                            label="App"
                            service={deviceService}
                            serial={device.data.serial}
                            value={apps.appIdentifier}
                            onChange={(value) => {
                              apps.setAppIdentifier(value);
                              selectApp(value);
                            }}
                            onOpened={preview.reconnect}
                          />
                        </div>
                        {apps.appIdentifier && appLanguagesSupported ? (
                          appLocales.isPending ? (
                            <p className="text-sm text-muted-foreground" role="status">
                              Loading supported languages…
                            </p>
                          ) : appLocales.isError ? (
                            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                              <span>Supported languages could not be loaded.</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => void appLocales.refetch()}
                              >
                                Try again
                              </Button>
                            </div>
                          ) : appLocales.data?.locales.length ? (
                            <div className="grid max-w-sm gap-2">
                              <SelectField
                                label="Language"
                                value={
                                  localeChange.isPending &&
                                  localeChange.variables.serial === device.data.serial &&
                                  localeChange.variables.packageName === apps.appIdentifier
                                    ? localeChange.variables.locale
                                    : supportedLocaleChoice(
                                        appLocales.data.currentLocale,
                                        appLocales.data.locales,
                                      )
                                }
                                placeholder="Choose a language"
                                options={appLocales.data.locales.map((locale) => ({
                                  value: locale,
                                  label: localeLabel(locale),
                                }))}
                                onValueChange={changeLocale}
                                disabled={localeChange.isPending}
                              />
                              {localeChange.isPending ? (
                                <p className="text-sm text-muted-foreground" role="status">
                                  Applying language…
                                </p>
                              ) : localeSuccess ? (
                                <p className="text-sm text-success-foreground" role="status">
                                  Language updated: {localeLabel(localeSuccess)}
                                </p>
                              ) : null}
                              {localeChange.error ? (
                                <p className="text-sm text-destructive" role="alert">
                                  Language could not be updated. Try again.
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground">
                              This app has no selectable languages available.
                            </p>
                          )
                        ) : null}
                      </div>
                    </section>
                  ) : null}
                  {device.data.platform === "ios" &&
                  deviceLivePreviewAvailable(device.data) &&
                  deviceService.launchApp ? (
                    <IOSAppLaunchForm
                      deviceName={device.data.name}
                      identifier={apps.iosAppDraft}
                      relaunch={apps.iosRelaunch}
                      pending={apps.iosAppLaunch.isPending}
                      error={apps.iosAppLaunch.error}
                      launched={apps.iosAppLaunch.data}
                      installedApps={apps.iosInstalledApps}
                      onIdentifierChange={apps.updateIosApp}
                      onRelaunchChange={apps.setIosRelaunch}
                      onLaunch={apps.launch}
                    />
                  ) : null}
                </aside>
              </SheetContent>
            ) : null}
          </div>
        ) : null}
      </WorkbenchPage>
    </Sheet>
  );
}
