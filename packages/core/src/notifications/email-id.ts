import { createHash } from "node:crypto";

/**
 * The id of an email: the same each time it is made from the same parts, so
 * work that runs again finds the email queued. A UUID of version 8, made
 * from a hash.
 */
export function emailIdOf(...parts: readonly string[]): string {
  const bytes = createHash("sha256")
    .update(parts.join("\0"))
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  return bytes
    .toString("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
