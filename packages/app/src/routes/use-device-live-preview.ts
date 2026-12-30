import { useRouteContext } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { liveInputRecovery } from "../data/live-input-recovery";
import { deviceLivePreviewAvailable } from "../data/device-product-service";
import type {
  LiveTargetBrowserContext,
  LiveTargetSession,
  LiveTargetStatus,
} from "../data/live-target-session";
import { useTalkBackReview } from "./talkback-review-panel";
import { forgetNativeAppLaunch } from "../data/native-app-launch-context";
import { useDevicePreviewSession } from "./use-device-preview-session";
import { useDeviceControlCheck, useDevicePreviewTarget } from "./use-device-control-check";
import type { ProductDevice } from "../data/device-product-service";

export function useDeviceLivePreview(
  deviceId: string,
  device: { data?: ProductDevice; isError: boolean },
) {
  const { deviceService, productService, platform } = useRouteContext({ from: "__root__" });
  const [liveStatus, setLiveStatus] = useState<LiveTargetStatus>("idle");
  const [browserAccessibility, setBrowserAccessibility] =
    useState<import("../data/talkback-overlay").TalkBackCaptureResult>();
  const [browserContext, setBrowserContext] = useState<LiveTargetBrowserContext>();
  const [liveIssue, setLiveIssue] = useState<string>();
  const [inputIssue, setInputIssue] = useState<ReturnType<typeof liveInputRecovery>>();
  const inputPending = useRef(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string>();
  const [liveAttempt, setLiveAttempt] = useState(0);
  const [talkBackRefresh, setTalkBackRefresh] = useState(0);
  const control = useDeviceControlCheck({
    service: deviceService,
    device: device.data,
    connected: liveStatus === "streaming",
    attempt: liveAttempt,
  });
  const talkBack = useTalkBackReview({
    enabled:
      liveStatus === "streaming" &&
      (!control || control.ready) &&
      Boolean(device.data?.serial) &&
      device.data?.platform !== "browser",
    serial: device.data?.serial,
    capture: productService.reviewTalkBack,
    refreshKey: talkBackRefresh,
    platform,
  });
  const target = useDevicePreviewTarget(deviceId, device.data, productService);
  const visibleInputIssue =
    control && !control.ready && inputIssue?.notSent ? undefined : inputIssue;
  const { canvas, session, onCanvasChange } = useDevicePreviewSession({
    enabled: !device.isError && deviceLivePreviewAvailable(device.data),
    target: target.data,
    attempt: liveAttempt,
    createPreview: productService.previewTarget,
    inspectAccessibility: talkBack.on,
    onSnapshot: (state) => {
      setLiveStatus(state.status);
      setLiveIssue(state.issue ? friendlyLiveIssue(state.issue) : undefined);
      setBrowserContext(state.browserContext);
      setBrowserAccessibility(state.accessibility);
    },
  });

  async function send(input: Parameters<LiveTargetSession["input"]>[0]) {
    if (control && !control.ready) return false;
    if (!session.current) {
      setLiveIssue("The live view is still connecting.");
      return false;
    }
    if (inputPending.current) return false;
    inputPending.current = true;
    setLiveBusy(true);
    setBusyLabel(
      input.kind === "touch" || input.kind === "tap"
        ? "Sending tap…"
        : input.kind === "scroll"
          ? "Sending swipe…"
          : "Sending text or key…",
    );
    const inputSession = session.current;
    try {
      if (device.data?.platform !== "browser" && device.data?.serial)
        forgetNativeAppLaunch(deviceService, device.data.serial);
      await inputSession.input(input);
      if (session.current === inputSession) {
        setInputIssue(undefined);
        setTalkBackRefresh((count) => count + 1);
      }
      return true;
    } catch (error) {
      const failure = liveInputRecovery(error);
      if (failure.notSent && session.current !== inputSession) return false;
      setInputIssue(failure);
      void control?.recheck().then((ready) => {
        if (ready && failure.notSent && session.current === inputSession)
          setInputIssue((current) => (current === failure ? undefined : current));
      });
      return false;
    } finally {
      inputPending.current = false;
      setLiveBusy(false);
      setBusyLabel(undefined);
    }
  }
  function reconnect() {
    setLiveAttempt((value) => value + 1);
  }

  return {
    liveStatus,
    reconnect,
    reconnectAfterLaunch() {
      setLiveStatus("connecting");
      reconnect();
    },
    browserAccessibility,
    browserContext,
    liveIssue,
    dismissInputIssue: () => setInputIssue(undefined),
    dismissUnsentInput: () => setInputIssue((current) => (current?.notSent ? undefined : current)),
    liveBusy,
    busyLabel,
    liveAttempt,
    control,
    talkBack,
    target,
    visibleInputIssue,
    canvas,
    session,
    onCanvasChange,
    send,
  };
}

function friendlyLiveIssue(message: string): string {
  if (/failed to fetch|networkerror|load failed|browser device is not open/iu.test(message)) {
    return "Relay lost the connection. Reconnect to restore the live view.";
  }
  if (/locked|unlock|view only/iu.test(message)) return "Unlock the device, then reconnect.";
  if (/packet|transport|codec|decode|base64|operation|targetid/iu.test(message)) {
    return "Relay could not show the live view. Keep the device connected, then reconnect.";
  }
  return message;
}
