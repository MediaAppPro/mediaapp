// Items' home workspace (#105, PR 7): a new item gets the request's
// workspace, or workspace 0 when the request names none; a response names
// the home workspace only to someone who can open it; only owners and admins
// move an item; history never shows a workspace the viewer cannot open; and
// the item policies keep one organization's items from another. Also the
// read-only view of items, which hides the same things (#172).
import { randomUUID } from "node:crypto";
import {
  type Cache,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { WORKSPACE_HEADER } from "@mediaapp/shared";
import { type SQL, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const PASSWORD = "correct horse battery";
const BASE = "/api/organizations/current";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

describe("item home workspace", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let orgA: string;
  let orgB: string;
  let owner: string;
  let admin: string;
  /** In workspace 0 only. */
  let stay: string;
  /** In Studio only. */
  let away: string;
  const ids: Record<string, string> = {};
  /** Workspace ids of Alpha by name: Main (0), Studio (1), Old (2, archived). */
  const workspaces: Record<string, string> = {};

  const db = () => database.client.db;

  const call = (
    method: Method,
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
    workspace?: string,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        origin: TEST_ORIGIN,
        cookie,
        ...(workspace ? { [WORKSPACE_HEADER]: workspace } : {}),
      },
      ...(payload === undefined ? {} : { payload }),
    });

  const userIdOf = async (cookie: string) => {
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie },
    });
    return response.json().user.id as string;
  };

  const invite = async (
    email: string,
    name: string,
    role: "admin" | "member" = "member",
  ) => {
    const created = await call("POST", `${BASE}/invitations`, owner, {
      email,
      role,
    });
    expect(created.statusCode).toBe(201);
    const link = new URLSearchParams(
      new URL(created.json().link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: { origin: TEST_ORIGIN },
      payload: {
        org: link.get("org"),
        token: link.get("token"),
        name,
        password: PASSWORD,
      },
    });
    expect(joined.statusCode).toBe(201);
    const cookie = cookiesFrom(joined.headers["set-cookie"]);
    ids[name] = await userIdOf(cookie);
    return cookie;
  };

  const createItem = async (
    cookie: string,
    title: string,
    workspace?: string,
  ) => {
    const response = await call(
      "POST",
      "/api/items",
      cookie,
      { title },
      workspace,
    );
    expect(response.statusCode).toBe(201);
    return response.json() as { id: string } & Record<string, unknown>;
  };

  const homeOf = async (itemId: string) => {
    const [row] = await withOrgContext(db(), orgA, async (tx) => {
      await tx.execute(sql`select set_config('app.whole_org', 'on', true)`);
      return (
        await tx.execute<{ workspace_id: string }>(
          sql`select workspace_id from core.items where id = ${itemId}`,
        )
      ).rows;
    });
    return row?.workspace_id;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(db(), true);
    app = buildTestApp(database.client, cache, { multiTenant: true });

    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: TEST_ORIGIN },
      payload: {
        token: await openSetup(db()),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    expect(setup.statusCode).toBe(201);
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgA = setup.json().orgId;
    ids["Owner"] = setup.json().userId;

    // With one workspace, everyone joins workspace 0.
    admin = await invite("admin@example.com", "Admin", "admin");
    stay = await invite("stay@example.com", "Stay");
    away = await invite("away@example.com", "Away");

    const listed = await call("GET", `${BASE}/workspaces`, owner);
    workspaces["Main"] = listed.json().workspaces[0].id;
    for (const name of ["Studio", "Old"]) {
      const created = await call("POST", `${BASE}/workspaces`, owner, {
        name,
      });
      expect(created.statusCode).toBe(201);
      workspaces[name] = created.json().id;
    }
    const roles = await call("GET", `${BASE}/workspace-roles`, owner);
    const contributor = (
      roles.json().roles as { id: string; key: string }[]
    ).find((role) => role.key === "contributor")?.id;
    // Away moves from workspace 0 to Studio.
    expect(
      (
        await call("POST", `${BASE}/workspaces/1/members`, owner, {
          userId: ids["Away"],
          roleId: contributor,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call(
          "DELETE",
          `${BASE}/workspaces/0/members/${ids["Away"]}`,
          owner,
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (await call("PATCH", `${BASE}/workspaces/2`, owner, { archived: true }))
        .statusCode,
    ).toBe(200);

    const second = await call("POST", "/api/organizations", owner, {
      name: "Beta",
      slug: "beta",
    });
    expect(second.statusCode).toBe(201);
    orgB = second.json().orgId;
    // Back to Alpha for the owner's requests.
    const back = await call("POST", "/api/session/organization", owner, {
      orgId: orgA,
    });
    expect(back.statusCode).toBe(204);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    cache?.disconnect();
    await database?.drop();
  });

  it("gives a new item the workspace its request names", async () => {
    const item = await createItem(away, "First cut", workspaces["Studio"]);
    expect(await homeOf(item.id)).toBe(workspaces["Studio"]);
    expect(item).toMatchObject({
      homeWorkspace: { number: 1, key: null, name: "Studio" },
      homeWorkspaceHidden: false,
    });
  });

  it("gives a new item workspace 0 when the request names no workspace", async () => {
    const item = await createItem(owner, "No header");
    expect(await homeOf(item.id)).toBe(workspaces["Main"]);
    expect(item).toMatchObject({
      homeWorkspace: { number: 0, key: "default", name: null },
      homeWorkspaceHidden: false,
    });

    // Also for a member who belongs to no workspace there: the item still
    // needs a home, and they are not told which.
    const elsewhere = await createItem(away, "From nowhere");
    expect(await homeOf(elsewhere.id)).toBe(workspaces["Main"]);
    expect(elsewhere).toMatchObject({
      homeWorkspace: null,
      homeWorkspaceHidden: true,
    });
  });

  it("refuses a workspace header the member cannot open, on item routes too", async () => {
    const response = await call(
      "POST",
      "/api/items",
      stay,
      { title: "Sneaky" },
      workspaces["Studio"],
    );
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      code: "error.workspace.unavailable",
      params: {},
    });

    // An admin may open an archived workspace, but no new item lives there.
    const archived = await call(
      "POST",
      "/api/items",
      admin,
      { title: "Too late" },
      workspaces["Old"],
    );
    expect(archived.statusCode).toBe(409);
    expect(archived.json().code).toBe("error.workspace.archived");
  });

  it("names the home workspace only to those who can open it", async () => {
    const item = await createItem(away, "Behind a door", workspaces["Studio"]);

    // Stay is not in Studio: the item is there, but its home is not named,
    // by name, number or id, in any response.
    const read = await call("GET", `/api/items/${item.id}`, stay);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      id: item.id,
      title: "Behind a door",
      homeWorkspace: null,
      homeWorkspaceHidden: true,
    });
    const listed = await call("GET", "/api/items?limit=100", stay);
    const entry = (listed.json().items as { id: string }[]).find(
      (found) => found.id === item.id,
    );
    expect(entry).toMatchObject({
      homeWorkspace: null,
      homeWorkspaceHidden: true,
    });
    const lineage = await call("GET", `/api/items/${item.id}/lineage`, stay);
    expect(lineage.json().item).toMatchObject({ homeWorkspaceHidden: true });
    for (const body of [read.body, listed.body, lineage.body]) {
      expect(body).not.toContain(workspaces["Studio"]);
      expect(body).not.toContain("Studio");
    }

    // Away is in Studio; the owner and the admin open every workspace.
    for (const cookie of [away, owner, admin]) {
      const seen = await call("GET", `/api/items/${item.id}`, cookie);
      expect(seen.json()).toMatchObject({
        homeWorkspace: { number: 1, key: null, name: "Studio" },
        homeWorkspaceHidden: false,
      });
    }
  });

  it("lets only owners and admins move an item, never into an archived workspace", async () => {
    const item = await createItem(stay, "Wanderer");
    const move = (cookie: string, workspaceId: string | undefined) =>
      call("POST", `/api/items/${item.id}/move`, cookie, { workspaceId });

    for (const cookie of [stay, away]) {
      const refused = await move(cookie, workspaces["Studio"]);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe("error.permission.denied");
    }
    const archived = await move(owner, workspaces["Old"]);
    expect(archived.statusCode).toBe(409);
    expect(archived.json().code).toBe("error.workspace.archived");
    const unknown = await move(owner, randomUUID());
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe("error.workspace.not_found");
    expect(await homeOf(item.id)).toBe(workspaces["Main"]);

    const moved = await move(admin, workspaces["Studio"]);
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({
      homeWorkspace: { number: 1, name: "Studio" },
      version: 2,
    });
    expect(await homeOf(item.id)).toBe(workspaces["Studio"]);
    // Moving it where it already is changes nothing.
    const again = await move(owner, workspaces["Studio"]);
    expect(again.json().version).toBe(2);

    // History describes the move. A side the viewer cannot open is hidden,
    // without its name, number or id; no entry carries a raw workspace id.
    const history = async (cookie: string) => {
      const response = await call(
        "GET",
        `/api/items/${item.id}/history`,
        cookie,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(workspaces["Studio"]);
      expect(response.body).not.toContain(workspaces["Main"]);
      const entries = response.json().entries as {
        changes: Record<string, unknown>;
        move?: unknown;
      }[];
      for (const entry of entries) {
        expect(entry.changes["workspace"]).toBeUndefined();
      }
      return { body: response.body, moves: entries.map((e) => e.move) };
    };
    const seenByOwner = await history(owner);
    expect(seenByOwner.moves).toEqual([
      {
        from: {
          workspace: { number: 0, key: "default", name: null },
          hidden: false,
        },
        to: {
          workspace: { number: 1, key: null, name: "Studio" },
          hidden: false,
        },
      },
      undefined,
    ]);
    const seenByStay = await history(stay);
    expect(seenByStay.moves).toEqual([
      {
        from: {
          workspace: { number: 0, key: "default", name: null },
          hidden: false,
        },
        to: { workspace: null, hidden: true },
      },
      undefined,
    ]);
    expect(seenByStay.body).not.toContain("Studio");
    expect(seenByStay.body).not.toContain('"number":1');

    const trashed = await call("POST", `/api/items/${item.id}/trash`, owner);
    expect(trashed.statusCode).toBe(200);
    const fromTrash = await move(owner, workspaces["Main"]);
    expect(fromTrash.statusCode).toBe(409);
    expect(fromTrash.json().code).toBe("error.item.trashed");
  });

  it("keeps each organization's items to itself", async () => {
    const mine = await createItem(owner, "Alpha only");
    // Read as the owner, who is also Beta's owner, or with no organization.
    const count = async (orgId: string | undefined) => {
      const query = sql`select count(*)::int as n from core.items where id = ${mine.id}`;
      const { rows } =
        orgId === undefined
          ? await db().transaction((tx) => tx.execute<{ n: number }>(query))
          : await withOrgContext(db(), orgId, async (tx) => {
              await tx.execute(
                sql`select set_config('app.user_id', ${ids["Owner"]}, true)`,
              );
              return tx.execute<{ n: number }>(query);
            });
      return rows[0]?.n;
    };
    expect(await count(orgA)).toBe(1);
    // Beta's owner is the same person: the organization decides, and the
    // item's visibility never widens what the organization test allows.
    expect(await count(orgB)).toBe(0);
    expect(await count(undefined)).toBe(0);

    // Through the API, from Beta.
    await call("POST", "/api/session/organization", owner, { orgId: orgB });
    try {
      const read = await call("GET", `/api/items/${mine.id}`, owner);
      expect(read.statusCode).toBe(404);
      const history = await call("GET", `/api/items/${mine.id}/history`, owner);
      expect(history.statusCode).toBe(404);
    } finally {
      await call("POST", "/api/session/organization", owner, { orgId: orgA });
    }
  });

  describe("the items view", () => {
    /** Who reads: a person, by name, or a job of the organization. */
    type Reader = "Owner" | "Admin" | "Stay" | "Away" | "job";
    const readAs = (orgId: string, reader: Reader, query: SQL) =>
      withOrgContext(db(), orgId, async (tx) => {
        await tx.execute(
          reader === "job"
            ? sql`select set_config('app.whole_org', 'on', true)`
            : sql`select set_config('app.user_id', ${ids[reader]}, true)`,
        );
        return (await tx.execute<Record<string, unknown>>(query)).rows;
      });
    /** The view's row of an item, for one reader in one organization. */
    const viewed = async (itemId: string, orgId: string, reader: Reader) =>
      (
        await readAs(
          orgId,
          reader,
          sql`select * from core.items_view where id = ${itemId}`,
        )
      )[0];

    it("has the fields of the record and nothing internal", async () => {
      const made = await call("POST", "/api/items", owner, {
        title: "Viewed",
        description: "Seen through the view",
      });
      const item = made.json();
      const row = await viewed(item.id, orgA, "Owner");
      expect(row).toMatchObject({
        org_id: orgA,
        id: item.id,
        title: "Viewed",
        description: "Seen through the view",
        created_by: ids["Owner"],
        home_workspace_id: workspaces["Main"],
      });
      expect(Object.keys(row ?? {})).toEqual([
        "org_id",
        "id",
        "title",
        "description",
        "type_id",
        "programme_id",
        "season",
        "episode",
        "made_from_id",
        "made_from_kind_id",
        "created_by",
        "created_at",
        "updated_at",
        "home_workspace_id",
      ]);
      const { rows } = await db().execute<{ options: string[] }>(
        sql`select reloptions as options from pg_class where oid = 'core.items_view'::regclass`,
      );
      expect(rows[0]?.options).toEqual(["security_invoker=true"]);
    });

    it("never shows another organization's items", async () => {
      const item = await createItem(owner, "Alpha's, in the view");
      expect(await viewed(item.id, orgA, "Owner")).toBeDefined();
      // The owner of both, a member of Alpha alone, and Beta's own jobs.
      for (const reader of ["Owner", "Stay", "job"] as const) {
        expect(await viewed(item.id, orgB, reader)).toBeUndefined();
        expect(
          await readAs(
            orgB,
            reader,
            sql`select count(*)::int as n from core.items_view`,
          ),
        ).toEqual([{ n: 0 }]);
      }
      // With no organization set, it is empty.
      const { rows } = await db().execute<{ n: number }>(
        sql`select count(*)::int as n from core.items_view`,
      );
      expect(rows[0]?.n).toBe(0);
    });

    it("leaves out an item in the trash until it is restored", async () => {
      const item = await createItem(owner, "In and out");
      await call("POST", `/api/items/${item.id}/trash`, owner);
      for (const reader of ["Owner", "job"] as const) {
        expect(await viewed(item.id, orgA, reader)).toBeUndefined();
      }
      await call("POST", `/api/items/${item.id}/restore`, owner);
      expect(await viewed(item.id, orgA, "Owner")).toBeDefined();
    });

    it("gives the home workspace only to a reader who can open it", async () => {
      const item = await createItem(away, "Studio's", workspaces["Studio"]);
      // Stay sees the item, and not where its home is.
      expect(await viewed(item.id, orgA, "Stay")).toMatchObject({
        title: "Studio's",
        home_workspace_id: null,
      });
      for (const reader of ["Away", "Admin", "Owner", "job"] as const) {
        expect(await viewed(item.id, orgA, reader)).toMatchObject({
          home_workspace_id: workspaces["Studio"],
        });
      }
      // Nor can Stay find the item by asking for that workspace.
      expect(
        await readAs(
          orgA,
          "Stay",
          sql`select id from core.items_view where home_workspace_id = ${workspaces["Studio"]}`,
        ),
      ).toEqual([]);
    });

    it("cannot be written through", async () => {
      const item = await createItem(owner, "Read only");
      for (const statement of [
        sql`update core.items_view set title = 'Changed' where id = ${item.id}`,
        sql`delete from core.items_view where id = ${item.id}`,
      ]) {
        await expect(readAs(orgA, "Owner", statement)).rejects.toMatchObject({
          cause: { code: "42501" },
        });
      }
    });
  });
});
