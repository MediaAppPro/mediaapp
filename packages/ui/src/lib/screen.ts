import * as React from "react";

/**
 * Below this width the app uses its small-screen layout: the bottom bar,
 * and bottom sheets in place of menus, popovers and dialogs
 * (ui-direction-f-small-screens.md, section 1). The same edge as Tailwind's
 * `lg`, so a `max-lg:` class and this hook always agree.
 */
export const SMALL_SCREEN = "(width < 64rem)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(SMALL_SCREEN);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isSmall(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(SMALL_SCREEN).matches;
}

/**
 * Whether the viewport is narrower than 1024px. It follows the width only,
 * never the device or touch, and changes as the window is resized. Without
 * a window (rendering to a string) it is the large layout.
 */
export function useSmallScreen(): boolean {
  return React.useSyncExternalStore(subscribe, isSmall, () => false);
}
