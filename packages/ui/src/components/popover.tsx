import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

import {
  anchoredMotion,
  overlayMotion,
  overlaySurface,
} from "../lib/motion.ts";
import { useSheetMode } from "../lib/screen.ts";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "./sheet.tsx";

/*
 * Below 1024px a popover opens as the bottom sheet, with no close button of
 * its own: what it holds closes it, as a popover's would. The root decides
 * once for all its parts.
 */
const AsSheet = React.createContext(false);

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  const [small, onOpenChange] = useSheetMode(props);
  return (
    <AsSheet.Provider value={small}>
      {small ? (
        <Sheet
          {...(props as React.ComponentProps<typeof Sheet>)}
          onOpenChange={
            onOpenChange as React.ComponentProps<typeof Sheet>["onOpenChange"]
          }
        />
      ) : (
        <PopoverPrimitive.Root
          data-slot="popover"
          {...props}
          onOpenChange={onOpenChange}
        />
      )}
    </AsSheet.Provider>
  );
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetTrigger {...(props as React.ComponentProps<typeof SheetTrigger>)} />
    );
  }
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  anchor,
  side = "bottom",
  sideOffset = 8,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "anchor" | "side" | "sideOffset"
  >) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetContent
        showCloseButton={false}
        {...(props as React.ComponentProps<typeof SheetContent>)}
      />
    );
  }
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "z-50 flex inline-72 flex-col gap-2.5 rounded-2xl p-4 text-sm outline-none",
            overlaySurface,
            overlayMotion,
            anchoredMotion,
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  if (React.useContext(AsSheet)) {
    return <SheetTitle className={cn("text-base", className)} {...props} />;
  }
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-semibold", className)}
      {...props}
    />
  );
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  if (React.useContext(AsSheet)) {
    return <SheetDescription className={className} {...props} />;
  }
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
