// The item page (#91, section 5): the title and the description edited in
// place, its type, programme, season and episode, what it was made from and what was made
// from it, the panels of enabled modules, and its history.
import {
  EPISODE_MAX,
  ITEM_DESCRIPTION_MAX,
  ITEM_TITLE_MAX,
  type HistoryWorkspace,
  type Item,
  type ItemHistoryEntry,
  type ItemPatch,
  type Role,
  SEASON_MAX,
  type VisibleWorkspace,
  TRASH_DAYS,
  itemRoutes,
} from "@mediaapp/shared";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Item as Row,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  Textarea,
  useLocale,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import {
  CopyPlusIcon,
  LayoutGridIcon,
  PencilIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import type { TFunction } from "i18next";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { Failure } from "../pages/entry.tsx";
import { Failed, Loading } from "../pages/states.tsx";
import { workspaceName } from "../workspace-admin.ts";
import { Choice, NONE } from "./choice.tsx";
import {
  type ItemAbilities,
  type ItemHistoryPage,
  type ItemPageData,
  entryName,
  itemAbilities,
  mayTrash,
  moveTargets,
  offered,
  showsHome,
} from "./data.ts";
import { ItemFailure, type Refusal, explainRefusal } from "./failure.tsx";
import {
  formatMoment,
  kindName,
  numbering,
  programmeOf,
  autoDirection,
} from "./labels.ts";
import { useMorePages } from "./more.ts";
import { WrittenTitle } from "./nav.tsx";
import {
  type AskWorkflow,
  type NewTypeInput,
  NewTypeField,
  askWorkflow,
  refusesType,
  useNewType,
} from "./new-type.tsx";
import { type ItemPanelSlot, ItemPanels } from "./panels.tsx";
import { ItemWorkflow } from "./workflow.tsx";

const route = getRouteApi("/items/$itemId");

/** A part of the page under a heading of its own. */
function Section(props: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{props.title}</h2>
        {props.actions}
      </div>
      {props.children}
    </section>
  );
}

/** The title, and in its place the field that changes it. */
function TitleHeader(props: {
  item: Item;
  editable: boolean;
  description: ReactNode;
  actions: ReactNode;
  onRename: (title: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(props.item.title);
  const [busy, setBusy] = useState(false);
  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = title.trim();
          if (next === "" || next === props.item.title) {
            setEditing(false);
            return;
          }
          setBusy(true);
          props
            .onRename(next)
            .then(() => setEditing(false))
            .catch(() => {})
            .finally(() => setBusy(false));
        }}
      >
        <Input
          autoFocus
          aria-label={t("app.items.title.label")}
          value={title}
          {...autoDirection(title)}
          maxLength={ITEM_TITLE_MAX}
          onChange={(event) => setTitle(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setTitle(props.item.title);
              setEditing(false);
            }
          }}
          className="min-inline-0 flex-1 basis-60 text-base font-semibold"
        />
        <Button
          type="submit"
          disabled={busy || title.trim() === ""}
          aria-busy={busy}
        >
          {t("app.items.save")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setTitle(props.item.title);
            setEditing(false);
          }}
        >
          {t("app.items.cancel")}
        </Button>
      </form>
    );
  }
  return (
    <PageHeader
      title={<WrittenTitle text={props.item.title} />}
      description={props.description}
    >
      {props.editable ? (
        <Button
          variant="secondary"
          onClick={() => {
            setTitle(props.item.title);
            setEditing(true);
          }}
        >
          <PencilIcon aria-hidden="true" />
          {t("app.items.rename")}
        </Button>
      ) : null}
      {props.actions}
    </PageHeader>
  );
}

/**
 * The description, and in its place the field that changes it. Saved empty,
 * the item has none. Without one, only those who may write it see anything.
 */
function DescriptionText(props: {
  item: Item;
  editable: boolean;
  onSave: (description: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { description } = props.item;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (editing && props.editable) {
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = text.trim() || null;
          if (next === description) {
            setEditing(false);
            return;
          }
          setBusy(true);
          props
            .onSave(next)
            .then(() => setEditing(false))
            .catch(() => {})
            .finally(() => setBusy(false));
        }}
      >
        <Textarea
          autoFocus
          aria-label={t("app.items.about.label")}
          value={text}
          {...autoDirection(text)}
          maxLength={ITEM_DESCRIPTION_MAX}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(false);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {t("app.items.save")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setEditing(false)}
          >
            {t("app.items.cancel")}
          </Button>
        </div>
      </form>
    );
  }
  if (description === null && !props.editable) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      {description === null ? null : (
        // Aligned with the page, whatever the description's own script.
        <p className="max-inline-full text-sm break-words whitespace-pre-line">
          <bdi>{description}</bdi>
        </p>
      )}
      {props.editable ? (
        <Button
          variant="secondary"
          onClick={() => {
            setText(description ?? "");
            setEditing(true);
          }}
        >
          <PencilIcon aria-hidden="true" />
          {t(
            description === null
              ? "app.items.about.add"
              : "app.items.about.edit",
          )}
        </Button>
      ) : null}
    </div>
  );
}

/** A whole number field, empty for none. */
function NumberField(props: {
  label: string;
  value: string;
  max: number;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="ps-4 text-sm font-medium">
        {props.label}
      </label>
      <Input
        id={id}
        inputMode="numeric"
        value={props.value}
        disabled={props.disabled}
        maxLength={String(props.max).length}
        onChange={(event) => props.onChange(event.currentTarget.value.trim())}
        className="inline-32"
      />
    </div>
  );
}

const asNumber = (value: string): number | null =>
  value === "" ? null : Number(value);

const validNumber = (value: string, max: number) =>
  value === "" || (/^\d+$/.test(value) && Number(value) <= max);

/** Type, programme, season and episode. */
function Details(props: {
  item: Item;
  data: ItemPageData;
  editable: boolean;
  /** The home workspace, where the organization has several. */
  home?: ReactNode;
  onChange: (patch: ItemPatch) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { item, data } = props;
  const [season, setSeason] = useState(item.season?.toString() ?? "");
  const [episode, setEpisode] = useState(item.episode?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const run = (patch: ItemPatch) => {
    setBusy(true);
    props
      .onChange(patch)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  // Season and episode belong to an item in a programme that was not made
  // from another item.
  const numbered = item.programmeId !== null && item.madeFromId === null;
  const changed =
    season !== (item.season?.toString() ?? "") ||
    episode !== (item.episode?.toString() ?? "");
  const valid =
    validNumber(season, SEASON_MAX) && validNumber(episode, EPISODE_MAX);
  const disabled = !props.editable || busy;
  return (
    <Card>
      {props.home}
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label={t("app.items.type")}
          none={t("app.items.none")}
          value={item.typeId ?? NONE}
          disabled={disabled}
          options={offered(data.types, item.typeId).map((entry) => ({
            value: entry.id,
            label: entryName(t, "type", entry),
          }))}
          onChange={(value) => run({ typeId: value === NONE ? null : value })}
        />
        <Choice
          label={t("app.items.programme")}
          none={t("app.items.none")}
          value={item.programmeId ?? NONE}
          disabled={disabled}
          options={offered(data.programmes, item.programmeId).map(
            (programme) => ({ value: programme.id, label: programme.name }),
          )}
          onChange={(value) =>
            run({ programmeId: value === NONE ? null : value })
          }
        />
      </div>
      {numbered ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!changed || !valid) return;
            run({ season: asNumber(season), episode: asNumber(episode) });
          }}
        >
          <NumberField
            label={t("app.items.season")}
            value={season}
            max={SEASON_MAX}
            disabled={disabled}
            onChange={setSeason}
          />
          <NumberField
            label={t("app.items.episode")}
            value={episode}
            max={EPISODE_MAX}
            disabled={disabled}
            onChange={setEpisode}
          />
          {props.editable ? (
            <Button
              type="submit"
              variant="secondary"
              disabled={busy || !changed || !valid}
            >
              {t("app.items.save")}
            </Button>
          ) : null}
        </form>
      ) : item.programmeId !== null ? (
        <p className="text-sm text-muted-foreground">
          {t("app.items.numbering.derived")}
        </p>
      ) : null}
    </Card>
  );
}

/**
 * The item's home workspace (#105, section 7): its name, or "Another
 * workspace" where the viewer cannot open it, and for owners and admins
 * the way to move it.
 */
function HomeWorkspace(props: {
  item: Item;
  /** The workspaces the viewer can open, as the bootstrap lists them. */
  workspaces: readonly VisibleWorkspace[];
  /** Where it may be moved; none for anyone but owners and admins. */
  targets: readonly VisibleWorkspace[];
  onMove: (workspaceId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { homeWorkspace } = props.item;
  const archived =
    homeWorkspace !== null &&
    props.workspaces.some(
      (workspace) =>
        workspace.number === homeWorkspace.number && workspace.archived,
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="flex min-inline-0 flex-wrap items-center gap-x-2 gap-y-1 ps-1 text-sm">
        <span className="text-muted-foreground">
          {t("app.items.workspace")}
        </span>
        {/* Aligned with the page, whatever the name's own script. */}
        <span className="min-inline-0 font-medium break-words">
          <bdi>
            {homeWorkspace
              ? workspaceName(t, homeWorkspace)
              : t("app.items.history.another_workspace")}
          </bdi>
        </span>
        {archived ? <Badge>{t("app.workspaces.archived")}</Badge> : null}
      </p>
      {props.targets.length > 0 ? (
        <MoveDialog
          item={props.item}
          targets={props.targets}
          onMove={props.onMove}
        />
      ) : null}
    </div>
  );
}

/** "Move to another workspace": a choice of the open ones, then the move. */
function MoveDialog(props: {
  item: Item;
  targets: readonly VisibleWorkspace[];
  onMove: (workspaceId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState(NONE);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const missingId = useId();
  // Every opening starts clean: after a move, the old target is the
  // item's home and is no longer offered.
  const show = (next: boolean) => {
    if (busy) return;
    setOpen(next);
    if (next) {
      setTarget(NONE);
      setMissing(false);
      setFailure(null);
    }
  };
  return (
    <Dialog open={open} onOpenChange={show}>
      <Button variant="secondary" data-move-item onClick={() => show(true)}>
        <LayoutGridIcon aria-hidden="true" />
        {t("app.items.move")}
      </Button>
      <DialogContent>
        <form
          noValidate
          className="flex min-inline-0 flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (target === NONE) {
              setMissing(true);
              return;
            }
            setFailure(null);
            setBusy(true);
            props
              .onMove(target)
              .then(() => setOpen(false))
              .catch((error: unknown) => setFailure(error))
              .finally(() => setBusy(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("app.items.move")}</DialogTitle>
            <DialogDescription>
              {t("app.items.move.description", {
                title: `\u2068${props.item.title}\u2069`,
              })}
            </DialogDescription>
          </DialogHeader>
          {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
          <div className="flex flex-col gap-2">
            <Choice
              label={t("app.items.workspace")}
              none={t("app.items.move.choose")}
              value={target}
              disabled={busy}
              options={props.targets.map((workspace) => ({
                value: workspace.id,
                label: workspaceName(t, workspace),
              }))}
              onChange={(value) => {
                setTarget(value);
                setMissing(false);
              }}
            />
            {missing ? (
              <p
                id={missingId}
                role="alert"
                className="ps-4 text-sm text-destructive"
              >
                {t("app.items.move.missing")}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <DialogClose
              disabled={busy}
              render={<Button type="button" variant="secondary" />}
            >
              {t("app.items.cancel")}
            </DialogClose>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {t(busy ? "app.items.move.moving" : "app.items.move.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A link to an item by its title, with "in the trash" where it is. */
function ItemRow(props: { item: Item; meta?: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const { item } = props;
  return (
    <>
      <Row render={<Link to="/items/$itemId" params={{ itemId: item.id }} />}>
        <ItemContent>
          <ItemTitle className="flex">
            <bdi className="min-inline-0 truncate">{item.title}</bdi>
          </ItemTitle>
          {props.meta ? <ItemDescription>{props.meta}</ItemDescription> : null}
        </ItemContent>
        {item.trashedAt ? <Badge>{t("app.items.in_trash")}</Badge> : null}
      </Row>
      {props.children}
    </>
  );
}

/** What was made from an item, by kind, each with what was made from it. */
function Derived(props: {
  parentId: string;
  data: ItemPageData;
  nested?: boolean;
}) {
  const { t } = useTranslation();
  const { data } = props;
  const children = data.lineage.derived.filter(
    (item) => item.madeFromId === props.parentId,
  );
  if (children.length === 0) return null;
  const byKind = new Map<string, typeof children>();
  for (const child of children) {
    const kind = child.madeFromKindId ?? "";
    byKind.set(kind, [...(byKind.get(kind) ?? []), child]);
  }
  // In the order of the organization's kinds.
  const order = data.kinds.map((kind) => kind.id);
  const groups = [...byKind].sort(
    ([a], [b]) => order.indexOf(a) - order.indexOf(b),
  );
  if (props.nested) {
    return (
      <div className="flex flex-col border-s ps-3 ms-4">
        {children.map((child) => (
          <ItemRow
            key={child.id}
            item={child}
            meta={kindName(t, data.kinds, child.madeFromKindId)}
          >
            <Derived parentId={child.id} data={data} nested />
          </ItemRow>
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {groups.map(([kind, items]) => (
        <div key={kind} className="flex flex-col gap-1">
          <h3 className="ps-1 text-sm font-medium text-muted-foreground">
            {kindName(t, data.kinds, kind)}
          </h3>
          <ItemGroup>
            {items.map((child) => (
              <ItemRow key={child.id} item={child}>
                <Derived parentId={child.id} data={data} nested />
              </ItemRow>
            ))}
          </ItemGroup>
        </div>
      ))}
    </div>
  );
}

/** What an item made from this one starts with. */
interface NewFromItem extends NewTypeInput {
  title: string;
  madeFromKindId: string;
}

/**
 * "Make a new item from this": a title, how it is made from this one, and a
 * type if it has one.
 */
function MakeFrom(props: {
  item: Item;
  data: ItemPageData;
  workflowOf: AskWorkflow;
  onMake: (input: NewFromItem) => Promise<void>;
}) {
  const { t } = useTranslation();
  const type = useNewType(props.workflowOf);
  const kinds = offered(props.data.kinds);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState(kinds[0]?.id ?? NONE);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (next) {
          setTitle("");
          setKind(kinds[0]?.id ?? NONE);
          type.reset();
        }
      }}
    >
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <CopyPlusIcon aria-hidden="true" />
        {t("app.items.make_from")}
      </Button>
      <DialogContent>
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim() === "" || kind === NONE || !type.ready) return;
            setBusy(true);
            type.refuse(null);
            props
              .onMake({
                title: title.trim(),
                madeFromKindId: kind,
                ...type.input,
              })
              .then(() => setOpen(false))
              .catch(type.refuse)
              .finally(() => setBusy(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("app.items.make_from")}</DialogTitle>
            <DialogDescription>
              {t("app.items.make_from.description", {
                title: props.item.title,
              })}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={t("app.items.title.label")}
            placeholder={t("app.items.title.label")}
            value={title}
            {...autoDirection(title)}
            maxLength={ITEM_TITLE_MAX}
            onChange={(event) => setTitle(event.currentTarget.value)}
          />
          <div>
            <Choice
              label={t("app.items.kind")}
              none={t("app.items.kind.choose")}
              value={kind}
              options={kinds.map((entry) => ({
                value: entry.id,
                label: entryName(t, "kind", entry),
              }))}
              onChange={setKind}
            />
          </div>
          <NewTypeField types={props.data.types} type={type} disabled={busy} />
          <DialogFooter>
            <DialogClose
              disabled={busy}
              render={<Button type="button" variant="secondary" />}
            >
              {t("app.items.cancel")}
            </DialogClose>
            <Button
              type="submit"
              disabled={
                busy || title.trim() === "" || kind === NONE || !type.ready
              }
              aria-busy={busy}
            >
              {t("app.items.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A change's value in words. */
function valueText(
  t: TFunction,
  data: ItemPageData,
  field: string,
  value: string | number | null,
): string {
  if (value === null) return t("app.items.none");
  if (field === "typeId") {
    return entryName(
      t,
      "type",
      data.types.find((e) => e.id === value),
    );
  }
  if (field === "madeFromKindId") {
    return entryName(
      t,
      "kind",
      data.kinds.find((e) => e.id === value),
    );
  }
  if (field === "programmeId") {
    return (
      programmeOf(data.programmes, String(value))?.name ??
      t("app.items.deleted")
    );
  }
  if (field === "madeFromId") {
    const known = [
      ...data.lineage.sources.map((source) => source.item),
      ...data.lineage.derived,
    ].find((item) => item?.id === value);
    return known?.title ?? t("app.items.another");
  }
  return String(value);
}

/** One side of a move: the workspace, or "another workspace" when hidden. */
function placeText(t: TFunction, side: HistoryWorkspace): string {
  return side.workspace
    ? workspaceName(t, side.workspace)
    : t("app.items.history.another_workspace");
}

const FIELDS = [
  "title",
  "description",
  "typeId",
  "programmeId",
  "season",
  "episode",
  "madeFromId",
  "madeFromKindId",
] as const;

/** Who changed what, and when, latest first. */
function History(props: {
  entries: readonly ItemHistoryEntry[];
  data: ItemPageData;
  viewerId?: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (props.entries.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("app.items.history.none")}
      </p>
    );
  }
  const who = (actorId: string | null) => {
    if (actorId === null) return t("app.items.history.nobody");
    if (actorId === props.viewerId) return t("app.items.history.you");
    return props.data.people.get(actorId) ?? t("app.items.history.member");
  };
  return (
    <ol className="flex flex-col">
      {props.entries.map((entry) => {
        const { changes } = entry;
        const created = changes["title"]?.old === null;
        const trashed = changes["trashedAt"];
        const lines = created
          ? [t("app.items.history.created")]
          : [
              ...(trashed
                ? [
                    t(
                      trashed.new === null
                        ? "app.items.history.restored"
                        : "app.items.history.trashed",
                    ),
                  ]
                : []),
              ...(entry.move
                ? [
                    t("app.items.history.moved", {
                      from: placeText(t, entry.move.from),
                      to: placeText(t, entry.move.to),
                    }),
                  ]
                : []),
              ...FIELDS.flatMap((field) => {
                const change = changes[field];
                if (!change) return [];
                return [
                  t("app.items.history.change", {
                    field: t(`app.items.field.${field}`),
                    old: valueText(t, props.data, field, change.old),
                    new: valueText(t, props.data, field, change.new),
                  }),
                ];
              }),
            ];
        return (
          <li
            key={entry.id}
            className="flex flex-col gap-0.5 border-be py-3 last:border-be-0"
          >
            <span className="text-sm">
              <bdi className="font-medium">{who(entry.actorId)}</bdi>
              <span className="text-muted-foreground">
                {t("app.items.list.separator")}
                {formatMoment(locale, entry.at)}
              </span>
            </span>
            {lines.map((line, index) => (
              <bdi
                key={index}
                className="block text-sm break-words text-muted-foreground"
              >
                {line}
              </bdi>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

/** Asked before an item is removed for good. */
function RemoveDialog(props: {
  open: boolean;
  title: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("app.items.remove.title", { title: props.title })}
          </DialogTitle>
          <DialogDescription>
            {t("app.items.remove.description")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>
            {t("app.items.cancel")}
          </DialogClose>
          <Button variant="destructive" onClick={props.onConfirm}>
            {t("app.items.remove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { RemoveDialog };

/**
 * The page's content. Each handler rejects with what the server answered;
 * the page shows the refusal.
 */
export function ItemView(props: {
  data: ItemPageData;
  abilities: ItemAbilities;
  viewer: { userId?: string; role: Role };
  panels: readonly ItemPanelSlot[];
  api?: Api;
  /** The workspaces the viewer can open, as the bootstrap lists them. */
  workspaces?: readonly VisibleWorkspace[];
  /** Whether the organization has more than one open workspace. */
  severalWorkspaces?: boolean;
  onUpdate: (patch: ItemPatch) => Promise<void>;
  /** Moves the item to another workspace, by its id. */
  onMove?: (workspaceId: string) => Promise<void>;
  /** Whether a new item of a type starts a workflow. */
  workflowOf: AskWorkflow;
  onMake: (input: NewFromItem) => Promise<void>;
  onTrash: () => Promise<void>;
  onRestore: () => Promise<void>;
  onRemove: () => Promise<void>;
  /** Reads the page again, once its workflow has moved. */
  onWorkflowChanged: () => Promise<void>;
  /** The history entries from `cursor` on, older than those shown. */
  onMoreHistory: (cursor: string) => Promise<ItemHistoryPage>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { data, abilities } = props;
  const { item } = data.lineage;
  const workspaces = props.workspaces ?? [];
  const [failure, setFailure] = useState<Refusal | null>(null);
  const [removing, setRemoving] = useState(false);
  const trashed = item.trashedAt !== null;
  const editable = abilities.update && !trashed;
  const trashable = mayTrash(abilities, props.viewer, item);
  const refuse = async (error: unknown) =>
    setFailure(
      props.api
        ? await explainRefusal(props.api, error)
        : { error, items: new Map() },
    );
  const attempt = (step: () => Promise<void>) => async () => {
    setFailure(null);
    try {
      await step();
    } catch (error) {
      if (!refusesType(error)) await refuse(error);
      throw error;
    }
  };
  // The older history, until the page is read again.
  const older = useMorePages(
    data,
    data.historyCursor,
    props.onMoreHistory,
    (error) => {
      void refuse(error);
    },
  );
  const programme = programmeOf(data.programmes, item.programmeId);
  const description = [programme?.name, programme ? numbering(t, item) : ""]
    .filter(Boolean)
    .join(t("app.items.list.separator"));
  const [source] = data.lineage.sources;
  const actions = trashed ? null : (
    <>
      {abilities.create ? (
        <MakeFrom
          item={item}
          data={data}
          workflowOf={props.workflowOf}
          onMake={(input) => attempt(() => props.onMake(input))()}
        />
      ) : null}
      {trashable ? (
        <Button
          variant="secondary"
          onClick={() => void attempt(props.onTrash)().catch(() => {})}
        >
          <Trash2Icon aria-hidden="true" />
          {t("app.items.trash.move")}
        </Button>
      ) : null}
    </>
  );

  return (
    <>
      <div>
        <Link
          to="/items"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          {t("app.items.back")}
        </Link>
      </div>
      <TitleHeader
        key={item.title}
        item={item}
        editable={editable}
        description={description}
        actions={actions}
        onRename={(title) => attempt(() => props.onUpdate({ title }))()}
      />
      <DescriptionText
        item={item}
        editable={editable}
        onSave={(text) =>
          attempt(() => props.onUpdate({ description: text }))()
        }
      />
      {trashed ? (
        <Card>
          <p className="text-sm">
            {t("app.items.trashed", {
              date: formatMoment(locale, item.trashedAt ?? item.updatedAt),
              count: TRASH_DAYS,
            })}
          </p>
          {trashable || abilities.delete ? (
            <div className="flex flex-wrap gap-2">
              {trashable ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void attempt(props.onRestore)().catch(() => {})
                  }
                >
                  <RotateCcwIcon aria-hidden="true" />
                  {t("app.items.restore")}
                </Button>
              ) : null}
              {abilities.delete ? (
                <Button variant="destructive" onClick={() => setRemoving(true)}>
                  {t("app.items.remove")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </Card>
      ) : null}
      <ItemFailure refusal={failure} />
      <Details
        key={`${item.version}`}
        item={item}
        data={data}
        editable={editable}
        home={
          showsHome(item, workspaces, props.severalWorkspaces) ? (
            <HomeWorkspace
              item={item}
              workspaces={workspaces}
              targets={
                props.onMove
                  ? moveTargets(item, workspaces, props.viewer.role)
                  : []
              }
              onMove={props.onMove ?? (async () => {})}
            />
          ) : undefined
        }
        onChange={(patch) => attempt(() => props.onUpdate(patch))()}
      />
      {props.api && data.workflow ? (
        <ItemWorkflow
          itemId={item.id}
          data={data.workflow}
          people={data.people}
          viewerId={props.viewer.userId}
          api={props.api}
          onChanged={props.onWorkflowChanged}
        />
      ) : null}
      <Section title={t("app.items.made_from")}>
        {source ? (
          source.item ? (
            <ItemGroup>
              <ItemRow
                item={source.item}
                meta={kindName(t, data.kinds, source.kindId)}
              />
            </ItemGroup>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("app.items.made_from.deleted", {
                kind: kindName(t, data.kinds, source.kindId),
              })}
            </p>
          )
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("app.items.made_from.none")}
          </p>
        )}
      </Section>
      <Section
        title={t("app.items.made_from_this")}
        actions={
          data.lineage.derived.length > 0 ? (
            <Link
              to="/items"
              search={{ madeFrom: item.id }}
              className="text-sm text-muted-foreground hover:text-foreground"
            >
              {t("app.items.made_from_this.list")}
            </Link>
          ) : null
        }
      >
        {data.lineage.derived.length > 0 ? (
          <Derived parentId={item.id} data={data} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("app.items.made_from_this.none")}
          </p>
        )}
      </Section>
      <ItemPanels panels={props.panels} itemId={item.id} />
      <Section title={t("app.items.history")}>
        <History
          entries={[
            ...data.history,
            ...older.pages.flatMap((page) => page.entries),
          ]}
          data={data}
          {...(props.viewer.userId ? { viewerId: props.viewer.userId } : {})}
        />
        {older.cursor ? (
          <div>
            <Button
              variant="secondary"
              disabled={older.loading}
              aria-busy={older.loading}
              onClick={() => {
                setFailure(null);
                older.more();
              }}
            >
              {t(older.loading ? "app.loading" : "app.items.history.more")}
            </Button>
          </div>
        ) : null}
      </Section>
      <RemoveDialog
        open={removing}
        title={item.title}
        onOpenChange={setRemoving}
        onConfirm={() => {
          setRemoving(false);
          void attempt(props.onRemove)().catch(() => {});
        }}
      />
    </>
  );
}

/** The page at `/items/$itemId`, with its changes sent to the server. */
export function ItemPage() {
  const data = route.useLoaderData();
  const {
    api,
    permissions,
    role,
    user,
    itemPanels,
    workspace,
    workspaces,
    severalWorkspaces,
  } = route.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  const itemId = data.lineage.item.id;
  const abilities = itemAbilities(permissions);
  return (
    <ItemView
      // A fresh page per item: nothing typed, refused or failed on one item
      // stays on the next.
      key={itemId}
      data={data}
      api={api}
      // A new item's home is the current workspace: a member in none makes
      // none from this one (#105, section 7).
      abilities={{
        ...abilities,
        create: abilities.create && workspace !== undefined,
      }}
      viewer={{ role, ...(user ? { userId: user.id } : {}) }}
      panels={itemPanels}
      workspaces={workspaces}
      severalWorkspaces={severalWorkspaces}
      onUpdate={async (patch) => {
        await api(itemRoutes.updateItem, { params: { itemId }, body: patch });
        await router.invalidate();
      }}
      onMove={async (workspaceId) => {
        await api(itemRoutes.moveItem, {
          params: { itemId },
          body: { workspaceId },
        });
        await router.invalidate();
      }}
      workflowOf={askWorkflow(api, workspace?.id)}
      onMake={async (input) => {
        const made = await api(itemRoutes.createItem, {
          body: { ...input, madeFromId: itemId },
        });
        await router.navigate({
          to: "/items/$itemId",
          params: { itemId: made.id },
        });
      }}
      onTrash={async () => {
        await api(itemRoutes.trashItem, { params: { itemId } });
        await router.invalidate();
      }}
      onRestore={async () => {
        await api(itemRoutes.restoreItem, { params: { itemId } });
        await router.invalidate();
      }}
      onRemove={async () => {
        await api(itemRoutes.deleteItem, { params: { itemId } });
        await router.navigate({ to: "/items/trash", replace: true });
      }}
      onWorkflowChanged={() => router.invalidate()}
      onMoreHistory={(cursor) =>
        api(itemRoutes.listItemHistory, {
          params: { itemId },
          query: { cursor },
        })
      }
    />
  );
}

export function ItemLoading() {
  return <Loading />;
}

export function ItemFailed({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("app.items.item")} />
      <Failed error={error} />
    </>
  );
}
