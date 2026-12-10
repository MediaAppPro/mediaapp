import type { Locale } from "@mediaapp/shared";
import { useTranslation } from "react-i18next";
import { deviceStore, saveLocale } from "./preferences.ts";

/**
 * Changes the language in place and keeps the choice on this device. The new
 * language's messages load, then everything shown re-renders; the page's
 * direction follows in `Providers`.
 */
export function useChooseLocale(): (locale: Locale) => void {
  const { i18n } = useTranslation();
  return (locale) => {
    saveLocale(deviceStore(), locale);
    void i18n.changeLanguage(locale);
  };
}
