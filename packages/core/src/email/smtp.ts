// The SMTP transport, built from `SMTP_URL` and `EMAIL_FROM` with nodemailer.
import { createTransport } from "nodemailer";
import {
  isPlainAddress,
  type EmailSender,
  type SmtpSettings,
} from "./config.ts";
import {
  EmailError,
  type EmailMessage,
  type EmailStep,
  type EmailTransport,
} from "./transport.ts";

/**
 * How long each wait may take, in milliseconds. Short, so a host that does
 * not resolve or answer fails fast at the connect step, well inside the
 * test button's 15 seconds.
 */
export interface SmtpTimeouts {
  /** Setting up the connection as a whole: DNS, TCP, greeting and STARTTLS. */
  connectionTimeout: number;
  /** The server's greeting, and a STARTTLS handshake. */
  greetingTimeout: number;
  /** The DNS lookup. */
  dnsTimeout: number;
  /** Silence on an open connection. */
  socketTimeout: number;
}

export const SMTP_TIMEOUTS: SmtpTimeouts = {
  connectionTimeout: 10_000,
  greetingTimeout: 5_000,
  dnsTimeout: 5_000,
  socketTimeout: 30_000,
};

/** The options the transport hands to the SMTP client. */
export interface SmtpClientOptions extends SmtpTimeouts {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  ignoreTLS: boolean;
  tls: { rejectUnauthorized: boolean };
  auth?: { user: string; pass: string };
  /** Always off: it would write the sign-in exchange to the log. */
  logger: false;
  debug: false;
}

export interface SmtpClient {
  sendMail(mail: {
    from: EmailSender;
    /** An object, so the library never reads it as a list of addresses. */
    to: { address: string };
    subject: string;
    text: string;
    html?: string;
    messageId?: string;
    headers?: Readonly<Record<string, string>>;
  }): Promise<{ messageId: string }>;
}

export type SmtpClientFactory = (options: SmtpClientOptions) => SmtpClient;

const createNodemailerClient: SmtpClientFactory = (options) =>
  createTransport(options);

/** Library codes that mean the connection itself failed. */
const CONNECTION_CODES = new Set([
  "EDNS",
  "ECONNECTION",
  "ESOCKET",
  "ETIMEDOUT",
  "EPROTOCOL",
]);

/**
 * Socket errors from the network. Any other socket error comes from the TLS
 * handshake or the certificate check, such as
 * `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `EPROTO`.
 */
const NETWORK_ERRORS = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "EADDRNOTAVAIL",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

interface LibraryError {
  code?: unknown;
  originalCode?: unknown;
  command?: unknown;
  responseCode?: unknown;
  timeoutType?: unknown;
}

function stepOf(
  code: string,
  original: string,
  command: string,
  timeoutType: unknown,
): EmailStep {
  if (
    code === "ETLS" ||
    code === "EREQUIRETLS" ||
    timeoutType === "UPGRADE_TIMEOUT" ||
    (code === "ESOCKET" && original !== "" && !NETWORK_ERRORS.has(original))
  ) {
    return "tls";
  }
  // Silence on an open session. Setting up has its own waits, which end
  // sooner, so this comes after sign-in, most often while sending the body.
  if (timeoutType === "SOCKET_TIMEOUT") return "message";
  if (CONNECTION_CODES.has(code)) return "connect";
  // Before the command: a message over the server's size limit is refused
  // at MAIL FROM, and that is not the sender's fault.
  if (code === "EMESSAGE" || command.startsWith("DATA")) return "message";
  if (code === "EAUTH" || code === "ENOAUTH" || command.startsWith("AUTH")) {
    return "auth";
  }
  if (command.startsWith("STARTTLS")) return "tls";
  if (command.startsWith("MAIL")) return "sender";
  if (command.startsWith("RCPT") || code === "EENVELOPE") return "recipient";
  return "message";
}

/**
 * Turns a nodemailer error into an `EmailError`: the step that failed and
 * whether a later attempt may succeed. Keeps none of the server's reply
 * text, which can quote addresses.
 */
export function toEmailError(error: unknown): EmailError {
  if (error instanceof EmailError) return error;
  const fields: LibraryError =
    typeof error === "object" && error !== null ? error : {};
  const code = typeof fields.code === "string" ? fields.code : "";
  const original =
    typeof fields.originalCode === "string" ? fields.originalCode : "";
  const command =
    typeof fields.command === "string" ? fields.command.toUpperCase() : "";
  const replyCode =
    typeof fields.responseCode === "number" ? fields.responseCode : undefined;
  const step = stepOf(code, original, command, fields.timeoutType);
  // A reply's class decides: 4xx may pass later, 5xx will not. Without a
  // reply, a lost connection or a timeout may pass later.
  const temporary =
    replyCode !== undefined
      ? replyCode < 500
      : step !== "tls"
        ? CONNECTION_CODES.has(code)
        : fields.timeoutType !== undefined;
  return new EmailError(step, temporary, {
    ...(replyCode !== undefined ? { replyCode } : {}),
    ...(code ? { reason: code } : {}),
  });
}

const LINE_BREAK = /[\r\n]/;

/**
 * Refuses a message that could reach more than one recipient or add headers
 * of its own, before anything is sent: one email goes to one recipient.
 */
function checkMessage(message: EmailMessage): void {
  if (!isPlainAddress(message.to)) {
    throw new EmailError("recipient", false);
  }
  const fields = [
    message.subject,
    message.messageId ?? "",
    ...Object.entries(message.headers ?? {}).flat(),
  ];
  if (fields.some((field) => LINE_BREAK.test(field))) {
    throw new EmailError("message", false);
  }
}

export interface SmtpTransportOptions {
  /** Replaced in tests. */
  createClient?: SmtpClientFactory;
  timeouts?: SmtpTimeouts;
}

/** The SMTP `EmailTransport`, for an install whose email is configured. */
export function createSmtpTransport(
  config: { smtp: SmtpSettings; from: EmailSender },
  options: SmtpTransportOptions = {},
): EmailTransport {
  const { smtp, from } = config;
  const client = (options.createClient ?? createNodemailerClient)({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTLS,
    ignoreTLS: smtp.ignoreTLS,
    tls: { rejectUnauthorized: smtp.rejectUnauthorized },
    ...(smtp.auth ? { auth: { ...smtp.auth } } : {}),
    ...(options.timeouts ?? SMTP_TIMEOUTS),
    logger: false,
    debug: false,
  });
  return {
    async send(message: EmailMessage) {
      checkMessage(message);
      try {
        const sent = await client.sendMail({
          ...message,
          from,
          to: { address: message.to },
        });
        return { messageId: sent.messageId };
      } catch (error) {
        throw toEmailError(error);
      }
    },
  };
}
