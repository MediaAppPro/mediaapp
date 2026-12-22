import { LOCALES } from "@mediaapp/shared";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type { Theme } from "../preferences.ts";

/** The colour schemes in the order they are offered, each with its icon. */
export const APPEARANCES = [
  { theme: "light", Icon: SunIcon },
  { theme: "dark", Icon: MoonIcon },
  { theme: "system", Icon: MonitorIcon },
] as const satisfies readonly { theme: Theme; Icon: typeof SunIcon }[];

/**
 * Whether the languages fit side by side in the account menu. With more of
 * them the row leads to the profile page, which lists them all.
 */
export function languagesFit(count: number = LOCALES.length): boolean {
  return count <= 3;
}

/**
 * Someone's initials: the first letters of their first and last names, or
 * one letter in a script whose letters join.
 */
export function personInitials(name: string): string {
  const words = name.trim().split(/\s+/u);
  const letter = (word: string | undefined) =>
    /[\p{L}\p{N}]/u.exec(word ?? "")?.[0] ?? "";
  const first = letter(words[0]);
  const joins =
    /\p{L}/u.test(first) &&
    first.toLocaleUpperCase() === first.toLocaleLowerCase();
  const last = joins || words.length < 2 ? "" : letter(words.at(-1));
  return (first + last).toLocaleUpperCase();
}
