import { readEmailConfig } from "./config.ts";
import {
  SMTP_TIMEOUTS,
  createSmtpTransport,
  toEmailError,
  type SmtpClientFactory,
  type SmtpClientOptions,
} from "./smtp.ts";
import { EmailError, type EmailMessage } from "./transport.ts";

function configFor(smtpUrl: string) {
  const config = readEmailConfig({
    SMTP_URL: smtpUrl,
    EMAIL_FROM: "MediaApp <noreply@example.com>",
  });
  if (config.status !== "configured") throw new Error(config.status);
  return config;
}

/** A library error as nodemailer shapes it. */
function libraryError(fields: Record<string, unknown>): Error {
  return Object.assign(new Error("failed"), fields);
}

const message = {
  to: "ana@example.com",
  subject: "Hello",
  text: "Hello, Ana.",
  html: "<p>Hello, Ana.</p>",
  messageId: "<delivery-1@example.com>",
  headers: { "Auto-Submitted": "auto-generated" },
};

describe("createSmtpTransport", () => {
  it("hands the parsed URL, the timeouts and logging off to the client", () => {
    const createClient = vi.fn<SmtpClientFactory>(() => ({
      sendMail: vi.fn(),
    }));
    createSmtpTransport(configFor("smtps://user:pa%3Ass@mail.example.com"), {
      createClient,
    });
    expect(createClient).toHaveBeenCalledWith({
      host: "mail.example.com",
      port: 465,
      secure: true,
      requireTLS: false,
      ignoreTLS: false,
      tls: { rejectUnauthorized: true },
      auth: { user: "user", pass: "pa:ss" },
      ...SMTP_TIMEOUTS,
      logger: false,
      debug: false,
    });
  });

  it("maps smtp:// with tls=off and tls=unverified", () => {
    const seen: SmtpClientOptions[] = [];
    const createClient = (options: SmtpClientOptions) => {
      seen.push(options);
      return { sendMail: vi.fn() };
    };
    createSmtpTransport(configFor("smtp://relay.internal:25?tls=off"), {
      createClient,
    });
    createSmtpTransport(configFor("smtp://mail.example.com?tls=unverified"), {
      createClient,
    });
    expect(seen[0]).toMatchObject({
      secure: false,
      requireTLS: false,
      ignoreTLS: true,
    });
    expect(seen[0]).not.toHaveProperty("auth");
    expect(seen[1]).toMatchObject({
      secure: false,
      requireTLS: true,
      ignoreTLS: false,
      tls: { rejectUnauthorized: false },
    });
  });

  it("sends from EMAIL_FROM and returns the Message-ID", async () => {
    const sendMail = vi.fn(async () => ({
      messageId: "<delivery-1@example.com>",
    }));
    const transport = createSmtpTransport(
      configFor("smtp://mail.example.com"),
      {
        createClient: () => ({ sendMail }),
      },
    );
    await expect(transport.send(message)).resolves.toEqual({
      messageId: "<delivery-1@example.com>",
    });
    expect(sendMail).toHaveBeenCalledWith({
      ...message,
      from: { name: "MediaApp", address: "noreply@example.com" },
      to: { address: "ana@example.com" },
    });
  });

  it("sends nothing to more than one recipient, or with a line break", async () => {
    const sendMail = vi.fn(async () => ({ messageId: "<x@example.com>" }));
    const transport = createSmtpTransport(
      configFor("smtp://mail.example.com"),
      {
        createClient: () => ({ sendMail }),
      },
    );
    const refused: [Partial<EmailMessage>, string][] = [
      [{ to: "ana@example.com, ben@example.org" }, "recipient"],
      [{ to: "Ana <ana@example.com>" }, "recipient"],
      [{ to: "ana@example.com\r\nBcc: ben@example.org" }, "recipient"],
      [{ subject: "Hello\r\nBcc: ben@example.org" }, "message"],
      [{ messageId: "<x@example.com>\nBcc: ben@example.org" }, "message"],
      [{ headers: { "X-Note": "a\r\nBcc: ben@example.org" } }, "message"],
      [{ headers: { "X-Note\nBcc": "ben@example.org" } }, "message"],
    ];
    for (const [change, step] of refused) {
      const error: unknown = await transport
        .send({ ...message, ...change })
        .catch((e) => e);
      expect(error).toBeInstanceOf(EmailError);
      expect(error).toMatchObject({ step, temporary: false });
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("throws an EmailError without the server's reply text", async () => {
    const transport = createSmtpTransport(
      configFor("smtp://mail.example.com"),
      {
        createClient: () => ({
          sendMail: async () => {
            throw libraryError({
              code: "EENVELOPE",
              command: "RCPT TO",
              response: "550 5.1.1 <ana@example.com> unknown",
              responseCode: 550,
            });
          },
        }),
      },
    );
    const error: unknown = await transport.send(message).catch((e) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error).toMatchObject({
      code: "error.email.recipient",
      step: "recipient",
      temporary: false,
      replyCode: 550,
    });
    expect(JSON.stringify(error)).not.toContain("ana@example.com");
    expect((error as Error).message).not.toContain("ana@example.com");
  });
});

describe("toEmailError", () => {
  const cases: [string, Record<string, unknown>, string, boolean][] = [
    [
      "a missing intermediate certificate",
      {
        code: "ESOCKET",
        originalCode: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        command: "CONN",
      },
      "tls",
      false,
    ],
    [
      "a TLS protocol error",
      { code: "ESOCKET", originalCode: "EPROTO", command: "CONN" },
      "tls",
      false,
    ],
    [
      "a server that goes silent after sign-in",
      { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" },
      "message",
      true,
    ],
    [
      "a message over the size limit",
      { code: "EMESSAGE", command: "MAIL FROM" },
      "message",
      false,
    ],
    [
      "a refused DATA command",
      { code: "EENVELOPE", command: "DATA", responseCode: 554 },
      "message",
      false,
    ],
    [
      "a host that does not resolve",
      { code: "EDNS", command: "CONN" },
      "connect",
      true,
    ],
    [
      "a refused connection",
      { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN" },
      "connect",
      true,
    ],
    [
      "no greeting in time",
      { code: "ETIMEDOUT", timeoutType: "GREETING_TIMEOUT", command: "CONN" },
      "connect",
      true,
    ],
    [
      "a server that closes with 421",
      { code: "ECONNECTION", command: "EHLO", responseCode: 421 },
      "connect",
      true,
    ],
    [
      "an untrusted certificate",
      {
        code: "ESOCKET",
        originalCode: "DEPTH_ZERO_SELF_SIGNED_CERT",
        command: "CONN",
      },
      "tls",
      false,
    ],
    [
      "STARTTLS refused",
      { code: "ETLS", command: "STARTTLS", responseCode: 454 },
      "tls",
      true,
    ],
    [
      "a TLS upgrade that times out",
      { code: "ETIMEDOUT", timeoutType: "UPGRADE_TIMEOUT" },
      "tls",
      true,
    ],
    ["a TLS handshake error", { code: "ETLS", command: "CONN" }, "tls", false],
    [
      "refused credentials",
      { code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 },
      "auth",
      false,
    ],
    [
      "a temporary sign-in failure",
      { code: "EAUTH", command: "AUTH PLAIN", responseCode: 454 },
      "auth",
      true,
    ],
    [
      "a refused sender",
      { code: "EENVELOPE", command: "MAIL FROM", responseCode: 553 },
      "sender",
      false,
    ],
    [
      "a greylisted recipient",
      { code: "EENVELOPE", command: "RCPT TO", responseCode: 451 },
      "recipient",
      true,
    ],
    [
      "a refused message",
      { code: "EMESSAGE", command: "DATA", responseCode: 554 },
      "message",
      false,
    ],
    ["an unknown error", {}, "message", false],
  ];
  for (const [name, fields, step, temporary] of cases) {
    it(`reports ${name} as ${step}, ${temporary ? "temporary" : "permanent"}`, () => {
      const error = toEmailError(libraryError(fields));
      expect(error.step).toBe(step);
      expect(error.code).toBe(`error.email.${step}`);
      expect(error.temporary).toBe(temporary);
    });
  }
});

describe("the SMTP transport against a real lookup", () => {
  it("reports a host that does not resolve as the connect step", async () => {
    // `.invalid` never resolves (RFC 2606), so this needs no network.
    const transport = createSmtpTransport(
      configFor("smtp://mail.invalid:2525"),
      {
        timeouts: {
          connectionTimeout: 3_000,
          greetingTimeout: 1_000,
          dnsTimeout: 2_000,
          socketTimeout: 3_000,
        },
      },
    );
    const started = Date.now();
    const error: unknown = await transport.send(message).catch((e) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error).toMatchObject({
      code: "error.email.connect",
      step: "connect",
      temporary: true,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);
});
