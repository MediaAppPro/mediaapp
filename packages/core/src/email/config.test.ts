import { readEmailConfig, type EmailConfig } from "./config.ts";

const FROM = "MediaApp <noreply@example.com>";

function configured(smtpUrl: string, from = FROM) {
  const config = readEmailConfig({ SMTP_URL: smtpUrl, EMAIL_FROM: from });
  if (config.status !== "configured") {
    throw new Error(`expected configured, got ${JSON.stringify(config)}`);
  }
  return config;
}

function invalid(source: Record<string, string>) {
  const config: EmailConfig = readEmailConfig(source);
  if (config.status !== "invalid") {
    throw new Error(`expected invalid, got ${config.status}`);
  }
  return config;
}

describe("readEmailConfig", () => {
  it("is not configured when both variables are unset or blank", () => {
    expect(readEmailConfig({})).toEqual({ status: "not_configured" });
    expect(readEmailConfig({ SMTP_URL: " ", EMAIL_FROM: "" })).toEqual({
      status: "not_configured",
    });
  });

  it("is invalid when only one of the two is set", () => {
    expect(invalid({ EMAIL_FROM: FROM }).variable).toBe("SMTP_URL");
    expect(invalid({ SMTP_URL: "smtps://mail.example.com" }).variable).toBe(
      "EMAIL_FROM",
    );
  });

  describe("SMTP_URL", () => {
    it("smtps:// uses implicit TLS on port 465 with the certificate checked", () => {
      const { smtp } = configured("smtps://user:password@mail.example.com:465");
      expect(smtp).toEqual({
        host: "mail.example.com",
        port: 465,
        secure: true,
        requireTLS: false,
        ignoreTLS: false,
        rejectUnauthorized: true,
        auth: { user: "user", pass: "password" },
      });
      expect(configured("smtps://mail.example.com").smtp.port).toBe(465);
    });

    it("smtp:// requires STARTTLS on port 587", () => {
      const { smtp } = configured("smtp://mail.example.com");
      expect(smtp).toEqual({
        host: "mail.example.com",
        port: 587,
        secure: false,
        requireTLS: true,
        ignoreTLS: false,
        rejectUnauthorized: true,
      });
    });

    it("takes the port from the URL", () => {
      expect(configured("smtp://127.0.0.1:2525").smtp.port).toBe(2525);
      expect(configured("smtp://[::1]:2525").smtp.host).toBe("::1");
    });

    it("converts a non-ASCII host name to ASCII", () => {
      expect(configured("smtps://mäil.example.com").smtp.host).toBe(
        "xn--mil-qla.example.com",
      );
    });

    it("decodes a URL-encoded user and password", () => {
      const { smtp } = configured(
        "smtps://ana%40example.com:p%3Ass%40w%2Frd@mail.example.com",
      );
      expect(smtp.auth).toEqual({
        user: "ana@example.com",
        pass: "p:ss@w/rd",
      });
    });

    it("tls=unverified keeps TLS but accepts any certificate", () => {
      for (const url of [
        "smtps://mail.example.com?tls=unverified",
        "smtp://mail.example.com?tls=unverified",
      ]) {
        const { smtp } = configured(url);
        expect(smtp.rejectUnauthorized).toBe(false);
        expect(smtp.ignoreTLS).toBe(false);
      }
      expect(
        configured("smtp://mail.example.com?tls=unverified").smtp.requireTLS,
      ).toBe(true);
    });

    it("tls=off sends in plain text, only with smtp://", () => {
      const { smtp } = configured("smtp://relay.internal:25?tls=off");
      expect(smtp).toMatchObject({
        secure: false,
        requireTLS: false,
        ignoreTLS: true,
      });
      expect(
        invalid({
          SMTP_URL: "smtps://mail.example.com?tls=off",
          EMAIL_FROM: FROM,
        }).variable,
      ).toBe("SMTP_URL");
    });

    it("is invalid for anything else, and the reason never quotes the value", () => {
      const secret = "s3cret-Pa55";
      for (const value of [
        `not a url ${secret}`,
        `https://user:${secret}@mail.example.com`,
        `smtp://user:${secret}@`,
        `smtp://user:${secret}@mail.example.com/path`,
        `smtp://user:${secret}@mail.example.com#x`,
        `smtp://user:${secret}@mail.example.com:0`,
        `smtp://user:${secret}@mail.example.com:99999`,
        `smtp://user:${secret}@mail.example.com?tls=yes`,
        `smtp://user:${secret}@mail.example.com?tls=off&tls=off`,
        `smtp://user:${secret}@mail.example.com?verify=${secret}`,
        `smtp://:${secret}@mail.example.com`,
        `smtp://${secret}@mail.example.com`,
        `smtp://user:${secret}%zz@mail.example.com`,
      ]) {
        const config = invalid({ SMTP_URL: value, EMAIL_FROM: FROM });
        expect(config.variable).toBe("SMTP_URL");
        expect(config.reason).not.toContain(secret);
        expect(config.reason).not.toContain("mail.example.com");
      }
    });
  });

  describe("EMAIL_FROM", () => {
    it("accepts an address with or without a display name", () => {
      const url = "smtp://mail.example.com";
      expect(configured(url, "noreply@example.com").from).toEqual({
        address: "noreply@example.com",
      });
      expect(configured(url, FROM).from).toEqual({
        name: "MediaApp",
        address: "noreply@example.com",
      });
      expect(
        configured(url, '"Media, App" <NoReply@Example.com>').from,
      ).toEqual({ name: "Media, App", address: "NoReply@Example.com" });
      expect(configured(url, "<noreply@example.com>").from).toEqual({
        address: "noreply@example.com",
      });
    });

    it("keeps the address as written, and accepts a local name", () => {
      expect(
        configured("smtp://127.0.0.1:1025?tls=off", "noreply@localhost").from,
      ).toEqual({ address: "noreply@localhost" });
    });

    it("is invalid when it is not an address, without quoting the value", () => {
      for (const value of [
        "noreply",
        "MediaApp noreply@example.com",
        "MediaApp <noreply>",
        "MediaApp <noreply@example.com",
        "noreply@example.com\r\nBcc: someone@example.com",
      ]) {
        const config = invalid({
          SMTP_URL: "smtp://mail.example.com",
          EMAIL_FROM: value,
        });
        expect(config.variable).toBe("EMAIL_FROM");
        expect(config.reason).not.toContain("noreply");
      }
    });
  });
});
