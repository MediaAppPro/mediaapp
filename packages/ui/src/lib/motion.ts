import type { CSSProperties } from "react";

/**
 * How everything that opens above the page moves (menu, dialog, popover):
 * it fades and grows in slightly, and leaves faster than it came.
 */
export const overlayMotion =
  "ease-out data-open:animate-in data-open:duration-base data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:duration-fast data-closed:fade-out-0 data-closed:zoom-out-95";

/**
 * Added to `overlayMotion` for what opens next to its trigger: it also moves
 * in a little from the trigger's side.
 */
export const anchoredMotion =
  "origin-(--transform-origin) data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-start-2 data-[side=inline-start]:slide-in-from-end-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2";

/**
 * The surface of what floats above the page: the sheet colour, the rim, a
 * hairline and the lift shadow.
 */
export const overlaySurface =
  "bg-popover text-popover-foreground shadow-lift inset-shadow-rim ring-1 ring-border";

/**
 * The place of an element in a staggered page entrance: the style for the
 * `enter-rise`, `enter-pop` and `enter-draw` utilities. `step` and `delay`
 * are milliseconds; leave them out for the utility's own rhythm.
 */
export function enterStyle(
  index: number,
  rhythm: { step?: number; delay?: number } = {},
): CSSProperties {
  return {
    "--enter-index": index,
    ...(rhythm.step === undefined
      ? {}
      : { "--enter-step": `${rhythm.step}ms` }),
    ...(rhythm.delay === undefined
      ? {}
      : { "--enter-delay": `${rhythm.delay}ms` }),
  } as CSSProperties;
}
