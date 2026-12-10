// The shared components in English and Arabic (#41). No browser is needed: React
// renders to a string. What only a browser shows (where a menu opens, which
// arrow key moves forward) is checked by hand on the web app's preview page.
import { LOCALES, type Locale } from "@mediaapp/shared";
import i18next from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import {
  Button,
  Calendar,
  DatePicker,
  Dialog,
  DialogFooter,
  DirectionProvider,
  DropdownMenuShortcut,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  UI_NAMESPACE,
  formatDay,
  uiMessages,
} from "./index.ts";
import { numeralsOf } from "./lib/locale.ts";
import type { Messages } from "./web-module.ts";

const day = new Date(2026, 11, 10);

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
    const html = await render("en", <Button variant="outline">Save</Button>);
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

  it("uses the same digits in the calendar as in a written date", async () => {
    for (const locale of LOCALES) {
      const digits = new Intl.NumberFormat(locale, { useGrouping: false });
      const html = await render(
        locale,
        <Calendar mode="single" defaultMonth={day} today={day} />,
      );
      expect(html).toContain(`>${digits.format(17)}</button>`);
      expect(formatDay(locale, day)).toContain(digits.format(2026));
      expect(html).toContain(digits.format(2026));
      expect(
        new Intl.NumberFormat(locale).resolvedOptions().numberingSystem,
      ).toBe(numeralsOf(locale));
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
