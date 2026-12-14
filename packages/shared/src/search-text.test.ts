import { normalizeSearchText } from "./index.ts";

describe("normalizeSearchText", () => {
  it("applies Unicode NFKC, then lower case", () => {
    // A full-width letter and a ligature are compatibility forms.
    expect(normalizeSearchText("Ｅpisode ﬁnal")).toBe("episode final");
    expect(normalizeSearchText("NEWS Desk")).toBe("news desk");
    // An Arabic presentation form becomes the plain letters.
    expect(normalizeSearchText("ﻻ")).toBe("لا");
  });

  it("unifies the alef forms", () => {
    for (const alef of ["أ", "إ", "آ", "ٱ"]) {
      expect(normalizeSearchText(alef)).toBe("ا");
    }
    expect(normalizeSearchText("إعلان")).toBe(normalizeSearchText("اعلان"));
    expect(normalizeSearchText("أعلان")).toBe(normalizeSearchText("اعلان"));
    expect(normalizeSearchText("آعلان")).toBe(normalizeSearchText("اعلان"));
    expect(normalizeSearchText("إعلان")).toBe("اعلان");
  });

  it("unifies alef maqsura with ya, and ta marbuta with ha", () => {
    expect(normalizeSearchText("ى")).toBe("ي");
    expect(normalizeSearchText("ة")).toBe("ه");
    expect(normalizeSearchText("مدرسة")).toBe(normalizeSearchText("مدرسه"));
    expect(normalizeSearchText("مستشفى")).toBe(normalizeSearchText("مستشفي"));
    expect(normalizeSearchText("مدرسة")).toBe("مدرسه");
    expect(normalizeSearchText("مستشفى")).toBe("مستشفي");
  });

  it("reads the Persian kaf and yeh as the Arabic letters", () => {
    expect(normalizeSearchText("ک")).toBe("ك");
    expect(normalizeSearchText("ی")).toBe("ي");
    expect(normalizeSearchText("کتاب")).toBe(normalizeSearchText("كتاب"));
    expect(normalizeSearchText("یوم")).toBe(normalizeSearchText("يوم"));
    expect(normalizeSearchText("کتاب")).toBe("كتاب");
  });

  it("reads hamza on waw and ya as the bare letter, and drops a lone hamza", () => {
    expect(normalizeSearchText("ؤ")).toBe("و");
    expect(normalizeSearchText("ئ")).toBe("ي");
    expect(normalizeSearchText("ء")).toBe("");
    expect(normalizeSearchText("مسؤول")).toBe(normalizeSearchText("مسوول"));
    expect(normalizeSearchText("مسؤول")).toBe("مسوول");
    expect(normalizeSearchText("هيئة")).toBe("هييه");
    expect(normalizeSearchText("سماء")).toBe("سما");
    expect(normalizeSearchText("جزء")).toBe(normalizeSearchText("جز"));
    // A hamza written as a mark over waw or ya is the same letter.
    expect(normalizeSearchText("\u0648\u0654")).toBe("و");
    expect(normalizeSearchText("\u064a\u0654")).toBe("ي");
  });

  it("removes tashkeel", () => {
    // Every mark from U+064B to U+065F, and the superscript alef U+0670.
    const marks = [
      ...Array.from({ length: 0x065f - 0x064b + 1 }, (_, i) =>
        String.fromCodePoint(0x064b + i),
      ),
      "ٰ",
    ];
    for (const mark of marks) {
      expect(normalizeSearchText(`ب${mark}`)).toBe("ب");
    }
    expect(normalizeSearchText("مَدْرَسَةٌ")).toBe("مدرسه");
    expect(normalizeSearchText("هٰذا")).toBe("هذا");
  });

  it("removes tatweel", () => {
    expect(normalizeSearchText("مــدرســة")).toBe("مدرسه");
    expect(normalizeSearchText("ـ")).toBe("");
  });

  it("maps Arabic-Indic and extended Arabic-Indic digits to 0 to 9", () => {
    expect(normalizeSearchText("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeSearchText("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(normalizeSearchText("٤٥")).toBe("45");
    expect(normalizeSearchText("۴۵")).toBe("45");
    expect(normalizeSearchText("الحلقة ٤٥")).toBe("الحلقه 45");
  });

  it("leaves text that needs no change as it is", () => {
    expect(normalizeSearchText("episode 45")).toBe("episode 45");
    expect(normalizeSearchText("اعلان جديد")).toBe("اعلان جديد");
    expect(normalizeSearchText("")).toBe("");
  });

  it("gives the same result when applied twice", () => {
    const samples = [
      "إعلانٌ جديدٌ ٤٥",
      "Ｍadrasa مدرسة",
      "مستشفى ۴۵",
      "مسؤول هيئة سماء کتاب یوم",
    ];
    for (const sample of samples) {
      const once = normalizeSearchText(sample);
      expect(normalizeSearchText(once)).toBe(once);
    }
  });
});
