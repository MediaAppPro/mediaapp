import { randomBytes } from "node:crypto";
import { seal, unseal } from "./seal.ts";

const KEY = randomBytes(32);

describe("seal", () => {
  it("opens with the same key, purpose and binding", () => {
    const sealed = seal(KEY, "test", ["org", "job"], "secret value");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("secret");
    expect(unseal(KEY, "test", ["org", "job"], sealed)).toBe("secret value");
  });

  it("refuses another key, purpose or binding, and a changed value", () => {
    const sealed = seal(KEY, "test", ["org", "job"], "secret value");
    expect(() =>
      unseal(randomBytes(32), "test", ["org", "job"], sealed),
    ).toThrow();
    expect(() => unseal(KEY, "other", ["org", "job"], sealed)).toThrow();
    expect(() => unseal(KEY, "test", ["org", "other"], sealed)).toThrow();
    const changed = `${sealed.slice(0, -2)}${sealed.endsWith("A") ? "B" : "A"}`;
    expect(() => unseal(KEY, "test", ["org", "job"], changed)).toThrow();
    expect(() => unseal(KEY, "test", ["org", "job"], "v2.abc")).toThrow(
      "version",
    );
  });

  it("refuses a shortened tag", () => {
    const sealed = seal(KEY, "test", [], "secret value");
    const bytes = Buffer.from(sealed.slice(3), "base64url");
    // The IV and the first 4 bytes of the tag, with no ciphertext.
    const short = `v1.${bytes.subarray(0, 16).toString("base64url")}`;
    expect(() => unseal(KEY, "test", [], short)).toThrow();
  });

  it("seals the same value differently each time", () => {
    expect(seal(KEY, "test", [], "x")).not.toBe(seal(KEY, "test", [], "x"));
  });
});
