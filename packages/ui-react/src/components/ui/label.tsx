"use client";

import * as React from "react";
import { cn } from "cn";

function Label({
  variant,
  className,
  ...props
}: React.ComponentProps<"label"> & { variant?: "default" | "choice" }) {
  return (
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        variant === "choice" &&
          "rounded-xl border border-border p-3 hover:bg-muted/40 has-data-checked:border-primary/50 has-data-checked:bg-primary/5 has-data-disabled:cursor-default sm:p-4",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
