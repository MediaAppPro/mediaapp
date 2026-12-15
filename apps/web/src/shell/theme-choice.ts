import { useContext, useSyncExternalStore } from "react";
import {
  type Theme,
  applyTheme,
  deviceStore,
  saveTheme,
  themeOf,
} from "../preferences.ts";
import { ProfileSaver } from "../profile-saver.ts";

/** Everything that shows the colour scheme, told when it changes. */
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells everything that shows the colour scheme that it has changed. */
export function themeChanged(): void {
  for (const listener of listeners) listener();
}

/** The colour scheme the page has now: the class on the root element. */
function shown(): Theme {
  return typeof document === "undefined"
    ? "system"
    : themeOf(document.documentElement);
}

/**
 * The colour scheme shown, and the way to choose another: it is applied at
 * once and kept on this device, and in the profile when someone is signed
 * in. The account menu, the "More" sheet and the profile page offer it, and
 * each shows a choice made in another. When the profile refuses the choice,
 * it is still shown until the app loads again, and `onUnsaved` hears why.
 */
export function useThemeChoice(
  onUnsaved?: (error: unknown) => void,
): [Theme, (theme: Theme) => void] {
  const save = useContext(ProfileSaver);
  const theme = useSyncExternalStore(subscribe, shown, (): Theme => "system");
  const choose = (next: Theme) => {
    saveTheme(deviceStore(), next);
    applyTheme(document.documentElement, next);
    themeChanged();
    save?.({ colorScheme: next }).catch((error: unknown) => onUnsaved?.(error));
  };
  return [theme, choose];
}
