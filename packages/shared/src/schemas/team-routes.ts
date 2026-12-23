// The routes for teams (#103, step 3), at `/api/teams`. Every member reads
// all teams and their members; owners and admins create, change, archive
// and restore them and set lead flags; a lead adds and removes the ordinary
// members of their own team. A team's workspaces are changed on the
// workspace's members page (step 4), not here.
import * as z from "zod";
import {
  TEAM_MEMBERS_MAX,
  TEAM_NAME_MAX,
  team,
  teamDescription,
  teamMember,
  teamName,
} from "../contracts/teams.ts";
import { noNul } from "../contracts/search.ts";
import { id } from "./common.ts";
import { defineRoutes } from "./routes.ts";
import { accessHistoryCursor, roleSummary } from "./workspace-routes.ts";
import { visibleWorkspace } from "./workspaces.ts";

/** The most history entries one page of a team's history holds. */
export const TEAM_HISTORY_PAGE_MAX = 100;

const teamParams = z.strictObject({ teamId: id });
const teamMemberParams = z.strictObject({ teamId: id, userId: id });

/**
 * A team in the list: the team, its leads, how many members it has, and
 * whether the caller is one of them.
 */
export const teamSummary = team.extend({
  leadIds: z.array(id),
  memberCount: z.number().int().min(0),
  isMember: z.boolean(),
});
export type TeamSummary = z.infer<typeof teamSummary>;

/**
 * A workspace the team is a member of, with the role it gives every member
 * of the team there. `workspace` is null for a workspace the viewer cannot
 * open (another, one they are not in, or, for anyone but an owner or admin,
 * an archived one): the page names it "Another workspace", and neither its
 * id, its number nor its name is sent (#105, decision 11). The rows of an
 * archived team are kept, and listed: they give nothing until it is
 * restored.
 */
export const teamWorkspaceGrant = z.object({
  workspace: visibleWorkspace.nullable(),
  role: roleSummary,
});
export type TeamWorkspaceGrant = z.infer<typeof teamWorkspaceGrant>;

/**
 * One team with its members. `workspaces`: what membership gives, the
 * workspaces it is a member of and its role in each; those the viewer can
 * open by number, then the others. `canManage`: the caller is an owner or admin.
 * `canChangeMembers`: the caller may add and remove ordinary members, as an
 * owner, an admin or a lead of the team; never while it is archived.
 * `canReadHistory`: the caller may read the team's history, as an owner, an
 * admin or a lead of the team.
 */
export const teamDetail = z.object({
  team,
  members: z.array(teamMember),
  workspaces: z.array(teamWorkspaceGrant),
  canManage: z.boolean(),
  canChangeMembers: z.boolean(),
  canReadHistory: z.boolean(),
});
export type TeamDetail = z.infer<typeof teamDetail>;

/** One change in a team's history, as in the access history. */
const teamHistoryEntry = z.object({
  id,
  at: z.iso.datetime(),
  /** Null when no person caused it, or the person was deleted. */
  actorId: id.nullable(),
  change: z.record(z.string(), z.json()),
});

const teamHistoryPage = z.object({
  entries: z.array(teamHistoryEntry),
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: z.string().nullable(),
});
export type TeamHistoryPage = z.infer<typeof teamHistoryPage>;

export const teamRoutes = defineRoutes({
  /** Every team, by name; archived ones only when asked. */
  listTeams: {
    method: "GET",
    url: "/api/teams",
    schema: {
      querystring: z.strictObject({
        name: z.string().max(TEAM_NAME_MAX).refine(noNul).optional(),
        archived: z.enum(["exclude", "include", "only"]).default("exclude"),
      }),
      response: { 200: z.object({ teams: z.array(teamSummary) }) },
    },
  },

  /** Owners and admins. */
  createTeam: {
    method: "POST",
    url: "/api/teams",
    schema: {
      body: z.strictObject({
        name: teamName,
        description: teamDescription.optional(),
      }),
      response: { 201: teamDetail },
    },
  },

  getTeam: {
    method: "GET",
    url: "/api/teams/:teamId",
    schema: { params: teamParams, response: { 200: teamDetail } },
  },

  /**
   * Owners and admins: rename, describe (null clears it), archive or
   * restore. An archived team changes only by being restored.
   */
  updateTeam: {
    method: "PATCH",
    url: "/api/teams/:teamId",
    schema: {
      params: teamParams,
      body: z.strictObject({
        name: teamName.optional(),
        description: teamDescription.nullable().optional(),
        archived: z.boolean().optional(),
      }),
      response: { 200: teamDetail },
    },
  },

  /**
   * Adds members of the organization as ordinary members. Owners, admins
   * and the team's leads. Someone already in the team is left as they are.
   */
  addTeamMembers: {
    method: "POST",
    url: "/api/teams/:teamId/members",
    schema: {
      params: teamParams,
      body: z.strictObject({
        userIds: z.array(id).min(1).max(TEAM_MEMBERS_MAX),
      }),
      response: { 200: teamDetail },
    },
  },

  /** Owners and admins: set or remove a member's lead flag. */
  changeTeamMember: {
    method: "PATCH",
    url: "/api/teams/:teamId/members/:userId",
    schema: {
      params: teamMemberParams,
      body: z.strictObject({ isLead: z.boolean() }),
      response: { 200: teamDetail },
    },
  },

  /**
   * Owners and admins remove anyone, themselves included; a lead removes
   * an ordinary member other than themselves.
   */
  removeTeamMember: {
    method: "DELETE",
    url: "/api/teams/:teamId/members/:userId",
    schema: {
      params: teamMemberParams,
      response: { 204: z.undefined() },
    },
  },

  /** The team's history, newest first, for every member. */
  teamHistory: {
    method: "GET",
    url: "/api/teams/:teamId/history",
    schema: {
      params: teamParams,
      querystring: z.strictObject({
        cursor: accessHistoryCursor.optional(),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(TEAM_HISTORY_PAGE_MAX)
          .default(50),
      }),
      response: { 200: teamHistoryPage },
    },
  },
});
