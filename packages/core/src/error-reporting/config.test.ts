import { loadEnv } from "../env.ts";
import { readErrorReportingConfig, secretValuesOf } from "./config.ts";
import { noopErrorReporter } from "./reporter.ts";
import { sendTestError } from "./load.ts";

const DSN = "https://abc123@o42.ingest.sentry.io/4507";
const WEB_DSN = "https://def456@sentry.example.com/sentry/12";

describe("readErrorReportingConfig", () => {
  it("is off with nothing set", () => {
    expect(readErrorReportingConfig({})).toEqual({
      environment: "production",
      logs: false,
      sendPii: false,
      tracesSampleRate: 0,
    });
  });

  it("treats an empty or blank DSN as off", () => {
    const config = readErrorReportingConfig({
      SENTRY_DSN: "",
      SENTRY_WEB_DSN: "  ",
    });
    expect(config.dsn).toBeUndefined();
    expect(config.webDsn).toBeUndefined();
  });

  it("reads every variable", () => {
    expect(
      readErrorReportingConfig({
        SENTRY_DSN: DSN,
        SENTRY_WEB_DSN: WEB_DSN,
        SENTRY_ENVIRONMENT: "staging",
        SENTRY_LOGS: "true",
        SENTRY_SEND_PII: "true",
        SENTRY_TRACES_SAMPLE_RATE: "0.25",
      }),
    ).toEqual({
      dsn: DSN,
      webDsn: WEB_DSN,
      environment: "staging",
      logs: true,
      sendPii: true,
      tracesSampleRate: 0.25,
    });
  });

  it("refuses a DSN that is not one, without repeating it", () => {
    for (const value of [
      "abc123",
      "ftp://abc123@o42.ingest.sentry.io/4507",
      "https://o42.ingest.sentry.io/4507",
      "https://abc123@o42.ingest.sentry.io/",
      "https://abc123@o42.ingest.sentry.io/4507?x=1",
    ]) {
      expect(() => readErrorReportingConfig({ SENTRY_DSN: value })).toThrow(
        "SENTRY_DSN",
      );
      expect(() => readErrorReportingConfig({ SENTRY_WEB_DSN: value })).toThrow(
        "SENTRY_WEB_DSN",
      );
      try {
        readErrorReportingConfig({ SENTRY_DSN: value });
      } catch (error) {
        expect((error as Error).message).not.toContain(value);
      }
    }
  });

  it("refuses a DSN with a secret key, which the browser would receive", () => {
    const legacy = "https://abc123:secretkey@o42.ingest.sentry.io/4507";
    expect(() => readErrorReportingConfig({ SENTRY_WEB_DSN: legacy })).toThrow(
      "without a secret key",
    );
    expect(() => readErrorReportingConfig({ SENTRY_DSN: legacy })).toThrow(
      "without a secret key",
    );
  });

  it("refuses an environment Sentry would not accept", () => {
    for (const value of ["a/b", "two words", "None", "x".repeat(65)]) {
      expect(() =>
        readErrorReportingConfig({ SENTRY_ENVIRONMENT: value }),
      ).toThrow("SENTRY_ENVIRONMENT");
    }
  });

  it("accepts only true or false as a flag", () => {
    for (const name of ["SENTRY_LOGS", "SENTRY_SEND_PII"]) {
      expect(() => readErrorReportingConfig({ [name]: "yes" })).toThrow(name);
      expect(() => readErrorReportingConfig({ [name]: "True" })).toThrow(name);
    }
    expect(readErrorReportingConfig({ SENTRY_SEND_PII: "false" }).sendPii).toBe(
      false,
    );
  });

  it("accepts a sample rate from 0 to 1 only", () => {
    expect(
      readErrorReportingConfig({ SENTRY_TRACES_SAMPLE_RATE: "1" })
        .tracesSampleRate,
    ).toBe(1);
    for (const value of ["-0.1", "1.5", "abc", "1e-1", "0x1"]) {
      expect(() =>
        readErrorReportingConfig({ SENTRY_TRACES_SAMPLE_RATE: value }),
      ).toThrow("SENTRY_TRACES_SAMPLE_RATE");
    }
  });

  it("is part of loadEnv", () => {
    const env = loadEnv({
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      CACHE_URL: "redis://localhost:6379",
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      SENTRY_DSN: DSN,
    });
    expect(env.errorReporting.dsn).toBe(DSN);
    expect(env.errorReporting.webDsn).toBeUndefined();
  });
});

describe("secretValuesOf", () => {
  const key = Buffer.alloc(32, 9);
  const source = {
    DATABASE_URL: "postgres://mediaapp:s3cr%40t-pw@db:5432/mediaapp",
    CACHE_URL: "redis://:cache-password@valkey:6379",
    SMTP_URL: "smtps://mailer:smtp-password@mail.example.com:465",
    ENCRYPTION_KEY: key.toString("base64"),
    SENTRY_DSN: DSN,
  };

  it("lists each secret value, the passwords in its URL, and the key's forms", () => {
    const secrets = secretValuesOf(source);
    expect(secrets).toEqual(
      expect.arrayContaining([
        source.DATABASE_URL,
        "s3cr%40t-pw",
        "s3cr@t-pw",
        source.CACHE_URL,
        "cache-password",
        source.SMTP_URL,
        "smtp-password",
        source.ENCRYPTION_KEY,
        key.toString("base64url"),
        key.toString("hex"),
      ]),
    );
  });

  it("does not list the DSN or values too short to match safely", () => {
    const secrets = secretValuesOf({
      ...source,
      CACHE_URL: "redis://:pw@valkey:6379",
    });
    expect(secrets).not.toContain(DSN);
    expect(secrets).not.toContain("pw");
  });

  it("is empty with nothing set", () => {
    expect(secretValuesOf({})).toEqual([]);
  });

  it("keeps the whole URL but not a password that is an ordinary word", () => {
    // The development values from .env.example.
    const secrets = secretValuesOf({
      DATABASE_URL: "postgres://mediaapp:mediaapp@localhost:5432/mediaapp",
      CACHE_URL: "redis://localhost:6379",
    });
    expect(secrets).toContain(
      "postgres://mediaapp:mediaapp@localhost:5432/mediaapp",
    );
    expect(secrets).not.toContain("mediaapp");
    expect(
      secretValuesOf({ DATABASE_URL: "postgres://app:secret@db:5432/app" }),
    ).not.toContain("secret");
    expect(
      secretValuesOf({ DATABASE_URL: "postgres://app:orders@db:5432/orders" }),
    ).not.toContain("orders");
  });
});

describe("noopErrorReporter", () => {
  it("accepts errors and flushes at once", async () => {
    expect(() =>
      noopErrorReporter.capture(new Error("x"), { tags: { org_id: "o" } }),
    ).not.toThrow();
    await expect(noopErrorReporter.flush(1000)).resolves.toBe(true);
  });
});

describe("sendTestError", () => {
  it("sends nothing and says why without SENTRY_DSN", async () => {
    await expect(
      sendTestError(readErrorReportingConfig({}), {
        release: "mediaapp@0.0.0",
        secrets: [],
      }),
    ).resolves.toEqual({ failure: "SENTRY_DSN is not set" });
  });
});
