/** The only values MediaApp reads from the environment. */
export interface Env {
  databaseUrl: string;
  cacheUrl: string;
  /** 32 bytes, decoded from base64. */
  encryptionKey: Buffer;
  multiTenant: boolean;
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

/** Reads and validates the boot configuration. Fails fast on anything missing. */
export function loadEnv(source: Source = process.env): Env {
  return {
    databaseUrl: required(source, "DATABASE_URL"),
    cacheUrl: required(source, "CACHE_URL"),
    encryptionKey: decodeKey(required(source, "ENCRYPTION_KEY")),
    multiTenant: source["MEDIAAPP_MULTI_TENANT"]?.trim() === "true",
  };
}
