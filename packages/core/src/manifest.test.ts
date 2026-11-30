import { defineManifest } from "./manifest.ts";

const base = {
  provides: [],
  requires: [],
  permissions: [],
  routes: [],
  migrations: "./migrations",
};

describe("defineManifest", () => {
  it("returns a valid manifest unchanged", () => {
    const manifest = { ...base, name: "projects" };
    expect(defineManifest(manifest)).toBe(manifest);
  });

  it("rejects a name that is not lower-case kebab", () => {
    expect(() => defineManifest({ ...base, name: "Projects" })).toThrow(
      TypeError,
    );
  });
});
