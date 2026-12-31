// Helpers for tests that run the API against real PostgreSQL and Valkey.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Cache,
  type DatabaseClient,
  type ModuleManifest,
  type Transaction,
  createAuth,
  createCache,
  createDatabase,
  migrateCore,
} from "@mediaapp/core/host";
import type { NotificationKind } from "@mediaapp/shared";
import { sql } from "drizzle-orm";
import type { FastifyServerOptions } from "fastify";
import { type AuthServices } from "./auth.ts";
import { buildApp } from "./app.ts";
import { serviceUrls } from "./verification/services.ts";

export interface TestDatabase {
  client: DatabaseClient;
  drop(): Promise<void>;
}

/**
 * Test databases are named `mediaapp_test_<created>_<random>`, where
 * `<created>` is the server's clock in Unix seconds, so a later run can tell
 * how old a leftover is without trusting this machine's clock.
 */
const TEST_DATABASE_PATTERN = /^mediaapp_test_(\d+)_[0-9a-f]+$/;

/**
 * A leftover test database older than this is removed by the next run. No
 * test file holds its database nearly this long, so a live run's database is
 * never old enough.
 */
export const STALE_TEST_DATABASE_SECONDS = 30 * 60;

/**
 * A run tries to remove at most this many leftovers, so the sweep stays well
 * inside the time a `beforeAll` hook is given. Any rest go to later runs.
 */
const SWEEP_LIMIT = 3;

/**
 * A refused drop is tried again, each wait `DROP_RETRY_MS` longer than the
 * last, until `DROP_DEADLINE_MS` after the first try. That keeps it inside
 * the time an `afterAll` hook is given (five seconds on Bun).
 */
const DROP_RETRY_MS = 100;
const DROP_DEADLINE_MS = 3_000;

/** SQLSTATEs a drop can fail with while another process is still inside. */
const DROP_BUSY_CODES = new Set([
  "42501", // permission denied to terminate process (an autovacuum worker)
  "55006", // object_in_use: the database is being accessed by other users
]);

/**
 * Drops test databases that earlier runs left behind: only those older than
 * `STALE_TEST_DATABASE_SECONDS` that nobody is connected to. The drop has no
 * `force`, so PostgreSQL still refuses it if someone connects in between;
 * that and every other failure leaves the database for a later run. Returns
 * the names it dropped.
 */
export async function sweepStaleTestDatabases(
  admin: DatabaseClient,
): Promise<string[]> {
  const { rows } = await admin.pool.query<{ datname: string; now: string }>(
    `select d.datname, extract(epoch from now())::bigint::text as now
       from pg_database d
      where d.datname like 'mediaapp\\_test\\_%'
        and not exists (
          select 1 from pg_stat_activity a where a.datname = d.datname
        )`,
  );
  const dropped: string[] = [];
  let attempts = 0;
  for (const { datname, now } of rows) {
    if (attempts >= SWEEP_LIMIT) break;
    const created = TEST_DATABASE_PATTERN.exec(datname)?.[1];
    if (!created || Number(now) - Number(created) < STALE_TEST_DATABASE_SECONDS)
      continue;
    attempts += 1;
    try {
      await admin.pool.query(`drop database if exists ${datname}`);
      dropped.push(datname);
    } catch {
      // In use or already being dropped by another run: leave it.
    }
  }
  return dropped;
}

/**
 * A new test database name, stamped with the server's clock. Tests of the
 * sweep pass `ageSeconds` to name a database as if it were made that long ago.
 */
export async function testDatabaseName(
  admin: DatabaseClient,
  ageSeconds = 0,
): Promise<string> {
  const { rows } = await admin.pool.query<{ now: string }>(
    "select extract(epoch from now())::bigint::text as now",
  );
  const now = Number(rows[0]?.now);
  if (!Number.isSafeInteger(now)) throw new Error("No server time.");
  return `mediaapp_test_${now - ageSeconds}_${randomBytes(6).toString("hex")}`;
}

let swept: Promise<unknown> | undefined;

/** Creates an empty test database and returns its name. */
async function createEmptyDatabase(databaseUrl: string): Promise<string> {
  const admin = createDatabase({ url: databaseUrl, max: 1 });
  try {
    // Once per process; a failed sweep must not stop the tests.
    swept ??= sweepStaleTestDatabases(admin).catch(() => undefined);
    await swept;
    const name = await testDatabaseName(admin);
    await admin.pool.query(`create database ${name}`);
    return name;
  } finally {
    await admin.close();
  }
}

/**
 * Drops a test database. `force` ends the other connections first, but
 * PostgreSQL refuses to end some of them for a role that is not a superuser,
 * such as an autovacuum worker that is busy in the new database (#66). Those
 * finish on their own, so a refused drop is tried again. If it still fails,
 * the failure is reported and the database is left for a later run's sweep,
 * so cleanup never fails a suite whose tests passed.
 */
export async function dropTestDatabase(
  databaseUrl: string,
  name: string,
): Promise<void> {
  const cleanup = createDatabase({ url: databaseUrl, max: 1 });
  const deadline = Date.now() + DROP_DEADLINE_MS;
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await cleanup.pool.query(
          `drop database if exists ${name} with (force)`,
        );
        return;
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        const busy = typeof code === "string" && DROP_BUSY_CODES.has(code);
        const wait = DROP_RETRY_MS * attempt;
        if (!busy || Date.now() + wait > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  } catch (error) {
    console.warn(
      `Could not drop test database ${name}; a later run removes it.`,
      error,
    );
  } finally {
    await cleanup.close().catch(() => undefined);
  }
}

/**
 * A throwaway database with core's migrations applied, so a test file can
 * start from a fresh install without touching other files' data. With
 * `migrate: false` it stays empty, for a test that applies migrations itself.
 */
export async function createTestDatabase({
  migrate = true,
}: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const { databaseUrl } = serviceUrls();
  const name = await createEmptyDatabase(databaseUrl);

  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const client = createDatabase({ url: url.toString(), max: 5 });
  if (migrate) await migrateCore(client);

  return {
    client,
    async drop() {
      await client.close();
      await dropTestDatabase(databaseUrl, name);
    },
  };
}

/**
 * Inserts an organization with its primary owner, whom the database asks for
 * at commit, and nothing else of what core gives a new one. `tx` is a
 * transaction in the organization's context. Returns the owner's id.
 */
export async function insertBareOrganization(
  tx: Transaction,
  orgId: string,
  slug: string,
  name = slug,
): Promise<string> {
  const owner = randomUUID();
  await tx.execute(
    sql`insert into auth."user" (id, name, email, email_verified)
        values (${owner}, 'Owner', ${`owner-${owner}@example.com`}, true)`,
  );
  await tx.execute(
    sql`insert into core.organization (org_id, slug, name) values (${orgId}, ${slug}, ${name})`,
  );
  await tx.execute(
    sql`insert into core.membership (org_id, user_id, role, primary_owner)
        values (${orgId}, ${owner}, 'owner', true)`,
  );
  return owner;
}

/**
 * A Valkey client whose keys are prefixed for this test file, so files and
 * runs sharing one Valkey never see each other's rate-limit counters or
 * cached sessions.
 */
export async function createTestCache(): Promise<Cache> {
  const cache = createCache(serviceUrls().cacheUrl, {
    failFast: true,
    keyPrefix: `test:${randomBytes(6).toString("hex")}:`,
  });
  await new Promise((resolve) => cache.once("ready", resolve));
  return cache;
}

/** A Valkey client that can never connect, to act out an outage. */
export function unreachableCache(): Cache {
  const cache = createCache("redis://127.0.0.1:1", { failFast: true });
  cache.on("error", () => undefined);
  return cache;
}

/**
 * `cache` with its `call`th write or delete held back until `release`, to act
 * out a slow Valkey at that point. `atWrite` resolves once that call is made.
 * Release it in `finally`, so that a failed test leaves nothing waiting.
 */
export function slowCache(
  cache: Cache,
  call = 1,
): { cache: Cache; atWrite: Promise<void>; release: () => void } {
  let reached = (): void => undefined;
  const atWrite = new Promise<void>((resolve) => (reached = resolve));
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  type Method = (...values: unknown[]) => unknown;
  const slow = new Proxy(cache, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      const method = (value as Method).bind(target);
      if (property !== "set" && property !== "del") return method;
      return async (...values: unknown[]) => {
        calls += 1;
        if (calls === call) {
          reached();
          await held;
        }
        return method(...values);
      };
    },
  });
  return { cache: slow, atWrite, release };
}

/** Whether `work` is done within three seconds; it rejects as `work` does. */
export async function doneInTime(work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), 3000);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export const TEST_KEY = randomBytes(32);

let addresses = 0;

/**
 * A client address no other request in this process has used, for requests
 * that count against a per-address rate limit.
 */
export function freshAddress(): string {
  addresses += 1;
  return `10.${(addresses >> 16) & 255}.${(addresses >> 8) & 255}.${addresses & 255}`;
}

/** The public URL the test API runs at, and so its one trusted origin. */
export const TEST_ORIGIN = "http://localhost:3000";

/** The API with auth routes, on the given database and cache. */
export function buildTestApp(
  client: DatabaseClient,
  cache: Cache,
  overrides: Partial<AuthServices> = {},
  serverOptions: FastifyServerOptions = {},
  modules: readonly ModuleManifest[] = [],
) {
  const services: AuthServices = {
    db: client.db,
    cache,
    encryptionKey: TEST_KEY,
    auth: createAuth({
      db: client.db,
      cache,
      encryptionKey: TEST_KEY,
      onCacheError: () => undefined,
      baseURL: TEST_ORIGIN,
    }),
    multiTenant: false,
    ...overrides,
  };
  return buildApp({ logger: false, ...serverOptions }, modules, services);
}

/** The `cookie` request header built from a response's Set-Cookie headers. */
export function cookiesFrom(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie)
    ? setCookie
    : setCookie
      ? [setCookie]
      : [];
  return list.map((cookie) => cookie.split(";")[0]).join("; ");
}

export { serviceUrls };

/** What a test module's notification says, where a test asks nothing of it. */
export const testKind: NotificationKind = {
  line: { en: "Something changed", ar: "تغيّر شيء" },
  to: () => "",
};
