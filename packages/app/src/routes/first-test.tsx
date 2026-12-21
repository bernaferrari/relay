import type { Platform } from "../platform/types";
import { useState } from "react";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Smartphone, TrainFront } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { parseWebsiteAddress } from "./new-test-website";

export function FirstTest() {
  const { platform } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const localPorts = String(import.meta.env.VITE_RELAY_LOCAL_PORTS ?? "")
    .split(",")
    .filter((port) => /^\d{4}$/u.test(port) && port !== window.location.port);
  const demo = useRailDemo(platform);
  return (
    <section
      className="mx-auto my-10 grid w-full max-w-lg gap-5 px-2 sm:my-20"
      aria-labelledby="first-test-title"
    >
      <div className="grid gap-1">
        <h2 id="first-test-title" className="text-xl font-semibold tracking-tight">
          What would you like to test?
        </h2>
        <p className="text-sm text-muted-foreground">
          Record a flow, check the result and replay it after a change.
        </p>
      </div>
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const { address, issue } = parseWebsiteAddress(value);
          if (!address) return setError(issue ?? "Enter a website address.");
          void navigate({ to: "/tests/new", search: { site: address } });
        }}
      >
        <label className="text-sm font-medium" htmlFor="first-site">
          Website address
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="first-site"
            className="h-11 min-w-44 flex-1 text-base"
            autoComplete="url"
            inputMode="url"
            placeholder="localhost:3000"
            value={value}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "site-error" : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setError(undefined);
            }}
          />
          <Button type="submit" className="h-10">
            Continue <ArrowRight aria-hidden="true" />
          </Button>
        </div>
        {!value && localPorts.length ? (
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            Listening locally
            {localPorts.map((port) => (
              <Button
                key={port}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setValue("http://localhost:" + port);
                  setError(undefined);
                }}
              >
                localhost:{port}
              </Button>
            ))}
          </div>
        ) : null}
        {error ? (
          <p id="site-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </form>
      <Link
        className="flex w-fit items-center gap-2 rounded-sm text-sm hover:underline focus-visible:ring-2"
        to="/tests/new"
        search={{ targetKind: "device" }}
      >
        <Smartphone className="size-4" aria-hidden="true" /> Connect a phone
      </Link>
      {demo.data ? (
        <div className="flex flex-wrap items-center gap-4 border-t pt-5">
          <TrainFront className="size-5 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-44 flex-1 text-sm">
            <h3 className="font-medium">Try a train booking</h3>
            <p className="mt-1 text-muted-foreground">
              Choose Reserve seats, then check for “Booking confirmed”. No real purchases.
            </p>
          </div>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link to="/tests/new" search={{ site: demo.data, account: "" }} />}
          >
            Try sample
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function useRailDemo(platform: Pick<Platform, "getServerUrl">) {
  return useQuery({
    queryKey: ["first-test", "demo"],
    gcTime: 0,
    queryFn: async () => {
      const base = new URL(await platform.getServerUrl(), window.location.href);
      if (
        !/^https?:$/u.test(base.protocol) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
      )
        return null;
      if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) return null;
      return base.href.replace(/\/+$/, "") + "/demo/rail";
    },
    retry: false,
  });
}
