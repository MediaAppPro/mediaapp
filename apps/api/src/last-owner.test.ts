// An organization keeps an owner whatever removes the membership (#82): the
// cascade from deleting an `auth.user` row reaches `core.membership` with no
// organization context, or with another organization's.
import { randomUUID } from "node:crypto";
import {
  createOrganization,
  passPrimaryOwner,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

/** The constraint a rejected query broke, looking through wrappers. */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const { constraint, cause } = current as {
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof constraint === "string") return constraint;
    current = cause;
  }
  return undefined;
}

describe("the last owner of an organization", () => {
  let database: TestDatabase;

  const db = () => database.client.db;

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  const addUser = async (): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, 'Person', ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  const addOrganization = (owner: string): Promise<string> =>
    createOrganization(db(), true, owner, {
      name: "Organization",
      slug: `owners-${randomUUID().slice(0, 8)}`,
    });

  const addMember = (orgId: string, userId: string, role: string) =>
    withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${userId}, ${role})`,
      ),
    );

  const members = (orgId: string): Promise<string[]> =>
    withOrgContext(db(), orgId, async (tx) => {
      const { rows } = await tx.execute<{ user_id: string }>(
        sql`select user_id from core.membership where org_id = ${orgId}`,
      );
      return rows.map((row) => row.user_id).sort();
    });

  const exists = async (userId: string): Promise<boolean> => {
    const { rows } = await db().execute(
      sql`select 1 from auth.user where id = ${userId}`,
    );
    return rows.length === 1;
  };

  /** Deletes the account with no context, or in an organization's. */
  const deleteUser = (userId: string, context?: string) => {
    const query = sql`delete from auth.user where id = ${userId}`;
    return context
      ? withOrgContext(db(), context, (tx) => tx.execute(query))
      : db().execute(query);
  };

  /** The constraint that refused the work, or undefined when it went through. */
  const refusal = (work: Promise<unknown>) =>
    work.then(() => undefined, constraintOf);

  it("refuses to delete the account of the last owner, without a context", async () => {
    const owner = await addUser();
    const member = await addUser();
    const orgId = await addOrganization(owner);
    await addMember(orgId, member, "admin");
    expect(await refusal(deleteUser(owner))).toBe("membership_last_owner");
    expect(await exists(owner)).toBe(true);
    expect(await members(orgId)).toEqual([owner, member].sort());
  });

  it("refuses it in the organization's context, and in another's", async () => {
    const owner = await addUser();
    const orgId = await addOrganization(owner);
    const other = await addOrganization(await addUser());
    expect(await refusal(deleteUser(owner, orgId))).toBe(
      "membership_last_owner",
    );
    expect(await refusal(deleteUser(owner, other))).toBe(
      "membership_last_owner",
    );
    expect(await members(orgId)).toEqual([owner]);
  });

  it("deletes the account of a member, and of an owner who is not the last", async () => {
    const owner = await addUser();
    const second = await addUser();
    const member = await addUser();
    const orgId = await addOrganization(owner);
    await addMember(orgId, second, "owner");
    await addMember(orgId, member, "member");
    await deleteUser(member);
    await deleteUser(second);
    expect(await members(orgId)).toEqual([owner]);
    expect(await exists(second)).toBe(false);
  });

  it("refuses while the person is the last owner of one of two organizations", async () => {
    const person = await addUser();
    const partner = await addUser();
    const alone = await addOrganization(person);
    const shared = await addOrganization(person);
    await addMember(shared, partner, "owner");
    expect(await refusal(deleteUser(person))).toBe("membership_last_owner");
    // Nothing went, in the shared organization either.
    expect(await members(alone)).toEqual([person]);
    expect(await members(shared)).toEqual([person, partner].sort());

    await addMember(alone, partner, "owner");
    // They are also the primary owner of both, and pass that on first.
    expect(await refusal(deleteUser(person))).toBe("membership_primary_owner");
    for (const orgId of [alone, shared]) {
      await passPrimaryOwner(db(), orgId, person, partner);
    }
    await deleteUser(person);
    expect(await members(alone)).toEqual([partner]);
    expect(await members(shared)).toEqual([partner]);
  });

  it("deletes an organization with its memberships", async () => {
    const owner = await addUser();
    const orgId = await addOrganization(owner);
    await withOrgContext(db(), orgId, (tx) =>
      tx.execute(sql`delete from core.organization where org_id = ${orgId}`),
    );
    expect(await members(orgId)).toEqual([]);
    // Owner of nothing now, so the account can go too.
    await deleteUser(owner);
    expect(await exists(owner)).toBe(false);
  });

  it("puts the caller's organization back after the check", async () => {
    const owner = await addUser();
    const member = await addUser();
    const orgId = await addOrganization(owner);
    await addMember(orgId, member, "member");
    const seen: unknown[] = [];
    for (const context of ["", orgId]) {
      await db()
        .transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('app.org_id', ${context}, true)`,
          );
          // The check runs at the delete, not at commit, so what it leaves
          // behind can be read.
          await tx.execute(sql`set constraints all immediate`);
          await tx.execute(sql`delete from auth.user where id = ${member}`);
          const { rows } = await tx.execute(
            sql`select current_setting('app.org_id') as org,
                       (select count(*)::int from core.organization) as seen`,
          );
          seen.push(...rows);
          throw new Error("undo");
        })
        .catch((error: unknown) => {
          if ((error as Error).message !== "undo") throw error;
        });
    }
    expect(seen).toEqual([
      { org: "", seen: 0 },
      { org: orgId, seen: 1 },
    ]);
  });
});
