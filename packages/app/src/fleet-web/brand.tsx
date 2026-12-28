import { useState } from "react";
import { Moon, Sun } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import { applyColorScheme } from "../data/appearance-preference";
export function Brand() {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-lg font-semibold tracking-tight">
      <img src="/relay-icon.png" width={32} height={32} alt="" /> Relay
    </span>
  );
}

export function Theme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const value = dark ? "light" : "dark";
    applyColorScheme(value);
    setDark(!dark);
  };
  const Icon = dark ? Sun : Moon;
  const label = dark ? "Use light theme" : "Use dark theme";
  return (
    <Button
      className="size-11"
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
