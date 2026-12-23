import { mergeProps } from "@base-ui/react/merge-props";
import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import * as React from "react";
import { cn } from "cn";

import {
  anchoredMotion,
  overlayMotion,
  overlaySurface,
} from "../lib/motion.ts";
import { useSmallScreen } from "../lib/screen.ts";

/** What the trigger tells the card: it was pressed, or reached anew. */
const Press = React.createContext<(pressed: boolean) => void>(() => undefined);

/**
 * A small card that says more about a control than its label: it opens a
 * moment after the pointer rests on the trigger or the keyboard reaches it,
 * and stays while the pointer is on either. Pressing the trigger closes it.
 *
 * It is for sighted mouse and keyboard users and is not announced, so the
 * trigger still needs its own name. It never opens on touch, nor below
 * 1024px. For one word, use `Tooltip`.
 */
function HoverCard({
  disabled = false,
  children,
}: {
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const small = useSmallScreen();
  const off = small || disabled;
  const [open, setOpen] = React.useState(false);
  // It does not come back by itself once it may open again.
  if (off && open) setOpen(false);
  const pressed = React.useRef(false);
  // What the press opened gives the focus back when it closes; until then the
  // press still counts, so the card does not open for that focus.
  React.useEffect(() => {
    if (disabled) pressed.current = true;
  }, [disabled]);
  const press = React.useCallback(
    (now: boolean) => {
      if (!now && disabled) return;
      pressed.current = now;
      if (now) setOpen(false);
    },
    [disabled],
  );
  return (
    <Press.Provider value={press}>
      <PreviewCardPrimitive.Root
        open={open && !off}
        onOpenChange={(next) => setOpen(next && !off && !pressed.current)}
      >
        {children}
      </PreviewCardPrimitive.Root>
    </Press.Provider>
  );
}

/**
 * The control the card is about, given as `render`. The card is closed and
 * faded out before a neighbour's opens, so two never show at once.
 */
function HoverCardTrigger({
  delay = 300,
  closeDelay = 100,
  ...props
}: PreviewCardPrimitive.Trigger.Props) {
  const press = React.useContext(Press);
  return (
    <PreviewCardPrimitive.Trigger
      data-slot="hover-card-trigger"
      delay={delay}
      closeDelay={closeDelay}
      {...mergeProps<"a">(
        {
          onClick: () => press(true),
          onPointerEnter: () => press(false),
          onBlur: () => press(false),
        },
        props as React.ComponentProps<"a">,
      )}
    />
  );
}

function HoverCardContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 8,
  ...props
}: PreviewCardPrimitive.Popup.Props &
  Pick<
    PreviewCardPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <PreviewCardPrimitive.Portal>
      <PreviewCardPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PreviewCardPrimitive.Popup
          data-slot="hover-card-content"
          className={cn(
            "max-inline-72 rounded-2xl p-3 text-sm outline-none",
            overlaySurface,
            overlayMotion,
            anchoredMotion,
            className,
          )}
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardContent, HoverCardTrigger };
