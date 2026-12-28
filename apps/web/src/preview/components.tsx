import {
  Badge,
  Button,
  Calendar,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  DatePicker,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  IconChip,
  Input,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PasswordInput,
  SegmentedControl,
  Switch,
  Textarea,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  dateTimeFormat,
  enterStyle,
  formatDay,
  numberFormat,
  useLocale,
} from "@mediaapp/ui";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BellIcon,
  CircleCheckIcon,
  EllipsisIcon,
  LogOutIcon,
  PlusIcon,
  ScissorsIcon,
  SettingsIcon,
  UserIcon,
  VideoIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

const members = [
  { name: "sara", role: "owner", joined: new Date(2026, 0, 5), tasks: 12 },
  { name: "omar", role: "admin", joined: new Date(2026, 5, 21), tasks: 7 },
  { name: "lina", role: "member", joined: new Date(2026, 10, 30), tasks: 1250 },
] as const;

function Section(props: { index: number; title: string; children: ReactNode }) {
  return (
    <section
      className="flex enter-rise flex-col gap-3"
      style={enterStyle(props.index)}
    >
      <h2 className="text-base font-semibold">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Buttons({ index }: { index: number }) {
  const { t } = useTranslation();
  return (
    <Section index={index} title={t("preview.button.title")}>
      <div className="flex flex-wrap items-center gap-2">
        <Button>{t("preview.button.save")}</Button>
        <Button variant="secondary">{t("preview.button.cancel")}</Button>
        <Button variant="ghost">{t("preview.button.ghost")}</Button>
        <Button variant="destructive">{t("preview.button.remove")}</Button>
        <Button variant="link">{t("preview.button.link")}</Button>
        <Button disabled>{t("preview.button.disabled")}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button>
          <PlusIcon />
          {t("preview.button.add")}
        </Button>
        <Button variant="secondary">
          {t("preview.button.next")}
          <ArrowRightIcon className="rtl:rotate-180" />
        </Button>
      </div>
      <div
        role="group"
        aria-label={t("preview.button.round")}
        className="flex flex-wrap items-center gap-2"
      >
        <Button
          variant="secondary"
          size="icon"
          aria-label={t("preview.shell.notifications")}
        >
          <BellIcon />
        </Button>
        <Button size="icon" aria-label={t("preview.button.add")}>
          <PlusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("preview.button.more")}
        >
          <EllipsisIcon />
        </Button>
      </div>
    </Section>
  );
}

function Views({ index }: { index: number }) {
  const { t } = useTranslation();
  const tabs = ["overview", "timeline", "workload", "reports"] as const;
  const name = (tab: (typeof tabs)[number]) =>
    tab === "overview" ? t("preview.view.overview") : t(`preview.tabs.${tab}`);
  return (
    <Section index={index} title={t("preview.tabs.title")}>
      <Tabs defaultValue="overview">
        <TabsList aria-label={t("preview.tabs.label")}>
          {tabs.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {name(tab)}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((tab) => (
          <TabsContent
            key={tab}
            value={tab}
            className="text-sm text-muted-foreground"
          >
            {t("preview.tabs.panel", { tab: name(tab) })}
          </TabsContent>
        ))}
      </Tabs>
    </Section>
  );
}

function Segments({ index }: { index: number }) {
  const { t } = useTranslation();
  const [range, setRange] = useState("day");
  return (
    <Section index={index} title={t("preview.segment.title")}>
      <div>
        <SegmentedControl
          aria-label={t("preview.chart.range")}
          value={range}
          onValueChange={(value) => setRange(value as string)}
          className="auto-cols-auto"
        >
          <SegmentedControlItem value="day">
            {t("preview.chart.day")}
          </SegmentedControlItem>
          <SegmentedControlItem value="week">
            {t("preview.chart.week")}
          </SegmentedControlItem>
          <SegmentedControlItem value="month">
            {t("preview.segment.month")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
    </Section>
  );
}

const stages = ["script", "shoot", "edit", "review", "publish"] as const;

const stageBar = {
  script: "bg-stage-script",
  shoot: "bg-stage-shoot",
  edit: "bg-stage-edit",
  review: "bg-stage-review",
  publish: "bg-stage-publish",
} as const;

function Stages({ index }: { index: number }) {
  const { t } = useTranslation();
  return (
    <Section index={index} title={t("preview.stage.title")}>
      <ul className="flex flex-wrap gap-2">
        {stages.map((stage) => (
          <li
            key={stage}
            className="flex block-13 items-center gap-2.5 rounded-lg bg-block px-3 text-sm font-semibold inset-shadow-rim"
          >
            <span
              aria-hidden="true"
              className={`block-7 inline-1.5 rounded-full ${stageBar[stage]}`}
            />
            {t(`preview.stage.${stage}`)}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Cards({ index }: { index: number }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const time = (hour: number) =>
    dateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(2026, 11, 5, hour));
  return (
    <Section index={index} title={t("preview.card.title")}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
        <Card interactive>
          <CardHeader>
            <IconChip aria-hidden="true">
              <CircleCheckIcon />
            </IconChip>
            <Button
              size="icon-sm"
              aria-label={t("preview.button.open")}
              className="after:absolute after:inset-0"
            >
              <ArrowUpRightIcon className="rtl:-scale-x-100" />
            </Button>
          </CardHeader>
          <div className="flex flex-col gap-0.5">
            <CardTitle>{t("preview.attention.title")}</CardTitle>
            <CardDescription>{t("preview.chart.description")}</CardDescription>
          </div>
        </Card>
        <Card className="gap-1 px-2 pbs-3.5 pbe-2">
          <ItemGroup>
            <Item render={<a href="#attention" />}>
              <IconChip aria-hidden="true" className="text-stage-review">
                <CircleCheckIcon />
              </IconChip>
              <ItemContent>
                <ItemTitle>
                  {t("preview.attention.review", { time: time(11) })}
                </ItemTitle>
                <ItemDescription>
                  {t("preview.attention.review.detail")}
                </ItemDescription>
              </ItemContent>
              <Badge>{t("preview.nav.review")}</Badge>
            </Item>
            <Item render={<a href="#attention" />}>
              <IconChip aria-hidden="true" className="text-stage-shoot">
                <VideoIcon />
              </IconChip>
              <ItemContent>
                <ItemTitle>{t("preview.attention.shoot")}</ItemTitle>
                <ItemDescription>
                  {t("preview.attention.shoot.detail")}
                </ItemDescription>
              </ItemContent>
              <Badge>{t("preview.nav.monitoring")}</Badge>
            </Item>
            <Item render={<a href="#attention" />}>
              <IconChip aria-hidden="true" className="text-stage-edit">
                <ScissorsIcon />
              </IconChip>
              <ItemContent>
                <ItemTitle>
                  {t("preview.attention.idle", { time: time(12) })}
                </ItemTitle>
                <ItemDescription>
                  {t("preview.attention.idle.detail")}
                </ItemDescription>
              </ItemContent>
              <Badge>{t("preview.nav.monitoring")}</Badge>
            </Item>
          </ItemGroup>
        </Card>
      </div>
    </Section>
  );
}

function Menu({ index }: { index: number }) {
  const { t } = useTranslation();
  const [notifications, setNotifications] = useState(true);
  const [theme, setTheme] = useState("light");
  return (
    <Section index={index} title={t("preview.menu.title")}>
      <div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="secondary" />}>
            <UserIcon />
            {t("preview.menu.open")}
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-inline-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("preview.menu.label")}</DropdownMenuLabel>
              <DropdownMenuItem>
                <UserIcon />
                {t("preview.menu.profile")}
                <DropdownMenuShortcut>⇧⌘P</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem>
                <SettingsIcon />
                {t("preview.menu.settings")}
                <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={notifications}
              onCheckedChange={setNotifications}
            >
              {t("preview.menu.notifications")}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {t("preview.menu.theme")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
                  <DropdownMenuRadioItem value="light">
                    {t("preview.menu.theme.light")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">
                    {t("preview.menu.theme.dark")}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive">
              <LogOutIcon className="rtl:rotate-180" />
              {t("preview.menu.sign_out")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Section>
  );
}

function RemoveDialog({ index }: { index: number }) {
  const { t } = useTranslation();
  return (
    <Section index={index} title={t("preview.dialog.title")}>
      <div>
        <Dialog>
          <DialogTrigger render={<Button variant="secondary" />}>
            {t("preview.dialog.open")}
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("preview.dialog.heading")}</DialogTitle>
              <DialogDescription>{t("preview.dialog.body")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="secondary" />}>
                {t("preview.button.cancel")}
              </DialogClose>
              <DialogClose render={<Button variant="destructive" />}>
                {t("preview.button.remove")}
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </Section>
  );
}

function Dates({ index }: { index: number }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [day, setDay] = useState<Date | undefined>(new Date(2026, 11, 10));
  return (
    <Section index={index} title={t("preview.date.title")}>
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex flex-col gap-2">
          <DatePicker
            value={day}
            onValueChange={setDay}
            placeholder={t("preview.date.placeholder")}
          />
          <p className="text-sm text-muted-foreground">
            {day
              ? t("preview.date.chosen", { day: formatDay(locale, day) })
              : t("preview.date.none")}
          </p>
        </div>
        <Calendar
          mode="single"
          selected={day}
          onSelect={setDay}
          defaultMonth={new Date(2026, 11, 1)}
          className="rounded-2xl bg-well inset-shadow-rim"
        />
      </div>
    </Section>
  );
}

function Fields({ index }: { index: number }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  return (
    <Section index={index} title={t("preview.field.title")}>
      <FieldGroup className="max-inline-sm">
        <Field>
          <FieldLabel>{t("preview.field.name")}</FieldLabel>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("preview.field.name.placeholder")}
          />
          <FieldDescription>{t("preview.field.name.help")}</FieldDescription>
        </Field>
        <Field invalid>
          <FieldLabel>{t("preview.field.email")}</FieldLabel>
          <Input type="email" dir="ltr" defaultValue="hassan@" />
          <FieldError>{t("preview.field.email.error")}</FieldError>
        </Field>
        <Field>
          <FieldLabel>{t("preview.field.password")}</FieldLabel>
          <PasswordInput defaultValue="correct horse" />
        </Field>
        <Field disabled>
          <FieldLabel>{t("preview.field.disabled")}</FieldLabel>
          <Input defaultValue="north-studio" dir="ltr" />
        </Field>
        <Textarea
          aria-label={t("preview.field.about")}
          placeholder={t("preview.field.about")}
        />
      </FieldGroup>
    </Section>
  );
}

function Switches({ index }: { index: number }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(true);
  return (
    <Section index={index} title={t("preview.switch.title")}>
      <div className="flex max-inline-sm flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <span id="preview-switch-on" className="text-sm">
            {t("preview.switch.on")}
          </span>
          <Switch
            aria-labelledby="preview-switch-on"
            checked={on}
            onCheckedChange={setOn}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <span id="preview-switch-off" className="text-sm">
            {t("preview.switch.off")}
          </span>
          <Switch aria-labelledby="preview-switch-off" />
        </div>
        <div className="flex items-center justify-between gap-4">
          <span id="preview-switch-disabled" className="text-sm">
            {t("preview.switch.disabled")}
          </span>
          <Switch aria-labelledby="preview-switch-disabled" disabled />
        </div>
      </div>
    </Section>
  );
}

function Empty({ index }: { index: number }) {
  const { t } = useTranslation();
  return (
    <Section index={index} title={t("preview.empty.title")}>
      <EmptyState
        title={t("preview.empty.heading")}
        description={t("preview.empty.description")}
      >
        <Button>{t("preview.empty.action")}</Button>
      </EmptyState>
    </Section>
  );
}

function Members({ index }: { index: number }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const count = numberFormat(locale);
  return (
    <Section index={index} title={t("preview.table.title")}>
      <Table>
        <TableCaption>{t("preview.table.caption")}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{t("preview.table.name")}</TableHead>
            <TableHead>{t("preview.table.role")}</TableHead>
            <TableHead>{t("preview.table.joined")}</TableHead>
            <TableHead className="text-end">
              {t("preview.table.tasks")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((member) => (
            <TableRow key={member.name}>
              <TableCell className="font-medium">
                {t(`preview.person.${member.name}`)}
              </TableCell>
              <TableCell>{t(`preview.role.${member.role}`)}</TableCell>
              <TableCell>{formatDay(locale, member.joined)}</TableCell>
              <TableCell className="text-end tabular-nums">
                {count.format(member.tasks)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={3}>{t("preview.table.total")}</TableCell>
            <TableCell className="text-end tabular-nums">
              {count.format(
                members.reduce((sum, member) => sum + member.tasks, 0),
              )}
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </Section>
  );
}

/** Every shared component, one section each. */
export function Components() {
  const sections = [
    Buttons,
    Views,
    Segments,
    Cards,
    Stages,
    Menu,
    RemoveDialog,
    Dates,
    Fields,
    Switches,
    Members,
    Empty,
  ];
  return (
    <div className="flex max-inline-4xl flex-col gap-8">
      {sections.map((Section, index) => (
        <Section key={Section.name} index={index + 1} />
      ))}
    </div>
  );
}
