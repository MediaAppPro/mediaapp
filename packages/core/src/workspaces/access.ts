// What a user can open and hold in workspaces (module contract, section 20;
// #105, PR 4). Membership is resolved only by `core.visible_workspaces()`,
// through the Row-Level Security of `core.workspaces`, and workspace-scoped
// permissions only by `workspaceGrantsIn` below; the header guard, `ctx.can`
// and the bootstrap response all read these. Both count the roles a person
// holds through their active teams (#103).
import type { VisibleWorkspace, WorkspaceLabel } from "@mediaapp/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  type Database,
  type Transaction,
  withActorContext,
  withOrgContext,
} from "../db/client.ts";
import { workspaces } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { ModuleWorkspace } from "../modules/manifest.ts";
import { asWholeOrganization } from "./workspaces.ts";

/** What a user holds in one workspace they can open. */
export interface WorkspaceGrants {
  /** Owners and admins hold every workspace-scoped permission. */
  readonly all: boolean;
  /** The permissions their roles there hold, declared or not. */
  readonly permissions: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `value` has the form of an id, so it can be compared with one. */
export function isWorkspaceId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/**
 * Runs `work` in a transaction of the organization as `userId`, so the
 * Row-Level Security of the workspace tables shows what that user can open.
 * Both settings are local to the transaction.
 */
export function asWorkspaceUser<T>(
  db: Database,
  orgId: string,
  userId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return withActorContext(db, orgId, { userId }, work);
}

/**
 * Runs `work` in a transaction of the organization as `actorId`, who must be
 * an owner or admin of it; otherwise refuses with `refusal`, by default
 * `error.permission.denied`. The database enforces the same: only a
 * transaction that sees every workspace may write workspaces, roles and
 * their permissions (#105, decision 4).
 */
export function asAccessAdministrator<T>(
  db: Database,
  orgId: string,
  actorId: string,
  work: (tx: Transaction) => Promise<T>,
  refusal: () => CoreError = () =>
    new CoreError("error.permission.denied", 403),
): Promise<T> {
  return asWorkspaceUser(db, orgId, actorId, async (tx) => {
    const { rows } = await tx.execute<{ allowed: boolean }>(
      sql`select core.sees_all_workspaces() as allowed`,
    );
    if (!rows[0]?.allowed) throw refusal();
    return work(tx);
  });
}

/**
 * The workspace `workspaceId` if the user of `tx` can open it, otherwise
 * undefined. A workspace of another organization, an archived one (for
 * anyone but an owner or admin), one they do not belong to and an id that
 * names nothing all look the same: Row-Level Security leaves them out.
 */
export async function findWorkspace(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
): Promise<ModuleWorkspace | undefined> {
  if (!isWorkspaceId(workspaceId)) return undefined;
  const [row] = await tx
    .select({ id: workspaces.id, number: workspaces.number })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.orgId, orgId),
        eq(workspaces.id, workspaceId.toLowerCase()),
      ),
    );
  return row;
}

/**
 * The workspaces the user of `tx` can open, in their order: their own open
 * ones, or every one, archived included, for owners and admins.
 */
export async function listVisibleWorkspaces(
  tx: Transaction,
  orgId: string,
): Promise<VisibleWorkspace[]> {
  const rows = await tx
    .select({
      id: workspaces.id,
      number: workspaces.number,
      key: workspaces.key,
      name: workspaces.name,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.orgId, orgId))
    .orderBy(asc(workspaces.position), asc(workspaces.number));
  return rows.map(({ archivedAt, ...row }) => ({
    ...row,
    archived: archivedAt !== null,
  }));
}

/**
 * What the user of `tx` holds in each of `workspaceIds` they can open, by
 * id; a workspace they cannot open is left out. The one place
 * workspace-scoped permissions are resolved: every workspace for owners and
 * admins; otherwise the union of the permissions of the role they hold
 * there directly (at most one) and of the roles of their active teams
 * there (#103), leaving out archived roles. Grants only add. One query for
 * any number of workspaces.
 */
export async function workspaceGrantsIn(
  tx: Transaction,
  orgId: string,
  workspaceIds: Iterable<string>,
): Promise<Map<string, WorkspaceGrants>> {
  const ids = [...new Set(workspaceIds)]
    .filter(isWorkspaceId)
    .map((id) => id.toLowerCase());
  if (ids.length === 0) return new Map();
  const { rows } = await tx.execute<{
    id: string;
    all: boolean;
    permissions: string[];
  }>(
    sql`select w.id,
               (select core.sees_all_workspaces()) as "all",
               coalesce(array(
                 select distinct p.permission
                   from core.workspace_role_permissions p
                  where p.org_id = w.org_id
                    and p.role_id in (
                      select m.role_id
                        from core.workspace_members m
                       where m.org_id = w.org_id and m.workspace_id = w.id
                         and m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
                      union
                      select tw.role_id
                        from core.team_member tm
                        join core.team t
                          on t.org_id = tm.org_id and t.id = tm.team_id
                         and t.archived_at is null
                        join core.team_workspace tw
                          on tw.org_id = tm.org_id and tw.team_id = tm.team_id
                        join core.workspace_roles r
                          on r.org_id = tw.org_id and r.id = tw.role_id
                         and r.archived_at is null
                       where tm.org_id = w.org_id and tw.workspace_id = w.id
                         and tm.user_id = nullif(current_setting('app.user_id', true), '')::uuid
                    )
                  order by p.permission
               ), '{}') as permissions
          from core.workspaces w
         where w.org_id = ${orgId}
           and w.id in (${sql.join(
             ids.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})`,
  );
  return new Map(
    rows.map(({ id, all, permissions }) => [id, { all, permissions }]),
  );
}

/**
 * What the user of `tx` holds in `workspaceId`, or undefined when they
 * cannot open it; `workspaceGrantsIn` for one workspace.
 */
export async function workspaceGrants(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
): Promise<WorkspaceGrants | undefined> {
  if (!isWorkspaceId(workspaceId)) return undefined;
  return (await workspaceGrantsIn(tx, orgId, [workspaceId])).get(
    workspaceId.toLowerCase(),
  );
}

/** The workspaces a viewer can open, by id, as responses name them. */
export type WorkspaceLabels = ReadonlyMap<string, WorkspaceLabel>;

/**
 * The workspaces among `workspaceIds` that the transaction can open, by id,
 * to name them in a response (#105, decision 11). The Row-Level Security
 * of `core.workspaces` decides, as everywhere: every workspace for owners,
 * admins, event handlers and jobs; for a member, the open workspaces they
 * belong to. One query for any number of ids.
 */
export async function workspaceLabels(
  tx: Transaction,
  orgId: string,
  workspaceIds: Iterable<string>,
): Promise<WorkspaceLabels> {
  const ids = [...new Set(workspaceIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: workspaces.id,
      number: workspaces.number,
      key: workspaces.key,
      name: workspaces.name,
    })
    .from(workspaces)
    .where(and(eq(workspaces.orgId, orgId), inArray(workspaces.id, ids)));
  return new Map(rows.map(({ id, ...label }) => [id, label]));
}

/**
 * Those of `userIds` who can open `workspaceId` now, in their order: the
 * answer the header guard gives each of them (`core.visible_workspaces()`
 * as that user), for all of them in one query (#103). Members of the
 * organization only; owners and admins open every workspace, archived
 * included; any other member an open workspace they belong to directly or
 * through an active team whose role there is not archived.
 */
export function usersWhoCanOpen(
  db: Database,
  orgId: string,
  userIds: readonly string[],
  workspaceId: string,
): Promise<string[]> {
  const ids = [
    ...new Set(userIds.filter(isWorkspaceId).map((id) => id.toLowerCase())),
  ];
  if (!isWorkspaceId(workspaceId) || ids.length === 0) {
    return Promise.resolve([]);
  }
  return withOrgContext(db, orgId, (tx) =>
    asWholeOrganization(tx, async () => {
      const { rows } = await tx.execute<{ user_id: string }>(
        sql`select m.user_id::text as user_id
              from core.membership m
              join core.workspaces w
                on w.org_id = m.org_id and w.id = ${workspaceId.toLowerCase()}::uuid
             where m.org_id = ${orgId}
               and m.user_id = any(${sql.param(ids)}::uuid[])
               and (m.role in ('owner', 'admin')
                 or (w.archived_at is null and (
                   exists (
                     select 1 from core.workspace_members wm
                      where wm.org_id = m.org_id and wm.workspace_id = w.id
                        and wm.user_id = m.user_id)
                   or exists (
                     select 1 from core.team_member tm
                       join core.team t
                         on t.org_id = tm.org_id and t.id = tm.team_id
                        and t.archived_at is null
                       join core.team_workspace tw
                         on tw.org_id = tm.org_id and tw.team_id = tm.team_id
                       join core.workspace_roles r
                         on r.org_id = tw.org_id and r.id = tw.role_id
                        and r.archived_at is null
                      where tm.org_id = m.org_id and tm.user_id = m.user_id
                        and tw.workspace_id = w.id))))`,
      );
      const able = new Set(rows.map((row) => row.user_id));
      return userIds.filter((id) => able.has(id.toLowerCase()));
    }),
  );
}

/**
 * The members who hold the workspace-scoped `permission` in `workspaceId`, as
 * `workspaceGrantsIn` resolves it for each of them: owners and admins, and
 * whoever has it from their own role there or from one of their active
 * teams'. `tx` must act for the whole organization.
 */
export async function usersWhoHold(
  tx: Transaction,
  orgId: string,
  workspaceId: string,
  permission: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(
    sql`select m.user_id::text as user_id
          from core.membership m
         where m.org_id = ${orgId}
           and (m.role in ('owner', 'admin') or exists (
             select 1
               from core.workspace_role_permissions p
              where p.org_id = m.org_id and p.permission = ${permission}
                and p.role_id in (
                  select wm.role_id
                    from core.workspace_members wm
                   where wm.org_id = m.org_id
                     and wm.workspace_id = ${workspaceId}
                     and wm.user_id = m.user_id
                  union
                  select tw.role_id
                    from core.team_member tm
                    join core.team t
                      on t.org_id = tm.org_id and t.id = tm.team_id
                     and t.archived_at is null
                    join core.team_workspace tw
                      on tw.org_id = tm.org_id and tw.team_id = tm.team_id
                    join core.workspace_roles r
                      on r.org_id = tw.org_id and r.id = tw.role_id
                     and r.archived_at is null
                   where tm.org_id = m.org_id
                     and tw.workspace_id = ${workspaceId}
                     and tm.user_id = m.user_id)))
         order by m.user_id`,
  );
  return rows.map((row) => row.user_id);
}

/**
 * The workspace `workspaceId` of the organization, read acting for the whole
 * organization, as an event handler or a job sees it; undefined if there is
 * no such workspace.
 */
export function workspaceOfOrganization(
  db: Database,
  orgId: string,
  workspaceId: string,
): Promise<ModuleWorkspace | undefined> {
  return withOrgContext(db, orgId, (tx) =>
    asWholeOrganization(tx, () => findWorkspace(tx, orgId, workspaceId)),
  );
}

/**
 * The workspace `workspaceId` if `userId` can open it, for the header guard
 * of a request; undefined otherwise, whatever the reason.
 */
export function openableWorkspace(
  db: Database,
  orgId: string,
  userId: string,
  workspaceId: string,
): Promise<ModuleWorkspace | undefined> {
  if (!isWorkspaceId(workspaceId)) return Promise.resolve(undefined);
  return asWorkspaceUser(db, orgId, userId, (tx) =>
    findWorkspace(tx, orgId, workspaceId),
  );
}
