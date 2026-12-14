// How the items pages name things: a programme with its season and episode,
// what an item was made from, a moment.
import type { Item, ItemListEntry, Programme } from "@mediaapp/shared";
import { dateTimeFormat } from "@mediaapp/ui";
import type { TFunction } from "i18next";
import { entryName } from "./data.ts";

/** "Season 5 · Episode 45", either part alone, or nothing. */
export function numbering(
  t: TFunction,
  item: Pick<Item, "season" | "episode">,
): string {
  const parts = [
    item.season === null
      ? null
      : t("app.items.season.number", { season: item.season }),
    item.episode === null
      ? null
      : t("app.items.episode.number", { episode: item.episode }),
  ].filter((part): part is string => part !== null);
  return parts.join(t("app.items.list.separator"));
}

export function programmeOf(
  programmes: readonly Programme[],
  id: string | null,
): Programme | undefined {
  return id === null ? undefined : programmes.find((p) => p.id === id);
}

export function entryOf(
  entries: readonly ItemListEntry[],
  id: string | null,
): ItemListEntry | undefined {
  return id === null ? undefined : entries.find((entry) => entry.id === id);
}

/** The name of an item's type, or nothing. */
export function typeName(
  t: TFunction,
  types: readonly ItemListEntry[],
  item: Pick<Item, "typeId">,
): string {
  return entryName(t, "type", entryOf(types, item.typeId));
}

/** The name of the kind an item was made with, or nothing. */
export function kindName(
  t: TFunction,
  kinds: readonly ItemListEntry[],
  kindId: string | null,
): string {
  return entryName(t, "kind", entryOf(kinds, kindId));
}

/** A day and a time, as the language writes them, with Latin digits. */
export function formatMoment(locale: string, moment: string): string {
  return dateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(moment));
}

/** A day, short: "Dec 10, 2026". */
export function formatShortDay(locale: string, moment: string): string {
  return dateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(moment),
  );
}

/**
 * A text field holding a title or a name follows the direction of what is
 * written in it. Empty, it keeps the page's, so its placeholder sits where
 * the page's lines start.
 */
export function autoDirection(value: string): { dir?: "auto" } {
  return value === "" ? {} : { dir: "auto" };
}
