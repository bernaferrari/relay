import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Expand, ImageOff, LoaderCircle, X } from "lucide-react";
import { leaseFrame } from "./compare/frame-lease";
import type { History } from "./history";

export const LoadFrame = createContext<History["loadFrame"]>(undefined);
type FrameProps = {
  source: string;
  label: string;
  onImage?: (image: HTMLImageElement | null) => void;
};

// Frames remain opaque run resources until they approach the viewport. A
// change of run must never show a previous frame as evidence for the new one.
export function Frame({
  source,
  label,
  compact = false,
  onImage,
}: FrameProps & { compact?: boolean }) {
  const load = useContext(LoadFrame);
  const host = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(!compact || typeof IntersectionObserver === "undefined");
  const [resource, setResource] = useState<{ source: string; load: typeof load; url?: string }>();
  const [retry, setRetry] = useState(0);
  const inline = source.startsWith("data:image/png;base64,");
  const active = resource?.source === source && load === resource.load ? resource : undefined;
  const problem = !!active && !active.url;
  const url = inline ? source : active?.url;
  useEffect(() => {
    if (near) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { rootMargin: "100px" },
    );
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => () => onImage?.(null), [onImage, source, load, retry]);
  useEffect(() => {
    if (!near || inline || problem) return;
    if (!load || !source.startsWith("relay-run-frame://")) {
      setResource({ source, load });
      return;
    }
    let cancelled = false;
    const lease = leaseFrame(load, source);
    lease.ready
      .then((url) => {
        if (!cancelled) setResource({ source, url, load });
      })
      .catch(() => {
        if (!cancelled) setResource({ source, load });
      });
    return () => {
      cancelled = true;
      lease.release();
    };
  }, [source, near, inline, load, retry, problem]);
  return (
    <span ref={host} data-slot="review-frame" data-compact={compact}>
      {problem ? (
        <>
          <ImageOff size={18} />
          <span>Capture unavailable</span>
          {!compact && (
            <button
              type="button"
              onClick={() => {
                setResource(undefined);
                setRetry(retry + 1);
              }}
            >
              Retry
            </button>
          )}
        </>
      ) : near && url ? (
        <img
          key={retry}
          src={url}
          alt={label}
          decoding="async"
          onLoad={(event) => onImage?.(event.currentTarget)}
          onError={() => {
            onImage?.(null);
            setResource({ source, load });
          }}
        />
      ) : (
        <LoaderCircle size={16} aria-label="Loading capture" />
      )}
    </span>
  );
}

export function Capture({
  source,
  label,
  children,
  onImage,
}: FrameProps & { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <figure data-slot="review-capture">
      <figcaption>{children}</figcaption>
      <Frame key={source} source={source} label={label} onImage={onImage} />
      <button
        type="button"
        aria-label={"Enlarge " + label}
        title="Enlarge capture"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <Expand />
      </button>
      <dialog
        ref={dialog}
        aria-label={label}
        onClose={() => setOpen(false)}
        onKeyDown={(e) => {
          e.stopPropagation();
        }}
      >
        {open && (
          <>
            <header>
              <span>{label}</span>
              <button
                type="button"
                aria-label="Close capture"
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </header>
            <Frame key={source} source={source} label={label} />
          </>
        )}
      </dialog>
    </figure>
  );
}
