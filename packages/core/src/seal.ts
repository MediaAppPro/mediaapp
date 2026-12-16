// Secrets kept by the server, such as a module's secret setting or the token
// of a queued email, are sealed with AES-256-GCM under a key derived from
// `ENCRYPTION_KEY` for one purpose, and bound to where they belong, so a
// sealed value moved to another row or purpose no longer opens.
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/** Every sealed value starts with this, so the format can change later. */
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const keys = new WeakMap<Buffer, Map<string, Buffer>>();

/** A key for one purpose only, derived from the encryption key. */
function keyFor(encryptionKey: Buffer, purpose: string): Buffer {
  let derived = keys.get(encryptionKey);
  if (!derived) {
    derived = new Map();
    keys.set(encryptionKey, derived);
  }
  let key = derived.get(purpose);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", encryptionKey, "", purpose, 32));
    derived.set(purpose, key);
  }
  return key;
}

/** What a value is bound to, as the cipher's additional data. */
const boundTo = (parts: readonly string[]) => Buffer.from(parts.join("\0"));

/**
 * Seals `plaintext` for `purpose`, bound to `parts` (such as an
 * organization, a module and a field): `v1.` followed by base64url of IV,
 * tag and ciphertext.
 */
export function seal(
  encryptionKey: Buffer,
  purpose: string,
  parts: readonly string[],
  plaintext: string,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(
    "aes-256-gcm",
    keyFor(encryptionKey, purpose),
    iv,
  );
  cipher.setAAD(boundTo(parts));
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]);
  return `${VERSION}.${sealed.toString("base64url")}`;
}

/** Reverses `seal`. Throws if the value was changed, moved or re-keyed. */
export function unseal(
  encryptionKey: Buffer,
  purpose: string,
  parts: readonly string[],
  sealed: string,
): string {
  const [version, payload = ""] = sealed.split(".", 2);
  if (version !== VERSION) {
    throw new Error(`unknown sealed value version "${version}"`);
  }
  const bytes = Buffer.from(payload, "base64url");
  if (bytes.length < IV_BYTES + TAG_BYTES) {
    throw new Error("sealed value too short");
  }
  // The full tag, so a shortened one is refused.
  const decipher = createDecipheriv(
    "aes-256-gcm",
    keyFor(encryptionKey, purpose),
    bytes.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(boundTo(parts));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}
