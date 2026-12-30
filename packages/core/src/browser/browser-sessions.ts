import { waitForBrowserContent } from "./browser-readiness.js";
import { join } from "node:path";
import type { BrowserContext, Page, Request, Video } from "playwright-core";
import {
  parseBrowserCaseProfile,
  type BrowserCaseProfile,
  type RecipeNetworkStub,
} from "@relay/protocol";
import { createBrowserContextFactory, type BrowserContextPurpose } from "./browser-context.js";
import {
  browserLiveIdentityMatches,
  browserLiveSessionKey,
  browserSessionBelongsToTarget,
  browserAttachKeepsExistingSession,
  browserSessionProfileMatches,
  browserSessionStoreKey,
} from "./browser-execution-identity.js";
import {
  installBrowserNetworkStubs,
  sameRecipeNetworkStubs,
  type BrowserNetworkStubRuntime,
} from "./browser-network-stubs.js";
import { installBrowserConsentOverlayHandler } from "./browser-consent-overlay.js";
import { browserCaseProfileForTarget } from "./browser-case-profile-target.js";
import { browserProfileDir, readTarget } from "../target/targets.js";
import { automaticVideoAllowed, getEvidenceCollectionPolicy } from "../evidence/evidence-policy.js";
import { attachBrowserEvidence, type BrowserNetworkEntry } from "./browser-target-evidence.js";
export type BrowserSession = {
  sessionId: string;
  projectId?: string;
  context: BrowserContext;
  close: () => Promise<void>;
  page: Page;
  targetId: string;
  purpose: BrowserContextPurpose;
  profile: BrowserCaseProfile;
  headless: boolean;
  recordVideo: boolean;
  recordingUnavailable?: string;
  recordingPath?: string;
  recordingVideo?: Video | null;
  console: Array<{ level: string; text: string; at: number }>;
  network: BrowserNetworkEntry[];
  networkByRequest: WeakMap<Request, BrowserNetworkEntry>;
  networkInclude: "summary" | "headers" | "body" | "all";
  networkPending: Set<Promise<void>>;
  networkStubs: BrowserNetworkStubRuntime[];
  crashes: Array<{ at: number; source: string; message: string }>;
  pageErrors: Array<{ at: number; source: string; message: string }>;
  pageErrorsDropped: number;
  crashCapture: boolean;
  consoleDropped: number;
  networkDropped: number;
  mutationVersion: number;
  traceStarted: boolean;
  unsignedLaneId?: string;
};

const sessions = new Map<string, Promise<BrowserSession>>();
export { sessions as browserSessions };

/** Live identity already opened for this target, if any. Authoring is ignored. */
export function existingLiveBrowserIdentity(targetId: string):
  | {
      authenticationFixtureId?: string;
      signedOut?: boolean;
    }
  | undefined {
  const signedOutKey = browserLiveSessionKey({ targetId, signedOut: true });
  if (sessions.has(signedOutKey)) return { signedOut: true };
  const prefix = `live:${targetId}:`;
  for (const key of sessions.keys()) {
    if (!key.startsWith(prefix) || key === signedOutKey) continue;
    return { authenticationFixtureId: key.slice(prefix.length) };
  }
  return undefined;
}

async function createSession(
  targetId: string,
  options: {
    headless?: boolean;
    mode: BrowserContextPurpose;
    profile?: BrowserCaseProfile;
    recordVideo?: boolean;
    projectId?: string;
    unsignedLaneId?: string;
    networkStubs?: RecipeNetworkStub[];
  },
): Promise<BrowserSession> {
  const target = await readTarget(targetId);
  if (!target?.browser) throw new Error(`managed browser target not found: ${targetId}`);
  const factory = createBrowserContextFactory(target);
  const profile = options.profile ?? factory.profile;
  const recordingDir = join(
    browserProfileDir(targetId, options.mode === "authoring" ? options.unsignedLaneId : undefined),
    options.mode === "authoring" ? "recordings" : "proof-recordings",
  );
  const recordVideo = options.recordVideo ?? automaticVideoAllowed(getEvidenceCollectionPolicy());
  let recordingUnavailable = recordVideo
    ? undefined
    : "Automatic browser video is disabled. Screenshots, steps, and logs are still captured.";
  let contextHandle;
  try {
    contextHandle =
      options.mode === "authoring"
        ? await factory.openAuthoring({
            headless: options.headless,
            projectId: options.projectId,
            ...(recordVideo ? { recordVideoDir: recordingDir } : {}),
            profile,
            ...(options.unsignedLaneId ? { unsignedLaneId: options.unsignedLaneId } : {}),
          })
        : await factory.openProof(profile, {
            headless: options.headless,
            projectId: options.projectId,
            ...(recordVideo ? { recordVideoDir: recordingDir } : {}),
          });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/ffmpeg|video rendering|recordvideo/i.test(message)) throw error;
    recordingUnavailable =
      "Video recording is unavailable on this machine. Screenshots, steps, and logs are still captured.";
    contextHandle =
      options.mode === "authoring"
        ? await factory.openAuthoring({
            headless: options.headless,
            projectId: options.projectId,
            profile,
            ...(options.unsignedLaneId ? { unsignedLaneId: options.unsignedLaneId } : {}),
          })
        : await factory.openProof(profile, {
            headless: options.headless,
            projectId: options.projectId,
          });
  }
  try {
    const context = contextHandle.context;
    const page = context.pages()[0] ?? (await context.newPage());
    const session: BrowserSession = {
      sessionId: crypto.randomUUID(),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      context,
      close: contextHandle.close,
      page,
      targetId,
      purpose: options.mode,
      profile: contextHandle.profile,
      headless: options.headless ?? target.browser.headless ?? false,
      recordVideo,
      ...(recordingUnavailable ? { recordingUnavailable } : {}),
      console: [],
      network: [],
      networkByRequest: new WeakMap(),
      networkInclude: "summary",
      networkPending: new Set(),
      networkStubs: [],
      crashes: [],
      pageErrors: [],
      pageErrorsDropped: 0,
      crashCapture: false,
      consoleDropped: 0,
      networkDropped: 0,
      mutationVersion: 0,
      traceStarted: false,
      ...(options.unsignedLaneId ? { unsignedLaneId: options.unsignedLaneId } : {}),
    };
    if (options.networkStubs?.length) {
      session.networkStubs = await installBrowserNetworkStubs(context, options.networkStubs);
    }
    context.on("page", (next) => attachBrowserEvidence(session, next));
    if (options.mode === "proof") {
      try {
        await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
        session.traceStarted = true;
      } catch {
        // Tracing is optional; other evidence channels remain useful.
      }
    }
    attachBrowserEvidence(session, page);
    await installBrowserConsentOverlayHandler(page);
    if (page.url() === "about:blank") {
      await page.goto(target.browser.startUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await waitForBrowserContent(page);
    }
    return session;
  } catch (error) {
    await contextHandle.close().catch(() => undefined);
    throw error;
  }
}

function sameNetworkStubs(
  left: readonly BrowserNetworkStubRuntime[],
  right: readonly RecipeNetworkStub[] | undefined,
): boolean {
  return sameRecipeNetworkStubs(
    left.map((entry) => entry.stub),
    right ?? [],
  );
}

export async function sessionFor(
  targetId: string,
  options: {
    headless?: boolean;
    mode?: BrowserContextPurpose;
    profile?: BrowserCaseProfile;
    recordVideo?: boolean;
    projectId?: string;
    reuseMatchingIdentity?: boolean;
    requirePresentationMatch?: boolean;
    unsignedLaneId?: string;
    attachSessionId?: string;
    networkStubs?: RecipeNetworkStub[];
  } = {},
): Promise<BrowserSession> {
  if (options.attachSessionId) {
    for (const [key, pending] of sessions) {
      if (!browserSessionBelongsToTarget(key, targetId)) continue;
      const attached = await pending.catch(() => undefined);
      if (!attached) continue;
      if (attached.targetId !== targetId || attached.sessionId !== options.attachSessionId)
        continue;
      if (!options.projectId || attached.projectId !== options.projectId) {
        throw new Error("The live browser session belongs to a different project.");
      }
      if (attached.profile.authenticationFixtureId !== options.profile?.authenticationFixtureId) {
        throw new Error("The live browser account changed before recording began.");
      }
      return attached;
    }
    throw new Error("The prepared live browser is no longer available. Open it again.");
  }
  const mode = options.mode ?? "authoring";
  options = {
    ...options,
    recordVideo: options.recordVideo ?? automaticVideoAllowed(getEvidenceCollectionPolicy()),
  };
  const key = browserSessionStoreKey({
    targetId,
    mode,
    reuseMatchingIdentity: options.reuseMatchingIdentity,
    authenticationFixtureId: options.profile?.authenticationFixtureId,
    unsignedLaneId: options.unsignedLaneId,
  });
  const existing = sessions.get(key);
  if (existing) {
    const session = await existing;
    if (
      session.profile.audioInputFixture &&
      (!options.projectId || session.projectId !== options.projectId)
    ) {
      throw new Error(
        "The browser audio fixture belongs to a different project. Pass its project scope.",
      );
    }
    if (
      browserAttachKeepsExistingSession({
        requestedProfile: options.profile,
        requirePresentationMatch: options.requirePresentationMatch,
        recordVideo: options.recordVideo,
        sessionRecordVideo: session.recordVideo,
        headless: options.headless,
        sessionHeadless: session.headless,
      }) &&
      sameNetworkStubs(session.networkStubs, options.networkStubs)
    ) {
      return session;
    }
    const requestedProfile =
      options.profile ??
      (mode === "authoring"
        ? await readTarget(targetId).then((target) =>
            target ? browserCaseProfileForTarget(target) : undefined,
          )
        : undefined);
    const profileMatches = options.reuseMatchingIdentity
      ? browserLiveIdentityMatches(session.profile, requestedProfile)
      : browserSessionProfileMatches(session.profile, requestedProfile);
    if (
      profileMatches &&
      sameNetworkStubs(session.networkStubs, options.networkStubs) &&
      (options.recordVideo === undefined || session.recordVideo === options.recordVideo) &&
      ((options.reuseMatchingIdentity && !options.requirePresentationMatch) ||
        options.headless === undefined ||
        session.headless === options.headless)
    ) {
      // A proof session with the exact frozen profile (engine, viewport,
      // fixture revision) is the same configuration, not a stale one: reuse
      // it so consecutive operations in one workflow — snapshot, tap,
      // snapshot; teach observe, interact, observe — act on the same page.
      // Minting a fresh browser per operation made every prior operation's
      // effect invisible to the next (the deterministic "tap did nothing"
      // illusion) while paying a full launch each time. Mismatched profiles,
      // presentation, or recording intent still close and rebuild.
      return session;
    }
    sessions.delete(key);
    await session.close().catch(() => undefined);
  }
  const pending = createSession(targetId, { ...options, mode }).catch((error) => {
    sessions.delete(key);
    throw error;
  });
  sessions.set(key, pending);
  return pending;
}

/** Authoring profile when an authoring session is open; otherwise the saved target. */
export async function browserAuthoringCaseProfileForTarget(
  targetId: string,
): Promise<BrowserCaseProfile> {
  const current = sessions.get(`authoring:${targetId}`);
  if (current) return parseBrowserCaseProfile((await current).profile);
  const target = await readTarget(targetId);
  if (!target) throw new Error(`managed browser target not found: ${targetId}`);
  return parseBrowserCaseProfile(browserCaseProfileForTarget(target));
}

export async function activePage(session: BrowserSession): Promise<Page> {
  if (!session.page.isClosed()) return session.page;
  session.page = await session.context.newPage();
  attachBrowserEvidence(session, session.page);
  return session.page;
}
