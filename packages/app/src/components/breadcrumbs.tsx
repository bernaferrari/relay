import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";

export type BreadcrumbItem =
  | {
      label: string;
      to: "/apps" | "/environments" | "/runs" | "/devices";
    }
  | { label: string; to: "/tests"; search?: { app?: string; view?: "plans" } }
  | { label: string; to: "/tests/$testId"; params: { testId: string }; search?: { app?: string } }
  | { label: string };

/**
 * One way back everywhere: "‹ Parent". The page title already names where you
 * are, so a trail ending in the current page only repeats it.
 */
export function Breadcrumbs({ items }: { items: readonly BreadcrumbItem[] }) {
  const parent = [...items].reverse().find((item) => "to" in item);
  if (!parent || !("to" in parent)) return null;
  const className =
    "-ml-1 inline-flex items-center gap-1 text-sm leading-5 text-muted-foreground hover:text-foreground";
  const content = (
    <>
      <ChevronLeft className="size-4" aria-hidden="true" />
      {parent.label}
    </>
  );
  return (
    <nav data-slot="breadcrumbs" aria-label="Breadcrumb">
      {parent.to === "/tests/$testId" ? (
        <Link className={className} to={parent.to} params={parent.params} search={parent.search}>
          {content}
        </Link>
      ) : (
        <Link
          className={className}
          to={parent.to}
          search={"search" in parent ? parent.search : undefined}
        >
          {content}
        </Link>
      )}
    </nav>
  );
}
