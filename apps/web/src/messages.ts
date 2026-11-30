import type { Locale } from "./locale.ts";

export const messages = {
  en: { "app.name": "MediaApp", "app.status": "Under construction" },
  ar: { "app.name": "MediaApp", "app.status": "قيد الإنشاء" },
} satisfies Record<Locale, Record<string, string>>;
