import * as React from "react";
import { cn } from "cn";

/**
 * A small tile for one icon, or round for a person's initial. A workflow
 * stage shows as the icon's colour (`text-stage-review`), never as a fill.
 */
function IconChip({
  className,
  round = false,
  ...props
}: React.ComponentProps<"span"> & { round?: boolean }) {
  return (
    <span
      data-slot="icon-chip"
      className={cn(
        "inline-flex block-9 inline-9 shrink-0 items-center justify-center bg-card text-sm font-semibold inset-shadow-rim in-data-highlight:bg-white/22 in-data-highlight:inset-shadow-none [&_svg]:shrink-0 [&_svg:not([class*='block-'])]:block-4.5 [&_svg:not([class*='block-'])]:inline-4.5",
        round ? "rounded-full" : "rounded-md",
        className,
      )}
      {...props}
    />
  );
}

export { IconChip };
