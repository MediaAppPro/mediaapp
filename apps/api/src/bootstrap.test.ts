// The bootstrap response: enabled modules and the user's permissions (#17;
// module contract, section 15).
import { defineModule, openSetup, type Cache } from "@mediaapp/core/host";
import { ITEM_PERMISSIONS } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
import {
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const URL = "/api/organizations/current/bootstrap";

/** Core's own permissions, always on, listed first (#91, section 4). */
const CORE_OWNER = Object.values(ITEM_PERMISSIONS);
const CORE_MEMBER = [
  ITEM_PERMISSIONS.read,
  ITEM_PERMISSIONS.create,
  ITEM_PERMISSIONS.update,
  ITEM_PERMISSIONS.trash,
];

const notes = defineModule({
  id: "notes",
  permissions: [
    {
      key: "notes.note.read",
      scope: "organization",
      defaultRoles: ["admin", "member"],
    },
    {
      key: "notes.note.delete",
      scope: "organization",
      defaultRoles: ["admin"],
    },
  ],
});
const billing = defineModule({
  id: "billing",
  permissions: [
    {
      key: "billing.invoice.read",
      scope: "organization",
      defaultRoles: ["member"],
    },
  ],
});
/** A module without permissions, enabled. */
const tasks = defineModule({ id: "tasks" });

describe("bootstrap response", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let owner: string;
  let member: string;
  let orgId: string;

  const get = (cookie: string) =>
    app.inject({ method: "GET", url: URL, headers: { cookie } });
  const setEnabled = (moduleId: string, enabled: boolean) =>
    app.inject({
      method: "PUT",
      url: `/api/organizations/current/modules/${moduleId}`,
      headers: { ...ORIGIN, cookie: owner },
      payload: { enabled },
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    app = buildTestApp(database.client, cache, {}, {}, [notes, billing, tasks]);

    const setup = await app.inject({
      method: "POST",
      url: "/api/setup",
      headers: ORIGIN,
      payload: {
        token: await openSetup(database.client.db),
        email: "owner@example.com",
        name: "Owner",
        password: PASSWORD,
        organization: { name: "Alpha", slug: "alpha" },
      },
    });
    owner = cookiesFrom(setup.headers["set-cookie"]);
    orgId = setup.json().orgId;

    const invitation = await app.inject({
      method: "POST",
      url: "/api/organizations/current/invitations",
      headers: { ...ORIGIN, cookie: owner },
      payload: { email: "member@example.com", role: "member" },
    });
    const link = new URLSearchParams(
      new globalThis.URL(invitation.json().link, "http://app").hash.slice(1),
    );
    const joined = await app.inject({
      method: "POST",
      url: "/api/invitations/accept",
      headers: ORIGIN,
      payload: {
        org: link.get("org"),
        token: link.get("token"),
        name: "Member",
        password: PASSWORD,
      },
    });
    member = cookiesFrom(joined.headers["set-cookie"]);
  });

  afterAll(async () => {
    await app.close();
    cache.disconnect();
    await database.drop();
  });

  it("lists no modules and only core's permissions before any module is enabled", async () => {
    const response = await get(owner);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      orgId,
      role: "owner",
      modules: [],
      permissions: CORE_OWNER,
      workspaces: [
        {
          id: expect.any(String),
          number: 0,
          key: "default",
          name: null,
          archived: false,
        },
      ],
      workspace: null,
      manageMembersIn: [0],
      emailSettings: true,
    });
    expect((await get(member)).json()).toMatchObject({
      permissions: CORE_MEMBER,
      manageMembersIn: [],
    });
  });

  it("lists enabled modules in installation order, and their permissions for the role", async () => {
    for (const id of ["tasks", "notes"]) {
      expect((await setEnabled(id, true)).statusCode).toBe(200);
    }
    expect((await get(owner)).json()).toMatchObject({
      role: "owner",
      modules: ["notes", "tasks"],
      permissions: [...CORE_OWNER, "notes.note.read", "notes.note.delete"],
    });
    expect((await get(member)).json()).toMatchObject({
      role: "member",
      modules: ["notes", "tasks"],
      permissions: [...CORE_MEMBER, "notes.note.read"],
    });
  });

  it("drops a disabled module and the permissions it declares", async () => {
    await setEnabled("billing", true);
    expect((await get(member)).json().permissions).toEqual([
      ...CORE_MEMBER,
      "notes.note.read",
      "billing.invoice.read",
    ]);
    await setEnabled("notes", false);
    expect((await get(member)).json()).toMatchObject({
      modules: ["billing", "tasks"],
      permissions: [...CORE_MEMBER, "billing.invoice.read"],
    });
  });

  it("needs a session", async () => {
    const response = await app.inject({ method: "GET", url: URL });
    expect(response.statusCode).toBe(401);
  });
});
