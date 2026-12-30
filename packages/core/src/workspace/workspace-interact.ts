/**
 * Semantic + point interactions shared by the mouse, CLI, and recipes.
 */
import {
  findClick,
  pressNamedControl,
  pressIdentifier,
  pressLabel,
  type NamedControlResolution,
  pressMatchingText,
  pressKey,
  keyboardAction,
  pressPoint,
  pressRef,
  replaceText,
  swipeGesture,
  typeText,
  type Device,
  lastIosMutationAttemptDiagnostic,
  type IosMutationAttemptDiagnostic,
  type SnapshotNode,
} from "../device/device-api.js";
import { observeIosSelectorPreview } from "../ios/ios-selector-preview.js";
import type { InteractPreviewResolutionState } from "@relay/protocol";
import {
  explicitPointResolution,
  resolveNamedControlOutcome,
  resolveSnapshotTargetRevealDirection,
  snapshotLabelMatches,
  snapshotTextMatches,
  type NamedControlTarget,
} from "../device/device-target-resolution.js";
import { currentTargetContext, runWithTargetContext } from "../target/target-context.js";
import { GroundingError } from "../discovery/grounding-error.js";
import { verifyIosScreenChanged } from "../ios/ios-app-launch.js";
import { annotateTapPreview, tapPreviewLogicalBounds } from "../device/tap-preview.js";
import { iosLogicalBoundsForSerial } from "./workspace-capture.js";
import { resolveRuntimeTarget, type RuntimeTargetOverlay } from "./workspace-devices.js";
import {
  lastIosSessionOperationDiagnostic,
  withSession,
  type IosSessionOperationDiagnostic,
} from "./workspace-ios-session.js";
import { rawKey, rawSwipe, rawTap } from "./workspace-android-raw.js";
import { noteCoordinateActuation } from "../device/device-activation-transport.js";
import {
  dispatchSupervisedIosMutation,
  rethrowIosMutationOutcomeUnknown,
  runIosMutationOnce,
} from "../ios/ios-mutation-policy.js";
import {
  dispatchIosHidTap,
  IosHidUnavailableError,
  iosPointTapRecoverError,
} from "./workspace-ios-raw.js";
import { isSimulatorSdkRoute, resolveAppleControlRoute } from "../apple/apple-control-route.js";
import { captureScreenshot, captureSnapshot, type ScreenshotPayload } from "./workspace-capture.js";
import { invalidateTargetSemanticControl } from "../target/target-runtime-readiness.js";
import {
  IosXCTestSessionUnavailableError,
  diagnoseIosRunnerError,
} from "../ios/ios-device-adapter.js";
import { normalizeInteractInput } from "../device/interact-input.js";
import { typeIntoField } from "../device/device-text-entry.js";
import { NamedControlMissError } from "../device/named-control-miss.js";
import type { TextEntryTarget } from "../device/text-entry-focus.js";

export type InteractPoint = { x: number; y: number };

export type InteractInput =
  | { kind: "identifier"; identifier: string; point?: InteractPoint }
  | { kind: "label"; label: string; heading?: string; point?: InteractPoint }
  | { kind: "point"; x: number; y: number }
  | { kind: "ref"; ref: string }
  | { kind: "find"; query: string; point?: InteractPoint }
  | { kind: "text-match"; match: string; point?: InteractPoint }
  | {
      kind: "swipe";
      from: { x: number; y: number };
      to: { x: number; y: number };
      durationMs?: number;
    }
  | { kind: "key"; key: InteractKey }
  | { kind: "type"; text: string; target?: TextEntryTarget }
  | { kind: "replace"; target: TextEntryTarget; text: string };

/** `backspace` deletes a character; `back` navigates; `hide-keyboard` only closes the IME. */
export type InteractKey = "enter" | "backspace" | "back" | "home" | "recents" | "hide-keyboard";

export type { TextEntryTarget };

export type InteractResult = {
  resolution?: NamedControlResolution;
  iosSessionLifecycle?: IosSessionOperationDiagnostic;
  /** One native iOS command is a user-visible fact, not an internal retry. */
  iosMutation?: IosMutationAttemptDiagnostic;
};

function attachIosSessionLifecycle(
  result: InteractResult,
  serial: string,
  previousMutationSequence: number | null,
): InteractResult {
  const lifecycle = lastIosSessionOperationDiagnostic(serial);
  const mutation = lastIosMutationAttemptDiagnostic(serial);
  return {
    ...result,
    ...(lifecycle ? { iosSessionLifecycle: lifecycle } : {}),
    ...(mutation && mutation.sequence !== previousMutationSequence
      ? { iosMutation: mutation }
      : {}),
  };
}

/**
 * Named iOS taps (identifier, label, find, text-match) are visually verified
 * by default through interact(): pixels must change or the tap fails with the
 * typed unchanged-screen error. Point taps keep their own always-on proof and
 * non-iOS/non-tap kinds are never verified. Callers that cannot tolerate a
 * verification failure opt out with verifyIosScreenChange === false.
 */
export function canVerifyIosScreenChange(input: InteractInput): boolean {
  return (
    input.kind === "identifier" ||
    input.kind === "label" ||
    input.kind === "find" ||
    input.kind === "text-match"
  );
}

/**
 * A visual verifier has no access to the caller's recipe/session context.
 * Give it the resolved command verbatim so a failed iOS transition can retain
 * an evidence package that an agent or person can replay without guessing.
 */
function iosVisualRepairFor(input: InteractInput) {
  const label = (() => {
    switch (input.kind) {
      case "point":
        return `Tap (${input.x}, ${input.y})`;
      case "identifier":
        return `Identifier “${input.identifier}”`;
      case "label":
        return `Label “${input.label}”`;
      case "find":
        return `Find “${input.query}”`;
      case "text-match":
        return `Text match “${input.match}”`;
      default:
        return `iOS ${input.kind} interaction`;
    }
  })();
  return {
    interaction: {
      label,
      input: structuredClone(input) as Record<string, unknown>,
    },
  };
}

function optionalInteractPoint(
  point?: InteractPoint,
): { point: InteractPoint } | Record<string, never> {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return {};
  return { point: { x: point.x, y: point.y } };
}

/**
 * A named tap that matches no control dispatched nothing. Reporting that as
 * ok would be a silent no-op success (the missing-scope false-success bug);
 * the caller gets a typed grounding failure with the tried selector instead.
 * Miss-tolerant flows (find) keep the older tolerant helper.
 */
async function namedInteraction(
  device: Device,
  target: Parameters<typeof pressNamedControl>[1],
): Promise<InteractResult> {
  try {
    return { resolution: await pressNamedControl(device, target) };
  } catch (error) {
    if (error instanceof Error && error.name === "JobCancelledError") throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/no unique control matched/i.test(message)) {
      const hint = error instanceof NamedControlMissError && error.hint ? ` ${error.hint}` : "";
      throw new GroundingError(
        `No control matched ${
          target.label ? `label "${target.label}"` : `identifier "${target.identifier}"`
        } on the current page. Nothing was tapped.${hint || " Wait for the page to settle or retry with the exact visible label."}`,
      );
    }
    throw error;
  }
}

async function namedOrMiss(
  device: Device,
  target: Parameters<typeof pressNamedControl>[1],
): Promise<InteractResult> {
  try {
    return { resolution: await pressNamedControl(device, target) };
  } catch (error) {
    if (error instanceof Error && error.name === "JobCancelledError") throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/no unique control matched/i.test(message)) return {};
    throw error;
  }
}

function namedPreviewTarget(input: InteractInput): NamedControlTarget | undefined {
  switch (input.kind) {
    case "identifier":
      return { identifier: input.identifier };
    case "label":
      return {
        label: input.label,
        ...(input.heading?.trim() ? { heading: input.heading } : {}),
      };
    case "find":
      return { label: input.query, text: input.query };
    case "text-match":
      return { text: input.match, label: input.match };
    default:
      return undefined;
  }
}

function previewControlLabel(input: InteractInput): string {
  switch (input.kind) {
    case "identifier":
      return `Identifier “${input.identifier}”`;
    case "label":
      return `Label “${input.label}”`;
    case "find":
      return `Find “${input.query}”`;
    case "text-match":
      return `Text match “${input.match}”`;
    default:
      return "Control";
  }
}

function previewUnusableControlError(
  input: InteractInput,
  reason: "offscreen" | "unhittable",
): Error {
  const why = reason === "offscreen" ? "is off-screen" : "is not hittable";
  return new Error(
    `${previewControlLabel(input)} ${why} and will not tap. Scroll it into view or preview an explicit point.`,
  );
}

function previewNodeMatchesNamedTarget(
  node: SnapshotNode,
  target: NamedControlTarget,
  method: NamedControlResolution["method"],
): boolean {
  if (method === "identifier" && target.identifier) {
    return (
      node.identifier?.trim().toLocaleLowerCase() === target.identifier.trim().toLocaleLowerCase()
    );
  }
  if (method === "label" && target.label) {
    return snapshotLabelMatches(target.label, node.label);
  }
  if (method === "text" && target.text) {
    return [node.label, node.value, node.identifier].some((value) =>
      snapshotTextMatches(target.text!, value),
    );
  }
  if (target.identifier) {
    return (
      node.identifier?.trim().toLocaleLowerCase() === target.identifier.trim().toLocaleLowerCase()
    );
  }
  if (target.label) return snapshotLabelMatches(target.label, node.label);
  if (target.text) {
    return [node.label, node.value, node.identifier].some((value) =>
      snapshotTextMatches(target.text!, value),
    );
  }
  return false;
}

function previewMatchedNode(
  nodes: SnapshotNode[],
  target: NamedControlTarget,
  resolution: NamedControlResolution,
): SnapshotNode | undefined {
  const byBounds = nodes.find(
    (node) =>
      node.rect &&
      node.rect.x === resolution.bounds.x &&
      node.rect.y === resolution.bounds.y &&
      node.rect.width === resolution.bounds.width &&
      node.rect.height === resolution.bounds.height,
  );
  if (byBounds) return byBounds;
  return nodes.find((node) => previewNodeMatchesNamedTarget(node, target, resolution.method));
}

function resolveNamedInteractPreview(
  nodes: SnapshotNode[],
  input: InteractInput,
  target: NamedControlTarget,
): NamedControlResolution | undefined {
  // A preview mark on an off-screen or unhittable control will not tap.
  const userPoint =
    "point" in input && input.point ? explicitPointResolution(input.point) : undefined;
  const outcome = resolveNamedControlOutcome(nodes, target);
  if (outcome.status === "resolved") {
    const node = previewMatchedNode(nodes, target, outcome.resolution);
    const offscreen =
      node?.visibleToUser === false ||
      resolveSnapshotTargetRevealDirection(nodes, target) !== undefined;
    const unhittable = node?.hittable === false;
    if (offscreen || unhittable) {
      if (userPoint) return userPoint;
      throw previewUnusableControlError(
        input,
        unhittable && !offscreen ? "unhittable" : "offscreen",
      );
    }
    return outcome.resolution;
  }
  if (outcome.status === "offscreen" || outcome.status === "unhittable") {
    if (userPoint) return userPoint;
    throw previewUnusableControlError(input, outcome.status);
  }
  return userPoint;
}

export function resolveInteractPreview(
  nodes: SnapshotNode[],
  input: InteractInput,
): NamedControlResolution | undefined {
  switch (input.kind) {
    case "identifier":
    case "label":
    case "find":
    case "text-match":
      return resolveNamedInteractPreview(nodes, input, namedPreviewTarget(input)!);
    case "point":
      return {
        method: "point",
        point: { x: input.x, y: input.y },
        bounds: { x: input.x, y: input.y, width: 1, height: 1 },
      };
    case "swipe":
      return {
        method: "point",
        point: input.to,
        bounds: {
          x: Math.min(input.from.x, input.to.x),
          y: Math.min(input.from.y, input.to.y),
          width: Math.max(1, Math.abs(input.to.x - input.from.x)),
          height: Math.max(1, Math.abs(input.to.y - input.from.y)),
        },
      };
    default:
      return undefined;
  }
}

export async function previewInteract(
  rawInput: InteractInput,
  opts?: { serial?: string; device?: Device; overlay?: RuntimeTargetOverlay },
): Promise<
  ScreenshotPayload & {
    preview: true;
    resolution?: NamedControlResolution;
    resolutionState?: InteractPreviewResolutionState;
    iosSessionLifecycle?: IosSessionOperationDiagnostic;
  }
> {
  const input = normalizeInteractInput(rawInput);
  const target = await resolveRuntimeTarget(opts?.serial, opts?.device, opts?.overlay);
  return runWithTargetContext(target.context, async () => {
    if (
      target.context.kind === "device" &&
      target.context.platform === "ios" &&
      ["identifier", "label", "ref", "find", "text-match"].includes(input.kind)
    ) {
      const selector =
        input.kind === "identifier"
          ? { key: "id" as const, value: input.identifier }
          : input.kind === "label" && !input.heading
            ? { key: "label" as const, value: input.label }
            : undefined;
      const proof = await observeIosSelectorPreview(target.context, selector);
      // Capture pixels after the one authoritative enumeration. This remains a
      // location observation, never a guarantee that a later tap will resolve.
      const shot = await captureScreenshot({
        serial: opts?.serial,
        device: target.device,
        ephemeral: true,
        includeScreenMatch: false,
      });
      const bytes = Buffer.from(shot.base64, "base64");
      const logical = tapPreviewLogicalBounds(bytes, proof.windowBounds);
      if (!proof.resolution || !logical)
        return {
          ...shot,
          preview: true as const,
          inspectable: proof.resolutionState !== "unavailable",
          resolutionState:
            proof.resolutionState === "resolved" ? ("unavailable" as const) : proof.resolutionState,
        };
      const marked = Buffer.from(
        annotateTapPreview(
          bytes,
          {
            point: proof.resolution.point,
            bounds: proof.resolution.bounds,
          },
          logical,
        ),
      );
      return {
        ...shot,
        preview: true as const,
        inspectable: true,
        resolutionState: "resolved" as const,
        resolution: proof.resolution,
        base64: marked.toString("base64"),
        bytes: marked.byteLength,
      };
    }
    const shot = await captureScreenshot({
      serial: opts?.serial,
      device: target.device,
      ephemeral: true,
      includeScreenMatch: false,
    });
    let nodes: SnapshotNode[] = [];
    let inspectable = false;
    let iosSessionLifecycle: IosSessionOperationDiagnostic | undefined;
    try {
      const snap = await captureSnapshot({
        serial: opts?.serial,
        device: target.device,
        iosOperation: "preview",
      });
      nodes = snap.nodes;
      inspectable = snap.inspectable !== false && snap.nodes.length > 0;
      iosSessionLifecycle = snap.iosSessionLifecycle;
    } catch {
      inspectable = false;
    }
    const resolution = resolveInteractPreview(nodes, input);
    const fallbackPoint =
      input.kind === "point"
        ? { x: input.x, y: input.y }
        : input.kind === "swipe"
          ? input.to
          : "point" in input && input.point
            ? input.point
            : resolution?.point;
    const markPoint = resolution?.point ?? fallbackPoint;
    if (!markPoint) {
      return {
        ...shot,
        inspectable,
        preview: true as const,
        ...(iosSessionLifecycle ? { iosSessionLifecycle } : {}),
      };
    }
    let buf = Buffer.from(shot.base64, "base64");
    const serial = opts?.serial ?? shot.serial;
    buf = Buffer.from(
      annotateTapPreview(
        buf,
        {
          point: markPoint,
          ...(input.kind === "swipe" ? { points: [input.from, input.to] } : {}),
          ...(resolution?.bounds && resolution.bounds.width > 2 && resolution.bounds.height > 2
            ? { bounds: resolution.bounds }
            : {}),
        },
        serial ? tapPreviewLogicalBounds(buf, iosLogicalBoundsForSerial(serial)) : undefined,
      ),
    );
    return {
      ...shot,
      base64: buf.toString("base64"),
      bytes: buf.byteLength,
      inspectable,
      preview: true,
      ...(iosSessionLifecycle ? { iosSessionLifecycle } : {}),
      ...(resolution ? { resolution } : {}),
    };
  });
}

export async function interactOnDevice(
  device: Device,
  input: InteractInput,
): Promise<InteractResult> {
  switch (input.kind) {
    case "identifier":
      return namedInteraction(device, {
        identifier: input.identifier,
        ...optionalInteractPoint(input.point),
      });
    case "label":
      return namedInteraction(device, {
        label: input.label,
        ...(input.heading?.trim() ? { heading: input.heading } : {}),
        ...optionalInteractPoint(input.point),
      });
    case "point":
      return {
        resolution: await pressNamedControl(device, { point: { x: input.x, y: input.y } }),
      };
    case "find": {
      const named = await namedOrMiss(device, {
        label: input.query,
        text: input.query,
        ...optionalInteractPoint(input.point),
      });
      if (named.resolution) return named;
      if (input.point && Number.isFinite(input.point.x) && Number.isFinite(input.point.y)) {
        await pressPoint(device, input.point.x, input.point.y);
        return {
          resolution: {
            method: "point",
            point: { x: input.point.x, y: input.point.y },
            bounds: { x: input.point.x, y: input.point.y, width: 1, height: 1 },
          },
        };
      }
      await findClick(device, input.query);
      return {};
    }
    case "text-match": {
      const named = await namedOrMiss(device, {
        text: input.match,
        label: input.match,
        ...optionalInteractPoint(input.point),
      });
      if (named.resolution) return named;
      if (input.point && Number.isFinite(input.point.x) && Number.isFinite(input.point.y)) {
        await pressPoint(device, input.point.x, input.point.y);
        return {
          resolution: {
            method: "point",
            point: { x: input.point.x, y: input.point.y },
            bounds: { x: input.point.x, y: input.point.y, width: 1, height: 1 },
          },
        };
      }
      await pressMatchingText(device, input.match);
      return {};
    }
    default:
      return {};
  }
}

export async function interact(
  rawInput: InteractInput,
  opts?: {
    serial?: string;
    verifyIosScreenChange?: boolean;
    device?: Device;
    overlay?: RuntimeTargetOverlay;
  },
): Promise<InteractResult> {
  const input = normalizeInteractInput(rawInput);
  const target = await resolveRuntimeTarget(opts?.serial, opts?.device, opts?.overlay);
  return runWithTargetContext(target.context, async () => {
    const context = currentTargetContext();
    const previousIosMutationSequence =
      context.kind === "device" && context.platform === "ios"
        ? (lastIosMutationAttemptDiagnostic(context.serial)?.sequence ?? null)
        : null;
    // Pixels can update at preview rate. Accessibility geometry cannot: after
    // any committed input the last tree remains useful historical evidence,
    // but it must render stale until a deliberate snapshot proves the new UI.
    const afterInput = <T>(result: T): T => {
      if (context.kind === "device" && context.platform === "android") {
        // iOS advances the same fence in runIosMutationOnce, precisely when
        // XCTest acknowledges its one native command. Keeping it there avoids
        // fencing after selector misses or outcome-unknown attempts.
        invalidateTargetSemanticControl(
          { serial: context.serial, platform: context.platform },
          "input-changed",
        );
      }
      return result;
    };
    if (context.kind === "browser" && (input.kind === "identifier" || input.kind === "label")) {
      // Browser locators validate uniqueness and actionability at dispatch and
      // scroll the correct ancestor into view. Device viewport-point matching
      // cannot represent a control inside a clipped DOM scroll container.
      // A heading scopes dialog/region → named control so two Dismiss buttons
      // in different locations never coalesce into one Playwright click.
      await withSession(
        target.device,
        async () => {
          if (input.kind === "identifier") await pressIdentifier(target.device, input.identifier);
          else await pressLabel(target.device, input.label, undefined, input.heading);
        },
        "interaction",
      );
      return afterInput({});
    }
    if (context.kind === "device" && context.platform === "android") {
      // Direct manipulation should survive app/session changes. Semantic refs
      // still use the SDK below, but mirror gestures never need an active app.
      if (input.kind === "point") {
        rawTap(input.x, input.y, context.serial);
        return afterInput({
          resolution: {
            method: "point" as const,
            point: { x: input.x, y: input.y },
            bounds: { x: input.x, y: input.y, width: 1, height: 1 },
          },
        });
      }
      if (input.kind === "swipe") {
        rawSwipe(input.from, input.to, input.durationMs ?? 250, context.serial);
        return afterInput({});
      }
      if (input.kind === "key") {
        const { sent } = rawKey(input.key, context.serial);
        return sent ? afterInput({}) : {};
      }
    }
    if (context.kind === "device" && context.platform === "ios" && input.kind === "point") {
      // HID when the DDI advertises it; otherwise XCTest pressPoint. Neither
      // path may surface outcome-unknown as “retry the tap”.
      const bounds = iosLogicalBoundsForSerial(context.serial);
      // Simulators have no usbmux for the HID preflight or the pixel
      // verifier; tap straight through the XCTest session instead.
      const appleRoute = resolveAppleControlRoute(context);
      const pointSerialIsSimulator = isSimulatorSdkRoute(appleRoute);
      const tap = async () => {
        if (pointSerialIsSimulator) {
          await pressPoint(target.device, input.x, input.y);
          return;
        }
        try {
          await runIosMutationOnce(context.serial, "press", () =>
            dispatchSupervisedIosMutation(context.serial, async () => {
              const hid = await dispatchIosHidTap({
                serial: context.serial,
                x: input.x,
                y: input.y,
                ...(bounds ? { width: bounds.width, height: bounds.height } : {}),
              });
              if (hid.status === "completed") {
                noteCoordinateActuation({
                  operation: "press",
                  provenance: "explicit-point",
                  channel: "hid",
                });
                return hid;
              }
              throw hid.error;
            }),
          );
        } catch (hidError) {
          rethrowIosMutationOutcomeUnknown(hidError);
          if (!(hidError instanceof IosHidUnavailableError)) throw hidError;
          try {
            await pressPoint(target.device, input.x, input.y);
          } catch (xctestError) {
            throw iosPointTapRecoverError(hidError, xctestError);
          }
        }
      };
      if (opts?.verifyIosScreenChange === false || pointSerialIsSimulator) {
        await tap();
      } else {
        await verifyIosScreenChanged(context.serial, tap, {
          repair: iosVisualRepairFor(input),
        });
      }
      return afterInput({
        resolution: {
          method: "point" as const,
          point: { x: input.x, y: input.y },
          bounds: { x: input.x, y: input.y, width: 1, height: 1 },
        },
      });
    }
    // Visual transition proof is now the default for named iOS taps: a
    // stale selector that leaves pixels untouched must surface as the typed
    // tap-did-not-change error instead of a silent no-op. Callers opt out
    // explicitly with verifyIosScreenChange === false.
    // Simulators have no usbmux: go-ios pixels and the HID tap preflight
    // cannot reach them. Their taps verify through the post-action semantic
    // observation like Android, never a cable raster.
    const iosSerialIsSimulator = isSimulatorSdkRoute(resolveAppleControlRoute(context));
    if (
      context.kind === "device" &&
      context.platform === "ios" &&
      opts?.verifyIosScreenChange !== false &&
      !iosSerialIsSimulator &&
      canVerifyIosScreenChange(input)
    ) {
      let result: InteractResult | undefined;
      await withSession(
        target.device,
        () =>
          verifyIosScreenChanged(
            context.serial,
            async () => {
              result = await interactOnDevice(target.device, input);
              if (!result.resolution) {
                throw new Error(
                  "No unique control matched this iOS accessibility target. Use a visible point instead.",
                );
              }
            },
            { repair: iosVisualRepairFor(input) },
          ),
        "interaction",
      );
      return afterInput(
        attachIosSessionLifecycle(result!, context.serial, previousIosMutationSequence),
      );
    }
    try {
      const result = await withSession(
        target.device,
        async () => {
          const named = await interactOnDevice(target.device, input);
          if (named.resolution) return named;
          switch (input.kind) {
            case "ref":
              await pressRef(target.device, input.ref);
              return {};
            case "swipe":
              await swipeGesture(target.device, input.from, input.to, input.durationMs ?? 250);
              return {};
            case "type": {
              const { resolution } = await typeIntoField(target.device, input.text, input.target);
              return resolution ? { resolution } : {};
            }
            case "key":
              switch (input.key) {
                case "enter":
                  await keyboardAction(target.device, "enter");
                  return {};
                case "hide-keyboard":
                  await keyboardAction(target.device, "dismiss");
                  return {};
                case "backspace":
                  await typeText(target.device, "\b");
                  return {};
                case "back":
                case "home":
                  await pressKey(target.device, input.key);
                  return {};
                case "recents":
                  throw new Error(
                    `iOS key ${input.key} needs an explicit keyboard action; use a semantic control or type text instead.`,
                  );
                default: {
                  const unhandled: never = input.key;
                  throw new Error(`Unsupported key ${String(unhandled)}`);
                }
              }
            case "replace": {
              const { resolution } = await replaceText(target.device, input.target, input.text);
              return resolution ? { resolution } : {};
            }
            case "identifier":
            case "label":
            case "point":
              throw new Error(
                `No unique control matched ${input.kind}. Snapshot the screen and retry with identifier, label, or an exact point.`,
              );
            default:
              return {};
          }
        },
        "interaction",
      );
      const withLifecycle =
        context.kind === "device" && context.platform === "ios"
          ? attachIosSessionLifecycle(result, context.serial, previousIosMutationSequence)
          : result;
      return afterInput(withLifecycle);
    } catch (err) {
      // A native iOS command that failed mid-flight is wrapped in an
      // outcome-unknown boundary; classify its underlying cause, not the
      // wrapper, so a lost runner still reports the actionable class.
      const underlying =
        err instanceof Error && err.name === "IosMutationOutcomeUnknownError" && "cause" in err
          ? (err.cause ?? err)
          : err;
      const msg = underlying instanceof Error ? underlying.message : String(underlying);
      const context = currentTargetContext();
      if (
        /no active session/i.test(msg) &&
        context.kind === "device" &&
        context.platform === "android" &&
        input.kind === "point"
      ) {
        rawTap(input.x, input.y, context.serial);
        return afterInput({
          resolution: {
            method: "point" as const,
            point: { x: input.x, y: input.y },
            bounds: { x: input.x, y: input.y, width: 1, height: 1 },
          },
        });
      }
      if (
        /no active session/i.test(msg) &&
        context.kind === "device" &&
        context.platform === "android" &&
        input.kind === "swipe"
      ) {
        rawSwipe(input.from, input.to, input.durationMs ?? 250, context.serial);
        return afterInput({});
      }
      // A bare "no active session" on iOS is the SDK's generic symptom for a
      // missing XCTest runner, not proof of a physical-device fault. Classify
      // it so Reconnect and the stage diagnostics see the actionable class,
      // enriched with any fresh runner-log diagnostic.
      if (
        /no active session/i.test(msg) &&
        context.kind === "device" &&
        context.platform === "ios"
      ) {
        const diagnosed = await diagnoseIosRunnerError(
          new IosXCTestSessionUnavailableError(msg),
          context.serial,
        );
        throw diagnosed;
      }
      throw err;
    }
  });
}
