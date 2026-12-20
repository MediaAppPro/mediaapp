// The tables of teams (#103, step 1): `core.team`, `core.team_member` and
// `core.team_workspace`, with their Row-Level Security and the database
// rules on archived teams and roles. Nothing reads them yet; the routes and
// the workspace access through a team come in later steps.
import { randomUUID } from "node:crypto";
import {
  createOrganization,
  createWorkspace,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import { type TestDatabase, createTestDatabase } from "./testing.ts";

/** The constraint a rejected query broke, or its error code, looking through wrappers. */
function failureOf(error: unknown): string {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const { constraint, code, cause } = current as {
      constraint?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (typeof constraint === "string") return constraint;
    if (typeof code === "string") return code;
    current = cause;
  }
  return String(error);
}

describe("team tables", () => {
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

  const refusal = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      return failureOf(error);
    }
    throw new Error("Expected the query to be refused.");
  };

  interface Organization {
    orgId: string;
    owner: string;
    member: string;
    /** Workspace 0, which every member belongs to. */
    main: string;
    /** A second workspace that `member` does not belong to. */
    desk: string;
    roles: Record<"manager" | "contributor" | "reviewer", string>;
  }

  /** An organization with an owner, a member, workspace 0 and a second workspace. */
  const newOrganization = async (): Promise<Organization> => {
    slugs += 1;
    const owner = await addUser("Owner");
    const member = await addUser("Member");
    const orgId = await createOrganization(db(), true, owner, {
      name: `Organization ${slugs}`,
      slug: `teams-${slugs}`,
    });
    await inOrg(
      orgId,
      sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${member}, 'member')`,
    );
    const [main] = await inOrg<{ id: string }>(
      orgId,
      sql`select id from core.workspaces where org_id = ${orgId} and number = 0`,
    );
    await inOrg(
      orgId,
      sql`insert into core.workspace_members (org_id, workspace_id, user_id, role_id)
          select ${orgId}, ${main?.id}, ${member}, id from core.workspace_roles
           where org_id = ${orgId} and key = 'contributor'`,
    );
    const desk = await createWorkspace(db(), orgId, "Desk");
    const roleRows = await inOrg<{ key: string; id: string }>(
      orgId,
      sql`select key, id from core.workspace_roles where org_id = ${orgId}`,
    );
    const roles = Object.fromEntries(
      roleRows.map(({ key, id }) => [key, id]),
    ) as Organization["roles"];
    return { orgId, owner, member, main: main?.id ?? "", desk: desk.id, roles };
  };

  /** A team written as core writes it, acting for the whole organization. */
  const addTeam = async (
    orgId: string,
    name: string,
    archived = false,
  ): Promise<string> => {
    const [row] = await inOrg<{ id: string }>(
      orgId,
      sql`insert into core.team (org_id, name, name_key, archived_at)
          values (${orgId}, ${name}, ${name.toLowerCase()}, ${archived ? sql`now()` : null})
          returning id`,
    );
    return row?.id ?? "";
  };

  const addTeamMember = (
    orgId: string,
    teamId: string,
    userId: string,
    isLead = false,
  ) =>
    inOrg(
      orgId,
      sql`insert into core.team_member (org_id, team_id, user_id, is_lead)
          values (${orgId}, ${teamId}, ${userId}, ${isLead})`,
    );

  const addTeamWorkspace = (
    orgId: string,
    teamId: string,
    workspaceId: string,
    roleId: string,
    as: { userId: string } | "whole" = "whole",
  ) =>
    inOrg(
      orgId,
      sql`insert into core.team_workspace (org_id, team_id, workspace_id, role_id)
          values (${orgId}, ${teamId}, ${workspaceId}, ${roleId})`,
      as,
    );

  const archiveRole = (orgId: string, roleId: string) =>
    inOrg(
      orgId,
      sql`update core.workspace_roles set archived_at = now()
           where org_id = ${orgId} and id = ${roleId}`,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
  });

  afterAll(async () => {
    await database.drop();
  });

  describe("teams and their members", () => {
    it("shows every team and its members to every member, and nothing to another organization", async () => {
      const org = await newOrganization();
      const other = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamMember(org.orgId, teamId, org.owner, true);

      const teams = (as: { userId: string } | "org-only", orgId: string) =>
        inOrg<{ name: string; members: number }>(
          orgId,
          sql`select t.name,
                     (select count(*) from core.team_member m
                       where m.org_id = t.org_id and m.team_id = t.id)::int as members
                from core.team t`,
          as,
        );

      expect(await teams({ userId: org.member }, org.orgId)).toEqual([
        { name: "Editors", members: 1 },
      ]);
      expect(await teams({ userId: other.owner }, other.orgId)).toEqual([]);
      const leads = await inOrg<{ user_id: string; is_lead: boolean }>(
        org.orgId,
        sql`select user_id, is_lead from core.team_member`,
        { userId: org.member },
      );
      expect(leads).toEqual([{ user_id: org.owner, is_lead: true }]);
    });

    it("sees no team without an organization", async () => {
      const org = await newOrganization();
      await addTeam(org.orgId, "Editors");
      const rows = await db().transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.user_id', ${org.owner}, true)`,
        );
        return (
          await tx.execute(
            sql`select (select count(*) from core.team)::int as teams,
                       (select count(*) from core.team_member)::int as members,
                       (select count(*) from core.team_workspace)::int as workspaces`,
          )
        ).rows;
      });
      expect(rows).toEqual([{ teams: 0, members: 0, workspaces: 0 }]);
    });

    it("lets only owners, admins and core write a team", async () => {
      const org = await newOrganization();
      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`insert into core.team (org_id, name, name_key) values (${org.orgId}, 'Mine', 'mine')`,
            { userId: org.member },
          ),
        ),
      ).toBe("42501");
      await inOrg(
        org.orgId,
        sql`insert into core.team (org_id, name, name_key) values (${org.orgId}, 'Desk', 'desk')`,
        { userId: org.owner },
      );
      const renamed = await inOrg(
        org.orgId,
        sql`update core.team set name = 'Changed' where org_id = ${org.orgId} returning id`,
        { userId: org.member },
      );
      expect(renamed).toEqual([]);
      const names = await inOrg<{ name: string }>(
        org.orgId,
        sql`select name from core.team`,
      );
      expect(names).toEqual([{ name: "Desk" }]);
    });

    it("refuses a second team with the same name key, archived or not", async () => {
      const org = await newOrganization();
      await addTeam(org.orgId, "Editors", true);
      expect(await refusal(addTeam(org.orgId, "EDITORS"))).toBe(
        "team_name_unique",
      );
    });

    it("keeps names and descriptions within their bounds", async () => {
      const org = await newOrganization();
      expect(await refusal(addTeam(org.orgId, ""))).toBe("team_name_length");
      expect(await refusal(addTeam(org.orgId, "x".repeat(101)))).toBe(
        "team_name_length",
      );
      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`insert into core.team (org_id, name, name_key, description)
                values (${org.orgId}, 'Long', 'long', ${"x".repeat(1001)})`,
          ),
        ),
      ).toBe("team_description_length");
    });

    it("takes only members of the organization, and drops a person who leaves it", async () => {
      const org = await newOrganization();
      const stranger = await addUser("Stranger");
      const teamId = await addTeam(org.orgId, "Editors");
      expect(await refusal(addTeamMember(org.orgId, teamId, stranger))).toBe(
        "team_member_membership_fk",
      );

      await addTeamMember(org.orgId, teamId, org.member);
      await inOrg(
        org.orgId,
        sql`delete from core.membership where org_id = ${org.orgId} and user_id = ${org.member}`,
      );
      const left = await inOrg(
        org.orgId,
        sql`select user_id from core.team_member where team_id = ${teamId}`,
      );
      expect(left).toEqual([]);
    });

    it("never puts a team of one organization into another", async () => {
      const org = await newOrganization();
      const other = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      expect(
        await refusal(addTeamMember(other.orgId, teamId, other.owner)),
      ).toBe("team_member_team_fk");
      expect(
        await refusal(
          addTeamWorkspace(
            other.orgId,
            teamId,
            other.main,
            other.roles.reviewer,
          ),
        ),
      ).toBe("team_workspace_team_fk");
    });
  });

  describe("who may change a team's members", () => {
    /** Another member of the organization, in no team. */
    const addOrgMember = async (orgId: string, name: string) => {
      const userId = await addUser(name);
      await inOrg(
        orgId,
        sql`insert into core.membership (org_id, user_id, role) values (${orgId}, ${userId}, 'member')`,
      );
      return userId;
    };

    const membersOf = (orgId: string, teamId: string) =>
      inOrg<{ user_id: string; is_lead: boolean }>(
        orgId,
        sql`select user_id, is_lead from core.team_member
             where team_id = ${teamId} order by is_lead desc, user_id`,
      );

    const as = (userId: string) => ({ userId });

    it("lets a plain member add nobody, themselves included", async () => {
      const org = await newOrganization();
      const other = await addOrgMember(org.orgId, "Other");
      const teamId = await addTeam(org.orgId, "Editors");
      for (const userId of [org.member, other]) {
        expect(
          await refusal(
            inOrg(
              org.orgId,
              sql`insert into core.team_member (org_id, team_id, user_id)
                  values (${org.orgId}, ${teamId}, ${userId})`,
              as(org.member),
            ),
          ),
        ).toBe("42501");
      }
      expect(await membersOf(org.orgId, teamId)).toEqual([]);
    });

    it("lets a lead add and remove ordinary members of their own team only", async () => {
      const org = await newOrganization();
      const other = await addOrgMember(org.orgId, "Other");
      const teamId = await addTeam(org.orgId, "Editors");
      const elsewhere = await addTeam(org.orgId, "Social");
      await addTeamMember(org.orgId, teamId, org.member, true);

      await inOrg(
        org.orgId,
        sql`insert into core.team_member (org_id, team_id, user_id)
            values (${org.orgId}, ${teamId}, ${other})`,
        as(org.member),
      );
      expect(await membersOf(org.orgId, teamId)).toHaveLength(2);
      await inOrg(
        org.orgId,
        sql`delete from core.team_member where team_id = ${teamId} and user_id = ${other}`,
        as(org.member),
      );
      expect(await membersOf(org.orgId, teamId)).toEqual([
        { user_id: org.member, is_lead: true },
      ]);

      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`insert into core.team_member (org_id, team_id, user_id)
                values (${org.orgId}, ${elsewhere}, ${other})`,
            as(org.member),
          ),
        ),
      ).toBe("42501");
      await addTeamMember(org.orgId, elsewhere, other);
      const removed = await inOrg(
        org.orgId,
        sql`delete from core.team_member where team_id = ${elsewhere} returning user_id`,
        as(org.member),
      );
      expect(removed).toEqual([]);
    });

    it("lets a lead set no lead flag, their own included", async () => {
      const org = await newOrganization();
      const other = await addOrgMember(org.orgId, "Other");
      const second = await addOrgMember(org.orgId, "Second lead");
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamMember(org.orgId, teamId, org.member, true);
      await addTeamMember(org.orgId, teamId, other);
      await addTeamMember(org.orgId, teamId, second, true);

      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`update core.team_member set is_lead = true
                 where team_id = ${teamId} and user_id = ${other}`,
            as(org.member),
          ),
        ),
      ).toBe("42501");
      const third = await addOrgMember(org.orgId, "Third");
      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`insert into core.team_member (org_id, team_id, user_id, is_lead)
                values (${org.orgId}, ${teamId}, ${third}, true)`,
            as(org.member),
          ),
        ),
      ).toBe("42501");
      // A lead's row is out of a lead's reach: their own and another lead's.
      for (const userId of [org.member, second]) {
        const changed = await inOrg(
          org.orgId,
          sql`update core.team_member set is_lead = false
               where team_id = ${teamId} and user_id = ${userId} returning user_id`,
          as(org.member),
        );
        expect(changed).toEqual([]);
      }
      const removedLead = await inOrg(
        org.orgId,
        sql`delete from core.team_member
             where team_id = ${teamId} and user_id = ${second} returning user_id`,
        as(org.member),
      );
      expect(removedLead).toEqual([]);
      expect(await membersOf(org.orgId, teamId)).toHaveLength(3);
    });

    it("lets no lead or plain member remove themselves; an owner removes a lead and themselves", async () => {
      const org = await newOrganization();
      const other = await addOrgMember(org.orgId, "Other");
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamMember(org.orgId, teamId, org.member, true);
      await addTeamMember(org.orgId, teamId, other);
      await addTeamMember(org.orgId, teamId, org.owner);
      for (const userId of [org.member, other]) {
        const removed = await inOrg(
          org.orgId,
          sql`delete from core.team_member
               where team_id = ${teamId} and user_id = ${userId} returning user_id`,
          as(userId),
        );
        expect(removed).toEqual([]);
      }
      expect(await membersOf(org.orgId, teamId)).toHaveLength(3);
      await inOrg(
        org.orgId,
        sql`delete from core.team_member
             where team_id = ${teamId} and user_id in (${org.member}, ${other})`,
        as(org.owner),
      );
      expect(await membersOf(org.orgId, teamId)).toEqual([
        { user_id: org.owner, is_lead: false },
      ]);
      // An owner manages every team, their own membership included.
      await inOrg(
        org.orgId,
        sql`delete from core.team_member where team_id = ${teamId} and user_id = ${org.owner}`,
        as(org.owner),
      );
      expect(await membersOf(org.orgId, teamId)).toEqual([]);
    });

    it("lets an owner add, remove and set lead flags on any team", async () => {
      const org = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      await inOrg(
        org.orgId,
        sql`insert into core.team_member (org_id, team_id, user_id, is_lead)
            values (${org.orgId}, ${teamId}, ${org.member}, true)`,
        as(org.owner),
      );
      await inOrg(
        org.orgId,
        sql`update core.team_member set is_lead = false
             where team_id = ${teamId} and user_id = ${org.member}`,
        as(org.owner),
      );
      expect(await membersOf(org.orgId, teamId)).toEqual([
        { user_id: org.member, is_lead: false },
      ]);
      await inOrg(
        org.orgId,
        sql`delete from core.team_member where team_id = ${teamId}`,
        as(org.owner),
      );
      expect(await membersOf(org.orgId, teamId)).toEqual([]);
    });
  });

  describe("teams in workspaces", () => {
    it("shows a team's workspace only to those who can open that workspace", async () => {
      const org = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamWorkspace(
        org.orgId,
        teamId,
        org.main,
        org.roles.contributor,
      );
      await addTeamWorkspace(org.orgId, teamId, org.desk, org.roles.reviewer);

      const seen = (as: { userId: string }) =>
        inOrg<{ workspace_id: string }>(
          org.orgId,
          sql`select workspace_id from core.team_workspace order by added_at, workspace_id`,
          as,
        );
      expect(
        (await seen({ userId: org.member })).map((row) => row.workspace_id),
      ).toEqual([org.main]);
      expect(
        (await seen({ userId: org.owner }))
          .map((row) => row.workspace_id)
          .sort(),
      ).toEqual([org.main, org.desk].sort());
    });

    it("lets a member write only in a workspace they manage", async () => {
      const org = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      // A contributor in workspace 0 may open it but not manage it (#103).
      for (const workspace of [org.desk, org.main]) {
        expect(
          await refusal(
            addTeamWorkspace(org.orgId, teamId, workspace, org.roles.reviewer, {
              userId: org.member,
            }),
          ),
        ).toBe("42501");
      }
      await inOrg(
        org.orgId,
        sql`update core.workspace_members set role_id = ${org.roles.manager}
             where workspace_id = ${org.main} and user_id = ${org.member}`,
      );
      expect(
        await refusal(
          addTeamWorkspace(org.orgId, teamId, org.desk, org.roles.reviewer, {
            userId: org.member,
          }),
        ),
      ).toBe("42501");
      await addTeamWorkspace(org.orgId, teamId, org.main, org.roles.reviewer, {
        userId: org.member,
      });
    });

    it("holds one role per team and workspace", async () => {
      const org = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamWorkspace(org.orgId, teamId, org.main, org.roles.reviewer);
      expect(
        await refusal(
          addTeamWorkspace(org.orgId, teamId, org.main, org.roles.manager),
        ),
      ).toBe("team_workspace_org_id_team_id_workspace_id_pk");
    });

    it("never gives an archived team a workspace, moves it to another, or gives it a new role there", async () => {
      const org = await newOrganization();
      const archived = await addTeam(org.orgId, "Old", true);
      expect(
        await refusal(
          addTeamWorkspace(org.orgId, archived, org.main, org.roles.reviewer),
        ),
      ).toBe("team_workspace_team_open");

      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamWorkspace(org.orgId, teamId, org.main, org.roles.reviewer);
      await inOrg(
        org.orgId,
        sql`update core.team set archived_at = now() where id = ${teamId}`,
      );
      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`update core.team_workspace set role_id = ${org.roles.manager}
                 where team_id = ${teamId}`,
          ),
        ),
      ).toBe("team_workspace_team_open");
      expect(
        await refusal(
          inOrg(
            org.orgId,
            sql`update core.team_workspace set workspace_id = ${org.desk}
                 where team_id = ${teamId}`,
          ),
        ),
      ).toBe("team_workspace_team_open");
      const kept = await inOrg(
        org.orgId,
        sql`select workspace_id from core.team_workspace where team_id = ${teamId}`,
      );
      expect(kept).toEqual([{ workspace_id: org.main }]);
    });

    it("never gives a team an archived role", async () => {
      const org = await newOrganization();
      const [role] = await inOrg<{ id: string }>(
        org.orgId,
        sql`insert into core.workspace_roles (org_id, name, name_key, archived_at)
            values (${org.orgId}, 'Retired', 'retired', now()) returning id`,
      );
      const teamId = await addTeam(org.orgId, "Editors");
      expect(
        await refusal(
          addTeamWorkspace(org.orgId, teamId, org.main, role?.id ?? ""),
        ),
      ).toBe("team_workspace_role_open");
    });

    it("refuses to archive a role any team holds, archived or empty, and allows it once none does", async () => {
      const org = await newOrganization();
      const [role] = await inOrg<{ id: string }>(
        org.orgId,
        sql`insert into core.workspace_roles (org_id, name, name_key)
            values (${org.orgId}, 'Desk editor', 'desk editor') returning id`,
      );
      const roleId = role?.id ?? "";
      // A team with no members holds it.
      const empty = await addTeam(org.orgId, "Empty");
      await addTeamWorkspace(org.orgId, empty, org.desk, roleId);
      expect(await refusal(archiveRole(org.orgId, roleId))).toBe(
        "workspace_roles_in_use",
      );

      // Archived, the team still holds it, so a restore brings it back.
      await inOrg(
        org.orgId,
        sql`update core.team set archived_at = now() where id = ${empty}`,
      );
      expect(await refusal(archiveRole(org.orgId, roleId))).toBe(
        "workspace_roles_in_use",
      );

      await inOrg(
        org.orgId,
        sql`delete from core.team_workspace where team_id = ${empty}`,
      );
      await archiveRole(org.orgId, roleId);
      const [archived] = await inOrg<{ archived: boolean }>(
        org.orgId,
        sql`select archived_at is not null as archived from core.workspace_roles where id = ${roleId}`,
      );
      expect(archived).toEqual({ archived: true });
    });

    it("still refuses to archive a role a person holds directly, and the contributor role", async () => {
      const org = await newOrganization();
      expect(await refusal(archiveRole(org.orgId, org.roles.contributor))).toBe(
        "workspace_roles_contributor_kept",
      );
      await inOrg(
        org.orgId,
        sql`update core.workspace_members set role_id = ${org.roles.reviewer}
             where org_id = ${org.orgId} and user_id = ${org.member}`,
      );
      expect(await refusal(archiveRole(org.orgId, org.roles.reviewer))).toBe(
        "workspace_roles_in_use",
      );
    });

    it("keeps a team's workspaces when the team's workspace is archived", async () => {
      const org = await newOrganization();
      const teamId = await addTeam(org.orgId, "Editors");
      await addTeamWorkspace(org.orgId, teamId, org.desk, org.roles.reviewer);
      await inOrg(
        org.orgId,
        sql`update core.workspaces set archived_at = now() where id = ${org.desk}`,
      );
      const rows = await inOrg(
        org.orgId,
        sql`select workspace_id from core.team_workspace where team_id = ${teamId}`,
      );
      expect(rows).toEqual([{ workspace_id: org.desk }]);
    });
  });
});
