// The shared components in English and Arabic (#41). No browser is needed: React
// renders to a string. What only a browser shows (where a menu opens, which
// arrow key moves forward, where the sliding indicator sits) is checked by
// hand on the web app's preview page.
import { LOCALES, type Locale } from "@mediaapp/shared";
import i18next from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import {
  Badge,
  Button,
  Calendar,
  Card,
  DatePicker,
  Dialog,
  DialogFooter,
  DirectionProvider,
  DropdownMenuShortcut,
  EmptyState,
  Entrance,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  IconChip,
  Input,
  Item,
  Logo,
  PageHeader,
  PasswordInput,
  Switch,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  UI_NAMESPACE,
  enterStyle,
  dateTimeFormat,
  formatDay,
  numberFormat,
  uiMessages,
} from "./index.ts";
import type { Messages } from "./web-module.ts";

const day = new Date(2026, 11, 10);

/** Arabic-Indic and Persian digits: never shown, in any language. */
const OTHER_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;

async function messagesOf(locale: Locale): Promise<Messages> {
  const loaded = await uiMessages[locale]();
  return "default" in loaded ? (loaded.default as Messages) : loaded;
}

/** Renders the way the web app does: a direction and a translator around. */
async function render(locale: Locale, children: ReactNode): Promise<string> {
  const i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({
    lng: locale,
    ns: [UI_NAMESPACE],
    defaultNS: UI_NAMESPACE,
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    resources: { [locale]: { [UI_NAMESPACE]: await messagesOf(locale) } },
  });
  return renderToString(
    <DirectionProvider direction={locale === "ar" ? "rtl" : "ltr"}>
      <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
    </DirectionProvider>,
  );
}

describe("shared components", () => {
  it("ships its own strings in every language, under ui.", async () => {
    const [first, ...rest] = await Promise.all(LOCALES.map(messagesOf));
    const keys = Object.keys(first ?? {}).sort();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((key) => key.startsWith(`${UI_NAMESPACE}.`))).toBe(true);
    for (const messages of rest) {
      expect(Object.keys(messages).sort()).toEqual(keys);
    }
  });

  it("renders a button", async () => {
    const html = await render("en", <Button variant="secondary">Save</Button>);
    expect(html).toContain("<button");
    expect(html).toContain('data-slot="button"');
    expect(html).toContain(">Save</button>");
  });

  it("translates a dialog's own Close", async () => {
    const footer = (
      <Dialog>
        <DialogFooter showCloseButton />
      </Dialog>
    );
    expect(await render("en", footer)).toContain(">Close</button>");
    expect(await render("ar", footer)).toContain(">إغلاق</button>");
  });

  it("keeps a keyboard shortcut left to right", async () => {
    const html = await render(
      "ar",
      <DropdownMenuShortcut>⇧⌘P</DropdownMenuShortcut>,
    );
    expect(html).toContain('<span dir="ltr">⇧⌘P</span>');
  });

  it("draws the calendar in the language shown", async () => {
    const calendar = <Calendar mode="single" defaultMonth={day} today={day} />;

    const english = await render("en", calendar);
    expect(english).toContain('dir="ltr"');
    expect(english).toContain("December 2026");
    expect(english).toContain(">Su<");
    expect(english).toContain('aria-label="Go to the Next Month"');

    const arabic = await render("ar", calendar);
    expect(arabic).toContain('dir="rtl"');
    expect(arabic).toContain("ديسمبر");
    // One letter per column, the full name for screen readers.
    expect(arabic).toContain(">س<");
    expect(arabic).toContain('aria-label="السبت"');
    expect(arabic).toContain('aria-label="اذهب إلى الشهر التالي"');
  });

  it("writes Latin digits in the calendar and in a date, in both languages", async () => {
    for (const locale of LOCALES) {
      const html = await render(
        locale,
        <Calendar mode="single" defaultMonth={day} today={day} />,
      );
      expect(html).toContain(">17</button>");
      expect(html).toContain("2026");
      expect(html).not.toMatch(OTHER_DIGITS);
      expect(formatDay(locale, day)).toContain("2026");
    }
  });

  it("keeps digits Latin whatever Arabic locale a formatter is given", () => {
    const moment = new Date(2026, 11, 10, 18, 45, 30);
    // Locales whose own digits are Arabic-Indic or Persian, and a tag that
    // asks for them outright.
    for (const locale of [
      "ar",
      "ar-SA",
      "ar-IQ",
      "ar-EG",
      "ar-u-nu-arab",
      "fa-IR",
    ]) {
      const written = [
        numberFormat(locale).format(1234567.89),
        numberFormat(locale, { style: "percent" }).format(0.42),
        // An option that asks for other digits loses too.
        numberFormat(locale, { numberingSystem: "arab" }).format(2026),
        dateTimeFormat(locale, { dateStyle: "full" }).format(moment),
        dateTimeFormat(locale, {
          dateStyle: "short",
          timeStyle: "medium",
        }).format(moment),
        dateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(
          moment,
        ),
      ];
      for (const text of written) {
        expect(text).toMatch(/[0-9]/);
        expect(text).not.toMatch(OTHER_DIGITS);
      }
    }
  });

  it("writes the chosen day in the language shown", async () => {
    const picker = (value: Date | undefined) => (
      <DatePicker
        value={value}
        onValueChange={() => undefined}
        placeholder="…"
      />
    );
    expect(await render("en", picker(day))).toContain("December 10, 2026");
    const arabic = await render("ar", picker(day));
    expect(arabic).toContain(formatDay("ar", day));
    expect(arabic).toContain("ديسمبر");

    const empty = await render("en", picker(undefined));
    expect(empty).toContain('data-empty="true"');
    expect(empty).toContain("…");
  });

  it("keeps a button a 44px target, round or pill", async () => {
    const pill = await render("en", <Button>Save</Button>);
    expect(pill).toContain("min-block-11");
    expect(pill).toContain("rounded-full");
    const round = await render(
      "en",
      <Button size="icon" aria-label="Search" />,
    );
    expect(round).toContain("block-11 inline-11");
    expect(round).toContain("hover:scale-110");
  });

  it("renders tabs with one sliding indicator in the list", async () => {
    const html = await render(
      "ar",
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">نظرة عامة</TabsTrigger>
          <TabsTrigger value="b">التقارير</TabsTrigger>
        </TabsList>
        <TabsContent value="a">أ</TabsContent>
        <TabsContent value="b">ب</TabsContent>
      </Tabs>,
    );
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    // The indicator finds the active tab by this state.
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/data-slot="sliding-indicator"/g)).toHaveLength(1);
    // Decoration: hidden from screen readers, and hidden until measured.
    expect(html).toMatch(
      /<span[^>]*aria-hidden="true"[^>]*data-slot="sliding-indicator"/,
    );
  });

  it("renders a segmented control as a radio group", async () => {
    const html = await render(
      "en",
      <SegmentedControl aria-label="Range" defaultValue="day">
        <SegmentedControlItem value="day">Day</SegmentedControlItem>
        <SegmentedControlItem value="week">Week</SegmentedControlItem>
      </SegmentedControl>,
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Range"');
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html.match(/data-slot="sliding-indicator"/g)).toHaveLength(1);
  });

  it("gives tabs and segments a 44px target around the 38px pill", async () => {
    const html = await render(
      "en",
      <>
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">Overview</TabsTrigger>
          </TabsList>
        </Tabs>
        <SegmentedControl aria-label="Range" defaultValue="day">
          <SegmentedControlItem value="day">Day</SegmentedControlItem>
        </SegmentedControl>
      </>,
    );
    // 38px (9.5) drawn, stretched by the track's 3px (0.75) on both sides.
    for (const role of ["tab", "radio"]) {
      const [item = ""] =
        new RegExp(`<[a-z]+ [^>]*role="${role}"[^>]*>`).exec(html) ?? [];
      expect(item).toContain("min-block-9.5");
      expect(item).toContain("after:absolute");
      expect(item).toContain("after:-inset-y-0.75");
    }
    expect(html.match(/ p-0\.75 /g)).toHaveLength(2);
  });

  it("starts a page with its title, a line under it and its actions", async () => {
    const html = await render(
      "ar",
      <PageHeader title="الأعضاء" description="من يعمل في هذه المؤسسة">
        <Button>دعوة</Button>
      </PageHeader>,
    );
    expect(html).toMatch(/^<header data-slot="page-header"/);
    expect(html).toMatch(/<h1 class="type-title">الأعضاء<\/h1>/);
    expect(html).toContain("من يعمل في هذه المؤسسة");
    expect(html).toMatch(/data-slot="page-header-actions"[^>]*><button/);
    const bare = await render("en", <PageHeader title="Home" />);
    expect(bare).not.toContain("<p");
    expect(bare).not.toContain("page-header-actions");
    // What a condition left out draws nothing either.
    const left = await render(
      "en",
      <PageHeader title="Home" description={null}>
        {false}
      </PageHeader>,
    );
    expect(left).not.toContain("<p");
    expect(left).not.toContain("page-header-actions");
  });

  it("says a page has nothing yet, with what to do about it", async () => {
    const html = await render(
      "ar",
      <EmptyState title="لا توجد مجموعات بعد" description="المجموعة تضمّ الأصول">
        <Button>مجموعة جديدة</Button>
      </EmptyState>,
    );
    expect(html).toMatch(/^<div data-slot="empty-state"/);
    // Under the page's own title.
    expect(html).toMatch(/<h2[^>]*>لا توجد مجموعات بعد<\/h2>/);
    expect(html).toContain("المجموعة تضمّ الأصول");
    expect(html).toMatch(/data-slot="empty-state-actions"[^>]*><button/);
    const bare = await render("en", <EmptyState title="Nothing yet" />);
    expect(bare).not.toContain("<p");
    expect(bare).not.toContain("empty-state-actions");
    const left = await render(
      "en",
      <EmptyState title="Nothing yet" description={false}>
        {null}
      </EmptyState>,
    );
    expect(left).not.toContain("<p");
    expect(left).not.toContain("empty-state-actions");
  });

  it("ties a field's label, description and error to its control", async () => {
    const html = await render(
      "en",
      <Field invalid>
        <FieldLabel>Email</FieldLabel>
        <Input type="email" defaultValue="hassan@" />
        <FieldDescription>Used to sign in.</FieldDescription>
        <FieldError>Enter a valid email address.</FieldError>
      </Field>,
    );
    const [input = ""] = /<input[^>]*>/.exec(html) ?? [];
    const [, id] = /id="([^"]+)"/.exec(input) ?? [];
    expect(id).toBeTruthy();
    expect(html).toMatch(
      new RegExp(`<label[^>]*for="${id}"[^>]*>Email</label>`),
    );
    // 44px high, like every control.
    expect(input).toContain("block-11");
    expect(html).toContain('data-slot="field-description"');
    expect(html).toMatch(/data-slot="field-error"[^>]*>Enter a valid email/);
    // Refused, it keeps the focus outline every control has while focused.
    expect(input).toContain(
      "aria-invalid:not-focus-visible:outline-destructive",
    );
    expect(input).not.toMatch(/(^|[ "])aria-invalid:outline-destructive/);
  });

  it("hides a password until asked, left to right in both languages", async () => {
    for (const [locale, label] of [
      ["en", "Show password"],
      ["ar", "إظهار كلمة المرور"],
    ] as const) {
      const html = await render(locale, <PasswordInput name="password" />);
      const [input = ""] = /<input[^>]*>/.exec(html) ?? [];
      expect(input).toContain('type="password"');
      expect(input).toContain('dir="ltr"');
      const [button = ""] = /<button[^>]*>/.exec(html) ?? [];
      expect(button).toContain(`aria-label="${label}"`);
      expect(button).toContain('aria-pressed="false"');
      // A full 44px target inside the field, and never a submit button.
      expect(button).toContain("block-11 inline-11");
      expect(button).toContain('type="button"');
      expect(button).not.toContain(' disabled=""');
    }
    // In a disabled field the button is disabled with the control.
    const html = await render(
      "en",
      <Field disabled>
        <PasswordInput name="password" />
      </Field>,
    );
    const [button = ""] = /<button[^>]*>/.exec(html) ?? [];
    expect(button).toContain(' disabled=""');
  });

  it("draws a switch that says its state and takes its name from outside", async () => {
    const html = await render(
      "en",
      <>
        <span id="notes-name">Notes</span>
        <Switch aria-labelledby="notes-name" defaultChecked />
        <Switch aria-label="Archive" disabled />
      </>,
    );
    const [on = "", off = ""] =
      html.match(/<[a-z]+[^>]*role="switch"[^>]*>/g) ?? [];
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain('aria-labelledby="notes-name"');
    expect(on).toContain("data-checked");
    expect(off).toContain('aria-checked="false"');
    expect(off).toContain('aria-label="Archive"');
    expect(off).toContain("data-disabled");
    // The press area is 44px high around a 24px track.
    expect(on).toContain("after:-inset-y-2.5");
  });

  it("keeps a tooltip's trigger named: the tooltip is only a visual label", async () => {
    const html = await render(
      "en",
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger render={<Button size="icon" aria-label="Search" />} />
          <TooltipContent>Search</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    // One button, with its own name; the tooltip is not in the page until
    // it opens.
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Search"');
    expect(html).toContain('data-slot="tooltip-trigger"');
    expect(html).not.toContain("tooltip-content");
  });

  it("draws the logo in the text colour and never mirrors it", async () => {
    const plain = await render("ar", <Logo />);
    expect(plain).toContain('data-slot="logo"');
    expect(plain).toContain('fill="currentColor"');
    expect(plain).toContain('aria-hidden="true"');
    expect(plain).not.toContain("rtl:");
    expect(plain).not.toContain("scale-x");
    // Half the size of the tile it sits in.
    expect(plain).toContain("block-1/2 inline-1/2");
    const named = await render("ar", <Logo aria-label="MediaApp" />);
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="MediaApp"');
    expect(named).not.toContain("aria-hidden");
  });

  it("makes the selected day, or today, the calendar's focus target", async () => {
    // That focus really moves there when the date picker opens is checked in
    // a browser; here, that the calendar marks that one day.
    const selected = await render(
      "en",
      <Calendar
        autoFocus
        mode="single"
        selected={new Date(2026, 11, 10)}
        defaultMonth={new Date(2026, 11, 10)}
      />,
    );
    const [day = ""] = /<td[^>]*data-selected="true"[^>]*>.*?<\/td>/.exec(
      selected,
    ) ?? [""];
    expect(day).toContain('tabindex="0"');
    expect(
      selected.match(/<button[^>]*tabindex="0"[^>]*data-day=/g),
    ).toHaveLength(1);
    const empty = await render("en", <Calendar autoFocus mode="single" />);
    const [today = ""] = /<td[^>]*data-today="true"[^>]*>.*?<\/td>/.exec(
      empty,
    ) ?? [""];
    expect(today).toContain('tabindex="0"');
  });

  it("marks the one highlighted card, and what sits on it follows", async () => {
    const plain = await render("en", <Card>3</Card>);
    expect(plain).toContain('data-slot="card"');
    expect(plain).not.toContain("data-highlight=");
    const highlighted = await render(
      "en",
      <Card highlight>
        <IconChip />
      </Card>,
    );
    expect(highlighted).toContain('data-highlight=""');
    expect(highlighted).toContain("in-data-highlight:bg-white/22");
  });

  it("turns a list row into a link when asked", async () => {
    const html = await render(
      "en",
      <Item render={<a href="/review" />}>
        Review <Badge>Waiting</Badge>
      </Item>,
    );
    expect(html).toMatch(/^<a [^>]*href="\/review"/);
    expect(html).toContain('data-slot="item"');
    expect(html).toContain('data-slot="badge"');
    // The tag darkens with its row.
    expect(html).toContain("group/item");
    expect(html).toContain("group-hover/item:bg-block");
  });

  it("marks a page as entering, and staggers what is inside", async () => {
    const html = await render(
      "en",
      <Entrance>
        <p className="enter-rise" style={enterStyle(2)} />
      </Entrance>,
    );
    expect(html).toContain('data-entering=""');
    expect(html).toContain("--enter-index:2");
    expect(enterStyle(1, { step: 60, delay: 200 })).toEqual({
      "--enter-index": 1,
      "--enter-step": "60ms",
      "--enter-delay": "200ms",
    });
  });

  it("renders a table with real table elements", async () => {
    const html = await render(
      "en",
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>Sara</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    for (const tag of ["<table", "<thead", "<tbody", "<tr", "<th", "<td"]) {
      expect(html).toContain(tag);
    }
  });
});
