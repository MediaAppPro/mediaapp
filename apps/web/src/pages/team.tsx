// A team's page (#103), for every member: its name and description, its
// members with the lead badge, what membership gives (each workspace the
// team is a member of, with its role there), and its history for owners,
// admins and the team's leads. Owners and admins rename, archive and
// restore it and set leads; they and the team's leads add and remove
// ordinary members. What the caller may not do is shown turned off with
// its reason, from the team's flags, never left to fail. A workspace the
// viewer cannot open is "Another workspace": the server sends nothing of
// it but its role. Workspaces are changed on a workspace's members page.
import type { AccessHistoryPage } from "@mediaapp/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useSmallScreen,
} from "@mediaapp/ui";
import {
  type ErrorComponentProps,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { CheckIcon, EllipsisIcon, UserPlusIcon } from "lucide-react";
import { type Ref, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api.ts";
import { errorMessage } from "../explain.ts";
import { autoDirection } from "../items/labels.ts";
import { useSettingsTabs } from "../settings-tabs.ts";
import {
  type TeamDetail,
  type TeamMemberOffer,
  type TeamUnavailable,
  type TeamWorkspaceGrant,
  addMembersBlock,
  addTeamMembers,
  asAccessHistory,
  manageBlock,
  matchingPeople,
  removeTeamMember,
  setTeamLead,
  teamHistory,
  teamMemberOffer,
  updateTeam,
} from "../team-admin.ts";
import {
  type RoleSummary,
  type Workspace,
  roleName,
  workspaceName,
} from "../workspace-admin.ts";
import { HistoryList } from "./access-history.tsx";
import { Failure } from "./entry.tsx";
import { Failed, Loading } from "./states.tsx";
import { TeamForm, TeamsHeader } from "./teams.tsx";

const route = getRouteApi("/settings/teams/$teamId");

/** Everything the page shows, as its loader reads it. */
export interface TeamPageData {
  detail: TeamDetail;
  /** Every member of the organization by id: names only. */
  people: ReadonlyMap<string, string>;
  /** The history's first page, for those who may read it. */
  history: AccessHistoryPage | null;
  /**
   * The roles to name in the history: every role for an owner or admin,
   * only those the team holds for anyone else.
   */
  roles: readonly RoleSummary[];
  /** Whether `roles` holds only some roles. */
  someRoles: boolean;
  /** The workspaces the viewer can open, to name them in the history. */
  workspaces: readonly Workspace[];
}

/** The sentence for why something is turned off. */
function reasonText(t: TFunction, reason: TeamUnavailable): string {
  return t(`app.team.reason.${reason}`);
}

/** A name as a person's: a blank one still stands for someone. */
function shownName(t: TFunction, name: string | undefined): string {
  return name?.trim() ? name : t("app.access.member");
}

/**
 * What membership gives: each workspace with its role, "Another workspace"
 * for one the viewer cannot open. Repeated in the form that adds members.
 */
export function Grants(props: {
  grants: readonly TeamWorkspaceGrant[];
  archived: boolean;
}) {
  const { t } = useTranslation();
  if (props.grants.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("app.team.gives.none")}
      </p>
    );
  }
  return (
    <ul className="flex flex-col">
      {props.grants.map((grant, index) => (
        <li
          key={grant.workspace?.id ?? `other-${index}`}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-be py-2 text-sm last:border-be-0"
        >
          <bdi className="min-inline-0 font-medium break-words">
            {grant.workspace
              ? workspaceName(t, grant.workspace)
              : t("app.workspace.other")}
          </bdi>
          <span className="text-muted-foreground">
            {t("app.team.gives.as")}
          </span>
          <bdi className="min-inline-0 break-words">
            {roleName(t, grant.role)}
          </bdi>
          {grant.workspace?.archived ? (
            <Badge>{t("app.workspaces.archived")}</Badge>
          ) : null}
        </li>
      ))}
      {props.archived ? (
        <li className="pbs-2 text-sm text-muted-foreground">
          {t("app.team.gives.archived")}
        </li>
      ) : null}
    </ul>
  );
}

/**
 * The form that adds members: a search over the organization's members,
 * several chosen at once, and what membership gives them.
 */
function AddMembersForm(props: {
  candidates: readonly { userId: string; name: string }[];
  grants: readonly TeamWorkspaceGrant[];
  onAdd: (userIds: string[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [sending, setSending] = useState(false);
  const missingId = useId();
  const givesId = useId();
  const shown = matchingPeople(props.candidates, query);
  const toggle = (userId: string) => {
    setMissing(false);
    setChosen((last) => {
      const next = new Set(last);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen.size === 0) {
          setMissing(true);
          return;
        }
        setFailure(null);
        setSending(true);
        props
          .onAdd([...chosen])
          .catch((error: unknown) => setFailure(error))
          .finally(() => setSending(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("app.team.add.title")}</DialogTitle>
        <DialogDescription>{t("app.team.add.description")}</DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <section aria-labelledby={givesId} className="flex flex-col gap-1">
        <h3 id={givesId} className="text-sm font-semibold">
          {t("app.team.gives")}
        </h3>
        <Grants grants={props.grants} archived={false} />
      </section>
      <Input
        enterKeyHint="search"
        {...autoDirection(query)}
        data-team-search
        autoComplete="off"
        spellCheck={false}
        aria-label={t("app.team.add.search")}
        placeholder={t("app.team.add.search")}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <div className="-mx-2 max-block-72 overflow-y-auto">
        {shown.length === 0 ? (
          <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
            {t("app.team.add.none")}
          </p>
        ) : (
          <ul aria-label={t("app.team.add.people")} className="flex flex-col">
            {shown.map(({ userId, name }) => {
              const on = chosen.has(userId);
              return (
                <li key={userId}>
                  <button
                    type="button"
                    aria-pressed={on}
                    {...(missing ? { "aria-describedby": missingId } : {})}
                    className="flex min-block-11 inline-full items-center gap-3 rounded-2xl px-4 text-start text-sm transition-colors duration-base ease-out hover:bg-tint focus-visible:bg-tint focus-visible:outline-none aria-pressed:font-medium"
                    onClick={() => toggle(userId)}
                  >
                    <bdi className="min-inline-0 flex-1 truncate">
                      {shownName(t, name)}
                    </bdi>
                    <CheckIcon
                      aria-hidden="true"
                      className={
                        on ? "block-4 inline-4" : "invisible block-4 inline-4"
                      }
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {missing ? (
        <p id={missingId} role="alert" className="text-sm text-destructive">
          {t("app.team.add.missing")}
        </p>
      ) : null}
      <DialogFooter>
        <DialogClose
          disabled={sending}
          render={<Button type="button" variant="secondary" />}
        >
          {t("app.members.cancel")}
        </DialogClose>
        <Button type="submit" disabled={sending} aria-busy={sending}>
          {chosen.size === 0
            ? t("app.team.add.submit")
            : t("app.team.add.submit_count", { count: chosen.size })}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What a member's row needs. */
interface MemberProps {
  userId: string;
  name: string;
  isLead: boolean;
  self: boolean;
  offer: TeamMemberOffer;
  /** The ids of the lines above the list that say why, by reason. */
  notes: Partial<Record<TeamUnavailable, string>>;
  busy: boolean;
  onLead: (isLead: boolean, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement | null) => void;
}

/**
 * The reason a row shows under the name: one line when both actions are
 * off for the same reason, otherwise the one for removing; the lead
 * button's own, the team's, is said once above the list.
 */
function rowReason(offer: TeamMemberOffer): TeamUnavailable | null {
  return offer.remove === "lead" || offer.remove === "self"
    ? offer.remove
    : null;
}

function MemberRow(props: MemberProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const { offer, busy, name } = props;
  const reason = rowReason(offer);
  const describe = (why: TeamUnavailable | null) => {
    const target =
      why === null ? undefined : why === reason ? reasonId : props.notes[why];
    return target === undefined ? {} : { "aria-describedby": target };
  };
  return (
    <TableRow>
      <TableCell>
        <span className="flex flex-wrap items-center gap-2 font-medium">
          <bdi>{name}</bdi>
          {props.self ? <Badge>{t("app.members.you")}</Badge> : null}
          {props.isLead ? <Badge>{t("app.team.lead")}</Badge> : null}
        </span>
        {reason ? (
          <p id={reasonId} className="text-xs text-muted-foreground">
            {reasonText(t, reason)}
          </p>
        ) : null}
      </TableCell>
      <TableCell className="text-end">
        <div className="flex flex-wrap justify-end gap-1">
          <Button
            variant="ghost"
            disabled={busy || offer.lead !== null}
            aria-label={t(
              props.isLead
                ? "app.team.lead.remove.label"
                : "app.team.lead.set.label",
              { name },
            )}
            {...describe(offer.lead)}
            onClick={(event) =>
              props.onLead(!props.isLead, event.currentTarget)
            }
          >
            {t(props.isLead ? "app.team.lead.remove" : "app.team.lead.set")}
          </Button>
          <Button
            variant="ghost"
            disabled={busy || offer.remove !== null}
            aria-label={t("app.members.remove.label", { name })}
            {...describe(offer.remove)}
            onClick={(event) => props.onRemove(event.currentTarget)}
          >
            {t("app.members.remove")}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

/** A member as a card below 1024px, with its actions in a menu. */
function MemberItem(props: MemberProps) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  // What was chosen waits until the menu has gone.
  const chosen = useRef<(() => void) | null>(null);
  const { offer, busy, name } = props;
  const reason = rowReason(offer);
  const actions = t("app.members.actions.for", { name });
  return (
    <Item role="listitem">
      <span
        aria-hidden="true"
        className="flex block-10 inline-10 shrink-0 items-center justify-center rounded-full bg-well text-base font-semibold inset-shadow-rim"
      >
        {Array.from(name)[0]}
      </span>
      <ItemContent>
        <ItemTitle className="flex">
          <bdi className="min-inline-0 truncate rtl:text-end">{name}</bdi>
          {props.self ? (
            <span className="shrink-0 font-normal whitespace-pre text-muted-foreground">
              {" · "}
              {t("app.members.you")}
            </span>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          {props.isLead ? t("app.team.lead") : t("app.team.member")}
        </ItemDescription>
        {reason ? (
          <p className="text-xs text-muted-foreground">
            {reasonText(t, reason)}
          </p>
        ) : null}
      </ItemContent>
      <DropdownMenu
        onOpenChangeComplete={(open) => {
          const next = chosen.current;
          chosen.current = null;
          if (!open) next?.();
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              ref={menu}
              variant="ghost"
              size="icon"
              disabled={busy}
              aria-label={actions}
              className="-me-2"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={actions}>
          <DropdownMenuItem
            disabled={offer.lead !== null}
            onClick={() => {
              chosen.current = () => props.onLead(!props.isLead, menu.current);
            }}
          >
            {t(props.isLead ? "app.team.lead.remove" : "app.team.lead.set")}
          </DropdownMenuItem>
          {offer.lead === null ? null : (
            <DropdownMenuLabel>{reasonText(t, offer.lead)}</DropdownMenuLabel>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={offer.remove !== null}
            onClick={() => {
              chosen.current = () => props.onRemove(menu.current);
            }}
          >
            {t("app.members.remove.label", { name })}
          </DropdownMenuItem>
          {offer.remove === null || offer.remove === offer.lead ? null : (
            <DropdownMenuLabel>{reasonText(t, offer.remove)}</DropdownMenuLabel>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}

/** Whether focus can be put back on an element: it is there and enabled. */
function usable(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null && element.isConnected && !element.matches(":disabled")
  );
}

/** What a dialog is open for. */
type Asking =
  | { kind: "edit" }
  | { kind: "archive" }
  | { kind: "add" }
  | { kind: "remove"; userId: string; name: string };

/**
 * The team, its members, what membership gives and its history. Each
 * handler rejects with what the server answered; the page shows it.
 */
export function TeamView(props: {
  data: TeamPageData;
  viewerId: string;
  /** Whether the caller reaches it from the settings: owners and admins. */
  settings: boolean;
  onEdit: (change: {
    name: string;
    description: string | null;
  }) => Promise<void>;
  onArchive: (archived: boolean) => Promise<void>;
  onAdd: (userIds: string[]) => Promise<void>;
  onLead: (userId: string, isLead: boolean) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  onMoreHistory: (cursor: string) => Promise<AccessHistoryPage>;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const membersHeading = useId();
  const givesHeading = useId();
  const historyHeading = useId();
  const manageReason = useId();
  const addReason = useId();
  const archivedNote = useId();
  const manageNote = useId();
  const membersNote = useId();
  const { detail, people } = props.data;
  const { team } = detail;
  const archived = team.archivedAt !== null;
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Kept while the dialog closes, so its words do not vanish first; counted,
  // so that each opening starts with an empty form.
  const [asked, setAsked] = useState<{ asking: Asking; turn: number } | null>(
    null,
  );
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);
  // Focus goes back where it was lost once a change has ended.
  const ran = useRef(false);
  useEffect(() => {
    if (busy || !ran.current) return;
    ran.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active !== list.current) return;
    const target = usable(opener.current) ? opener.current : list.current;
    target?.focus();
  });
  const ask = (next: Asking, from: HTMLElement | null) => {
    opener.current = from;
    setFailure(null);
    setAsked((last) => ({ asking: next, turn: (last?.turn ?? 0) + 1 }));
    setAsking(next);
  };
  const run = (step: () => Promise<void>) => {
    setFailure(null);
    setBusy(true);
    ran.current = true;
    step()
      .catch((error: unknown) => setFailure(error))
      .finally(() => setBusy(false));
  };
  const manage = manageBlock(detail);
  const inside = new Set(detail.members.map(({ userId }) => userId));
  const candidates = [...people]
    .filter(([userId]) => !inside.has(userId))
    .map(([userId, name]) => ({ userId, name: shownName(t, name) }));
  const addBlocked = addMembersBlock(detail, people.size);
  // The reasons that hold for every row, said once above the list.
  const leadReason = archived ? "archived" : detail.canManage ? null : "manage";
  const removeReason = archived
    ? null
    : detail.canChangeMembers
      ? null
      : "members";
  const notes: Partial<Record<TeamUnavailable, string>> = {
    archived: archivedNote,
    manage: manageNote,
    members: membersNote,
  };
  const rows = detail.members.map((member): MemberProps => {
    const name = shownName(t, people.get(member.userId));
    return {
      userId: member.userId,
      name,
      isLead: member.isLead,
      self: member.userId === props.viewerId,
      offer: teamMemberOffer(detail, member, props.viewerId),
      notes,
      busy,
      onLead: (isLead, from) => {
        opener.current = from;
        run(() => props.onLead(member.userId, isLead));
      },
      onRemove: (from) =>
        ask({ kind: "remove", userId: member.userId, name }, from),
    };
  });
  const shown = asked?.asking;
  const noLead = !archived && !detail.members.some(({ isLead }) => isLead);
  return (
    <>
      <TeamsHeader
        title={<bdi className="block truncate rtl:text-end">{team.name}</bdi>}
        {...(team.description ? { description: team.description } : {})}
        settings={props.settings}
      >
        <Button
          variant="secondary"
          disabled={busy || manage !== null || archived}
          {...(manage
            ? { "aria-describedby": manageReason }
            : archived
              ? { "aria-describedby": archivedNote }
              : {})}
          onClick={(event) => ask({ kind: "edit" }, event.currentTarget)}
        >
          {t("app.team.edit")}
        </Button>
        <Button
          variant="secondary"
          disabled={busy || manage !== null}
          {...(manage ? { "aria-describedby": manageReason } : {})}
          onClick={(event) => {
            if (archived) {
              opener.current = event.currentTarget;
              run(() => props.onArchive(false));
            } else ask({ kind: "archive" }, event.currentTarget);
          }}
        >
          {t(archived ? "app.team.restore" : "app.team.archive")}
        </Button>
        {manage ? (
          <p id={manageReason} className="text-xs text-muted-foreground">
            {reasonText(t, manage)}
          </p>
        ) : null}
      </TeamsHeader>
      {archived ? (
        <p id={archivedNote} className="text-sm text-muted-foreground">
          {t("app.team.archived")}
        </p>
      ) : null}
      {noLead ? (
        <div>
          <Badge>{t("app.teams.no_lead")}</Badge>
        </div>
      ) : null}
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <section aria-labelledby={membersHeading} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={membersHeading} className="text-base font-semibold">
            {t("app.team.members", { count: detail.members.length })}
          </h2>
          <div className="flex flex-col items-start gap-1">
            <Button
              data-add-members
              disabled={busy || addBlocked !== null}
              {...(addBlocked
                ? {
                    "aria-describedby":
                      addBlocked === "archived" ? archivedNote : addReason,
                  }
                : {})}
              onClick={(event) => ask({ kind: "add" }, event.currentTarget)}
            >
              <UserPlusIcon aria-hidden="true" />
              {t("app.team.add")}
            </Button>
            {addBlocked && addBlocked !== "archived" ? (
              <p id={addReason} className="text-xs text-muted-foreground">
                {reasonText(t, addBlocked)}
              </p>
            ) : null}
          </div>
        </div>
        {leadReason === "manage" || removeReason ? (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            {leadReason === "manage" ? (
              <p id={manageNote}>{reasonText(t, "manage")}</p>
            ) : null}
            {removeReason ? (
              <p id={membersNote}>{reasonText(t, removeReason)}</p>
            ) : null}
          </div>
        ) : null}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("app.team.empty")}</p>
        ) : small ? (
          <ItemGroup
            ref={list as Ref<HTMLDivElement>}
            role="list"
            aria-label={t("app.team.members.label")}
            tabIndex={-1}
            aria-busy={busy}
          >
            {rows.map((row) => (
              <MemberItem key={row.userId} {...row} />
            ))}
          </ItemGroup>
        ) : (
          <Table
            ref={list as Ref<HTMLTableElement>}
            aria-label={t("app.team.members.label")}
            tabIndex={-1}
            aria-busy={busy}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("app.members.name")}</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">{t("app.members.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <MemberRow key={row.userId} {...row} />
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      <section aria-labelledby={givesHeading} className="flex flex-col gap-2">
        <h2 id={givesHeading} className="text-base font-semibold">
          {t("app.team.gives")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("app.team.gives.description")}
        </p>
        <Grants grants={detail.workspaces} archived={archived} />
      </section>
      {props.data.history ? (
        <section
          aria-labelledby={historyHeading}
          className="flex flex-col gap-3"
        >
          <h2 id={historyHeading} className="text-base font-semibold">
            {t("app.workspace.history")}
          </h2>
          <HistoryList
            page={props.data.history}
            names={{
              people,
              roles: props.data.roles,
              someRoles: props.data.someRoles,
              workspaces: props.data.workspaces,
              viewerId: props.viewerId,
            }}
            withSubject={false}
            onMore={props.onMoreHistory}
          />
        </section>
      ) : null}
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
      >
        <DialogContent
          finalFocus={() => (usable(opener.current) ? opener.current : false)}
        >
          {shown?.kind === "archive" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("app.team.archive.title", { name: team.name })}
                </DialogTitle>
                <DialogDescription>
                  {t("app.team.archive.description")}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="secondary" />}>
                  {t("app.members.cancel")}
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsking(null);
                    run(() => props.onArchive(true));
                  }}
                >
                  {t("app.team.archive")}
                </Button>
              </DialogFooter>
            </>
          ) : shown?.kind === "remove" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("app.team.remove.title", {
                    name: shown.name,
                    team: team.name,
                  })}
                </DialogTitle>
                <DialogDescription>
                  {t("app.team.remove.description")}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="secondary" />}>
                  {t("app.members.cancel")}
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsking(null);
                    run(() => props.onRemove(shown.userId));
                  }}
                >
                  {t("app.members.remove")}
                </Button>
              </DialogFooter>
            </>
          ) : shown?.kind === "add" ? (
            <AddMembersForm
              key={asked?.turn}
              candidates={candidates}
              grants={detail.workspaces}
              onAdd={async (userIds) => {
                await props.onAdd(userIds);
                setAsking(null);
              }}
            />
          ) : shown?.kind === "edit" ? (
            <TeamForm
              key={asked?.turn}
              title={t("app.team.edit.title", { name: team.name })}
              description={t("app.team.edit.description")}
              submit={t("app.team.edit.save")}
              initial={{
                name: team.name,
                description: team.description ?? "",
              }}
              onSave={async ({ name, description }) => {
                await props.onEdit({ name, description: description || null });
                setAsking(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The page: the team, with its changes sent to the server. */
export function TeamPage() {
  const data = route.useLoaderData();
  const { api, user } = route.useRouteContext();
  const router = useRouter();
  const settings = useSettingsTabs().length > 0;
  if (!api || !user) return null;
  const teamId = data.detail.team.id;
  // A refusal may come from a page that is out of date: it is read again
  // while the refusal is shown.
  const after = async (step: Promise<unknown>) => {
    try {
      await step;
    } catch (error) {
      if (error instanceof ApiError && error.status !== 0) {
        void router.invalidate();
      }
      throw error;
    }
    await router.invalidate();
  };
  return (
    <TeamView
      data={data}
      viewerId={user.id}
      settings={settings}
      onEdit={({ name, description }) =>
        after(
          updateTeam(api, teamId, {
            ...(name === data.detail.team.name ? {} : { name }),
            ...(description === data.detail.team.description
              ? {}
              : { description }),
          }),
        )
      }
      onArchive={(archived) => after(updateTeam(api, teamId, { archived }))}
      onAdd={(userIds) => after(addTeamMembers(api, teamId, userIds))}
      onLead={(userId, isLead) =>
        after(setTeamLead(api, teamId, userId, isLead))
      }
      onRemove={(userId) => after(removeTeamMember(api, teamId, userId))}
      onMoreHistory={async (cursor) =>
        asAccessHistory(teamId, await teamHistory(api, teamId, cursor))
      }
    />
  );
}

function Header() {
  const { t } = useTranslation();
  const settings = useSettingsTabs().length > 0;
  return <TeamsHeader title={t("app.teams.title")} settings={settings} />;
}

export function TeamLoading() {
  return (
    <>
      <Header />
      <Loading />
    </>
  );
}

export function TeamFailed({ error }: ErrorComponentProps) {
  return (
    <>
      <Header />
      <Failed error={error} />
    </>
  );
}
