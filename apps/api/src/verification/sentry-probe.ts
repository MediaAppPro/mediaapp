// Child process for `sentry.test.ts` (#140, change 3). Starts the API with
// the Sentry reporter and a fake transport, then:
//
// - sends concurrent failing requests over HTTP from two users in two
//   organizations: a POST with a JSON body, an error after an awaited
//   database query, and an error in a `preHandler` hook (later than
//   `onRequest`); half of them carry a `sentry-trace` header;
// - runs two failing jobs of two organizations at once.
//
// It prints what each request and job sent, and every event, as JSON.
// `Sentry.init` changes the process for good, so this never runs in the test
// runner's process.
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  type ModuleRuntime,
  type RuntimeLogger,
  createAuth,
  createModuleContext,
  createModuleRegistry,
  createModuleRuntime,
  createQueueConnection,
  loadErrorReporter,
  openSetup,
  readErrorReportingConfig,
  setModuleEnabled,
  syncMultiTenant,
} from "@mediaapp/core/host";
import { defineModule } from "@mediaapp/core";
import { buildApp } from "../app.ts";
import { type AuthServices, createAccess } from "../auth.ts";
import {
  TEST_KEY,
  TEST_ORIGIN,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
} from "../testing.ts";
import { fireConcurrently, serviceUrls } from "./services.ts";

const PER_ROUTE_AND_USER = 25;
const PASSWORD = "probe-password-5d81c7";
const BODY_SECRET = "probe-body-secret-a93e";
const JOB_SECRET = "probe-job-secret-0b6f";

const events: Record<string, unknown>[] = [];
/** The type of every envelope item sent: event, session, span, log. */
const itemTypes = new Set<string>();
const config = readErrorReportingConfig({
  SENTRY_DSN: "https://public@o1.ingest.sentry.io/1",
  SENTRY_ENVIRONMENT: "probe",
});
const reporter = await loadErrorReporter(config, {
  release: "mediaapp@0.0.0-probe",
  secrets: [],
  transport: () => ({
    send: (envelope) => {
      for (const [header, payload] of envelope[1]) {
        itemTypes.add(String(header.type));
        if (header.type === "event") {
          events.push(payload as Record<string, unknown>);
        }
      }
      return Promise.resolve({});
    },
    flush: () => Promise.resolve(true),
  }),
});

const database = await createTestDatabase();
const cache = await createTestCache();
await syncMultiTenant(database.client.db, true);
const services: AuthServices = {
  db: database.client.db,
  cache,
  encryptionKey: TEST_KEY,
  auth: createAuth({
    db: database.client.db,
    cache,
    encryptionKey: TEST_KEY,
    onCacheError: () => undefined,
    baseURL: TEST_ORIGIN,
  }),
  multiTenant: true,
};

// --- Requests ---------------------------------------------------------

const app = buildApp({ logger: false }, [], services, { reporter });
const access = createAccess(services);
const marker = (request: { headers: Record<string, unknown> }) =>
  String(request.headers["x-probe"]);
const slowQuery = () =>
  database.client.pool.query("select pg_sleep(random() * 0.01)");

app.post("/probe/body", async (request) => {
  await access.requireOrganization(request);
  throw new Error(`probe failure ${marker(request)}`);
});
app.get("/probe/query", async (request) => {
  await access.requireOrganization(request);
  await slowQuery();
  throw new Error(`probe failure ${marker(request)}`);
});
app.get(
  "/probe/hook",
  {
    preHandler: async (request) => {
      await access.requireOrganization(request);
      await slowQuery();
      throw new Error(`probe failure ${marker(request)}`);
    },
  },
  () => ({ ok: true }),
);
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

const call = (
  method: "GET" | "POST",
  path: string,
  cookie?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      origin: TEST_ORIGIN,
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const token = await openSetup(database.client.db);
const setup = await call("POST", "/api/setup", undefined, {
  token,
  email: "alpha@example.com",
  name: "Alpha Owner",
  password: PASSWORD,
  organization: { name: "Alpha", slug: "alpha" },
});
if (setup.status !== 201) throw new Error(`setup: ${setup.status}`);
const alpha = cookiesFrom(setup.headers.getSetCookie());
const orgA = ((await setup.json()) as { orgId: string }).orgId;

// Beta: made by Alpha's owner, who invites Beta's user and goes back.
const created = await call("POST", "/api/organizations", alpha, {
  name: "Beta",
  slug: "beta",
});
const orgB = ((await created.json()) as { orgId: string }).orgId;
await call("POST", "/api/session/organization", alpha, { orgId: orgB });
const invitation = await call(
  "POST",
  "/api/organizations/current/invitations",
  alpha,
  { email: "beta@example.com", role: "member" },
);
const link = new URL(
  ((await invitation.json()) as { link: string }).link,
  "http://app",
);
const values = new URLSearchParams(link.hash.slice(1));
const joined = await call("POST", "/api/invitations/accept", undefined, {
  org: values.get("org"),
  token: values.get("token"),
  name: "Beta Member",
  password: PASSWORD,
});
if (joined.status !== 201) throw new Error(`join: ${joined.status}`);
const beta = cookiesFrom(joined.headers.getSetCookie());
await call("POST", "/api/session/organization", alpha, { orgId: orgA });

const whoAmI = async (cookie: string) =>
  (
    (await (await call("GET", "/api/auth/get-session", cookie)).json()) as {
      user: { id: string };
    }
  ).user.id;
const users = {
  alpha: { cookie: alpha, userId: await whoAmI(alpha), orgId: orgA },
  beta: { cookie: beta, userId: await whoAmI(beta), orgId: orgB },
};

interface Sent {
  marker: string;
  route: string;
  userId: string;
  orgId: string;
  traceId: string | null;
  status: number;
}

const plan = (["body", "query", "hook"] as const).flatMap((route) =>
  (["alpha", "beta"] as const).flatMap((who) =>
    Array.from({ length: PER_ROUTE_AND_USER }, (_, index) => ({
      route,
      who,
      traced: index % 2 === 0,
    })),
  ),
);
// Interleave the users and routes.
plan.sort(() => Math.random() - 0.5);

const requests: Sent[] = await fireConcurrently(
  plan.length,
  plan.length,
  async (index) => {
    const item = plan[index];
    if (!item) throw new Error("no such request");
    const { route, who, traced } = item;
    const user = users[who];
    const probe = `p${index}x${randomBytes(4).toString("hex")}`;
    const traceId = traced ? randomBytes(16).toString("hex") : null;
    const headers: Record<string, string> = {
      "x-probe": probe,
      ...(traceId
        ? {
            "sentry-trace": `${traceId}-${randomBytes(8).toString("hex")}-0`,
            baggage: `sentry-trace_id=${traceId},sentry-sampled=false`,
          }
        : {}),
    };
    const response =
      route === "body"
        ? await call(
            "POST",
            "/probe/body",
            user.cookie,
            { note: "probe", password: BODY_SECRET },
            headers,
          )
        : await call("GET", `/probe/${route}`, user.cookie, undefined, headers);
    await response.arrayBuffer();
    return {
      marker: probe,
      route,
      userId: user.userId,
      orgId: user.orgId,
      traceId,
      status: response.status,
    };
  },
);
await app.close();

// --- Jobs -------------------------------------------------------------

const quietLog: RuntimeLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};
let started = 0;
let bothStarted: () => void = () => undefined;
const together = new Promise<void>((resolve) => {
  bothStarted = resolve;
});
const probeModule = defineModule({
  id: "probe",
  jobs: {
    "probe.fail": {
      whenDisabled: "hold",
      run: async (_ctx, data) => {
        // Both jobs are running before either fails.
        started += 1;
        if (started === 2) bothStarted();
        await together;
        await slowQuery();
        throw new Error(`job failure ${(data as { marker: string }).marker}`);
      },
    },
  },
});
const registry = createModuleRegistry([probeModule]);
const connection = createQueueConnection(serviceUrls().cacheUrl);
const runtime: ModuleRuntime = createModuleRuntime({
  services: { db: database.client.db, cache },
  registry,
  connection,
  log: quietLog,
  prefix: `probe-${randomBytes(6).toString("hex")}`,
  pollMs: 20,
  errorReporter: reporter,
});
runtime.start();
const jobs = [];
for (const orgId of [orgA, orgB]) {
  await setModuleEnabled(
    { db: database.client.db, cache },
    registry,
    orgId,
    "probe",
    true,
  );
  const jobMarker = `j${randomBytes(4).toString("hex")}`;
  const id = await createModuleContext({
    services: { db: database.client.db, cache },
    registry,
    moduleId: "probe",
    orgId,
    log: quietLog,
  })
    .queue("probe.fail")
    .add({ marker: jobMarker, apiToken: JOB_SECRET });
  jobs.push({ marker: jobMarker, orgId, id });
}
const deadline = Date.now() + 10_000;
const jobEvents = () =>
  events.filter((event) => JSON.stringify(event).includes("job failure"));
while (jobEvents().length < 2 && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
await runtime.close();
connection.disconnect();

// An error the SDK's default filter drops. The SDK would announce the drop
// in a client report on flush, past the scrubber.
reporter.capture(new Error("Script error."), {});

await reporter.flush(5_000);
cache.disconnect();
await database.drop();

// Exit only once the output is written: on Linux a pipe is written
// asynchronously, and exiting at once cuts it short.
process.stdout.write(
  JSON.stringify({
    requests,
    jobs,
    itemTypes: [...itemTypes].sort(),
    users: { alpha: users.alpha.userId, beta: users.beta.userId },
    // The session cookies' values, without their names.
    secrets: [
      PASSWORD,
      BODY_SECRET,
      JOB_SECRET,
      ...[alpha, beta].flatMap((cookie) =>
        cookie.split("; ").map((pair) => pair.slice(pair.indexOf("=") + 1)),
      ),
    ],
    events,
  }),
  () => process.exit(0),
);
