import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";
import { ChevronRightIcon, CheckIcon } from "lucide-react";

import {
  anchoredMotion,
  overlayMotion,
  overlaySurface,
} from "../lib/motion.ts";
import { useSheetMode } from "../lib/screen.ts";
import {
  MenuSheetCheckboxItem,
  MenuSheetContent,
  MenuSheetGroup,
  MenuSheetItem,
  MenuSheetLabel,
  MenuSheetRadioGroup,
  MenuSheetRadioItem,
  MenuSheetRoot,
  MenuSheetSeparator,
  MenuSheetSub,
  MenuSheetSubContent,
  MenuSheetSubTrigger,
  MenuSheetTrigger,
} from "./menu-sheet.tsx";
import {
  segmentHover,
  segmentIndicator,
  segmentItem,
  segmentTrack,
} from "./segment.ts";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "./segmented-control.tsx";
import { HoverIndicator, SlidingIndicator } from "./sliding-indicator.tsx";

/*
 * Below 1024px the menu opens as the bottom sheet (menu-sheet.tsx). The root
 * decides once for all its parts.
 */
const AsSheet = React.createContext(false);

/*
 * A menu row: 44px high, the block colour under the pointer or the keyboard.
 * The focus outline is drawn inside the row, so the menu's edge does not
 * clip it.
 */
const menuItem =
  "relative flex min-block-11 cursor-default items-center gap-2.5 rounded-lg px-3 text-sm -outline-offset-2 transition-colors duration-fast ease-out select-none data-highlighted:bg-block data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='block-'])]:block-4.5 [&_svg:not([class*='block-'])]:inline-4.5";

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  const [small, onOpenChange] = useSheetMode(props);
  return (
    <AsSheet.Provider value={small}>
      {small ? (
        <MenuSheetRoot {...props} onOpenChange={onOpenChange} />
      ) : (
        <MenuPrimitive.Root
          data-slot="dropdown-menu"
          {...props}
          onOpenChange={onOpenChange}
        />
      )}
    </AsSheet.Provider>
  );
}

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  if (React.useContext(AsSheet)) return <>{props.children}</>;
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  if (React.useContext(AsSheet)) return <MenuSheetTrigger {...props} />;
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  anchor,
  side = "bottom",
  sideOffset = 8,
  className,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "anchor" | "side" | "sideOffset"
  >) {
  if (React.useContext(AsSheet)) return <MenuSheetContent {...props} />;
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "z-50 max-block-(--available-height) inline-(--anchor-width) min-inline-40 overflow-x-hidden overflow-y-auto rounded-2xl p-1.5 outline-none data-closed:overflow-hidden",
            overlaySurface,
            overlayMotion,
            anchoredMotion,
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  if (React.useContext(AsSheet)) return <MenuSheetGroup {...props} />;
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  if (React.useContext(AsSheet)) {
    return <MenuSheetLabel className={className} {...props} />;
  }
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "px-3 py-2 text-xs font-medium text-muted-foreground data-inset:ps-10",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  if (React.useContext(AsSheet)) {
    return (
      <MenuSheetItem
        className={className}
        variant={variant}
        {...(inset === undefined ? {} : { inset })}
        {...props}
      />
    );
  }
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        menuItem,
        "group/dropdown-menu-item data-inset:ps-10 data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  if (React.useContext(AsSheet)) return <MenuSheetSub {...props} />;
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
}) {
  if (React.useContext(AsSheet)) {
    return (
      <MenuSheetSubTrigger
        className={className}
        {...(inset === undefined ? {} : { inset })}
        {...props}
      >
        {children}
      </MenuSheetSubTrigger>
    );
  }
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        menuItem,
        "data-inset:ps-10 data-popup-open:bg-block",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="rtl:rotate-180 ms-auto" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -6,
  side = "inline-end",
  sideOffset = 4,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  if (React.useContext(AsSheet)) return <MenuSheetSubContent {...props} />;
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      className={cn("inline-auto min-inline-32", className)}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
}) {
  if (React.useContext(AsSheet)) {
    return (
      <MenuSheetCheckboxItem
        className={className}
        {...(checked === undefined ? {} : { checked })}
        {...(inset === undefined ? {} : { inset })}
        {...props}
      >
        {children}
      </MenuSheetCheckboxItem>
    );
  }
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(menuItem, "pe-10 data-inset:ps-10", className)}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute end-3 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  if (React.useContext(AsSheet)) return <MenuSheetRadioGroup {...props} />;
  return (
    <MenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  );
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: MenuPrimitive.RadioItem.Props & {
  inset?: boolean;
}) {
  if (React.useContext(AsSheet)) {
    return (
      <MenuSheetRadioItem
        className={className}
        {...(inset === undefined ? {} : { inset })}
        {...props}
      >
        {children}
      </MenuSheetRadioItem>
    );
  }
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(menuItem, "pe-10 data-inset:ps-10", className)}
      {...props}
    >
      <span
        className="pointer-events-none absolute end-3 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

/**
 * A choice of one among a few, side by side in one row of a menu: a
 * segmented control whose segments are menu items, so the arrow keys reach
 * them from the rows above and below, and the ones along the row move
 * between them. It needs a label (`aria-label` or `aria-labelledby`).
 */
function DropdownMenuSegments({
  className,
  children,
  value,
  onValueChange,
  ...props
}: Omit<React.ComponentProps<"div">, "defaultValue" | "onChange" | "value"> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  const choose = (next: unknown) => onValueChange(next as string);
  if (React.useContext(AsSheet)) {
    return (
      <SegmentedControl
        className={className}
        value={value}
        onValueChange={choose}
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
      >
        {children}
      </SegmentedControl>
    );
  }
  return (
    <MenuPrimitive.RadioGroup
      data-slot="dropdown-menu-segments"
      className={cn(segmentTrack, className)}
      value={value}
      onValueChange={choose}
      onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            '[role="menuitemradio"]',
          ),
        ];
        const at = items.indexOf(event.target as HTMLElement);
        if (at === -1) return;
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const step = (event.key === "ArrowRight") === rtl ? -1 : 1;
        event.preventDefault();
        event.stopPropagation();
        items[at + step]?.focus();
      }}
      {...props}
    >
      {children}
      <HoverIndicator className={segmentHover} />
      <SlidingIndicator className={segmentIndicator} />
    </MenuPrimitive.RadioGroup>
  );
}

function DropdownMenuSegment({
  className,
  ...props
}: Omit<MenuPrimitive.RadioItem.Props, "className"> & { className?: string }) {
  if (React.useContext(AsSheet)) {
    const { value, children, lang } = props;
    return (
      <SegmentedControlItem
        value={value}
        lang={lang}
        className={className}
        aria-label={props["aria-label"]}
      >
        {children}
      </SegmentedControlItem>
    );
  }
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-segment"
      className={cn(
        segmentItem,
        "min-inline-11 px-0 data-checked:text-foreground data-highlighted:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props) {
  if (React.useContext(AsSheet)) {
    return <MenuSheetSeparator className={className} {...props} />;
  }
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("mx-3 my-1.5 block-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  // No keyboard to press it with on a small screen.
  if (React.useContext(AsSheet)) return null;
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ms-auto ps-4 text-xs tracking-widest text-muted-foreground",
        className,
      )}
      {...props}
    >
      {/* Key names read left to right in every language: "⇧⌘P", not "P⌘⇧".
          The direction is set inside, so the margin above still follows the
          page. */}
      <span dir="ltr">{children}</span>
    </span>
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSegment,
  DropdownMenuSegments,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
