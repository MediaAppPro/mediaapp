/** The languages every user-facing string ships in. */
export const LOCALES = ["en", "ar"] as const;
export type Locale = (typeof LOCALES)[number];
