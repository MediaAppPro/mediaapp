// The unread count in the shell (#92, decision 3): asked for every 60
// seconds and when the tab is shown again or regains focus. There is no
// long-lived connection. Nothing is asked for while no one shows the count.
import { useSyncExternalStore } from "react";

/** How often the count is asked for while the tab is shown. */
export const UNREAD_EVERY_MS = 60_000;

/** The most the count shows before "99+". */
const SHOWN_MAX = 99;

/** The count as the shell shows it: nothing at 0, "99+" above 99. */
export function countLabel(count: number | null): string {
  if (count === null || count <= 0) return "";
  return count > SHOWN_MAX ? `${SHOWN_MAX}+` : String(count);
}

/** What the count listens to for focus and for the tab being shown. */
interface EventSource {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface UnreadCountOptions {
  /** Asks the server for the count. */
  load: () => Promise<number>;
  /** The page's window, for `focus`. */
  window?: EventSource;
  /** The page's document, for `visibilitychange`. */
  document?: EventSource & { visibilityState?: string };
  every?: number;
  timers?: {
    setInterval: (run: () => void, ms: number) => unknown;
    clearInterval: (handle: never) => void;
  };
}

/** The unread count, shared by every place in the shell that shows it. */
export interface UnreadCount {
  /** The last count, or null before the first answer. */
  get(): number | null;
  /** Starts asking with the first listener and stops after the last. */
  subscribe(listener: () => void): () => void;
  /** Asks again now, as after marking notifications read. */
  refresh(): Promise<void>;
}

const browserWindow = (): EventSource | undefined =>
  typeof window === "undefined" ? undefined : window;
const browserDocument = (): UnreadCountOptions["document"] =>
  typeof document === "undefined" ? undefined : document;

export function createUnreadCount(options: UnreadCountOptions): UnreadCount {
  const every = options.every ?? UNREAD_EVERY_MS;
  const timers = options.timers ?? globalThis;
  const listeners = new Set<() => void>();
  let count: number | null = null;
  let asking: Promise<void> | null = null;
  // Asked again while a question was out: its answer may be older than
  // the change that made the caller ask.
  let again = false;
  let stop: (() => void) | null = null;

  const ask = (): Promise<void> => {
    if (asking) {
      again = true;
      return asking;
    }
    asking = options
      .load()
      .then(
        (next) => {
          if (next === count) return;
          count = next;
          for (const listener of listeners) listener();
        },
        // A count that did not arrive keeps the last one.
        () => {},
      )
      .finally(() => {
        asking = null;
        if (again) {
          again = false;
          void ask();
        }
      });
    return asking;
  };

  const start = () => {
    const win = options.window ?? browserWindow();
    const doc = options.document ?? browserDocument();
    const hidden = () => doc?.visibilityState === "hidden";
    const onFocus = () => void ask();
    const onShown = () => {
      if (!hidden()) void ask();
    };
    win?.addEventListener("focus", onFocus);
    doc?.addEventListener("visibilitychange", onShown);
    const handle = timers.setInterval(onShown, every);
    void ask();
    return () => {
      win?.removeEventListener("focus", onFocus);
      doc?.removeEventListener("visibilitychange", onShown);
      timers.clearInterval(handle as never);
    };
  };

  return {
    get: () => count,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) stop = start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = null;
        }
      };
    },
    refresh: ask,
  };
}

const none = () => () => {};
const nothing = () => null;

/** The unread count, or null without a store or before its first answer. */
export function useUnreadCount(store: UnreadCount | undefined): number | null {
  return useSyncExternalStore(
    store ? store.subscribe : none,
    store ? store.get : nothing,
    store ? store.get : nothing,
  );
}
