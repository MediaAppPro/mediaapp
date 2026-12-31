// The email about one notification (#202): plain text and HTML, in English or
// Arabic. What it says is the notification's own words, the same as in the
// inbox.
import type { Locale } from "@mediaapp/shared";
import { oneLine } from "./invitation.ts";
import { escapeHtml, htmlEmail, wordsOf } from "./render.ts";
import type { EmailContent } from "./send.ts";

/** The delivery type of an email about one notification. */
export const NOTIFICATION_EMAIL = "notification";

export interface NotificationEmailInput {
  /** One line on what happened, as plain text. */
  text: string;
  /** What someone wrote with it, exactly as written, or null. */
  note: string | null;
  /** The absolute link to what it is about, or null for none. */
  link: string | null;
  /** The absolute link to the person's notification settings. */
  settingsLink: string;
  organizationName: string;
}

/**
 * The email in one language. The line is the subject too. Nothing anyone
 * wrote is read as HTML.
 */
export function renderNotificationEmail(
  locale: Locale,
  notification: NotificationEmailInput,
): EmailContent {
  const { note, link, settingsLink } = notification;
  const words = wordsOf(locale, NOTIFICATION_EMAIL);
  const line = oneLine(notification.text);
  // Set apart from the words around it, whatever its direction.
  const organization = `\u2068${oneLine(notification.organizationName)}\u2069`;

  const text = [
    line,
    "",
    ...(note === null ? [] : [note, ""]),
    ...(link === null ? [] : [`${words.text("action")}:`, link, ""]),
    `${words.text("settings", { organization })}:`,
    settingsLink,
    "",
  ].join("\n");

  const html = htmlEmail({
    locale,
    title: escapeHtml(line),
    heading: escapeHtml(line),
    // A note keeps its own direction and its line breaks.
    intro:
      note === null
        ? []
        : [
            `<span dir="auto" style="display: block;">${escapeHtml(note).replaceAll(/\r\n?|\n/g, "<br>")}</span>`,
          ],
    ...(link === null
      ? {}
      : { action: { label: words.html("action"), href: escapeHtml(link) } }),
    notes: [
      `<a href="${escapeHtml(settingsLink)}" style="color: #5c5c5c;">${words.html("settings", { organization })}</a>`,
    ],
  });

  return { subject: line, text, html };
}
