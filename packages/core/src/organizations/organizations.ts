import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { hashSecret } from "../auth/secret.ts";
import type { Cache } from "../cache.ts";
import {
  type Database,
  type Transaction,
  withOrgContext,
} from "../db/client.ts";
import { violatedConstraint } from "../db/errors.ts";
import { instance, membership, organization, type Role } from "../db/schema.ts";
import { CoreError } from "../errors.ts";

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
    default:
      return error;
  }
}

/** Inserts an organization and its owner inside `tx`, scoped to the new id. */
async function insertOrganization(
  tx: Transaction,
  orgId: string,
  ownerId: string,
  { name, slug }: OrganizationInput,
): Promise<void> {
  await tx.insert(organization).values({ orgId, name: name.trim(), slug });
  await tx.insert(membership).values({ orgId, userId: ownerId, role: "owner" });
}

/**
 * Creates the first organization during setup and uses up the setup token in
 * the same transaction, so two concurrent setups cannot both succeed.
 */
export async function createFirstOrganization(
  db: Database,
  setupToken: string,
  ownerId: string,
  input: OrganizationInput,
): Promise<string> {
  checkInput(input);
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
      await insertOrganization(tx, orgId, ownerId, input);
    });
  } catch (error) {
    throw organizationError(error);
  }
  return orgId;
}

/**
 * Creates another organization owned by `ownerId`. Refused with
 * `error.organization.limit` while multi-tenancy is off; the database refuses
 * it too.
 */
export async function createOrganization(
  db: Database,
  multiTenant: boolean,
  ownerId: string,
  input: OrganizationInput,
): Promise<string> {
  if (!multiTenant) throw new CoreError("error.organization.limit", 409);
  checkInput(input);
  const orgId = randomUUID();
  try {
    await withOrgContext(db, orgId, (tx) =>
      insertOrganization(tx, orgId, ownerId, input),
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

/** How long a membership check is cached. Removal deletes it at once. */
const MEMBERSHIP_TTL_SECONDS = 60;

const membershipKey = (orgId: string, userId: string) =>
  `membership:${orgId}:${userId}`;

export interface MembershipServices {
  db: Database;
  cache: Cache;
  onCacheError?: (operation: string, error: unknown) => void;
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
    await cache.set(key, row.role, "EX", MEMBERSHIP_TTL_SECONDS);
  } catch (error) {
    onCacheError?.("set", error);
  }
  return row.role;
}

async function forgetRole(
  { cache, onCacheError }: MembershipServices,
  key: string,
): Promise<void> {
  try {
    await cache.del(key);
  } catch (error) {
    onCacheError?.("delete", error);
    throw new CoreError("error.service.unavailable", 503);
  }
}

/**
 * Whether `actor` may remove `target` from an organization. Anyone may leave;
 * an admin may remove only members; an owner may remove anyone. The last
 * owner is kept by the database either way.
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
 * between cannot slip past the check. The cached membership is deleted inside
 * the transaction, so if Valkey is down the removal fails instead of leaving
 * a stale entry, and again after commit in case a request cached it in
 * between.
 */
export async function removeMember(
  services: MembershipServices,
  orgId: string,
  actorId: string,
  userId: string,
): Promise<void> {
  const key = membershipKey(orgId, userId);
  try {
    await withOrgContext(services.db, orgId, async (tx) => {
      const rows = await tx
        .select({ userId: membership.userId, role: membership.role })
        .from(membership)
        .where(
          and(
            eq(membership.orgId, orgId),
            inArray(membership.userId, [actorId, userId]),
          ),
        )
        .for("update");
      const actor = rows.find((row) => row.userId === actorId);
      const target = rows.find((row) => row.userId === userId);
      if (!actor) throw new CoreError("error.organization.not_member", 403);
      if (!target)
        throw new CoreError("error.organization.member_not_found", 404);
      if (!mayRemoveMember(actor.role, target.role, actorId === userId)) {
        throw new CoreError("error.permission.denied", 403);
      }
      await tx
        .delete(membership)
        .where(and(eq(membership.orgId, orgId), eq(membership.userId, userId)));
      await forgetRole(services, key);
    });
  } catch (error) {
    throw organizationError(error);
  }
  await forgetRole(services, key).catch(() => undefined);
}
