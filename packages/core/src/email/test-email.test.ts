import type { Cache } from "../cache.ts";
import { CoreError } from "../errors.ts";
import { readEmailConfig } from "./config.ts";
import {
  createCooldown,
  emailServiceFor,
  sendTestEmail,
  testEmailMessage,
} from "./test-email.ts";
import { EmailError, type EmailTransport } from "./transport.ts";

const recipient = { address: "owner@example.com", locale: "en" } as const;

function transportThat(send: EmailTransport["send"]) {
  return { send: vi.fn(send) };
}

async function refusal(promise: Promise<unknown>): Promise<CoreError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CoreError) return error;
    throw error;
  }
  throw new Error("It was not refused.");
}

describe("emailServiceFor", () => {
  it("has a transport only while email is configured", () => {
    const configured = emailServiceFor(
      readEmailConfig({
        SMTP_URL: "smtps://user:secret@mail.example.com",
        EMAIL_FROM: "noreply@example.com",
      }),
    );
    expect(configured.status).toBe("configured");
    expect(configured.transport).toBeDefined();
    expect(configured.domain).toBe("example.com");

    expect(emailServiceFor(readEmailConfig({}))).toEqual({
      status: "not_configured",
    });
    expect(
      emailServiceFor(
        readEmailConfig({ SMTP_URL: "http://x", EMAIL_FROM: "a@b" }),
      ),
    ).toEqual({ status: "invalid" });
  });
});

describe("testEmailMessage", () => {
  it("writes to the one address, in the language given, marked automatic", () => {
    const en = testEmailMessage("owner@example.com", "en");
    const ar = testEmailMessage("owner@example.com", "ar");
    expect(en).toMatchObject({
      to: "owner@example.com",
      subject: "MediaApp test email",
      headers: { "Auto-Submitted": "auto-generated" },
    });
    expect(ar.to).toBe("owner@example.com");
    expect(ar.subject).toMatch(/[؀-ۿ]/);
    expect(ar.text).toMatch(/[؀-ۿ]/);
    expect(ar.headers).toEqual(en.headers);
  });
});

describe("sendTestEmail", () => {
  it("sends one message and tells the outcome", async () => {
    const transport = transportThat(async () => ({ messageId: "<1@x>" }));
    const onOutcome = vi.fn();
    await sendTestEmail(transport, recipient, { onOutcome });
    expect(transport.send).toHaveBeenCalledTimes(1);
    expect(transport.send.mock.calls[0]?.[0].to).toBe("owner@example.com");
    expect(onOutcome).toHaveBeenCalledWith({ outcome: "sent" });
  });

  it("refuses with not_configured without a transport", async () => {
    const error = await refusal(sendTestEmail(undefined, recipient));
    expect(error.toJSON()).toEqual({
      code: "error.email.not_configured",
      params: {},
    });
    expect(error.status).toBe(409);
  });

  it("answers with the failed step and reply code, never the reply text", async () => {
    const transport = transportThat(async () => {
      throw new EmailError("auth", false, { replyCode: 535, reason: "EAUTH" });
    });
    const onOutcome = vi.fn();
    const error = await refusal(
      sendTestEmail(transport, recipient, { onOutcome }),
    );
    expect(error.status).toBe(502);
    expect(error.toJSON()).toEqual({
      code: "error.email.auth",
      params: { step: "auth", replyCode: 535 },
    });
    expect(onOutcome).toHaveBeenCalledWith({
      outcome: "failed",
      step: "auth",
      replyCode: 535,
      reason: "EAUTH",
    });
  });

  it("leaves the reply code out when the server sent none", async () => {
    const transport = transportThat(async () => {
      throw new EmailError("connect", true, { reason: "EDNS" });
    });
    const error = await refusal(sendTestEmail(transport, recipient));
    expect(error.toJSON()).toEqual({
      code: "error.email.connect",
      params: { step: "connect" },
    });
  });

  it("gives up after the timeout", async () => {
    const transport = transportThat(() => new Promise(() => undefined));
    const onOutcome = vi.fn();
    const error = await refusal(
      sendTestEmail(transport, recipient, { timeoutMs: 10, onOutcome }),
    );
    expect(error.status).toBe(504);
    expect(error.toJSON()).toEqual({
      code: "error.email.timeout",
      params: {},
    });
    expect(onOutcome).toHaveBeenCalledWith({ outcome: "timeout" });
  });

  it("does not hide an error that is not an email failure", async () => {
    const transport = transportThat(async () => {
      throw new TypeError("bug");
    });
    await expect(sendTestEmail(transport, recipient)).rejects.toThrow("bug");
  });
});

describe("createCooldown", () => {
  /** A cache that keeps keys with their expiry in a map. */
  function fakeCache(clock: { now: number }) {
    const keys = new Map<string, number>();
    return {
      keys,
      cache: {
        set: vi.fn(
          async (key: string, _value: string, _px: string, ms: number) => {
            const until = keys.get(key);
            if (until !== undefined && until > clock.now) return null;
            keys.set(key, clock.now + ms);
            return "OK";
          },
        ),
        pttl: vi.fn(async (key: string) => (keys.get(key) ?? 0) - clock.now),
      } as unknown as Cache,
    };
  }

  it("lets one through, then answers the seconds left, per key", async () => {
    const clock = { now: 0 };
    const { cache, keys } = fakeCache(clock);
    const cooldown = createCooldown({
      cache,
      prefix: "test:",
      seconds: 30,
      now: () => clock.now,
    });
    expect(await cooldown.take("ana")).toBe(0);
    expect([...keys.keys()]).toEqual(["test:ana"]);
    clock.now = 10_500;
    expect(await cooldown.take("ana")).toBe(20);
    expect(await cooldown.take("omar")).toBe(0);
    clock.now = 30_000;
    expect(await cooldown.take("ana")).toBe(0);
  });

  it("falls back to memory while Valkey is unreachable", async () => {
    const clock = { now: 0 };
    const failing = {
      set: vi.fn(async () => {
        throw new Error("down");
      }),
    } as unknown as Cache;
    const onCacheError = vi.fn();
    const cooldown = createCooldown({
      cache: failing,
      prefix: "test:",
      seconds: 30,
      onCacheError,
      now: () => clock.now,
    });
    expect(await cooldown.take("ana")).toBe(0);
    clock.now = 29_001;
    expect(await cooldown.take("ana")).toBe(1);
    clock.now = 30_000;
    expect(await cooldown.take("ana")).toBe(0);
    expect(onCacheError).toHaveBeenCalledWith("cooldown", expect.any(Error));
  });
});
