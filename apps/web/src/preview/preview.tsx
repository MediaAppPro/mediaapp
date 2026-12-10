import {
  Button,
  Calendar,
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
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  formatDay,
  useLocale,
} from "@mediaapp/ui";
import {
  ArrowRightIcon,
  EllipsisIcon,
  LogOutIcon,
  PlusIcon,
  SettingsIcon,
  UserIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

const members = [
  { name: "sara", role: "owner", joined: new Date(2026, 0, 5), tasks: 12 },
  { name: "omar", role: "admin", joined: new Date(2026, 5, 21), tasks: 7 },
  { name: "lina", role: "member", joined: new Date(2026, 10, 30), tasks: 1250 },
] as const;

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-medium">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Buttons() {
  const { t } = useTranslation();
  return (
    <Section title={t("preview.button.title")}>
      <div className="flex flex-wrap items-center gap-2">
        <Button>{t("preview.button.save")}</Button>
        <Button variant="outline">{t("preview.button.cancel")}</Button>
        <Button variant="secondary">{t("preview.button.secondary")}</Button>
        <Button variant="ghost">{t("preview.button.ghost")}</Button>
        <Button variant="destructive">{t("preview.button.remove")}</Button>
        <Button variant="link">{t("preview.button.link")}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button>
          <PlusIcon data-icon="inline-start" />
          {t("preview.button.add")}
        </Button>
        <Button variant="outline">
          {t("preview.button.next")}
          <ArrowRightIcon data-icon="inline-end" className="rtl:rotate-180" />
        </Button>
        <Button disabled>{t("preview.button.disabled")}</Button>
        <Button
          variant="outline"
          size="icon"
          aria-label={t("preview.button.more")}
        >
          <EllipsisIcon />
        </Button>
        <Button size="sm">{t("preview.button.save")}</Button>
        <Button size="lg">{t("preview.button.save")}</Button>
      </div>
    </Section>
  );
}

function Menu() {
  const { t } = useTranslation();
  const [notifications, setNotifications] = useState(true);
  const [theme, setTheme] = useState("light");
  return (
    <Section title={t("preview.menu.title")}>
      <div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" />}>
            <UserIcon data-icon="inline-start" />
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

function RemoveDialog() {
  const { t } = useTranslation();
  return (
    <Section title={t("preview.dialog.title")}>
      <div>
        <Dialog>
          <DialogTrigger render={<Button variant="outline" />}>
            {t("preview.dialog.open")}
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("preview.dialog.heading")}</DialogTitle>
              <DialogDescription>{t("preview.dialog.body")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>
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

function Dates() {
  const { t } = useTranslation();
  const locale = useLocale();
  const [day, setDay] = useState<Date | undefined>(new Date(2026, 11, 10));
  return (
    <Section title={t("preview.date.title")}>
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
          className="rounded-lg border"
        />
      </div>
    </Section>
  );
}

function Members() {
  const { t } = useTranslation();
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  return (
    <Section title={t("preview.table.title")}>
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

/** Every shared component on one page. */
export function Preview() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex max-inline-3xl flex-col gap-8 p-6">
      <header className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-medium">{t("preview.title")}</h1>
          <nav className="flex gap-3 text-sm underline underline-offset-4">
            <a href="?lng=en" lang="en">
              English
            </a>
            <a href="?lng=ar" lang="ar">
              العربية
            </a>
          </nav>
        </div>
        <p className="text-sm text-muted-foreground">{t("preview.intro")}</p>
      </header>
      <Buttons />
      <Menu />
      <RemoveDialog />
      <Dates />
      <Members />
    </main>
  );
}
