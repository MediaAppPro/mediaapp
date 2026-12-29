// What owners, admins and the managers of a workspace change through the
// routes (#105, PR 6): workspaces, a workspace's members, and reading the
// access history. Every change is recorded in `core.access_history`, with
// its actor, in the transaction that makes it.
//
// A workspace is named by its number. Whoever may not do something to the
// workspace with that number gets one answer, `error.workspace.not_member`,
// whatever the reason: no such workspace, one they cannot open (another
// organization's, an archived one, one they are not in), or one they can
// open without the right. So no answer tells whether a workspace exists.
import {
  type AccessHistoryEntry,
  type AccessHistoryPage,
  type AccessSubject,
  type Role,
  TEAM_EVENTS,
  type VisibleWorkspace,
  WORKSPACE_PERMISSIONS,
  type WorkspaceMember,
  type WorkspaceTeam,
  splitAccessHistoryCursor,
} from "@mediaapp/shared";
import { type SQL, and, eq, isNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  accessHistory,
  membership,
  teamWorkspace,
  workspaceMembers,
  workspaceRolePermissions,
  workspaceRoles,
  workspaces,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { nameKey } from "../items/catalog.ts";
import { emitTeamEvents, lockTeam } from "../teams/teams.ts";
import {
  asAccessAdministrator,
  asWorkspaceUser,
  isWorkspaceId,
  workspaceGrants,
} from "./access.ts";
import {
  asWholeOrganization,
  insertWorkspace,
  lockOpenWorkspaces,
  startingRoleId,
} from "./workspaces.ts";

/** The one refusal for a workspace the caller may not act on. */
const notMember = () => new CoreError("error.workspace.not_member", 403);

/** Turns the database's refusals of a workspace change into codes. */
function workspaceError(error: unknown): unknown {
  switch (violatedConstraint(error)) {
    case "workspaces_name_unique":
      return new CoreError("error.workspace.name_taken", 409);
    case "workspaces_main_open":
      return new CoreError("error.workspace.main_kept", 409);
    case "workspace_members_role_open":
      return new CoreError("error.workspace_role.archived", 409);
    case "workspace_members_membership_fk":
      return new CoreError("error.organization.member_not_found", 404);
    case "workspace_members_role_fk":
      return new CoreError("error.workspace_role.not_found", 404);
    case "team_workspace_team_open":
      return new CoreError("error.team.archived", 409);
    case "team_workspace_role_open":
      return new CoreError("error.workspace_role.archived", 409);
    case "team_workspace_role_fk":
      return new CoreError("error.workspace_role.not_found", 404);
    case "team_workspace_team_fk":
      return new CoreError("error.team.not_found", 404);
    default:
      return error;
  }
}

async function checked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw workspaceError(error);
  }
}

/** Records an access change in the transaction that makes it. */
export function recordAccess(
  tx: Transaction,
  orgId: string,
  actorId: string | null,
  subjectType: AccessSubject,
  subjectId: string,
  change: { action: string } & Record<string, unknown>,
) {
  return tx
    .insert(accessHistory)
    .values({ orgId, actorId, subjectType, subjectId, change });
}

const workspaceView = {
  id: workspaces.id,
  number: workspaces.number,
  key: workspaces.key,
  name: workspaces.name,
  archivedAt: workspaces.archivedAt,
};

type WorkspaceRow = {
  id: string;
  number: number;
  key: string | null;
  name: string | null;
  archivedAt: Date | null;
};

function toVisible({ archivedAt, ...row }: WorkspaceRow): VisibleWorkspace {
  return { ...row, archived: archivedAt !== null };
}

/**
 * The workspace numbered `number` as the user of `tx` sees it, locked when
 * `lock` is set; undefined when Row-Level Security leaves it out.
 */
async function workspaceByNumber(
  tx: Transaction,
  orgId: string,
  number: number,
  lock = false,
): Promise<WorkspaceRow | undefined> {
  const query = tx
    .select(workspaceView)
    .from(workspaces)
    .where(and(eq(workspaces.orgId, orgId), eq(workspaces.number, number)));
  // Not FOR UPDATE: that would block the foreign key check of a member
  // being added to the workspace, which takes a role's advisory lock first
  // (migration 0021), while archiving here may wait on that lock to fill
  // the only open workspace; the two would deadlock.
  const [row] = await (lock ? query.for("no key update") : query);
  return row;
}

// --- Workspaces: owners and admins --------------------------------------

/** Every workspace of the organization, archived ones too, in their order. */
export function listWorkspaces(
  db: Database,
  orgId: string,
  actorId: string,
): Promise<VisibleWorkspace[]> {
  return asAccessAdministrator(db, orgId, actorId, async (tx) => {
    const rows = await tx
      .select(workspaceView)
      .from(workspaces)
      .where(eq(workspaces.orgId, orgId))
      .orderBy(workspaces.position, workspaces.number);
    return rows.map(toVisible);
  });
}

/** Creates a workspace named `name`, as `actorId`, an owner or admin. */
export function addWorkspace(
  db: Database,
  orgId: string,
  actorId: string,
  name: string,
): Promise<VisibleWorkspace> {
  return checked(() =>
    asAccessAdministrator(db, orgId, actorId, async (tx) => {
      const created = await insertWorkspace(tx, orgId, name);
      await recordAccess(tx, orgId, actorId, "workspace", created.id, {
        action: "workspace.created",
        number: created.number,
        name: name.trim(),
      });
      const row = await workspaceByNumber(tx, orgId, created.number);
      if (!row) throw new Error("Workspace not created.");
      return toVisible(row);
    }),
  );
}

export interface WorkspaceChange {
  name?: string | undefined;
  archived?: boolean | undefined;
}

/**
 * Renames, archives or restores the workspace numbered `number`, as
 * `actorId`, an owner or admin; anyone else gets the one refusal. Workspace
 * 0 is never archived (`error.workspace.main_kept`; the database refuses it
 * too). Archiving down to one open workspace adds every member of the
 * organization not yet in it, as contributor, so while one workspace is
 * open everyone belongs to it (#105, section 6).
 */
export function updateWorkspace(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  change: WorkspaceChange,
): Promise<VisibleWorkspace> {
  return checked(() =>
    asAccessAdministrator(
      db,
      orgId,
      actorId,
      async (tx) => {
        if (change.archived === true) await lockOpenWorkspaces(tx, orgId);
        const row = await workspaceByNumber(tx, orgId, number, true);
        if (!row) throw notMember();
        if (change.archived === true && row.number === 0) {
          throw new CoreError("error.workspace.main_kept", 409);
        }
        const ofWorkspace = and(
          eq(workspaces.orgId, orgId),
          eq(workspaces.id, row.id),
        );
        const record = (detail: { action: string } & Record<string, unknown>) =>
          recordAccess(tx, orgId, actorId, "workspace", row.id, detail);
        const name = change.name?.trim();
        if (name !== undefined && name !== row.name) {
          await tx
            .update(workspaces)
            .set({ name, nameKey: nameKey(name), updatedAt: sql`now()` })
            .where(ofWorkspace);
          await record({
            action: "workspace.renamed",
            from: row.name,
            to: name,
          });
        }
        if (change.archived === true && !row.archivedAt) {
          await tx
            .update(workspaces)
            .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
            .where(ofWorkspace);
          await record({ action: "workspace.archived" });
          await fillOnlyWorkspace(tx, orgId, actorId);
        }
        if (change.archived === false && row.archivedAt) {
          await tx
            .update(workspaces)
            .set({ archivedAt: null, updatedAt: sql`now()` })
            .where(ofWorkspace);
          await record({ action: "workspace.restored" });
        }
        const updated = await workspaceByNumber(tx, orgId, number);
        if (!updated) throw notMember();
        return toVisible(updated);
      },
      notMember,
    ),
  );
}

/**
 * When the organization has one open workspace left, adds every member not
 * yet in it, as contributor, and records each. Runs under the lock on open
 * workspaces.
 */
async function fillOnlyWorkspace(
  tx: Transaction,
  orgId: string,
  actorId: string,
): Promise<void> {
  await asWholeOrganization(tx, async () => {
    const open = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.orgId, orgId), isNull(workspaces.archivedAt)))
      .limit(2);
    const [only] = open;
    if (open.length !== 1 || !only) return;
    const roleId = await startingRoleId(tx, orgId, "contributor");
    const { rows } = await tx.execute<{ user_id: string }>(
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          select m.org_id, ${only.id}, m.user_id, ${roleId}
            from core.membership m
           where m.org_id = ${orgId}
          on conflict do nothing
          returning user_id`,
    );
    if (rows.length === 0) return;
    await tx.insert(accessHistory).values(
      rows.map(({ user_id: userId }) => ({
        orgId,
        actorId,
        subjectType: "workspace" as const,
        subjectId: only.id,
        change: { action: "member.added", userId, roleId },
      })),
    );
  });
}

// --- A workspace's members: owners, admins and its managers -------------
//
// A manager (a holder of `workspace.members.manage` who is not an owner or
// admin) is held to three rules (#105, decision 3; #119):
// 1. Nobody changes their own workspace role (`error.workspace.own_role`).
//    Removing oneself stays allowed.
// 2. A manager gives only a role whose stored permissions are all among
//    their own in the workspace, when adding a member or changing a role.
// 3. A manager changes or removes only a member whose current role's
//    permissions are all among their own there.
// 2 and 3 are refused with `error.workspace.role_not_allowed`, which never
// lists the missing permissions. Owners and admins are not limited.

/** The workspace a caller may manage, and what the caller holds there. */
export interface Managed {
  workspace: WorkspaceRow;
  /** The caller: an owner or admin holds every workspace permission. */
  actorId: string;
  all: boolean;
  /** The caller's permissions there, from `workspaceGrants`. */
  held: ReadonlySet<string>;
}

/** Whether the caller holds every permission in `permissions` there. */
function covers(managed: Managed, permissions: readonly string[]): boolean {
  return (
    managed.all ||
    permissions.every((permission) => managed.held.has(permission))
  );
}

const roleNotAllowed = () =>
  new CoreError("error.workspace.role_not_allowed", 403);
const ownRole = () => new CoreError("error.workspace.own_role", 403);

/**
 * The workspace numbered `number` if the user of `tx` may manage its
 * members: an owner or admin, or a holder of `workspace.members.manage`
 * there. Otherwise the one refusal.
 */
export async function manageableWorkspace(
  tx: Transaction,
  orgId: string,
  actorId: string,
  number: number,
): Promise<Managed> {
  return managedWorkspace(
    tx,
    orgId,
    actorId,
    await workspaceByNumber(tx, orgId, number),
  );
}

/**
 * `workspace`, as the user of `tx` sees it, if they may manage its
 * members; otherwise the one refusal.
 */
async function managedWorkspace(
  tx: Transaction,
  orgId: string,
  actorId: string,
  workspace: WorkspaceRow | undefined,
): Promise<Managed> {
  if (!workspace) throw notMember();
  const grants = await workspaceGrants(tx, orgId, workspace.id);
  const allowed =
    grants !== undefined &&
    (grants.all ||
      grants.permissions.includes(WORKSPACE_PERMISSIONS.manageMembers));
  if (!allowed) throw notMember();
  return {
    workspace,
    actorId,
    all: grants.all,
    held: new Set(grants.permissions),
  };
}

/** The stored permissions of the role `roleId`. */
async function permissionsOfRole(
  tx: Transaction,
  orgId: string,
  roleId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ permission: workspaceRolePermissions.permission })
    .from(workspaceRolePermissions)
    .where(
      and(
        eq(workspaceRolePermissions.orgId, orgId),
        eq(workspaceRolePermissions.roleId, roleId),
      ),
    );
  return rows.map(({ permission }) => permission);
}

/** Rule 2: the caller may give the role `roleId`. */
async function requireAssignable(
  tx: Transaction,
  orgId: string,
  managed: Managed,
  roleId: string,
): Promise<void> {
  if (managed.all) return;
  if (!covers(managed, await permissionsOfRole(tx, orgId, roleId))) {
    throw roleNotAllowed();
  }
}

/**
 * Whether `workspace` is the organization's only open workspace, which
 * every member belongs to and no one is removed from (#105, section 6).
 */
async function onlyOpenWorkspace(
  tx: Transaction,
  orgId: string,
  workspace: Pick<WorkspaceRow, "archivedAt">,
): Promise<boolean> {
  if (workspace.archivedAt) return false;
  const open = await asWholeOrganization(tx, () =>
    tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.orgId, orgId), isNull(workspaces.archivedAt)))
      .limit(2),
  );
  return open.length < 2;
}

/**
 * The people in a workspace, or only `userId`, as the members page shows
 * them: its members in their own right, and those who are there only
 * through an active team that is a member of it (#103), each with those
 * teams. Someone there only through a team has no role of their own there
 * and is neither changed nor removed here: they leave by leaving the team,
 * or by the team's leaving. In the organization's only open workspace no
 * one can be removed, the caller included, whoever they are.
 */
async function readMembers(
  tx: Transaction,
  orgId: string,
  managed: Managed,
  userId?: string,
): Promise<WorkspaceMember[]> {
  const workspaceId = managed.workspace.id;
  const { rows } = await tx.execute<{
    userId: string;
    name: string;
    roleId: string | null;
    organizationRole: Role;
    throughTeams: { teamId: string; name: string }[];
    permissions: string[];
  }>(
    sql`with direct as (
          select wm.user_id, wm.role_id from core.workspace_members wm
           where wm.org_id = ${orgId} and wm.workspace_id = ${workspaceId}
             ${userId === undefined ? sql`` : sql`and wm.user_id = ${userId}`}
        ), through as (
          select tm.user_id,
                 json_agg(json_build_object('teamId', t.id, 'name', t.name)
                          order by t.name_key, t.id) as teams
            from core.team_workspace tw
            join core.team t
              on t.org_id = tw.org_id and t.id = tw.team_id
             and t.archived_at is null
            join core.workspace_roles r
              on r.org_id = tw.org_id and r.id = tw.role_id
             and r.archived_at is null
            join core.team_member tm
              on tm.org_id = t.org_id and tm.team_id = t.id
           where tw.org_id = ${orgId} and tw.workspace_id = ${workspaceId}
             ${userId === undefined ? sql`` : sql`and tm.user_id = ${userId}`}
           group by tm.user_id
        ), people as (
          select user_id from direct union select user_id from through
        )
        select p.user_id as "userId", u.name, d.role_id as "roleId",
               m.role as "organizationRole",
               coalesce(th.teams, '[]'::json) as "throughTeams",
               coalesce(array(
                 select rp.permission from core.workspace_role_permissions rp
                  where rp.org_id = ${orgId} and rp.role_id = d.role_id
               ), '{}') as permissions
          from people p
          join core.membership m
            on m.org_id = ${orgId} and m.user_id = p.user_id
          join auth.user u on u.id = p.user_id
          left join direct d on d.user_id = p.user_id
          left join through th on th.user_id = p.user_id
         order by lower(u.name), p.user_id`,
  );
  const only = await onlyOpenWorkspace(tx, orgId, managed.workspace);
  return rows.map(({ permissions, ...member }) => {
    if (member.roleId === null) {
      return { ...member, canChange: false, canRemove: false };
    }
    // Rule 3, and rule 1 for changing.
    const stronger = !covers(managed, permissions);
    const self = member.userId === managed.actorId;
    return {
      ...member,
      canChange: managed.all || (!self && !stronger),
      canRemove: !only && (managed.all || self || !stronger),
    };
  });
}

export interface WorkspaceMembers {
  members: WorkspaceMember[];
  teams: WorkspaceTeam[];
  /** The open roles of the organization. */
  roles: { id: string; key: string | null; name: string | null }[];
  /** The open roles the caller may give (rule 2). */
  assignableRoleIds: string[];
}

/** The members of the workspace numbered `number`, and the open roles. */
export function listWorkspaceMembers(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
): Promise<WorkspaceMembers> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const managed = await manageableWorkspace(tx, orgId, actorId, number);
    const { rows: roles } = await tx.execute<{
      id: string;
      key: string | null;
      name: string | null;
      permissions: string[];
    }>(
      sql`select r.id, r.key, r.name,
                 coalesce(array(
                   select p.permission from core.workspace_role_permissions p
                    where p.org_id = r.org_id and p.role_id = r.id
                 ), '{}') as permissions
            from core.workspace_roles r
           where r.org_id = ${orgId} and r.archived_at is null
           order by r.position, r.created_at, r.id`,
    );
    return {
      members: await readMembers(tx, orgId, managed),
      teams: await readTeams(tx, orgId, managed),
      roles: roles.map(({ id, key, name }) => ({ id, key, name })),
      assignableRoleIds: roles
        .filter(({ permissions }) => covers(managed, permissions))
        .map(({ id }) => id),
    };
  });
}

/** Refuses a role the organization does not have, or an archived one. */
async function requireOpenRole(
  tx: Transaction,
  orgId: string,
  roleId: string,
): Promise<void> {
  const [role] = await tx
    .select({ archivedAt: workspaceRoles.archivedAt })
    .from(workspaceRoles)
    .where(and(eq(workspaceRoles.orgId, orgId), eq(workspaceRoles.id, roleId)));
  if (!role) throw new CoreError("error.workspace_role.not_found", 404);
  if (role.archivedAt)
    throw new CoreError("error.workspace_role.archived", 409);
}

async function memberView(
  tx: Transaction,
  orgId: string,
  managed: Managed,
  userId: string,
): Promise<WorkspaceMember> {
  const [member] = await readMembers(tx, orgId, managed, userId);
  if (!member) throw new CoreError("error.workspace.member_not_found", 404);
  return member;
}

/**
 * Adds a member of the organization to the workspace numbered `number`
 * with a role, as `actorId`, who may manage its members and, unless an
 * owner or admin, give that role (rule 2) to someone other than themselves
 * (rule 1).
 */
export function addWorkspaceMember(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  { userId, roleId }: { userId: string; roleId: string },
): Promise<WorkspaceMember> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const managed = await manageableWorkspace(tx, orgId, actorId, number);
      if (!managed.all && userId === actorId) throw ownRole();
      const [member] = await tx
        .select({ userId: membership.userId })
        .from(membership)
        .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
      if (!member) {
        throw new CoreError("error.organization.member_not_found", 404);
      }
      await requireOpenRole(tx, orgId, roleId);
      await requireAssignable(tx, orgId, managed, roleId);
      const added = await tx
        .insert(workspaceMembers)
        .values({ orgId, workspaceId: managed.workspace.id, userId, roleId })
        .onConflictDoNothing()
        .returning({ userId: workspaceMembers.userId });
      if (added.length === 0) {
        throw new CoreError("error.workspace.member_exists", 409);
      }
      await recordAccess(
        tx,
        orgId,
        actorId,
        "workspace",
        managed.workspace.id,
        { action: "member.added", userId, roleId },
      );
      return memberView(tx, orgId, managed, userId);
    }),
  );
}

/**
 * Refuses, in `tx` acting as `actorId`, an invitation that names the
 * workspace `workspaceId` and the role `roleId` there (#105, step 9), as
 * adding a member would be refused: the one refusal for a workspace the
 * inviter may not manage (another organization's included);
 * `error.workspace.archived` for an archived one; a role that is not open;
 * and, for anyone but an owner or admin, a role they may not give (#119,
 * rule 2).
 */
export async function requireInvitableWorkspace(
  tx: Transaction,
  orgId: string,
  actorId: string,
  workspaceId: string,
  roleId: string,
): Promise<void> {
  const [workspace] = isWorkspaceId(workspaceId)
    ? await tx
        .select(workspaceView)
        .from(workspaces)
        .where(
          and(
            eq(workspaces.orgId, orgId),
            eq(workspaces.id, workspaceId.toLowerCase()),
          ),
        )
    : [];
  const managed = await managedWorkspace(tx, orgId, actorId, workspace);
  if (managed.workspace.archivedAt) {
    throw new CoreError("error.workspace.archived", 409);
  }
  if (!isWorkspaceId(roleId)) {
    throw new CoreError("error.workspace_role.not_found", 404);
  }
  await requireOpenRole(tx, orgId, roleId.toLowerCase());
  await requireAssignable(tx, orgId, managed, roleId.toLowerCase());
}

/** The workspace role `userId` holds directly in a workspace, locked. */
async function lockMember(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
  userId: string,
): Promise<string> {
  const [row] = await tx
    .select({ roleId: workspaceMembers.roleId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.orgId, orgId),
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .for("update");
  if (!row) throw new CoreError("error.workspace.member_not_found", 404);
  return row.roleId;
}

/**
 * Gives a member of the workspace numbered `number` another role. Unless an
 * owner or admin, the caller may not change their own role (rule 1), and
 * both the member's current role and the new one must be within the
 * caller's permissions there (rules 3 and 2).
 */
export function changeWorkspaceMember(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  { userId, roleId }: { userId: string; roleId: string },
): Promise<WorkspaceMember> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const managed = await manageableWorkspace(tx, orgId, actorId, number);
      if (!managed.all && userId === actorId) throw ownRole();
      const { workspace } = managed;
      const from = await lockMember(tx, orgId, workspace.id, userId);
      await requireAssignable(tx, orgId, managed, from);
      if (from !== roleId) {
        await requireOpenRole(tx, orgId, roleId);
        await requireAssignable(tx, orgId, managed, roleId);
        await tx
          .update(workspaceMembers)
          .set({ roleId })
          .where(
            and(
              eq(workspaceMembers.orgId, orgId),
              eq(workspaceMembers.workspaceId, workspace.id),
              eq(workspaceMembers.userId, userId),
            ),
          );
        await recordAccess(tx, orgId, actorId, "workspace", workspace.id, {
          action: "member.role_changed",
          userId,
          from,
          to: roleId,
        });
      }
      return memberView(tx, orgId, managed, userId);
    }),
  );
}

/**
 * Removes `userId` from the workspace numbered `number`. Unless an owner or
 * admin, the caller removes only themselves or a member whose role is
 * within their permissions there (rule 3). Refused with
 * `error.workspace.only_workspace` while it is the organization's only open
 * workspace: then every member stays in it (#105, section 6).
 */
export function removeWorkspaceMember(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  userId: string,
): Promise<void> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    await lockOpenWorkspaces(tx, orgId);
    const managed = await manageableWorkspace(tx, orgId, actorId, number);
    const { workspace } = managed;
    const roleId = await lockMember(tx, orgId, workspace.id, userId);
    if (userId !== actorId) {
      await requireAssignable(tx, orgId, managed, roleId);
    }
    if (await onlyOpenWorkspace(tx, orgId, workspace)) {
      throw new CoreError("error.workspace.only_workspace", 409);
    }
    await tx
      .delete(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.orgId, orgId),
          eq(workspaceMembers.workspaceId, workspace.id),
          eq(workspaceMembers.userId, userId),
        ),
      );
    await recordAccess(tx, orgId, actorId, "workspace", workspace.id, {
      action: "member.removed",
      userId,
      roleId,
    });
  });
}

// --- A workspace's teams (#103) ------------------------------------------
//
// A team in a workspace gives its role there to every member of the team
// while the team is active. The people who manage the workspace's members
// manage its teams, under the same rules (#119), applied to the team's role:
// rule 2 when adding a team or giving it a role, rule 3 when changing or
// removing one. Rule 1 reaches through a team (decision 11): a manager who
// is not an owner or admin never changes the role of a team they are in;
// removing it stays allowed, as removing oneself is, under rule 3. Each
// change is recorded for the workspace and for the team, and emits a
// `teams.workspace.*` event.

/**
 * The teams of a workspace, or only `teamId`, as the members page shows
 * them, with what the caller may do to each.
 */
async function readTeams(
  tx: Transaction,
  orgId: string,
  managed: Managed,
  teamId?: string,
): Promise<WorkspaceTeam[]> {
  const { rows } = await tx.execute<{
    teamId: string;
    name: string;
    archived: boolean;
    roleId: string;
    memberCount: number;
    inTeam: boolean;
    permissions: string[];
  }>(
    sql`select tw.team_id as "teamId", t.name,
               t.archived_at is not null as archived, tw.role_id as "roleId",
               (select count(*) from core.team_member tm
                 where tm.org_id = t.org_id and tm.team_id = t.id)::int as "memberCount",
               exists (select 1 from core.team_member tm
                        where tm.org_id = t.org_id and tm.team_id = t.id
                          and tm.user_id = ${managed.actorId}) as "inTeam",
               coalesce(array(
                 select p.permission from core.workspace_role_permissions p
                  where p.org_id = tw.org_id and p.role_id = tw.role_id
               ), '{}') as permissions
          from core.team_workspace tw
          join core.team t on t.org_id = tw.org_id and t.id = tw.team_id
         where tw.org_id = ${orgId} and tw.workspace_id = ${managed.workspace.id}
           ${teamId === undefined ? sql`` : sql`and tw.team_id = ${teamId}`}
         order by lower(t.name), t.id`,
  );
  return rows.map(({ permissions, inTeam, ...row }) => {
    const within = covers(managed, permissions);
    return {
      ...row,
      memberCount: Number(row.memberCount),
      canChange: !row.archived && (managed.all || (!inTeam && within)),
      canRemove: managed.all || within,
    };
  });
}

async function teamView(
  tx: Transaction,
  orgId: string,
  managed: Managed,
  teamId: string,
): Promise<WorkspaceTeam> {
  const [view] = await readTeams(tx, orgId, managed, teamId);
  if (!view) throw new CoreError("error.team.workspace_not_found", 404);
  return view;
}

/** Whether `userId` is a member of the team `teamId`. */
async function inTeam(
  tx: Transaction,
  orgId: string,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ found: boolean }>(
    sql`select exists (select 1 from core.team_member
                        where org_id = ${orgId} and team_id = ${teamId}
                          and user_id = ${userId}) as found`,
  );
  return rows[0]?.found === true;
}

/**
 * The role the team `teamId` holds in `workspaceId`, under the team's lock
 * and with its row locked; `error.team.workspace_not_found` when the team
 * is not a member of the workspace, `error.team.not_found` when there is no
 * such team.
 */
async function lockTeamWorkspace(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
  teamId: string,
): Promise<string> {
  await lockTeam(tx, orgId, teamId);
  const [row] = await tx
    .select({ roleId: teamWorkspace.roleId })
    .from(teamWorkspace)
    .where(
      and(
        eq(teamWorkspace.orgId, orgId),
        eq(teamWorkspace.workspaceId, workspaceId),
        eq(teamWorkspace.teamId, teamId),
      ),
    )
    .for("update");
  if (!row) throw new CoreError("error.team.workspace_not_found", 404);
  return row.roleId;
}

/** Records a change of a team's workspace for both, and emits its event. */
async function recordTeamWorkspace(
  tx: Transaction,
  orgId: string,
  actorId: string,
  workspaceId: string,
  teamId: string,
  event: string,
  change: { action: string; roleId?: string; from?: string; to?: string },
  roleId: string,
): Promise<void> {
  const { action, ...detail } = change;
  await recordAccess(tx, orgId, actorId, "workspace", workspaceId, {
    action: `team.${action}`,
    teamId,
    ...detail,
  });
  await recordAccess(tx, orgId, actorId, "team", teamId, {
    action: `workspace.${action}`,
    workspaceId,
    ...detail,
  });
  await emitTeamEvents(tx, orgId, actorId, [
    { name: event, payload: { teamId, workspaceId, roleId } },
  ]);
}

/**
 * Makes the team `teamId` a member of the workspace numbered `number` with
 * a role, as `actorId`, who may manage its members and, unless an owner or
 * admin, give that role (rule 2). An archived team is refused with
 * `error.team.archived`.
 */
export function addWorkspaceTeam(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  { teamId, roleId }: { teamId: string; roleId: string },
): Promise<WorkspaceTeam> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const managed = await manageableWorkspace(tx, orgId, actorId, number);
      const locked = await lockTeam(tx, orgId, teamId);
      if (locked.archivedAt) throw new CoreError("error.team.archived", 409);
      await requireOpenRole(tx, orgId, roleId);
      await requireAssignable(tx, orgId, managed, roleId);
      const workspaceId = managed.workspace.id;
      const added = await tx
        .insert(teamWorkspace)
        .values({ orgId, teamId, workspaceId, roleId, addedBy: actorId })
        .onConflictDoNothing()
        .returning({ teamId: teamWorkspace.teamId });
      if (added.length === 0) {
        throw new CoreError("error.team.workspace_exists", 409);
      }
      await recordTeamWorkspace(
        tx,
        orgId,
        actorId,
        workspaceId,
        teamId,
        TEAM_EVENTS.workspaceAdded,
        { action: "added", roleId },
        roleId,
      );
      return teamView(tx, orgId, managed, teamId);
    }),
  );
}

/**
 * Gives the team `teamId` another role in the workspace numbered `number`.
 * Unless an owner or admin, the caller may not change the role of a team
 * they are in (decision 11), and both the team's current role and the new
 * one must be within the caller's permissions there (rules 3 and 2).
 */
export function changeWorkspaceTeam(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  { teamId, roleId }: { teamId: string; roleId: string },
): Promise<WorkspaceTeam> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const managed = await manageableWorkspace(tx, orgId, actorId, number);
      const workspaceId = managed.workspace.id;
      const from = await lockTeamWorkspace(tx, orgId, workspaceId, teamId);
      if (!managed.all && (await inTeam(tx, orgId, teamId, actorId))) {
        throw ownRole();
      }
      await requireAssignable(tx, orgId, managed, from);
      if (from !== roleId) {
        await requireOpenRole(tx, orgId, roleId);
        await requireAssignable(tx, orgId, managed, roleId);
        await tx
          .update(teamWorkspace)
          .set({ roleId })
          .where(
            and(
              eq(teamWorkspace.orgId, orgId),
              eq(teamWorkspace.workspaceId, workspaceId),
              eq(teamWorkspace.teamId, teamId),
            ),
          );
        await recordTeamWorkspace(
          tx,
          orgId,
          actorId,
          workspaceId,
          teamId,
          TEAM_EVENTS.workspaceUpdated,
          { action: "role_changed", from, to: roleId },
          roleId,
        );
      }
      return teamView(tx, orgId, managed, teamId);
    }),
  );
}

/**
 * Removes the team `teamId` from the workspace numbered `number`. Unless an
 * owner or admin, the caller removes only a team whose role is within their
 * permissions there (rule 3), a team they are in included.
 */
export function removeWorkspaceTeam(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  teamId: string,
): Promise<void> {
  return checked(() =>
    asWorkspaceUser(db, orgId, actorId, async (tx) => {
      const managed = await manageableWorkspace(tx, orgId, actorId, number);
      const workspaceId = managed.workspace.id;
      const roleId = await lockTeamWorkspace(tx, orgId, workspaceId, teamId);
      await requireAssignable(tx, orgId, managed, roleId);
      await tx
        .delete(teamWorkspace)
        .where(
          and(
            eq(teamWorkspace.orgId, orgId),
            eq(teamWorkspace.workspaceId, workspaceId),
            eq(teamWorkspace.teamId, teamId),
          ),
        );
      await recordTeamWorkspace(
        tx,
        orgId,
        actorId,
        workspaceId,
        teamId,
        TEAM_EVENTS.workspaceRemoved,
        { action: "removed", roleId },
        roleId,
      );
    }),
  );
}

// --- The access history ---------------------------------------------------

export interface AccessHistoryQuery {
  /** From `nextCursor` of the previous page. */
  cursor?: string | undefined;
  limit: number;
}

/** A page of the access history in `tx`, newest first, narrowed by `where`. */
async function readHistory(
  tx: Transaction,
  orgId: string,
  where: SQL | undefined,
  { cursor, limit }: AccessHistoryQuery,
): Promise<AccessHistoryPage> {
  const after = cursor ? splitAccessHistoryCursor(cursor) : undefined;
  const { rows } = await tx.execute<{
    id: string;
    at: string;
    actor_id: string | null;
    subject_type: AccessSubject;
    subject_id: string;
    workspace_number: number | null;
    change: AccessHistoryEntry["change"];
    cursor: string;
  }>(
    sql`select h.id, h.at, h.actor_id, h.subject_type, h.subject_id,
               w.number as workspace_number, h.change,
               to_char(h.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || h.id as cursor
          from core.access_history h
          left join core.workspaces w
            on h.subject_type = 'workspace' and w.org_id = h.org_id and w.id = h.subject_id
         where h.org_id = ${orgId}
           ${where === undefined ? sql`` : sql`and ${where}`}
           ${
             after
               ? sql`and h.seq < (select c.seq from core.access_history c where c.org_id = ${orgId} and c.id = ${after.id}::uuid)`
               : sql``
           }
         order by h.seq desc
         limit ${limit + 1}`,
  );
  const page = rows.slice(0, limit);
  return {
    entries: page.map((row) => ({
      id: row.id,
      at: new Date(row.at).toISOString(),
      actorId: row.actor_id,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      workspaceNumber:
        row.workspace_number === null ? null : Number(row.workspace_number),
      change: row.change,
    })),
    nextCursor:
      rows.length > limit ? (page[page.length - 1]?.cursor ?? null) : null,
  };
}

/**
 * The access history of the workspace numbered `number`, for those who may
 * manage its members (#105, decision 15).
 */
export function workspaceAccessHistory(
  db: Database,
  orgId: string,
  actorId: string,
  number: number,
  query: AccessHistoryQuery,
): Promise<AccessHistoryPage> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const { workspace } = await manageableWorkspace(tx, orgId, actorId, number);
    return readHistory(
      tx,
      orgId,
      sql`h.subject_type = 'workspace' and h.subject_id = ${workspace.id}`,
      query,
    );
  });
}

/**
 * Every access change of the organization, for `actorId`, an owner or
 * admin; or only those of one workspace, by number, or one role.
 */
export function listAccessHistory(
  db: Database,
  orgId: string,
  actorId: string,
  {
    workspace,
    role,
    ...query
  }: AccessHistoryQuery & {
    workspace?: number | undefined;
    role?: string | undefined;
  },
): Promise<AccessHistoryPage> {
  const filters = [
    workspace === undefined
      ? undefined
      : sql`h.subject_type = 'workspace' and w.number = ${workspace}`,
    role === undefined
      ? undefined
      : sql`h.subject_type = 'workspace_role' and h.subject_id = ${role}`,
  ].filter((filter) => filter !== undefined);
  return asAccessAdministrator(db, orgId, actorId, (tx) =>
    readHistory(
      tx,
      orgId,
      filters.length === 0 ? undefined : sql.join(filters, sql` and `),
      query,
    ),
  );
}
