// Outgoing email is configured once for the whole install, in `SMTP_URL` and
// `EMAIL_FROM`. Unlike the other boot values, a missing or invalid value
// never stops boot: email is then off, and its status says why.
import { isIP } from "node:net";
import { domainToASCII } from "node:url";

/** The SMTP server, as read from `SMTP_URL`. */
export interface SmtpSettings {
  host: string;
  port: number;
  /** `smtps://`: TLS from the first byte. */
  secure: boolean;
  /** `smtp://`: the server must offer STARTTLS. Off with `?tls=off`. */
  requireTLS: boolean;
  /** `smtp://...?tls=off`: never upgrade to TLS. */
  ignoreTLS: boolean;
  /** `?tls=unverified`: accept a certificate that cannot be verified. */
  rejectUnauthorized: boolean;
  /** Absent for relays that need no sign-in. Never log it. */
  auth?: { user: string; pass: string };
}

/** The sender, as read from `EMAIL_FROM`. */
export interface EmailSender {
  address: string;
  name?: string;
}

export type EmailVariable = "SMTP_URL" | "EMAIL_FROM";

export type EmailConfig =
  | { status: "configured"; smtp: SmtpSettings; from: EmailSender }
  | { status: "not_configured" }
  /** `reason` never contains the value, so it can be logged. */
  | { status: "invalid"; variable: EmailVariable; reason: string };

type Source = Readonly<Record<string, string | undefined>>;

class InvalidValue extends Error {
  readonly variable: EmailVariable;
  readonly reason: string;

  constructor(variable: EmailVariable, reason: string) {
    super(`${variable} ${reason}`);
    this.variable = variable;
    this.reason = reason;
  }
}

const DEFAULT_PORT = { "smtps:": 465, "smtp:": 587 } as const;

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new InvalidValue(
      "SMTP_URL",
      "has a user or password that is not URL-encoded correctly.",
    );
  }
}

function readTls(url: URL): "verified" | "unverified" | "off" {
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => key !== "tls") || keys.length > 1) {
    throw new InvalidValue(
      "SMTP_URL",
      "accepts only one query parameter, tls=unverified or tls=off.",
    );
  }
  const tls = url.searchParams.get("tls");
  if (tls === null) return "verified";
  if (tls === "unverified" || tls === "off") return tls;
  throw new InvalidValue(
    "SMTP_URL",
    "has a tls value other than unverified or off.",
  );
}

/**
 * The host as the socket wants it: an IPv6 address without its brackets, and
 * a name in ASCII. `smtp:` is not a scheme URL knows, so it leaves a
 * non-ASCII name percent-encoded instead of converting it to punycode.
 */
function readHost(url: URL): string {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (!host) {
    throw new InvalidValue("SMTP_URL", "has no host.");
  }
  if (isIP(host) !== 0) return host;
  let name: string;
  try {
    name = domainToASCII(decodeURIComponent(host));
  } catch {
    name = "";
  }
  if (!name) {
    throw new InvalidValue("SMTP_URL", "has a host that is not a valid name.");
  }
  return name;
}

/** Parses `SMTP_URL`. Throws an `InvalidValue` that never quotes the value. */
function parseSmtpUrl(value: string): SmtpSettings {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url) {
    throw new InvalidValue("SMTP_URL", "is not a URL.");
  }
  if (url.protocol !== "smtps:" && url.protocol !== "smtp:") {
    throw new InvalidValue("SMTP_URL", "must start with smtps:// or smtp://.");
  }
  const host = readHost(url);
  if ((url.pathname !== "" && url.pathname !== "/") || url.hash) {
    throw new InvalidValue("SMTP_URL", "must not have a path or a fragment.");
  }
  const port = url.port ? Number(url.port) : DEFAULT_PORT[url.protocol];
  if (port === 0) {
    throw new InvalidValue("SMTP_URL", "has an invalid port.");
  }
  const secure = url.protocol === "smtps:";
  const tls = readTls(url);
  if (secure && tls === "off") {
    throw new InvalidValue("SMTP_URL", "allows tls=off only with smtp://.");
  }
  if (Boolean(url.username) !== Boolean(url.password)) {
    throw new InvalidValue(
      "SMTP_URL",
      "needs both a user and a password, or neither.",
    );
  }
  return {
    host,
    port,
    secure,
    requireTLS: !secure && tls !== "off",
    ignoreTLS: tls === "off",
    rejectUnauthorized: tls === "verified",
    ...(url.username
      ? {
          auth: {
            user: decodePart(url.username),
            pass: decodePart(url.password),
          },
        }
      : {}),
  };
}

/** The longest address SMTP allows. */
const ADDRESS_MAX = 254;

/**
 * A plain address check that keeps the value as written: a sender's local
 * part can be case-sensitive, and `noreply@localhost` is a fine sender for
 * a local mail server.
 */
const ADDRESS = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+$/;

/**
 * Exactly one plain address, such as `ana@example.com`: no display name, no
 * list, no white space, kept as written.
 */
export function isPlainAddress(value: string): boolean {
  return value.length <= ADDRESS_MAX && ADDRESS.test(value);
}

/** `Name <address>` or a bare address. The name may be in double quotes. */
const SENDER =
  /^(?:(?<name>[^<>]*?)\s*<(?<bracketed>[^<>]+)>|(?<bare>[^<>\s]+))$/;

/** Parses `EMAIL_FROM`. Throws an `InvalidValue` that never quotes the value. */
function parseSender(value: string): EmailSender {
  // A line break would let the value add headers of its own.
  const match = /[\r\n]/.test(value) ? null : SENDER.exec(value);
  const address = (
    match?.groups?.["bracketed"] ?? match?.groups?.["bare"]
  )?.trim();
  if (!address || !isPlainAddress(address)) {
    throw new InvalidValue(
      "EMAIL_FROM",
      "must be an email address, optionally with a name: Name <address>.",
    );
  }
  const name = match?.groups?.["name"]?.replace(/^"(.*)"$/, "$1").trim();
  return { address, ...(name ? { name } : {}) };
}

/**
 * Reads the email configuration. Never throws: both variables unset means
 * `not_configured`, and anything else that is wrong means `invalid`.
 */
export function readEmailConfig(source: Source): EmailConfig {
  const smtpUrl = source["SMTP_URL"]?.trim();
  const from = source["EMAIL_FROM"]?.trim();
  if (!smtpUrl && !from) return { status: "not_configured" };
  try {
    if (!smtpUrl)
      throw new InvalidValue("SMTP_URL", "is not set, but EMAIL_FROM is.");
    if (!from)
      throw new InvalidValue("EMAIL_FROM", "is not set, but SMTP_URL is.");
    return {
      status: "configured",
      smtp: parseSmtpUrl(smtpUrl),
      from: parseSender(from),
    };
  } catch (error) {
    if (!(error instanceof InvalidValue)) throw error;
    return {
      status: "invalid",
      variable: error.variable,
      reason: error.reason,
    };
  }
}
