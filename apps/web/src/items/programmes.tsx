// The Programmes view beside the list of all items, and a programme's page
// (#91, section 5): its seasons, each read on demand a page at a time in
// episode order, its name and episode numbering for owners and admins, and
// a new item with the next free episode number the server proposes.
import {
  EPISODE_MAX,
  EPISODE_NUMBERINGS,
  type EpisodeNumbering,
  ITEM_TITLE_MAX,
  type ItemPage,
  PROGRAMME_NAME_MAX,
  type Programme,
  type ProgrammeSeason,
  SEASON_MAX,
  itemRoutes,
  programmeRoutes,
} from "@mediaapp/shared";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Item as Row,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  PageHeader,
  SegmentedControl,
  SegmentedControlItem,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  Link,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Api } from "../api.ts";
import { Failed, Loading } from "../pages/states.tsx";
import {
  type ItemAbilities,
  type ProgrammePageData,
  type Proposal,
  currentProposal,
  itemAbilities,
  latestSeason,
  loadNextEpisode,
  loadSeasonPage,
  proposedEpisode,
} from "./data.ts";
import { ItemFailure, type Refusal, explainRefusal } from "./failure.tsx";
import { typeName, autoDirection } from "./labels.ts";
import { useMorePages } from "./more.ts";
import { ItemsHeader, WrittenTitle } from "./nav.tsx";
import {
  type AskWorkflow,
  type NewTypeInput,
  NewTypeField,
  askWorkflow,
  refusesType,
  useNewType,
} from "./new-type.tsx";

/** What the form on a programme's page makes an item from. */
interface NewEpisode extends NewTypeInput {
  title: string;
  season: number | null;
  episode: number | null;
}

const listRoute = getRouteApi("/items/programmes");
const pageRoute = getRouteApi("/items/programmes/$programmeId");

function ListHeader() {
  const { t } = useTranslation();
  return (
    <ItemsHeader
      header={(actions) => (
        <PageHeader
          title={t("app.items.programmes")}
          description={t("app.items.programmes.description")}
        >
          {actions}
        </PageHeader>
      )}
    />
  );
}

/** A refusal with the items it names, or as it is without an API. */
async function refusalOf(api: Api | undefined, error: unknown) {
  return api ? explainRefusal(api, error) : { error, items: new Map() };
}

/** The organization's programmes, and a new one for owners and admins. */
export function ProgrammeList(props: {
  programmes: readonly Programme[];
  canManage: boolean;
  api?: Api;
  onCreate: (name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Refusal | null>(null);
  const label = t("app.items.programmes.create.label");
  return (
    <>
      <ListHeader />
      {props.canManage ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() === "" || busy) return;
            setBusy(true);
            setFailure(null);
            props
              .onCreate(name.trim())
              .then(() => setName(""))
              .catch(async (error: unknown) =>
                setFailure(await refusalOf(props.api, error)),
              )
              .finally(() => setBusy(false));
          }}
        >
          <Input
            aria-label={label}
            placeholder={label}
            value={name}
            {...autoDirection(name)}
            maxLength={PROGRAMME_NAME_MAX}
            onChange={(event) => setName(event.currentTarget.value)}
            className="min-inline-0 flex-1 basis-60"
          />
          <Button
            type="submit"
            disabled={busy || name.trim() === ""}
            aria-busy={busy}
          >
            <PlusIcon aria-hidden="true" />
            {t("app.items.programmes.create")}
          </Button>
        </form>
      ) : null}
      <ItemFailure refusal={failure} />
      {props.programmes.length === 0 ? (
        <EmptyState
          title={t("app.items.programmes.empty.title")}
          description={t(
            props.canManage
              ? "app.items.programmes.empty"
              : "app.items.programmes.empty.member",
          )}
        />
      ) : (
        <ItemGroup role="list" aria-label={t("app.items.programmes")}>
          {props.programmes.map((programme) => (
            <Row
              key={programme.id}
              role="listitem"
              render={
                <Link
                  to="/items/programmes/$programmeId"
                  params={{ programmeId: programme.id }}
                />
              }
            >
              <ItemContent>
                <ItemTitle className="flex">
                  <bdi className="min-inline-0 truncate">{programme.name}</bdi>
                </ItemTitle>
                <ItemDescription>
                  {t(`app.items.numbering.${programme.episodeNumbering}`)}
                </ItemDescription>
              </ItemContent>
              {programme.archivedAt ? (
                <Badge>{t("app.items.archived")}</Badge>
              ) : null}
            </Row>
          ))}
        </ItemGroup>
      )}
    </>
  );
}

export function ProgrammesPage() {
  const { programmes } = listRoute.useLoaderData();
  const { api, permissions } = listRoute.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  return (
    <ProgrammeList
      programmes={programmes}
      api={api}
      canManage={itemAbilities(permissions).manage}
      onCreate={async (name) => {
        await api(programmeRoutes.createProgramme, { body: { name } });
        await router.invalidate();
      }}
    />
  );
}

export function ProgrammesLoading() {
  return (
    <>
      <ListHeader />
      <Loading />
    </>
  );
}

export function ProgrammesFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <ListHeader />
      <Failed error={error} />
    </>
  );
}

/** A labelled field of a form. */
function Labelled(props: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="ps-4 text-sm font-medium">
        {props.label}
      </label>
      {props.children(id)}
    </div>
  );
}

/** The programme's name and episode numbering, for owners and admins. */
function ProgrammeSettings(props: {
  programme: Programme;
  onSave: (change: {
    name?: string;
    episodeNumbering?: EpisodeNumbering;
  }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { programme } = props;
  const [name, setName] = useState(programme.name);
  const [numbering, setNumbering] = useState(programme.episodeNumbering);
  const [busy, setBusy] = useState(false);
  const numberingLabel = useId();
  const change = {
    ...(name.trim() !== programme.name && name.trim() !== ""
      ? { name: name.trim() }
      : {}),
    ...(numbering !== programme.episodeNumbering
      ? { episodeNumbering: numbering }
      : {}),
  };
  return (
    <Card>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (Object.keys(change).length === 0) return;
          setBusy(true);
          props
            .onSave(change)
            .catch(() => {})
            .finally(() => setBusy(false));
        }}
      >
        <Labelled label={t("app.items.programme.name")}>
          {(id) => (
            <Input
              id={id}
              value={name}
              {...autoDirection(name)}
              maxLength={PROGRAMME_NAME_MAX}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          )}
        </Labelled>
        <div className="flex flex-col gap-1.5">
          <span id={numberingLabel} className="ps-4 text-sm font-medium">
            {t("app.items.numbering")}
          </span>
          <SegmentedControl
            aria-labelledby={numberingLabel}
            value={numbering}
            onValueChange={(value) => setNumbering(value as EpisodeNumbering)}
            // The two labels do not fit side by side on a small screen, so
            // there they are stacked.
            className="max-sm:grid-flow-row max-sm:rounded-3xl"
          >
            {EPISODE_NUMBERINGS.map((option) => (
              <SegmentedControlItem key={option} value={option}>
                {t(`app.items.numbering.${option}.short`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <p className="ps-4 text-sm text-muted-foreground">
            {t(`app.items.numbering.${numbering}`)}
          </p>
        </div>
        <div>
          <Button
            type="submit"
            variant="secondary"
            disabled={busy || Object.keys(change).length === 0}
            aria-busy={busy}
          >
            {t("app.items.save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}

const validNumber = (value: string, max: number) =>
  value === "" || (/^\d+$/.test(value) && Number(value) <= max);

/**
 * Asks the server for the next free episode number whenever the season or
 * the page's data (with the numbering) changes. An answer that arrives
 * after either changed again is dropped.
 */
function useProposal(
  ask: (season: number | null) => Promise<number | null>,
  of: unknown,
  season: number | null | undefined,
): Proposal | null {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const asking = useRef(ask);
  useEffect(() => {
    asking.current = ask;
  });
  useEffect(() => {
    if (season === undefined) return;
    let current = true;
    asking.current(season).then(
      (episode) => {
        if (current) setProposal({ of, season, episode, failed: false });
      },
      () => {
        if (current) setProposal({ of, season, episode: null, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [of, season]);
  return proposal;
}

/**
 * A new item in this programme, with the next free episode number of its
 * season, as the server proposes it, until the number is typed over.
 */
function AddToProgramme(props: {
  data: ProgrammePageData;
  nextEpisode: (season: number | null) => Promise<number | null>;
  workflowOf: AskWorkflow;
  onAdd: (input: NewEpisode) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { data } = props;
  const type = useNewType(props.workflowOf);
  const latest = latestSeason(data.seasons);
  const [title, setTitle] = useState("");
  const [season, setSeason] = useState(
    latest === undefined || latest === null ? "" : String(latest),
  );
  // The number typed over the proposal; until then the proposal follows the
  // season, and the page's data with its numbering, as they are now.
  const [typed, setTyped] = useState<string | null>(null);
  const asked = !validNumber(season, SEASON_MAX)
    ? undefined
    : season === ""
      ? null
      : Number(season);
  const proposal = useProposal(props.nextEpisode, data, asked);
  const question = { of: data, season: asked, proposal };
  const episode = proposedEpisode({ ...question, typed });
  const answer = currentProposal(question);
  // Waiting for the server's number: adding now would leave it out.
  const waiting = typed === null && asked !== undefined && answer === null;
  const noneLeft = typed === null && answer?.episode === null && !answer.failed;
  // The server could not be asked: the number is typed, or left out by
  // typing over the field.
  const unread = typed === null && answer?.failed === true;
  const [busy, setBusy] = useState(false);
  const valid =
    title.trim() !== "" &&
    !waiting &&
    !unread &&
    type.ready &&
    validNumber(season, SEASON_MAX) &&
    validNumber(episode, EPISODE_MAX);
  const hint = useId();
  return (
    <Card>
      <h2 className="text-base font-semibold">
        {t("app.items.programme.add")}
      </h2>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || busy) return;
          setBusy(true);
          type.refuse(null);
          props
            .onAdd({
              title: title.trim(),
              season: season === "" ? null : Number(season),
              episode: episode === "" ? null : Number(episode),
              ...type.input,
            })
            .then(() => {
              setTitle("");
              setTyped(null);
            })
            .catch(type.refuse)
            .finally(() => setBusy(false));
        }}
      >
        <div className="min-inline-0 flex-1 basis-60">
          <Labelled label={t("app.items.title.label")}>
            {(id) => (
              <Input
                id={id}
                value={title}
                {...autoDirection(title)}
                maxLength={ITEM_TITLE_MAX}
                onChange={(event) => setTitle(event.currentTarget.value)}
              />
            )}
          </Labelled>
        </div>
        <Labelled label={t("app.items.season")}>
          {(id) => (
            <Input
              id={id}
              inputMode="numeric"
              value={season}
              maxLength={4}
              className="inline-28"
              onChange={(event) => setSeason(event.currentTarget.value.trim())}
            />
          )}
        </Labelled>
        <Labelled label={t("app.items.episode")}>
          {(id) => (
            <Input
              id={id}
              inputMode="numeric"
              value={episode}
              maxLength={5}
              className="inline-28"
              aria-busy={waiting}
              {...(noneLeft || unread ? { "aria-describedby": hint } : {})}
              onChange={(event) => setTyped(event.currentTarget.value.trim())}
            />
          )}
        </Labelled>
        <Button type="submit" disabled={busy || !valid} aria-busy={busy}>
          <PlusIcon aria-hidden="true" />
          {t("app.items.create")}
        </Button>
        <div className="flex basis-full">
          <NewTypeField types={data.types} type={type} disabled={busy} />
        </div>
      </form>
      {noneLeft || unread ? (
        <p id={hint} className="ps-4 text-sm text-muted-foreground">
          {noneLeft
            ? t("app.items.programme.no_next", { max: EPISODE_MAX })
            : t("app.items.programme.next_failed")}
        </p>
      ) : null}
    </Card>
  );
}

/** Where a season's pages start: no cursor yet. */
const FIRST_PAGE = "";

/**
 * One season of the programme, or its items with no season: a heading with
 * the number of items, which opens to the items in episode order, read a
 * page at a time. Read again, the page starts the season over.
 */
function SeasonSection(props: {
  of: ProgrammePageData;
  season: ProgrammeSeason;
  open: boolean;
  load: (season: number | null, cursor?: string) => Promise<ItemPage>;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const { season, items: count } = props.season;
  const [open, setOpen] = useState(props.open);
  const pages = useMorePages<ProgrammePageData, ItemPage>(
    props.of,
    FIRST_PAGE,
    (cursor) => props.load(season, cursor === FIRST_PAGE ? undefined : cursor),
    props.onError,
  );
  const list = useId();
  // The data the first page was asked for, so it is asked for once.
  const started = useRef<unknown>(null);
  const latest = useRef({ open, pages });
  useEffect(() => {
    latest.current = { open, pages };
  });
  const start = () => {
    const now = latest.current.pages;
    if (started.current === props.of || now.pages.length > 0) return;
    started.current = props.of;
    now.more();
  };
  // Open from the start, or open while the page is read again.
  useEffect(() => {
    // Only when the data changes: opening by hand starts it itself.
    if (latest.current.open) start();
  }, [props.of]);

  // An item that moved between two pages is shown once.
  const items = [
    ...new Map(
      pages.pages.flatMap((page) => page.items).map((item) => [item.id, item]),
    ).values(),
  ];
  return (
    <section className="flex flex-col gap-2">
      <h2>
        <Button
          variant="ghost"
          aria-expanded={open}
          aria-controls={list}
          className="inline-full justify-start text-base font-semibold aria-expanded:bg-transparent hover:aria-expanded:bg-block"
          onClick={() => {
            latest.current = { ...latest.current, open: !open };
            setOpen(!open);
            if (!open) start();
          }}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={
              open
                ? "rotate-90 text-muted-foreground transition-transform duration-fast motion-reduce:transition-none"
                : "text-muted-foreground transition-transform duration-fast motion-reduce:transition-none rtl:rotate-180"
            }
          />
          <span className="min-inline-0 truncate">
            {season === null
              ? t("app.items.season.none")
              : t("app.items.season.number", { season })}
          </span>
          <span className="text-sm font-normal text-muted-foreground">
            {t("app.items.season.count", { count })}
          </span>
        </Button>
      </h2>
      {open ? (
        <div id={list} className="flex flex-col gap-2">
          {items.length > 0 ? (
            <ItemGroup role="list">
              {items.map((item) => (
                <Row
                  key={item.id}
                  role="listitem"
                  render={
                    <Link to="/items/$itemId" params={{ itemId: item.id }} />
                  }
                >
                  <span className="inline-24 shrink-0 text-sm text-muted-foreground">
                    {item.episode === null
                      ? null
                      : t("app.items.episode.number", {
                          episode: item.episode,
                        })}
                  </span>
                  <ItemContent>
                    <ItemTitle className="flex">
                      <bdi className="min-inline-0 truncate">{item.title}</bdi>
                    </ItemTitle>
                    {item.typeId ? (
                      <ItemDescription>
                        {typeName(t, props.of.types, item)}
                      </ItemDescription>
                    ) : null}
                  </ItemContent>
                </Row>
              ))}
            </ItemGroup>
          ) : pages.loading ? (
            <p className="ps-4 text-sm text-muted-foreground">
              {t("app.loading")}
            </p>
          ) : null}
          {pages.cursor !== null && !(pages.loading && items.length === 0) ? (
            <div>
              <Button
                variant="secondary"
                disabled={pages.loading}
                aria-busy={pages.loading}
                onClick={() => pages.more()}
              >
                {t(pages.loading ? "app.loading" : "app.items.more")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The programme's page. Each handler rejects with what the server answered. */
export function ProgrammeView(props: {
  data: ProgrammePageData;
  abilities: ItemAbilities;
  api?: Api;
  loadSeason: (season: number | null, cursor?: string) => Promise<ItemPage>;
  nextEpisode: (season: number | null) => Promise<number | null>;
  onSave: (change: {
    name?: string;
    episodeNumbering?: EpisodeNumbering;
  }) => Promise<void>;
  /** Whether a new item of a type starts a workflow in this programme. */
  workflowOf: AskWorkflow;
  onAdd: (input: NewEpisode) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { data, abilities } = props;
  const { programme } = data;
  const [failure, setFailure] = useState<Refusal | null>(null);
  // Counts the items added here: the form starts again after each.
  const [added, setAdded] = useState(0);
  const attempt =
    <A,>(step: (input: A) => Promise<void>) =>
    async (input: A) => {
      setFailure(null);
      try {
        await step(input);
      } catch (error) {
        if (!refusesType(error)) {
          setFailure(await refusalOf(props.api, error));
        }
        throw error;
      }
    };
  const archived = programme.archivedAt !== null;
  const opened = latestSeason(data.seasons);
  return (
    <>
      <div>
        <Link
          to="/items/programmes"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          {t("app.items.programmes.back")}
        </Link>
      </div>
      <PageHeader
        title={<WrittenTitle text={programme.name} />}
        description={t(`app.items.numbering.${programme.episodeNumbering}`)}
      >
        {archived ? <Badge>{t("app.items.archived")}</Badge> : null}
      </PageHeader>
      <ItemFailure refusal={failure} />
      {abilities.manage ? (
        <ProgrammeSettings
          key={programme.updatedAt}
          programme={programme}
          onSave={attempt(props.onSave)}
        />
      ) : null}
      {abilities.create && !archived ? (
        <AddToProgramme
          key={`${programme.id}:${added}`}
          data={data}
          nextEpisode={props.nextEpisode}
          workflowOf={props.workflowOf}
          onAdd={async (input) => {
            await attempt(props.onAdd)(input);
            setAdded((count) => count + 1);
          }}
        />
      ) : null}
      {data.seasons.length === 0 ? (
        <EmptyState
          title={t("app.items.programme.empty.title")}
          description={t("app.items.programme.empty")}
        />
      ) : (
        data.seasons.map((season) => (
          <SeasonSection
            key={season.season ?? "none"}
            of={data}
            season={season}
            open={season.season === opened}
            load={props.loadSeason}
            onError={(error) => {
              void refusalOf(props.api, error).then(setFailure);
            }}
          />
        ))
      )}
    </>
  );
}

export function ProgrammePage() {
  const data = pageRoute.useLoaderData();
  const { api, permissions, workspace } = pageRoute.useRouteContext();
  const router = useRouter();
  if (!api) return null;
  const programmeId = data.programme.id;
  const abilities = itemAbilities(permissions);
  return (
    <ProgrammeView
      key={programmeId}
      data={data}
      api={api}
      // A new item's home is the current workspace: a member in none adds
      // no episode (#105, section 7).
      abilities={{
        ...abilities,
        create: abilities.create && workspace !== undefined,
      }}
      loadSeason={(season, cursor) =>
        loadSeasonPage(api, programmeId, season, cursor)
      }
      nextEpisode={(season) => loadNextEpisode(api, programmeId, season)}
      onSave={async (change) => {
        await api(programmeRoutes.updateProgramme, {
          params: { programmeId },
          body: change,
        });
        await router.invalidate();
      }}
      workflowOf={askWorkflow(api, workspace?.id, programmeId)}
      onAdd={async (input) => {
        await api(itemRoutes.createItem, { body: { ...input, programmeId } });
        await router.invalidate();
      }}
    />
  );
}

export function ProgrammeLoading() {
  return <Loading />;
}

export function ProgrammeFailed({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t("app.items.programme")} />
      <Failed error={error} />
    </>
  );
}
