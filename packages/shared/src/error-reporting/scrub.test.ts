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

    it("replaces a secret added after it was made", () => {
      const later = createScrubber({ sendPii: true });
      later.addSecret("setup-tok-91c4e2");
      expect(
        later.log({ message: "Use this setup token: setup-tok-91c4e2 ." })
          .message,
      ).not.toContain("setup-tok-91c4e2");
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

    it("leaves the SDK's own processing data untouched", () => {
      const metadata = {
        dynamicSamplingContext: { trace_id: "t", public_key: "abc123" },
      };
      const scrubbed = scrubber.event({
        message: "m",
        sdkProcessingMetadata: metadata,
        extra: { sdkProcessingMetadata: { api_key: "k" } },
      });
      expect(scrubbed.sdkProcessingMetadata).toBe(metadata);
      // Only at the top: the same name deeper is ordinary data.
      expect(scrubbed.extra.sdkProcessingMetadata.api_key).toBe(FILTERED);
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

    it("removes a basic credential written without the header's name", () => {
      for (const pair of ["user:password", "a:b", "rana:Pa55 word!", "x:ab"]) {
        const credential = Buffer.from(pair.padEnd(6, "x")).toString("base64");
        const { message } = scrubber.breadcrumb({
          message: `sent Basic ${credential} to the server`,
        });
        expect(message).toBe(`sent Basic ${FILTERED} to the server`);
      }
      // Lower-case letters only, and still a pair: `zp` holds the colon.
      expect(scrubber.breadcrumb({ message: "basic yzpoeblub" }).message).toBe(
        `basic ${FILTERED}`,
      );
      expect(
        scrubber.breadcrumb({ message: "authorization: basic validation" })
          .message,
      ).toBe(`authorization: basic ${FILTERED}`);
    });

    it("leaves an ordinary word after basic", () => {
      for (const message of [
        "Basic validation failed",
        "BASIC VALIDATION FAILED",
        "the basic requirements.",
        "a basic username/email check",
        "Basic Authentication: refused",
      ]) {
        expect(scrubber.breadcrumb({ message }).message).toBe(message);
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

  describe("secret names", () => {
    const scrubber = createScrubber({ sendPii: true });
    const secretNames = [
      "key",
      "keys",
      "api_key",
      "apiKey",
      "APIKey",
      "x-api-key",
      "apikey",
      "API_KEY_2",
      "streamkey",
      "keypair",
      "apikeyvalue",
      "accesskeyid",
      "auth",
      "authn",
      "basicAuth",
      "basicauth",
      "authHeader",
      "authtoken",
      "authorization",
      "Proxy-Authorization",
      "authorisation",
      "authentication",
      "req.headers.authorization",
      "OAuth2",
      "oauth_state",
      "token",
      "tokens",
      "tOKEN",
      "accessToken",
      "accesstoken",
      "refresh-token",
      "session%5Ftoken",
      "secret",
      "clientSecret",
      "clientsecret",
      "password",
      "passWord",
      "DBPASSWORD",
      "passwordHash",
      "userpwd",
      "session",
      "sessionid",
      "connect.sid",
      "set-cookie",
      "jwt",
      "id_jwt",
      "SAMLResponse",
      "samlresponse",
      "code_verifier",
      "x-csrf-token",
      "xsrf",
      "awsCredentials",
      "sentryDsn",
      "smtpUrl",
      "DATABASE_URL",
      "cacheUrl",
    ];
    const ordinaryNames = [
      "author",
      "authors",
      "authority",
      "authored_at",
      "coAuthor",
      "authentic",
      "keyboard",
      "keyboardLayout",
      "keyword",
      "keywords",
      "keyframes",
      "monkey",
      "valkey",
      "valkeyVersion",
      "secretary",
      "possession",
      "tokenizer",
    ];

    it("replaces the value of a key when one of its words is secret", () => {
      for (const name of secretNames) {
        expect(scrubber.log({ attributes: { [name]: "v4lue" } })).toEqual({
          attributes: { [name]: FILTERED },
        });
        expect(
          scrubber.breadcrumb({ message: `{"${name}":"v4lue"}` }).message,
        ).toBe(`{"${name}":"${FILTERED}"}`);
        expect(
          scrubber.breadcrumb({ message: `/a?page=2&${name}=v4lue` }).message,
        ).toBe(`/a?page=2&${name}=${FILTERED}`);
      }
    });

    it("keeps a key that only contains the letters of a secret word", () => {
      for (const name of ordinaryNames) {
        const attributes = { [name]: "value" };
        expect(scrubber.log({ attributes })).toEqual({ attributes });
        for (const message of [
          `{"${name}":"value"}`,
          `/a?${name}=value&page=2`,
        ]) {
          expect(scrubber.breadcrumb({ message }).message).toBe(message);
        }
      }
    });

    it("keeps the versions of an event's modules, and only versions", () => {
      const modules = {
        "better-auth": "1.7.29",
        "@better-auth/sso": "1.8.0-beta.2",
        jsonwebtoken: "9.0.2",
      };
      expect(scrubber.event({ modules }).modules).toEqual(modules);
      expect(
        scrubber.event({
          modules: { "better-auth": "s3cret" },
          extra: { modules: { auth: "1.7.29" } },
        }),
      ).toEqual({
        modules: { "better-auth": FILTERED },
        extra: { modules: { auth: FILTERED } },
      });
    });
  });

  describe("free text", () => {
    const scrubber = createScrubber({ sendPii: false });
    const withPii = createScrubber({ sendPii: true });

    it("replaces the value after a secret word in prose", () => {
      for (const [message, expected] of [
        [
          "Invalid login for 42 with password hunter2-correct-horse",
          `Invalid login for 42 with password ${FILTERED}`,
        ],
        ["token is inv_tok_AbCdEf123456", `token is ${FILTERED}`],
        ["passwd: s3cr3t!", `passwd: ${FILTERED}`],
        ["the secret=abc was wrong", `the secret=${FILTERED} was wrong`],
        ["api key xyz-123, retrying", `api key ${FILTERED}, retrying`],
        ["API_KEY = xyz-123", `API_KEY = ${FILTERED}`],
        ["password: swordfish", `password: ${FILTERED}`],
        ["password is Hunter2", `password is ${FILTERED}`],
        ["password is letmein", `password is ${FILTERED}`],
        ["login with password swordfish", `login with password ${FILTERED}`],
        ["token abcdefghij", `token ${FILTERED}`],
      ] as const) {
        expect(withPii.breadcrumb({ message }).message).toBe(expected);
      }
    });

    it("leaves a plain word after a secret word in a sentence", () => {
      for (const message of [
        "password reset email sent",
        "the token expired",
        "Token Expired for this session",
        "password is required",
        "the password was wrong",
      ]) {
        expect(withPii.breadcrumb({ message }).message).toBe(message);
      }
    });

    it("replaces IPv4 and IPv6 addresses without SENTRY_SEND_PII", () => {
      for (const [message, expected] of [
        ["client 203.0.113.9 said hi", `client ${FILTERED} said hi`],
        ["from 203.0.113.9:443", `from ${FILTERED}:443`],
        ["peer 2001:db8::1 closed", `peer ${FILTERED} closed`],
        [
          "peer 2001:0db8:0000:0000:0000:ff00:0042:8329 closed",
          `peer ${FILTERED} closed`,
        ],
        ["mapped ::ffff:203.0.113.9", `mapped ${FILTERED}`],
        ["loopback ::1", `loopback ${FILTERED}`],
      ] as const) {
        expect(scrubber.breadcrumb({ message }).message).toBe(expected);
        expect(withPii.breadcrumb({ message }).message).toBe(message);
      }
    });

    it("removes the bound values of a failed query, in a message and a stack", () => {
      const message =
        'Failed query: insert into "auth"."session" ("token") values ($1)\nparams: tok-value-1,line two';
      const stack = `Error: ${message}\n    at insert (db.ts:1:1)`;
      expect(scrubber.log({ message }).message).toBe(
        `Failed query: insert into "auth"."session" ("token") values ($1)\nparams: ${FILTERED}`,
      );
      const scrubbed = scrubber.log({ stack }).stack;
      expect(scrubbed).not.toContain("tok-value-1");
      expect(scrubbed).toContain("\n    at insert (db.ts:1:1)");
    });

    it("leaves versions, times and names alone", () => {
      for (const message of [
        "at node_modules/.bun/fastify@5.12.8/node_modules/fastify/fastify.js:85:3",
        "Bun 1.4.5 on Node.js v24.12.0, pino 10.4.0",
        "@sentry/node@11.28.0 started at 12:30:45",
        // V8's version, as Node.js reports it on every event and span.
        "13.6.233.10-node.20",
        "std::vec and Foo::bar",
      ]) {
        expect(scrubber.breadcrumb({ message }).message).toBe(message);
      }
    });
  });

  describe("never throws", () => {
    const scrubber = createScrubber({ secrets: SECRETS, sendPii: false });

    it("replaces what is nested too deep", () => {
      let deep: Record<string, unknown> = { leaf: "x" };
      for (let level = 0; level < 100_000; level++) deep = { next: deep };
      const scrubbed = scrubber.log({ attributes: { deep } });
      let node: unknown = scrubbed.attributes.deep;
      let levels = 0;
      while (typeof node === "object" && node !== null) {
        node = (node as Record<string, unknown>)["next"];
        levels++;
      }
      expect(node).toBe(FILTERED);
      expect(levels).toBeLessThan(40);
    });

    it("replaces a property that cannot be read and keeps the others", () => {
      const attributes = {
        ok: "kept",
        get broken(): string {
          throw new Error("no");
        },
      };
      expect(scrubber.log({ attributes }).attributes).toEqual({
        ok: "kept",
        broken: FILTERED,
      });
    });

    it("replaces an object whose fields cannot be listed", () => {
      const hostile = new Proxy(
        {},
        {
          ownKeys() {
            throw new Error("no");
          },
        },
      );
      expect(scrubber.log({ hostile, ok: 1 })).toEqual({
        hostile: FILTERED,
        ok: 1,
      });
    });

    it("scrubs an event whose user cannot be read", () => {
      const event = {
        tags: { org_id: ORG_ID },
        get user(): unknown {
          throw new Error("no");
        },
      };
      expect(scrubber.event(event)).toEqual({
        tags: { org_id: ORG_ID },
        user: FILTERED,
      });
    });
  });
});
