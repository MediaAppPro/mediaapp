// The Trash view beside the list of all items (#91, sections 4 and 5):
// items in the trash, most recently trashed first. An item comes back with
// Restore; owners and admins may remove it for good. A member restores only
// the items they created. Core empties the trash after 30 days.
import {
  type Item,
  type ItemPage as Page,
  type Role,
  TRASH_DAYS,
  itemRoutes,
} from "@mediaapp/shared";
import {
  Button,
  EmptyState,
  Item as Row,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { Failed, Loading } from "../pages/states.tsx";
import { type ItemAbilities, itemAbilities, mayTrash } from "./data.ts";
import { ItemFailure, type Refusal, explainRefusal } from "./failure.tsx";
import { RemoveDialog } from "./item.tsx";
import { formatMoment } from "./labels.ts";
import { ItemsHeader } from "./nav.tsx";

const route = getRouteApi("/items/trash");

function Header() {
  const { t } = useTranslation();
  return (
    <ItemsHeader
      header={(actions) => (
        <PageHeader
          title={t("app.items.trash")}
          description={t("app.items.trash.description", { count: TRASH_DAYS })}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/**
 * The trashed items with the actions the viewer may take on each; an action
 * they may not take is not shown. Each handler rejects with what the server
 * answered.
 */
export function TrashList(props: {
  page: Page;
  abilities: ItemAbilities;
  viewer: { userId?: string; role: Role };
  api?: Api;
  onRestore: (item: Item) => Promise<void>;
  onRemove: (item: Item) => Promise<void>;
  onMore: (cursor: string) => Promise<Page>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { page, abilities } = props;
  const [failure, setFailure] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Item | null>(null);
  const [asked, setAsked] = useState<Item | null>(null);
  const [more, setMore] = useState({
    of: page,
    items: [] as Item[],
    cursor: page.nextCursor,
  });
  if (more.of !== page) {
    setMore({ of: page, items: [], cursor: page.nextCursor });
  }
  const seen = new Set(page.items.map((item) => item.id));
  const items = [
    ...page.items,
    ...more.items.filter((item) => !seen.has(item.id)),
  ];
  const run = (step: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    step()
      .catch(async (error: unknown) =>
        setFailure(
          props.api
            ? await explainRefusal(props.api, error)
            : { error, items: new Map() },
        ),
      )
      .finally(() => setBusy(false));
  };

  return (
    <>
      <Header />
      <ItemFailure refusal={failure} />
      {items.length === 0 ? (
        <EmptyState
          title={t("app.items.trash.empty.title")}
          description={t("app.items.trash.empty")}
        />
      ) : (
        <ItemGroup
          role="list"
          aria-label={t("app.items.trash")}
          aria-busy={busy}
        >
          {items.map((item) => {
            const restorable = mayTrash(abilities, props.viewer, item);
            return (
              <Row key={item.id} role="listitem" className="flex-wrap">
                <ItemContent className="basis-48">
                  <ItemTitle className="flex">
                    <Link
                      to="/items/$itemId"
                      params={{ itemId: item.id }}
                      className="flex min-inline-0 hover:underline"
                    >
                      <bdi className="min-inline-0 truncate">{item.title}</bdi>
                    </Link>
                  </ItemTitle>
                  <ItemDescription>
                    {t("app.items.trash.since", {
                      date: formatMoment(
                        locale,
                        item.trashedAt ?? item.updatedAt,
                      ),
                    })}
                  </ItemDescription>
                </ItemContent>
                {restorable || abilities.delete ? (
                  <div className="flex gap-2">
                    {restorable ? (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        aria-label={t("app.items.restore.label", {
                          title: item.title,
                        })}
                        onClick={() => run(() => props.onRestore(item))}
                      >
                        <RotateCcwIcon aria-hidden="true" />
                        {t("app.items.restore")}
                      </Button>
                    ) : null}
                    {abilities.delete ? (
                      <Button
                        variant="destructive"
                        disabled={busy}
                        aria-label={t("app.items.remove.label", {
                          title: item.title,
                        })}
                        onClick={() => {
                          setAsked(item);
                          setRemoving(item);
                        }}
                      >
                        {t("app.items.remove")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </Row>
            );
          })}
        </ItemGroup>
      )}
      {more.cursor ? (
        <div>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              const cursor = more.cursor;
              if (!cursor) return;
              run(async () => {
                const next = await props.onMore(cursor);
                setMore((current) => ({
                  ...current,
                  items: [...current.items, ...next.items],
                  cursor: next.nextCursor,
                }));
              });
            }}
          >
            {t("app.items.more")}
          </Button>
        </div>
      ) : null}
      <RemoveDialog
        open={removing !== null}
        title={asked?.title ?? ""}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        onConfirm={() => {
          const item = removing;
          setRemoving(null);
          if (item) run(() => props.onRemove(item));
        }}
      />
    </>
  );
}

export function TrashPage() {
  const page = route.useLoaderData();
  const { api, permissions, role, user } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <TrashList
      page={page}
      api={api}
      abilities={itemAbilities(permissions)}
      viewer={{ role, ...(user ? { userId: user.id } : {}) }}
      onRestore={async (item) => {
        await api(itemRoutes.restoreItem, { params: { itemId: item.id } });
        await router.invalidate();
      }}
      onRemove={async (item) => {
        await api(itemRoutes.deleteItem, { params: { itemId: item.id } });
        await router.invalidate();
      }}
      onMore={(cursor) =>
        api(itemRoutes.listTrash, { query: { cursor } as never })
      }
    />
  );
}

export function TrashLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function TrashFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
