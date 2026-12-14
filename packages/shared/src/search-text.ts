// The one normalization every search provider applies, to documents and to
// queries alike (#91, decision 8), so that "اعلان" finds "إعلان" whichever
// provider answers.

/** Alef with hamza above or below, alef with madda, alef wasla. */
const ALEF_FORMS = /[أإآٱ]/g;
/** Tashkeel (U+064B to U+065F, U+0670) and tatweel (U+0640). */
const MARKS = /[ً-ٰٟـ]/g;
/** Arabic-Indic (U+0660 to U+0669) and extended Arabic-Indic (U+06F0 to U+06F9) digits. */
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

function latinDigit(digit: string): string {
  const code = digit.charCodeAt(0);
  return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
}

/**
 * Text as search compares it: Unicode NFKC, lower case, the alef forms
 * أ إ آ ٱ as ا, ى as ي, ة as ه, the Persian kaf ک and yeh ی as ك and ي,
 * ؤ as و and ئ as ي, without a lone hamza ء, tashkeel or tatweel, and with
 * Arabic-Indic digits as 0 to 9. Applying it twice changes nothing.
 *
 * Every document in a search index was stored through this function, so a
 * change to it after an index is filled needs a full reindex.
 */
export function normalizeSearchText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(MARKS, "")
    .replace(ALEF_FORMS, "ا")
    .replace(/[ىیئ]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/ؤ/g, "و")
    .replace(/ء/g, "")
    .replace(/ة/g, "ه")
    .replace(ARABIC_DIGITS, latinDigit);
}
