// The email renderer (#104): words from `messages/<locale>.json`, filled in
// with a small helper that HTML-escapes every value. No template engine.
import type { Locale } from "@mediaapp/shared";
import ar from "./messages/ar.json" with { type: "json" };
import en from "./messages/en.json" with { type: "json" };

/** One email's words, by key. Plural keys end in `_<category>`. */
type Words = Readonly<Record<string, string>>;

const MESSAGES: Readonly<Record<Locale, Readonly<Record<string, Words>>>> = {
  en,
  ar,
};

/** Values put into a message, by placeholder name. */
export type Values = Readonly<Record<string, string | number>>;

/**
 * Numbers are written with Latin digits in both languages, as everywhere in
 * the app.
 */
const asText = (value: string | number) =>
  typeof value === "number" ? String(value) : value;

/** Makes a value safe inside HTML text and inside a quoted attribute. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Puts the values into `{{name}}` placeholders. Throws, as a programming
 * error, for a placeholder with no value.
 */
export function fill(
  template: string,
  values: Values,
  escape: (value: string) => string = (value) => value,
): string {
  return template.replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) throw new Error(`no value for {{${name}}}`);
    return escape(asText(value));
  });
}

/** Reads an email's words in one language. */
export function wordsOf(locale: Locale, email: string) {
  const words = MESSAGES[locale][email];
  if (!words) throw new Error(`no words for the ${email} email`);
  const raw = (key: string) => {
    const value = words[key];
    if (value === undefined) throw new Error(`no ${email}.${key} in ${locale}`);
    return value;
  };
  /** The message as plain text. */
  const text = (key: string, values: Values = {}) => fill(raw(key), values);
  /** The message as HTML: its words and every value escaped. */
  const html = (key: string, values: Values = {}) =>
    fill(escapeHtml(raw(key)), values, escapeHtml);
  /** The plural form of `key` for `count`, which it may also hold. */
  const plural = (key: string, count: number) => {
    const form = `${key}_${new Intl.PluralRules(locale).select(count)}`;
    return Object.hasOwn(words, form) ? form : `${key}_other`;
  };
  return { text, html, plural };
}

/** The parts of a simple email: a heading, paragraphs and a button. */
export interface EmailLayout {
  locale: Locale;
  /** Already escaped, as are the other parts. */
  title: string;
  heading: string;
  /** Paragraphs before the button. */
  intro: readonly string[];
  /** Elements between those and the button, such as a list. */
  body?: readonly string[];
  action?: { label: string; href: string };
  /** Small paragraphs after the button. */
  notes: readonly string[];
}

/**
 * A simple inline-styled HTML email. Right-to-left for Arabic, with logical
 * alignment only. No remote images and no tracking.
 */
export function htmlEmail(layout: EmailLayout): string {
  const dir = layout.locale === "ar" ? "rtl" : "ltr";
  const text =
    "margin: 0 0 16px; font-size: 16px; line-height: 1.5; color: #1f1f1f;";
  const small =
    "margin: 0 0 12px; font-size: 13px; line-height: 1.5; color: #5c5c5c;";
  return [
    "<!DOCTYPE html>",
    `<html lang="${layout.locale}" dir="${dir}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${layout.title}</title>`,
    "</head>",
    `<body dir="${dir}" style="margin: 0; padding: 24px 12px; background: #f4f4f2; font-family: -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif;">`,
    `<div dir="${dir}" style="max-width: 560px; margin: 0 auto; padding: 32px 24px; background: #ffffff; border-radius: 8px; text-align: start;">`,
    `<h1 style="margin: 0 0 16px; font-size: 20px; line-height: 1.3; color: #1f1f1f;">${layout.heading}</h1>`,
    ...layout.intro.map((paragraph) => `<p style="${text}">${paragraph}</p>`),
    ...(layout.body ?? []),
    ...(layout.action
      ? [
          `<p style="margin: 24px 0;"><a href="${layout.action.href}" style="display: inline-block; padding: 12px 20px; background: #1f1f1f; color: #ffffff; font-size: 16px; text-decoration: none; border-radius: 6px;">${layout.action.label}</a></p>`,
        ]
      : []),
    ...layout.notes.map((paragraph) => `<p style="${small}">${paragraph}</p>`),
    "</div>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
