import { useNewTestDraft } from "./use-new-test-draft";
import { useRecordingSetupPreview } from "./use-recording-setup-preview";
import { useCurrentRecording, useRecordingStart } from "./use-recording-start";
import { useRailDemo } from "./first-test";
import { createRecordingSetupAdmission } from "../data/recording-setup-admission";
import { useNewTestSetup, useNewTestTargets } from "./use-new-test-setup";
import { NewTestSetupProblem } from "./use-new-test-device-recovery";
import { NewTestDetailedSetup } from "./new-test-detailed-setup";
import { NewTestTargetMode } from "./new-test-target-mode";
import { NewTestDesktop } from "./new-test-desktop";
import { useWebsiteAccountPreference } from "./use-website-account-preference";
import { recordingStartHint, websiteAccounts } from "./new-test-setup-helpers";
import { startManagedBrowser } from "./new-test-browser-setup";
import { AuthoringHeader } from "./authoring-header";
/** @jsxImportSource react */
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@relay/ui-react/components/alert";
import { Button } from "@relay/ui-react/components/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouteContext } from "@tanstack/react-router";
import { CircleDot } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { recordingQueryKeys } from "../data/recording-queries";
import { WorkbenchPage } from "../components/page-layout";
import { PageLoading, RecordingProblem } from "./recording-shared";
import { ReviewRecordingPage } from "./review-recording-page";
import { NewTestQuickStart, recentWebsites, websiteHost } from "./new-test-quick-start";

export function NewTestPage() {
  const {
    mapService,
    appResourcesService,
    platform,
    productService,
    browserSpacesService,
    deviceService,
    queryClient,
  } = useRouteContext({
    from: "__root__",
  });
  const demo = useRailDemo(platform);
  const rawSearch = useLocation({ select: (state) => state.search });
  const search = rawSearch as Readonly<Record<string, unknown>>;
  const requestedAppId = typeof search.app === "string" ? search.app : undefined;
  const requestedPathId = typeof search.path === "string" ? search.path : undefined;
  const requestedTargetId = typeof search.target === "string" ? search.target : undefined;
  // "New test as this account" from Accounts: the website and the login to use.
  const requestedSite = typeof search.site === "string" ? search.site : undefined;
  const requestedAccount = typeof search.account === "string" ? search.account : undefined;
  const requestedOriginApplication =
    typeof search.originApplication === "string" ? search.originApplication : undefined;
  const startsFromPath = search.view === "path" && Boolean(requestedAppId && requestedPathId);
  const navigate = useNavigate();
  const [fallbackAppId, setAppId] = useState(requestedAppId ?? "");
  const appId = requestedAppId ?? fallbackAppId;
  const [targetId, setTargetId] = useState(requestedTargetId ?? "");
  const [newBrowserOpen, setNewBrowserOpen] = useState(false);
  const [creatingApp, setCreatingApp] = useState(false);
  const [startup] = useState(createRecordingSetupAdmission);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [wantsDevice, setWantsDevice] = useState(
    search.targetKind === "device" ||
      Boolean(requestedOriginApplication && !/^https?:\/\//iu.test(requestedOriginApplication)),
  );
  const accounts = useQuery({
    queryKey: ["new-test", "browser-accounts"],
    queryFn: () => appResourcesService.listBrowserAccounts(),
    staleTime: 30_000,
  });
  const rememberedAccounts = useWebsiteAccountPreference(platform, accounts.data);

  const apps = useQuery({
    queryKey: recordingQueryKeys.apps,
    queryFn: () => productService.listApps(),
  });
  const app = apps.data?.find((app) => app.id === appId);
  const savedBrowsers = useQuery({
    queryKey: ["browser-spaces"],
    queryFn: () => browserSpacesService.listSpaces(),
    staleTime: 10_000,
    retry: false,
  });
  const { setupMode, setSetupMode, browserUrl, setBrowserUrl } = useNewTestSetup({
    app,
    requestedAppId,
    requestedTargetId,
    startsFromPath,
    requestedSite,
    deviceOnly: wantsDevice,
    spaces: savedBrowsers.data,
  });
  const deviceOnly =
    wantsDevice ||
    (setupMode === "detailed" &&
      !requestedTargetId &&
      (app?.platform === "ios" || app?.platform === "android"));
  const targetKind =
    deviceOnly || app?.platform === "ios" || app?.platform === "android"
      ? "device"
      : !requestedTargetId || app?.platform === "web"
        ? "browser"
        : undefined;
  const targets = useNewTestTargets({
    service: productService,
    enabled: apps.isSuccess && setupMode === "detailed",
    targetKind,
    requestedTargetId,
    selectedTargetId: targetId,
  });
  async function adoptBrowser(targetId: string) {
    chooseTarget(targetId);
    setNewBrowserOpen(false);
    await queryClient.invalidateQueries({ queryKey: recordingQueryKeys.targets });
    await targets.refetch();
  }
  const browserStartInFlight = useRef(false);
  const startBrowser = useMutation({
    mutationFn: async (spaceId?: string) =>
      startManagedBrowser(browserSpacesService, spaceId, browserUrl),
    onSuccess: async (nextTargetId) => {
      await queryClient.invalidateQueries({ queryKey: ["browser-spaces"] });
      await adoptBrowser(nextTargetId);
    },
  });
  function requestBrowserStart(spaceId?: string) {
    if (browserStartInFlight.current) return;
    browserStartInFlight.current = true;
    void startBrowser
      .mutateAsync(spaceId)
      .catch(() => undefined)
      .finally(() => {
        browserStartInFlight.current = false;
      });
  }
  useEffect(() => {
    if (!appId && apps.data?.length === 1) setAppId(apps.data[0]!.id);
  }, [appId, apps.data]);
  useNewTestDraft({
    appId,
    targetId,
    requestedAppId,
    requestedTargetId,
    targets,
    deviceOnly,
    newBrowserOpen,
    setAppId,
    setTargetId,
  });
  const { activePointer, blocksNewRecording } = useCurrentRecording();
  const pathContext = useQuery({
    queryKey: ["map", requestedAppId, "recording-path", requestedPathId],
    queryFn: async () => {
      const map = await mapService.get(requestedAppId!);
      return map.paths.find((path) => path.id === requestedPathId) ?? null;
    },
    enabled: startsFromPath,
    staleTime: 15_000,
  });

  const {
    selectedTarget,
    originApplication,
    setOriginApplication,
    openedApplication,
    reconnectPreview,
    openedApp,
    previewInput,
    previewStatus,
    browserContext,
    previewIssue,
    previewCanvas,
    retryPreview,
  } = useRecordingSetupPreview({
    targets,
    targetId,
    startup,
    setupMode,
    reviewing: search.view === "review",
    requestedOriginApplication,
  });

  const { begin, startWebsiteTest, describeWebsiteTest, quickError, quickProgress, clearError } =
    useRecordingStart({
      startup,
      apps: apps.data,
      requestedAppId,
      appId,
      targetId,
      targetKind: selectedTarget?.kind,
      originApplication,
      path: pathContext.data,
      websiteReady: accounts.isSuccess && savedBrowsers.isSuccess,
      onWebsiteReady(app, target) {
        setAppId(app);
        setTargetId(target);
      },
    });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!formReady) return;
    void startup.run(() => begin.mutateAsync()).catch(() => undefined);
  }

  const loading = apps.isPending || activePointer.isPending;
  const noTargets = Boolean(targets.data && targets.data.targetOptions.length === 0);
  const targetError = setupMode === "detailed" ? targets.error : undefined;
  const targetRecovery = setupMode === "detailed" ? targets.data?.recovery : undefined;
  const nativeTargetRecovery = reconnectPreview.canReconnect(targetRecovery, targetKind);
  const setupOpen =
    !loading &&
    !apps.isError &&
    !targetError &&
    (!targetRecovery || nativeTargetRecovery) &&
    !blocksNewRecording;
  const formReady = Boolean(
    appId &&
    selectedTarget &&
    !targetError &&
    !targetRecovery &&
    !begin.isPending &&
    !creatingApp &&
    (previewStatus === "streaming" || !productService.previewTarget) &&
    !previewIssue &&
    !previewInput.busy &&
    !previewInput.issue &&
    !reconnectPreview.isPending &&
    (!originApplication || openedApplication === originApplication),
  );
  if (search.view === "review") {
    if (activePointer.isPending) return <PageLoading label="Opening the reviewed recording…" />;
    if (activePointer.data) return <ReviewRecordingPage recordingId={activePointer.data} />;
  }

  const startHint = recordingStartHint({
    app: Boolean(appId),
    creatingApp,
    inputFailed: Boolean(previewInput.failure),
    previewProblem: Boolean(previewIssue || previewInput.issue),
    checkingInput: previewInput.busy,
    reconnecting: reconnectPreview.isPending,
    target: Boolean(selectedTarget),
    starting: begin.isPending,
    appNotOpened: Boolean(originApplication && openedApplication !== originApplication),
    previewConnecting: Boolean(productService.previewTarget) && previewStatus !== "streaming",
  });

  function chooseTarget(nextTargetId: string) {
    if (!startup.mayEdit()) return;
    setTargetId(nextTargetId);
    void navigate({
      to: "/tests/new",
      replace: true,
      search: {
        ...search,
        target: nextTargetId || undefined,
      },
    });
  }

  function chooseApp(nextAppId: string) {
    if (!startup.mayEdit()) return;
    setAppId(nextAppId);
    void navigate({
      to: "/tests/new",
      replace: true,
      search: {
        app: nextAppId,
        ...(targetId ? { target: targetId } : {}),
        ...(originApplication ? { originApplication } : {}),
      },
    });
  }

  return (
    <WorkbenchPage className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card !p-0">
      <div className="flex min-h-0 flex-1 flex-col">
        <AuthoringHeader
          phase={setupMode === "desktop" ? undefined : "setup"}
          title="New test"
          back={
            <Button
              nativeButton={false}
              render={<Link to="/tests" search={{ app: requestedAppId }} />}
              variant="ghost"
              size="sm"
            >
              Cancel
            </Button>
          }
          center={
            !startsFromPath && !blocksNewRecording ? (
              <NewTestTargetMode
                value={
                  setupMode === "desktop"
                    ? "desktop"
                    : setupMode === "detailed" && (deviceOnly || selectedTarget?.kind === "device")
                      ? "device"
                      : "website"
                }
                disabled={
                  desktopBusy ||
                  begin.isPending ||
                  reconnectPreview.isPending ||
                  Boolean(quickProgress)
                }
                onChange={(mode) => {
                  if (!startup.mayEdit()) return;
                  setWantsDevice(mode === "device");
                  setSetupMode(mode === "device" ? "detailed" : mode);
                  if (mode === "device" && selectedTarget?.kind === "browser") chooseTarget("");
                }}
              />
            ) : null
          }
        />

        {blocksNewRecording ? (
          <Alert className="max-w-3xl" variant="default">
            <CircleDot />
            <AlertTitle>
              {begin.data?.recovery
                ? "Recording status needs review"
                : "A recording is already in progress"}
            </AlertTitle>
            <AlertDescription>
              <p>
                {begin.data?.recovery
                  ? "Open the saved recording to inspect its latest server state."
                  : "Continue the recording you started before creating another test."}
              </p>
            </AlertDescription>
            <AlertAction>
              <Button
                size="sm"
                onClick={() =>
                  void navigate({
                    to: "/recordings/$recordingId",
                    params: { recordingId: activePointer.data! },
                  })
                }
              >
                Open recording
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {loading ? <PageLoading label="Finding your apps and ready devices…" /> : null}
        <NewTestSetupProblem
          open={setupOpen}
          apps={apps}
          targets={targets}
          path={pathContext}
          detailed={setupMode === "detailed"}
          onReconnect={nativeTargetRecovery ? () => reconnectPreview.mutate(targetId) : undefined}
          reconnecting={reconnectPreview.isPending}
        />
        <RecordingProblem
          error={begin.error}
          recovery={begin.data?.recovery}
          action={
            begin.error || begin.data?.recovery?.code === "mutation-outcome-unknown" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigate(
                    activePointer.data
                      ? {
                          to: "/recordings/$recordingId",
                          params: { recordingId: activePointer.data },
                        }
                      : { to: "/tests" },
                  )
                }
              >
                Check recording status
              </Button>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => begin.reset()}>
                Review recording setup
              </Button>
            )
          }
        />

        {setupMode === "desktop" && setupOpen ? <NewTestDesktop onBusy={setDesktopBusy} /> : null}
        {setupMode === "website" && setupOpen ? (
          <NewTestQuickStart
            recent={recentWebsites(savedBrowsers.data ?? [])}
            sample={demo.data ?? undefined}
            setupStatus={
              accounts.isError || savedBrowsers.isError
                ? "unavailable"
                : accounts.isSuccess && savedBrowsers.isSuccess
                  ? "ready"
                  : "loading"
            }
            onRetrySetup={() => {
              void accounts.refetch();
              void savedBrowsers.refetch();
            }}
            {...(quickProgress ? { progress: quickProgress } : {})}
            {...(quickError ? { error: quickError } : {})}
            accountsFor={(url) => websiteAccounts(accounts.data ?? [], url)}
            rememberedAccount={(url) => rememberedAccounts.data?.[websiteHost(url)]}
            address={browserUrl}
            onAddressChange={setBrowserUrl}
            onMethodChange={clearError}
            {...(requestedAccount !== undefined
              ? {
                  initialAccount:
                    (accounts.data ?? []).find(
                      (item) =>
                        item.fixture.id === requestedAccount ||
                        item.fixture.reference === requestedAccount,
                    )?.fixture.reference ?? requestedAccount,
                }
              : {})}
            onStart={(url, account) => void startWebsiteTest(url, account)}
            onDescribe={(goal, url, account) => void describeWebsiteTest(goal, url, account)}
          />
        ) : null}
        {setupMode === "detailed" && setupOpen ? (
          <NewTestDetailedSetup
            deviceOnly={
              deviceOnly || Boolean(requestedTargetId && selectedTarget?.kind === "device")
            }
            startsFromPath={startsFromPath}
            pathSummary={pathContext.data ?? undefined}
            apps={apps.data ?? []}
            appId={appId}
            chooseApp={chooseApp}
            onCreatingChange={setCreatingApp}
            createApp={(name) => appResourcesService.createApp(name)}
            onAppCreated={(app) => {
              queryClient.setQueryData(recordingQueryKeys.apps, [...(apps.data ?? []), app]);
              chooseApp(app.id);
              void queryClient.invalidateQueries({ queryKey: ["app-maps"] });
            }}
            deviceService={deviceService}
            targetId={targetId}
            targetOptions={targets.data?.targetOptions ?? []}
            onRefreshTargets={async () => {
              await targets.refetch();
            }}
            chooseTarget={chooseTarget}
            onNewBrowserOpen={setNewBrowserOpen}
            selectedTarget={selectedTarget}
            originApplication={originApplication}
            onOriginChange={setOriginApplication}
            onOpened={openedApp}
            formReady={formReady}
            startHint={startHint}
            admission={reconnectPreview.admission}
            submit={submit}
            browserContext={browserContext}
            previewIssue={previewInput.issue ?? previewIssue}
            reconnecting={reconnectPreview.isPending}
            onReconnect={(id) => reconnectPreview.mutate(id)}
            onRetryPreview={retryPreview}
            previewCanvas={previewCanvas}
            previewStatus={previewStatus}
            previewBusy={previewInput.busy}
            sendPreview={previewInput.send}
            inputFailure={previewInput.failure}
            inputRecoveryBusy={previewInput.recoveryBusy}
            onObserveInput={previewInput.observe}
            targetFetching={targets.isFetching}
            browsersUnavailable={savedBrowsers.isError}
            savedBrowsers={savedBrowsers.data ?? []}
            onRetryBrowsers={() => void savedBrowsers.refetch()}
            noTargets={noTargets}
            newBrowserOpen={newBrowserOpen}
            browserUrl={browserUrl}
            browserStarting={startBrowser.isPending}
            browserStartError={startBrowser.error}
            onBrowserUrlChange={setBrowserUrl}
            onToggleNewBrowser={() => setNewBrowserOpen((open) => !open)}
            onBrowserStart={requestBrowserStart}
          />
        ) : null}
      </div>
    </WorkbenchPage>
  );
}
