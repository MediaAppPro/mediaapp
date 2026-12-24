// What a person chooses on this device: the colour scheme and the language.
// Both are kept in localStorage. Signed in, the profile's choices apply and
// are kept here too (see profile.ts).
import {
  COLOR_SCHEMES,
  type ColorScheme,
  LOCALES,
  type Locale,
} from "@mediaapp/shared";

/** Follow the system, or one scheme chosen. */
export const THEMES = COLOR_SCHEMES;
export type Theme = ColorScheme;

/**
 * Where the colour scheme is kept. `index.html` reads the same key before
 * the first paint, so the page never flashes in the wrong scheme.
 */
export const THEME_KEY = "mediaapp.theme";

/** Where the language is kept. */
export const LOCALE_KEY = "mediaapp.locale";

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The browser's storage, or nothing outside a browser or when it is blocked. */
export function deviceStore(): Store | undefined {
  if (typeof document === "undefined") return undefined;
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** What is kept under `key`, or null, also when storage is blocked. */
export function read(store: Store | undefined, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Keeps `value` under `key`; null removes it. */
export function write(
  store: Store | undefined,
  key: string,
  value: string | null,
) {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    // Storage is full or blocked: the choice lasts until the page is closed.
  }
}

/**
 * The colour scheme the page has now. `index.html` has already applied the
 * saved one, so this is also what is saved.
 */
export function themeOf(root: Pick<Element, "classList">): Theme {
  if (root.classList.contains("light")) return "light";
  if (root.classList.contains("dark")) return "dark";
  return "system";
}

export function saveTheme(store: Store | undefined, theme: Theme): void {
  write(store, THEME_KEY, theme === "system" ? null : theme);
}

/**
 * Applies a colour scheme: the `light` or `dark` class on the root element,
 * or neither to follow the system (see the theme in `packages/ui`).
 */
export function applyTheme(root: Pick<Element, "classList">, theme: Theme) {
  root.classList.toggle("light", theme === "light");
  root.classList.toggle("dark", theme === "dark");
}

/** The saved language, to put ahead of the browser's own preferences. */
export function readLocale(store: Store | undefined): Locale[] {
  const saved = read(store, LOCALE_KEY);
  return LOCALES.filter((locale) => locale === saved);
}

export function saveLocale(store: Store | undefined, locale: Locale): void {
  write(store, LOCALE_KEY, locale);
}
