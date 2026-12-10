import { LOCALES, type Locale } from "@mediaapp/shared";
import type { DayPickerLocale, Numerals } from "react-day-picker";
import { ar, enUS } from "react-day-picker/locale";
import { useTranslation } from "react-i18next";

/** The calendar's month and day names, week start and labels. */
const calendarLocales: Readonly<Record<Locale, DayPickerLocale>> = {
  en: enUS,
  ar,
};

/** The digit sets the calendar can draw that a locale may ask for. */
const calendarNumerals: readonly Numerals[] = ["latn", "arab", "arabext"];

/**
 * Languages whose short weekday names are too long for a calendar column.
 * Their columns are headed by one letter; the full name stays in the label
 * read by screen readers.
 */
const narrowWeekdays: ReadonlySet<Locale> = new Set(["ar"]);

/** The language being shown, from the translator around the component. */
export function useLocale(): Locale {
  const { i18n } = useTranslation();
  return LOCALES.find((locale) => locale === i18n.language) ?? "en";
}

/** The calendar locale for a language. */
export function calendarLocaleOf(locale: Locale): DayPickerLocale {
  return calendarLocales[locale];
}

/**
 * The digits `Intl` uses for a language, so the calendar grid and a date
 * formatted with `Intl.DateTimeFormat` show the same digits.
 */
export function numeralsOf(locale: Locale): Numerals {
  const system = new Intl.NumberFormat(locale).resolvedOptions()
    .numberingSystem;
  return calendarNumerals.find((numerals) => numerals === system) ?? "latn";
}

/**
 * How a calendar column is headed in a language, or nothing to keep the
 * calendar's own two letters ("Mo").
 */
export function weekdayNameOf(
  locale: Locale,
): ((day: Date) => string) | undefined {
  if (!narrowWeekdays.has(locale)) return undefined;
  const format = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  return (day) => format.format(day);
}

/** Formats a day the way the language writes it: "December 10, 2026". */
export function formatDay(locale: Locale, day: Date): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(day);
}
