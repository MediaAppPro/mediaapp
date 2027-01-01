import {
  DatabaseVersionError,
  SLOW_TRANSACTION_MS,
  applyPermissionDefaults,
  checkPostgresVersion,
  coreDailyJobs,
  coreEmailKinds,
  createAuth,
  createCache,
  createDailyJobs,
  createDatabase,
  createModuleRuntime,
  createQueueConnection,
  declaredPermissions,
  emailServiceFor,
  ModuleMigrationError,
  loadEnv,
  loadErrorReporter,
  migrateCore,
  migrateModules,
  openSetup,
  secretValuesOf,
  syncMultiTenant,
} from "@mediaapp/core/host";
import { buildApp } from "./app.ts";
import { readBuildId } from "./build-id.ts";
import { browserErrorReportingOf, readRelease } from "./error-reporting.ts";
import { installed } from "./modules.ts";

const env = loadEnv();
// Before the Fastify instance is created. Without SENTRY_DSN this is the
// no-op reporter and the Sentry SDK is never loaded.
const release = readRelease();
const errorReporter = await loadErrorReporter(env.errorReporting, {
  release,
  secrets: secretValuesOf(process.env),
});
let reportConnectionError: (error: Error) => void = () => undefined;
const database = createDatabase({
  url: env.databaseUrl,
  onConnectionError: (error) => reportConnectionError(error),
});
// Sessions and membership checks fall back to PostgreSQL, so their cache
// fails fast while Valkey is unreachable.
const cache = createCache(env.cacheUrl, { failFast: true });

const buildId = readBuildId();
const port = Number(process.env["PORT"] ?? 3000);
const host = process.env["HOST"] ?? "0.0.0.0";
// Required in production; loadEnv refuses to start without it.
const publicUrl = env.publicUrl ?? `http://localhost:${port}`;

let reportCacheError: (operation: string, error: unknown) => void = () =>
  undefined;
const onCacheError = (operation: string, error: unknown) =>
  reportCacheError(operation, error);
// One email service for the API and the jobs, built once at startup.
const email = emailServiceFor(env.email);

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
    encryptionKey: env.encryptionKey,
    auth: createAuth({
      db: database.db,
      cache,
      encryptionKey: env.encryptionKey,
      onCacheError,
      baseURL: publicUrl,
    }),
    multiTenant: env.multiTenant,
    email,
    ...(buildId ? { buildId } : {}),
    onCacheError,
    // Outside production, warn about module transactions that stay open.
    ...(process.env["NODE_ENV"] === "production"
      ? {}
      : { slowTransactionMs: SLOW_TRANSACTION_MS }),
  },
  {
    reporter: errorReporter,
    browser: browserErrorReportingOf(env.errorReporting, release),
  },
);
// Events and jobs: the outbox relay and the workers.
const queueConnection = createQueueConnection(env.cacheUrl);
const runtime = createModuleRuntime({
  services: {
    db: database.db,
    cache,
    encryptionKey: env.encryptionKey,
    onCacheError,
  },
  registry: app.modules,
  connection: queueConnection,
  log: app.log,
  errorReporter,
  email: {
    service: email,
    kinds: coreEmailKinds({
      db: database.db,
      publicUrl,
      registry: app.modules,
    }),
  },
  ...(process.env["NODE_ENV"] === "production"
    ? {}
    : { slowTransactionMs: SLOW_TRANSACTION_MS }),
});
app.addHook("onClose", () => runtime.close());
// Core's daily work, such as emptying the trash of items and deleting old
// notifications and records of emails, and the summaries that are due.
const dailyJobs = createDailyJobs({
  connection: queueConnection,
  jobs: coreDailyJobs(database.db, {
    emailRecordRetentionDays: env.emailRecordRetentionDays,
    encryptionKey: env.encryptionKey,
  }),
  log: app.log,
  errorReporter,
});
app.addHook("onClose", () => dailyJobs.close());
// Sends the reports still queued when the server closes.
app.addHook("onClose", async () => {
  await errorReporter.flush(2_000);
});

// Email never stops boot. An invalid value turns it off, with one line that
// names the variable and the reason, never the value.
if (env.email.status === "invalid") {
  app.log.warn(`Email is off: ${env.email.variable} ${env.email.reason}`);
}

reportConnectionError = (error) =>
  app.log.warn({ err: error }, "database connection closed");
reportCacheError = (operation, error) =>
  app.log.warn(
    { err: error, operation },
    "cache unavailable, using PostgreSQL",
  );

try {
  // Before the pool connects: its connection options need PostgreSQL 17.
  await checkPostgresVersion(env.databaseUrl);
  await migrateCore(database);
  await migrateModules(database, installed);
  await syncMultiTenant(database.db, env.multiTenant);
  // The default grants of workspace-scoped permissions that appeared since
  // the last start, such as those of a module installed since (#105).
  await applyPermissionDefaults(database.db, declaredPermissions(installed));

  // While no organization exists, print a one-time token for first-run
  // setup. This is the only secret ever written to the log.
  const setupToken = await openSetup(database.db);
  if (setupToken) {
    errorReporter.redact(setupToken);
    app.log.warn(
      `First-run setup is open. Use this setup token to create the first account and organization: ${setupToken} . It replaces any token printed earlier, including by other API instances.`,
    );
  }

  runtime.start();
  // Not awaited: it waits for Valkey, which must not hold up serving.
  dailyJobs
    .start()
    .catch((error: unknown) =>
      app.log.error({ err: error }, "daily jobs could not be scheduled"),
    );
  await app.listen({ port, host });
} catch (error) {
  if (
    error instanceof DatabaseVersionError ||
    error instanceof ModuleMigrationError
  ) {
    app.log.fatal(error.message);
  } else {
    app.log.error(error);
    errorReporter.capture(error, { tags: { component: "startup" } });
  }
  await errorReporter.flush(2_000);
  process.exit(1);
}
