// Teams (#103): the list every member reads, a team's page with its members,
// what membership gives and its history, and the changes owners, admins and
// a team's leads make. What the caller may not do is read from the flags
// the server sends with the team (`canManage`, `canChangeMembers`), and is
// shown turned off with its reason, never left to fail.
import {
  type AccessHistoryEntry,
  type AccessHistoryPage,
  type TeamDetail,
  type TeamHistoryPage,
  type TeamSummary,
  type TeamWorkspaceGrant,
  teamRoutes,
} from "@mediaapp/shared";
import { type Api, ApiError } from "./api.ts";

export type { TeamDetail, TeamSummary, TeamWorkspaceGrant };

/** Which teams the list shows. */
export type TeamFilter = "active" | "archived";

/** The teams, by name: the active ones, or the archived ones. */
export async function listTeams(
  api: Api,
  filter: TeamFilter | "all" = "active",
): Promise<TeamSummary[]> {
  const archived =
    filter === "all" ? "include" : filter === "archived" ? "only" : "exclude";
  const { teams } = await api(teamRoutes.listTeams, { query: { archived } });
  return teams;
}

/** How many teams are asked for at once by `myTeams`. */
const AT_ONCE = 6;

/**
 * The active teams `userId` is in, by name. The list does not say who is in
 * a team, so each team that has members is read; six at a time.
 */
export async function myTeams(
  api: Api,
  userId: string,
): Promise<TeamSummary[]> {
  const teams = (await listTeams(api)).filter(
    ({ memberCount }) => memberCount > 0,
  );
  const mine = new Set<string>();
  const waiting = teams.map(({ id }) => id);
  const next = async (): Promise<void> => {
    const id = waiting.shift();
    if (id === undefined) return;
    try {
      const { members } = await getTeam(api, id);
      if (members.some((member) => member.userId === userId)) mine.add(id);
    } catch (error) {
      // A team that went away since the list was read is no longer theirs.
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
    return next();
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  return teams.filter(({ id }) => mine.has(id));
}

/** Every team, archived ones too, by id: to name them in a history. */
export async function teamNames(api: Api): Promise<Map<string, string>> {
  const teams = await listTeams(api, "all");
  return new Map(teams.map(({ id, name }) => [id, name] as const));
}

export function getTeam(api: Api, teamId: string): Promise<TeamDetail> {
  return api(teamRoutes.getTeam, { params: { teamId } });
}

export function createTeam(
  api: Api,
  input: { name: string; description?: string },
): Promise<TeamDetail> {
  return api(teamRoutes.createTeam, { body: input });
}

/** Renames, describes (null clears it), archives or restores a team. */
export function updateTeam(
  api: Api,
  teamId: string,
  change: { name?: string; description?: string | null; archived?: boolean },
): Promise<TeamDetail> {
  return api(teamRoutes.updateTeam, { params: { teamId }, body: change });
}

export function addTeamMembers(
  api: Api,
  teamId: string,
  userIds: readonly string[],
): Promise<TeamDetail> {
  return api(teamRoutes.addTeamMembers, {
    params: { teamId },
    body: { userIds: [...userIds] },
  });
}

/** Sets or removes a member's lead flag. */
export function setTeamLead(
  api: Api,
  teamId: string,
  userId: string,
  isLead: boolean,
): Promise<TeamDetail> {
  return api(teamRoutes.changeTeamMember, {
    params: { teamId, userId },
    body: { isLead },
  });
}

export async function removeTeamMember(
  api: Api,
  teamId: string,
  userId: string,
): Promise<void> {
  await api(teamRoutes.removeTeamMember, { params: { teamId, userId } });
}

/** A page of the team's history, newest first. */
export function teamHistory(
  api: Api,
  teamId: string,
  cursor?: string,
): Promise<TeamHistoryPage> {
  return api(teamRoutes.teamHistory, {
    params: { teamId },
    query: cursor === undefined ? {} : { cursor },
  });
}

/**
 * A team's history as the access history's list shows it: each entry made
 * to the team.
 */
export function asAccessHistory(
  teamId: string,
  page: TeamHistoryPage,
): AccessHistoryPage {
  return {
    nextCursor: page.nextCursor,
    entries: page.entries.map((entry): AccessHistoryEntry => ({
      ...entry,
      subjectType: "team",
      subjectId: teamId,
      workspaceNumber: null,
    })),
  };
}

/**
 * Why something on a team's page is offered but cannot be used: the team
 * is archived, only owners and admins may do it, only they and the team's
 * leads may, only owners and admins remove a lead, nobody but an owner or
 * admin removes themselves, or everyone is already in the team.
 */
export type TeamUnavailable =
  "archived" | "manage" | "members" | "lead" | "self" | "everyone";

/** What the caller can do about one member of a team. */
export interface TeamMemberOffer {
  lead: TeamUnavailable | null;
  remove: TeamUnavailable | null;
}

/** What a team's page offers for `member`, from the team's flags. */
export function teamMemberOffer(
  team: Pick<TeamDetail, "team" | "canManage" | "canChangeMembers">,
  member: { userId: string; isLead: boolean },
  viewerId: string,
): TeamMemberOffer {
  const archived = team.team.archivedAt !== null;
  const lead = archived ? "archived" : team.canManage ? null : "manage";
  const remove = archived
    ? "archived"
    : !team.canChangeMembers
      ? "members"
      : team.canManage
        ? null
        : member.isLead
          ? "lead"
          : member.userId === viewerId
            ? "self"
            : null;
  return { lead, remove };
}

/** Why the caller cannot add members, or null where they can. */
export function addMembersBlock(
  team: Pick<TeamDetail, "team" | "members" | "canChangeMembers">,
  organizationSize: number,
): TeamUnavailable | null {
  if (team.team.archivedAt !== null) return "archived";
  if (!team.canChangeMembers) return "members";
  return team.members.length >= organizationSize ? "everyone" : null;
}

/** Why the caller cannot rename, archive or restore the team, or null. */
export function manageBlock(
  team: Pick<TeamDetail, "canManage">,
): TeamUnavailable | null {
  return team.canManage ? null : "manage";
}

/**
 * The people a search finds among `people`, by any part of their name,
 * case ignored, in name order.
 */
export function matchingPeople(
  people: readonly { userId: string; name: string }[],
  query: string,
): { userId: string; name: string }[] {
  const wanted = query.trim().toLocaleLowerCase();
  return people
    .filter(({ name }) => name.toLocaleLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name));
}
