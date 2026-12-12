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

/**
 * Whether an overlay's root shows as the bottom sheet. It follows the width
 * while the overlay is closed and keeps its choice while it is open, so a
 * tablet turned or a window resized across 1024px does not close what is
 * open or lose what was typed in it. Pass the root's props; use the
 * returned `onOpenChange` in their place.
 */
export function useSheetMode<Details extends { isCanceled: boolean }>(props: {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean, details: Details) => void) | undefined;
}): [
  asSheet: boolean,
  onOpenChange: (open: boolean, details: Details) => void,
] {
  const small = useSmallScreen();
  const [own, setOwn] = React.useState(props.defaultOpen ?? false);
  const open = props.open ?? own;
  const [kept, setKept] = React.useState(small);
  if (!open && kept !== small) setKept(small);
  return [
    open ? kept : small,
    (next, details) => {
      props.onOpenChange?.(next, details);
      if (!details.isCanceled) setOwn(next);
    },
  ];
}
