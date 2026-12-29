// The install's email for owners (#104): the status, and a test email to
// the owner's own address. The transport is a fake passed in.
import { hostname } from "node:os";
import {
  type Auth,
  type Cache,
  type Cooldown,
  type EmailMessage,
  type EmailService,
  type EmailTransport,
  EmailError,
  createAuth,
  emailServiceFor,
  openSetup,
  readEmailConfig,
} from "@mediaapp/core/host";
import { bootstrapRoutes, emailRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import {
  TEST_KEY,
  TEST_ORIGIN,
  type TestDatabase,
  buildTestApp,
  cookiesFrom,
  createTestCache,
  createTestDatabase,
  freshAddress,
} from "./testing.ts";

const ORIGIN = { origin: TEST_ORIGIN };
const PASSWORD = "correct horse battery";
const OWNER = "owner@example.com";
const { getEmailStatus, sendTestEmail } = emailRoutes;
const { getBootstrap } = bootstrapRoutes;

/** A configuration full of values that must never come back. */
const SECRET_CONFIG = {
  SMTP_URL: "smtps://mailer-user:hunter2-secret@mail.secret-host.example:2465",
  EMAIL_FROM: "Secret Sender <sender@secret-host.example>",
};
const SECRET_VALUES = [
  "mailer-user",
  "hunter2-secret",
  "secret-host",
  "2465",
  "Secret Sender",
  "sender@",
];

/**
 * The fields of a log line that say when and where it was written. Their
 * digits are random, so a short value such as the port is in them by chance.
 */
const LINE_FIELDS: Record<string, (value: unknown) => boolean> = {
  time: Number.isFinite,
  pid: (value) => value === process.pid,
  hostname: (value) => value === hostname(),
  reqId: (value) => /^req-[0-9a-z]+$/.test(String(value)),
  responseTime: Number.isFinite,
  orgId: (value) =>
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(value)),
};

/**
 * A log line without those fields, to search for what must not be logged. A
 * field that holds anything else than it should stays in.
 */
function searchable(line: string): string {
  const entry = JSON.parse(line) as Record<string, unknown>;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(entry).filter(
        ([name, value]) => !LINE_FIELDS[name]?.(value),
      ),
    ),
  );
}

/** Lets every test email through. */
const noCooldown: Cooldown = { take: async () => 0 };

function fakeTransport(send?: EmailTransport["send"]) {
  return {
    send: vi.fn<EmailTransport["send"]>(
      send ?? (async () => ({ messageId: "<test@example.com>" })),
    ),
  };
}

describe("email for owners", () => {
  let database: TestDatabase;
  let cache: Cache;
  let auth: Auth;
  let base: FastifyInstance;
  let owner: string;
  let ownerId: string;
  let admin: string;
  let member: string;
  const apps: FastifyInstance[] = [];

  const appWith = (
    email: EmailService | undefined,
    /** `"valkey"` keeps the API's own cooldown. */
    cooldown: Cooldown | "valkey" = noCooldown,
    serverOptions: FastifyServerOptions = {},
  ) => {
    const app = buildTestApp(
      database.client,
      cache,
      {
        auth,
        ...(email ? { email } : {}),
        ...(cooldown === "valkey" ? {} : { testEmailCooldown: cooldown }),
      },
      serverOptions,
    );
    apps.push(app);
    return app;
  };

  const call = (
    app: FastifyInstance,
    route: { method: "GET" | "POST"; url: string },
    cookie?: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method: route.method,
      url: route.url,
      headers: { ...ORIGIN, ...(cookie ? { cookie } : {}) },
      remoteAddress: freshAddress(),
      ...(payload ? { payload } : {}),
    });

  const join = async (email: string, role: "admin" | "member") => {
    const made = await call(
      base,
      { method: "POST", url: "/api/organizations/current/invitations" },
      owner,
      { email, role },
    );
    expect(made.statusCode).toBe(201);
    const link = new URL(made.json().link, "http://app");
    const values = new URLSearchParams(link.hash.slice(1));
    const accepted = await call(
      base,
      { method: "POST", url: "/api/invitations/accept" },
      undefined,
      {
        org: values.get("org") ?? "",
        token: values.get("token") ?? "",
        name: role,
        password: PASSWORD,
      },
    );
    expect(accepted.statusCode).toBe(201);
    return cookiesFrom(accepted.headers["set-cookie"]);
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    auth = createAuth({
      db: database.client.db,
      cache,
      encryptionKey: TEST_KEY,
      onCacheError: () => undefined,
      baseURL: TEST_ORIGIN,
    });
    base = appWith(undefined);
    const setup = await call(base, { method: "POST", url: "/api/setup" }, "", {
      token: await openSetup(database.client.db),
      email: OWNER,
      name: "Owner",
      password: PASSWORD,
      organization: { name: "Alpha", slug: "alpha" },
    });
    expect(setup.statusCode).toBe(201);
    owner = cookiesFrom(setup.headers["set-cookie"]);
    ownerId = setup.json().userId;
    admin = await join("admin@example.com", "admin");
    member = await join("member@example.com", "member");
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    await cache.quit();
    await database.drop();
  });

  describe("the bootstrap", () => {
    it("tells the web app who sees the email status: owners only", async () => {
      const app = appWith(emailServiceFor(readEmailConfig(SECRET_CONFIG)));
      const seen: [string, boolean][] = [
        [owner, true],
        [admin, false],
        [member, false],
      ];
      for (const [cookie, emailSettings] of seen) {
        const response = await call(app, getBootstrap, cookie);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ emailSettings });
      }
    });

    it("tells no one where the email routes do not exist", async () => {
      const app = buildTestApp(database.client, cache, {
        auth,
        multiTenant: true,
        email: { status: "configured", transport: fakeTransport() },
      });
      apps.push(app);
      for (const cookie of [owner, admin, member]) {
        const response = await call(app, getBootstrap, cookie);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ emailSettings: false });
      }
    });
  });

  describe("the status", () => {
    it("tells owners each status and nothing else", async () => {
      const services: [EmailService, string][] = [
        [emailServiceFor(readEmailConfig(SECRET_CONFIG)), "configured"],
        [emailServiceFor(readEmailConfig({})), "not_configured"],
        [
          emailServiceFor(
            readEmailConfig({ ...SECRET_CONFIG, SMTP_URL: "http://x" }),
          ),
          "invalid",
        ],
      ];
      for (const [email, status] of services) {
        const response = await call(appWith(email), getEmailStatus, owner);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status });
        for (const value of SECRET_VALUES) {
          expect(response.body).not.toContain(value);
        }
      }
    });

    it("is not configured when the API has no email service", async () => {
      const response = await call(base, getEmailStatus, owner);
      expect(response.json()).toEqual({ status: "not_configured" });
    });

    it("does not exist for anyone on an install with many tenants", async () => {
      const transport = fakeTransport();
      const app = buildTestApp(database.client, cache, {
        auth,
        multiTenant: true,
        email: { status: "configured", transport },
        testEmailCooldown: noCooldown,
      });
      apps.push(app);
      for (const route of [getEmailStatus, sendTestEmail]) {
        const response = await call(app, route, owner);
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({
          code: "error.route.not_found",
          params: {},
        });
      }
      expect(transport.send).not.toHaveBeenCalled();
    });

    it("is refused to admins, members and anyone signed out", async () => {
      const app = appWith(emailServiceFor(readEmailConfig(SECRET_CONFIG)));
      for (const cookie of [admin, member]) {
        const response = await call(app, getEmailStatus, cookie);
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({
          code: "error.permission.denied",
          params: {},
        });
      }
      const signedOut = await call(app, getEmailStatus);
      expect(signedOut.statusCode).toBe(401);
    });
  });

  describe("the test email", () => {
    it("goes to the owner's own address only, whatever is sent", async () => {
      const transport = fakeTransport();
      const app = appWith({ status: "configured", transport });
      const response = await call(app, sendTestEmail, owner, {
        to: "someone-else@example.com",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ sent: true });
      expect(transport.send).toHaveBeenCalledTimes(1);
      const message = transport.send.mock.calls[0]?.[0] as EmailMessage;
      expect(message.to).toBe(OWNER);
      expect(message.subject).toBe("MediaApp test email");
    });

    it("is written in the owner's profile language", async () => {
      const transport = fakeTransport();
      const app = appWith({ status: "configured", transport });
      const saved = await app.inject({
        method: "PATCH",
        url: "/api/profile",
        headers: { ...ORIGIN, cookie: owner },
        payload: { locale: "ar" },
      });
      expect(saved.statusCode).toBe(200);
      try {
        expect((await call(app, sendTestEmail, owner)).statusCode).toBe(200);
        const message = transport.send.mock.calls[0]?.[0] as EmailMessage;
        expect(message.subject).toMatch(/[؀-ۿ]/);
      } finally {
        await app.inject({
          method: "PATCH",
          url: "/api/profile",
          headers: { ...ORIGIN, cookie: owner },
          payload: { locale: "en" },
        });
      }
    });

    it("is refused to admins and members, and sends nothing", async () => {
      const transport = fakeTransport();
      const app = appWith({ status: "configured", transport });
      for (const cookie of [admin, member]) {
        const response = await call(app, sendTestEmail, cookie);
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe("error.permission.denied");
      }
      expect((await call(app, sendTestEmail)).statusCode).toBe(401);
      expect(transport.send).not.toHaveBeenCalled();
    });

    it("is refused from an untrusted origin", async () => {
      const transport = fakeTransport();
      const app = appWith({ status: "configured", transport });
      const response = await app.inject({
        method: "POST",
        url: sendTestEmail.url,
        headers: { origin: "https://evil.example", cookie: owner },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("error.request.origin_untrusted");
      expect(transport.send).not.toHaveBeenCalled();
    });

    it("answers not_configured while email is off or invalid", async () => {
      for (const email of [
        undefined,
        emailServiceFor(readEmailConfig({})),
        emailServiceFor(
          readEmailConfig({ ...SECRET_CONFIG, EMAIL_FROM: "not an address" }),
        ),
      ]) {
        const response = await call(appWith(email), sendTestEmail, owner);
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
          code: "error.email.not_configured",
          params: {},
        });
      }
    });

    it("answers the failed step's code and the reply code", async () => {
      const failures: [EmailError, object][] = [
        [
          new EmailError("auth", false, { replyCode: 535, reason: "EAUTH" }),
          {
            code: "error.email.auth",
            params: { step: "auth", replyCode: 535 },
          },
        ],
        [
          new EmailError("connect", true, { reason: "EDNS" }),
          { code: "error.email.connect", params: { step: "connect" } },
        ],
        [
          new EmailError("recipient", false, { replyCode: 550 }),
          {
            code: "error.email.recipient",
            params: { step: "recipient", replyCode: 550 },
          },
        ],
      ];
      for (const [failure, answer] of failures) {
        const transport = fakeTransport(async () => {
          throw failure;
        });
        const app = appWith({ status: "configured", transport });
        const response = await call(app, sendTestEmail, owner);
        expect(response.statusCode).toBe(502);
        expect(response.json()).toEqual(answer);
      }
    });

    it("waits between two test emails of one owner", async () => {
      const transport = fakeTransport();
      // The real cooldown, in this file's own Valkey keys.
      const app = appWith({ status: "configured", transport }, "valkey");
      const first = await call(app, sendTestEmail, owner);
      expect(first.statusCode).toBe(200);
      const second = await call(app, sendTestEmail, owner);
      expect(second.statusCode).toBe(429);
      const { code, params } = second.json();
      expect(code).toBe("error.email.rate_limited");
      expect(params.retryAfter).toBeGreaterThan(0);
      expect(params.retryAfter).toBeLessThanOrEqual(30);
      expect(second.headers["retry-after"]).toBe(String(params.retryAfter));
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it("is refused for an address that is not verified", async () => {
      const transport = fakeTransport();
      const app = appWith({ status: "configured", transport });
      const context = await auth.$context;
      await context.internalAdapter.updateUser(ownerId, {
        emailVerified: false,
      });
      try {
        const response = await call(app, sendTestEmail, owner);
        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe("error.email.address_unverified");
        expect(transport.send).not.toHaveBeenCalled();
      } finally {
        await context.internalAdapter.updateUser(ownerId, {
          emailVerified: true,
        });
      }
    });

    it("logs the outcome without the address or any configuration value", async () => {
      const lines: string[] = [];
      const logger = {
        level: "trace",
        stream: { write: (line: string) => lines.push(line) },
      };
      const sent = appWith(
        { status: "configured", transport: fakeTransport() },
        noCooldown,
        { logger },
      );
      const refused = appWith(
        {
          status: "configured",
          transport: fakeTransport(async () => {
            throw new EmailError("auth", false, {
              replyCode: 535,
              reason: "EAUTH",
            });
          }),
        },
        noCooldown,
        { logger },
      );
      expect((await call(sent, sendTestEmail, owner)).statusCode).toBe(200);
      expect((await call(refused, sendTestEmail, owner)).statusCode).toBe(502);

      const outcomes = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry["msg"] === "test email");
      expect(outcomes).toEqual([
        expect.objectContaining({ type: "test", outcome: "sent" }),
        expect.objectContaining({
          type: "test",
          outcome: "failed",
          step: "auth",
          replyCode: 535,
          reason: "EAUTH",
        }),
      ]);
      const searched = lines.map(searchable);
      for (const value of [OWNER, ...SECRET_VALUES, "MediaApp test email"]) {
        expect(searched.filter((line) => line.includes(value))).toEqual([]);
      }
    });
  });
});
