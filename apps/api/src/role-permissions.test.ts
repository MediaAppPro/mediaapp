// The permissions of workspace roles (#105, PR 3): the default grants of
// workspace-scoped permissions, written once per organization; who may
// change them; archiving a role; and Row-Level Security.
import { randomUUID } from "node:crypto";
import {
  type PermissionDeclaration,
  applyPermissionDefaults,
  archiveWorkspaceRole,
  createOrganization,
  declaredPermissions,
  setRolePermissions,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

const MANAGE_MEMBERS = "workspace.members.manage";

/** A module's workspace-scoped permissions, as an installed module declares them. */
const PROJECTS: readonly PermissionDeclaration[] = [
  {
    key: "projects.task.read",
    scope: "workspace",
    defaultRoles: ["manager", "contributor", "reviewer"],
  },
  {
    key: "projects.task.create",
    scope: "workspace",
    defaultRoles: ["manager", "contributor"],
  },
  {
    key: "projects.template.manage",
    scope: "organization",
    defaultRoles: ["admin"],
  },
];

/** What a failed query reports, looking through wrappers. */
function failureOf(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof constraint === "string" || typeof code === "string") {
      return {
        ...(typeof code === "string" ? { code } : {}),
        ...(typeof constraint === "string" ? { constraint } : {}),
      };
    }
    current = cause;
  }
  return {};
}

describe("workspace role permissions", () => {
  let database: TestDatabase;
  let slugs = 0;

  const db = () => database.client.db;

  const addUser = async (name: string): Promise<string> => {
    const id = randomUUID();
    await db().execute(
      sql`insert into auth.user (id, name, email, email_verified) values (${id}, ${name}, ${`${id}@example.com`}, true)`,
    );
    return id;
  };

  const newOrganization = async (
    ownerId: string,
    permissions?: readonly PermissionDeclaration[],
  ): Promise<string> => {
    slugs += 1;
    return createOrganization(
      db(),
      true,
      ownerId,
      { name: `Organization ${slugs}`, slug: `roles-${slugs}` },
      permissions,
    );
  };

  /**
   * Runs `query` in the organization's context: acting for the whole
   * organization, as core does (the default), for one user, or with nothing
   * but the organization set.
   */
  const inOrg = <T extends Record<string, unknown>>(
    orgId: string,
    query: ReturnType<typeof sql>,
    as: { userId: string } | "whole" | "org-only" = "whole",
  ) =>
    withOrgContext(db(), orgId, async (tx) => {
      if (as === "whole") {
        await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      } else if (as !== "org-only") {
        await tx.execute(
          sql`select set_config('app.user_id', ${as.userId}, true)`,
        );
      }
      return (await tx.execute<T>(query)).rows;
    });

  /** Each starting role's permissions, sorted. */
  const grantsOf = async (orgId: string) => {
    const rows = await inOrg<{ role: string; permission: string }>(
      orgId,
      sql`select r.key as role, p.permission
            from core.workspace_role_permissions p
            join core.workspace_roles r on r.org_id = p.org_id and r.id = p.role_id
           where p.org_id = ${orgId}
           order by r.position, p.permission`,
    );
    const grants: Record<string, string[]> = {
      manager: [],
      contributor: [],
      reviewer: [],
    };
    for (const { role, permission } of rows) grants[role]?.push(permission);
    return grants;
  };

  const roleId = async (orgId: string, key: string): Promise<string> => {
    const [row] = await inOrg<{ id: string }>(
      orgId,
      sql`select id from core.workspace_roles where org_id = ${orgId} and key = ${key}`,
    );
    if (!row) throw new Error(`No role ${key}.`);
    return row.id;
  };

  const mainWorkspace = async (orgId: string): Promise<string> => {
    const [row] = await inOrg<{ id: string }>(
      orgId,
      sql`select id from core.workspaces where org_id = ${orgId} and number = 0`,
    );
    if (!row) throw new Error("No workspace 0.");
    return row.id;
  };

  const join = async (orgId: string, userId: string, role: string) => {
    await inOrg(
      orgId,
      sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${userId}, ${role})`,
    );
  };

  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return failureOf(error);
    }
    throw new Error("Expected the work to be refused.");
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
  });

  afterAll(async () => {
    await database.drop();
  });

  describe("defaults", () => {
    it("gives a new organization's starting roles the defaults of core's permissions", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      expect(await grantsOf(orgId)).toEqual({
        manager: [MANAGE_MEMBERS],
        contributor: [],
        reviewer: [],
      });
      const applied = await inOrg<{ permission: string }>(
        orgId,
        sql`select permission from core.permission_defaults where org_id = ${orgId}`,
      );
      expect(applied).toEqual([{ permission: MANAGE_MEMBERS }]);
    });

    it("gives them the defaults of the installed modules' workspace-scoped permissions", async () => {
      const orgId = await newOrganization(
        await addUser("Owner"),
        declaredPermissions([{ permissions: PROJECTS }]),
      );
      expect(await grantsOf(orgId)).toEqual({
        manager: ["projects.task.create", "projects.task.read", MANAGE_MEMBERS],
        contributor: ["projects.task.create", "projects.task.read"],
        reviewer: ["projects.task.read"],
      });
    });

    it("records the defaults in the access history, under each role, with no actor", async () => {
      const orgId = await newOrganization(await addUser("Owner"));
      const manager = await roleId(orgId, "manager");
      const history = await inOrg<{
        actor_id: string | null;
        subject_id: string;
        change: Record<string, unknown>;
      }>(
        orgId,
        sql`select actor_id, subject_id, change from core.access_history
             where org_id = ${orgId} and subject_type = 'workspace_role'`,
      );
      expect(history).toEqual([
        {
          actor_id: null,
          subject_id: manager,
          change: {
            action: "permissions.changed",
            granted: [MANAGE_MEMBERS],
            revoked: [],
            defaults: true,
          },
        },
      ]);
    });

    it("gives an existing organization the defaults at startup, once", async () => {
      // Created as before this step, with no defaults written.
      const orgId = await newOrganization(await addUser("Owner"), []);
      expect(await grantsOf(orgId)).toEqual({
        manager: [],
        contributor: [],
        reviewer: [],
      });
      const declarations = declaredPermissions([]);
      expect(await applyPermissionDefaults(db(), declarations)).toBe(1);
      expect(await grantsOf(orgId)).toEqual({
        manager: [MANAGE_MEMBERS],
        contributor: [],
        reviewer: [],
      });
      expect(await applyPermissionDefaults(db(), declarations)).toBe(0);
    });

    it("writes each default once when two instances start at the same moment", async () => {
      const orgId = await newOrganization(await addUser("Owner"), []);
      const declarations = declaredPermissions([{ permissions: PROJECTS }]);
      await Promise.all([
        applyPermissionDefaults(db(), declarations),
        applyPermissionDefaults(db(), declarations),
      ]);
      expect((await grantsOf(orgId)).reviewer).toEqual(["projects.task.read"]);
      const history = await inOrg<{ count: string }>(
        orgId,
        sql`select count(*) from core.access_history where org_id = ${orgId} and subject_type = 'workspace_role'`,
      );
      expect(history).toEqual([{ count: "3" }]);
    });

    it("never adds back a default an owner removed, and gives a permission that appears later its defaults once", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      const manager = await roleId(orgId, "manager");
      await setRolePermissions(db(), orgId, owner, manager, {
        revoke: [MANAGE_MEMBERS],
      });
      // A module installed later.
      await applyPermissionDefaults(
        db(),
        declaredPermissions([{ permissions: PROJECTS }]),
      );
      expect(await grantsOf(orgId)).toEqual({
        manager: ["projects.task.create", "projects.task.read"],
        contributor: ["projects.task.create", "projects.task.read"],
        reviewer: ["projects.task.read"],
      });
    });

    it("keeps the grants of a permission no installed module declares any more", async () => {
      const orgId = await newOrganization(
        await addUser("Owner"),
        declaredPermissions([{ permissions: PROJECTS }]),
      );
      await applyPermissionDefaults(db(), declaredPermissions([]));
      expect((await grantsOf(orgId)).reviewer).toEqual(["projects.task.read"]);
    });

    it("gives a renamed starting role its defaults", async () => {
      const orgId = await newOrganization(await addUser("Owner"), []);
      await inOrg(
        orgId,
        sql`update core.workspace_roles set name = 'Editors', name_key = 'editors' where org_id = ${orgId} and key = 'manager'`,
      );
      await applyPermissionDefaults(db(), declaredPermissions([]));
      expect((await grantsOf(orgId)).manager).toEqual([MANAGE_MEMBERS]);
    });
  });

  describe("changing a role's permissions", () => {
    it("lets an owner or admin grant and revoke, and records what changed", async () => {
      const owner = await addUser("Owner");
      const admin = await addUser("Admin");
      const orgId = await newOrganization(owner);
      await join(orgId, admin, "admin");
      const reviewer = await roleId(orgId, "reviewer");

      expect(
        await setRolePermissions(db(), orgId, admin, reviewer, {
          grant: [MANAGE_MEMBERS, "projects.task.read"],
        }),
      ).toEqual({
        granted: [MANAGE_MEMBERS, "projects.task.read"],
        revoked: [],
      });
      expect(
        await setRolePermissions(db(), orgId, owner, reviewer, {
          grant: ["projects.task.read"],
          revoke: [MANAGE_MEMBERS, "projects.task.create"],
        }),
      ).toEqual({ granted: [], revoked: [MANAGE_MEMBERS] });
      expect((await grantsOf(orgId)).reviewer).toEqual(["projects.task.read"]);

      const history = await inOrg<{
        actor_id: string;
        change: Record<string, unknown>;
      }>(
        orgId,
        sql`select actor_id, change from core.access_history
             where org_id = ${orgId} and subject_type = 'workspace_role' and subject_id = ${reviewer}
             order by at, id`,
      );
      expect(history).toEqual([
        {
          actor_id: admin,
          change: {
            action: "permissions.changed",
            granted: [MANAGE_MEMBERS, "projects.task.read"],
            revoked: [],
          },
        },
        {
          actor_id: owner,
          change: {
            action: "permissions.changed",
            granted: [],
            revoked: [MANAGE_MEMBERS],
          },
        },
      ]);
    });

    it("refuses a member", async () => {
      const owner = await addUser("Owner");
      const member = await addUser("Member");
      const orgId = await newOrganization(owner);
      await join(orgId, member, "member");
      const reviewer = await roleId(orgId, "reviewer");
      await expect(
        setRolePermissions(db(), orgId, member, reviewer, {
          grant: [MANAGE_MEMBERS],
        }),
      ).rejects.toMatchObject({ code: "error.permission.denied" });
      expect((await grantsOf(orgId)).reviewer).toEqual([]);
    });

    it("refuses a role of another organization", async () => {
      const ownerA = await addUser("Owner A");
      const orgA = await newOrganization(ownerA);
      const orgB = await newOrganization(await addUser("Owner B"));
      const foreign = await roleId(orgB, "reviewer");
      await expect(
        setRolePermissions(db(), orgA, ownerA, foreign, {
          grant: [MANAGE_MEMBERS],
        }),
      ).rejects.toMatchObject({ code: "error.workspace_role.not_found" });
    });
  });

  describe("at the database level", () => {
    let orgId: string;
    let owner: string;
    let admin: string;
    let member: string;
    let reviewer: string;

    const writes = (as: Parameters<typeof inOrg>[2]) => ({
      insert: () =>
        inOrg(
          orgId,
          sql`insert into core.workspace_role_permissions (org_id, role_id, permission)
              values (${orgId}, ${reviewer}, ${`projects.${randomUUID()}`}) returning permission`,
          as,
        ),
      update: () =>
        inOrg(
          orgId,
          sql`update core.workspace_role_permissions set permission = 'projects.renamed'
               where org_id = ${orgId} and permission = 'projects.task.read' returning permission`,
          as,
        ),
      delete: () =>
        inOrg(
          orgId,
          sql`delete from core.workspace_role_permissions
               where org_id = ${orgId} and permission = 'projects.task.read' returning permission`,
          as,
        ),
    });

    const heldCount = async () => {
      const [row] = await inOrg<{ count: string }>(
        orgId,
        sql`select count(*) from core.workspace_role_permissions where org_id = ${orgId} and permission = 'projects.task.read'`,
      );
      return Number(row?.count);
    };

    beforeAll(async () => {
      owner = await addUser("Owner");
      admin = await addUser("Admin");
      member = await addUser("Member");
      orgId = await newOrganization(
        owner,
        declaredPermissions([{ permissions: PROJECTS }]),
      );
      await join(orgId, admin, "admin");
      await join(orgId, member, "member");
      reviewer = await roleId(orgId, "reviewer");
    });

    it("lets a member write no role permission", async () => {
      const asMember = writes({ userId: member });
      expect(await failure(asMember.insert())).toMatchObject({
        code: "42501",
      });
      expect(await asMember.update()).toEqual([]);
      expect(await asMember.delete()).toEqual([]);
      expect(await heldCount()).toBe(3);
    });

    it("lets a transaction with no user write no role permission", async () => {
      const nobody = writes("org-only");
      expect(await failure(nobody.insert())).toMatchObject({ code: "42501" });
      expect(await nobody.delete()).toEqual([]);
      expect(await heldCount()).toBe(3);
    });

    it("lets a member neither create, rename nor archive a role, nor mark a default applied", async () => {
      const as = { userId: member };
      expect(
        await failure(
          inOrg(
            orgId,
            sql`insert into core.workspace_roles (org_id, name, name_key) values (${orgId}, 'Mine', 'mine')`,
            as,
          ),
        ),
      ).toMatchObject({ code: "42501" });
      expect(
        await inOrg(
          orgId,
          sql`update core.workspace_roles set name = 'Mine', name_key = 'mine', archived_at = now()
               where org_id = ${orgId} and id = ${reviewer} returning id`,
          as,
        ),
      ).toEqual([]);
      expect(
        await inOrg(
          orgId,
          sql`delete from core.permission_defaults where org_id = ${orgId} returning permission`,
          as,
        ),
      ).toEqual([]);
      expect(
        await failure(
          inOrg(
            orgId,
            sql`insert into core.permission_defaults (org_id, permission) values (${orgId}, 'projects.other')`,
            as,
          ),
        ),
      ).toMatchObject({ code: "42501" });
    });

    it("lets a member read the roles and their permissions", async () => {
      const rows = await inOrg<{ count: string }>(
        orgId,
        sql`select count(*) from core.workspace_role_permissions where org_id = ${orgId}`,
        { userId: member },
      );
      expect(Number(rows[0]?.count)).toBeGreaterThan(0);
    });

    it("lets an owner, an admin and core write role permissions", async () => {
      for (const as of [
        { userId: owner },
        { userId: admin },
        "whole",
      ] as const) {
        expect(await writes(as).insert()).toHaveLength(1);
      }
      expect(await writes({ userId: admin }).delete()).toHaveLength(3);
      expect(await heldCount()).toBe(0);
    });
  });

  describe("the access history", () => {
    it("can be added to, but neither changed nor removed, even by an owner", async () => {
      const owner = await addUser("Owner");
      const orgId = await newOrganization(owner);
      for (const as of [{ userId: owner }, "whole"] as const) {
        expect(
          await inOrg(
            orgId,
            sql`update core.access_history set change = '{"action":"none"}' where org_id = ${orgId} returning id`,
            as,
          ),
        ).toEqual([]);
        expect(
          await inOrg(
            orgId,
            sql`delete from core.access_history where org_id = ${orgId} returning id`,
            as,
          ),
        ).toEqual([]);
      }
      const [row] = await inOrg<{ count: string }>(
        orgId,
        sql`select count(*) from core.access_history where org_id = ${orgId}`,
      );
      expect(Number(row?.count)).toBeGreaterThan(0);
    });
  });

  describe("across organizations", () => {
    it("never gives a role of one organization to a member of another", async () => {
      const ownerA = await addUser("Owner A");
      const ownerB = await addUser("Owner B");
      const orgA = await newOrganization(ownerA);
      const orgB = await newOrganization(ownerB);
      const roleOfA = await roleId(orgA, "manager");
      const workspaceOfB = await mainWorkspace(orgB);
      const memberOfB = await addUser("Member B");
      await join(orgB, memberOfB, "member");

      expect(
        await failure(
          inOrg(
            orgB,
            sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
                values (${orgB}, ${workspaceOfB}, ${memberOfB}, ${roleOfA})`,
          ),
        ),
      ).toMatchObject({ constraint: "workspace_members_role_fk" });
      expect(
        await failure(
          inOrg(
            orgB,
            sql`update core.workspace_members set role_id = ${roleOfA}
                 where org_id = ${orgB} and user_id = ${ownerB}`,
          ),
        ),
      ).toMatchObject({ constraint: "workspace_members_role_fk" });
      expect(
        await failure(
          inOrg(
            orgB,
            sql`insert into core.workspace_role_permissions (org_id, role_id, permission)
                values (${orgB}, ${roleOfA}, ${MANAGE_MEMBERS})`,
          ),
        ),
      ).toMatchObject({ constraint: "workspace_role_permissions_role_fk" });
    });

    it("hides another organization's role permissions and applied defaults", async () => {
      const ownerB = await addUser("Owner B");
      const orgA = await newOrganization(
        await addUser("Owner A"),
        declaredPermissions([{ permissions: PROJECTS }]),
      );
      const orgB = await newOrganization(ownerB);
      for (const as of ["whole", { userId: ownerB }] as const) {
        const [seen] = await inOrg<Record<string, string>>(
          orgB,
          sql`select (select count(*) from core.workspace_role_permissions where org_id = ${orgA}) as grants,
                     (select count(*) from core.permission_defaults where org_id = ${orgA}) as defaults`,
          as,
        );
        expect(seen).toEqual({ grants: "0", defaults: "0" });
      }
      // B still sees its own.
      expect((await grantsOf(orgB)).manager).toEqual([MANAGE_MEMBERS]);
    });

    it("refuses role permissions written for another organization", async () => {
      const orgA = await newOrganization(await addUser("Owner A"));
      const orgB = await newOrganization(await addUser("Owner B"));
      const roleOfA = await roleId(orgA, "reviewer");
      expect(
        await failure(
          inOrg(
            orgB,
            sql`insert into core.workspace_role_permissions (org_id, role_id, permission)
                values (${orgA}, ${roleOfA}, ${MANAGE_MEMBERS})`,
          ),
        ),
      ).toMatchObject({ code: "42501" });
    });

    it("shows nothing outside a transaction that sets the organization", async () => {
      await newOrganization(await addUser("Owner"));
      const { rows } = await db().execute<{ grants: string; defaults: string }>(
        sql`select (select count(*) from core.workspace_role_permissions) as grants,
                   (select count(*) from core.permission_defaults) as defaults`,
      );
      expect(rows).toEqual([{ grants: "0", defaults: "0" }]);
    });
  });

  describe("archiving a role", () => {
    let orgId: string;
    let owner: string;
    let member: string;

    beforeAll(async () => {
      owner = await addUser("Owner");
      member = await addUser("Member");
      orgId = await newOrganization(owner);
      await join(orgId, member, "member");
    });

    /** Gives `userId` a role in workspace 0, as core. */
    const give = async (userId: string, key: string) => {
      const role = await roleId(orgId, key);
      const main = await mainWorkspace(orgId);
      await inOrg(
        orgId,
        sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
            values (${orgId}, ${main}, ${userId}, ${role})
            on conflict (org_id, workspace_id, user_id) do update set role_id = excluded.role_id`,
      );
    };

    const archivedAt = async (key: string) => {
      const [row] = await inOrg<{ archived_at: Date | null }>(
        orgId,
        sql`select archived_at from core.workspace_roles where org_id = ${orgId} and key = ${key}`,
      );
      return row?.archived_at ?? null;
    };

    it("is refused while someone holds the role", async () => {
      await give(member, "reviewer");
      const reviewer = await roleId(orgId, "reviewer");
      await expect(
        archiveWorkspaceRole(db(), orgId, owner, reviewer),
      ).rejects.toMatchObject({ code: "error.workspace_role.in_use" });
      expect(
        await failure(
          inOrg(
            orgId,
            sql`update core.workspace_roles set archived_at = now() where org_id = ${orgId} and id = ${reviewer}`,
          ),
        ),
      ).toMatchObject({ constraint: "workspace_roles_in_use" });
      expect(await archivedAt("reviewer")).toBeNull();
    });

    it("is refused for the contributor role, which core gives new members", async () => {
      const contributor = await roleId(orgId, "contributor");
      await expect(
        archiveWorkspaceRole(db(), orgId, owner, contributor),
      ).rejects.toMatchObject({ code: "error.workspace_role.required" });
      expect(await archivedAt("contributor")).toBeNull();
    });

    it("is refused for a member", async () => {
      const manager = await roleId(orgId, "manager");
      await expect(
        archiveWorkspaceRole(db(), orgId, member, manager),
      ).rejects.toMatchObject({ code: "error.permission.denied" });
    });

    it("never lets an archive and a new holder of the same role both happen", async () => {
      const main = await mainWorkspace(orgId);
      for (let round = 0; round < 10; round++) {
        const person = await addUser(`Person ${round}`);
        await join(orgId, person, "member");
        const [role] = await inOrg<{ id: string }>(
          orgId,
          sql`insert into core.workspace_roles (org_id, name, name_key, position)
              values (${orgId}, ${`Race ${round}`}, ${`race ${round}`}, ${100 + round}) returning id`,
        );
        const id = role?.id ?? "";
        const [archived, given] = await Promise.allSettled([
          archiveWorkspaceRole(db(), orgId, owner, id),
          inOrg(
            orgId,
            sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
                values (${orgId}, ${main}, ${person}, ${id})`,
          ),
        ]);
        // Exactly one wins; the other is refused, never by a deadlock.
        expect(
          [archived, given].filter((r) => r.status === "fulfilled"),
        ).toHaveLength(1);
        const refusal =
          archived.status === "rejected"
            ? (archived.reason as { code?: string }).code
            : given.status === "rejected"
              ? failureOf(given.reason).constraint
              : undefined;
        expect([
          "error.workspace_role.in_use",
          "workspace_members_role_open",
        ]).toContain(refusal);
      }
    });

    it("works once nobody holds the role, is recorded, and the role can then be given to no one", async () => {
      await give(member, "contributor");
      const reviewer = await roleId(orgId, "reviewer");
      await archiveWorkspaceRole(db(), orgId, owner, reviewer);
      // A second time changes nothing.
      await archiveWorkspaceRole(db(), orgId, owner, reviewer);
      expect(await archivedAt("reviewer")).not.toBeNull();

      const history = await inOrg<{
        actor_id: string;
        change: Record<string, unknown>;
      }>(
        orgId,
        sql`select actor_id, change from core.access_history
             where org_id = ${orgId} and subject_id = ${reviewer}`,
      );
      expect(history).toEqual([
        { actor_id: owner, change: { action: "role.archived" } },
      ]);
      expect(await failure(give(member, "reviewer"))).toMatchObject({
        constraint: "workspace_members_role_open",
      });
    });
  });
});
