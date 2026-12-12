// ctx.capability: the build's provider, undefined when there is none or it is
// disabled for the organization (#36; module contract, sections 5, 10 and 15).
import { randomUUID } from "node:crypto";
import {
  type Cache,
  type ModuleContext,
  type ModuleRegistry,
  type RuntimeLogger,
  createModuleContext,
  createModuleRegistry,
  defineModule,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
} from "./testing.ts";

interface WorkItems {
  /** Who the provider acts as, and for whom. */
  whoami(): { moduleId: string; orgId: string; userId?: string };
  /** Writes a row as the provider, to show it runs in its own ctx. */
  record(title: string): Promise<string>;
}

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};

let builds = 0;

/** Provides `work-items`; its implementation acts as itself. */
const projects = defineModule({
  id: "projects",
  provides: {
    "work-items": (ctx: ModuleContext): WorkItems => {
      builds += 1;
      return {
        whoami: () => ({
          moduleId: "projects",
          orgId: ctx.org.id,
          ...(ctx.user ? { userId: ctx.user.id } : {}),
        }),
        record: (title) =>
          ctx.db.tx(async () => {
            await ctx.events.emit("work-items.task.created", { title });
            return title;
          }),
      };
    },
  },
  events: { emits: ["work-items.task.created"] },
});

/** Uses `work-items` and `assets`; nothing provides `assets`. */
const review = defineModule({ id: "review", uses: ["work-items", "assets"] });

/** Uses nothing. */
const loner = defineModule({ id: "loner" });

describe("ctx.capability", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  let orgA: string;
  let orgB: string;
  const userId = randomUUID();

  const services = () => ({ db: database.client.db, cache });
  const ctxOf = (
    moduleId: string,
    orgId: string,
    withUser = true,
    reg = registry,
  ) =>
    createModuleContext({
      services: services(),
      registry: reg,
      moduleId,
      orgId,
      log: quietLog,
      ...(withUser ? { user: { id: userId, role: "member" } } : {}),
    });
  const enable = (orgId: string, enabled: boolean) =>
    setModuleEnabled(services(), registry, orgId, "projects", enabled);

  const createOrganization = async (slug: string) => {
    const orgId = randomUUID();
    await withOrgContext(database.client.db, orgId, (tx) =>
      tx.execute(
        sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${slug})`,
      ),
    );
    return orgId;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    registry = createModuleRegistry([projects, review, loner]);
    orgA = await createOrganization("alpha");
    orgB = await createOrganization("beta");
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("is undefined when no installed module provides it", async () => {
    expect(await ctxOf("review", orgA).capability("assets")).toBeUndefined();
  });

  it("is undefined while the provider is disabled for the organization", async () => {
    await enable(orgA, true);
    const ctx = ctxOf("review", orgA);
    expect(await ctx.capability("work-items")).toBeDefined();
    // Another organization, where the provider is off, does not see it.
    expect(
      await ctxOf("review", orgB).capability("work-items"),
    ).toBeUndefined();

    await enable(orgA, false);
    expect(await ctx.capability("work-items")).toBeUndefined();
  });

  it("runs the provider as itself, for the caller's organization and user", async () => {
    await enable(orgA, true);
    const ctx = ctxOf("review", orgA);
    const workItems = await ctx.capability<WorkItems>("work-items");
    expect(workItems?.whoami()).toEqual({
      moduleId: "projects",
      orgId: orgA,
      userId,
    });
    // Emitting a work-items event is allowed only to its provider.
    expect(await workItems?.record("first")).toBe("first");

    const fromJob = await ctxOf("review", orgA, false).capability<WorkItems>(
      "work-items",
    );
    expect(fromJob?.whoami()).toEqual({ moduleId: "projects", orgId: orgA });
  });

  it("builds the implementation once per ctx", async () => {
    await enable(orgA, true);
    const ctx = ctxOf("review", orgA);
    builds = 0;
    const first = await ctx.capability("work-items");
    expect(await ctx.capability("work-items")).toBe(first);
    expect(builds).toBe(1);
    await ctxOf("review", orgA).capability("work-items");
    expect(builds).toBe(2);
  });

  it("gives the provider its own capability without an enabled check", async () => {
    await enable(orgA, false);
    expect(
      await ctxOf("projects", orgA).capability("work-items"),
    ).toBeDefined();
  });

  it("refuses a capability the module does not list under uses", async () => {
    await expect(ctxOf("loner", orgA).capability("work-items")).rejects.toThrow(
      'module "loner" asks for capability "work-items", which is not under its uses',
    );
  });

  it("refuses to be called inside ctx.db.tx", async () => {
    await enable(orgA, true);
    const ctx = ctxOf("review", orgA);
    await expect(ctx.db.tx(() => ctx.capability("work-items"))).rejects.toThrow(
      "ctx.capability must not be called inside ctx.db.tx",
    );
  });

  it("always returns a core default, which no module lists", async () => {
    const withCore = createModuleRegistry([loner], {
      required: [{ name: "storage", coreDefault: () => ({ kind: "local" }) }],
    });
    expect(
      await ctxOf("loner", orgA, true, withCore).capability("storage"),
    ).toEqual({ kind: "local" });
  });
});
