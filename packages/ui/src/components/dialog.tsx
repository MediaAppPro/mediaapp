import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "cn";

import { Button } from "./button.tsx";
import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { overlayMotion, overlaySurface } from "../lib/motion.ts";
import { useSheetMode } from "../lib/screen.ts";
import { UI_NAMESPACE } from "../messages.ts";
import {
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
} from "./sheet.tsx";

/*
 * Below 1024px a dialog opens as the bottom sheet. The root decides once
 * for all its parts, which take the sheet's parts in their place. The
 * sheet's props and events are the dialog's, with one more reason to close:
 * `swipe`, a drag down.
 */
const AsSheet = React.createContext(false);

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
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
        <DialogPrimitive.Root
          data-slot="dialog"
          {...props}
          onOpenChange={onOpenChange}
        />
      )}
    </AsSheet.Provider>
  );
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetTrigger {...(props as React.ComponentProps<typeof SheetTrigger>)} />
    );
  }
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetPortal {...(props as React.ComponentProps<typeof SheetPortal>)} />
    );
  }
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetClose {...(props as React.ComponentProps<typeof SheetClose>)} />
    );
  }
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  if (React.useContext(AsSheet)) {
    return (
      <SheetOverlay
        className={className}
        {...(props as React.ComponentProps<typeof SheetOverlay>)}
      />
    );
  }
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/20 ease-out supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:duration-base data-open:fade-in-0 data-closed:animate-out data-closed:duration-fast data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
}) {
  const { t } = useTranslation(UI_NAMESPACE);
  if (React.useContext(AsSheet)) {
    return (
      <SheetContent
        className={className as string}
        showCloseButton={showCloseButton}
        {...(props as React.ComponentProps<typeof SheetContent>)}
      >
        {children}
      </SheetContent>
    );
  }
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          "fixed inset-bs-1/2 start-1/2 z-50 grid inline-full max-inline-[calc(100%-2rem)] -translate-x-1/2 rtl:translate-x-1/2 -translate-y-1/2 gap-5 rounded-3xl p-6 text-sm outline-none sm:max-inline-md",
          overlaySurface,
          overlayMotion,
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute inset-bs-3 end-3"
                size="icon"
              />
            }
          >
            <XIcon />
            <span className="sr-only">{t("ui.dialog.close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  if (React.useContext(AsSheet)) {
    return <SheetHeader className={className} {...props} />;
  }
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 pe-12", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  const { t } = useTranslation(UI_NAMESPACE);
  if (React.useContext(AsSheet)) {
    return (
      <SheetFooter className={className} {...props}>
        {children}
        {showCloseButton && (
          <SheetClose render={<Button variant="secondary" />}>
            {t("ui.dialog.close")}
          </SheetClose>
        )}
      </SheetFooter>
    );
  }
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="secondary" />}>
          {t("ui.dialog.close")}
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  if (React.useContext(AsSheet)) {
    return <SheetTitle className={className} {...props} />;
  }
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  if (React.useContext(AsSheet)) {
    return <SheetDescription className={className} {...props} />;
  }
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
