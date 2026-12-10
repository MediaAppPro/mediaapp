/*
 * The look shared by tabs and segmented controls: a well-coloured pill
 * track, equal segments, and one sheet-coloured indicator that slides to the
 * active segment.
 */
export const segmentTrack =
  "relative isolate inline-grid inline-fit auto-cols-fr grid-flow-col rounded-full bg-muted p-0.75 data-[orientation=vertical]:grid-flow-row";

export const segmentItem =
  "relative inline-flex min-block-9.5 cursor-pointer items-center justify-center gap-2 rounded-full px-4.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-base ease-out select-none hover:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='block-'])]:block-4.5 [&_svg:not([class*='block-'])]:inline-4.5";

export const segmentIndicator =
  "rounded-full bg-card shadow-thumb inset-shadow-rim";
