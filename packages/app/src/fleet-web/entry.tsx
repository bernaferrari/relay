import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowRight, KeyRound, ShieldCheck, WifiOff } from "lucide-react";
import { Button, buttonVariants } from "@relay/ui-react/components/button";
import { fleetSession, type FleetSession } from "@relay/client/fleet-web";
import { parseFleetSelection } from "../routes/fleet-summary";
import { Brand, Theme } from "./brand";
import "../styles/globals.css";

const Dashboard = lazy(() => import("./dashboard"));
function Landing({ session, error }: { session?: FleetSession; error?: string }) {
  return (
    <main className="relative grid min-h-full place-items-center overflow-y-auto bg-muted/40 px-5 py-20">
      <div className="absolute top-4 right-5">
        <Theme />
      </div>
      <section
        className="w-full max-w-md rounded-2xl border bg-card p-6 shadow-sm sm:p-9"
        aria-label="Fleet sign in"
      >
        <Brand />
        <h1 className="mt-8 text-2xl font-semibold tracking-tight">
          {error === "network"
            ? "Can’t reach Fleet"
            : session
              ? "Sign in to Fleet"
              : "Opening Fleet…"}
        </h1>
        {session && (
          <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
            Use your work account to open{" "}
            <strong className="font-medium text-foreground wrap-anywhere">
              {session.workspace}
            </strong>
            .
          </p>
        )}
        {error && (
          <p role="alert" className="mt-5 rounded-lg bg-muted p-3 text-sm leading-5">
            {error === "network"
              ? "Check your connection to the Relay server and try again."
              : error === "denied"
                ? "Your account has no access to this workspace. Ask your administrator to check your team membership."
                : error === "expired"
                  ? "Your session ended. Sign in again to continue."
                  : "Sign-in couldn’t finish. Start again or choose a different account."}
          </p>
        )}
        {error === "network" && (
          <Button className="mt-5 min-h-11 w-full" onClick={() => location.reload()}>
            <WifiOff aria-hidden="true" />
            Try again
          </Button>
        )}
        {session && (
          <div className="mt-6 grid gap-3">
            {session.providers.map((p, i) => (
              <a
                key={p.id}
                className={buttonVariants({
                  variant: i ? "outline" : "default",
                  className:
                    "h-auto min-h-12 w-full justify-start whitespace-normal py-3 text-left",
                })}
                href={"/auth/login/" + p.id}
              >
                <KeyRound aria-hidden="true" />
                <span className="min-w-0 flex-1 px-1 wrap-anywhere">Continue with {p.label}</span>
                <ArrowRight aria-hidden="true" />
              </a>
            ))}
            <div className="mt-3 flex items-center gap-2 border-t pt-5 text-xs text-muted-foreground">
              <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
              Access is managed by your organization.
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

// Only restore validated search fields on this origin after sign-in.
function fleetLocation(raw: string) {
  const selection = parseFleetSelection(Object.fromEntries(new URLSearchParams(raw)));
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(selection)) if (value) params.set(key, value);
  return "/fleet" + (params.size ? "?" + params : "");
}
function saveLocation() {
  if (location.pathname !== "/fleet") return;
  try {
    sessionStorage.setItem(
      "relay-fleet-destination",
      new URL(fleetLocation(location.search), location.origin).search,
    );
  } catch {
    /* Storage is optional. */
  }
}
function restoreLocation() {
  let saved = "";
  try {
    saved = sessionStorage.getItem("relay-fleet-destination") ?? "";
    sessionStorage.removeItem("relay-fleet-destination");
  } catch {
    /* Storage is optional. */
  }
  return fleetLocation(location.search && location.pathname === "/fleet" ? location.search : saved);
}

function App() {
  const [session, setSession] = useState<FleetSession>();
  const [error, setError] = useState<string>();
  const expire = useCallback(() => {
    saveLocation();
    location.replace("/?error=expired");
  }, []);
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const denied = query.get("error");
    if (denied) setError(denied);
    void fleetSession()
      .then((current) => {
        if (current.user) {
          history.replaceState(null, "", restoreLocation());
        } else {
          saveLocation();
          history.replaceState(null, "", "/");
        }
        setSession(current);
      })
      .catch(() => setError("network"));
  }, []);
  useEffect(() => {
    if (session?.expiresInMs === undefined) return;
    const timer = setTimeout(expire, session.expiresInMs);
    const wake = (e: PageTransitionEvent) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("pageshow", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", wake);
    };
  }, [session, expire]);
  return session?.user ? (
    <Suspense fallback={<Landing />}>
      <Dashboard session={session} expire={expire} />
    </Suspense>
  ) : (
    <Landing session={session} error={error} />
  );
}
createRoot(document.getElementById("root")!).render(<App />);
