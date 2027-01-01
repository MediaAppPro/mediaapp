// What people are notified about, by type and channel (#202): the
// organization's rules, which its owners and admins set, and each person's
// own choices where a rule allows one.
import {
  type ChannelSetting,
  type EmailFrequency,
  type NotificationRule,
  OFFERED_EMAIL_FREQUENCIES,
  type OfferedEmailFrequency,
} from "@mediaapp/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.ts";
import {
  notificationEmailChoices,
  notificationPreferences,
  notificationRules,
} from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { NotificationTypeDeclaration } from "../modules/manifest.ts";
import type { ModuleRegistry } from "../modules/registry.ts";
import { asAccessAdministrator } from "../workspaces/access.ts";
import {
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  isFixed,
  isOnByDefault,
} from "./channels.ts";
import { notificationTypesOf } from "./core-types.ts";
import { type Recipient, asRecipient, shownModules } from "./inbox.ts";

/** What a type and a channel are named by in a map. */
const cell = (type: string, channel: string) => `${type} ${channel}`;

interface ShownType {
  type: string;
  moduleId: string;
  declaration: NotificationTypeDeclaration;
}

/** Core's types, then those of every enabled module, in installation order. */
async function shownTypes(
  tx: Transaction,
  registry: ModuleRegistry,
  orgId: string,
): Promise<ShownType[]> {
  return (await shownModules(tx, registry, orgId)).flatMap((moduleId) =>
    Object.entries(notificationTypesOf(registry, moduleId)).map(
      ([name, declaration]) => ({
        type: `${moduleId}.${name}`,
        moduleId,
        declaration,
      }),
    ),
  );
}

/**
 * The type and the channel a change names. Refused with
 * `error.notification.type_unknown` for a type no enabled module declares,
 * and with `error.notification.channel_unknown` for a channel there is not.
 */
async function namedCell(
  tx: Transaction,
  registry: ModuleRegistry,
  orgId: string,
  { type, channel }: NotificationCell,
  channels: readonly NotificationChannel[],
): Promise<{ type: ShownType; channel: NotificationChannel }> {
  const shown = (await shownTypes(tx, registry, orgId)).find(
    (one) => one.type === type,
  );
  if (!shown) {
    throw new CoreError("error.notification.type_unknown", 404, { type });
  }
  const known = channels.find((one) => one.id === channel);
  if (!known) {
    throw new CoreError("error.notification.channel_unknown", 404, { channel });
  }
  return { type: shown, channel: known };
}

/** The rules the organization has set, by `cell`. */
async function rulesSet(
  tx: Transaction,
  orgId: string,
): Promise<ReadonlyMap<string, NotificationRule>> {
  const rows = await tx
    .select({
      type: notificationRules.type,
      channel: notificationRules.channel,
      rule: notificationRules.rule,
    })
    .from(notificationRules)
    .where(eq(notificationRules.orgId, orgId));
  return new Map(rows.map((row) => [cell(row.type, row.channel), row.rule]));
}

/**
 * The organization's rule for one type in one channel: the one it set, or
 * what the channel starts at. `tx` is scoped to the organization.
 */
export async function notificationRuleFor(
  tx: Transaction,
  orgId: string,
  type: string,
  declaration: NotificationTypeDeclaration,
  channel: NotificationChannel,
): Promise<NotificationRule> {
  const [row] = await tx
    .select({ rule: notificationRules.rule })
    .from(notificationRules)
    .where(
      and(
        eq(notificationRules.orgId, orgId),
        eq(notificationRules.type, type),
        eq(notificationRules.channel, channel.id),
      ),
    );
  return row?.rule ?? channel.startsAt(declaration);
}

/** One type in one channel. */
export interface NotificationCell {
  /** The full key, `<module-id>.<type>`. */
  type: string;
  channel: string;
}

/** The organization's rules: a type a row, a channel a column. */
export interface NotificationRulesTable {
  channels: string[];
  types: {
    type: string;
    moduleId: string;
    rules: Record<string, NotificationRule>;
  }[];
}

/** The rules, for `actorId`, who must be an owner or admin. */
export function listNotificationRules(
  db: Database,
  registry: ModuleRegistry,
  orgId: string,
  actorId: string,
  channels: readonly NotificationChannel[] = NOTIFICATION_CHANNELS,
): Promise<NotificationRulesTable> {
  return asAccessAdministrator(db, orgId, actorId, async (tx) => {
    const types = await shownTypes(tx, registry, orgId);
    const set = await rulesSet(tx, orgId);
    return {
      channels: channels.map(({ id }) => id),
      types: types.map(({ type, moduleId, declaration }) => ({
        type,
        moduleId,
        rules: Object.fromEntries(
          channels.map((channel) => [
            channel.id,
            set.get(cell(type, channel.id)) ?? channel.startsAt(declaration),
          ]),
        ),
      })),
    };
  });
}

/**
 * Sets the organization's rule for one type in one channel, by `actorId`,
 * who must be an owner or admin. It applies from the next delivery; the
 * choices people made are kept for when a rule allows them again.
 */
export function setNotificationRule(
  db: Database,
  registry: ModuleRegistry,
  orgId: string,
  actorId: string,
  named: NotificationCell,
  rule: NotificationRule,
  channels: readonly NotificationChannel[] = NOTIFICATION_CHANNELS,
): Promise<{ rule: NotificationRule }> {
  return asAccessAdministrator(db, orgId, actorId, async (tx) => {
    await namedCell(tx, registry, orgId, named, channels);
    const { type, channel } = named;
    await tx
      .insert(notificationRules)
      .values({ orgId, type, channel, rule })
      .onConflictDoUpdate({
        target: [
          notificationRules.orgId,
          notificationRules.type,
          notificationRules.channel,
        ],
        set: { rule, updatedAt: sql`now()` },
      });
    return { rule };
  });
}

/** What a person gets under `rule`, given their own choice, if any. */
const settingOf = (
  rule: NotificationRule,
  chosen: boolean | undefined,
): ChannelSetting => {
  const fixed = isFixed(rule);
  const byDefault = isOnByDefault(rule);
  return { enabled: fixed ? byDefault : (chosen ?? byDefault), fixed };
};

/** What one person receives: a type a row, a channel a column. */
export interface NotificationSettingsTable {
  channels: string[];
  types: {
    type: string;
    moduleId: string;
    settings: Record<string, ChannelSetting>;
  }[];
  /** How email reaches them now: one that is offered. */
  emailFrequency: OfferedEmailFrequency;
}

/**
 * What a choice means now (#202): one for a summary, made before summaries
 * were sent, is kept and means an email for each until they are.
 */
const frequencyNow = (
  chosen: EmailFrequency | undefined,
): OfferedEmailFrequency =>
  OFFERED_EMAIL_FREQUENCIES.find((offered) => offered === chosen) ?? "each";

/** The person's settings, and which of them the organization decided. */
export function listNotificationSettings(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  channels: readonly NotificationChannel[] = NOTIFICATION_CHANNELS,
): Promise<NotificationSettingsTable> {
  const { orgId, userId } = recipient;
  return asRecipient(db, recipient, async (tx) => {
    const types = await shownTypes(tx, registry, orgId);
    const set = await rulesSet(tx, orgId);
    const choices = await tx
      .select({
        type: notificationPreferences.type,
        channel: notificationPreferences.channel,
        enabled: notificationPreferences.enabled,
      })
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.orgId, orgId),
          eq(notificationPreferences.userId, userId),
        ),
      );
    const chosen = new Map(
      choices.map((row) => [cell(row.type, row.channel), row.enabled]),
    );
    const [email] = await tx
      .select({ frequency: notificationEmailChoices.frequency })
      .from(notificationEmailChoices)
      .where(
        and(
          eq(notificationEmailChoices.orgId, orgId),
          eq(notificationEmailChoices.userId, userId),
        ),
      );
    return {
      channels: channels.map(({ id }) => id),
      types: types.map(({ type, moduleId, declaration }) => ({
        type,
        moduleId,
        settings: Object.fromEntries(
          channels.map((channel) => {
            const key = cell(type, channel.id);
            const rule = set.get(key) ?? channel.startsAt(declaration);
            return [channel.id, settingOf(rule, chosen.get(key))];
          }),
        ),
      })),
      emailFrequency: frequencyNow(email?.frequency),
    };
  });
}

/**
 * Turns a type on or off in one channel for the person. Refused with
 * `error.notification.fixed` where the organization decided it.
 */
export function setNotificationPreference(
  db: Database,
  registry: ModuleRegistry,
  recipient: Recipient,
  named: NotificationCell,
  enabled: boolean,
  channels: readonly NotificationChannel[] = NOTIFICATION_CHANNELS,
): Promise<ChannelSetting> {
  const { orgId } = recipient;
  return asRecipient(db, recipient, async (tx) => {
    const { type, channel } = await namedCell(
      tx,
      registry,
      orgId,
      named,
      channels,
    );
    const rule = await notificationRuleFor(
      tx,
      orgId,
      type.type,
      type.declaration,
      channel,
    );
    if (isFixed(rule)) {
      throw new CoreError("error.notification.fixed", 409, { ...named });
    }
    await tx
      .insert(notificationPreferences)
      .values({
        ...recipient,
        type: named.type,
        channel: named.channel,
        enabled,
      })
      .onConflictDoUpdate({
        target: [
          notificationPreferences.orgId,
          notificationPreferences.userId,
          notificationPreferences.type,
          notificationPreferences.channel,
        ],
        set: { enabled, updatedAt: sql`now()` },
      });
    return settingOf(rule, enabled);
  });
}

/** Chooses how email reaches the person in this organization. */
export function setEmailFrequency(
  db: Database,
  recipient: Recipient,
  frequency: OfferedEmailFrequency,
): Promise<{ emailFrequency: OfferedEmailFrequency }> {
  return asRecipient(db, recipient, async (tx) => {
    await tx
      .insert(notificationEmailChoices)
      .values({ ...recipient, frequency })
      .onConflictDoUpdate({
        target: [
          notificationEmailChoices.orgId,
          notificationEmailChoices.userId,
        ],
        set: { frequency, updatedAt: sql`now()` },
      });
    return { emailFrequency: frequency };
  });
}
