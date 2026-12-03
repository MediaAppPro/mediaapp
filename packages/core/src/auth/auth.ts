import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Cache } from "../cache.ts";
import type { Database } from "../db/client.ts";
import { authTables } from "../db/auth-schema.ts";
import { deriveAuthSecret } from "./secret.ts";
import {
  type CacheErrorReporter,
  createSessionStorage,
} from "./session-storage.ts";

export interface AuthOptions {
  db: Database;
  cache: Cache;
  encryptionKey: Buffer;
  /** Called when Valkey fails and the session store falls back. */
  onCacheError: CacheErrorReporter;
  /** The public URL of the API. Inferred from each request when absent. */
  baseURL?: string;
}

/**
 * Better Auth, used only for identity and sessions. No plugins are enabled.
 * Organizations, memberships and invitations are core tables.
 */
export function createAuth({
  db,
  cache,
  encryptionKey,
  onCacheError,
  baseURL,
}: AuthOptions) {
  return betterAuth({
    appName: "MediaApp",
    basePath: "/api/auth",
    ...(baseURL ? { baseURL } : {}),
    secret: deriveAuthSecret(encryptionKey),
    database: drizzleAdapter(db, { provider: "pg", schema: authTables }),
    secondaryStorage: createSessionStorage(cache, onCacheError),
    session: {
      // Sessions live in PostgreSQL; Valkey is only a cache in front.
      storeSessionInDatabase: true,
      additionalFields: {
        activeOrgId: { type: "string", required: false, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      // No email sender exists yet, so nobody can verify an email by mail.
      // Accounts are created only by first-run setup and by accepting an
      // invitation, and both mark the email verified.
      disableSignUp: true,
      requireEmailVerification: true,
    },
    advanced: {
      cookiePrefix: "mediaapp",
      database: { generateId: "uuid" },
    },
    telemetry: { enabled: false },
    logger: { level: "error" },
  });
}

export type Auth = ReturnType<typeof createAuth>;
