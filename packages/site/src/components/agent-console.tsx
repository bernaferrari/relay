"use client";

import { useState } from "react";
import { CopyExampleCommand } from "./site-controls";

const examples = [
  {
    label: "CLI",
    note: "After saving the sample test, run it from the Relay folder.",
    command: 'pnpm relay run "Reserve train seats" --device browser',
    result: ["Click “Reserve seats”", "Check “Booking confirmed” is on screen"],
  },
  {
    label: "MCP",
    note: "For Claude Code with the default local service, run these commands from the Relay folder.",
    command: [
      "pnpm --filter @relay/mcp build",
      "claude mcp add relay -- node \\",
      '  "$PWD/packages/mcp/dist/relay-mcp.js" \\',
      "  --server http://127.0.0.1:8787 \\",
      "  --credential-source none --profile qa",
    ].join("\n"),
  },
];

export function AgentConsole() {
  const [tab, setTab] = useState(0);
  const example = examples[tab]!;
  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-white/15 bg-white/[0.035] shadow-xl">
      <div className="flex items-center justify-between border-b border-white/10 py-1.5 ps-2 pe-1">
        <div role="group" aria-label="Interface" className="flex gap-1">
          {examples.map(({ label }, index) => (
            <button
              key={label}
              type="button"
              aria-pressed={tab === index}
              onClick={() => setTab(index)}
              className="h-11 cursor-pointer rounded-lg px-4 font-mono text-sm text-white/70 transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-ribbon-orange aria-pressed:bg-white/10 aria-pressed:text-white"
            >
              {label}
            </button>
          ))}
        </div>
        <span className="[&_button]:text-white/75 [&_button:hover]:bg-white/10 [&_button:hover]:text-white">
          <CopyExampleCommand key={example.label} text={example.command} />
        </span>
      </div>
      <div className="min-h-64 p-5 text-sm sm:p-6">
        <p className="mb-5 leading-relaxed text-white/75">{example.note}</p>
        <pre className="font-mono text-step leading-6 break-words whitespace-pre-wrap text-white">
          <code>{example.command}</code>
        </pre>
        {example.result && (
          <div className="mt-5 border-t border-white/10 pt-4">
            <p className="mb-2 text-xs text-white/65">Example output</p>
            <div className="font-mono text-xs leading-5 text-terminal-success">
              <p>✓ PASSED Reserve train seats</p>
              <ol className="mt-3 space-y-1">
                {example.result.map((step, index) => (
                  <li key={step} className="flex items-baseline gap-3">
                    <span>{index + 1}</span>
                    <span>{step}</span>
                    <span className="ml-auto">passed</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
