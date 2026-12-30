import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { OrganizationSettings } from "@mediaapp/shared";
import { hashSecret } from "../auth/secret.ts";
import type { Cache, CacheErrorReporter } from "../cache.ts";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import {
  accessHistory,
  instance,
  membership,
  organization,
  type Role,
  user,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import { insertItemDefaults } from "../items/catalog.ts";
import { CORE_PERMISSIONS } from "../modules/core-permissions.ts";
import type { PermissionDeclaration } from "../modules/manifest.ts";
import { writePermissionDefaults } from "../workspaces/roles.ts";
import { startingSettings } from "./settings.ts";
import {
  insertWorkspaceDefaults,
  recordWorkspaceDepartures,
} from "../workspaces/workspaces.ts";
import { lockTeamsOf, recordTeamDepartures } from "../teams/teams.ts";
import { tellOfDeparture } from "../workflows/notify.ts";

export interface OrganizationInput {
  name: string;
  /** Lower-case kebab, unique. */
  slug: string;
}

export interface OrganizationSummary {
  orgId: string;
  slug: string;
  name: string;
  role: Role;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function checkInput({ name, slug }: OrganizationInput): void {
  if (!name.trim() || name.length > 200) {
    throw new CoreError("error.organization.name_invalid", 400);
  }
  if (!SLUG.test(slug) || slug.length > 63) {
    throw new CoreError("error.organization.slug_invalid", 400);
  }
}

function organizationError(error: unknown): unknown {
  switch (violatedConstraint(error)) {
    case "instance_organization_limit":
      return new CoreError("error.organization.limit", 409);
    case "organization_slug_unique":
      return new CoreError("error.organization.slug_taken", 409);
    case "membership_last_owner":
      return new CoreError("error.organization.last_owner", 409);
    case "membership_primary_owner":
    case "membership_primary_owner_role":
      return new CoreError("error.organization.primary_owner", 409);
    default:
      return error;
  }
}

/**
 * Inserts an organization and its owner, who is its primary owner, inside
 * `tx`, scoped to the new id, with workspace 0, the owner as its contributor, and the default grants of
 * the declared workspace-scoped `permissions` in the starting roles.
 * `settings`, when given, are its time zone and default language; otherwise
 * the database's defaults apply.
 */
async function insertOrganization(
  tx: Transaction,
  orgId: string,
  ownerId: string,
  { name, slug }: OrganizationInput,
  permissions: readonly PermissionDeclaration[],
  settings?: OrganizationSettings,
): Promise<void> {
  await tx
    .insert(organization)
    .values({ orgId, name: name.trim(), slug, ...settings });
  await tx
    .insert(membership)
    .values({ orgId, userId: ownerId, role: "owner", primaryOwner: true });
  await insertItemDefaults(tx, orgId);
  await insertWorkspaceDefaults(tx, orgId, ownerId);
  await writePermissionDefaults(tx, orgId, permissions);
}

/**
 * Creates the first organization during setup and uses up the setup token in
 * the same transaction, so two concurrent setups cannot both succeed.
 * `permissions` are those of core and the installed modules; the defaults
 * of the workspace-scoped ones are written into the starting roles.
 * `offered` is the time zone and language the owner's browser offered; one
 * that is not valid gives `UTC` or `en` (`startingSettings`), never an error.
 */
export async function createFirstOrganization(
  db: Database,
  setupToken: string,
  ownerId: string,
  input: OrganizationInput,
  permissions: readonly PermissionDeclaration[] = CORE_PERMISSIONS,
  offered: {
    timeZone?: string | undefined;
    defaultLanguage?: string | undefined;
  } = {},
): Promise<string> {
  checkInput(input);
  const settings = startingSettings(offered);
  const orgId = randomUUID();
  try {
    await withOrgContext(db, orgId, async (tx) => {
      const used = await tx
        .update(instance)
        .set({ setupTokenHash: null })
        .where(
          sql`${instance.setupTokenHash} = ${hashSecret(setupToken)} and ${instance.organizationCount} = 0`,
        )
        .returning({ id: instance.id });
      if (used.length === 0) {
        throw new CoreError("error.setup.token_invalid", 403);
      }
      await insertOrganization(
        tx,
        orgId,
        ownerId,
        input,
        permissions,
        settings,
      );
    });
  } catch (error) {
    throw organizationError(error);
  }
  return orgId;
}

/**
 * Creates another organization owned by `ownerId`. Refused with
 * `error.organization.limit` while multi-tenancy is off; the database refuses
 * it too. `permissions` as for `createFirstOrganization`.
 */
export async function createOrganization(
  db: Database,
  multiTenant: boolean,
  ownerId: string,
  input: OrganizationInput,
  permissions: readonly PermissionDeclaration[] = CORE_PERMISSIONS,
): Promise<string> {
  if (!multiTenant) throw new CoreError("error.organization.limit", 409);
  checkInput(input);
  const orgId = randomUUID();
  try {
    await withOrgContext(db, orgId, (tx) =>
      insertOrganization(tx, orgId, ownerId, input, permissions),
    );
  } catch (error) {
    throw organizationError(error);
  }
  return orgId;
}

/** Runs `work` in a transaction that may read the user's own memberships. */
function withUserContext<T>(
  db: Database,
  userId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return work(tx);
  });
}

/** The organizations a user belongs to, with their role in each. */
export function listOrganizations(
  db: Database,
  userId: string,
): Promise<OrganizationSummary[]> {
  return withUserContext(db, userId, (tx) =>
    tx
      .select({
        orgId: organization.orgId,
        slug: organization.slug,
        name: organization.name,
        role: membership.role,
      })
      .from(membership)
      .innerJoin(organization, eq(organization.orgId, membership.orgId))
      .where(eq(membership.userId, userId))
      .orderBy(organization.name),
  );
}

/**
 * How long a membership check is cached. A role change and a removal do not
 * wait for it: they hold the entry empty for this long (see `holdRole`).
 */
const MEMBERSHIP_TTL_SECONDS = 60;

const membershipKey = (orgId: string, userId: string) =>
  `membership:${orgId}:${userId}`;

export interface MembershipServices {
  db: Database;
  cache: Cache;
  onCacheError?: CacheErrorReporter;
}

/**
 * The user's role in the organization, or `undefined` if they are not a
 * member. Cached in Valkey for a short time; read from PostgreSQL when Valkey
 * misses or is down.
 */
export async function findRole(
  { db, cache, onCacheError }: MembershipServices,
  orgId: string,
  userId: string,
): Promise<Role | undefined> {
  const key = membershipKey(orgId, userId);
  try {
    const cached = await cache.get(key);
    if (cached) return cached as Role;
  } catch (error) {
    onCacheError?.("get", error);
  }

  const [row] = await withOrgContext(db, orgId, (tx) =>
    tx
      .select({ role: membership.role })
      .from(membership)
      .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId))),
  );
  if (!row) return undefined;

  try {
    // Only where the cache is empty: never over what a role change or a
    // removal wrote since this request read the role (see `holdRole`).
    await cache.set(key, row.role, "EX", MEMBERSHIP_TTL_SECONDS, "NX");
  } catch (error) {
    onCacheError?.("set", error);
  }
  return row.role;
}

/**
 * Keeps a member's cached role empty for one cache lifetime, so that every
 * request reads the role from PostgreSQL meanwhile. Deleting the entry is
 * not enough when a role changes or ends: a request that read the old role
 * just before the commit would write it back just after, and the old role
 * would be served until it expired. `findRole` fills the cache only where it is
 * empty, and takes an empty value as a miss.
 *
 * It fails with `error.service.unavailable` when Valkey cannot be reached.
 */
async function holdRole(
  { cache, onCacheError }: MembershipServices,
  key: string,
): Promise<void> {
  try {
    await cache.set(key, "", "EX", MEMBERSHIP_TTL_SECONDS);
  } catch (error) {
    onCacheError?.("set", error);
    throw new CoreError("error.service.unavailable", 503, {}, { cause: error });
  }
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  /** Whether they are the organization's primary owner. */
  primaryOwner: boolean;
  joinedAt: Date;
}

/**
 * The members of an organization, by name. Names and emails are the
 * identities' own, read by core; the memberships are read in the
 * organization's context.
 */
export function listMembers(db: Database, orgId: string): Promise<Member[]> {
  return withOrgContext(db, orgId, (tx) =>
    tx
      .select({
        userId: membership.userId,
        name: user.name,
        email: user.email,
        role: membership.role,
        primaryOwner: membership.primaryOwner,
        joinedAt: membership.createdAt,
      })
      .from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(eq(membership.orgId, orgId))
      .orderBy(sql`lower(${user.name})`, user.email),
  );
}

export interface MemberName {
  userId: string;
  name: string;
  /** Whether they are the organization's primary owner. */
  primaryOwner: boolean;
}

/**
 * The names of an organization's members, for any member to read, and which
 * of them is the primary owner. Only the id and the name are selected from
 * the identity, so nothing else of it leaves the database; the memberships
 * are read in the organization's context.
 */
export function listMemberNames(
  db: Database,
  orgId: string,
): Promise<MemberName[]> {
  return withOrgContext(db, orgId, (tx) =>
    tx
      .select({
        userId: membership.userId,
        name: user.name,
        primaryOwner: membership.primaryOwner,
      })
      .from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(eq(membership.orgId, orgId))
      .orderBy(sql`lower(${user.name})`, membership.userId),
  );
}

/** A membership as a change to it reads it. */
interface MemberRole {
  userId: string;
  role: Role;
  primaryOwner: boolean;
}

/**
 * The roles of the two people a change is about, where they are members.
 * With `lock`, the rows are locked for the rest of the transaction, together
 * with the organization's owners when `owners` is set. Every change takes
 * these locks here and in user-id order, so a removal and a role change
 * touching the same people wait for each other and never deadlock.
 */
function readRoles(
  tx: Transaction,
  orgId: string,
  ids: readonly string[],
  lock?: { owners: boolean },
): Promise<MemberRole[]> {
  const those = inArray(membership.userId, [...ids]);
  const rows = tx
    .select({
      userId: membership.userId,
      role: membership.role,
      primaryOwner: membership.primaryOwner,
    })
    .from(membership)
    .where(
      and(
        eq(membership.orgId, orgId),
        lock?.owners ? or(those, eq(membership.role, "owner")) : those,
      ),
    )
    .orderBy(membership.userId);
  return lock ? rows.for("update") : rows;
}

/**
 * Refuses a change `actorId` may not make to `userId`, and returns the
 * target. A plain member may change no one else, and is refused
 * before the target is looked at: the answer never tells them whether an id
 * belongs to the organization.
 */
function requireMayChange(
  rows: readonly MemberRole[],
  actorId: string,
  userId: string,
  may: (actor: Role, target: Role, self: boolean) => boolean,
): MemberRole {
  const denied = () => new CoreError("error.permission.denied", 403);
  const self = actorId === userId;
  const actor = rows.find((row) => row.userId === actorId);
  if (!actor) throw new CoreError("error.organization.not_member", 403);
  if (actor.role === "member" && !self) throw denied();
  const target = rows.find((row) => row.userId === userId);
  if (!target) throw new CoreError("error.organization.member_not_found", 404);
  if (!may(actor.role, target.role, self)) throw denied();
  return target;
}

/**
 * Refuses to take the owner role or the membership from the primary owner:
 * they pass the title on first (`passPrimaryOwner`). For an organization's
 * only owner the last-owner rule answers, since they need another owner
 * before there is anyone to pass it to. The database refuses both too.
 */
async function requireNotPrimaryOwner(
  tx: Transaction,
  orgId: string,
  target: MemberRole,
): Promise<void> {
  if (!target.primaryOwner) return;
  const [other] = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .where(
      and(
        eq(membership.orgId, orgId),
        eq(membership.role, "owner"),
        ne(membership.userId, target.userId),
      ),
    )
    .limit(1);
  throw new CoreError(
    other
      ? "error.organization.primary_owner"
      : "error.organization.last_owner",
    409,
  );
}

/**
 * Whether `actor` may give `target` the role `next`. No one grants or
 * touches a role above their own: an owner may give anyone any role; an
 * admin may make a member an admin, and may step down; a member may change
 * nothing. The last owner and the primary owner are kept apart from this.
 */
export function mayChangeRole(
  actor: Role,
  target: Role,
  next: Role,
  self: boolean,
): boolean {
  if (actor === "owner") return true;
  if (actor !== "admin" || next === "owner") return false;
  return self || target === "member";
}

/**
 * Gives `userId` the role `role` on behalf of `actorId`. Both roles, and the
 * organization's owners, are read and locked in the transaction that changes
 * the role, so two changes at once cannot slip past the check or leave the
 * organization without an owner.
 *
 * A change that is refused is refused first, by a plain read of both roles,
 * so a request with no right to it never touches the member's cached role.
 *
 * Valkey is not touched while the transaction is open. The member's cached
 * role is held empty (`holdRole`) in two steps around it:
 *
 * 1. Before the transaction. From here no request can cache the role, so
 *    none can carry the old one past the commit. If Valkey is down the
 *    change fails here, with nothing changed, instead of leaving the old
 *    role cached.
 * 2. After the commit, so the hold lasts a full lifetime from the change
 *    even when the transaction waited long for its locks. A failure here is
 *    reported and not raised: the change has happened.
 *
 * A change that is refused only then (a role or the primary owner that
 * changed in between), or changes nothing, leaves the hold in place for its
 * lifetime; that member's role is read from PostgreSQL until it ends.
 */
export async function changeMemberRole(
  services: MembershipServices,
  orgId: string,
  actorId: string,
  userId: string,
  role: Role,
): Promise<void> {
  const ids = [actorId, userId];
  const may = (actor: Role, target: Role, self: boolean) =>
    mayChangeRole(actor, target, role, self);
  const requireAllowed = async (
    tx: Transaction,
    rows: readonly MemberRole[],
  ): Promise<MemberRole> => {
    const target = requireMayChange(rows, actorId, userId, may);
    if (role !== "owner") await requireNotPrimaryOwner(tx, orgId, target);
    return target;
  };
  await withOrgContext(services.db, orgId, async (tx) =>
    requireAllowed(tx, await readRoles(tx, orgId, ids)),
  );
  const key = membershipKey(orgId, userId);
  await holdRole(services, key);
  try {
    await withOrgContext(services.db, orgId, async (tx) => {
      // The organization's owners are locked too. The last-owner rule is
      // checked at commit, where two owners stepping down at once would each
      // still see the other as an owner; with the lock the second one waits
      // and is then refused.
      const rows = await readRoles(tx, orgId, ids, { owners: true });
      const current = await requireAllowed(tx, rows);
      if (current.role === role) return;
      await tx
        .update(membership)
        .set({ role })
        .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
    });
  } catch (error) {
    throw organizationError(error);
  }
  await holdRole(services, key).catch(() => undefined);
}

/**
 * Whether `actor` may remove `target` from an organization. Anyone may leave;
 * an admin may remove only members; an owner may remove anyone. The last
 * owner and the primary owner are kept apart from this.
 */
export function mayRemoveMember(
  actor: Role,
  target: Role,
  self: boolean,
): boolean {
  if (self || actor === "owner") return true;
  return actor === "admin" && target === "member";
}

/**
 * Removes `userId` from the organization on behalf of `actorId`. Both roles
 * are read and locked in the transaction that deletes, so a role change in
 * between cannot slip past the check.
 *
 * As in `changeMemberRole`, a refused removal is refused before Valkey is
 * touched; then the member's cached role is held empty before the
 * transaction and again after the commit, and not touched in between. A request of the removed member that was under way
 * cannot cache the role it read, and if Valkey is down the removal fails
 * with nothing removed.
 */
export async function removeMember(
  services: MembershipServices,
  orgId: string,
  actorId: string,
  userId: string,
): Promise<void> {
  const ids = [actorId, userId];
  const requireAllowed = async (
    tx: Transaction,
    rows: readonly MemberRole[],
  ): Promise<void> => {
    const target = requireMayChange(rows, actorId, userId, mayRemoveMember);
    await requireNotPrimaryOwner(tx, orgId, target);
  };
  await withOrgContext(services.db, orgId, async (tx) =>
    requireAllowed(tx, await readRoles(tx, orgId, ids)),
  );
  const key = membershipKey(orgId, userId);
  await holdRole(services, key);
  try {
    await withOrgContext(services.db, orgId, async (tx) => {
      // The person's teams first, then the membership rows (#103).
      const teamIds = await lockTeamsOf(tx, orgId, userId);
      const rows = await readRoles(tx, orgId, ids, { owners: false });
      await requireAllowed(tx, rows);
      // The workspace and team memberships go with the membership, by
      // cascade; the access history records them first, and each team the
      // person leaves gets its `teams.member.removed` event (#103).
      await recordWorkspaceDepartures(tx, orgId, userId, actorId);
      await recordTeamDepartures(tx, orgId, userId, actorId);
      await tx
        .delete(membership)
        .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
      await tellOfDeparture(tx, orgId, actorId, {
        kind: "member",
        userId,
        teamIds,
      });
    });
  } catch (error) {
    throw organizationError(error);
  }
  await holdRole(services, key).catch(() => undefined);
}

/** Whether the user is the organization's primary owner, read in `tx`. */
export async function isPrimaryOwnerIn(
  tx: Transaction,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .where(
      and(
        eq(membership.orgId, orgId),
        eq(membership.userId, userId),
        eq(membership.primaryOwner, true),
      ),
    );
  return rows.length > 0;
}

/** `isPrimaryOwnerIn` in a transaction of its own. Never cached. */
export function isPrimaryOwner(
  db: Database,
  orgId: string,
  userId: string,
): Promise<boolean> {
  return withOrgContext(db, orgId, (tx) => isPrimaryOwnerIn(tx, orgId, userId));
}

/**
 * Makes `userId` the organization's primary owner in place of `actorId`, who
 * must be it now; anyone else is refused before `userId` is looked at. The
 * new one must already be an owner (`error.organization.owner_required`).
 * Both rows are read and locked in the transaction that changes them, which
 * also writes the access history, so there is one primary owner before and
 * after and never two or none. Roles do not change, so no cached role does.
 * Passing it to oneself changes nothing.
 */
export async function passPrimaryOwner(
  db: Database,
  orgId: string,
  actorId: string,
  userId: string,
): Promise<void> {
  const setPrimary = (tx: Transaction, id: string, primaryOwner: boolean) =>
    tx
      .update(membership)
      .set({ primaryOwner })
      .where(and(eq(membership.orgId, orgId), eq(membership.userId, id)));
  await withOrgContext(db, orgId, async (tx) => {
    const rows = await readRoles(tx, orgId, [actorId, userId], {
      owners: false,
    });
    const actor = rows.find((row) => row.userId === actorId);
    if (!actor) throw new CoreError("error.organization.not_member", 403);
    if (!actor.primaryOwner) {
      throw new CoreError("error.permission.denied", 403);
    }
    if (userId === actorId) return;
    const target = rows.find((row) => row.userId === userId);
    if (!target) {
      throw new CoreError("error.organization.member_not_found", 404);
    }
    if (target.role !== "owner") {
      throw new CoreError("error.organization.owner_required", 409);
    }
    // In this order: the unique index allows one at every moment.
    await setPrimary(tx, actorId, false);
    await setPrimary(tx, userId, true);
    await tx.insert(accessHistory).values({
      orgId,
      actorId,
      subjectType: "organization",
      subjectId: orgId,
      change: { action: "primary_owner.changed", from: actorId, to: userId },
    });
  });
}

/** Whether the user is the primary owner of any organization. */
export async function ownsAnyOrganization(
  db: Database,
  userId: string,
): Promise<boolean> {
  const rows = await withUserContext(db, userId, (tx) =>
    tx
      .select({ orgId: membership.orgId })
      .from(membership)
      .where(
        and(eq(membership.userId, userId), eq(membership.primaryOwner, true)),
      )
      .limit(1),
  );
  return rows.length > 0;
}
