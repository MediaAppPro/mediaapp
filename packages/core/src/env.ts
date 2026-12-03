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

/** Reads and validates the boot configuration. Fails fast on anything missing. */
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
  };
}
