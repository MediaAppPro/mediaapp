// Helpers for tests that run the API against real PostgreSQL and Valkey.
import { randomBytes } from "node:crypto";
import {
  type Cache,
  type DatabaseClient,
  type ModuleManifest,
  createAuth,
  createCache,
  createDatabase,
  migrateCore,
} from "@mediaapp/core";
import type { FastifyServerOptions } from "fastify";
import { type AuthServices } from "./auth.ts";
import { buildApp } from "./app.ts";
import { serviceUrls } from "./verification/services.ts";

export interface TestDatabase {
  client: DatabaseClient;
  drop(): Promise<void>;
}

/**
 * A throwaway database with core's migrations applied, so a test file can
 * start from a fresh install without touching other files' data.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const { databaseUrl } = serviceUrls();
  const name = `mediaapp_test_${randomBytes(6).toString("hex")}`;
  const admin = createDatabase({ url: databaseUrl, max: 1 });
  await admin.pool.query(`create database ${name}`);
  await admin.close();

  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const client = createDatabase({ url: url.toString(), max: 5 });
  await migrateCore(client);

  return {
    client,
    async drop() {
      await client.close();
      const cleanup = createDatabase({ url: databaseUrl, max: 1 });
      await cleanup.pool.query(`drop database if exists ${name} with (force)`);
      await cleanup.close();
    },
  };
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
