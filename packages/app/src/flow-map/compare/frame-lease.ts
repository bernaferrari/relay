import type { History } from "../history";

type Loader = NonNullable<History["loadFrame"]>;
type Resource = { users: number; url?: string; ready: Promise<string | undefined> };

// The timeline, inspector and expanded view often show one image. Only share
// within the same permission-scoped loader, and only while a view needs it.
const resources = new WeakMap<Loader, Map<string, Resource>>();

export function leaseFrame(load: Loader, source: string) {
  const entries = resources.get(load) ?? new Map<string, Resource>();
  resources.set(load, entries);
  let entry = entries.get(source);
  if (!entry) {
    const item: Resource = {
      users: 0,
      ready: Promise.resolve()
        .then(() => load(source))
        .then((blob) => {
          if (!item.users) return;
          item.url = URL.createObjectURL(blob);
          return item.url;
        })
        .catch((error: unknown) => {
          // A failed thumbnail must not prevent the detail view from retrying.
          if (entries.get(source) === item) entries.delete(source);
          throw error;
        }),
    };
    entry = item;
    entries.set(source, item);
  }
  entry.users++;
  return {
    ready: entry.ready,
    release() {
      if (--entry.users > 0) return;
      if (entries.get(source) === entry) entries.delete(source);
      if (entry.url) URL.revokeObjectURL(entry.url);
    },
  };
}
