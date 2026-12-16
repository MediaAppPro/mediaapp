import { LOCALES } from "@mediaapp/shared";
import { renderInvitationEmail } from "./invitation.ts";
import ar from "./messages/ar.json" with { type: "json" };
import en from "./messages/en.json" with { type: "json" };
import { escapeHtml, fill } from "./render.ts";

const LINK = "https://media.example.com/invite#org=0f7c&token=abc_DEF-123";
const input = { organizationName: "Alpha News", link: LINK, days: 7 };

/** Arabic-Indic and Eastern Arabic-Indic digits. */
const NON_LATIN_DIGITS = /[٠-٩۰-۹]/;

describe("the invitation email", () => {
  it("renders English as plain text and left-to-right HTML", () => {
    const email = renderInvitationEmail("en", input);
    expect(email.subject).toBe("Invitation to join Alpha News on MediaApp");
    expect(email.text).toContain("join Alpha News on MediaApp");
    expect(email.text).toContain(LINK);
    expect(email.text).toContain("expires after 7 days");
    expect(email.html).toMatch(/^<!DOCTYPE html>\n<html lang="en" dir="ltr">/);
    expect(email.html).toContain(`href="${escapeHtml(LINK)}"`);
    expect(email.html).toContain("Accept the invitation");
  });

  it("renders Arabic right to left, with Latin digits", () => {
    const email = renderInvitationEmail("ar", input);
    expect(email.subject).toBe("دعوة للانضمام إلى Alpha News على MediaApp");
    expect(email.text).toContain("دُعيت للانضمام إلى Alpha News");
    expect(email.text).toContain(LINK);
    expect(email.text).toContain("بعد 7 أيام");
    expect(email.html).toMatch(/^<!DOCTYPE html>\n<html lang="ar" dir="rtl">/);
    expect(email.html).toContain('<body dir="rtl"');
    // The link itself still reads left to right.
    expect(email.html).toContain('<span dir="ltr"');
    expect(email.html).toContain(`href="${escapeHtml(LINK)}"`);
  });

  it("aligns by logical properties only", () => {
    for (const locale of LOCALES) {
      const { html } = renderInvitationEmail(locale, input);
      expect(html).toContain("text-align: start");
      expect(html).not.toMatch(/left|right/);
    }
  });

  it("writes every number with Latin digits", () => {
    for (const days of [1, 2, 3, 7, 11, 100]) {
      for (const locale of LOCALES) {
        const email = renderInvitationEmail(locale, { ...input, days });
        const all = `${email.subject}${email.text}${email.html ?? ""}`;
        expect(all).not.toMatch(NON_LATIN_DIGITS);
      }
    }
    expect(renderInvitationEmail("en", { ...input, days: 1 }).text).toContain(
      "after 1 day.",
    );
    expect(renderInvitationEmail("ar", { ...input, days: 2 }).text).toContain(
      "بعد يومين",
    );
    expect(renderInvitationEmail("ar", { ...input, days: 11 }).text).toContain(
      "بعد 11 يومًا",
    );
  });

  it("escapes every value in the HTML, and only there", () => {
    const organizationName = `<script>alert("x")</script> & 'Co'`;
    for (const locale of LOCALES) {
      const email = renderInvitationEmail(locale, {
        ...input,
        organizationName,
      });
      expect(email.html).not.toContain("<script>");
      expect(email.html).toContain(
        "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Co&#39;",
      );
      // The link's & is escaped in the attribute and in the text.
      expect(email.html).not.toContain("&token");
      expect(email.html).toContain("&amp;token=abc_DEF-123");
      expect(email.text).toContain(organizationName);
      expect(email.subject).toContain(organizationName);
    }
  });

  it("keeps the subject on one line, whatever the name holds", () => {
    const organizationName = "Acme\r\nBcc: x@example.com\tStudio\u2028\u0000 ";
    for (const locale of LOCALES) {
      const { subject } = renderInvitationEmail(locale, {
        ...input,
        organizationName,
      });
      expect(subject).not.toMatch(/[\p{Cc}\u2028\u2029]/u);
      expect(subject).toContain("Acme Bcc: x@example.com Studio");
    }
  });

  it("refuses a placeholder with no value", () => {
    expect(() => fill("Hello {{name}}", {})).toThrow("no value for {{name}}");
    expect(fill("{{a}} & {{b}}", { a: "<", b: 2 }, escapeHtml)).toBe(
      "&lt; & 2",
    );
  });

  it("has the same words in English and Arabic", () => {
    const plain = (words: Record<string, string>) =>
      Object.keys(words)
        .filter((key) => !/_(zero|one|two|few|many|other)$/.test(key))
        .sort();
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    expect(plain(ar.invitation)).toEqual(plain(en.invitation));
    const forms = (locale: string) =>
      new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const form of forms("en")) {
      expect(Object.hasOwn(en.invitation, `expiry_${form}`)).toBe(true);
    }
    for (const form of forms("ar")) {
      expect(Object.hasOwn(ar.invitation, `expiry_${form}`)).toBe(true);
    }
  });
});
