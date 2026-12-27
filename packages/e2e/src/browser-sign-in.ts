import { AgentError } from "e2e";
import { chromium } from "playwright-core";

export interface TestAccountSession {
  /** Exact origin recorded when the dedicated test session was issued. */
  origin: string;
  name: string;
  value: string;
}

export interface BrowserSignIn {
  /** Pin this independently of the URL supplied by the desktop app. */
  origin: string;
  handoffUrl: string;
  session: () => TestAccountSession | undefined | Promise<TestAccountSession | undefined>;
  /** Exact accessible name, including the expected test account. */
  approveButton: string;
  confirmationText: string;
  timeoutMs?: number;
}

function allows(origin: string, url: string) {
  const target = URL.parse(url);
  return (
    target !== null &&
    target.origin === origin &&
    !target.username &&
    !target.password &&
    (target.protocol === "https:" ||
      (target.hostname === "127.0.0.1" && target.protocol === "http:"))
  );
}

/** Approve a first-party desktop handoff. The caller must verify the desktop session. */
export async function approveBrowserSignIn(options: BrowserSignIn): Promise<void> {
  const { origin, handoffUrl, approveButton, confirmationText, timeoutMs = 15_000 } = options;
  if (!allows(origin, handoffUrl)) {
    throw new Error("Rejected a browser handoff outside the pinned sign-in origin.");
  }

  // Errors from a secret provider can include the credential or the handoff URL.
  const session = await Promise.resolve()
    .then(options.session)
    .catch(() => undefined);
  if (
    !session ||
    session.origin !== origin ||
    typeof session.name !== "string" ||
    typeof session.value !== "string" ||
    !/^[A-Za-z0-9_.-]+$/.test(session.name) ||
    // RFC 6265 cookie-octet excludes delimiters, whitespace and control characters.
    !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(session.value)
  ) {
    throw new AgentError(
      "AUTH_CREDENTIAL_UNAVAILABLE",
      "Provide a dedicated test account session for the pinned sign-in origin.",
      { blocked: true },
    );
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    context.setDefaultTimeout(timeoutMs);
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      try {
        if (!allows(origin, route.request().url())) return await route.abort();
        // Cookie jars ignore ports. Add the cookie only to a validated request
        // and never let the HTTP client forward it through a redirect.
        const response = await route.fetch({
          headers: { cookie: `${session.name}=${session.value}` },
          maxRedirects: 0,
          timeout: timeoutMs,
        });
        if (response.status() >= 300 && response.status() < 400) return await route.abort();
        await route.fulfill({ response });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    const response = await page.goto(handoffUrl);
    if (response?.status() === 401 || response?.status() === 403) {
      throw new AgentError(
        "AUTH_CREDENTIAL_UNAVAILABLE",
        "The test account session was rejected.",
        { blocked: true },
      );
    }
    if (!response?.ok()) throw new Error();
    await page.getByRole("button", { name: approveButton, exact: true }).click();
    await page.getByText(confirmationText, { exact: true }).waitFor();
  } catch (error) {
    if (error instanceof AgentError) throw error;
    // Playwright diagnostics may contain full URLs, page content or request headers.
    throw new Error("Browser sign-in failed. Check the approval page, account and confirmation.");
  } finally {
    await browser.close();
  }
}
