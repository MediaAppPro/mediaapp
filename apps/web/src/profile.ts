// The profile's language and colour scheme (#50). Before signing in, the
// app follows the device: the choice kept in its storage, or the browser's
// languages. Once someone signs in, the profile's choices apply and are kept
// on the device too, so the next visit opens in them before the session is
// read. A change made while signed in is saved to the profile
// (`ProfileSaver`).
import type { SessionUser } from "@mediaapp/shared";
import type { i18n } from "i18next";
import { loadLanguage } from "./language.ts";
import {
  type Store,
  applyTheme,
  deviceStore,
  saveLocale,
  saveTheme,
} from "./preferences.ts";
import { themeChanged } from "./shell/theme-choice.ts";

/** Where the colour scheme is shown and both choices are kept. */
export interface DeviceTarget {
  /** The page's root element; absent outside a browser. */
  root?: Pick<Element, "classList">;
  store?: Store;
}

function browserTarget(): DeviceTarget {
  if (typeof document === "undefined") return {};
  const store = deviceStore();
  return { root: document.documentElement, ...(store ? { store } : {}) };
}

/**
 * Applies the profile's choices after signing in, and keeps them on this
 * device. A choice the profile does not have leaves the device's own. A
 * language whose messages do not arrive is left out: the app stays in the
 * one it is shown in.
 */
export async function applyProfile(
  instance: i18n,
  user: Pick<SessionUser, "locale" | "colorScheme">,
  target: DeviceTarget = browserTarget(),
): Promise<void> {
  const { locale, colorScheme } = user;
  if (colorScheme) {
    if (target.root) applyTheme(target.root, colorScheme);
    saveTheme(target.store, colorScheme);
    themeChanged();
  }
  if (locale && (await loadLanguage(instance, locale))) {
    saveLocale(target.store, locale);
    if (instance.language !== locale) await instance.changeLanguage(locale);
  }
}
