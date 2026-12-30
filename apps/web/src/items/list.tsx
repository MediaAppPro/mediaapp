// The list of all items (#91, section 5): search, filters, a new item from a
// title, and the next page on request. Sorted by last update; with search
// text, best match first.
import {
  ITEM_DESCRIPTION_MAX,
  ITEM_TITLE_MAX,
  type Item,
  type ItemInput,
  type ListedItem,
  itemRoutes,
} from "@mediaapp/shared";
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Item as Row,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  useLocale,
  useSmallScreen,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { Failed, Loading } from "../pages/states.tsx";
import { Choice, NONE } from "./choice.tsx";
import {
  type ItemListData,
  type ItemSearch,
  entryName,
  itemAbilities,
  loadItemPage,
} from "./data.ts";
import { ItemFailure, type Refusal, explainRefusal } from "./failure.tsx";
import {
  formatShortDay,
  kindName,
  numbering,
  programmeOf,
  typeName,
  autoDirection,
} from "./labels.ts";
import { useMorePages } from "./more.ts";
import { ItemsHeader } from "./nav.tsx";
import {
  type AskWorkflow,
  type NewTypeInput,
  NewTypeField,
  askWorkflow,
  refusesType,
  useNewType,
} from "./new-type.tsx";

const route = getRouteApi("/items");

function Header(props: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <ItemsHeader
      actions={props.children}
      header={(actions) => (
        <PageHeader
          title={t("app.items.title")}
          description={t("app.items.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/** What the form above the list makes an item from. */
type NewItem = Pick<ItemInput, "title" | "description"> & NewTypeInput;

/**
 * A new item from a title, and a description and a type if there are any;
 * the rest is set on the item page.
 */
function CreateItem(props: {
  types: ItemListData["types"];
  workflowOf: AskWorkflow;
  onCreate: (input: NewItem) => Promise<void>;
}) {
  const { t } = useTranslation();
  const type = useNewType(props.workflowOf);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const label = t("app.items.create.label");
  const about = t("app.items.create.about");
  return (
    <form
      className="flex flex-wrap items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "" || busy || !type.ready) return;
        setBusy(true);
        type.refuse(null);
        props
          .onCreate({
            title: title.trim(),
            ...(description.trim() ? { description: description.trim() } : {}),
            ...type.input,
          })
          .then(() => {
            setTitle("");
            setDescription("");
            type.reset();
          })
          .catch(type.refuse)
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex min-inline-0 flex-1 basis-60 flex-col gap-2">
        <Input
          aria-label={label}
          placeholder={label}
          value={title}
          {...autoDirection(title)}
          maxLength={ITEM_TITLE_MAX}
          onChange={(event) => setTitle(event.currentTarget.value)}
        />
        <Textarea
          aria-label={about}
          placeholder={about}
          value={description}
          {...autoDirection(description)}
          maxLength={ITEM_DESCRIPTION_MAX}
          rows={1}
          onChange={(event) => setDescription(event.currentTarget.value)}
        />
        <NewTypeField types={props.types} type={type} disabled={busy} />
      </div>
      <Button
        type="submit"
        disabled={busy || title.trim() === "" || !type.ready}
        aria-busy={busy}
      >
        <PlusIcon aria-hidden="true" />
        {t(busy ? "app.items.create.adding" : "app.items.create")}
      </Button>
    </form>
  );
}

/** The filters without one of them. */
function without(search: ItemSearch, key: keyof ItemSearch): ItemSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([name]) => name !== key),
  ) as ItemSearch;
}

/**
 * The search box and the filters. The season is offered only once a
 * programme is chosen: a season number belongs to a programme.
 */
export function ItemFilters(props: {
  data: Pick<ItemListData, "types" | "kinds" | "programmes" | "related">;
  search: ItemSearch;
  onChange: (search: ItemSearch) => void;
}) {
  const { t } = useTranslation();
  const { data, search, onChange } = props;
  const [text, setText] = useState(search.q ?? "");
  // The words this box last sent, and the words the address last had. When
  // the address changes from elsewhere (the filters cleared), the box shows
  // what it now says; its own change leaves what is being typed alone.
  const [sent, setSent] = useState(search.q ?? "");
  const [seen, setSeen] = useState(search.q ?? "");
  if ((search.q ?? "") !== seen) {
    setSeen(search.q ?? "");
    if ((search.q ?? "") !== sent) {
      setText(search.q ?? "");
      setSent(search.q ?? "");
    }
  }
  const [season, setSeason] = useState(
    search.season === undefined ? "" : String(search.season),
  );
  const switchLabel = useId();
  // Typing waits a moment before the list is asked for again.
  useEffect(() => {
    const wanted = text.trim();
    if (wanted === (search.q ?? "")) return;
    const timer = setTimeout(() => {
      const rest = without(search, "q");
      setSent(wanted);
      onChange(wanted === "" ? rest : { ...rest, q: wanted });
    }, 300);
    return () => clearTimeout(timer);
  }, [text, search, onChange]);

  const set = (key: keyof ItemSearch, value: string | undefined) => {
    let next =
      value === undefined || value === NONE
        ? without(search, key)
        : { ...search, [key]: key === "noSource" ? true : value };
    // Another programme's seasons are not this one's.
    if (key === "programme") {
      next = without(next, "season");
      setSeason("");
    }
    onChange(next);
  };

  const madeFrom = search.madeFrom
    ? data.related.get(search.madeFrom)
    : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute inset-s-4 inset-bs-1/2 block-4.5 inline-4.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={t("app.items.search")}
          placeholder={t("app.items.search")}
          value={text}
          maxLength={200}
          onChange={(event) => setText(event.currentTarget.value)}
          className="ps-11"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label={t("app.items.type")}
          none={t("app.items.filter.any")}
          value={search.type ?? NONE}
          options={data.types.map((entry) => ({
            value: entry.id,
            label: entryName(t, "type", entry),
          }))}
          onChange={(value) => set("type", value)}
        />
        <Choice
          label={t("app.items.programme")}
          none={t("app.items.filter.any")}
          value={search.programme ?? NONE}
          options={data.programmes.map((programme) => ({
            value: programme.id,
            label: programme.name,
          }))}
          onChange={(value) => set("programme", value)}
        />
        {search.programme ? (
          <Input
            inputMode="numeric"
            aria-label={t("app.items.season")}
            placeholder={t("app.items.season")}
            value={season}
            maxLength={4}
            className="inline-32"
            onChange={(event) => {
              const value = event.currentTarget.value.trim();
              setSeason(value);
              if (value === "") set("season", undefined);
              else if (/^\d{1,4}$/.test(value)) {
                onChange({ ...search, season: Number(value) });
              }
            }}
          />
        ) : null}
        <Choice
          label={t("app.items.kind")}
          none={t("app.items.filter.any")}
          value={search.kind ?? NONE}
          options={data.kinds.map((entry) => ({
            value: entry.id,
            label: entryName(t, "kind", entry),
          }))}
          onChange={(value) => set("kind", value)}
        />
        <span className="inline-flex min-block-11 items-center gap-2 ps-2">
          <Switch
            aria-labelledby={switchLabel}
            checked={search.noSource === true}
            onCheckedChange={(checked) =>
              set("noSource", checked ? "true" : undefined)
            }
          />
          <span id={switchLabel} className="text-sm">
            {t("app.items.filter.no_source")}
          </span>
        </span>
        {search.madeFrom ? (
          <Badge className="min-block-11 gap-2 ps-4 pe-1">
            <span className="min-inline-0 truncate">
              {t("app.items.filter.made_from")}{" "}
              <bdi>{madeFrom ? madeFrom.title : t("app.items.deleted")}</bdi>
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("app.items.filter.clear_made_from")}
              onClick={() => set("madeFrom", undefined)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </Badge>
        ) : null}
      </div>
    </div>
  );
}

/** What an item was made from: the kind, and the source or "deleted". */
function MadeFrom(props: {
  item: Item;
  data: Pick<ItemListData, "kinds" | "related">;
}) {
  const { t } = useTranslation();
  const { item, data } = props;
  if (item.madeFromId === null) return null;
  const source = data.related.get(item.madeFromId);
  return (
    <div className="flex min-inline-0 flex-col items-start">
      {source ? (
        <Link
          to="/items/$itemId"
          params={{ itemId: source.id }}
          className="flex max-inline-full hover:underline"
        >
          <bdi className="min-inline-0 truncate">{source.title}</bdi>
        </Link>
      ) : (
        <span className="text-muted-foreground">{t("app.items.deleted")}</span>
      )}
      <span className="text-xs text-muted-foreground">
        {kindName(t, data.kinds, item.madeFromKindId)}
      </span>
    </div>
  );
}

function ItemTable(props: {
  items: readonly ListedItem[];
  data: Pick<ItemListData, "types" | "kinds" | "programmes" | "related">;
  depth: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { data } = props;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("app.items.item")}</TableHead>
          <TableHead scope="col">{t("app.items.type")}</TableHead>
          <TableHead scope="col">{t("app.items.programme")}</TableHead>
          <TableHead scope="col">{t("app.items.made_from")}</TableHead>
          {props.depth ? (
            <TableHead scope="col">{t("app.items.depth")}</TableHead>
          ) : null}
          <TableHead scope="col">{t("app.items.created")}</TableHead>
          <TableHead scope="col">{t("app.items.updated")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.items.map((item) => {
          const programme = programmeOf(data.programmes, item.programmeId);
          return (
            <TableRow key={item.id}>
              <TableCell className="max-inline-96 whitespace-normal">
                <Link
                  to="/items/$itemId"
                  params={{ itemId: item.id }}
                  className="font-medium hover:underline"
                >
                  <bdi>{item.title}</bdi>
                </Link>
              </TableCell>
              <TableCell>{typeName(t, data.types, item)}</TableCell>
              <TableCell>
                {programme ? (
                  <div className="flex flex-col items-start">
                    <bdi>{programme.name}</bdi>
                    <span className="text-xs text-muted-foreground">
                      {numbering(t, item)}
                    </span>
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="max-inline-72">
                <MadeFrom item={item} data={data} />
              </TableCell>
              {props.depth ? (
                <TableCell>
                  {item.depth === undefined ? null : (
                    <Badge>{item.depth}</Badge>
                  )}
                </TableCell>
              ) : null}
              <TableCell className="text-muted-foreground">
                {formatShortDay(locale, item.createdAt)}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {formatShortDay(locale, item.updatedAt)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Below 1024px: a row per item, with its title and one line under it. */
function ItemCards(props: {
  items: readonly ListedItem[];
  data: Pick<ItemListData, "types" | "kinds" | "programmes" | "related">;
  depth: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { data } = props;
  return (
    <ItemGroup role="list" aria-label={t("app.items.title")}>
      {props.items.map((item) => {
        const programme = programmeOf(data.programmes, item.programmeId);
        const line = [
          typeName(t, data.types, item),
          programme
            ? [programme.name, numbering(t, item)]
                .filter(Boolean)
                .join(t("app.items.list.separator"))
            : "",
          formatShortDay(locale, item.updatedAt),
        ]
          .filter(Boolean)
          .join(t("app.items.list.separator"));
        return (
          <Row
            key={item.id}
            role="listitem"
            render={<Link to="/items/$itemId" params={{ itemId: item.id }} />}
          >
            <ItemContent>
              <ItemTitle className="flex">
                <bdi className="min-inline-0 truncate">{item.title}</bdi>
              </ItemTitle>
              <ItemDescription>{line}</ItemDescription>
            </ItemContent>
            {props.depth && item.depth !== undefined ? (
              <Badge
                aria-label={t("app.items.depth.of", { depth: item.depth })}
              >
                {item.depth}
              </Badge>
            ) : null}
          </Row>
        );
      })}
    </ItemGroup>
  );
}

/** Whether any filter, or search text, narrows the list. */
const filtered = (search: ItemSearch) => Object.keys(search).length > 0;

/**
 * The list with its filters. `onCreate` and `onMore` reject with what the
 * server answered.
 */
export function ItemList(props: {
  data: ItemListData;
  canCreate: boolean;
  onSearch: (search: ItemSearch) => void;
  onCreate: (input: NewItem) => Promise<void>;
  /** Whether a new item of a type starts a workflow. */
  workflowOf: AskWorkflow;
  onMore: (
    cursor: string,
  ) => Promise<Pick<ItemListData, "items" | "nextCursor" | "related">>;
  api?: Api;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const { data } = props;
  const [failure, setFailure] = useState<Refusal | null>(null);
  const refuse = async (error: unknown) =>
    setFailure(
      props.api
        ? await explainRefusal(props.api, error)
        : { error, items: new Map() },
    );
  // The pages after the first, until the first changes.
  const more = useMorePages(data, data.nextCursor, props.onMore, (error) => {
    void refuse(error);
  });
  const seen = new Set(data.items.map((item) => item.id));
  const items = [
    ...data.items,
    ...more.pages
      .flatMap((page) => page.items)
      .filter((item) => !seen.has(item.id)),
  ];
  const all = {
    ...data,
    related: new Map([
      ...data.related,
      ...more.pages.flatMap((page) => [...page.related]),
    ]),
  };
  const depth = data.search.madeFrom !== undefined;

  return (
    <>
      <Header />
      {props.canCreate ? (
        <CreateItem
          types={data.types}
          workflowOf={props.workflowOf}
          onCreate={async (input) => {
            setFailure(null);
            try {
              await props.onCreate(input);
            } catch (error) {
              if (!refusesType(error)) await refuse(error);
              throw error;
            }
          }}
        />
      ) : null}
      <ItemFilters
        key={data.search.programme ?? ""}
        data={all}
        search={data.search}
        onChange={props.onSearch}
      />
      <ItemFailure refusal={failure} />
      {items.length === 0 ? (
        filtered(data.search) ? (
          <EmptyState
            title={t("app.items.empty.filtered.title")}
            description={t("app.items.empty.filtered")}
          >
            <Button variant="secondary" onClick={() => props.onSearch({})}>
              {t("app.items.filter.clear")}
            </Button>
          </EmptyState>
        ) : (
          <EmptyState
            title={t("app.items.empty.title")}
            description={t(
              props.canCreate ? "app.items.empty" : "app.items.empty.none",
            )}
          />
        )
      ) : small ? (
        <ItemCards items={items} data={all} depth={depth} />
      ) : (
        <ItemTable items={items} data={all} depth={depth} />
      )}
      {more.cursor ? (
        <div>
          <Button
            variant="secondary"
            disabled={more.loading}
            aria-busy={more.loading}
            onClick={() => {
              setFailure(null);
              more.more();
            }}
          >
            {t(more.loading ? "app.loading" : "app.items.more")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** The page at `/items`, with its changes sent to the server. */
export function ItemsPage() {
  const data = route.useLoaderData();
  const { api, permissions, workspace } = route.useRouteContext();
  const navigate = route.useNavigate();
  const router = useRouter();
  if (!api) return null;
  return (
    <ItemList
      data={data}
      api={api}
      // A new item's home is the current workspace: a member in none
      // reads items and adds none (#105, section 7).
      canCreate={itemAbilities(permissions).create && workspace !== undefined}
      onSearch={(search) => void navigate({ search, replace: true })}
      onCreate={async (input) => {
        await api(itemRoutes.createItem, { body: input });
        await router.invalidate();
      }}
      workflowOf={askWorkflow(api, workspace?.id)}
      onMore={(cursor) => loadItemPage(api, data.search, cursor)}
    />
  );
}

export function ItemsLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function ItemsFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
