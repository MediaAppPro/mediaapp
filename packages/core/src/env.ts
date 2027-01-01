import { isIP } from "node:net";
import { EMAIL_RECORD_RETENTION } from "./email/retention-days.ts";
import { readEmailConfig, type EmailConfig } from "./email/config.ts";
import {
  readErrorReportingConfig,
  type ErrorReportingConfig,
} from "./error-reporting/config.ts";

/** The only values MediaApp reads from the environment. */
export interface Env {
  databaseUrl: string;
  cacheUrl: string;
  /** 32 bytes, decoded from base64. */
  encryptionKey: Buffer;
  multiTenant: boolean;
  /**
   * The origin users reach the API at, such as `https://media.example.com`.
   * Required in production; absent otherwise.
   */
  publicUrl?: string;
  /**
   * Reverse proxies whose `X-Forwarded-For` is believed: addresses or CIDR
   * ranges. Empty trusts none.
   */
  trustedProxies: string[];
  /** Outgoing email. Never stops boot: unset or invalid turns email off. */
  email: EmailConfig;
  /** How many days the record of a sent email is kept. */
  emailRecordRetentionDays: number;
  /** Sentry. Off unless a DSN is set. */
  errorReporting: ErrorReportingConfig;
}

type Source = Readonly<Record<string, string | undefined>>;

function required(source: Source, name: string): string {
  const value = source[name]?.trim();
  if (!value) {
    throw new Error(`Environment variable ${name} is not set.`);
  }
  return value;
}

function decodeKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) {
    throw new Error(
      "ENCRYPTION_KEY must be 32 bytes encoded as base64 (openssl rand -base64 32).",
    );
  }
  return key;
}

function decodePublicUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "PUBLIC_URL must be an http or https origin with no path, such as https://media.example.com.",
    );
  }
  return url.origin;
}

function isProxyEntry(entry: string): boolean {
  const [address = "", prefix, ...rest] = entry.split("/");
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

function decodeProxies(value: string | undefined): string[] {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const invalid = entries.filter((entry) => !isProxyEntry(entry));
  if (invalid.length > 0) {
    throw new Error(
      `TRUSTED_PROXIES must list IP addresses or CIDR ranges separated by commas; not valid: ${invalid.join(", ")}.`,
    );
  }
  return entries;
}

function decodeRetentionDays(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return EMAIL_RECORD_RETENTION.default;
  const { min, max } = EMAIL_RECORD_RETENTION;
  const days = /^\d{1,6}$/.test(text) ? Number(text) : Number.NaN;
  if (!(days >= min && days <= max)) {
    throw new Error(
      `EMAIL_RECORD_RETENTION_DAYS must be a whole number of days from ${min} to ${max}.`,
    );
  }
  return days;
}

/**
 * Reads and validates the boot configuration. Fails fast on anything missing
 * or not valid, except email, which reports its own status.
 */
export function loadEnv(source: Source = process.env): Env {
  const production = source["NODE_ENV"]?.trim() === "production";
  const publicUrl = production
    ? required(source, "PUBLIC_URL")
    : source["PUBLIC_URL"]?.trim();
  return {
    databaseUrl: required(source, "DATABASE_URL"),
    cacheUrl: required(source, "CACHE_URL"),
    encryptionKey: decodeKey(required(source, "ENCRYPTION_KEY")),
    multiTenant: source["MEDIAAPP_MULTI_TENANT"]?.trim() === "true",
    ...(publicUrl ? { publicUrl: decodePublicUrl(publicUrl) } : {}),
    trustedProxies: decodeProxies(source["TRUSTED_PROXIES"]),
    email: readEmailConfig(source),
    emailRecordRetentionDays: decodeRetentionDays(
      source["EMAIL_RECORD_RETENTION_DAYS"],
    ),
    errorReporting: readErrorReportingConfig(source),
  };
}
