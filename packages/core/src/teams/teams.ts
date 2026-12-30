// Teams (#103, step 3): what the `/api/teams` routes change and read. Every
// change is recorded in `core.access_history` under the team, and emitted as
// a `teams.*` event through the outbox, in the transaction that makes it.
//
// Who may do what (decision 1): every member reads all teams and their
// members. Owners and admins create, rename, archive and restore teams, set
// and remove lead flags, and add and remove any member, themselves included.
// A lead adds and removes the ordinary members of their own team, never
// themselves and never another lead. Row-Level Security enforces the same
// on `core.team` and `core.team_member` (migrations 0031 to 0034); these
// checks give the caller a code instead of a silent no-op.
import { randomUUID } from "node:crypto";
import {
  TEAM_ERRORS,
  TEAM_EVENTS,
  TEAM_MEMBERS_MAX,
  type Team,
  type TeamDetail,
  type TeamField,
  type TeamHistoryPage,
  type TeamMember,
  type TeamSummary,
  type TeamWorkspaceGrant,
  splitAccessHistoryCursor,
} from "@mediaapp/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import { accessHistory, membership, team, teamMember } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { nameKey } from "../items/catalog.ts";
import type { EventEnvelope } from "../modules/manifest.ts";
import { writeEvents } from "../modules/outbox.ts";
import { writeCoreNotification } from "../notifications/delivery.ts";
import { tellOfDeparture } from "../workflows/notify.ts";
import { asWorkspaceUser, workspaceLabels } from "../workspaces/access.ts";
import { asWholeOrganization } from "../workspaces/workspaces.ts";

const notFound = () => new CoreError(TEAM_ERRORS.notFound, 404);
const archived = () => new CoreError(TEAM_ERRORS.archived, 409);
const denied = () => new CoreError("error.permission.denied", 403);

/** Turns the database's refusals of a team change into codes. */
function teamError(error: unknown): unknown {
  switch (violatedConstraint(error)) {
    case "team_name_unique":
      return new CoreError(TEAM_ERRORS.nameTaken, 409);
    case "team_member_membership_fk":
      return new CoreError("error.organization.member_not_found", 404);
    default:
      return error;
  }
}

async function checked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw teamError(error);
  }
}

/** Whether the user of `tx` is an owner or admin (or core). */
async function managesTeams(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute<{ allowed: boolean }>(
    sql`select core.sees_all_workspaces() as allowed`,
  );
  return rows[0]?.allowed === true;
}

type TeamRow = typeof team.$inferSelect;

function toTeam(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The team `teamId` of the organization, under its lock (`core.team:<id>`,
 * the one migration 0033 takes): changes to one team's members, flags and
 * archive state wait for each other, so the member cap and the "last lead"
 * check count what is really there.
 */
export async function lockTeam(
  tx: Transaction,
  orgId: string,
  teamId: string,
): Promise<TeamRow> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`core.team:${teamId}`}, 0))`,
  );
  const [row] = await tx
    .select()
    .from(team)
    .where(and(eq(team.orgId, orgId), eq(team.id, teamId)));
  if (!row) throw notFound();
  return row;
}

async function membersOf(
  tx: Transaction,
  orgId: string,
  teamId: string,
): Promise<TeamMember[]> {
  const rows = await tx
    .select({
      userId: teamMember.userId,
      isLead: teamMember.isLead,
      addedAt: teamMember.addedAt,
    })
    .from(teamMember)
    .where(and(eq(teamMember.orgId, orgId), eq(teamMember.teamId, teamId)))
    .orderBy(
      sql`${teamMember.isLead} desc`,
      teamMember.addedAt,
      teamMember.userId,
    );
  return rows.map((row) => ({ ...row, addedAt: row.addedAt.toISOString() }));
}

/**
 * What membership of the team gives: the workspaces it is a member of and
 * its role in each. The rows are read for the whole organization, since
 * those of a workspace the viewer cannot open are hidden from them; such a
 * workspace is then sent as null, never named, numbered or identified
 * (#105, decision 11). Whether the viewer can open it is decided as the
 * viewer, as the team's history decides it.
 */
async function workspacesOf(
  tx: Transaction,
  orgId: string,
  teamId: string,
): Promise<TeamWorkspaceGrant[]> {
  const { rows } = await asWholeOrganization(tx, () =>
    tx.execute<{
      workspace_id: string;
      archived: boolean;
      role_id: string;
      role_key: string | null;
      role_name: string | null;
    }>(
      sql`select tw.workspace_id, w.archived_at is not null as archived,
                 r.id as role_id, r.key as role_key, r.name as role_name
            from core.team_workspace tw
            join core.workspaces w
              on w.org_id = tw.org_id and w.id = tw.workspace_id
            join core.workspace_roles r
              on r.org_id = tw.org_id and r.id = tw.role_id
           where tw.org_id = ${orgId} and tw.team_id = ${teamId}
           order by w.number, w.id`,
    ),
  );
  const openable = await workspaceLabels(
    tx,
    orgId,
    rows.map(({ workspace_id }) => workspace_id),
  );
  const grants = rows.map((row): TeamWorkspaceGrant => {
    const label = openable.get(row.workspace_id);
    return {
      workspace: label
        ? { id: row.workspace_id, ...label, archived: row.archived }
        : null,
      role: { id: row.role_id, key: row.role_key, name: row.role_name },
    };
  });
  // Those the viewer can open first, by number; the others after them.
  return [
    ...grants.filter(({ workspace }) => workspace !== null),
    ...grants.filter(({ workspace }) => workspace === null),
  ];
}

async function detail(
  tx: Transaction,
  orgId: string,
  actorId: string,
  row: TeamRow,
): Promise<TeamDetail> {
  const members = await membersOf(tx, orgId, row.id);
  const workspaces = await workspacesOf(tx, orgId, row.id);
  const canManage = await managesTeams(tx);
  const leads = members.some(
    (member) => member.userId === actorId && member.isLead,
  );
  return {
    team: toTeam(row),
    members,
    workspaces,
    canManage,
    canChangeMembers: row.archivedAt === null && (canManage || leads),
    canReadHistory: canManage || leads,
  };
}

function record(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  teamId: string,
  change: { action: string } & Record<string, unknown>,
) {
  return tx
    .insert(accessHistory)
    .values({ orgId, actorId, subjectType: "team", subjectId: teamId, change });
}

/** Writes `teams.*` events to the outbox in `tx`, caused by `actorId`. */
export function emitTeamEvents(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  events: readonly { name: string; payload: Record<string, unknown> }[],
): Promise<void> {
  const occurredAt = new Date().toISOString();
  return writeEvents(
    tx,
    events.map(({ name, payload }): EventEnvelope => ({
      id: randomUUID(),
      name,
      version: 1,
      orgId,
      occurredAt,
      actor: actorId ? { type: "user", id: actorId } : { type: "system" },
      payload,
    })),
  );
}

/**
 * Tells owners and admins, through the outbox, about each active team of
 * `teamIds` that has no lead left (#103, "A team without a lead"). Runs in
 * the transaction that removed the lead, after the change.
 */
async function reportTeamsWithoutLead(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  teamIds: readonly string[],
): Promise<void> {
  if (teamIds.length === 0) return;
  const { rows: leaderless } = await tx.execute<{ id: string; name: string }>(
    sql`select t.id, t.name from core.team t
         where t.org_id = ${orgId} and t.archived_at is null
           and t.id in (${sql.join(
             teamIds.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})
           and not exists (
             select 1 from core.team_member m
              where m.org_id = t.org_id and m.team_id = t.id and m.is_lead)`,
  );
  if (leaderless.length === 0) return;
  const managers = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .where(
      and(
        eq(membership.orgId, orgId),
        inArray(membership.role, ["owner", "admin"]),
      ),
    );
  for (const { id, name } of leaderless) {
    await writeCoreNotification(tx, orgId, actorId, "team_no_lead", {
      to: managers.map(({ userId }) => userId),
      // The name as it was when sent, for the inbox line.
      params: { teamId: id, team: name },
      groupKey: `core.team:${id}`,
    });
  }
}

// --- Reading ---------------------------------------------------------------

export interface TeamListQuery {
  /** A part of the name, case ignored. */
  name?: string | undefined;
  archived: "exclude" | "include" | "only";
}

/**
 * The teams of the organization, by name, with their leads, their size and
 * whether `actorId` is in them.
 */
export function listTeams(
  db: Database,
  orgId: string,
  actorId: string,
  { name, archived: which }: TeamListQuery,
): Promise<TeamSummary[]> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const filters = [
      which === "exclude" ? sql`t.archived_at is null` : undefined,
      which === "only" ? sql`t.archived_at is not null` : undefined,
      name?.trim()
        ? sql`position(${nameKey(name)} in t.name_key) > 0`
        : undefined,
    ].filter((filter) => filter !== undefined);
    const { rows } = await tx.execute<{
      id: string;
      name: string;
      description: string | null;
      archived_at: string | null;
      created_by: string | null;
      created_at: string;
      updated_at: string;
      lead_ids: string[];
      member_count: number;
      is_member: boolean;
    }>(
      sql`select t.id, t.name, t.description, t.archived_at, t.created_by,
                 t.created_at, t.updated_at,
                 coalesce(array(
                   select m.user_id from core.team_member m
                    where m.org_id = t.org_id and m.team_id = t.id and m.is_lead
                    order by m.added_at, m.user_id
                 ), '{}') as lead_ids,
                 (select count(*) from core.team_member m
                   where m.org_id = t.org_id and m.team_id = t.id)::int as member_count,
                 exists (select 1 from core.team_member m
                          where m.org_id = t.org_id and m.team_id = t.id
                            and m.user_id = ${actorId}) as is_member
            from core.team t
           where t.org_id = ${orgId}
             ${filters.length === 0 ? sql`` : sql`and ${sql.join(filters, sql` and `)}`}
           order by t.name_key, t.id`,
    );
    const iso = (value: string) => new Date(value).toISOString();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      archivedAt: row.archived_at === null ? null : iso(row.archived_at),
      createdBy: row.created_by,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      leadIds: row.lead_ids,
      memberCount: Number(row.member_count),
      isMember: row.is_member,
    }));
  });
}

/** One team with its members, for every member of the organization. */
export function getTeam(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
): Promise<TeamDetail> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const [row] = await tx
      .select()
      .from(team)
      .where(and(eq(team.orgId, orgId), eq(team.id, teamId)));
    if (!row) throw notFound();
    return detail(tx, orgId, actorId, row);
  });
}

export interface TeamHistoryQuery {
  cursor?: string | undefined;
  limit: number;
}

/**
 * Whether `actorId` is a lead of `teamId`. The team rows are readable by
 * every member, so this reads them directly.
 */
async function leadsTeam(
  tx: Transaction,
  orgId: string,
  teamId: string,
  actorId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ isLead: teamMember.isLead })
    .from(teamMember)
    .where(
      and(
        eq(teamMember.orgId, orgId),
        eq(teamMember.teamId, teamId),
        eq(teamMember.userId, actorId),
      ),
    );
  return row?.isLead === true;
}

/** Whether `userId` leads a team of the organization that is not archived. */
export async function leadsAnyTeam(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: team.id })
    .from(teamMember)
    .innerJoin(
      team,
      and(eq(team.orgId, teamMember.orgId), eq(team.id, teamMember.teamId)),
    )
    .where(
      and(
        eq(teamMember.orgId, orgId),
        eq(teamMember.userId, userId),
        eq(teamMember.isLead, true),
        isNull(team.archivedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The team's slice of the access history, newest first. Only owners,
 * admins and the team's leads read it; anyone else gets
 * `error.permission.denied`.
 */
export function teamHistory(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
  { cursor, limit }: TeamHistoryQuery,
): Promise<TeamHistoryPage> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const [row] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.orgId, orgId), eq(team.id, teamId)));
    if (!row) throw notFound();
    if (
      !(await managesTeams(tx)) &&
      !(await leadsTeam(tx, orgId, teamId, actorId))
    ) {
      throw denied();
    }
    const after = cursor ? splitAccessHistoryCursor(cursor) : undefined;
    const { rows } = await tx.execute<{
      id: string;
      at: string;
      actor_id: string | null;
      change: Record<string, unknown>;
      cursor: string;
    }>(
      sql`select h.id, h.at, h.actor_id, h.change,
                 to_char(h.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || h.id as cursor
            from core.access_history h
           where h.org_id = ${orgId} and h.subject_type = 'team'
             and h.subject_id = ${teamId}
             ${
               after
                 ? sql`and h.seq < (select c.seq from core.access_history c where c.org_id = ${orgId} and c.id = ${after.id}::uuid)`
                 : sql``
             }
           order by h.seq desc
           limit ${limit + 1}`,
    );
    const page = rows.slice(0, limit);
    // A workspace the viewer cannot open is never named, not even by id
    // (#105, decision 11): its id becomes null.
    const workspaceOf = (change: Record<string, unknown>) =>
      typeof change["workspaceId"] === "string"
        ? change["workspaceId"]
        : undefined;
    const openable = await workspaceLabels(
      tx,
      orgId,
      page
        .map(({ change }) => workspaceOf(change))
        .filter((id) => id !== undefined),
    );
    return {
      entries: page.map((entry) => {
        const workspaceId = workspaceOf(entry.change);
        const change =
          workspaceId === undefined || openable.has(workspaceId)
            ? entry.change
            : { ...entry.change, workspaceId: null };
        return {
          id: entry.id,
          at: new Date(entry.at).toISOString(),
          actorId: entry.actor_id,
          change: change as TeamHistoryPage["entries"][number]["change"],
        };
      }),
      nextCursor:
        rows.length > limit ? (page[page.length - 1]?.cursor ?? null) : null,
    };
  });
}

// --- Owners and admins: the team itself ------------------------------------

/** Creates a team, as `actorId`, an owner or admin. */
export function createTeam(
  db: Database,
  orgId: string,
  actorId: string,
  input: { name: string; description?: string | undefined },
): Promise<TeamDetail> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      if (!(await managesTeams(tx))) throw denied();
      const name = input.name.trim();
      const description = input.description?.trim() || null;
      const [row] = await tx
        .insert(team)
        .values({
          orgId,
          name,
          nameKey: nameKey(name),
          description,
          createdBy: actorId,
        })
        .returning();
      if (!row) throw new Error("Team not created.");
      await record(tx, orgId, actorId, row.id, {
        action: "team.created",
        name,
      });
      await emitTeamEvents(tx, orgId, actorId, [
        { name: TEAM_EVENTS.created, payload: { teamId: row.id } },
      ]);
      return detail(tx, orgId, actorId, row);
    }),
  );
}

export interface TeamChange {
  name?: string | undefined;
  /** Null clears it. */
  description?: string | null | undefined;
  archived?: boolean | undefined;
}

/**
 * Renames, describes, archives or restores a team, as `actorId`, an owner
 * or admin. An archived team changes only by being restored; a change that
 * restores it may rename it in the same request.
 */
export function updateTeam(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
  change: TeamChange,
): Promise<TeamDetail> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      if (!(await managesTeams(tx))) throw denied();
      const row = await lockTeam(tx, orgId, teamId);
      const restoring = change.archived === false && row.archivedAt !== null;
      const archiving = change.archived === true && row.archivedAt === null;
      const name = change.name?.trim();
      const description =
        change.description === undefined
          ? undefined
          : change.description?.trim() || null;
      const renamed = name !== undefined && name !== row.name;
      const described =
        description !== undefined && description !== row.description;
      if (row.archivedAt !== null && !restoring && (renamed || described)) {
        throw archived();
      }
      const ofTeam = and(eq(team.orgId, orgId), eq(team.id, teamId));
      const events: { name: string; payload: Record<string, unknown> }[] = [];
      if (restoring) {
        await tx
          .update(team)
          .set({ archivedAt: null, updatedAt: sql`now()` })
          .where(ofTeam);
        await record(tx, orgId, actorId, teamId, { action: "team.restored" });
        events.push({ name: TEAM_EVENTS.restored, payload: { teamId } });
      }
      const fields: TeamField[] = [];
      if (renamed) {
        await tx
          .update(team)
          .set({ name, nameKey: nameKey(name), updatedAt: sql`now()` })
          .where(ofTeam);
        await record(tx, orgId, actorId, teamId, {
          action: "team.renamed",
          from: row.name,
          to: name,
        });
        fields.push("name");
      }
      if (described) {
        await tx
          .update(team)
          .set({ description, updatedAt: sql`now()` })
          .where(ofTeam);
        await record(tx, orgId, actorId, teamId, {
          action: "team.description_changed",
        });
        fields.push("description");
      }
      if (fields.length > 0) {
        events.push({ name: TEAM_EVENTS.updated, payload: { teamId, fields } });
      }
      if (archiving) {
        await tx
          .update(team)
          .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
          .where(ofTeam);
        await record(tx, orgId, actorId, teamId, { action: "team.archived" });
        events.push({ name: TEAM_EVENTS.archived, payload: { teamId } });
        await tellOfDeparture(tx, orgId, actorId, {
          kind: "team_archived",
          teamId,
        });
      }
      await emitTeamEvents(tx, orgId, actorId, events);
      const [updated] = await tx.select().from(team).where(ofTeam);
      if (!updated) throw notFound();
      return detail(tx, orgId, actorId, updated);
    }),
  );
}

// --- Members ---------------------------------------------------------------

/**
 * The open team `teamId` and whether `actorId` may change its ordinary
 * members: an owner or admin, or a lead of it. Anyone else is refused.
 */
async function changeableTeam(
  tx: Transaction,
  orgId: string,
  actorId: string,
  teamId: string,
): Promise<{ row: TeamRow; manages: boolean }> {
  const row = await lockTeam(tx, orgId, teamId);
  const manages = await managesTeams(tx);
  if (!manages) {
    const [own] = await tx
      .select({ isLead: teamMember.isLead })
      .from(teamMember)
      .where(
        and(
          eq(teamMember.orgId, orgId),
          eq(teamMember.teamId, teamId),
          eq(teamMember.userId, actorId),
        ),
      );
    if (!own?.isLead) throw denied();
  }
  if (row.archivedAt !== null) throw archived();
  return { row, manages };
}

/**
 * Adds members of the organization to a team as ordinary members, as an
 * owner, an admin or a lead of the team. Someone already in it is left as
 * they are. Refused with `error.team.too_many_members` when the team would
 * pass 500 members, and with `error.organization.member_not_found` (naming
 * the id) for someone who is not a member of the organization.
 */
export function addTeamMembers(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
  userIds: readonly string[],
): Promise<TeamDetail> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const { row } = await changeableTeam(tx, orgId, actorId, teamId);
      const wanted = [...new Set(userIds.map((id) => id.toLowerCase()))];
      const known = new Set(
        (
          await tx
            .select({ userId: membership.userId })
            .from(membership)
            .where(
              and(
                eq(membership.orgId, orgId),
                inArray(membership.userId, wanted),
              ),
            )
        ).map(({ userId }) => userId),
      );
      const stranger = wanted.find((userId) => !known.has(userId));
      if (stranger !== undefined) {
        throw new CoreError("error.organization.member_not_found", 404, {
          userId: stranger,
        });
      }
      const current = await membersOf(tx, orgId, teamId);
      const present = new Set(current.map(({ userId }) => userId));
      const added = wanted.filter((userId) => !present.has(userId));
      if (current.length + added.length > TEAM_MEMBERS_MAX) {
        throw new CoreError(TEAM_ERRORS.tooManyMembers, 409, {
          maximum: TEAM_MEMBERS_MAX,
        });
      }
      if (added.length > 0) {
        await tx
          .insert(teamMember)
          .values(added.map((userId) => ({ orgId, teamId, userId })));
        await tx.insert(accessHistory).values(
          added.map((userId) => ({
            orgId,
            actorId,
            subjectType: "team" as const,
            subjectId: teamId,
            change: { action: "member.added", userId },
          })),
        );
        await emitTeamEvents(
          tx,
          orgId,
          actorId,
          added.map((userId) => ({
            name: TEAM_EVENTS.memberAdded,
            payload: { teamId, userId, isLead: false },
          })),
        );
      }
      return detail(tx, orgId, actorId, row);
    }),
  );
}

/** The row of `userId` in the team, or a refusal. */
async function memberRow(
  tx: Transaction,
  orgId: string,
  teamId: string,
  userId: string,
): Promise<{ isLead: boolean }> {
  const [row] = await tx
    .select({ isLead: teamMember.isLead })
    .from(teamMember)
    .where(
      and(
        eq(teamMember.orgId, orgId),
        eq(teamMember.teamId, teamId),
        eq(teamMember.userId, userId),
      ),
    );
  if (!row) throw new CoreError(TEAM_ERRORS.memberNotFound, 404);
  return row;
}

/**
 * Sets or removes a member's lead flag, as `actorId`, an owner or admin.
 * Removing the last lead of the team tells owners and admins.
 */
export function changeTeamMember(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
  userId: string,
  isLead: boolean,
): Promise<TeamDetail> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      if (!(await managesTeams(tx))) throw denied();
      const { row } = await changeableTeam(tx, orgId, actorId, teamId);
      const before = await memberRow(tx, orgId, teamId, userId);
      if (before.isLead !== isLead) {
        await tx
          .update(teamMember)
          .set({ isLead })
          .where(
            and(
              eq(teamMember.orgId, orgId),
              eq(teamMember.teamId, teamId),
              eq(teamMember.userId, userId),
            ),
          );
        await record(tx, orgId, actorId, teamId, {
          action: isLead ? "member.lead_set" : "member.lead_removed",
          userId,
        });
        await emitTeamEvents(tx, orgId, actorId, [
          {
            name: TEAM_EVENTS.memberUpdated,
            payload: { teamId, userId, isLead },
          },
        ]);
        if (!isLead) await reportTeamsWithoutLead(tx, orgId, actorId, [teamId]);
      }
      return detail(tx, orgId, actorId, row);
    }),
  );
}

/**
 * Removes `userId` from a team. Owners and admins remove anyone, themselves
 * included; a lead removes only an ordinary member other than themselves.
 * Removing the last lead tells owners and admins.
 */
export function removeTeamMember(
  db: Database,
  orgId: string,
  actorId: string,
  teamId: string,
  userId: string,
): Promise<void> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const { manages } = await changeableTeam(tx, orgId, actorId, teamId);
      const target = await memberRow(tx, orgId, teamId, userId);
      if (!manages && (target.isLead || userId === actorId)) throw denied();
      await tx
        .delete(teamMember)
        .where(
          and(
            eq(teamMember.orgId, orgId),
            eq(teamMember.teamId, teamId),
            eq(teamMember.userId, userId),
          ),
        );
      await record(tx, orgId, actorId, teamId, {
        action: "member.removed",
        userId,
        isLead: target.isLead,
      });
      await emitTeamEvents(tx, orgId, actorId, [
        {
          name: TEAM_EVENTS.memberRemoved,
          payload: { teamId, userId, isLead: target.isLead },
        },
      ]);
      if (target.isLead) {
        await reportTeamsWithoutLead(tx, orgId, actorId, [teamId]);
      }
      await tellOfDeparture(tx, orgId, actorId, {
        kind: "team_member",
        userId,
        teamId,
      });
    }),
  );
}

/**
 * Takes, in `tx`, the lock of every team `userId` is in. Removing them from
 * the organization calls this before it locks their membership row: adding
 * someone to a team holds the team's lock and then waits on that row for
 * its foreign key, so the other order could deadlock. Returns the teams.
 */
export async function lockTeamsOf(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ teamId: teamMember.teamId })
    .from(teamMember)
    .where(and(eq(teamMember.orgId, orgId), eq(teamMember.userId, userId)))
    .orderBy(teamMember.teamId);
  for (const { teamId } of rows) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`core.team:${teamId}`}, 0))`,
    );
  }
  return rows.map(({ teamId }) => teamId);
}

/**
 * Before `userId` leaves the organization, in the transaction that removes
 * them: records and emits `teams.member.removed` for every team they are
 * in (the cascade then deletes the rows), and tells owners and admins about
 * each active team they were the last lead of. The no-lead check runs on
 * the rows as they will be once the person is gone.
 */
export async function recordTeamDepartures(
  tx: Transaction,
  orgId: string,
  userId: string,
  actorId: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    const rows = await tx
      .select({ teamId: teamMember.teamId, isLead: teamMember.isLead })
      .from(teamMember)
      .where(and(eq(teamMember.orgId, orgId), eq(teamMember.userId, userId)))
      .orderBy(teamMember.teamId);
    if (rows.length === 0) return;
    for (const { teamId } of rows) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`core.team:${teamId}`}, 0))`,
      );
    }
    await tx.insert(accessHistory).values(
      rows.map(({ teamId, isLead }) => ({
        orgId,
        actorId,
        subjectType: "team" as const,
        subjectId: teamId,
        change: { action: "member.removed", userId, isLead },
      })),
    );
    await emitTeamEvents(
      tx,
      orgId,
      actorId,
      rows.map(({ teamId, isLead }) => ({
        name: TEAM_EVENTS.memberRemoved,
        payload: { teamId, userId, isLead },
      })),
    );
    const led = rows.filter(({ isLead }) => isLead).map(({ teamId }) => teamId);
    if (led.length === 0) return;
    // Their rows go with the membership, after this; take them out now so
    // the check sees the teams as they will be.
    await tx
      .delete(teamMember)
      .where(
        and(
          eq(teamMember.orgId, orgId),
          eq(teamMember.userId, userId),
          inArray(teamMember.teamId, led),
        ),
      );
    await reportTeamsWithoutLead(tx, orgId, actorId, led);
  });
}
