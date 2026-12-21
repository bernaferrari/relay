import { relayTaskGuideCatalog, formatRelayTaskGuide } from "@relay/workflows/task-guides";
import { commandCatalog } from "./help.js";
import { tokenize } from "./cli-argv.js";
import { UsageError } from "./errors.js";
import { CliOutput, type OutputStreams } from "./output.js";

const examples = [
  {
    name: "checkout",
    summary: "Verify a checkout on the bundled train sample",
    steps: [
      "From the Relay checkout, run node examples/rail/server.mjs.",
      "In Relay, record http://127.0.0.1:4173, click Reserve seats, check Booking confirmed and save as Reserve train seats.",
      'relay run "Reserve train seats" --device browser --json',
      "Restart the sample with --sold-out and rerun. Inspect the failed Run with relay fix <runId>.",
    ],
  },
  {
    name: "login",
    summary: "Test login using a saved sign-in",
    steps: [
      "Use a test account saved as member in Relay. Replace the example URL. Description steps require a model.",
      'relay new "Sign in with the saved account member and check that Dashboard appears" --name Login --url https://example.test',
      "relay run Login --device browser --json",
    ],
  },
  {
    name: "repair",
    summary: "Investigate a failed test and verify a fix",
    steps: [
      "relay runs --json",
      "relay fix <runId> --json",
      "Inspect the screenshot and fix the app. Rerun the returned reproduce command. Leave screenshot approval to a human.",
    ],
  },
];
const local = [
  ["manifest", "List CLI commands, guides and examples"],
  ["search <words>", "Find commands and guides"],
  ["examples [name]", "Read a worked example"],
  ["guide [topic | --agent]", "Read an offline guide"],
  ["run <test> [--app <app>] [--device <target>]", "Run a saved test"],
  ["doctor", "Check local readiness"],
  ["inspect <runId>", "Read a run"],
  ["record <title>", "Record a test"],
  ["review", "Review screenshots"],
  ["export <runId> --out <dir>", "Export evidence"],
  ["connect [device]", "Connect to a device"],
  ["observe [device]", "Inspect a device"],
] as const;

export function runDiscovery(argv: readonly string[], streams: OutputStreams) {
  const tokens = tokenize(argv);
  const [verb, ...args] = tokens.positionals;
  const json = tokens.switches.has("--json");
  if (
    tokens.values.size ||
    [...tokens.switches].some((k) => !["--json", "--help", "-h"].includes(k))
  )
    throw new UsageError("Use --json for structured discovery.");
  const usage = "relay manifest | relay search <words> | relay examples [name]";
  if (tokens.switches.has("--help") || tokens.switches.has("-h")) {
    streams.stdout.write(usage + "\n");
    return 0;
  }
  const commands = [...local.map(([usage, summary]) => ({ usage, summary })), ...commandCatalog()];
  const records = [
    ...commands.map(({ usage, ...details }) => ({
      kind: "command",
      command: "relay " + usage,
      ...details,
    })),
    ...relayTaskGuideCatalog.map((g) => ({
      kind: "guide",
      command: "relay guide " + g.topic,
      summary: g.title + " — " + g.summary,
    })),
    ...examples.map((e) => ({
      kind: "example",
      command: "relay examples " + e.name,
      summary: e.summary,
    })),
  ];
  let result: unknown;
  let text: string;
  if (verb === "examples" && args.length === 1) {
    const example = examples.find((e) => e.name === args[0]);
    if (!example)
      throw new UsageError("Unknown example. Choose " + examples.map((e) => e.name).join(", "));
    result = example;
    text = [example.summary, ...example.steps].join("\n");
  } else {
    let entries = records;
    if (verb === "search" && args.join("").trim()) {
      const words = args.join(" ").toLowerCase().split(/\s+/u).filter(Boolean);
      const guides = new Map(
        relayTaskGuideCatalog.map((g) => ["relay guide " + g.topic, formatRelayTaskGuide(g)]),
      );
      const ranked = records.map((entry) => {
        const body = guides.get(entry.command) ?? "";
        const score = words.reduce(
          (n, w) =>
            n +
            (entry.command.toLowerCase().includes(w)
              ? 6
              : entry.summary.toLowerCase().includes(w)
                ? 3
                : body.toLowerCase().includes(w)
                  ? 1
                  : 0),
          0,
        );
        return { entry, score };
      });
      entries = ranked
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 15)
        .map(({ entry: { kind, command, summary } }) => ({ kind, command, summary }));
    } else if (args.length || verb === "search") throw new UsageError(usage);
    else if (verb === "examples") entries = records.filter((r) => r.kind === "example");
    result = { schemaVersion: 1, entries };
    text =
      entries.map((r) => r.command + "  " + r.summary).join("\n") ||
      "No matches. Try relay manifest.";
  }
  if (json) new CliOutput("json", false, streams).result("local." + verb, result);
  else streams.stdout.write(text + "\n");
  return 0;
}
