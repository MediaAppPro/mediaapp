// The pages after the first of a list the server reads a page at a time: the
// items list and an item's history. They belong to the first page they
// follow; once that changes (other filters, the page read again), a page
// still on its way is dropped.
import { useEffect, useRef, useState } from "react";

/** The pages read after `of`, and where the next one starts. */
export interface MorePages<O, P> {
  of: O;
  pages: P[];
  cursor: string | null;
  loading: boolean;
}

export function morePagesOf<O, P>(
  of: O,
  cursor: string | null,
): MorePages<O, P> {
  return { of, pages: [], cursor, loading: false };
}

/**
 * The state once a page asked for after `origin` arrives. When the first
 * page is no longer `origin`, the page answers another question and the
 * state stays as it is.
 */
export function addPage<O, P>(
  current: MorePages<O, P>,
  origin: O,
  page: P,
  cursor: string | null,
): MorePages<O, P> {
  if (current.of !== origin) return current;
  return {
    ...current,
    pages: [...current.pages, page],
    cursor,
    loading: false,
  };
}

/** The state once a page asked for after `origin` fails. */
export function pageFailed<O, P>(
  current: MorePages<O, P>,
  origin: O,
): MorePages<O, P> {
  return current.of === origin ? { ...current, loading: false } : current;
}

/**
 * The pages after `of`, whose next page starts at `cursor`. `more` asks for
 * the next one; `onError` hears only of failures for the current `of`.
 */
export function useMorePages<O, P extends { nextCursor: string | null }>(
  of: O,
  cursor: string | null,
  load: (cursor: string) => Promise<P>,
  onError: (error: unknown) => void,
) {
  const [state, setState] = useState(() => morePagesOf<O, P>(of, cursor));
  let current = state;
  if (state.of !== of) {
    current = morePagesOf<O, P>(of, cursor);
    setState(current);
  }
  const latest = useRef(of);
  useEffect(() => {
    latest.current = of;
  });
  const more = () => {
    const origin = current.of;
    const next = current.cursor;
    if (next === null || current.loading) return;
    setState((now) => (now.of === origin ? { ...now, loading: true } : now));
    load(next).then(
      (page) => setState((now) => addPage(now, origin, page, page.nextCursor)),
      (error: unknown) => {
        setState((now) => pageFailed(now, origin));
        if (latest.current === origin) onError(error);
      },
    );
  };
  return {
    pages: current.pages,
    cursor: current.cursor,
    loading: current.loading,
    more,
  };
}
