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

  describe("EMAIL_RECORD_RETENTION_DAYS", () => {
    const daysOf = (value: string) =>
      loadEnv({ ...valid, EMAIL_RECORD_RETENTION_DAYS: value })
        .emailRecordRetentionDays;

    it("is 90 when it is not set, or empty", () => {
      expect(loadEnv(valid).emailRecordRetentionDays).toBe(90);
      expect(daysOf("")).toBe(90);
    });

    it("is a whole number of days from 7 to 3650", () => {
      expect(daysOf("7")).toBe(7);
      expect(daysOf(" 30 ")).toBe(30);
      expect(daysOf("3650")).toBe(3650);
    });

    for (const value of [
      "6",
      "0",
      "-30",
      "3651",
      "99999999999999999999",
      "30.5",
      "1e2",
      "0x20",
      "30 days",
      "ninety",
      "NaN",
      "Infinity",
    ]) {
      it(`refuses to start with "${value}", and says why`, () => {
        expect(() => daysOf(value)).toThrow(
          "EMAIL_RECORD_RETENTION_DAYS must be a whole number of days from 7 to 3650.",
        );
      });
    }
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

  describe("email", () => {
    it("is not configured by default", () => {
      expect(loadEnv(valid).email).toEqual({ status: "not_configured" });
    });

    it("does not stop boot when its values are invalid", () => {
      const env = loadEnv({
        ...valid,
        SMTP_URL: "smtps://user:pass@mail.example.com?tls=off",
        EMAIL_FROM: "noreply@example.com",
      });
      expect(env.email).toMatchObject({
        status: "invalid",
        variable: "SMTP_URL",
      });
    });

    it("is configured when both values are valid", () => {
      const env = loadEnv({
        ...valid,
        SMTP_URL: "smtp://127.0.0.1:2525?tls=off",
        EMAIL_FROM: "MediaApp <noreply@example.com>",
      });
      expect(env.email.status).toBe("configured");
    });
  });
});
