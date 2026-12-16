import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@relay/ui-react/components/button";
import { RelayBrand } from "./relay-brand";
import { GitHubMark } from "./github-mark";
import { ThemeToggle } from "./site-controls";
import { repositoryUrl } from "@/lib/site";

const navLink =
  "h-11 items-center rounded-md px-2 sm:px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-16 max-w-page items-center justify-between gap-2 px-4 sm:h-18 sm:px-8">
        <Link href="/" aria-label="Relay home" className="flex rounded-md">
          <RelayBrand />
        </Link>
        <nav aria-label="Main navigation" className="flex items-center gap-1">
          <a href="/#loop" className={`${navLink} hidden md:inline-flex`}>
            How it works
          </a>
          <a href="/#agents" className={`${navLink} hidden md:inline-flex`}>
            Agents
          </a>
          <Link href="/docs" className={`${navLink} inline-flex`}>
            Docs
          </Link>
          <a
            href={repositoryUrl}
            className={`${navLink} hidden gap-2 min-[400px]:inline-flex`}
            aria-label="Relay on GitHub"
          >
            <GitHubMark />
            <span className="hidden sm:inline">GitHub</span>
          </a>
          <ThemeToggle />
          <Link
            href="/docs/getting-started/first-test"
            className={buttonVariants({
              className:
                "ml-1 hidden min-[350px]:inline-flex h-10 rounded-full bg-ink px-3 sm:px-4 text-ink-foreground hover:bg-ink/85 dark:bg-ink-foreground dark:text-ink dark:hover:bg-ink-foreground/90",
            })}
          >
            Get started <ArrowRight className="hidden size-3.5 sm:block" />
          </Link>
        </nav>
      </div>
    </header>
  );
}
