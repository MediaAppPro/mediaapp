import type { Locale } from "@mediaapp/shared";
import { UI_NAMESPACE } from "@mediaapp/ui";
import type { i18n } from "i18next";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { APP_NAMESPACE } from "./i18n.ts";
import { deviceStore, saveLocale } from "./preferences.ts";
import { ProfileSaver } from "./profile-saver.ts";

/**
 * Loads a language's messages before anything is shown in it: the app's,
 * the shared components' and those of every module loaded so far. A file
 * that failed before is asked for again. Resolves to whether the app's own
 * messages arrived, without which the app cannot be shown in that language;
 * a module's that do not arrive leave it shown by its keys, as at startup.
 */
export async function loadLanguage(
  instance: i18n,
  locale: Locale,
): Promise<boolean> {
  const loaded = instance.options.ns;
  const namespaces =
    typeof loaded === "string" ? [loaded] : [...(loaded ?? [])];
  const missing = namespaces.filter(
    (namespace) => !instance.hasResourceBundle(locale, namespace),
  );
  // Reloading, so that a file that did not arrive before is asked again.
  if (missing.length > 0) await instance.reloadResources([locale], missing);
  return [APP_NAMESPACE, UI_NAMESPACE].every((namespace) =>
    instance.hasResourceBundle(locale, namespace),
  );
}

/**
 * Changes the language in place and keeps the choice on this device, and in
 * the profile when someone is signed in. The new language's messages load
 * first; only when they arrived does everything shown re-render in it, and
 * the page's direction follow in `Providers`. Resolves to false when they
 * did not arrive: the language stays as it was, the choice is not kept, and
 * the caller says so. When the profile refuses the choice, it is still
 * shown until the app loads again, and `onUnsaved` hears why.
 */
export function useChooseLocale(
  onUnsaved?: (error: unknown) => void,
): (locale: Locale) => Promise<boolean> {
  const { i18n } = useTranslation();
  const save = useContext(ProfileSaver);
  return async (locale) => {
    if (!(await loadLanguage(i18n, locale))) return false;
    saveLocale(deviceStore(), locale);
    await i18n.changeLanguage(locale);
    save?.({ locale }).catch((error: unknown) => onUnsaved?.(error));
    return true;
  };
}
