// Workspaces in core (#105, PR 2): workspace 0 and its protection, numbers
// that are never given twice, direct membership, the access history and
// Row-Level Security by organization.
import { randomUUID } from "node:crypto";
import {
  type Cache,
  MAIN_WORKSPACE_KEY,
  STARTING_WORKSPACE_ROLES,
  acceptInvitation,
  createInvitation,
  createOrganization,
  createWorkspace,
  removeMember,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

interface WorkspaceRow extends Record<string, unknown> {
  id: string;
  number: number;
  key: string | null;
  archived_at: Date | null;
}

interface HistoryRow extends Record<string, unknown> {
  actor_id: string | null;
  subject_type: string;
  subject_id: string;
  change: Record<string, unknown>;
}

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

describe("workspaces", () => {
  let database: TestDatabase;
  let cache: Cache;
  let slugs = 0;

  const db = () => database.client.db;

  const addUser = async (name: string): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${name}, ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  const newOrganization = async (ownerId: string): Promise<string> => {
    slugs += 1;
    return createOrganization(db(), true, ownerId, {
      name: `Organization ${slugs}`,
      slug: `organization-${slugs}`,
    });
  };

  const inOrg = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
  ) =>
    withOrgContext(db(), orgId, (tx) => tx.execute<T>(query)).then(
      (result) => result.rows,
    );

  const workspacesOf = (orgId: string) =>
    inOrg<WorkspaceRow>(
      orgId,
      sql`select id, number, key, archived_at from core.workspaces where org_id = ${orgId} order by number`,
    );

  const membersOf = (orgId: string) =>
    inOrg<{ workspace_id: string; user_id: string; role: string }>(
      orgId,
      sql`select m.workspace_id, m.user_id, r.key as role
            from core.workspace_members m
            join core.workspace_roles r on r.org_id = m.org_id and r.id = m.role_id
           where m.org_id = ${orgId}
           order by m.created_at, m.user_id`,
    );

  const historyOf = (orgId: string) =>
    inOrg<HistoryRow>(
      orgId,
      sql`select actor_id, subject_type, subject_id, change from core.access_history where org_id = ${orgId} order by at, id`,
    );

  const rejection = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      return constraintOf(error) ?? String(error);
    }
    throw new Error("Expected the query to be refused.");
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  describe("creating an organization", () => {
    it("creates workspace 0 and the starting roles, and adds the creator as manager", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);

      const [main, ...others] = await workspacesOf(orgId);
      expect(others).toEqual([]);
      expect(main).toMatchObject({
        number: 0,
        key: MAIN_WORKSPACE_KEY,
        archived_at: null,
      });

      const roles = await inOrg<{ key: string }>(
        orgId,
        sql`select key from core.workspace_roles where org_id = ${orgId} order by position`,
      );
      expect(roles.map((row) => row.key)).toEqual([
        ...STARTING_WORKSPACE_ROLES,
      ]);

      expect(await membersOf(orgId)).toEqual([
        { workspace_id: main?.id, user_id: owner, role: "manager" },
      ]);

      const [counter] = await inOrg<{ next: number }>(
        orgId,
        sql`select next_workspace_number as next from core.organization where org_id = ${orgId}`,
      );
      expect(counter?.next).toBe(1);
    });

    it("records the creator joining workspace 0 in the access history", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const [main] = await workspacesOf(orgId);
      const history = await historyOf(orgId);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        actor_id: owner,
        subject_type: "workspace",
        subject_id: main?.id,
        change: { action: "member.added", userId: owner },
      });
    });
  });

  describe("numbers", () => {
    it("gives workspaces created at the same moment different numbers", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const created = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => createWorkspace(db(), orgId, `Desk ${n}`)),
      );
      expect(created.map((row) => row.number).sort()).toEqual([1, 2, 3, 4, 5]);
      const rows = await workspacesOf(orgId);
      expect(rows.map((row) => row.number)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("never gives an archived workspace's number again", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const first = await createWorkspace(db(), orgId, "Channel");
      expect(first.number).toBe(1);
      await inOrg(
        orgId,
        sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and id = ${first.id}`,
      );
      const second = await createWorkspace(db(), orgId, "Social");
      expect(second.number).toBe(2);

      // Not even once the highest-numbered workspace is gone.
      await inOrg(
        orgId,
        sql`delete from core.workspaces where org_id = ${orgId} and id = ${second.id}`,
      );
      const third = await createWorkspace(db(), orgId, "Studio");
      expect(third.number).toBe(3);
    });

    it("never changes a workspace's number", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const desk = await createWorkspace(db(), orgId, "Desk");
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set number = 7 where org_id = ${orgId} and id = ${desk.id}`,
          ),
        ),
      ).toBe("workspaces_number_fixed");
    });
  });

  describe("workspace 0", () => {
    it("cannot be archived", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set archived_at = now() where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_main_open");
    });

    it("cannot be deleted, nor renumbered to lose its protection", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`delete from core.workspaces where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_main_kept");
      expect(
        await rejection(
          inOrg(
            orgId,
            sql`update core.workspaces set number = 99 where org_id = ${orgId} and number = 0`,
          ),
        ),
      ).toBe("workspaces_number_fixed");
      expect((await workspacesOf(orgId)).map((row) => row.number)).toEqual([0]);
    });

    it("can be renamed", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      await inOrg(
        orgId,
        sql`update core.workspaces set name = 'Newsroom', name_key = 'newsroom' where org_id = ${orgId} and number = 0`,
      );
      const [main] = await inOrg<{ name: string }>(
        orgId,
        sql`select name from core.workspaces where org_id = ${orgId} and number = 0`,
      );
      expect(main?.name).toBe("Newsroom");
    });

    it("goes with its organization when the organization is deleted", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      await createWorkspace(db(), orgId, "Desk");

      await inOrg(
        orgId,
        sql`delete from core.organization where org_id = ${orgId}`,
      );

      const [left] = await inOrg<{ count: number }>(
        orgId,
        sql`select (select count(*) from core.workspaces)
                 + (select count(*) from core.workspace_members)
                 + (select count(*) from core.workspace_roles)
                 + (select count(*) from core.access_history) as count`,
      );
      expect(Number(left?.count)).toBe(0);
    });
  });

  describe("membership", () => {
    it("adds a member who accepts an invitation to the only workspace as contributor", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const joiner = await addUser("Joiner");
      const { link } = await createInvitation(db(), {
        orgId,
        email: `${joiner}@example.com`,
        role: "admin",
        invitedBy: owner,
      });
      const token =
        new URLSearchParams(
          new URL(link ?? "", "http://app").hash.slice(1),
        ).get("token") ?? "";
      await acceptInvitation(db(), orgId, token, {
        id: joiner,
        email: `${joiner}@example.com`,
        emailVerified: true,
      });

      const [main] = await workspacesOf(orgId);
      expect(await membersOf(orgId)).toEqual(
        expect.arrayContaining([
          { workspace_id: main?.id, user_id: joiner, role: "contributor" },
        ]),
      );
      expect(await historyOf(orgId)).toContainEqual(
        expect.objectContaining({
          actor_id: joiner,
          subject_id: main?.id,
          change: expect.objectContaining({
            action: "member.added",
            userId: joiner,
          }),
        }),
      );
    });

    it("joins no workspace on acceptance while there are several", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      await createWorkspace(db(), orgId, "Second");
      const joiner = await addUser("Joiner");
      const { link } = await createInvitation(db(), {
        orgId,
        email: `${joiner}@example.com`,
        role: "member",
        invitedBy: owner,
      });
      const token =
        new URLSearchParams(
          new URL(link ?? "", "http://app").hash.slice(1),
        ).get("token") ?? "";
      await acceptInvitation(db(), orgId, token, {
        id: joiner,
        email: `${joiner}@example.com`,
        emailVerified: true,
      });
      const members = await membersOf(orgId);
      expect(members.map((row) => row.user_id)).not.toContain(joiner);
    });

    it("records the workspaces a removed member leaves, and removes them", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const leaver = await addUser("Leaver");
      const [main] = await workspacesOf(orgId);
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${leaver}, 'member')`,
      );
      await inOrg(
        orgId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            select ${orgId}, ${main?.id}, ${leaver}, id from core.workspace_roles
             where org_id = ${orgId} and key = 'reviewer'`,
      );

      await removeMember({ db: db(), cache }, orgId, owner, leaver);

      const members = await membersOf(orgId);
      expect(members.map((row) => row.user_id)).toEqual([owner]);
      expect(await historyOf(orgId)).toContainEqual(
        expect.objectContaining({
          actor_id: owner,
          subject_type: "workspace",
          subject_id: main?.id,
          change: expect.objectContaining({
            action: "member.removed",
            userId: leaver,
          }),
        }),
      );
    });
  });

  describe("Row-Level Security", () => {
    it("hides another organization's workspaces, members, roles and history", async () => {
      const orgA = await newOrganization(await addUser("Owner A"));
      const orgB = await newOrganization(await addUser("Owner B"));
      await createWorkspace(db(), orgA, "Only in A");

      const [seen] = await inOrg<Record<string, string>>(
        orgB,
        sql`select (select count(*) from core.workspaces where org_id = ${orgA}) as workspaces,
                   (select count(*) from core.workspace_members where org_id = ${orgA}) as members,
                   (select count(*) from core.workspace_roles where org_id = ${orgA}) as roles,
                   (select count(*) from core.access_history where org_id = ${orgA}) as history`,
      );
      expect(seen).toEqual({
        workspaces: "0",
        members: "0",
        roles: "0",
        history: "0",
      });
      // B still sees its own.
      expect((await workspacesOf(orgB)).map((row) => row.number)).toEqual([0]);
    });

    it("shows nothing outside a transaction that sets the organization", async () => {
      const { rows } = await db().execute(
        sql`select 1 from core.workspaces union all select 1 from core.workspace_members`,
      );
      expect(rows).toEqual([]);
    });

    it("refuses a workspace written for another organization", async () => {
      const orgA = await newOrganization(await addUser("Owner A"));
      const orgB = await newOrganization(await addUser("Owner B"));
      await expect(
        inOrg(
          orgB,
          sql`insert into core.workspaces (org_id, name, name_key, number) values (${orgA}, 'Intruder', 'intruder', 50)`,
        ),
      ).rejects.toThrow();
    });
  });
});
