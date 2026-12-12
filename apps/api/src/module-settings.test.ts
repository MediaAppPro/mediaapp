// ctx.settings: per organization and module, validated by the module's
// schema, secrets encrypted and never returned or logged (#38; module
// contract, sections 4 and 5).
import { randomUUID } from "node:crypto";
import {
  type Cache,
  ModuleDefinitionError,
  type RuntimeLogger,
  createModuleContext,
  defineModule,
  openSetup,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { secretSetting } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import * as z from "zod";
import {
  TEST_KEY,
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const API_KEY = "sk-live-0123456789abcdef";

const mailer = defineModule({
  id: "mailer",
  settings: z
    .object({
      sender: z.email().max(254).default("noreply@example.com"),
      retries: z.number().int().min(0).max(10).default(3),
      region: z.enum(["eu", "us"]).optional(),
      apiKey: secretSetting(),
    })
    .refine((s) => s.region !== "us" || s.apiKey !== undefined, {
      path: ["apiKey"],
    }),
});

/** A module without settings. */
const tasks = defineModule({ id: "tasks" });

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

describe("module settings", () => {
  let database: TestDatabase;
  let cache: Cache;
  let app: FastifyInstance;
  let owner: string;
  let member: string;
  let orgId: string;

  const URL = "/api/organizations/current/modules/mailer/settings";
  const get = (cookie = owner) =>
    app.inject({ method: "GET", url: URL, headers: { cookie } });
  const patch = (
    payload: Record<string, unknown>,
    cookie = owner,
    headers: Record<string, string> = ORIGIN,
  ) =>
    app.inject({
      method: "PATCH",
      url: URL,
      headers: { ...headers, cookie },
      payload,
    });

  const ctxFor = (org: string, log: RuntimeLogger = quietLog) =>
    createModuleContext({
      services: { db: database.client.db, cache, encryptionKey: TEST_KEY },
      registry: app.modules,
      moduleId: "mailer",
      orgId: org,
      log,
    });

  const storedRow = async (org: string) => {
    const { rows } = await withOrgContext(database.client.db, org, (tx) =>
      tx.execute<{ values: object; secrets: Record<string, string> }>(
        sql`select "values", secrets from core.module_setting where module_id = 'mailer'`,
      ),
    );
    return rows[0];
  };

  const createOrganization = async (slug: string) => {
    const id = randomUUID();
    await withOrgContext(database.client.db, id, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${id}, ${slug}, ${slug})`,
      ),
    );
    return id;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    app = buildTestApp(database.client, cache, {}, {}, [mailer, tasks]);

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

  it("shows defaults and no secrets before anyone configures the module", async () => {
    // The module is off; it can still be configured.
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      values: { sender: "noreply@example.com", retries: 3 },
      secrets: { apiKey: false },
    });
    expect(await ctxFor(orgId).settings.get()).toEqual({
      sender: "noreply@example.com",
      retries: 3,
    });
  });

  it("is for owners and admins only, from a trusted origin", async () => {
    for (const response of [await get(member), await patch({}, member)]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.permission.denied");
    }
    const foreign = await patch({}, owner, { origin: "http://evil.example" });
    expect(foreign.json().code).toBe("error.request.origin_untrusted");
  });

  it("stores a secret encrypted and never returns it", async () => {
    const response = await patch({
      values: { retries: 5 },
      secrets: { apiKey: API_KEY },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      values: { sender: "noreply@example.com", retries: 5 },
      secrets: { apiKey: true },
    });
    expect(response.body).not.toContain(API_KEY);
    expect((await get()).body).not.toContain(API_KEY);

    const row = await storedRow(orgId);
    expect(row?.values).toEqual({ retries: 5 });
    expect(row?.secrets["apiKey"]).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(API_KEY);

    // The module reads it in plain text.
    expect(await ctxFor(orgId).settings.get()).toEqual({
      sender: "noreply@example.com",
      retries: 5,
      apiKey: API_KEY,
    });
  });

  it("changes only the fields named; null resets a value or removes a secret", async () => {
    await patch({ secrets: { apiKey: API_KEY } });
    expect(
      (await patch({ values: { sender: "desk@example.com" } })).json(),
    ).toEqual({
      values: { sender: "desk@example.com", retries: 5 },
      secrets: { apiKey: true },
    });
    expect(
      (
        await patch({ values: { retries: null }, secrets: { apiKey: null } })
      ).json(),
    ).toEqual({
      values: { sender: "desk@example.com", retries: 3 },
      secrets: { apiKey: false },
    });
  });

  it("reads settings once per ctx", async () => {
    const ctx = ctxFor(orgId);
    const first = await ctx.settings.get<{ sender: string }>();
    await patch({ values: { sender: "later@example.com" } });
    expect((await ctx.settings.get<{ sender: string }>()).sender).toBe(
      first.sender,
    );
    expect(
      (await ctxFor(orgId).settings.get<{ sender: string }>()).sender,
    ).toBe("later@example.com");
  });

  it("refuses values the schema refuses, naming fields and never values", async () => {
    const before = await storedRow(orgId);
    const tooMany = await patch({
      values: { retries: 99 },
      secrets: { apiKey: API_KEY },
    });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json()).toEqual({
      code: "error.request.invalid",
      params: {
        issues: [
          {
            in: "body",
            field: "values.retries",
            code: "too_big",
            maximum: 10,
          },
        ],
      },
    });
    expect(tooMany.body).not.toContain(API_KEY);

    // A rule across fields points at the secret it needs.
    const needsKey = await patch({ values: { region: "us" } });
    expect(needsKey.json().params.issues).toEqual([
      { in: "body", field: "secrets.apiKey", code: "invalid_value" },
    ]);

    const unknown = await patch({
      values: { nope: 1, apiKey: API_KEY },
      secrets: { sender: "x" },
    });
    expect(unknown.json().params.issues).toEqual([
      { in: "body", field: "values.nope", code: "unknown_field" },
      { in: "body", field: "values.apiKey", code: "unknown_field" },
      { in: "body", field: "secrets.sender", code: "unknown_field" },
    ]);
    expect(unknown.body).not.toContain(API_KEY);
    expect(await storedRow(orgId)).toEqual(before);
  });

  it("answers for a module without settings, and for one not installed", async () => {
    const plain = "/api/organizations/current/modules/tasks/settings";
    expect(
      (
        await app.inject({
          method: "GET",
          url: plain,
          headers: { cookie: owner },
        })
      ).json(),
    ).toEqual({ values: {}, secrets: {} });
    const refused = await app.inject({
      method: "PATCH",
      url: plain,
      headers: { ...ORIGIN, cookie: owner },
      payload: { values: { x: 1 } },
    });
    expect(refused.json().params.issues).toEqual([
      { in: "body", field: "values.x", code: "unknown_field" },
    ]);
    const missing = await app.inject({
      method: "GET",
      url: "/api/organizations/current/modules/billing/settings",
      headers: { cookie: owner },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe("error.module.not_installed");
  });

  it("keeps organizations apart, and a secret cannot be moved to another", async () => {
    await patch({ secrets: { apiKey: API_KEY } });
    const other = await createOrganization("beta");
    expect(await ctxFor(other).settings.get()).toEqual({
      sender: "noreply@example.com",
      retries: 3,
    });

    // Copying the encrypted value into another organization's row fails.
    const sealed = (await storedRow(orgId))?.secrets["apiKey"];
    await withOrgContext(database.client.db, other, (tx) =>
      tx.execute(
        sql`insert into core.module_setting (org_id, module_id, secrets) values (${other}, 'mailer', ${JSON.stringify({ apiKey: sealed })}::jsonb)`,
      ),
    );
    await expect(ctxFor(other).settings.get()).rejects.toThrow();
  });

  it("falls back to the default for a stored value the schema no longer accepts", async () => {
    await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`update core.module_setting set "values" = '{"retries": "many"}'::jsonb where module_id = 'mailer'`,
      ),
    );
    const warn = vi.fn();
    const log: RuntimeLogger = { ...quietLog, warn };
    const settings = await ctxFor(orgId, log).settings.get();
    expect(settings).toEqual({
      sender: "noreply@example.com",
      retries: 3,
      apiKey: API_KEY,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ field: "retries" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(API_KEY);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("many");
  });

  it("needs the encryption key to read a secret", async () => {
    const ctx = createModuleContext({
      services: { db: database.client.db, cache },
      registry: app.modules,
      moduleId: "mailer",
      orgId,
      log: quietLog,
    });
    await expect(ctx.settings.get()).rejects.toThrow("encryption key");
  });

  it("refuses at startup a schema a module cannot start with", () => {
    expect(() =>
      defineModule({
        id: "strict",
        settings: z.object({ host: z.string().max(100) }),
      }),
    ).toThrow(
      'module "strict": setting "host" must be optional or have a default',
    );
    expect(() =>
      defineModule({
        id: "loose",
        settings: { host: "x" } as never,
      }),
    ).toThrow(ModuleDefinitionError);
  });
});
