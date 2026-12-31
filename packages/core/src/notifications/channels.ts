// The channels a notification can take, and what an organization's rule for
// one means for a person (#202). A channel added to the list appears in both
// settings pages as a column; the page needs only a name for it.
import type { NotificationRule } from "@mediaapp/shared";
import type { NotificationTypeDeclaration } from "../modules/manifest.ts";

export interface NotificationChannel {
  id: string;
  /** The rule for a type until the organization sets one. */
  startsAt(declaration: NotificationTypeDeclaration): NotificationRule;
}

/** The channel the delivery job writes to. */
export const INBOX_CHANNEL: NotificationChannel = {
  id: "inbox",
  startsAt: (declaration) => (declaration.default === "on" ? "on" : "optional"),
};

/** The channel whose emails the delivery job queues. */
export const EMAIL_CHANNEL: NotificationChannel = {
  id: "email",
  // Nobody gets email until they, or their organization, choose it.
  startsAt: () => "optional",
};

/** In the order of their columns. */
export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = [
  INBOX_CHANNEL,
  EMAIL_CHANNEL,
];

/** Whether the organization decided it, so that a person has no choice. */
export const isFixed = (rule: NotificationRule): boolean =>
  rule === "required" || rule === "off";

/** What a person gets who has made no choice, or has none. */
export const isOnByDefault = (rule: NotificationRule): boolean =>
  rule === "on" || rule === "required";
