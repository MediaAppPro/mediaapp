import { LOCALES, type Locale } from "@mediaapp/shared";

export type { Locale };

const rtl: ReadonlySet<Locale> = new Set(["ar"]);

/** Picks the first supported locale from the browser's preferences. */
export function resolveLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const language = tag.toLowerCase().split("-")[0];
    const match = LOCALES.find((locale) => locale === language);
    if (match) return match;
  }
  return "en";
}

export function directionOf(locale: Locale): "ltr" | "rtl" {
  return rtl.has(locale) ? "rtl" : "ltr";
}
