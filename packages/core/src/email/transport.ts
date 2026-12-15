import type { ErrorCode } from "@mediaapp/shared";

/** One email to one recipient. The sender is the install's `EMAIL_FROM`. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** The Message-ID header, such as `<delivery-id@example.com>`. */
  messageId?: string;
  headers?: Readonly<Record<string, string>>;
}

/**
 * Sends email. The sending job and the test button depend only on this, so
 * tests pass in a fake.
 */
export interface EmailTransport {
  /** Throws an `EmailError` when the message is not accepted. */
  send(message: EmailMessage): Promise<{ messageId: string }>;
}

/** Where a send failed, in the order a send goes through them. */
export const EMAIL_STEPS = [
  "connect",
  "tls",
  "auth",
  "sender",
  "recipient",
  "message",
] as const;
export type EmailStep = (typeof EMAIL_STEPS)[number];

/**
 * A send that failed. `temporary` failures (4xx replies, timeouts, lost
 * connections) may succeed on a later attempt; the others will not. Carries
 * no server reply text, no address and no configuration value, so it can be
 * logged as it is.
 */
export class EmailError extends Error {
  override name = "EmailError";

  readonly code: ErrorCode;
  readonly step: EmailStep;
  readonly temporary: boolean;
  /** The SMTP reply code, when the server sent one. */
  readonly replyCode: number | undefined;
  /** The library's error code, such as `EDNS`, for the log. */
  readonly reason: string | undefined;

  constructor(
    step: EmailStep,
    temporary: boolean,
    details: { replyCode?: number; reason?: string } = {},
  ) {
    super(`error.email.${step}`);
    this.code = `error.email.${step}`;
    this.step = step;
    this.temporary = temporary;
    this.replyCode = details.replyCode;
    this.reason = details.reason;
  }
}
