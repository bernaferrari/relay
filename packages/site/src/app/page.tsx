import Link from "next/link";
import { ArrowRight, CodeXml, MousePointerClick, Plus, ScanEye, Terminal } from "lucide-react";
import { buttonVariants } from "@relay/ui-react/components/button";
import { SiteHeader } from "@/components/site-header";
import { ProductShowcase } from "@/components/product-showcase";
import { SiteFooter } from "@/components/site-footer";
import { AgentConsole } from "@/components/agent-console";
import { CopyExampleCommand } from "@/components/site-controls";
import { startCommands } from "@/lib/site";

const container = "mx-auto w-full max-w-page px-5 sm:px-8";
const eyebrow = "font-mono text-eyebrow font-medium uppercase";
const h2 = "font-display text-headline font-semibold sm:text-headline-wide";
const lede = "text-lede leading-relaxed text-muted-foreground";
const textLink =
  "group inline-flex min-h-11 items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline";
const inkButton =
  "h-12 rounded-full bg-ink px-3 text-sm sm:px-6 sm:text-quiet text-ink-foreground hover:bg-ink/85 dark:bg-ink-foreground dark:text-ink dark:hover:bg-ink-foreground/90";
const quietButton = "h-12 rounded-full bg-card px-3 text-sm sm:px-5 sm:text-quiet";

const faqs = [
  {
    question: "Do I need a model key?",
    answer: (
      <>
        Recorded actions and visible-text checks work without a key. Add a model key to draft a test
        from a description or ask a model to interpret a screen.{" "}
        <Link href="/docs/getting-started/installation">The setup guide</Link> explains both paths.
      </>
    ),
  },
  {
    question: "Can I test a real phone or tablet?",
    answer: (
      <>
        Yes. Relay supports browsers, Android devices and emulators, and iOS devices and simulators.
        Android needs adb. iOS needs a Mac with Xcode. Read the{" "}
        <Link href="/docs/devices/android">Android</Link> and{" "}
        <Link href="/docs/devices/ios">iOS</Link> guides for prerequisites and current limitations.
      </>
    ),
  },
  {
    question: "Where does my data go?",
    answer: (
      <>
        Tests, runs, and screenshots stay in your local workspace. Model-assisted actions send the
        input they need to the model provider you configure. You control optional evidence
        collection in <Link href="/docs/reference/evidence">Evidence & privacy</Link>.
      </>
    ),
  },
  {
    question: "Can I use my existing e2e tests?",
    answer: (
      <>
        Relay runs your e2e project across web, desktop, and mobile targets and collects screenshots
        for review. <Link href="/docs/agents/e2e">See the supported scope.</Link>
      </>
    ),
  },
  {
    question: "Is Relay free and open source?",
    answer: (
      <>
        Yes. Relay is MIT licensed and runs locally. Model providers may charge for model-assisted
        actions. <Link href="/docs/getting-started/first-test">Create your first test</Link> with
        the local example.
      </>
    ),
  },
];

const steps = [
  {
    icon: MousePointerClick,
    title: "Record a flow",
    text: "Use your site or phone as usual. Relay turns your clicks, taps, and typing into steps you can edit.",
    href: "/docs/workflows/recording",
  },
  {
    icon: CodeXml,
    title: "Replay the test",
    text: "Check for a specific outcome, like a booking confirmation. Replay the same actions locally without a model key.",
    href: "/docs/workflows/running",
  },
  {
    icon: ScanEye,
    title: "Inspect the result",
    text: "Open a step to see what appeared on screen. Compare the results before and after a fix.",
    href: "/docs/workflows/review",
  },
];

export default function HomePage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <section className="relative isolate overflow-clip">
          <div aria-hidden className="route-wash pointer-events-none absolute inset-0 -z-10" />
          <div className={`${container} pt-12 pb-14 text-center sm:pt-16 sm:pb-20`}>
            <h1 className="font-display text-landing font-semibold md:text-landing-wide">
              Test what your <span className="text-primary">agent ships.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-[58ch] text-base leading-relaxed text-balance text-muted-foreground sm:text-lede-wide">
              Record a test on web, Android, or iOS. Claude Code, Cursor, and Codex can replay it
              locally and show you where it failed.
            </p>
            <div className="mt-7 flex flex-wrap justify-center gap-2 sm:gap-3">
              <Link
                href="/docs/getting-started/first-test"
                className={buttonVariants({ className: inkButton })}
              >
                <span className="sm:hidden">Try Relay</span>
                <span className="hidden sm:inline">Run your first test</span> <ArrowRight />
              </Link>
              <Link
                href="/docs/agents/start"
                className={buttonVariants({ variant: "outline", className: quietButton })}
              >
                Connect an agent
              </Link>
            </div>
            <div id="story" className="relative mt-9 sm:mt-11">
              <svg
                aria-hidden
                className="pointer-events-none absolute top-[39%] left-1/2 -z-10 w-route -translate-x-1/2 -translate-y-1/2"
                viewBox="0 0 1500 480"
                fill="none"
              >
                <defs>
                  <linearGradient id="track">
                    <stop stopColor="var(--ribbon-blue)" />
                    <stop offset=".48" stopColor="var(--ribbon-violet)" />
                    <stop offset=".8" stopColor="var(--ribbon-pink)" />
                    <stop offset="1" stopColor="var(--ribbon-orange)" />
                  </linearGradient>
                </defs>
                {Array.from({ length: 22 }, (_, i) => (
                  <path
                    key={i}
                    d={`M-30 ${80 + i * 14} C 190 ${60 + i * 8}, 150 ${465 - i * 8}, 460 312 S 900 90, 1080 210 S 1320 ${-90 + i * 19}, 1530 ${100 + i * 12}`}
                    stroke="url(#track)"
                    strokeOpacity=".28"
                  />
                ))}
              </svg>
              <ProductShowcase />
            </div>
          </div>
        </section>
        <section id="loop" aria-label="How it works" className={`${container} pb-20 sm:pb-24`}>
          <div className="grid gap-9 border-t pt-10 md:grid-cols-3 md:gap-12">
            {steps.map(({ icon: Icon, title, text, href }) => (
              <Link key={href} href={href} className="group">
                <Icon className="size-6 text-primary" strokeWidth={1.7} aria-hidden />
                <h2 className="mt-4 flex items-center gap-2 font-display text-2xl font-semibold tracking-display">
                  {title}
                  <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary" />
                </h2>
                <p className="mt-2 max-w-sm text-quiet leading-relaxed text-muted-foreground">
                  {text}
                </p>
              </Link>
            ))}
          </div>
        </section>
        <section id="agents" className="bg-ink text-ink-foreground">
          <div
            className={`${container} grid items-center gap-10 py-16 sm:py-24 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16`}
          >
            <div>
              <p className={`${eyebrow} text-ribbon-orange`}>CLI and MCP</p>
              <h2 className={`${h2} mt-4`}>One test for you and your agent.</h2>
              <p className="mt-5 max-w-lg text-lede leading-relaxed text-white/75">
                Run a saved test from your editor. Your agent can inspect the failing step and
                repeat the test after a fix. Open the same report in Relay to review the
                screenshots.
              </p>
              <div className="mt-6 flex flex-wrap gap-x-6">
                <Link href="/docs/agents/mcp" className={textLink}>
                  Set up MCP <ArrowRight className="size-4" />
                </Link>
                <Link href="/docs/agents/cli" className={textLink}>
                  Explore the CLI <ArrowRight className="size-4" />
                </Link>
              </div>
            </div>
            <AgentConsole />
          </div>
        </section>
        <section
          id="start"
          className={`${container} grid items-center gap-10 py-16 sm:py-24 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16`}
        >
          <div>
            <p className={`${eyebrow} text-primary`}>Local setup</p>
            <h2 className={`${h2} mt-4`}>Try the train booking.</h2>
            <p className={`${lede} mt-5 max-w-lg`}>
              Install Git, Node.js 24+, pnpm 12, and Chrome, Chromium, or Edge. Start Relay, then
              follow the guide to run the sample site in a second terminal.
            </p>
            <Link
              href="/docs/getting-started/first-test"
              className={`${textLink} mt-4 text-primary`}
            >
              Follow the walkthrough <ArrowRight className="size-4" />
            </Link>
          </div>
          <div className="min-w-0 rounded-2xl border bg-card shadow-sm">
            <div className="flex items-center justify-between border-b py-1 ps-5 pe-2">
              <span className="inline-flex items-center gap-2 text-sm font-medium">
                <Terminal className="size-4" />
                Terminal
              </span>
              <CopyExampleCommand text={startCommands.join("\n")} />
            </div>
            <pre className="p-5 font-mono text-step leading-7 whitespace-pre-wrap break-words">
              <code>{startCommands.join("\n")}</code>
            </pre>
          </div>
        </section>
        <FaqSection />
      </main>
      <SiteFooter />
    </>
  );
}
function FaqSection() {
  return (
    <section
      className={`${container} grid gap-10 border-t py-16 sm:py-24 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]`}
    >
      <div className="lg:sticky lg:top-28 lg:self-start">
        <h2 className={h2}>Common questions</h2>
        <p className={`${lede} mt-5 max-w-sm`}>
          Relay is open source and runs on your machine. You can record your first test without an
          account.
        </p>
        <Link href="/docs/getting-started/installation" className={`${textLink} mt-4`}>
          Installation guide{" "}
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>
      <div className="border-t">
        {faqs.map(({ question, answer }) => (
          <details key={question} className="group border-b">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 py-5 text-lede font-medium tracking-tight [&::-webkit-details-marker]:hidden">
              {question}
              <span className="grid size-8 shrink-0 place-items-center rounded-full border text-muted-foreground transition-transform duration-200 group-open:rotate-45">
                <Plus className="size-4" />
              </span>
            </summary>
            <p className="max-w-[62ch] pb-6 text-quiet leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4">
              {answer}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
