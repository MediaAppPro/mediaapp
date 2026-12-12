import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cn } from "cn";

import { anchoredMotion, overlayMotion } from "../lib/motion.ts";
import { useSmallScreen } from "../lib/screen.ts";

/**
 * Shares one delay between the tooltips inside it: after the first has
 * opened, moving to a neighbour shows the next at once.
 */
function TooltipProvider({
  delay = 400,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider delay={delay} {...props} />;
}

/**
 * A visual label for a control that shows only an icon. It is for mouse and
 * keyboard users and does not open on touch, so the trigger still needs its
 * own `aria-label` with the same text. Below 1024px it never opens: small
 * screens have no tooltips (ui-direction-f-small-screens.md, section 3).
 */
function Tooltip({ disabled, ...props }: TooltipPrimitive.Root.Props) {
  const small = useSmallScreen();
  return <TooltipPrimitive.Root disabled={small || disabled} {...props} />;
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "top",
  sideOffset = 8,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "z-50 inline-fit max-inline-xs rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground data-instant:duration-0",
            overlayMotion,
            anchoredMotion,
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
