import { useState } from "react";
import {
  type Theme,
  applyTheme,
  deviceStore,
  saveTheme,
  themeOf,
} from "../preferences.ts";

/**
 * The colour scheme shown, and the way to choose another: it is applied at
 * once and kept on this device. The account menu and the "More" sheet both
 * offer it.
 */
export function useThemeChoice(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() =>
    typeof document === "undefined"
      ? "system"
      : themeOf(document.documentElement),
  );
  const choose = (next: Theme) => {
    setTheme(next);
    saveTheme(deviceStore(), next);
    applyTheme(document.documentElement, next);
  };
  return [theme, choose];
}
