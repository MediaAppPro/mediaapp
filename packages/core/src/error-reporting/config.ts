// Error reporting to Sentry is set in the environment only, and is off unless
// a DSN is set (#140). These values are read at boot; nothing here loads the
// SDK.

/** What `SENTRY_*` asks for. Without a DSN, the matching side sends nothing. */
export interface ErrorReportingConfig {
  /** `SENTRY_DSN`: the API and the jobs. Absent: nothing is sent. */
  dsn?: string;
  /**
   * `SENTRY_WEB_DSN`: the web app. The server hands it to the browser at
   * runtime. Absent: the browser loads no Sentry code.
   */
  webDsn?: string;
  /** `SENTRY_ENVIRONMENT`: the environment tag. */
  environment: string;
  /** `SENTRY_LOGS`: also send pino's log records. */
  logs: boolean;
  /** `SENTRY_SEND_PII`: also send the user's IP address, email and name. */
  sendPii: boolean;
  /** `SENTRY_TRACES_SAMPLE_RATE`: the share of requests sent as traces. */
  tracesSampleRate: number;
}

type Source = Readonly<Record<string, string | undefined>>;

const DEFAULT_ENVIRONMENT = "production";

function read(source: Source, name: string): string | undefined {
  return source[name]?.trim() || undefined;
}

// A DSN is `https://<public key>@<host>[/<path>]/<project id>`. The old form
// with a secret key (`<public key>:<secret key>@`) is refused: the web DSN is
// handed to every browser. The message never repeats the value.
function decodeDsn(name: string, value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const projectId = url?.pathname.split("/").at(-1) ?? "";
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    !url.username ||
    !/^\d+$/.test(projectId) ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${name} must be a Sentry DSN without a secret key, such as https://<key>@o0.ingest.sentry.io/0.`,
    );
  }
  return value;
}

// Sentry's rule for an environment name: at most 64 characters, no spaces,
// line breaks or slashes, and not the word "None".
function decodeEnvironment(value: string | undefined): string {
  if (value === undefined) return DEFAULT_ENVIRONMENT;
  if (value.length > 64 || /[\s/]/.test(value) || value === "None") {
    throw new Error(
      "SENTRY_ENVIRONMENT must be at most 64 characters, with no spaces or slashes, such as production or staging.",
    );
  }
  return value;
}

function decodeFlag(name: string, value: string | undefined): boolean {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`${name} must be true or false.`);
}

function decodeRate(value: string | undefined): number {
  if (value === undefined) return 0;
  const rate = /^\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  if (!(rate >= 0 && rate <= 1)) {
    throw new Error(
      "SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1, such as 0 or 0.1.",
    );
  }
  return rate;
}

/**
 * Reads `SENTRY_*`. An empty DSN turns its side off. A value that is set but
 * not valid stops boot, like the other boot values, so a typo never leaves
 * reporting silently off or sending more than asked.
 */
export function readErrorReportingConfig(source: Source): ErrorReportingConfig {
  const dsn = read(source, "SENTRY_DSN");
  const webDsn = read(source, "SENTRY_WEB_DSN");
  return {
    ...(dsn ? { dsn: decodeDsn("SENTRY_DSN", dsn) } : {}),
    ...(webDsn ? { webDsn: decodeDsn("SENTRY_WEB_DSN", webDsn) } : {}),
    environment: decodeEnvironment(read(source, "SENTRY_ENVIRONMENT")),
    logs: decodeFlag("SENTRY_LOGS", read(source, "SENTRY_LOGS")),
    sendPii: decodeFlag("SENTRY_SEND_PII", read(source, "SENTRY_SEND_PII")),
    tracesSampleRate: decodeRate(read(source, "SENTRY_TRACES_SAMPLE_RATE")),
  };
}

/** The variables whose values must never leave the install. */
const SECRET_VARIABLES = [
  "DATABASE_URL",
  "CACHE_URL",
  "SMTP_URL",
  "ENCRYPTION_KEY",
] as const;

// Shorter values would match ordinary text; a password that short inside a
// URL is still caught by the scrubber's rule for credentials in URLs.
const MIN_SECRET_LENGTH = 6;

// Passwords that are also ordinary words in this app's paths, package names
// and messages. Replacing them everywhere would garble every stack trace, as
// the development default `postgres://mediaapp:mediaapp@...` would. The whole
// URL is still replaced, and so is any `user:password@` in a URL.
const COMMON_WORDS = new Set([
  "mediaapp",
  "password",
  "postgres",
  "redis",
  "valkey",
  "admin",
  "root",
  "guest",
  "secret",
]);

function passwordOf(value: string): string[] {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url?.password) return [];
  const elsewhere = [
    url.username,
    url.hostname,
    ...url.pathname.split("/"),
  ].map((part) => safeDecode(part).toLowerCase());
  return [url.password, safeDecode(url.password)].filter((password) => {
    const lower = password.toLowerCase();
    return !COMMON_WORDS.has(lower) && !elsewhere.includes(lower);
  });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The exact strings the scrubber replaces wherever they appear: the values
 * of the secret variables, the passwords inside their URLs, and the
 * encryption key in base64, base64url and hex.
 */
export function secretValuesOf(source: Source): string[] {
  const values = new Set<string>();
  for (const name of SECRET_VARIABLES) {
    const value = read(source, name);
    if (!value) continue;
    values.add(value);
    for (const password of passwordOf(value)) values.add(password);
  }
  const key = read(source, "ENCRYPTION_KEY");
  if (key) {
    const bytes = Buffer.from(key, "base64");
    values.add(bytes.toString("base64url"));
    values.add(bytes.toString("hex"));
  }
  return [...values].filter((value) => value.length >= MIN_SECRET_LENGTH);
}
