import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import type { Cache } from "../cache.ts";
import type { Database } from "../db/client.ts";
import { authTables } from "../db/auth-schema.ts";
import { ownsAnyOrganization } from "../organizations/organizations.ts";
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
  /** The origin users reach the API at. */
  baseURL: string;
}

/** The header the API sets to the client's address, for rate limiting. */
export const CLIENT_IP_HEADER = "x-mediaapp-client-ip";

/**
 * Attempts allowed per client address within a window, in seconds. Paths are
 * relative to `/api/auth`. Counted in Valkey, or in each process while Valkey
 * is down.
 */
export const RATE_LIMITS = {
  window: 60,
  max: 100,
  rules: {
    "/sign-in/*": { window: 60, max: 5 },
    "/change-password": { window: 60, max: 5 },
    "/change-email": { window: 60, max: 5 },
    "/request-password-reset": { window: 300, max: 3 },
    "/send-verification-email": { window: 300, max: 3 },
    // Not counted. The web app reads the session on every page load, so
    // people behind one address would use up a shared limit between them,
    // and the app's other routes read the session without one.
    "/get-session": false,
  },
} as const;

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
    baseURL,
    trustedOrigins: [baseURL],
    secret: deriveAuthSecret(encryptionKey),
    database: drizzleAdapter(db, { provider: "pg", schema: authTables }),
    secondaryStorage: createSessionStorage(cache, onCacheError),
    user: {
      // The profile's language and colour scheme. They arrive with the
      // session, so the web app applies them as it opens; only core's
      // profile route changes them.
      additionalFields: {
        locale: { type: "string", required: false, input: false },
        colorScheme: { type: "string", required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        delete: {
          // Before anything of the account goes, whichever way it is
          // deleted: the primary owner of an organization passes that on
          // first (#176). The database refuses it too.
          before: async (person) => {
            if (await ownsAnyOrganization(db, person.id)) {
              throw new APIError("CONFLICT", {
                code: "error.organization.primary_owner",
                message: "error.organization.primary_owner",
              });
            }
          },
        },
      },
    },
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
    rateLimit: {
      enabled: true,
      storage: "secondary-storage",
      window: RATE_LIMITS.window,
      max: RATE_LIMITS.max,
      customRules: RATE_LIMITS.rules,
    },
    advanced: {
      cookiePrefix: "mediaapp",
      database: { generateId: "uuid" },
      // The API replaces this header with the address Fastify resolved.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // Checked in every environment, tests included.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    // Names change through core's profile route, which checks them; Better
    // Auth's own route accepts any name.
    disabledPaths: ["/update-user"],
    telemetry: { enabled: false },
    logger: { level: "error" },
  });
}

export type Auth = ReturnType<typeof createAuth>;
