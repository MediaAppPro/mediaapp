import { directionOf, resolveLocale } from "./locale.ts";

describe("resolveLocale", () => {
  it("picks the first supported language", () => {
    expect(resolveLocale(["fr-FR", "ar-SA", "en-US"])).toBe("ar");
  });

  it("falls back to English", () => {
    expect(resolveLocale(["fr", "de"])).toBe("en");
  });
});

describe("directionOf", () => {
  it("is rtl for Arabic and ltr for English", () => {
    expect(directionOf("ar")).toBe("rtl");
    expect(directionOf("en")).toBe("ltr");
  });
});
