// Every organization has exactly one primary owner, who is one of its owners
// (#176). The database keeps that whatever changes the memberships, also with
// no organization context set, as when an account is deleted.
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

describe("the primary owner of an organization", () => {
  let database: TestDatabase;

  const db = () => database.client.db;

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  const primaryOwners = async (orgId: string): Promise<string[]> => {
    const { rows } = await withOrgContext(db(), orgId, (tx) =>
      tx.execute<{ user_id: string }>(
        sql`select user_id from core.membership where org_id = ${orgId} and primary_owner`,
      ),
    );
    return rows.map((row) => row.user_id);
  };

  const addUser = async (): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, 'Person', ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  /** An organization with its primary owner, another owner and an admin. */
  const addOrganization = async () => {
    const [first, second, admin] = [
      await addUser(),
      await addUser(),
      await addUser(),
    ];
    const orgId = await createOrganization(db(), true, first, {
      name: "Organization",
      slug: `primary-${randomUUID().slice(0, 8)}`,
    });
    await withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${second}, 'owner'), (${orgId}, ${admin}, 'admin')`,
      ),
    );
    return { orgId, first, second, admin };
  };

  /** The constraint that refused `query`, run in the organization. */
  const refusal = (orgId: string, ...queries: ReturnType<typeof sql>[]) =>
    withOrgContext(db(), orgId, async (tx) => {
      for (const query of queries) await tx.execute(query);
    }).then(() => undefined, constraintOf);

  const mark = (userId: string, on: boolean) =>
    sql`update core.membership set primary_owner = ${on} where user_id = ${userId}`;

  it("is the creator, from the start", async () => {
    const { orgId, first } = await addOrganization();
    expect(await primaryOwners(orgId)).toEqual([first]);
  });

  it("is never two, never none, and always an owner", async () => {
    const { orgId, first, second, admin } = await addOrganization();
    expect(await refusal(orgId, mark(second, true))).toBe(
      "membership_one_primary_owner",
    );
    expect(await refusal(orgId, mark(first, false))).toBe(
      "membership_primary_owner",
    );
    expect(await refusal(orgId, mark(first, false), mark(admin, true))).toBe(
      "membership_primary_owner_role",
    );
    expect(
      await refusal(
        orgId,
        sql`update core.membership set role = 'admin' where user_id = ${first}`,
      ),
    ).toBe("membership_primary_owner_role");
    expect(
      await refusal(
        orgId,
        sql`delete from core.membership where user_id = ${first}`,
      ),
    ).toBe("membership_primary_owner");
    expect(await primaryOwners(orgId)).toEqual([first]);
    // From one owner to another, inside one transaction, it may move.
    expect(
      await refusal(orgId, mark(first, false), mark(second, true)),
    ).toBeUndefined();
    expect(await primaryOwners(orgId)).toEqual([second]);
  });

  it("is asked of a new organization at commit", async () => {
    const orgId = randomUUID();
    expect(
      await refusal(
        orgId,
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, 'nobody', 'Nobody')`,
      ),
    ).toBe("membership_primary_owner");
  });

  it("keeps the account whatever context the deletion runs in", async () => {
    const { orgId, first, second } = await addOrganization();
    const elsewhere = await addOrganization();
    const remove = (id: string) => sql`delete from auth.user where id = ${id}`;
    const bare = await db()
      .execute(remove(first))
      .then(() => undefined, constraintOf);
    expect(bare).toBe("membership_primary_owner");
    for (const context of [orgId, elsewhere.orgId]) {
      expect(await refusal(context, remove(first))).toBe(
        "membership_primary_owner",
      );
    }
    expect(await primaryOwners(orgId)).toEqual([first]);

    // Another owner may go, and the first one once someone else has it.
    await passPrimaryOwner(db(), orgId, first, second);
    await db().execute(remove(first));
    expect(await primaryOwners(orgId)).toEqual([second]);
  });

  it("goes with the organization", async () => {
    const { orgId } = await addOrganization();
    expect(
      await refusal(
        orgId,
        sql`delete from core.organization where org_id = ${orgId}`,
      ),
    ).toBeUndefined();
  });

  it("stays one when it is passed to two people at once", async () => {
    const { orgId, first, second, admin } = await addOrganization();
    await refusal(
      orgId,
      sql`update core.membership set role = 'owner' where user_id = ${admin}`,
    );
    const settled = await Promise.allSettled([
      passPrimaryOwner(db(), orgId, first, second),
      passPrimaryOwner(db(), orgId, first, admin),
    ]);
    expect(settled.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(settled.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { code: "error.permission.denied" },
    });
    expect(await primaryOwners(orgId)).toHaveLength(1);
  });
});
