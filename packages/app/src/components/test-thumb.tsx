/** @jsxImportSource react */
import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

/** The last screen a Test reached, 40px tall; loads when scrolled into view. */
export function TestThumb({ uri }: { uri?: string }) {
  const { catalogService } = useRouteContext({ from: "__root__" });
  const box = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const image = useQuery({
    queryKey: ["test-thumb", uri],
    queryFn: () => catalogService.getTestThumbnail!(uri!),
    enabled: Boolean(uri && visible && catalogService.getTestThumbnail),
    staleTime: Infinity,
    retry: false,
  });
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!image.data) return setUrl(undefined);
    const next = URL.createObjectURL(image.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image.data]);
  return (
    <span
      ref={box}
      aria-hidden="true"
      data-slot="test-thumb"
      className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-muted/40 ring-1 ring-inset ring-border/60"
    >
      {/* A missing screen is normal for unrun drafts: keep the slot quiet. */}
      {url ? <img src={url} alt="" className="size-full object-contain" /> : null}
    </span>
  );
}
