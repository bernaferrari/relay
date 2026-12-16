"use client";

import Image from "next/image";
import { CircleCheck, CircleX, Expand, MousePointerClick } from "lucide-react";
import { useState } from "react";

const views = [
  {
    image: "review",
    label: "Recording",
    icon: MousePointerClick,
    color: "text-primary",
    caption: "The test clicks “Reserve seats” and checks for “Booking confirmed.”",
    alt: "Two recorded steps and the click location on the Zurich to Milan ticket",
  },
  {
    image: "failed",
    label: "Failed run",
    icon: CircleX,
    color: "text-destructive",
    caption: "The click worked, but the train sold out. The confirmation never appeared.",
    alt: "Failed run with a sold-out ticket and a missing confirmation screenshot",
  },
  {
    image: "screenshots",
    label: "Passed run",
    icon: CircleCheck,
    color: "text-success-foreground",
    caption: "Seats are available again. The same test passes with two screenshots to review.",
    alt: "Passing run showing Booking confirmed on the ticket and both screenshots",
  },
];

export function ProductShowcase() {
  const [active, setActive] = useState(0);
  const current = views[active]!;
  return (
    <figure id="workspace" className="relative mx-auto max-w-235">
      <div
        role="group"
        aria-label="Explore a sample test"
        className="mb-4 flex justify-center gap-1 sm:gap-3"
      >
        {views.map(({ label, icon: Icon, color }, index) => (
          <button
            key={label}
            type="button"
            aria-pressed={active === index}
            onClick={() => setActive(index)}
            className="flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-transparent px-2 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm sm:gap-2 sm:px-4 sm:text-sm"
          >
            <Icon aria-hidden className={`hidden size-4 min-[360px]:block ${color}`} />
            {label}
          </button>
        ))}
      </div>
      <div className="relative rounded-2xl border border-white/60 bg-white/50 p-1.5 shadow-showcase ring-1 ring-black/5 sm:rounded-3xl sm:p-2.5 dark:border-white/10 dark:bg-white/10">
        {["", "-dark"].map((suffix) => {
          const src = `/images/rail-${current.image}${suffix}.webp`;
          return (
            <a
              key={suffix}
              className={`group relative aspect-[113/73] cursor-zoom-in overflow-hidden rounded-xl bg-sidebar ring-1 dark:bg-ink ring-black/10 sm:rounded-2xl ${suffix ? "hidden dark:block" : "block dark:hidden"}`}
              href={src}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open full-size screenshot in a new tab. ${current.alt}`}
            >
              <Image src={src} alt={current.alt} fill loading="lazy" className="object-contain" />
              <span className="absolute bottom-2 left-2 rounded-lg border bg-card/95 p-2 shadow-sm transition-colors group-hover:text-primary sm:bottom-4 sm:left-4">
                <Expand aria-hidden className="size-4" />
              </span>
            </a>
          );
        })}
      </div>
      <figcaption
        className="mt-5 flex min-h-12 items-start text-balance justify-center gap-2 px-2 text-center text-sm leading-relaxed text-muted-foreground sm:min-h-6"
        aria-live="polite"
      >
        {current.caption}
      </figcaption>
    </figure>
  );
}
