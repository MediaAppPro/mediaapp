// A dropdown menu as the bottom sheet, for small screens. `dropdown-menu.tsx`
// switches each of its parts to the one here below 1024px; nothing else
// uses this file.
//
// The rows are buttons in a dialog, not an ARIA menu: they are reached with
// Tab and pressed like any button. A submenu replaces the sheet's content,
// with a row that leads back, as a sheet never opens another sheet.
import * as React from "react";
import type { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { UI_NAMESPACE } from "../messages.ts";
import { Sheet, SheetContent, SheetTrigger } from "./sheet.tsx";

interface MenuSheetState {
  close: () => void;
  /** The submenu shown in place of the menu; null for the menu itself. */
  page: string | null;
  show: (page: string | null, from?: string) => void;
  /** The submenu just left, whose row takes the focus back. */
  left: string | null;
}

const MenuSheet = React.createContext<MenuSheetState | null>(null);

/** The submenu the part sits in; null at the top. */
const Level = React.createContext<string | null>(null);

/** The submenu whose row and content these are. */
const Submenu = React.createContext<string>("");

interface RadioState {
  value: unknown;
  choose: (value: unknown, event: Event) => void;
  disabled: boolean;
}

const Radio = React.createContext<RadioState | null>(null);

function useSheet(): MenuSheetState {
  const sheet = React.useContext(MenuSheet);
  if (!sheet) throw new Error("A menu part is outside its DropdownMenu.");
  return sheet;
}

/** Whether a part belongs to what the sheet shows now. */
function useShown(): boolean {
  return useSheet().page === React.useContext(Level);
}

/**
 * The details a menu's change handlers are given. The sheet has no menu
 * behind it: the reason is always "none".
 */
function details(event: Event) {
  return {
    reason: "none",
    event,
    cancel: () => {},
    allowPropagation: () => {},
    isCanceled: false,
    isPropagationAllowed: false,
    trigger: undefined,
  } as never;
}

/** What a menu takes and a sheet has no use for. */
const MENU_ONLY = ["label", "openOnHover", "delay", "closeDelay"];

/** The props left for the sheet once the menu's own are taken out. */
function sheetProps(props: object, ...more: string[]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(props).filter(
      ([key]) => !MENU_ONLY.includes(key) && !more.includes(key),
    ),
  );
}

/** A row of the sheet: 52px high, the block colour while pressed. */
export const sheetRow =
  "relative flex min-block-13 inline-full cursor-default items-center gap-3 rounded-xl px-3 text-start text-sm -outline-offset-2 transition-colors duration-fast ease-out select-none active:bg-block disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='block-'])]:block-5 [&_svg:not([class*='block-'])]:inline-5";

function MenuSheetRoot({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  children,
}: MenuPrimitive.Root.Props) {
  const actions = React.useRef<DrawerPrimitive.Root.Actions>(null);
  const [page, setPage] = React.useState<string | null>(null);
  const [left, setLeft] = React.useState<string | null>(null);
  const state = React.useMemo<MenuSheetState>(
    () => ({
      close: () => actions.current?.close(),
      page,
      left,
      show: (next, from) => {
        setLeft(from ?? null);
        setPage(next);
      },
    }),
    [page, left],
  );
  return (
    <Sheet
      actionsRef={actions}
      {...(open === undefined ? {} : { open })}
      {...(defaultOpen === undefined ? {} : { defaultOpen })}
      {...(onOpenChange
        ? {
            onOpenChange: onOpenChange as React.ComponentProps<
              typeof Sheet
            >["onOpenChange"],
          }
        : {})}
      onOpenChangeComplete={(isOpen) => {
        // It opens again on the menu itself.
        if (!isOpen) setPage(null);
        onOpenChangeComplete?.(isOpen);
      }}
    >
      <MenuSheet.Provider value={state}>
        {children as React.ReactNode}
      </MenuSheet.Provider>
    </Sheet>
  );
}

function MenuSheetTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  return (
    <SheetTrigger
      data-slot="dropdown-menu-trigger"
      {...(sheetProps(props) as React.ComponentProps<typeof SheetTrigger>)}
    />
  );
}

function MenuSheetContent({ children, ...props }: MenuPrimitive.Popup.Props) {
  return (
    <SheetContent
      data-slot="dropdown-menu-content"
      {...(sheetProps(props, "className") as React.ComponentProps<
        typeof SheetContent
      >)}
    >
      <div className="flex flex-col pbs-8">{children as React.ReactNode}</div>
    </SheetContent>
  );
}

function MenuSheetGroup({ className, ...props }: MenuPrimitive.Group.Props) {
  return (
    <div
      role="group"
      data-slot="dropdown-menu-group"
      className={cn("flex flex-col", className as string)}
      {...(props as React.ComponentProps<"div">)}
    />
  );
}

function MenuSheetLabel({
  className,
  ...props
}: MenuPrimitive.GroupLabel.Props) {
  if (!useShown()) return null;
  return (
    <div
      data-slot="dropdown-menu-label"
      className={cn(
        "px-3 py-2 text-xs font-medium text-muted-foreground",
        className as string,
      )}
      {...(props as React.ComponentProps<"div">)}
    />
  );
}

function MenuSheetSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props) {
  if (!useShown()) return null;
  return (
    <div
      role="separator"
      data-slot="dropdown-menu-separator"
      className={cn("mx-3 my-1.5 block-px bg-border", className as string)}
      {...(props as React.ComponentProps<"div">)}
    />
  );
}

/** A button row, or the element `render` gives, such as a link. */
function useRow(
  render: unknown,
  props: Record<string, unknown> & { disabled?: boolean | undefined },
  ref?: React.Ref<HTMLElement>,
) {
  const { disabled, ...rest } = props;
  return useRender({
    defaultTagName: "button",
    render: render as never,
    ...(ref ? { ref } : {}),
    props: {
      ...rest,
      ...(render === undefined
        ? { type: "button", disabled }
        : disabled
          ? { "aria-disabled": true }
          : {}),
    },
  });
}

function MenuSheetItem({
  className,
  render,
  closeOnClick = true,
  onClick,
  inset,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  const sheet = useSheet();
  const shown = useShown();
  const row = useRow(render, {
    ...sheetProps(props),
    "data-slot": "dropdown-menu-item",
    "data-inset": inset,
    "data-variant": variant,
    className: cn(
      sheetRow,
      "data-inset:ps-11 data-[variant=destructive]:text-destructive",
      className as string,
    ),
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      onClick?.(event as never);
      if (closeOnClick) sheet.close();
    },
  });
  return shown ? row : null;
}

function MenuSheetRadioGroup({
  value,
  defaultValue,
  onValueChange,
  disabled = false,
  className,
  children,
  ...props
}: MenuPrimitive.RadioGroup.Props) {
  const [own, setOwn] = React.useState<unknown>(defaultValue);
  const current = value === undefined ? own : value;
  const state = React.useMemo<RadioState>(
    () => ({
      value: current,
      disabled,
      choose: (next, event) => {
        if (value === undefined) setOwn(next);
        onValueChange?.(next, details(event));
      },
    }),
    [current, disabled, value, onValueChange],
  );
  return (
    <Radio.Provider value={state}>
      <div
        role="radiogroup"
        data-slot="dropdown-menu-radio-group"
        className={cn("flex flex-col", className as string)}
        {...(props as React.ComponentProps<"div">)}
      >
        {children}
      </div>
    </Radio.Provider>
  );
}

/** The check at the end of a chosen row. */
function Check({ shown }: { shown: boolean }) {
  return (
    <span className="ms-auto flex items-center justify-center">
      {shown ? <CheckIcon aria-hidden="true" /> : null}
    </span>
  );
}

function MenuSheetRadioItem({
  className,
  children,
  value,
  closeOnClick = false,
  onClick,
  disabled = false,
  inset,
  render,
  ...props
}: MenuPrimitive.RadioItem.Props & { inset?: boolean }) {
  const sheet = useSheet();
  const shown = useShown();
  const group = React.useContext(Radio);
  const checked = group !== null && Object.is(group.value, value);
  const row = useRow(render, {
    ...sheetProps(props),
    role: "radio",
    "aria-checked": checked,
    disabled: disabled || (group?.disabled ?? false),
    "data-slot": "dropdown-menu-radio-item",
    "data-inset": inset,
    className: cn(sheetRow, "data-inset:ps-11", className as string),
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      onClick?.(event as never);
      group?.choose(value, event.nativeEvent);
      if (closeOnClick) sheet.close();
    },
    children: (
      <>
        {children}
        <Check shown={checked} />
      </>
    ),
  });
  return shown ? row : null;
}

function MenuSheetCheckboxItem({
  className,
  children,
  checked,
  defaultChecked = false,
  onCheckedChange,
  closeOnClick = false,
  onClick,
  inset,
  render,
  ...props
}: MenuPrimitive.CheckboxItem.Props & { inset?: boolean }) {
  const sheet = useSheet();
  const shown = useShown();
  const [own, setOwn] = React.useState(defaultChecked);
  const on = checked ?? own;
  const row = useRow(render, {
    ...sheetProps(props),
    role: "checkbox",
    "aria-checked": on,
    "data-slot": "dropdown-menu-checkbox-item",
    "data-inset": inset,
    className: cn(sheetRow, "data-inset:ps-11", className as string),
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      onClick?.(event as never);
      if (checked === undefined) setOwn(!on);
      onCheckedChange?.(!on, details(event.nativeEvent));
      if (closeOnClick) sheet.close();
    },
    children: (
      <>
        {children}
        <Check shown={on} />
      </>
    ),
  });
  return shown ? row : null;
}

function MenuSheetSub({ children }: MenuPrimitive.SubmenuRoot.Props) {
  const id = React.useId();
  return <Submenu.Provider value={id}>{children}</Submenu.Provider>;
}

function MenuSheetSubTrigger({
  className,
  children,
  inset,
  render,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean }) {
  const sheet = useSheet();
  const shown = useShown();
  const id = React.useContext(Submenu);
  const ref = React.useRef<HTMLElement>(null);
  // Back from its submenu, the row has the focus again.
  React.useEffect(() => {
    if (shown && sheet.left === id) ref.current?.focus();
  }, [shown, sheet.left, id]);
  const row = useRow(
    render,
    {
      ...sheetProps(props),
      "aria-haspopup": "true",
      "data-slot": "dropdown-menu-sub-trigger",
      "data-inset": inset,
      className: cn(sheetRow, "data-inset:ps-11", className as string),
      onClick: () => sheet.show(id),
      children: (
        <>
          {children as React.ReactNode}
          <ChevronRightIcon
            aria-hidden="true"
            className="ms-auto rtl:rotate-180"
          />
        </>
      ),
    },
    ref,
  );
  return shown ? row : null;
}

function MenuSheetSubContent({ children }: MenuPrimitive.Popup.Props) {
  const { t } = useTranslation(UI_NAMESPACE);
  const sheet = useSheet();
  const parent = React.useContext(Level);
  const id = React.useContext(Submenu);
  if (sheet.page !== id) return null;
  return (
    <Level.Provider value={id}>
      <button
        type="button"
        // The row pressed has gone: focus moves here, to the way back.
        autoFocus
        className={cn(sheetRow, "text-muted-foreground")}
        onClick={() => sheet.show(parent, id)}
      >
        <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" />
        {t("ui.menu.back")}
      </button>
      {children as React.ReactNode}
    </Level.Provider>
  );
}

export {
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
};
