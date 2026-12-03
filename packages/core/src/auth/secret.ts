import { createHash, hkdfSync, randomBytes } from "node:crypto";

/** A new 256-bit secret, base64url-encoded, for links and setup tokens. */
export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * SHA-256 of a secret. A fast hash is enough because every secret has 256 bits
 * of entropy; the secret itself is never stored.
 */
export function hashSecret(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

/**
 * Better Auth's signing secret, derived from the encryption key so that no
 * second secret has to be configured.
 */
export function deriveAuthSecret(encryptionKey: Buffer): string {
  return Buffer.from(
    hkdfSync("sha256", encryptionKey, "", "mediaapp:better-auth", 32),
  ).toString("base64");
}
