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

  describe("PUBLIC_URL", () => {
    it("is required in production", () => {
      expect(() => loadEnv({ ...valid, NODE_ENV: "production" })).toThrow(
        "PUBLIC_URL",
      );
      const env = loadEnv({
        ...valid,
        NODE_ENV: "production",
        PUBLIC_URL: "https://media.example.com",
      });
      expect(env.publicUrl).toBe("https://media.example.com");
    });

    it("is optional outside production", () => {
      expect(loadEnv(valid).publicUrl).toBeUndefined();
      expect(
        loadEnv({ ...valid, PUBLIC_URL: "http://localhost:3000/" }).publicUrl,
      ).toBe("http://localhost:3000");
    });

    it("must be an http or https origin with no path", () => {
      for (const value of [
        "media.example.com",
        "ftp://media.example.com",
        "https://media.example.com/api",
        "https://media.example.com/?a=1",
        "https://user:pass@media.example.com",
      ]) {
        expect(() =>
          loadEnv({ ...valid, NODE_ENV: "production", PUBLIC_URL: value }),
        ).toThrow("PUBLIC_URL");
      }
    });
  });

  describe("TRUSTED_PROXIES", () => {
    it("trusts no proxy by default", () => {
      expect(loadEnv(valid).trustedProxies).toEqual([]);
    });

    it("reads addresses and CIDR ranges", () => {
      expect(
        loadEnv({
          ...valid,
          TRUSTED_PROXIES: " 10.0.0.5, 172.16.0.0/12 ,fd00::/8,::1",
        }).trustedProxies,
      ).toEqual(["10.0.0.5", "172.16.0.0/12", "fd00::/8", "::1"]);
    });

    it("refuses anything else", () => {
      for (const value of [
        "nginx",
        "10.0.0.0/33",
        "10.0.0.1/8/1",
        "fd00::/129",
        "10.0.0.300",
        "true",
      ]) {
        expect(() => loadEnv({ ...valid, TRUSTED_PROXIES: value })).toThrow(
          "TRUSTED_PROXIES",
        );
      }
    });
  });
});
