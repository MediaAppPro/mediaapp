// The invitation email (#104): plain text and HTML, in English or Arabic.
import type { Locale } from "@mediaapp/shared";
import { escapeHtml, htmlEmail, wordsOf } from "./render.ts";
import type { EmailContent } from "./send.ts";

/** The delivery type of an invitation email. */
export const INVITATION_EMAIL = "invitation";

export interface InvitationEmailInput {
  organizationName: string;
  /** The absolute link, with the token. */
  link: string;
  /** Days left before the invitation expires. */
  days: number;
}

/**
 * The invitation email in one language. The subject holds no user data: no
 * organization and no person.
 */
export function renderInvitationEmail(
  locale: Locale,
  { organizationName, link, days }: InvitationEmailInput,
): EmailContent {
  const words = wordsOf(locale, INVITATION_EMAIL);
  const values = { organization: organizationName, count: days };
  const expiry = words.plural("expiry", days);

  const text = [
    words.text("body", values),
    "",
    `${words.text("action")}:`,
    link,
    "",
    words.text(expiry, values),
    words.text("ignore"),
    "",
  ].join("\n");

  const href = escapeHtml(link);
  const html = htmlEmail({
    locale,
    title: words.html("subject"),
    heading: words.html("heading"),
    intro: [words.html("body", values)],
    action: { label: words.html("action"), href },
    notes: [
      words.html(expiry, values),
      words.html("fallback"),
      // A link reads left to right, also inside Arabic text.
      `<span dir="ltr" style="word-break: break-all;"><a href="${href}" style="color: #1f1f1f;">${href}</a></span>`,
      words.html("ignore"),
    ],
  });

  return { subject: words.text("subject"), text, html };
}
