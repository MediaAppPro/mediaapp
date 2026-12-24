// Whether the server runs another build than this page (#49). The page keeps
// the id it was built with; the server's arrives in answers the app asks for
// anyway, the bootstrap response and the unread count. When they differ the
// shell offers to update, and only a press reloads the page.
import { useSyncExternalStore } from "react";
import { type Store, read, write } from "./preferences.ts";

/**
 * Where a tab keeps the server build it last reloaded for. Per tab: another
 * tab may still show the older app and needs its own reload.
 */
export const UPDATE_KEY = "mediaapp.update";

export interface Updates {
  /** The server's build in the latest answer; none in development. */
  saw(server: string | undefined): void;
  /** Whether to offer the update. */
  offered(): boolean;
  /** Reloads the page to load the newer app. */
  apply(): void;
  subscribe(listener: () => void): () => void;
}

export function createUpdates(options: {
  /** The id this page was built with; none in development. */
  build: string | undefined;
  /** The tab's own storage. */
  store: Store | undefined;
  reload: () => void;
}): Updates {
  const { build, store, reload } = options;
  const listeners = new Set<() => void>();
  // This tab was reloaded for that build already. If the page is still not
  // that build, another reload would not help: it is not offered again.
  const tried = read(store, UPDATE_KEY);
  let server: string | undefined;
  const offered = () =>
    build !== undefined &&
    server !== undefined &&
    server !== build &&
    server !== tried;
  return {
    saw(next) {
      const before = offered();
      server = next;
      if (offered() === before) return;
      for (const listener of listeners) listener();
    },
    offered,
    apply() {
      write(store, UPDATE_KEY, server ?? null);
      reload();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const none = () => () => {};
const no = () => false;

/** What the update button does, or null while there is nothing to load. */
export function useUpdate(updates: Updates | undefined): (() => void) | null {
  const offered = useSyncExternalStore(
    updates ? updates.subscribe : none,
    updates ? updates.offered : no,
    updates ? updates.offered : no,
  );
  return updates && offered ? updates.apply : null;
}
