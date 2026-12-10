// Shared React components and the web module manifest, for the web app and
// module web packages. The components are shadcn/ui on Base UI, added with
// the shadcn CLI (see components.json) and then owned here.
export { Button, buttonVariants } from "./components/button.tsx";
export { Calendar, CalendarDayButton } from "./components/calendar.tsx";
export { DatePicker } from "./components/date-picker.tsx";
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
} from "./components/dialog.tsx";
export { DirectionProvider, useDirection } from "./components/direction.tsx";
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/dropdown-menu.tsx";
export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "./components/popover.tsx";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "./components/table.tsx";
export { formatDay, useLocale } from "./lib/locale.ts";
export { UI_NAMESPACE, uiMessages } from "./messages.ts";
export {
  WebModuleDefinitionError,
  defineWebModule,
  webModuleProblems,
} from "./web-module.ts";
export type {
  Messages,
  MessagesLoader,
  NavigationEntry,
  WebModule,
} from "./web-module.ts";
