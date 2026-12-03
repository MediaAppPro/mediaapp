import {
  createAuth,
  createCache,
  createDatabase,
  loadEnv,
  migrateCore,
  openSetup,
  syncMultiTenant,
} from "@mediaapp/core";
import { buildApp } from "./app.ts";
import { installed } from "./modules.ts";

const env = loadEnv();
const database = createDatabase({ url: env.databaseUrl });
// Sessions and membership checks fall back to PostgreSQL, so their cache
// fails fast while Valkey is unreachable.
const cache = createCache(env.cacheUrl, { failFast: true });

const port = Number(process.env["PORT"] ?? 3000);
const host = process.env["HOST"] ?? "0.0.0.0";
// Required in production; loadEnv refuses to start without it.
const publicUrl = env.publicUrl ?? `http://localhost:${port}`;

let reportCacheError: (operation: string, error: unknown) => void = () =>
  undefined;
const onCacheError = (operation: string, error: unknown) =>
  reportCacheError(operation, error);

const app = buildApp(
  {
    logger: true,
    // Behind nginx or Caddy, request.ip is the client from X-Forwarded-For,
    // but only when the request arrives from a trusted proxy.
    trustProxy: env.trustedProxies.length > 0 ? env.trustedProxies : false,
  },
  installed,
  {
    db: database.db,
    cache,
    auth: createAuth({
      db: database.db,
      cache,
      encryptionKey: env.encryptionKey,
      onCacheError,
      baseURL: publicUrl,
    }),
    multiTenant: env.multiTenant,
    onCacheError,
  },
);
reportCacheError = (operation, error) =>
  app.log.warn(
    { err: error, operation },
    "cache unavailable, using PostgreSQL",
  );

try {
  await migrateCore(database);
  await syncMultiTenant(database.db, env.multiTenant);

  // While no organization exists, print a one-time token for first-run
  // setup. This is the only secret ever written to the log.
  const setupToken = await openSetup(database.db);
  if (setupToken) {
    app.log.warn(
      `First-run setup is open. Use this setup token to create the first account and organization: ${setupToken} . It replaces any token printed earlier, including by other API instances.`,
    );
  }

  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
