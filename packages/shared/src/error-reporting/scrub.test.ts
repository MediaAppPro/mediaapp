import { FILTERED, MAX_STRING_LENGTH, createScrubber } from "./scrub.ts";

const DATABASE_URL = "postgres://mediaapp:db-pass-9f2@db:5432/mediaapp";
const CACHE_URL = "redis://:cache-pass-7c1@valkey:6379";
const SMTP_URL = "smtps://mailer:smtp-pass-3b8@mail.example.com:465";
const ENCRYPTION_KEY = "q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq8w=";
const SECRETS = [
  DATABASE_URL,
  "db-pass-9f2",
  CACHE_URL,
  "cache-pass-7c1",
  SMTP_URL,
  "smtp-pass-3b8",
  ENCRYPTION_KEY,
];

const INVITE_TOKEN = "inv-tok-5d1e9a";
const INVITE_LINK = `https://media.example.com/invite#org=0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12&token=${INVITE_TOKEN}`;
const RESET_TOKEN = "rst-tok-88a1c2";
const SESSION_TOKEN = "ses-tok-41b7f0";
const PASSWORD = "hunter2-pw-6e";
const FILE_CONTENT = "%PDF-1.7 ".repeat(1000);

const USER_ID = "0198f2c4-0000-7000-8000-000000000001";
const ORG_ID = "0198f2c4-0000-7000-8000-000000000002";

/** Every value the owner listed as never sent, whatever the settings. */
const NEVER_SENT = [
  ...SECRETS,
  INVITE_TOKEN,
  RESET_TOKEN,
  SESSION_TOKEN,
  PASSWORD,
  `Bearer ${SESSION_TOKEN}`,
];

/** An API event as the server SDK fills it in by default. */
function serverEvent() {
  return {
    event_id: "e1",
    level: "error",
    environment: "production",
    tags: { user_id: USER_ID, org_id: ORG_ID },
    user: {
      id: USER_ID,
      email: "rana@example.com",
      username: "Rana",
      ip_address: "203.0.113.9",
    },
    request: {
      method: "POST",
      url: `https://media.example.com/api/auth/reset-password/${RESET_TOKEN}?callbackURL=%2F`,
      query_string: `token=${RESET_TOKEN}`,
      cookies: { "better-auth.session_token": SESSION_TOKEN },
      data: JSON.stringify({ password: PASSWORD, file: FILE_CONTENT }),
      env: { REMOTE_ADDR: "203.0.113.9" },
      headers: {
        authorization: `Bearer ${SESSION_TOKEN}`,
        cookie: `better-auth.session_token=${SESSION_TOKEN}`,
        "x-forwarded-for": "203.0.113.9",
        "x-mediaapp-client-ip": "203.0.113.9",
        "user-agent": "Mozilla/5.0",
        "content-type": "application/json",
      },
    },
    exception: {
      values: [
        {
          type: "Error",
          value: `connect ECONNREFUSED: ${DATABASE_URL} (key ${ENCRYPTION_KEY}) for rana@example.com`,
          stacktrace: {
            frames: [
              {
                filename: "/app/packages/core/src/db/client.ts",
                function: "connect",
                lineno: 10,
                vars: { password: PASSWORD, smtp: SMTP_URL },
              },
            ],
          },
        },
      ],
    },
    breadcrumbs: [
      { category: "console", message: `mail via ${SMTP_URL}` },
      { category: "http", data: { url: `${CACHE_URL}/0`, method: "GET" } },
    ],
    extra: { job: { attachment: FILE_CONTENT } },
    contexts: { runtime: { name: "node", version: "v24.12.0" } },
  };
}

/** A browser event as the web SDK fills it in by default. */
function browserEvent() {
  return {
    event_id: "e2",
    tags: { user_id: USER_ID, org_id: ORG_ID, request_id: "req-1" },
    user: { id: USER_ID, ip_address: "{{auto}}" },
    request: {
      url: INVITE_LINK,
      headers: {
        "User-Agent": "Mozilla/5.0",
        Referer: `https://media.example.com/reset-password?token=${RESET_TOKEN}`,
      },
    },
    exception: { values: [{ type: "TypeError", value: "x is undefined" }] },
    breadcrumbs: [
      {
        category: "navigation",
        data: { from: INVITE_LINK, to: "/invite" },
      },
      {
        category: "fetch",
        data: {
          url: `/api/invitations/accept?token=${INVITE_TOKEN}`,
          method: "POST",
          status_code: 500,
        },
      },
      {
        category: "console",
        message: `opened /invite#org=1&token=${INVITE_TOKEN}`,
      },
      {
        category: "console",
        message: `reset at https://media.example.com/reset-password/${RESET_TOKEN}`,
      },
    ],
  };
}

/** A pino record as the logs integration sends it. */
function logRecord() {
  return {
    level: "info",
    message: `incoming request ${INVITE_LINK}`,
    attributes: {
      reqId: "req-1",
      "req.method": "POST",
      "req.url": `/api/auth/reset-password?token=${RESET_TOKEN}`,
      "req.remoteAddress": "203.0.113.9",
      "req.headers.authorization": `Bearer ${SESSION_TOKEN}`,
      smtpUrl: SMTP_URL,
      body: FILE_CONTENT,
      note: `password=${PASSWORD}&x=1`,
    },
  };
}

function expectNoneOf(values: readonly string[], scrubbed: unknown): void {
  const json = JSON.stringify(scrubbed);
  for (const value of values) expect(json).not.toContain(value);
}

describe("createScrubber", () => {
  for (const sendPii of [false, true]) {
    describe(`with SENTRY_SEND_PII ${String(sendPii)}`, () => {
      const scrubber = createScrubber({ secrets: SECRETS, sendPii });

      it("never sends a secret from a server event", () => {
        expectNoneOf(NEVER_SENT, scrubber.event(serverEvent()));
      });

      it("never sends a secret from a browser event", () => {
        expectNoneOf(NEVER_SENT, scrubber.event(browserEvent()));
      });

      it("never sends a secret from a log record", () => {
        expectNoneOf(NEVER_SENT, scrubber.log(logRecord()));
      });

      it("never sends a secret from a breadcrumb", () => {
        for (const crumb of [
          ...serverEvent().breadcrumbs,
          ...browserEvent().breadcrumbs,
        ]) {
          expectNoneOf(NEVER_SENT, scrubber.breadcrumb(crumb));
        }
      });

      it("never sends request bodies, cookies or the query string", () => {
        const { request } = scrubber.event(serverEvent()) as {
          request: Record<string, unknown>;
        };
        expect(request).not.toHaveProperty("data");
        expect(request).not.toHaveProperty("cookies");
        expect(request).not.toHaveProperty("query_string");
        expect(request).not.toHaveProperty("env");
      });

      it("keeps only allowed request headers", () => {
        const scrubbed = scrubber.event(serverEvent());
        expect(scrubbed.request.headers).toEqual({
          "user-agent": "Mozilla/5.0",
          "content-type": "application/json",
        });
        expect(scrubber.event(browserEvent()).request.headers).toEqual({
          "User-Agent": "Mozilla/5.0",
        });
      });

      it("cuts file contents and other long strings", () => {
        const scrubbed = scrubber.event(serverEvent());
        const attachment = scrubbed.extra.job.attachment;
        expect(attachment.length).toBeLessThan(MAX_STRING_LENGTH + 20);
        expect(attachment.endsWith("[truncated]")).toBe(true);
        expect(scrubber.log(logRecord()).attributes.body).toBe(FILTERED);
      });

      it("removes local variables from stack frames", () => {
        const frame =
          scrubber.event(serverEvent()).exception.values[0]?.stacktrace
            .frames[0];
        expect(frame).not.toHaveProperty("vars");
        expect(frame?.function).toBe("connect");
      });

      it("keeps the user and organization tags", () => {
        expect(scrubber.event(serverEvent()).tags).toEqual({
          user_id: USER_ID,
          org_id: ORG_ID,
        });
        expect(scrubber.event(browserEvent()).tags.request_id).toBe("req-1");
      });

      it("keeps what is needed to read the error", () => {
        const scrubbed = scrubber.event(serverEvent());
        expect(scrubbed.request.method).toBe("POST");
        expect(scrubbed.request.url).toBe(
          `https://media.example.com/api/auth/reset-password/${FILTERED}`,
        );
        expect(scrubbed.exception.values[0]?.value).toContain(
          "connect ECONNREFUSED",
        );
        expect(scrubbed.contexts).toEqual({
          runtime: { name: "node", version: "v24.12.0" },
        });
        const log = scrubber.log(logRecord());
        expect(log.attributes["req.url"]).toBe("/api/auth/reset-password");
        expect(log.attributes.reqId).toBe("req-1");
      });

      it("does not change what it is given", () => {
        const event = serverEvent();
        scrubber.event(event);
        expect(event).toEqual(serverEvent());
      });
    });
  }

  describe("personal data", () => {
    it("sends only the user's id without SENTRY_SEND_PII", () => {
      const scrubber = createScrubber({ secrets: SECRETS, sendPii: false });
      const scrubbed = scrubber.event(serverEvent());
      expect(scrubbed.user).toEqual({ id: USER_ID });
      expectNoneOf(["203.0.113.9", "rana@example.com", "Rana"], scrubbed);
      expectNoneOf(["203.0.113.9"], scrubber.log(logRecord()));
      expect(scrubber.event(browserEvent()).user).toEqual({ id: USER_ID });
    });

    it("keeps the user's email, name and address with SENTRY_SEND_PII", () => {
      const scrubber = createScrubber({ secrets: SECRETS, sendPii: true });
      expect(scrubber.event(serverEvent()).user).toEqual({
        id: USER_ID,
        email: "rana@example.com",
        username: "Rana",
        ip_address: "203.0.113.9",
      });
      expect(scrubber.log(logRecord()).attributes["req.remoteAddress"]).toBe(
        "203.0.113.9",
      );
    });
  });

  describe("text", () => {
    const scrubber = createScrubber({ sendPii: true });

    it("removes credentials from any URL, even one it was not told about", () => {
      const scrubbed = scrubber.breadcrumb({
        message:
          "failed: amqp://guest:guest-pass@rabbit:5672 and https://u:p@x.io/a",
      });
      expect(scrubbed.message).toBe(
        `failed: amqp://${FILTERED}@rabbit:5672 and https://${FILTERED}@x.io/a`,
      );
    });

    it("replaces secret parameters and keeps the others", () => {
      const scrubbed = scrubber.breadcrumb({
        message: "/a?page=2&access_token=abc&code_verifier=z#org=1&token=def",
      });
      expect(scrubbed.message).toBe(
        `/a?page=2&access_token=${FILTERED}&code_verifier=${FILTERED}#org=1&token=${FILTERED}`,
      );
    });

    it("replaces the one-time code and state of a sign-in callback", () => {
      const scrubbed = scrubber.breadcrumb({
        message: "GET /api/auth/sso/callback?code=c0de&state=st4te&lng=ar",
      });
      expect(scrubbed.message).toBe(
        `GET /api/auth/sso/callback?code=${FILTERED}&state=${FILTERED}&lng=ar`,
      );
    });

    it("replaces a URL-encoded secret", () => {
      const withSecret = createScrubber({
        secrets: ["p@ss word!"],
        sendPii: true,
      });
      expect(
        withSecret.breadcrumb({
          message: `x=${encodeURIComponent("p@ss word!")}`,
        }).message,
      ).toBe(`x=${FILTERED}`);
    });

    it("cuts a cycle instead of looping", () => {
      const crumb: Record<string, unknown> = { message: "m" };
      crumb["self"] = crumb;
      expect(scrubber.breadcrumb(crumb)).toEqual({
        message: "m",
        self: FILTERED,
      });
    });

    it("keeps an object reached twice", () => {
      const shared = { a: 1 };
      expect(scrubber.breadcrumb({ x: shared, y: shared })).toEqual({
        x: { a: 1 },
        y: { a: 1 },
      });
    });
  });

  describe("data the SDKs or our code may add", () => {
    const scrubber = createScrubber({ secrets: SECRETS, sendPii: false });

    it("handles a long string quickly and sends only its start", () => {
      const started = performance.now();
      const scrubbed = scrubber.log({ message: "a".repeat(400_000) });
      expect(performance.now() - started).toBeLessThan(500);
      expect(scrubbed.message.length).toBeLessThan(MAX_STRING_LENGTH + 20);
    });

    it("keeps at most a fixed number of items and fields", () => {
      const many = Array.from({ length: 5000 }, (_, index) => index);
      expect(scrubber.breadcrumb({ data: { many } }).data.many).toHaveLength(
        1000,
      );
    });

    it("never sends bytes", () => {
      const bytes = new TextEncoder().encode("secret file");
      const scrubbed = scrubber.log({
        attributes: {
          upload: Buffer.from("secret file"),
          view: bytes,
          raw: bytes.buffer,
          blob: new Blob(["secret file"]),
        },
      });
      expect(scrubbed.attributes).toEqual({
        upload: FILTERED,
        view: FILTERED,
        raw: FILTERED,
        blob: FILTERED,
      });
    });

    it("reads dotted attribute keys as a whole too", () => {
      const scrubbed = scrubber.log({
        attributes: {
          "client.address": "203.0.113.9",
          "user.name": "Rana",
          "user.username": "rana",
          "url.full": `https://media.example.com/a?invitationId=1#token=${INVITE_TOKEN}`,
          "url.query": "invitationId=1",
          "http.target": "/api/x?page=2",
        },
      });
      expect(scrubbed.attributes).toEqual({
        "client.address": FILTERED,
        "user.name": FILTERED,
        "user.username": FILTERED,
        "url.full": "https://media.example.com/a",
        "url.query": FILTERED,
        "http.target": "/api/x",
      });
    });

    it("removes a person's name anywhere, but keeps other names", () => {
      const scrubbed = scrubber.log({
        member: { name: "Rana", username: "rana", displayName: "R." },
        members: [{ name: "Omar" }],
        job: { name: "email.send" },
        runtime: { name: "node" },
      });
      expect(scrubbed).toEqual({
        member: { name: FILTERED, username: FILTERED, displayName: FILTERED },
        members: [{ name: FILTERED }],
        job: { name: "email.send" },
        runtime: { name: "node" },
      });
    });

    it("removes an Authorization header written as text", () => {
      for (const message of [
        `Request failed: Authorization: Bearer ${SESSION_TOKEN}`,
        `authorization=Basic dXNlcjpwYXNzd29yZA==`,
        `sent bearer ${SESSION_TOKEN} to the server`,
      ]) {
        const scrubbed = scrubber.breadcrumb({ message });
        expect(scrubbed.message).toContain(FILTERED);
        expectNoneOf([SESSION_TOKEN, "dXNlcjpwYXNzd29yZA=="], scrubbed);
      }
    });

    it("removes secrets and personal data from JSON written as text", () => {
      const scrubbed = scrubber.breadcrumb({
        message: `body {"email":"rana@example.com","password":"${PASSWORD}","page":"2"}`,
      });
      expect(scrubbed.message).toBe(
        `body {"email":"${FILTERED}","password":"${FILTERED}","page":"2"}`,
      );
    });

    it("removes an email address that is URL-encoded or a parameter", () => {
      const scrubbed = scrubber.event({
        transaction: "GET /api/x?email=bob%40example.com",
        exception: {
          values: [
            {
              value:
                "Route GET:/api/invitations/preview?email=alice%40example.com&ip=1.2.3.4 not found",
            },
          ],
        },
      });
      expectNoneOf(
        ["bob%40example.com", "alice%40example.com", "1.2.3.4"],
        scrubbed,
      );
    });

    it("scrubs field names too", () => {
      const scrubbed = scrubber.log({
        attempts: { "alice@example.com": 3 },
      });
      expect(scrubbed).toEqual({ attempts: { [FILTERED]: 3 } });
    });
  });
});
