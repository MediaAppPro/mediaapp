// Helpers for tests that run the API against real PostgreSQL and Valkey.
import { randomBytes } from "node:crypto";
import {
  type Cache,
  type DatabaseClient,
  createAuth,
  createCache,
  createDatabase,
  migrateCore,
} from "@mediaapp/core";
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

/** A Valkey client that can never connect, to act out an outage. */
export function unreachableCache(): Cache {
  const cache = createCache("redis://127.0.0.1:1", { failFast: true });
  cache.on("error", () => undefined);
  return cache;
}

export const TEST_KEY = randomBytes(32);

/** The API with auth routes, on the given database and cache. */
export function buildTestApp(
  client: DatabaseClient,
  cache: Cache,
  overrides: Partial<AuthServices> = {},
) {
  const services: AuthServices = {
    db: client.db,
    cache,
    auth: createAuth({
      db: client.db,
      cache,
      encryptionKey: TEST_KEY,
      onCacheError: () => undefined,
      baseURL: "http://localhost:3000",
    }),
    multiTenant: false,
    ...overrides,
  };
  return buildApp({ logger: false }, [], services);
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
