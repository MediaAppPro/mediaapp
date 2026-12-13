// A refusal on the items pages, in words. Two refusals name items: a taken
// episode number names the item that holds it, and a numbering change that
// would clash lists the items that would share a number. Both link to them.
import type { Item } from "@mediaapp/shared";
import { Link } from "@tanstack/react-router";
import { Trans, useTranslation } from "react-i18next";
import { type Api, ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { itemsById } from "./data.ts";

export const EPISODE_TAKEN = "error.item.episode_taken";
export const NUMBERING_CLASH = "error.programme.numbering_clash";

/** A refusal, with the items it names. */
export interface Refusal {
  error: unknown;
  /** The named items by id; null for one that no longer exists. */
  items: ReadonlyMap<string, Item | null>;
}

/** The clashes a refused numbering change lists. */
function clashesOf(error: ApiError): { episode: number; itemIds: string[] }[] {
  const { clashes } = error.params;
  if (!Array.isArray(clashes)) return [];
  return clashes.flatMap((clash) => {
    if (typeof clash !== "object" || clash === null || Array.isArray(clash)) {
      return [];
    }
    const { episode, itemIds } = clash as Record<string, unknown>;
    if (typeof episode !== "number" || !Array.isArray(itemIds)) return [];
    return [
      {
        episode,
        itemIds: itemIds.filter((id): id is string => typeof id === "string"),
      },
    ];
  });
}

/** The ids of the items a refusal names. */
function namedIds(error: unknown): string[] {
  if (!(error instanceof ApiError)) return [];
  if (error.code === EPISODE_TAKEN) {
    const { itemId } = error.params;
    return typeof itemId === "string" ? [itemId] : [];
  }
  if (error.code === NUMBERING_CLASH) {
    return clashesOf(error).flatMap((clash) => clash.itemIds);
  }
  return [];
}

/**
 * Reads the items a refusal names, so that it can link to them by title.
 * If they cannot be read, the refusal is still shown, without the titles.
 */
export async function explainRefusal(
  api: Api,
  error: unknown,
): Promise<Refusal> {
  const ids = namedIds(error);
  if (ids.length === 0) return { error, items: new Map() };
  const items = await itemsById(api, ids).catch(
    () => new Map<string, Item | null>(),
  );
  return { error, items };
}

/** A link to an item, by its title. */
function ItemLink(props: { id: string; title?: string; children?: never }) {
  const { t } = useTranslation();
  return (
    <Link
      to="/items/$itemId"
      params={{ itemId: props.id }}
      className="font-medium underline underline-offset-4"
    >
      <bdi>{props.title ?? t("app.items.untitled")}</bdi>
    </Link>
  );
}

/** The refusal's sentence, with links to the items it names. */
export function RefusalMessage({ refusal }: { refusal: Refusal }) {
  const { t } = useTranslation();
  const { error, items } = refusal;
  if (error instanceof ApiError && error.code === EPISODE_TAKEN) {
    const { episode, itemId } = error.params;
    const holder = typeof itemId === "string" ? items.get(itemId) : undefined;
    if (typeof itemId !== "string" || holder === null) {
      return <>{errorMessage(t, error)}</>;
    }
    return (
      <Trans
        t={t}
        i18nKey="app.items.error.episode_taken.by"
        values={{ episode }}
        components={{
          item: (
            <ItemLink
              id={itemId}
              {...(holder ? { title: holder.title } : {})}
            />
          ),
        }}
      />
    );
  }
  if (error instanceof ApiError && error.code === NUMBERING_CLASH) {
    const clashes = clashesOf(error);
    return (
      <>
        <span className="block">{errorMessage(t, error)}</span>
        <ul className="mbs-1 flex flex-col gap-1">
          {clashes.map((clash) => (
            <li key={clash.episode}>
              {t("app.items.episode.number", { episode: clash.episode })}
              {t("app.items.list.colon")}
              {clash.itemIds.map((id, index) => {
                const item = items.get(id);
                return (
                  <span key={id}>
                    {index > 0 ? t("app.items.list.comma") : null}
                    {item === null ? (
                      t("app.items.deleted")
                    ) : (
                      <ItemLink
                        id={id}
                        {...(item ? { title: item.title } : {})}
                      />
                    )}
                  </span>
                );
              })}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return <>{errorMessage(t, error)}</>;
}

/**
 * A refusal in the alert the pages show failures in. A block of its own,
 * not `Failure`'s paragraph: a clash is a list.
 */
export function ItemFailure({ refusal }: { refusal: Refusal | null }) {
  if (!refusal) return null;
  return (
    <div
      role="alert"
      className="rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      <RefusalMessage refusal={refusal} />
    </div>
  );
}
