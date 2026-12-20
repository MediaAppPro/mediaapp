// The teams on a workspace's members page (#103): each team that is a
// member of the workspace with its role there, which every member of the
// team holds; adding a team with a role, changing its role and removing it,
// for those who manage the workspace's members. What the caller may not do
// is shown turned off with its reason, from the server's flags (#119 and
// decision 11), never left to fail.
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
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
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
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { ChevronDownIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { type MutableRefObject, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../explain.ts";
import { Choice, NONE } from "../items/choice.tsx";
import type { TeamSummary } from "../team-admin.ts";
import {
  type RoleOffer,
  type TeamOffer,
  type TeamUnavailable,
  type WorkspaceMembers,
  type WorkspaceTeam,
  defaultRole,
  roleName,
  teamOffer,
} from "../workspace-admin.ts";
import { Failure } from "./entry.tsx";
import { RoleItems } from "./role-items.tsx";

function reasonText(t: TFunction, reason: TeamUnavailable): string {
  return t(`app.workspace.team.reason.${reason}`);
}

/** The reason under a team's row: one line for both actions when alike. */
function rowReason(offer: TeamOffer): TeamUnavailable | null {
  return offer.change ?? offer.remove;
}

interface TeamRowProps {
  team: WorkspaceTeam;
  offer: TeamOffer;
  offers: readonly RoleOffer[];
  roles: WorkspaceMembers["roles"];
  busy: boolean;
  onRole: (roleId: string, from: HTMLElement | null) => void;
  onRemove: (from: HTMLElement | null) => void;
}

function TeamName(props: { team: WorkspaceTeam; className?: string }) {
  return (
    <Link
      to="/settings/teams/$teamId"
      params={{ teamId: props.team.teamId }}
      className={
        props.className ?? "font-medium underline-offset-4 hover:underline"
      }
    >
      <bdi className="min-inline-0 truncate rtl:text-end">
        {props.team.name}
      </bdi>
    </Link>
  );
}

function TeamRow(props: TeamRowProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const menu = useRef<HTMLButtonElement>(null);
  const { team, offer, busy } = props;
  const role = roleName(
    t,
    props.roles.find((one) => one.id === team.roleId),
  );
  const reason = rowReason(offer);
  const describe = (why: TeamUnavailable | null) =>
    why === null ? {} : { "aria-describedby": reasonId };
  return (
    <TableRow>
      <TableCell>
        <span className="flex flex-wrap items-center gap-2">
          <TeamName team={team} />
          {team.archived ? <Badge>{t("app.teams.archived")}</Badge> : null}
        </span>
        <span className="block text-xs text-muted-foreground">
          {t("app.teams.members", { count: team.memberCount })}
        </span>
      </TableCell>
      <TableCell>
        <div className="flex flex-col items-start gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  ref={menu}
                  variant="secondary"
                  disabled={busy || offer.change !== null}
                  aria-label={t("app.workspace.team.role.change", {
                    name: team.name,
                    role,
                  })}
                  {...describe(offer.change)}
                />
              }
            >
              <bdi>{role}</bdi>
              <ChevronDownIcon aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <RoleItems
                offers={props.offers}
                value={team.roleId}
                onChoose={(roleId) => props.onRole(roleId, menu.current)}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {reason ? (
            <p id={reasonId} className="text-xs text-muted-foreground">
              {reasonText(t, reason)}
            </p>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-end">
        <Button
          variant="ghost"
          disabled={busy || offer.remove !== null}
          aria-label={t("app.workspace.team.remove.label", { name: team.name })}
          {...describe(offer.remove)}
          onClick={(event) => props.onRemove(event.currentTarget)}
        >
          {t("app.members.remove")}
        </Button>
      </TableCell>
    </TableRow>
  );
}

/** A team as a card below 1024px, its actions in a menu. */
function TeamItem(props: TeamRowProps) {
  const { t } = useTranslation();
  const menu = useRef<HTMLButtonElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  const { team, offer, busy } = props;
  const role = roleName(
    t,
    props.roles.find((one) => one.id === team.roleId),
  );
  const reason = rowReason(offer);
  const actions = t("app.members.actions.for", { name: team.name });
  return (
    <Item role="listitem">
      <ItemContent>
        <ItemTitle className="flex">
          <TeamName team={team} className="flex min-inline-0" />
        </ItemTitle>
        <ItemDescription>
          <bdi className="block truncate rtl:text-end">{role}</bdi>
        </ItemDescription>
        <ItemDescription>
          {team.archived
            ? `${t("app.teams.members", { count: team.memberCount })}${t("app.items.list.separator")}${t("app.teams.archived")}`
            : t("app.teams.members", { count: team.memberCount })}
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
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              {offer.change === null
                ? t("app.members.role")
                : reasonText(t, offer.change)}
            </DropdownMenuLabel>
            <RoleItems
              offers={props.offers}
              value={team.roleId}
              disabled={offer.change !== null}
              onChoose={(roleId) => {
                chosen.current = () => props.onRole(roleId, menu.current);
              }}
            />
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={offer.remove !== null}
            onClick={() => {
              chosen.current = () => props.onRemove(menu.current);
            }}
          >
            {t("app.workspace.team.remove.label", { name: team.name })}
          </DropdownMenuItem>
          {offer.remove === null || offer.remove === offer.change ? null : (
            <DropdownMenuLabel>{reasonText(t, offer.remove)}</DropdownMenuLabel>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}

/** The form that adds a team with a role. */
function AddTeamForm(props: {
  candidates: readonly TeamSummary[];
  offers: readonly RoleOffer[];
  onAdd: (teamId: string, roleId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [teamId, setTeamId] = useState(NONE);
  const [roleId, setRoleId] = useState(defaultRole(props.offers) ?? NONE);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [sending, setSending] = useState(false);
  const role = props.offers.find((offer) => offer.role.id === roleId)?.role;
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (teamId === NONE) {
          setMissing(true);
          return;
        }
        setFailure(null);
        setSending(true);
        props
          .onAdd(teamId, roleId)
          .catch((error: unknown) => setFailure(error))
          .finally(() => setSending(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("app.workspace.team.add.title")}</DialogTitle>
        <DialogDescription>
          {t("app.workspace.team.add.description")}
        </DialogDescription>
      </DialogHeader>
      {failure ? <Failure>{errorMessage(t, failure)}</Failure> : null}
      <div className="flex flex-col gap-2">
        <Choice
          label={t("app.workspace.team.add.team")}
          none={t("app.workspace.team.add.choose")}
          value={teamId}
          options={props.candidates.map(({ id, name }) => ({
            value: id,
            label: name,
          }))}
          onChange={(value) => {
            setTeamId(value);
            setMissing(false);
          }}
        />
        {missing ? (
          <p role="alert" className="ps-4 text-sm text-destructive">
            {t("app.workspace.team.add.missing")}
          </p>
        ) : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="secondary"
              aria-label={`${t("app.members.role")}: ${roleName(t, role)}`}
              className="max-inline-full self-start"
            />
          }
        >
          <span className="text-muted-foreground">{t("app.members.role")}</span>
          <bdi className="min-inline-0 truncate">{roleName(t, role)}</bdi>
          <ChevronDownIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("app.members.role")}</DropdownMenuLabel>
            <RoleItems
              offers={props.offers}
              value={roleId}
              onChoose={setRoleId}
            />
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DialogFooter>
        <DialogClose
          disabled={sending}
          render={<Button type="button" variant="secondary" />}
        >
          {t("app.members.cancel")}
        </DialogClose>
        <Button type="submit" disabled={sending} aria-busy={sending}>
          {t("app.workspace.add.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * The workspace's teams, with the way to add one. The parent runs each
 * change (`run`), so that one change at a time is made on the page and its
 * refusal is shown in one place.
 */
export function WorkspaceTeams(props: {
  workspaceName: string;
  members: WorkspaceMembers;
  offers: readonly RoleOffer[];
  /** Every team of the organization, archived ones too. */
  teams: readonly TeamSummary[];
  busy: boolean;
  opener: MutableRefObject<HTMLElement | null>;
  run: (step: () => Promise<void>) => void;
  onAdd: (teamId: string, roleId: string) => Promise<void>;
  onChangeRole: (teamId: string, roleId: string) => Promise<void>;
  onRemove: (teamId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const small = useSmallScreen();
  const heading = useId();
  const addReason = useId();
  const { members, offers, busy, opener } = props;
  const [removing, setRemoving] = useState<WorkspaceTeam | null>(null);
  const [asked, setAsked] = useState<WorkspaceTeam | null>(null);
  const [adding, setAdding] = useState({ open: false, turn: 0 });
  const inside = new Set(members.teams.map(({ teamId }) => teamId));
  // An archived team cannot be added; it is restored first.
  const candidates = props.teams.filter(
    (team) => team.archivedAt === null && !inside.has(team.id),
  );
  const addBlocked =
    candidates.length === 0
      ? "no_team"
      : members.assignableRoleIds.length === 0
        ? "no_role"
        : null;
  const row = (team: WorkspaceTeam): TeamRowProps => ({
    team,
    offer: teamOffer(team),
    offers,
    roles: members.roles,
    busy,
    onRole: (roleId, from) => {
      opener.current = from;
      props.run(() => props.onChangeRole(team.teamId, roleId));
    },
    onRemove: (from) => {
      opener.current = from;
      setAsked(team);
      setRemoving(team);
    },
  });
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={heading} className="text-base font-semibold">
          {t("app.workspace.teams")}
        </h2>
        <div className="flex flex-col items-start gap-1">
          <Button
            variant="secondary"
            disabled={busy || addBlocked !== null}
            {...(addBlocked ? { "aria-describedby": addReason } : {})}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setAdding(({ turn }) => ({ open: true, turn: turn + 1 }));
            }}
          >
            <PlusIcon aria-hidden="true" />
            {t("app.workspace.team.add")}
          </Button>
          {addBlocked ? (
            <p id={addReason} className="text-xs text-muted-foreground">
              {t(`app.workspace.team.add.${addBlocked}`)}
            </p>
          ) : null}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("app.workspace.teams.description")}
      </p>
      {members.teams.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("app.workspace.teams.none")}
        </p>
      ) : small ? (
        <ItemGroup
          role="list"
          aria-label={t("app.workspace.teams")}
          aria-busy={busy}
        >
          {members.teams.map((team) => (
            <TeamItem key={team.teamId} {...row(team)} />
          ))}
        </ItemGroup>
      ) : (
        <Table aria-label={t("app.workspace.teams")} aria-busy={busy}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("app.teams.name")}</TableHead>
              <TableHead scope="col">{t("app.members.role")}</TableHead>
              <TableHead scope="col">
                <span className="sr-only">{t("app.members.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.teams.map((team) => (
              <TeamRow key={team.teamId} {...row(team)} />
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent finalFocus={opener}>
          <DialogHeader>
            <DialogTitle>
              {t("app.workspace.team.remove.title", {
                name: asked?.name ?? "",
                workspace: props.workspaceName,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("app.workspace.team.remove.description")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>
              {t("app.members.cancel")}
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const team = removing;
                setRemoving(null);
                if (team) props.run(() => props.onRemove(team.teamId));
              }}
            >
              {t("app.members.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={adding.open}
        onOpenChange={(open) => {
          if (!open) setAdding(({ turn }) => ({ open: false, turn }));
        }}
      >
        <DialogContent finalFocus={opener}>
          <AddTeamForm
            key={adding.turn}
            candidates={candidates}
            offers={offers}
            onAdd={async (teamId, roleId) => {
              await props.onAdd(teamId, roleId);
              setAdding(({ turn }) => ({ open: false, turn }));
            }}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}
