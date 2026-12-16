// "Send a test email to me" (#104): a short email to the owner's own
// address, in their profile language, sent in the request with no
// transaction open. It answers with a stable code, never the server's reply.
import {
  type EmailStatus,
  type Locale,
  TEST_EMAIL_COOLDOWN_SECONDS,
  TEST_EMAIL_TIMEOUT_SECONDS,
} from "@mediaapp/shared";
import type { Cache, CacheErrorReporter } from "../cache.ts";
import { CoreError } from "../errors.ts";
import type { EmailConfig } from "./config.ts";
import { createSmtpTransport } from "./smtp.ts";
import {
  EmailError,
  type EmailMessage,
  type EmailTransport,
} from "./transport.ts";

/** The install's email, as the API holds it. */
export interface EmailService {
  status: EmailStatus;
  /** Present only while the status is `configured`. */
  transport?: EmailTransport;
  /** The sender's domain, for Message-IDs. Present with `transport`. */
  domain?: string;
}

/** The email service for the configuration read at startup. */
export function emailServiceFor(config: EmailConfig): EmailService {
  return config.status === "configured"
    ? {
        status: "configured",
        transport: createSmtpTransport(config),
        domain: config.from.address.slice(
          config.from.address.lastIndexOf("@") + 1,
        ),
      }
    : { status: config.status };
}

/** The test email's words. Plain text, so nothing in it needs escaping. */
const TEST_EMAIL: Record<Locale, { subject: string; text: string }> = {
  en: {
    subject: "MediaApp test email",
    text: [
      "This is a test email from MediaApp.",
      "",
      "It reached you, so this MediaApp install can send email.",
    ].join("\n"),
  },
  ar: {
    subject: "رسالة اختبار من MediaApp",
    text: [
      "هذه رسالة اختبار من MediaApp.",
      "",
      "وصولها إليك يعني أن تثبيت MediaApp هذا يستطيع إرسال البريد.",
    ].join("\n"),
  },
};

/** The test email to one address, in the given language. */
export function testEmailMessage(to: string, locale: Locale): EmailMessage {
  return {
    to,
    ...TEST_EMAIL[locale],
    headers: { "Auto-Submitted": "auto-generated" },
  };
}

/**
 * What the log may say about a test email: the outcome, the failed step,
 * the SMTP reply code and the library's error code. Never an address, a
 * body or a configuration value.
 */
export type TestEmailOutcome =
  | { outcome: "sent" }
  | { outcome: "timeout" }
  | {
      outcome: "failed";
      step: EmailError["step"];
      replyCode?: number;
      reason?: string;
    };

export interface TestEmailOptions {
  /** Given up after this long. */
  timeoutMs?: number;
  /** Told how it went, for the log. */
  onOutcome?: (outcome: TestEmailOutcome) => void;
}

/**
 * Sends the test email. Throws a `CoreError`: `error.email.not_configured`
 * without a transport, `error.email.timeout` after the timeout, and
 * `error.email.<step>` with the step and the SMTP reply code when the
 * server refuses it.
 */
export async function sendTestEmail(
  transport: EmailTransport | undefined,
  recipient: { address: string; locale: Locale },
  options: TestEmailOptions = {},
): Promise<void> {
  if (!transport) throw new CoreError("error.email.not_configured", 409);
  const { timeoutMs = TEST_EMAIL_TIMEOUT_SECONDS * 1000, onOutcome } = options;
  const sending = transport.send(
    testEmailMessage(recipient.address, recipient.locale),
  );
  // A send that outlives the timeout still settles later; nothing waits.
  sending.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const result = await Promise.race([sending, timeout]);
    if (result === "timeout") {
      onOutcome?.({ outcome: "timeout" });
      throw new CoreError("error.email.timeout", 504);
    }
    onOutcome?.({ outcome: "sent" });
  } catch (error) {
    if (!(error instanceof EmailError)) throw error;
    onOutcome?.({
      outcome: "failed",
      step: error.step,
      ...(error.replyCode !== undefined ? { replyCode: error.replyCode } : {}),
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
    });
    throw new CoreError(error.code, 502, {
      step: error.step,
      ...(error.replyCode !== undefined ? { replyCode: error.replyCode } : {}),
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Spaces out what one person may do, such as sending a test email. */
export interface Cooldown {
  /**
   * Starts the wait for `key` and answers 0, or, while an earlier wait is
   * still running, answers how many seconds are left of it.
   */
  take(key: string): Promise<number>;
}

/**
 * A cooldown kept in Valkey, so it holds across API instances. While Valkey
 * is unreachable it falls back to this process's memory.
 */
export function createCooldown(options: {
  cache: Cache;
  /** Keys are `<prefix><key>`. */
  prefix: string;
  seconds?: number;
  onCacheError?: CacheErrorReporter | undefined;
  now?: () => number;
}): Cooldown {
  const {
    cache,
    prefix,
    seconds = TEST_EMAIL_COOLDOWN_SECONDS,
    onCacheError,
    now = Date.now,
  } = options;
  const ms = seconds * 1000;
  const local = new Map<string, number>();
  const left = (until: number) =>
    Math.max(1, Math.ceil((until - now()) / 1000));

  const takeLocally = (name: string) => {
    const time = now();
    for (const [key, until] of local) if (until <= time) local.delete(key);
    const until = local.get(name);
    if (until !== undefined) return left(until);
    local.set(name, time + ms);
    return 0;
  };

  return {
    async take(key) {
      const name = `${prefix}${key}`;
      try {
        if ((await cache.set(name, "1", "PX", ms, "NX")) === "OK") return 0;
        const remaining = await cache.pttl(name);
        return remaining > 0 ? Math.ceil(remaining / 1000) : 1;
      } catch (error) {
        onCacheError?.("cooldown", error);
        return takeLocally(name);
      }
    },
  };
}
