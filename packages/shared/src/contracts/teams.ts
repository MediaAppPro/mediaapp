// The `teams` capability (module contract, section 21; #103): core declares
// and provides it, and it is always present. A team is a named group of
// members of an organization. It can be a member of workspaces, with one
// workspace role in each, and gives that role to every one of its members
// there. A module stores a team's id as a plain value and reads teams
// through this capability.
import * as z from "zod";
import { id, timestamp } from "../schemas/common.ts";
import { noNul } from "./search.ts";

/** The capability's name, as given to `ctx.capability`. */
export const TEAMS_CAPABILITY = "teams";

export const TEAM_NAME_MAX = 100;
export const TEAM_DESCRIPTION_MAX = 1_000;
/** A technical cap on the members of one team, not a plan limit. */
export const TEAM_MEMBERS_MAX = 500;
/** The most teams `get` takes per call. */
export const TEAMS_BATCH_MAX = 500;

/**
 * The permissions core declares for teams; both are organization-scoped.
 * `read`: every member sees all teams and their members. `manage`: owners
 * and admins create, rename, archive and restore teams, set or remove lead
 * flags and change the members of any team. A lead of a team adds and
 * removes its ordinary members without `manage`; core checks the lead flag
 * on that team. Owners and admins manage every team's members, themselves
 * included; a lead or a plain member never removes themselves. Adding a team to a
 * workspace, or changing or removing its role there, needs
 * `workspace.members.manage` in that workspace.
 */
export const TEAM_PERMISSIONS = {
  read: "teams.read",
  manage: "teams.manage",
} as const;

/** The error codes of teams. Parameters are named where a code has them. */
export const TEAM_ERRORS = {
  /** No such team in the organization. */
  notFound: "error.team.not_found",
  /** Another team, archived or not, has the same name, case ignored. */
  nameTaken: "error.team.name_taken",
  /** The team is archived: it cannot be changed or given a workspace. */
  archived: "error.team.archived",
  /** The team would pass `TEAM_MEMBERS_MAX`; `{ maximum }`. */
  tooManyMembers: "error.team.too_many_members",
  /** The person is already a member of the team. */
  memberExists: "error.team.member_exists",
  /** The person is not a member of the team. */
  memberNotFound: "error.team.member_not_found",
  /** The team is already a member of the workspace. */
  workspaceExists: "error.team.workspace_exists",
  /** The team is not a member of the workspace. */
  workspaceNotFound: "error.team.workspace_not_found",
} as const;

export const teamName = z
  .string()
  .trim()
  .min(1)
  .max(TEAM_NAME_MAX)
  .refine(noNul);
export const teamDescription = z
  .string()
  .trim()
  .min(1)
  .max(TEAM_DESCRIPTION_MAX)
  .refine(noNul);

/** One team, as core holds it. */
export const team = z.object({
  id,
  name: z.string(),
  description: z.string().nullable(),
  /** Set while the team is archived; an archived team gives no access. */
  archivedAt: timestamp.nullable(),
  /** Null once the user who created it has been deleted. */
  createdBy: id.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Team = z.infer<typeof team>;

/** A member of a team. */
export const teamMember = z.object({
  userId: id,
  isLead: z.boolean(),
  addedAt: timestamp,
});
export type TeamMember = z.infer<typeof teamMember>;

/** A team someone belongs to, with whether they lead it. */
export const memberTeam = team.extend({ isLead: z.boolean() });
export type MemberTeam = z.infer<typeof memberTeam>;

export const teamIds = z.array(id).min(1).max(TEAMS_BATCH_MAX);

/** Teams by id, archived or not; `missing` lists ids the organization lacks. */
export const teamsFound = z.object({
  teams: z.array(team),
  missing: z.array(id),
});
export type TeamsFound = z.infer<typeof teamsFound>;

/** Which teams `list` returns, by name. */
export const teamFilter = z.strictObject({
  /** A part of the name, case ignored. */
  name: z.string().max(TEAM_NAME_MAX).refine(noNul).optional(),
  /**
   * Only teams that are members of this workspace, by id. A team can be
   * given work in a workspace exactly when it is a member of it.
   */
  workspace: id.optional(),
  /** Archived teams too; by default only active ones. */
  includeArchived: z.boolean().optional(),
});
export type TeamFilter = z.input<typeof teamFilter>;

/** The fields of a team that `teams.team.updated` names. */
export const TEAM_FIELDS = ["name", "description"] as const;
export type TeamField = (typeof TEAM_FIELDS)[number];

/**
 * The payload of `teams.team.*`. `fields` names the changed fields in
 * `teams.team.updated`. Handlers accept unknown fields, which a newer core
 * may add.
 */
export const teamEventPayload = z.object({
  teamId: id,
  fields: z.array(z.enum(TEAM_FIELDS)).optional(),
});
export type TeamEventPayload = z.infer<typeof teamEventPayload>;

/**
 * The payload of `teams.member.*`: the person and their lead flag after the
 * change (before it, for `teams.member.removed`).
 */
export const teamMemberEventPayload = z.object({
  teamId: id,
  userId: id,
  isLead: z.boolean(),
});
export type TeamMemberEventPayload = z.infer<typeof teamMemberEventPayload>;

/**
 * The payload of `teams.workspace.*`: the workspace by id and the team's
 * role there after the change (before it, for `teams.workspace.removed`).
 */
export const teamWorkspaceEventPayload = z.object({
  teamId: id,
  workspaceId: id,
  roleId: id,
});
export type TeamWorkspaceEventPayload = z.infer<
  typeof teamWorkspaceEventPayload
>;

/**
 * The events core emits for teams, through the outbox, in the same
 * transaction as the change. Teams are never deleted, so a module keeps the
 * team ids it holds.
 */
export const TEAM_EVENTS = {
  created: "teams.team.created",
  updated: "teams.team.updated",
  archived: "teams.team.archived",
  restored: "teams.team.restored",
  memberAdded: "teams.member.added",
  /** A lead flag set or removed. */
  memberUpdated: "teams.member.updated",
  /**
   * A person left a team: removed by an owner, an admin or a lead, or by
   * leaving the organization. In that last case the cascade removes their
   * team rows, and core emits this event for each of those teams in the
   * same transaction, so a module's team queue never keeps someone who has
   * left. A team that so loses its last lead is reported to owners and
   * admins, as any team that loses its last lead.
   */
  memberRemoved: "teams.member.removed",
  workspaceAdded: "teams.workspace.added",
  /** The team's role in the workspace changed. */
  workspaceUpdated: "teams.workspace.updated",
  workspaceRemoved: "teams.workspace.removed",
} as const;

/**
 * What `ctx.capability<Teams>("teams")` returns. Every call reads the
 * caller's organization and is open to a handler or job with no user. It
 * only reads: teams are changed through core's routes. Never called inside
 * `ctx.db.tx`.
 */
export interface Teams {
  /** Up to 500 teams by id, archived or not; missing ids are reported, not thrown. */
  get(ids: readonly string[]): Promise<TeamsFound>;
  /** Teams of the organization, by name and by workspace; active only unless asked. */
  list(filter?: TeamFilter): Promise<Team[]>;
  /** A team's members with the lead flag, or null when there is no such team. */
  members(teamId: string): Promise<TeamMember[] | null>;
  /** The teams a member belongs to, archived ones included, with the lead flag. */
  teamsOf(userId: string): Promise<MemberTeam[]>;
}
