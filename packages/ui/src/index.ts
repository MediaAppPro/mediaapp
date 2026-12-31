// Shared React components and the web module manifest, for the web app and
// module web packages. The components are shadcn/ui on Base UI, added with
// the shadcn CLI (see components.json) and then owned here.
export { Badge, badgeVariants } from "./components/badge.tsx";
export { Button, buttonVariants } from "./components/button.tsx";
export { Calendar, CalendarDayButton } from "./components/calendar.tsx";
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./components/card.tsx";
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
  DropdownMenuSegment,
  DropdownMenuSegments,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/dropdown-menu.tsx";
export { Entrance } from "./components/entrance.tsx";
export {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "./components/field.tsx";
export { EmptyState } from "./components/empty-state.tsx";
export { IconChip } from "./components/icon-chip.tsx";
export { Input } from "./components/input.tsx";
export { Logo } from "./components/logo.tsx";
export {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "./components/hover-card.tsx";
export {
  PageHeader,
  PageHeaderLabel,
  PageHeaderPlace,
} from "./components/page-header.tsx";
export { PageTabs, pageTab } from "./components/page-tabs.tsx";
export { CrossFade } from "./components/cross-fade.tsx";
export { PasswordInput } from "./components/password-input.tsx";
export { Switch } from "./components/switch.tsx";
export {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "./components/item.tsx";
export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "./components/popover.tsx";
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
} from "./components/sheet.tsx";
export {
  SegmentedControl,
  SegmentedControlItem,
} from "./components/segmented-control.tsx";
export { SlidingIndicator } from "./components/sliding-indicator.tsx";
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
export {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "./components/tabs.tsx";
export { Textarea } from "./components/textarea.tsx";
export {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./components/tooltip.tsx";
export {
  dateTimeFormat,
  formatDay,
  numberFormat,
  useLocale,
} from "./lib/locale.ts";
export { enterStyle } from "./lib/motion.ts";
export { SMALL_SCREEN, useSmallScreen } from "./lib/screen.ts";
export { UI_NAMESPACE, uiMessages } from "./messages.ts";
export {
  WebModuleDefinitionError,
  defineWebModule,
  webModuleMessageKeys,
  webModuleMessageProblems,
  webModuleProblems,
} from "./web-module.ts";
export type {
  ItemPanel,
  ItemPanelProps,
  Messages,
  MessagesLoader,
  NavigationEntry,
  NavigationIcon,
  NotificationKind,
  NotificationLinkParams,
  WebModule,
} from "./web-module.ts";
