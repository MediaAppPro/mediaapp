import { loadEnv } from "./env.ts";

const key = Buffer.alloc(32, 7).toString("base64");
const valid = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  CACHE_URL: "redis://localhost:6379",
  ENCRYPTION_KEY: key,
};

describe("loadEnv", () => {
  it("reads the three boot values", () => {
    const env = loadEnv(valid);
    expect(env.databaseUrl).toBe(valid.DATABASE_URL);
    expect(env.cacheUrl).toBe(valid.CACHE_URL);
    expect(env.encryptionKey.length).toBe(32);
  });

  for (const name of ["DATABASE_URL", "CACHE_URL", "ENCRYPTION_KEY"]) {
    it(`fails when ${name} is missing`, () => {
      expect(() => loadEnv({ ...valid, [name]: "" })).toThrow(name);
    });
  }

  it("rejects a key that is not 32 bytes of base64", () => {
    const short = Buffer.alloc(16).toString("base64");
    expect(() => loadEnv({ ...valid, ENCRYPTION_KEY: short })).toThrow(
      "ENCRYPTION_KEY",
    );
    expect(() => loadEnv({ ...valid, ENCRYPTION_KEY: "not base64!" })).toThrow(
      "ENCRYPTION_KEY",
    );
  });
});
