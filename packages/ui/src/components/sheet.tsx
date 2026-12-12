import * as React from "react";
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { cn } from "cn";
import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "./button.tsx";
import { UI_NAMESPACE } from "../messages.ts";

/*
 * The bottom sheet of the small-screen layout
 * (ui-direction-f-small-screens.md, "Bottom sheet"). Below 1024px dialogs,
 * popovers and dropdown menus open as this sheet on their own; use it
 * directly for what is only ever a sheet, such as the bottom bar's "More".
 *
 * It slides up from the bottom and closes by its close button, a tap on the
 * scrim, Escape, or a drag down. Focus stays inside while it is open and
 * goes back to the button that opened it. A sheet never opens another sheet
 * on top of itself: it replaces its own content instead.
 */
function Sheet({ ...props }: DrawerPrimitive.Root.Props) {
  return <DrawerPrimitive.Root {...props} />;
}

function SheetTrigger({ ...props }: DrawerPrimitive.Trigger.Props) {
  return <DrawerPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: DrawerPrimitive.Close.Props) {
  return <DrawerPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: DrawerPrimitive.Portal.Props) {
  return <DrawerPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

/** The scrim. It fades as the sheet is dragged down. */
function SheetOverlay({ className, ...props }: DrawerPrimitive.Backdrop.Props) {
  return (
    <DrawerPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress,0))] transition-opacity duration-scrim ease-out data-ending-style:opacity-0 data-ending-style:duration-fast data-starting-style:opacity-0 data-swiping:duration-0",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The sheet itself: the grab handle, the content, and a close button at the
 * end of its first line. Its content scrolls once it reaches 90% of the
 * viewport's height. From 768px it is centred, at most 720px wide.
 */
function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DrawerPrimitive.Popup.Props & {
  showCloseButton?: boolean;
}) {
  const { t } = useTranslation(UI_NAMESPACE);
  return (
    <SheetPortal>
      <SheetOverlay />
      <DrawerPrimitive.Viewport className="fixed inset-0 z-50 flex items-end justify-center">
        <DrawerPrimitive.Popup
          data-slot="sheet-content"
          className={cn(
            "relative flex max-block-[90dvb] inline-full flex-col gap-3.5 overflow-y-auto overscroll-contain rounded-ss-3xl rounded-se-3xl bg-popover px-4 pbs-2.5 pbe-[calc(1.375rem+env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-lift inset-shadow-rim outline-none md:max-inline-180",
            // Up from the bottom, following the finger while it is dragged.
            "translate-y-(--drawer-swipe-movement-y) transition-[translate] duration-sheet ease-out data-ending-style:translate-y-full data-ending-style:duration-glide data-starting-style:translate-y-full data-swiping:duration-0 data-swiping:select-none",
            className,
          )}
          {...props}
        >
          <span
            aria-hidden="true"
            data-slot="sheet-handle"
            className="mx-auto block-1.25 inline-10 shrink-0 rounded-full bg-dot-off"
          />
          {/* A mouse drag starting here selects text and a press clicks;
              only the handle and the edges are dragged by mouse. Touch
              drags the sheet from anywhere. */}
          <DrawerPrimitive.Content className="contents">
            {children}
            {showCloseButton && (
              <DrawerPrimitive.Close
                data-slot="sheet-close"
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute inset-bs-2 end-2"
                  />
                }
              >
                <XIcon />
                <span className="sr-only">{t("ui.dialog.close")}</span>
              </DrawerPrimitive.Close>
            )}
          </DrawerPrimitive.Content>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1 pe-12", className)}
      {...props}
    />
  );
}

/** The actions, full width, the main one first. */
function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("flex flex-col-reverse gap-2", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: DrawerPrimitive.Title.Props) {
  return (
    <DrawerPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-lg font-semibold", className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: DrawerPrimitive.Description.Props) {
  return (
    <DrawerPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
};
