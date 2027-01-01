// The email that sums up a person's notifications of a day or a week (#202):
// plain text and HTML, in English or Arabic. Each notification is the line
// the inbox shows, with its link, under the day it is from.
import type { Locale, SummaryFrequency } from "@mediaapp/shared";
import { oneLine } from "./invitation.ts";
import { escapeHtml, htmlEmail, wordsOf } from "./render.ts";
import type { EmailContent } from "./send.ts";

/** The delivery type of a summary. */
export const NOTIFICATION_SUMMARY_EMAIL = "notification_summary";

/** One notification of a summary, as plain text. */
export interface SummarizedNotification {
  /** One line on what happened. */
  text: string;
  /** What someone wrote with it, exactly as written, or null. */
  note: string | null;
  /** The absolute link to what it is about, or null for none. */
  link: string | null;
}

export interface NotificationSummaryInput {
  frequency: SummaryFrequency;
  /** Newest first, as `YYYY-MM-DD`, each with its notifications. */
  days: readonly {
    day: string;
    notifications: readonly SummarizedNotification[];
  }[];
  /** How many more wait in the inbox than are listed. */
  more: number;
  /** The absolute link to the inbox. */
  inboxLink: string;
  /** The absolute link to the person's notification settings. */
  settingsLink: string;
  organizationName: string;
}

/** A day as the language writes it: "Friday, January 1, 2027". */
function dayLabel(locale: Locale, day: string): string {
  // Digits are Latin in every language, as everywhere in the app.
  // eslint-disable-next-line no-restricted-syntax
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "full",
    timeZone: "UTC",
    numberingSystem: "latn",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** What someone wrote, in its own direction and with its line breaks. */
const noteHtml = (note: string) =>
  `<span dir="auto" style="display: block; color: #5c5c5c;">${escapeHtml(note).replaceAll(/\r\n?|\n/g, "<br>")}</span>`;

/** The summary in one language. Nothing anyone wrote is read as HTML. */
export function renderNotificationSummaryEmail(
  locale: Locale,
  summary: NotificationSummaryInput,
): EmailContent {
  const { frequency, days, more, inboxLink, settingsLink } = summary;
  const words = wordsOf(locale, NOTIFICATION_SUMMARY_EMAIL);
  // Set apart from the words around it, whatever its direction.
  const organization = `\u2068${oneLine(summary.organizationName)}\u2069`;
  const title = words.text(frequency, { organization });
  const rest =
    more > 0
      ? { key: words.plural("more", more), values: { count: more } }
      : undefined;

  const text = [
    title,
    "",
    ...days.flatMap(({ day, notifications }) => [
      dayLabel(locale, day),
      "",
      ...notifications.flatMap(({ text: line, note, link }) => [
        `- ${oneLine(line)}`,
        ...(note === null
          ? []
          : note.split(/\r\n?|\n/).map((part) => `  ${part}`)),
        ...(link === null ? [] : [`  ${link}`]),
        "",
      ]),
    ]),
    ...(rest ? [words.text(rest.key, rest.values), ""] : []),
    `${words.text("inbox")}:`,
    inboxLink,
    "",
    `${words.text("settings", { organization })}:`,
    settingsLink,
    "",
  ].join("\n");

  const paragraph = "font-size: 16px; line-height: 1.5; color: #1f1f1f;";
  const html = htmlEmail({
    locale,
    title: escapeHtml(title),
    heading: escapeHtml(title),
    intro: [],
    body: [
      ...days.flatMap(({ day, notifications }) => [
        `<h2 style="margin: 24px 0 8px; font-size: 14px; line-height: 1.5; color: #5c5c5c;">${escapeHtml(dayLabel(locale, day))}</h2>`,
        '<ul style="margin: 0; padding: 0; list-style: none;">',
        ...notifications.map(({ text: written, note, link }) => {
          const line = escapeHtml(oneLine(written));
          return `<li style="margin: 0 0 12px; ${paragraph}">${
            link === null
              ? line
              : `<a href="${escapeHtml(link)}" style="color: #1f1f1f;">${line}</a>`
          }${note === null ? "" : noteHtml(note)}</li>`;
        }),
        "</ul>",
      ]),
      ...(rest
        ? [
            `<p style="margin: 24px 0 0; ${paragraph}">${words.html(rest.key, rest.values)}</p>`,
          ]
        : []),
    ],
    action: { label: words.html("inbox"), href: escapeHtml(inboxLink) },
    notes: [
      `<a href="${escapeHtml(settingsLink)}" style="color: #5c5c5c;">${words.html("settings", { organization })}</a>`,
    ],
  });

  return { subject: title, text, html };
}
