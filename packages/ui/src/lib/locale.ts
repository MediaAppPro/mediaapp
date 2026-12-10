import { LOCALES, type Locale } from "@mediaapp/shared";
import type { DayPickerLocale } from "react-day-picker";
import { ar, enUS } from "react-day-picker/locale";
import { useTranslation } from "react-i18next";

/** The calendar's month and day names, week start and labels. */
const calendarLocales: Readonly<Record<Locale, DayPickerLocale>> = {
  en: enUS,
  ar,
};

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
 * Digits are Latin (0-9) in every language, in numbers, dates and times
 * (`ui-direction-f.md`, section 3). Left alone, `Intl` writes Arabic-Indic
 * digits for some Arabic locales, such as `ar-SA` and `ar-IQ`, so every
 * formatter is made here, with the digits pinned. ESLint refuses `Intl`
 * formatters and `toLocaleString` anywhere else.
 */
export const DIGITS = "latn";

/** `Intl.NumberFormat` for a language, with Latin digits. */
export function numberFormat(
  locale: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, {
    ...options,
    numberingSystem: DIGITS,
  });
}

/** `Intl.DateTimeFormat` for a language, with Latin digits. */
export function dateTimeFormat(
  locale: string,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, {
    ...options,
    numberingSystem: DIGITS,
  });
}

/**
 * How a calendar column is headed in a language, or nothing to keep the
 * calendar's own two letters ("Mo").
 */
export function weekdayNameOf(
  locale: Locale,
): ((day: Date) => string) | undefined {
  if (!narrowWeekdays.has(locale)) return undefined;
  const format = dateTimeFormat(locale, { weekday: "narrow" });
  return (day) => format.format(day);
}

/** Formats a day the way the language writes it: "December 10, 2026". */
export function formatDay(locale: Locale, day: Date): string {
  return dateTimeFormat(locale, { dateStyle: "long" }).format(day);
}
