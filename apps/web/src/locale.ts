export const locales = ["en", "ar"] as const;
export type Locale = (typeof locales)[number];

const rtl: ReadonlySet<Locale> = new Set(["ar"]);

/** Picks the first supported locale from the browser's preferences. */
export function resolveLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const language = tag.toLowerCase().split("-")[0];
    const match = locales.find((locale) => locale === language);
    if (match) return match;
  }
  return "en";
}

export function directionOf(locale: Locale): "ltr" | "rtl" {
  return rtl.has(locale) ? "rtl" : "ltr";
}
