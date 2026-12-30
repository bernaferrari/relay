import { lazy, Suspense, type ComponentProps } from "react";
import { DialogTitle, DialogDescription } from "@relay/ui-react/components/dialog";

const LazyMap = lazy(() => import("./project-map"));

export function ProjectMap(props: ComponentProps<typeof LazyMap>) {
  return (
    <>
      <DialogTitle className="sr-only">{props.project.name} test map</DialogTitle>
      <DialogDescription className="sr-only">
        Inspect test paths, actions and results from a project run.
      </DialogDescription>
      <Suspense
        fallback={
          <p role="status" className="p-6 text-muted-foreground">
            Opening map…
          </p>
        }
      >
        <LazyMap {...props} />
      </Suspense>
    </>
  );
}
