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

  it("seals the same value differently each time", () => {
    expect(seal(KEY, "test", [], "x")).not.toBe(seal(KEY, "test", [], "x"));
  });
});
