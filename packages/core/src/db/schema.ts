// Tables owned by core; drizzle-kit generates migrations from this file.
// Triggers, FORCE ROW LEVEL SECURITY and the instance row are in the custom
// migration that follows the generated one.
import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import {
  bigint,
  type AnyPgColumn,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type AccessSubject,
  DEFAULT_SUMMARY_TIMES,
  EMAIL_FREQUENCIES,
  type Locale,
  NOTIFICATION_RULES,
  type Role,
  SUMMARY_FREQUENCIES,
  TIME_ZONE_MAX,
} from "@mediaapp/shared";
import { EMAIL_RECORD_RETENTION } from "../email/retention-days.ts";
import { user } from "./auth-schema.ts";

export * from "./auth-schema.ts";

export const coreSchema = pgSchema("core");

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** The organization set with `set_config('app.org_id', ..., true)`. */
const currentOrg = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
/** The user set with `set_config('app.user_id', ..., true)`. */
const currentUser = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

/**
 * Set by core at startup while it looks for the organizations that still
 * lack the defaults of a declared workspace-scoped permission: it may then
 * read every organization's id and its `permission_defaults` rows.
 */
const permissionDefaultsSweep = sql`current_setting('app.permission_defaults_sweep', true) = 'on'`;

// The roles are defined once, in the shared schemas.
export { ROLES, type Role } from "@mediaapp/shared";

export const organization = coreSchema
  .table(
    "organization",
    {
      orgId: uuid("org_id").primaryKey().defaultRandom(),
      slug: text("slug").notNull().unique(),
      name: text("name").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      /**
       * The number the next workspace gets (#105, "Workspace numbers").
       * Workspace 0 is created with the organization; each later one takes
       * this value and raises it in the same transaction, so a number is
       * never given twice, even after its workspace is archived.
       */
      nextWorkspaceNumber: integer("next_workspace_number")
        .notNull()
        .default(1),
      /**
       * The organization's time zone, an IANA name (#105, "Organization
       * settings"; #75). Times are stored in UTC; core checks the name
       * against the runtime's list when it is changed.
       */
      timeZone: text("time_zone").notNull().default("UTC"),
      /**
       * The language for anyone who has not chosen one (`auth.user.locale`
       * is null): emails rendered on the server, invitation emails, and
       * the web app's first load.
       */
      defaultLanguage: text("default_language")
        .$type<Locale>()
        .notNull()
        .default("en"),
    },
    (table) => [
      check(
        "organization_next_workspace_number",
        sql`${table.nextWorkspaceNumber} >= 1`,
      ),
      check(
        "organization_time_zone",
        sql`char_length(${table.timeZone}) between 1 and 64`,
      ),
      check(
        "organization_default_language",
        sql`${table.defaultLanguage} in ('en', 'ar')`,
      ),
      pgPolicy("organization_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      // A user may see the organizations they belong to, to choose one, but
      // only while no organization is set: a transaction of one
      // organization never shows another's row, even the user's own.
      pgPolicy("organization_member", {
        for: "select",
        using: sql`${currentOrg} is null and exists (select 1 from core.membership m where m.org_id = ${table.orgId} and m.user_id = ${currentUser})`,
      }),
      pgPolicy("organization_permission_defaults", {
        for: "select",
        using: permissionDefaultsSweep,
      }),
    ],
  )
  .enableRLS();

export const membership = coreSchema
  .table(
    "membership",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      role: text("role").$type<Role>().notNull(),
      /**
       * Whether this owner is the organization's primary owner (#176). The
       * index below allows one per organization and the check allows only an
       * owner; the triggers of migration 0041 refuse an organization with
       * none.
       */
      primaryOwner: boolean("primary_owner").notNull().default(false),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.userId] }),
      index("membership_user_id_idx").on(table.userId),
      uniqueIndex("membership_one_primary_owner")
        .on(table.orgId)
        .where(sql`${table.primaryOwner}`),
      check(
        "membership_primary_owner_role",
        sql`not ${table.primaryOwner} or ${table.role} = 'owner'`,
      ),
      check(
        "membership_role",
        sql`${table.role} in ('owner', 'admin', 'member')`,
      ),
      pgPolicy("membership_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      // A user may list their own memberships across organizations, but
      // only while no organization is set (at sign-in, in the organization
      // chooser); with one set, only that organization's rows show.
      pgPolicy("membership_own", {
        for: "select",
        using: sql`${currentOrg} is null and ${table.userId} = ${currentUser}`,
      }),
    ],
  )
  .enableRLS();

export const invitation = coreSchema
  .table(
    "invitation",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** Lower-cased. */
      email: text("email").notNull(),
      role: text("role").$type<Role>().notNull(),
      /** SHA-256 of the secret. The secret itself is never stored. */
      tokenHash: bytea("token_hash").notNull().unique(),
      invitedBy: uuid("invited_by").references(() => user.id, {
        onDelete: "set null",
      }),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      acceptedAt: timestamp("accepted_at", { withTimezone: true }),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
      /**
       * The workspace the person joins on acceptance, with
       * `workspace_role_id`; both or neither (#105).
       */
      workspaceId: uuid("workspace_id"),
      workspaceRoleId: uuid("workspace_role_id"),
      /** The email that carries it, while the install sends email (#104). */
      emailDeliveryId: uuid("email_delivery_id").references(
        () => emailDelivery.id,
        { onDelete: "set null" },
      ),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      // Deleting an email's record looks here for the invitation it belonged to.
      index("invitation_email_delivery_idx")
        .on(table.emailDeliveryId)
        .where(sql`${table.emailDeliveryId} is not null`),
      uniqueIndex("invitation_pending_email")
        .on(table.orgId, table.email)
        .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
      check(
        "invitation_role",
        sql`${table.role} in ('owner', 'admin', 'member')`,
      ),
      check(
        "invitation_workspace_role",
        sql`(${table.workspaceId} is null) = (${table.workspaceRoleId} is null)`,
      ),
      foreignKey({
        name: "invitation_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      foreignKey({
        name: "invitation_workspace_role_fk",
        columns: [table.orgId, table.workspaceRoleId],
        foreignColumns: [workspaceRoles.orgId, workspaceRoles.id],
      }),
      pgPolicy("invitation_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * Which installed modules an organization has turned on (module contract,
 * section 7). No row means disabled. Disabling keeps the module's data.
 */
export const organizationModule = coreSchema
  .table(
    "organization_module",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      moduleId: text("module_id").notNull(),
      enabled: boolean("enabled").notNull(),
      /**
       * When the module was last turned on; null if never recorded. A job
       * queued before this moment waited while the module was off (module
       * contract, section 8).
       */
      enabledAt: timestamp("enabled_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.moduleId] }),
      pgPolicy("organization_module_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * A module's settings for one organization (module contract, section 4).
 * Secret fields are in `secrets`, each encrypted on its own.
 */
export const moduleSetting = coreSchema
  .table(
    "module_setting",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      moduleId: text("module_id").notNull(),
      values: jsonb("values")
        .$type<Record<string, unknown>>()
        .notNull()
        .default({}),
      secrets: jsonb("secrets")
        .$type<Record<string, string>>()
        .notNull()
        .default({}),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.moduleId] }),
      pgPolicy("module_setting_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/** Set by the outbox relay, the one reader of every organization's rows. */
const outboxRelay = sql`current_setting('app.outbox_relay', true) = 'on'`;

/**
 * Events and jobs written in the same transaction as the data change, then
 * moved to BullMQ by the relay (module contract, sections 6 and 10).
 */
export const outbox = coreSchema
  .table(
    "outbox",
    {
      id: uuid("id").primaryKey(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      kind: text("kind", { enum: ["event", "job"] }).notNull(),
      name: text("name").notNull(),
      body: jsonb("body").notNull(),
      /**
       * The order the rows were written in, which the relay claims them by:
       * `created_at` is the same for every row of one transaction.
       */
      seq: bigint("seq", { mode: "number" })
        .notNull()
        .generatedAlwaysAsIdentity(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      /** The relay skips a row until then while another relay holds it. */
      availableAt: timestamp("available_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      index("outbox_available_idx").on(table.availableAt),
      index("outbox_seq_idx").on(table.seq),
      check("outbox_kind", sql`${table.kind} in ('event', 'job')`),
      pgPolicy("outbox_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("outbox_relay", {
        for: "all",
        using: outboxRelay,
        withCheck: outboxRelay,
      }),
    ],
  )
  .enableRLS();

/**
 * Jobs of a module that was disabled when they were due to run, kept by their
 * `whenDisabled` policy (module contract, section 8).
 */
export const parkedJob = coreSchema
  .table(
    "parked_job",
    {
      id: uuid("id").primaryKey(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      moduleId: text("module_id").notNull(),
      name: text("name").notNull(),
      policy: text("policy", { enum: ["expire", "resume", "hold"] }).notNull(),
      data: jsonb("data"),
      progress: jsonb("progress"),
      /**
       * The id of the workspace the job was queued in, so it runs there when
       * it is queued again. A plain value, like a module's.
       */
      workspaceId: uuid("workspace_id"),
      queuedAt: timestamp("queued_at", { withTimezone: true }).notNull(),
      /** For `expire`: dropped from this moment on. */
      expiresAt: timestamp("expires_at", { withTimezone: true }),
      parkedAt: timestamp("parked_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      index("parked_job_module_idx").on(table.orgId, table.moduleId),
      check(
        "parked_job_policy",
        sql`${table.policy} in ('expire', 'resume', 'hold')`,
      ),
      pgPolicy("parked_job_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/** The organization and the signed-in user are both the row's. */
const ownRow = (table: { orgId: AnyColumn; userId: AnyColumn }) =>
  sql`${table.orgId} = ${currentOrg} and ${table.userId} = ${currentUser}`;

/**
 * Set by the notification delivery job, which writes rows for many
 * recipients of the organization and reads their preferences and mutes.
 */
const notificationDelivery = sql`current_setting('app.notification_delivery', true) = 'on'`;

/**
 * Set by the job that sends summaries when they are due (#202). It finds the
 * organizations with something waiting, and then works in one at a time.
 */
const notificationSummaries = sql`current_setting('app.notification_summaries', true) = 'on'`;

/** How long a notification is kept, read or not (#92, decision 2). */
export const NOTIFICATION_RETENTION_DAYS = 90;

/**
 * Set by the daily retention job. It reaches every organization's rows, but
 * only those older than the retention period.
 */
const notificationRetention = (createdAt: AnyColumn) =>
  sql`current_setting('app.notification_retention', true) = 'on' and ${createdAt} < now() - make_interval(days => ${sql.raw(String(NOTIFICATION_RETENTION_DAYS))})`;

/**
 * The in-app inbox, one row per recipient (#92). A recipient reads, marks
 * and deletes only their own rows; only the delivery job inserts.
 */
export const notifications = coreSchema
  .table(
    "notifications",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** The recipient. */
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      /** The full key, `<module-id>.<type>`. */
      type: text("type").notNull(),
      /** The module that sent it. */
      moduleId: text("module_id").notNull(),
      /** The user who caused it, if any. */
      actorId: uuid("actor_id").references(() => user.id, {
        onDelete: "set null",
      }),
      params: jsonb("params")
        .$type<Record<string, unknown>>()
        .notNull()
        .default({}),
      /** A route key of the sending module and its parameters; never a URL. */
      target: jsonb("target").$type<{
        route: string;
        params: Record<string, unknown>;
      }>(),
      groupKey: text("group_key"),
      /**
       * The workspace a workspace-scoped type is about; null for an
       * organization-level one (#105). Shown only to a viewer who can open
       * it.
       */
      workspaceId: uuid("workspace_id"),
      /** What caused it; with `user_id`, makes a repeated delivery add nothing. */
      sourceId: uuid("source_id").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      readAt: timestamp("read_at", { withTimezone: true }),
    },
    (table) => [
      uniqueIndex("notifications_source_idx").on(table.userId, table.sourceId),
      index("notifications_inbox_idx").on(
        table.orgId,
        table.userId,
        table.createdAt.desc(),
        table.id.desc(),
      ),
      index("notifications_unread_idx")
        .on(table.orgId, table.userId, table.moduleId)
        .where(sql`${table.readAt} is null`),
      index("notifications_created_idx").on(table.createdAt),
      foreignKey({
        name: "notifications_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      check("notifications_type", sql`length(${table.type}) <= 128`),
      check(
        "notifications_params",
        sql`jsonb_typeof(${table.params}) = 'object' and octet_length(${table.params}::text) <= 8192`,
      ),
      check(
        "notifications_target",
        sql`${table.target} is null or octet_length(${table.target}::text) <= 2048`,
      ),
      check("notifications_group_key", sql`length(${table.groupKey}) <= 200`),
      pgPolicy("notifications_read", {
        for: "select",
        using: ownRow(table),
      }),
      pgPolicy("notifications_update", {
        for: "update",
        using: ownRow(table),
        withCheck: ownRow(table),
      }),
      pgPolicy("notifications_delete", {
        for: "delete",
        using: ownRow(table),
      }),
      pgPolicy("notifications_deliver", {
        for: "insert",
        withCheck: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
      // Whether what waits for a summary has been read.
      pgPolicy("notifications_summaries_read", {
        for: "select",
        using: sql`${notificationSummaries} and ${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("notifications_retention_read", {
        for: "select",
        using: notificationRetention(table.createdAt),
      }),
      pgPolicy("notifications_retention_delete", {
        for: "delete",
        using: notificationRetention(table.createdAt),
      }),
    ],
  )
  .enableRLS();

/** A channel's name, as in `NOTIFICATION_CHANNELS`; the list is in code. */
const channelName = (channel: AnyPgColumn) =>
  sql`${channel} ~ '^[a-z][a-z0-9_]*$' and length(${channel}) <= 32`;

/**
 * What an organization decides for one notification type in one channel
 * (#202). No row means what the channel starts at. Every member's settings
 * and the delivery job read it; only owners, admins and core write it.
 */
export const notificationRules = coreSchema
  .table(
    "notification_rules",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** The full key, `<module-id>.<type>`. */
      type: text("type").notNull(),
      channel: text("channel").notNull(),
      rule: text("rule", { enum: NOTIFICATION_RULES }).notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.type, table.channel] }),
      check("notification_rules_type", sql`length(${table.type}) <= 128`),
      check("notification_rules_channel", channelName(table.channel)),
      check(
        "notification_rules_rule",
        sql`${table.rule} in ('on', 'optional', 'required', 'off')`,
      ),
      ...accessRulePolicies("notification_rules", table.orgId),
    ],
  )
  .enableRLS();

/**
 * How email reaches a user in one organization (#202): one for each
 * notification, or a summary a day or a week. No row means each.
 */
export const notificationEmailChoices = coreSchema
  .table(
    "notification_email_choices",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      frequency: text("frequency", { enum: EMAIL_FREQUENCIES }).notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.userId] }),
      check(
        "notification_email_choices_frequency",
        sql`${table.frequency} in ('each', 'daily', 'weekly')`,
      ),
      pgPolicy("notification_email_choices_own", {
        for: "all",
        using: ownRow(table),
        withCheck: ownRow(table),
      }),
      pgPolicy("notification_email_choices_deliver", {
        for: "select",
        using: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * When an organization's summaries are sent (#202): the hour on the clock of
 * a time zone, and the day of the weekly one. No row means
 * `DEFAULT_SUMMARY_TIMES`. Everyone in the organization reads it; only
 * owners, admins and core write it.
 */
export const notificationSummaryTimes = coreSchema
  .table(
    "notification_summary_times",
    {
      orgId: uuid("org_id")
        .primaryKey()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      hour: smallint("hour").notNull().default(DEFAULT_SUMMARY_TIMES.hour),
      /** An IANA name, as `timeZoneName` gives it. */
      timeZone: text("time_zone")
        .notNull()
        .default(DEFAULT_SUMMARY_TIMES.timeZone),
      /** As ISO 8601 counts: Monday is 1. */
      weekday: smallint("weekday")
        .notNull()
        .default(DEFAULT_SUMMARY_TIMES.weekday),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      check(
        "notification_summary_times_hour",
        sql`${table.hour} between 0 and 23`,
      ),
      check(
        "notification_summary_times_time_zone",
        sql`length(${table.timeZone}) between 1 and ${sql.raw(String(TIME_ZONE_MAX))}`,
      ),
      check(
        "notification_summary_times_weekday",
        sql`${table.weekday} between 1 and 7`,
      ),
      ...accessRulePolicies("notification_summary_times", table.orgId),
    ],
  )
  .enableRLS();

/**
 * What waits for a person's next summary, and what the last ones held
 * (#202): one row per notification that email reaches them with while they
 * have a summary chosen. It holds what the notification says, because one
 * that goes to email only is nowhere else. `email_id` is set once its
 * summary is queued; the row is then kept for some days, so that a delivery
 * that runs again finds it.
 */
export const notificationSummaryItems = coreSchema
  .table(
    "notification_summary_items",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** The recipient. */
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      /** What caused it, as in `notifications`. */
      sourceId: uuid("source_id").notNull(),
      /** The summary it goes out in, whatever the person chooses later. */
      frequency: text("frequency", { enum: SUMMARY_FREQUENCIES }).notNull(),
      type: text("type").notNull(),
      moduleId: text("module_id").notNull(),
      actorId: uuid("actor_id").references(() => user.id, {
        onDelete: "set null",
      }),
      params: jsonb("params").$type<Record<string, unknown>>().notNull(),
      target: jsonb("target").$type<{
        route: string;
        params: Record<string, unknown>;
      }>(),
      workspaceId: uuid("workspace_id"),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      emailId: uuid("email_id").references(
        (): AnyPgColumn => emailDelivery.id,
        { onDelete: "cascade" },
      ),
    },
    (table) => [
      primaryKey({ columns: [table.userId, table.sourceId] }),
      index("notification_summary_items_waiting_idx")
        .on(table.orgId, table.frequency, table.createdAt)
        .where(sql`${table.emailId} is null`),
      index("notification_summary_items_email_idx").on(table.emailId),
      foreignKey({
        name: "notification_summary_items_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      check(
        "notification_summary_items_frequency",
        sql`${table.frequency} in ('daily', 'weekly')`,
      ),
      check(
        "notification_summary_items_type",
        sql`length(${table.type}) <= 128`,
      ),
      check(
        "notification_summary_items_params",
        sql`jsonb_typeof(${table.params}) = 'object' and octet_length(${table.params}::text) <= 8192`,
      ),
      check(
        "notification_summary_items_target",
        sql`${table.target} is null or octet_length(${table.target}::text) <= 2048`,
      ),
      // The email is made as its recipient.
      pgPolicy("notification_summary_items_own", {
        for: "select",
        using: ownRow(table),
      }),
      pgPolicy("notification_summary_items_deliver_read", {
        for: "select",
        using: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("notification_summary_items_deliver", {
        for: "insert",
        withCheck: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("notification_summary_items_find", {
        for: "select",
        using: notificationSummaries,
      }),
      pgPolicy("notification_summary_items_queue", {
        for: "update",
        using: sql`${notificationSummaries} and ${table.orgId} = ${currentOrg}`,
        withCheck: sql`${notificationSummaries} and ${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("notification_summary_items_remove", {
        for: "delete",
        using: sql`${notificationSummaries} and ${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * A user's choice for one notification type in one channel, in one
 * organization. No row means what the organization's rule starts at. It
 * counts only while that rule allows a choice, and is kept while it does
 * not (#202).
 */
export const notificationPreferences = coreSchema
  .table(
    "notification_preferences",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      /** The full key, `<module-id>.<type>`. */
      type: text("type").notNull(),
      channel: text("channel").notNull(),
      enabled: boolean("enabled").notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({
        columns: [table.orgId, table.userId, table.type, table.channel],
      }),
      check("notification_preferences_type", sql`length(${table.type}) <= 128`),
      check("notification_preferences_channel", channelName(table.channel)),
      pgPolicy("notification_preferences_own", {
        for: "all",
        using: ownRow(table),
        withCheck: ownRow(table),
      }),
      pgPolicy("notification_preferences_deliver", {
        for: "select",
        using: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/** "Stop notifications about this": a group key a user muted. */
export const notificationMutes = coreSchema
  .table(
    "notification_mutes",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
      groupKey: text("group_key").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.userId, table.groupKey] }),
      check(
        "notification_mutes_group_key",
        sql`length(${table.groupKey}) <= 200`,
      ),
      pgPolicy("notification_mutes_own", {
        for: "all",
        using: ownRow(table),
        withCheck: ownRow(table),
      }),
      pgPolicy("notification_mutes_deliver", {
        for: "select",
        using: sql`${notificationDelivery} and ${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * The documents of core's PostgreSQL search provider (#91, decision 8). The
 * texts are stored normalized by `normalizeSearchText`; the `tsv` columns and
 * the trigram indexes are built from them. `text` is what a document is found
 * by first, such as a title; `detail` is the rest, empty for none.
 */
export const searchDocuments = coreSchema
  .table(
    "search_documents",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** `<owner>.<kind>`, such as `items.item`. */
      source: text("source").notNull(),
      id: text("id").notNull(),
      text: text("text").notNull(),
      tsv: tsvector("tsv")
        .notNull()
        .generatedAlwaysAs(
          (): SQL =>
            sql`to_tsvector('simple'::regconfig, ${searchDocuments.text})`,
        ),
      detail: text("detail").notNull().default(""),
      detailTsv: tsvector("detail_tsv")
        .notNull()
        .generatedAlwaysAs(
          (): SQL =>
            sql`to_tsvector('simple'::regconfig, ${searchDocuments.detail})`,
        ),
      attributes: jsonb("attributes")
        .$type<Record<string, string | number | null>>()
        .notNull()
        .default({}),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.source, table.id] }),
      index("search_documents_tsv_idx").using("gin", table.tsv),
      index("search_documents_text_trgm_idx").using(
        "gin",
        table.text.op("gin_trgm_ops"),
      ),
      index("search_documents_detail_tsv_idx").using("gin", table.detailTsv),
      index("search_documents_detail_trgm_idx").using(
        "gin",
        table.detail.op("gin_trgm_ops"),
      ),
      pgPolicy("search_documents_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/** The usual policy: rows of the organization in `app.org_id` only. */
const orgPolicy = (name: string, orgId: AnyPgColumn) =>
  pgPolicy(name, {
    for: "all",
    using: sql`${orgId} = ${currentOrg}`,
    withCheck: sql`${orgId} = ${currentOrg}`,
  });

/**
 * Set only while `core.visible_workspaces()` reads the workspace tables, so
 * their policies do not call it again from inside it.
 */
const insideVisibleWorkspaces = sql`current_setting('app.workspace_visibility', true) = 'on'`;

/**
 * The policies of a table of who is in a workspace: `core.workspace_members`
 * and `core.team_workspace` (#103). Reading: rows of the organization in
 * `app.org_id`, in a workspace the transaction may open, as for every
 * workspace-level table (module contract, section 20), with the escape
 * `core.visible_workspaces()` reads them through. Writing (insert,
 * update, delete): also only in a workspace `core.managed_workspaces()`
 * lists, the workspaces where the transaction holds
 * `workspace.members.manage` (every one for owners, admins and core). Both
 * lists are computed once per statement. The routes still check the #119
 * rules; this only keeps a member who may not manage a workspace from
 * writing who is in it.
 */
const workspaceAccessPolicies = (
  name: string,
  orgId: AnyPgColumn,
  workspaceId: AnyPgColumn,
) => {
  const visible = sql`${orgId} = ${currentOrg} and (${insideVisibleWorkspaces} or ${workspaceId} = any ((select core.visible_workspaces())::uuid[]))`;
  const writable = sql`${orgId} = ${currentOrg} and ${workspaceId} = any ((select core.visible_workspaces())::uuid[]) and ${workspaceId} = any ((select core.managed_workspaces())::uuid[])`;
  return [
    pgPolicy(`${name}_read`, { for: "select", using: visible }),
    pgPolicy(`${name}_insert`, { for: "insert", withCheck: writable }),
    pgPolicy(`${name}_update`, {
      for: "update",
      using: writable,
      withCheck: writable,
    }),
    pgPolicy(`${name}_delete`, { for: "delete", using: writable }),
  ];
};

/**
 * The policies of `core.workspaces` itself. Reading: as `workspaceAccessPolicies`,
 * and every row for a transaction that sees all workspaces. Writing (insert,
 * update, delete): only a transaction that sees all workspaces, that is
 * owners, admins and core acting for the whole organization; a member may
 * not rename or remove a workspace they belong to. Both once per statement.
 * Seeing all also lets a new workspace be written, which the list read for
 * the statement cannot contain yet.
 */
const workspacesPolicies = (orgId: AnyPgColumn, id: AnyPgColumn) => {
  const seesAll = sql`(select core.sees_all_workspaces())`;
  const visible = sql`${orgId} = ${currentOrg} and (${insideVisibleWorkspaces} or ${seesAll} or ${id} = any ((select core.visible_workspaces())::uuid[]))`;
  const writable = sql`${orgId} = ${currentOrg} and ${seesAll}`;
  return [
    pgPolicy("workspaces_read", { for: "select", using: visible }),
    pgPolicy("workspaces_insert", { for: "insert", withCheck: writable }),
    pgPolicy("workspaces_update", {
      for: "update",
      using: writable,
      withCheck: writable,
    }),
    pgPolicy("workspaces_delete", { for: "delete", using: writable }),
  ];
};

/**
 * The policies of a table of access rules that only owners, admins and core
 * may change, such as the workspace roles and their permissions (#105,
 * decision 4). Reading: rows of the organization in `app.org_id`. Writing
 * (insert, update, delete): only a transaction that sees every workspace of
 * the organization, as for `core.workspaces`, once per statement.
 */
const accessRulePolicies = (name: string, orgId: AnyPgColumn) => {
  const current = sql`${orgId} = ${currentOrg}`;
  const writable = sql`${orgId} = ${currentOrg} and (select core.sees_all_workspaces())`;
  return [
    pgPolicy(`${name}_read`, { for: "select", using: current }),
    pgPolicy(`${name}_insert`, { for: "insert", withCheck: writable }),
    pgPolicy(`${name}_update`, {
      for: "update",
      using: writable,
      withCheck: writable,
    }),
    pgPolicy(`${name}_delete`, { for: "delete", using: writable }),
  ];
};

/**
 * The policy of `core.items` and `core.item_history` (#105, section 4): rows
 * of the organization in `app.org_id` that `core.item_visible()` lets the
 * transaction see. What the function needs to know about the transaction
 * comes from `core.item_scope()` through a scalar subquery, which
 * PostgreSQL runs once per statement (an InitPlan), never once per row.
 * While every member sees every item, `core.item_visible()` is `true` and
 * PostgreSQL inlines it, so the condition and the subquery disappear from
 * the plan. Restricted mode (#107) changes the two functions, not this
 * policy. Writing checks the organization only.
 */
const itemPolicy = (
  name: string,
  orgId: AnyPgColumn,
  itemId: AnyPgColumn,
  workspaceId: AnyPgColumn,
) =>
  pgPolicy(name, {
    for: "all",
    using: sql`${orgId} = ${currentOrg} and core.item_visible(${itemId}, ${workspaceId}, (select core.item_scope()))`,
    withCheck: sql`${orgId} = ${currentOrg}`,
  });

/**
 * The shape of the lists of item types and of kinds of "made from" (#91,
 * section 2). A default entry has a `key`, which the web app translates; an
 * entry an owner or admin adds or renames has a `name`, shown as written.
 * Entries in use are archived, never deleted.
 */
function itemListColumns() {
  return {
    id: uuid("id").notNull().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.orgId, { onDelete: "cascade" }),
    key: text("key"),
    name: text("name"),
    /** `name` after `normalizeSearchText`, so case and Arabic forms do not count. */
    nameKey: text("name_key"),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  };
}

type ItemListTable = ReturnType<typeof itemListColumns>;

function itemListConstraints(
  name: string,
  table: { [K in keyof ItemListTable]: AnyPgColumn },
  policies = [orgPolicy(`${name}_current`, table.orgId)],
) {
  return [
    primaryKey({ columns: [table.orgId, table.id] }),
    uniqueIndex(`${name}_key_unique`)
      .on(table.orgId, table.key)
      .where(sql`${table.key} is not null`),
    uniqueIndex(`${name}_name_unique`)
      .on(table.orgId, table.nameKey)
      .where(sql`${table.nameKey} is not null`),
    check(
      `${name}_key_or_name`,
      sql`${table.key} is not null or ${table.name} is not null`,
    ),
    check(
      `${name}_name_length`,
      sql`${table.name} is null or char_length(${table.name}) between 1 and 100`,
    ),
    check(
      `${name}_name_key`,
      sql`(${table.name} is null) = (${table.nameKey} is null)`,
    ),
    ...policies,
  ];
}

/** The organization's types of item: episode, video, reel and so on. */
export const itemTypes = coreSchema
  .table("item_types", itemListColumns(), (table) =>
    itemListConstraints("item_types", table),
  )
  .enableRLS();

/** The kinds of "made from": cut, version, teaser and so on. */
export const itemLinkKinds = coreSchema
  .table("item_link_kinds", itemListColumns(), (table) =>
    itemListConstraints("item_link_kinds", table),
  )
  .enableRLS();

/** A programme groups items one level deep (#91, decision 2). */
export const itemProgrammes = coreSchema
  .table(
    "item_programmes",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      name: text("name").notNull(),
      /** `name` after `normalizeSearchText`: unique per organization. */
      nameKey: text("name_key").notNull(),
      episodeNumbering: text("episode_numbering", {
        enum: ["per_season", "across_seasons"],
      })
        .notNull()
        .default("per_season"),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      uniqueIndex("item_programmes_name_unique").on(table.orgId, table.nameKey),
      check(
        "item_programmes_name_length",
        sql`char_length(${table.name}) between 1 and 200`,
      ),
      check(
        "item_programmes_episode_numbering",
        sql`${table.episodeNumbering} in ('per_season', 'across_seasons')`,
      ),
      orgPolicy("item_programmes_current", table.orgId),
    ],
  )
  .enableRLS();

/** Set by core's daily job that empties the trash of every organization. */
const trashSweep = sql`current_setting('app.items_trash_sweep', true) = 'on'`;

/**
 * Items: the things that are made and published (module contract, section
 * 11). No module has a foreign key into this table. `made_from_id` has none
 * either: an item keeps the id of a source that was removed for good. Core
 * checks it inside the transaction that sets it.
 */
export const items = coreSchema
  .table(
    "items",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      title: text("title").notNull(),
      /** Plain text, trimmed by core; null for none, never empty. */
      description: text("description"),
      typeId: uuid("type_id"),
      programmeId: uuid("programme_id"),
      season: integer("season"),
      episode: integer("episode"),
      /**
       * Where the episode number must be unique within its programme: the
       * season under `per_season` (-1 for no season), -1 for all under
       * `across_seasons`. Kept by core from the programme's setting.
       */
      episodeScope: integer("episode_scope"),
      madeFromId: uuid("made_from_id"),
      madeFromKindId: uuid("made_from_kind_id"),
      createdBy: uuid("created_by").references(() => user.id, {
        onDelete: "set null",
      }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      trashedAt: timestamp("trashed_at", { withTimezone: true }),
      version: integer("version").notNull().default(1),
      /**
       * The home workspace (#105, section 4): the one the item was created
       * in, or moved to by an owner or admin. Items stay organization-level;
       * the home workspace decides who sees an item only in restricted mode
       * (#107), through `core.item_visible()`.
       */
      workspaceId: uuid("workspace_id").notNull(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      foreignKey({
        name: "items_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      foreignKey({
        name: "items_type_fk",
        columns: [table.orgId, table.typeId],
        foreignColumns: [itemTypes.orgId, itemTypes.id],
      }),
      foreignKey({
        name: "items_programme_fk",
        columns: [table.orgId, table.programmeId],
        foreignColumns: [itemProgrammes.orgId, itemProgrammes.id],
      }),
      foreignKey({
        name: "items_made_from_kind_fk",
        columns: [table.orgId, table.madeFromKindId],
        foreignColumns: [itemLinkKinds.orgId, itemLinkKinds.id],
      }),
      uniqueIndex("items_episode_unique")
        .on(table.orgId, table.programmeId, table.episodeScope, table.episode)
        .where(
          sql`${table.episode} is not null and ${table.trashedAt} is null`,
        ),
      index("items_updated_idx").on(table.orgId, table.updatedAt, table.id),
      index("items_workspace_idx").on(
        table.orgId,
        table.workspaceId,
        table.updatedAt,
      ),
      index("items_made_from_idx").on(table.orgId, table.madeFromId),
      index("items_programme_idx").on(
        table.orgId,
        table.programmeId,
        table.season,
      ),
      index("items_trashed_idx")
        .on(table.trashedAt)
        .where(sql`${table.trashedAt} is not null`),
      check(
        "items_title_length",
        sql`char_length(${table.title}) between 1 and 500`,
      ),
      check(
        "items_description_length",
        sql`${table.description} is null or char_length(${table.description}) between 1 and 500`,
      ),
      check(
        "items_season_range",
        sql`${table.season} is null or ${table.season} between 0 and 9999`,
      ),
      check(
        "items_episode_range",
        sql`${table.episode} is null or ${table.episode} between 0 and 99999`,
      ),
      check(
        "items_numbering",
        sql`(${table.season} is null and ${table.episode} is null) or (${table.programmeId} is not null and ${table.madeFromId} is null)`,
      ),
      check(
        "items_episode_scope",
        sql`(${table.episode} is null) = (${table.episodeScope} is null)`,
      ),
      check(
        "items_made_from_kind",
        sql`(${table.madeFromId} is null) = (${table.madeFromKindId} is null)`,
      ),
      check(
        "items_made_from_self",
        sql`${table.madeFromId} is null or ${table.madeFromId} <> ${table.id}`,
      ),
      check("items_version", sql`${table.version} >= 1`),
      itemPolicy("items_current", table.orgId, table.id, table.workspaceId),
      // The daily job finds the organizations with expired trash; it sees
      // only items in the trash, and changes nothing through this policy.
      pgPolicy("items_trash_sweep", {
        for: "select",
        using: sql`${trashSweep} and ${table.trashedAt} is not null`,
      }),
    ],
  )
  .enableRLS();

/**
 * The view of items that modules may join in their own queries (module
 * contract, section 11). It runs as whoever reads it, so the policies of
 * `core.items` decide which items it shows; items in the trash are left out
 * here, because core itself still reads them from the table. The home
 * workspace's id is null for a reader who cannot open that workspace, as the
 * `items` capability hides it. The subquery runs once per statement. Its
 * columns are a promise to modules: add to them, never change or remove one.
 */
export const itemsView = coreSchema
  .view("items_view", {
    orgId: uuid("org_id").notNull(),
    id: uuid("id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    typeId: uuid("type_id"),
    programmeId: uuid("programme_id"),
    season: integer("season"),
    episode: integer("episode"),
    madeFromId: uuid("made_from_id"),
    madeFromKindId: uuid("made_from_kind_id"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    homeWorkspaceId: uuid("home_workspace_id"),
  })
  .with({ securityInvoker: true })
  .as(
    sql`select org_id, id, title, description, type_id, programme_id, season, episode, made_from_id, made_from_kind_id, created_by, created_at, updated_at, case when workspace_id = any ((select core.visible_workspaces())::uuid[]) then workspace_id end as home_workspace_id from core.items where trashed_at is null`,
  );

/**
 * One row per change to an item, written in the same transaction as the
 * change (#91, decision 5). Removed with the item.
 */
export const itemHistory = coreSchema
  .table(
    "item_history",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      itemId: uuid("item_id").notNull(),
      actorId: uuid("actor_id").references(() => user.id, {
        onDelete: "set null",
      }),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
      /** Each changed field with its old and new value. */
      changes: jsonb("changes")
        .$type<Record<string, { old: unknown; new: unknown }>>()
        .notNull(),
      /**
       * The item's home workspace, kept equal to the item's (a move
       * changes every row of the item), so the policy decides a history
       * row as it decides the item, without reading the item per row.
       */
      workspaceId: uuid("workspace_id").notNull(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      foreignKey({
        name: "item_history_item_fk",
        columns: [table.orgId, table.itemId],
        foreignColumns: [items.orgId, items.id],
      }).onDelete("cascade"),
      foreignKey({
        name: "item_history_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      index("item_history_item_idx").on(table.orgId, table.itemId, table.at),
      itemPolicy(
        "item_history_current",
        table.orgId,
        table.itemId,
        table.workspaceId,
      ),
    ],
  )
  .enableRLS();

/**
 * The organization's workspaces (module contract, section 20). Same list
 * shape as the item types: workspace 0 starts with `key = 'default'`, which
 * the web app translates, until it is renamed. Archived, never deleted.
 * Workspace 0 can never be archived (the check below) or deleted (a trigger
 * in the custom migration), so every organization keeps one open workspace.
 * A member sees only the workspaces they can open (#105, decision 11).
 */
export const workspaces = coreSchema
  .table(
    "workspaces",
    {
      ...itemListColumns(),
      /**
       * Shown in URLs and wherever a person sees a workspace's id; the uuid
       * stays internal. Taken from `organization.next_workspace_number`,
       * never computed from the existing rows.
       */
      number: integer("number").notNull(),
    },
    (table) => [
      ...itemListConstraints(
        "workspaces",
        table,
        workspacesPolicies(table.orgId, table.id),
      ),
      uniqueIndex("workspaces_number_unique").on(table.orgId, table.number),
      check("workspaces_number", sql`${table.number} >= 0`),
      check(
        "workspaces_main_open",
        sql`${table.number} <> 0 or ${table.archivedAt} is null`,
      ),
    ],
  )
  .enableRLS();

/**
 * The organization's workspace roles, one list for all its workspaces
 * (module contract, section 20). The starting roles have a `key`; a role
 * an owner or admin adds or renames has a `name`. Only owners, admins and
 * core write them. A role that members still hold cannot be archived (a
 * trigger in the custom migration).
 */
export const workspaceRoles = coreSchema
  .table("workspace_roles", itemListColumns(), (table) =>
    itemListConstraints(
      "workspace_roles",
      table,
      accessRulePolicies("workspace_roles", table.orgId),
    ),
  )
  .enableRLS();

/**
 * The permissions each workspace role holds, one row per permission (#105,
 * section 2). Keys of modules that are disabled or no longer installed are
 * kept (module contract, section 13). Only owners, admins and core write
 * them. The role's key includes the organization, so a role of one
 * organization can never hold permissions in another.
 */
export const workspaceRolePermissions = coreSchema
  .table(
    "workspace_role_permissions",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      roleId: uuid("role_id").notNull(),
      permission: text("permission").notNull(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.roleId, table.permission] }),
      foreignKey({
        name: "workspace_role_permissions_role_fk",
        columns: [table.orgId, table.roleId],
        foreignColumns: [workspaceRoles.orgId, workspaceRoles.id],
      }).onDelete("cascade"),
      check(
        "workspace_role_permissions_permission",
        sql`char_length(${table.permission}) between 3 and 200`,
      ),
      ...accessRulePolicies("workspace_role_permissions", table.orgId),
    ],
  )
  .enableRLS();

/**
 * The declared workspace-scoped permissions whose default grants have been
 * written into the organization's starting roles (#105, section 3). Core
 * writes a permission's defaults once, when the organization is created or
 * when the permission first appears, so a default an owner or admin removed
 * is never added back.
 */
export const permissionDefaults = coreSchema
  .table(
    "permission_defaults",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      permission: text("permission").notNull(),
      appliedAt: timestamp("applied_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.permission] }),
      check(
        "permission_defaults_permission",
        sql`char_length(${table.permission}) between 3 and 200`,
      ),
      ...accessRulePolicies("permission_defaults", table.orgId),
      pgPolicy("permission_defaults_sweep", {
        for: "select",
        using: permissionDefaultsSweep,
      }),
    ],
  )
  .enableRLS();

/**
 * Direct membership of a workspace, with one role. Leaving the
 * organization ends every workspace membership (the membership key
 * cascades).
 */
export const workspaceMembers = coreSchema
  .table(
    "workspace_members",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      workspaceId: uuid("workspace_id").notNull(),
      userId: uuid("user_id").notNull(),
      roleId: uuid("role_id").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.workspaceId, table.userId] }),
      foreignKey({
        name: "workspace_members_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      foreignKey({
        name: "workspace_members_membership_fk",
        columns: [table.orgId, table.userId],
        foreignColumns: [membership.orgId, membership.userId],
      }).onDelete("cascade"),
      foreignKey({
        name: "workspace_members_role_fk",
        columns: [table.orgId, table.roleId],
        foreignColumns: [workspaceRoles.orgId, workspaceRoles.id],
      }),
      index("workspace_members_user_idx").on(table.orgId, table.userId),
      ...workspaceAccessPolicies(
        "workspace_members",
        table.orgId,
        table.workspaceId,
      ),
    ],
  )
  .enableRLS();

/**
 * The organization's teams (#103): named groups of its members, used to see
 * a team's work, to assign and notify a team, and to give every member of a
 * team a role in a workspace at once. Organization-level: every member reads
 * every team. Archived, never deleted, so old work keeps its team. The name
 * is unique per organization whatever its case or Arabic forms (`name_key`,
 * as for workspace roles), archived teams included. Only owners, admins and
 * core write them.
 */
export const team = coreSchema
  .table(
    "team",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      name: text("name").notNull(),
      /** `name` after `normalizeSearchText`, so case and Arabic forms do not count. */
      nameKey: text("name_key").notNull(),
      description: text("description"),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      createdBy: uuid("created_by").references(() => user.id, {
        onDelete: "set null",
      }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      uniqueIndex("team_name_unique").on(table.orgId, table.nameKey),
      check(
        "team_name_length",
        sql`char_length(${table.name}) between 1 and 100`,
      ),
      check(
        "team_description_length",
        sql`${table.description} is null or char_length(${table.description}) between 1 and 1000`,
      ),
      ...accessRulePolicies("team", table.orgId),
    ],
  )
  .enableRLS();

/**
 * The policies of `core.team_member` (#103). Reading: rows of the
 * organization in `app.org_id`, for every member. Writing: owners, admins
 * and core (as for `core.workspaces`), or a lead of the team, and then only
 * a row whose `is_lead` is false before and after, so a lead adds, moves
 * and removes ordinary members of their own team and never sets or changes
 * a lead flag. Owners and admins manage the members of every team,
 * themselves included; a lead's own row has `is_lead` true, so a lead never
 * removes themselves, and a plain member writes nothing (decision 1).
 * `core.leads_team()` reads this table from inside its own policies without
 * calling itself again.
 */
const teamMemberPolicies = (table: {
  orgId: AnyPgColumn;
  teamId: AnyPgColumn;
  userId: AnyPgColumn;
  isLead: AnyPgColumn;
}) => {
  const current = sql`${table.orgId} = ${currentOrg}`;
  const seesAll = sql`(select core.sees_all_workspaces())`;
  const leadsTeam = sql`core.leads_team(${table.teamId})`;
  const writable = sql`${current} and (${seesAll} or (${table.isLead} = false and ${leadsTeam}))`;
  return [
    pgPolicy("team_member_read", { for: "select", using: current }),
    pgPolicy("team_member_insert", { for: "insert", withCheck: writable }),
    pgPolicy("team_member_update", {
      for: "update",
      using: writable,
      withCheck: writable,
    }),
    pgPolicy("team_member_delete", { for: "delete", using: writable }),
  ];
};

/**
 * The members of each team, at most one row per person and team, with the
 * lead flag (#103). Leaving the organization ends every team membership
 * (the membership key cascades). Organization-level: every member reads
 * them; owners, admins and the team's leads change them, as its policies
 * enforce.
 */
export const teamMember = coreSchema
  .table(
    "team_member",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      teamId: uuid("team_id").notNull(),
      userId: uuid("user_id").notNull(),
      isLead: boolean("is_lead").notNull().default(false),
      addedAt: timestamp("added_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.teamId, table.userId] }),
      foreignKey({
        name: "team_member_team_fk",
        columns: [table.orgId, table.teamId],
        foreignColumns: [team.orgId, team.id],
      }),
      foreignKey({
        name: "team_member_membership_fk",
        columns: [table.orgId, table.userId],
        foreignColumns: [membership.orgId, membership.userId],
      }).onDelete("cascade"),
      index("team_member_user_idx").on(table.orgId, table.userId),
      ...teamMemberPolicies(table),
    ],
  )
  .enableRLS();

/**
 * A team that is a member of a workspace, with one role there (#103): every
 * member of the team holds that role in that workspace. A workspace-level
 * table, so a member sees only the rows of workspaces they can open; core
 * reads the others acting for the whole organization, to name them
 * "Another workspace" on a team's page. An archived team, or an archived
 * role, is never given here (a trigger in the custom migration).
 */
export const teamWorkspace = coreSchema
  .table(
    "team_workspace",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      teamId: uuid("team_id").notNull(),
      workspaceId: uuid("workspace_id").notNull(),
      roleId: uuid("role_id").notNull(),
      addedBy: uuid("added_by").references(() => user.id, {
        onDelete: "set null",
      }),
      addedAt: timestamp("added_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.teamId, table.workspaceId] }),
      foreignKey({
        name: "team_workspace_team_fk",
        columns: [table.orgId, table.teamId],
        foreignColumns: [team.orgId, team.id],
      }),
      foreignKey({
        name: "team_workspace_workspace_fk",
        columns: [table.orgId, table.workspaceId],
        foreignColumns: [workspaces.orgId, workspaces.id],
      }),
      foreignKey({
        name: "team_workspace_role_fk",
        columns: [table.orgId, table.roleId],
        foreignColumns: [workspaceRoles.orgId, workspaceRoles.id],
      }),
      index("team_workspace_workspace_idx").on(table.orgId, table.workspaceId),
      ...workspaceAccessPolicies(
        "team_workspace",
        table.orgId,
        table.workspaceId,
      ),
    ],
  )
  .enableRLS();

/**
 * The policies of a table of what a definition's versions hold. Reading:
 * rows of the organization in `app.org_id`. Adding: owners, admins and core,
 * with `writable` on top. No policy allows an update or a delete, so a
 * version stays as it was written; the cascade from deleting the
 * organization is not subject to them.
 */
const writtenOncePolicies = (
  name: string,
  orgId: AnyPgColumn,
  writable?: SQL,
) => {
  const allowed = sql`${orgId} = ${currentOrg} and (select core.sees_all_workspaces())`;
  return [
    pgPolicy(`${name}_read`, {
      for: "select",
      using: sql`${orgId} = ${currentOrg}`,
    }),
    pgPolicy(`${name}_insert`, {
      for: "insert",
      withCheck: writable ? sql`${allowed} and ${writable}` : allowed,
    }),
  ];
};

/**
 * Workflow definitions (module contract, section 14; #173): one for an item
 * type, and one more for the type in each programme that has its own. Only
 * owners, admins and core write them. A definition is turned off, never
 * deleted: work in progress stays on the version it started with.
 */
export const workflowDefinitions = coreSchema
  .table(
    "workflow_definitions",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      typeId: uuid("type_id").notNull(),
      /** Null for the type's own definition. */
      programmeId: uuid("programme_id"),
      /** The version new items start with. */
      currentVersion: integer("current_version").notNull().default(1),
      /** The on/off switch. */
      active: boolean("active").notNull().default(false),
      createdBy: uuid("created_by").references(() => user.id, {
        onDelete: "set null",
      }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => {
      const writable = sql`${table.orgId} = ${currentOrg} and (select core.sees_all_workspaces())`;
      return [
        primaryKey({ columns: [table.orgId, table.id] }),
        foreignKey({
          name: "workflow_definitions_type_fk",
          columns: [table.orgId, table.typeId],
          foreignColumns: [itemTypes.orgId, itemTypes.id],
        }),
        foreignKey({
          name: "workflow_definitions_programme_fk",
          columns: [table.orgId, table.programmeId],
          foreignColumns: [itemProgrammes.orgId, itemProgrammes.id],
        }),
        unique("workflow_definitions_subject_unique")
          .on(table.orgId, table.typeId, table.programmeId)
          .nullsNotDistinct(),
        check(
          "workflow_definitions_current_version",
          sql`${table.currentVersion} >= 1`,
        ),
        pgPolicy("workflow_definitions_read", {
          for: "select",
          using: sql`${table.orgId} = ${currentOrg}`,
        }),
        pgPolicy("workflow_definitions_insert", {
          for: "insert",
          withCheck: writable,
        }),
        pgPolicy("workflow_definitions_update", {
          for: "update",
          using: writable,
          withCheck: writable,
        }),
      ];
    },
  )
  .enableRLS();

/** Each save of a definition, numbered from 1. Never changed. */
export const workflowVersions = coreSchema
  .table(
    "workflow_versions",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      definitionId: uuid("definition_id").notNull(),
      version: integer("version").notNull(),
      /** Who saved it; null once that account is deleted. */
      createdBy: uuid("created_by").references(() => user.id, {
        onDelete: "set null",
      }),
      /** Steps are added only in the transaction that starts at this time. */
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.definitionId, table.version] }),
      foreignKey({
        name: "workflow_versions_definition_fk",
        columns: [table.orgId, table.definitionId],
        foreignColumns: [workflowDefinitions.orgId, workflowDefinitions.id],
      }).onDelete("cascade"),
      check("workflow_versions_version", sql`${table.version} >= 1`),
      ...writtenOncePolicies("workflow_versions", table.orgId),
    ],
  )
  .enableRLS();

/** Only in the transaction that wrote the version, so no version grows later. */
const versionJustWritten = (table: {
  orgId: AnyPgColumn;
  definitionId: AnyPgColumn;
  version: AnyPgColumn;
}) =>
  sql`exists (select 1 from core.workflow_versions v where v.org_id = ${table.orgId} and v.definition_id = ${table.definitionId} and v.version = ${table.version} and v.created_at = now())`;

/** How the person who does a step is chosen. */
export const WORKFLOW_PERFORMERS = [
  "team",
  "anyone",
  "assigned",
  "person",
] as const;

/**
 * The steps of each version, in order from position 1. Never changed.
 * `user_id` has no foreign key: a step keeps the person it names after they
 * leave, and says so, rather than changing.
 */
export const workflowSteps = coreSchema
  .table(
    "workflow_steps",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      definitionId: uuid("definition_id").notNull(),
      version: integer("version").notNull(),
      position: integer("position").notNull(),
      /** The full name, `<module-id>/<step>` or `core/<step>`. */
      stepType: text("step_type").notNull(),
      /** The step's own name; null when it goes by its type's. */
      name: text("name"),
      settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
      /** Null for a step the system does. */
      performer: text("performer", { enum: WORKFLOW_PERFORMERS }),
      teamId: uuid("team_id"),
      userId: uuid("user_id"),
      /** For an approval: the position of the step it returns to. */
      returnTo: integer("return_to"),
    },
    (table) => [
      primaryKey({
        columns: [
          table.orgId,
          table.definitionId,
          table.version,
          table.position,
        ],
      }),
      foreignKey({
        name: "workflow_steps_version_fk",
        columns: [table.orgId, table.definitionId, table.version],
        foreignColumns: [
          workflowVersions.orgId,
          workflowVersions.definitionId,
          workflowVersions.version,
        ],
      }).onDelete("cascade"),
      foreignKey({
        name: "workflow_steps_team_fk",
        columns: [table.orgId, table.teamId],
        foreignColumns: [team.orgId, team.id],
      }),
      check("workflow_steps_position", sql`${table.position} >= 1`),
      check(
        "workflow_steps_name",
        sql`char_length(${table.name}) between 1 and 100`,
      ),
      check(
        "workflow_steps_settings",
        sql`jsonb_typeof(${table.settings}) = 'object'`,
      ),
      check(
        "workflow_steps_performer",
        sql`${table.performer} in ('team', 'anyone', 'assigned', 'person')`,
      ),
      check(
        "workflow_steps_team",
        sql`(${table.teamId} is not null) = (coalesce(${table.performer}, '') in ('team', 'assigned'))`,
      ),
      check(
        "workflow_steps_person",
        sql`(${table.userId} is not null) = (coalesce(${table.performer}, '') = 'person')`,
      ),
      check(
        "workflow_steps_return_to",
        sql`${table.returnTo} >= 1 and ${table.returnTo} < ${table.position}`,
      ),
      ...writtenOncePolicies(
        "workflow_steps",
        table.orgId,
        versionJustWritten(table),
      ),
    ],
  )
  .enableRLS();

/**
 * The exceptions of a step that is always one named person: who does it in a
 * programme instead. Never changed; `user_id` as in `workflow_steps`.
 */
export const workflowStepPeople = coreSchema
  .table(
    "workflow_step_people",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      definitionId: uuid("definition_id").notNull(),
      version: integer("version").notNull(),
      position: integer("position").notNull(),
      programmeId: uuid("programme_id").notNull(),
      userId: uuid("user_id").notNull(),
    },
    (table) => [
      primaryKey({
        name: "workflow_step_people_pk",
        columns: [
          table.orgId,
          table.definitionId,
          table.version,
          table.position,
          table.programmeId,
        ],
      }),
      foreignKey({
        name: "workflow_step_people_step_fk",
        columns: [
          table.orgId,
          table.definitionId,
          table.version,
          table.position,
        ],
        foreignColumns: [
          workflowSteps.orgId,
          workflowSteps.definitionId,
          workflowSteps.version,
          workflowSteps.position,
        ],
      }).onDelete("cascade"),
      foreignKey({
        name: "workflow_step_people_programme_fk",
        columns: [table.orgId, table.programmeId],
        foreignColumns: [itemProgrammes.orgId, itemProgrammes.id],
      }),
      ...writtenOncePolicies(
        "workflow_step_people",
        table.orgId,
        versionJustWritten(table),
      ),
    ],
  )
  .enableRLS();

/**
 * How an item type uses its workflow in a workspace (#173): `optional` or
 * `required`; no row means free. In force only while the type's own
 * definition is on, which is not checked here: the row stays when the
 * definition is turned off. Read and written only where
 * `core.managed_workspaces()` lists the workspace; what applies to an item
 * is read through `core.workflow_type_mode()`.
 */
export const workflowTypeSettings = coreSchema
  .table(
    "workflow_type_settings",
    {
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      workspaceId: uuid("workspace_id").notNull(),
      typeId: uuid("type_id").notNull(),
      mode: text("mode", { enum: ["optional", "required"] }).notNull(),
      /** Who set it last; null once that account is deleted. */
      updatedBy: uuid("updated_by").references(() => user.id, {
        onDelete: "set null",
      }),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => {
      const managed = sql`${table.orgId} = ${currentOrg} and ${table.workspaceId} = any ((select core.visible_workspaces())::uuid[]) and ${table.workspaceId} = any ((select core.managed_workspaces())::uuid[])`;
      return [
        primaryKey({ columns: [table.orgId, table.workspaceId, table.typeId] }),
        foreignKey({
          name: "workflow_type_settings_workspace_fk",
          columns: [table.orgId, table.workspaceId],
          foreignColumns: [workspaces.orgId, workspaces.id],
        }),
        foreignKey({
          name: "workflow_type_settings_type_fk",
          columns: [table.orgId, table.typeId],
          foreignColumns: [itemTypes.orgId, itemTypes.id],
        }),
        check(
          "workflow_type_settings_mode",
          sql`${table.mode} in ('optional', 'required')`,
        ),
        pgPolicy("workflow_type_settings_managed", {
          for: "all",
          using: managed,
          withCheck: managed,
        }),
      ];
    },
  )
  .enableRLS();

/** What a run can be. So far only `running` and `done` are written. */
export const WORKFLOW_RUN_STATES = [
  "running",
  "done",
  "rejected",
  "cancelled",
] as const;

/**
 * Who sees a row of a workflow run: whoever sees its item. The policies of
 * `core.items` apply to the subquery, so a run is seen as its item is, also
 * once a member sees only some items (#107).
 */
const seenWithItem = (table: { orgId: AnyPgColumn; itemId: AnyPgColumn }) =>
  sql`${table.orgId} = ${currentOrg} and exists (select 1 from core.items i where i.org_id = ${table.orgId} and i.id = ${table.itemId})`;

/**
 * The workflow an item goes through (module contract, section 14; #173),
 * written in the transaction that creates the item and removed with it. It
 * names the version of the definition it started with, and never moves to
 * another one: of a row, only where the run is and how it ended changes (a
 * trigger, migration 0052), and only while it is running or rejected (the
 * policy). A rejected run only starts to run again (a trigger, migration
 * 0055).
 */
export const workflowRuns = coreSchema
  .table(
    "workflow_runs",
    {
      id: uuid("id").notNull(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      itemId: uuid("item_id").notNull(),
      definitionId: uuid("definition_id").notNull(),
      version: integer("version").notNull(),
      state: text("state", { enum: WORKFLOW_RUN_STATES }).notNull(),
      /** The step the item is at; the last one once the run has ended. */
      position: integer("position").notNull(),
      startedAt: timestamp("started_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      endedAt: timestamp("ended_at", { withTimezone: true }),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      // For the key of `workflow_run_steps`: its rows name the run's item.
      unique("workflow_runs_item_unique").on(
        table.orgId,
        table.id,
        table.itemId,
      ),
      foreignKey({
        name: "workflow_runs_item_fk",
        columns: [table.orgId, table.itemId],
        foreignColumns: [items.orgId, items.id],
      }).onDelete("cascade"),
      foreignKey({
        name: "workflow_runs_version_fk",
        columns: [table.orgId, table.definitionId, table.version],
        foreignColumns: [
          workflowVersions.orgId,
          workflowVersions.definitionId,
          workflowVersions.version,
        ],
      }),
      index("workflow_runs_item_idx").on(table.orgId, table.itemId),
      uniqueIndex("workflow_runs_running_unique")
        .on(table.orgId, table.itemId)
        .where(sql`${table.state} = 'running'`),
      check(
        "workflow_runs_state",
        sql`${table.state} in ('running', 'done', 'rejected', 'cancelled')`,
      ),
      check("workflow_runs_position", sql`${table.position} >= 1`),
      check(
        "workflow_runs_ended",
        sql`(${table.endedAt} is null) = (${table.state} = 'running')`,
      ),
      pgPolicy("workflow_runs_read", {
        for: "select",
        using: seenWithItem(table),
      }),
      pgPolicy("workflow_runs_insert", {
        for: "insert",
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      // No policy allows a delete, here and in the two tables below: the rows
      // go with their item.
      pgPolicy("workflow_runs_update", {
        for: "update",
        using: sql`${seenWithItem(table)} and ${table.state} in ('running', 'rejected')`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

/**
 * What a step of a run can be. `claimed` is held by a person, however they
 * got it. `done` is finished with an outcome, also one that sent the item
 * back. `skipped` is an approval that passed by itself after an approval with
 * changes, or a step a manager let the item go past. A manager moved the item
 * back from a `returned` one, and cancelled the workflow at a `cancelled` one.
 * `failed` could not be done, as its module said: unfinished while the item
 * waits there for a manager, and finished once it is run again, as a new row.
 */
export const WORKFLOW_RUN_STEP_STATES = [
  "waiting",
  "claimed",
  "done",
  "skipped",
  "returned",
  "cancelled",
  "failed",
] as const;

/**
 * The steps an item has been at: one row each time it reaches a step, at
 * most one of them unfinished. Seen and removed with the item, as the run.
 * Only an unfinished one changes, and never which step it is.
 */
export const workflowRunSteps = coreSchema
  .table(
    "workflow_run_steps",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      runId: uuid("run_id").notNull(),
      itemId: uuid("item_id").notNull(),
      /** The step's place in the run's version, from 1. */
      position: integer("position").notNull(),
      state: text("state", { enum: WORKFLOW_RUN_STEP_STATES }).notNull(),
      /**
       * Who holds it or did it; null while nobody has it, and once that
       * account is deleted.
       */
      assigneeId: uuid("assignee_id").references(() => user.id, {
        onDelete: "set null",
      }),
      /**
       * Whether a manager's exception, and not the workflow's own rules, made
       * the step as it is. Someone given a step this way can do it without
       * being in its team.
       */
      byException: boolean("by_exception").notNull().default(false),
      /** What the step type reported, such as `created`. */
      outcome: text("outcome"),
      enteredAt: timestamp("entered_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      finishedAt: timestamp("finished_at", { withTimezone: true }),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      foreignKey({
        name: "workflow_run_steps_run_fk",
        columns: [table.orgId, table.runId, table.itemId],
        foreignColumns: [
          workflowRuns.orgId,
          workflowRuns.id,
          workflowRuns.itemId,
        ],
      }).onDelete("cascade"),
      index("workflow_run_steps_run_idx").on(
        table.orgId,
        table.runId,
        table.enteredAt,
      ),
      uniqueIndex("workflow_run_steps_open_unique")
        .on(table.orgId, table.runId)
        .where(sql`${table.finishedAt} is null`),
      // For `workflow_steps_view`, joined to items by a module.
      index("workflow_run_steps_open_item_idx")
        .on(table.orgId, table.itemId)
        .where(sql`${table.finishedAt} is null`),
      check("workflow_run_steps_position", sql`${table.position} >= 1`),
      check(
        "workflow_run_steps_state",
        sql`${table.state} in ('waiting', 'claimed', 'done', 'skipped', 'returned', 'cancelled', 'failed')`,
      ),
      check(
        "workflow_run_steps_finished",
        sql`${table.state} = 'failed' or (${table.finishedAt} is null) = (${table.state} in ('waiting', 'claimed'))`,
      ),
      check(
        "workflow_run_steps_outcome",
        sql`${table.outcome} is null or ${table.finishedAt} is not null`,
      ),
      pgPolicy("workflow_run_steps_read", {
        for: "select",
        using: seenWithItem(table),
      }),
      pgPolicy("workflow_run_steps_insert", {
        for: "insert",
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("workflow_run_steps_update", {
        for: "update",
        using: sql`${seenWithItem(table)} and ${table.finishedAt} is null`,
        withCheck: sql`${table.orgId} = ${currentOrg} and ${table.state} in ('waiting', 'claimed', 'done', 'skipped', 'returned', 'cancelled', 'failed')`,
      }),
    ],
  )
  .enableRLS();

/**
 * The view of the steps that items are at now, one row each, that modules may
 * join in their own queries (module contract, section 14). It runs as whoever
 * reads it, so the policies under it decide which it shows: a step is seen with
 * its item. One in the trash is left out, as in `items_view`. A failed step is
 * nobody's, and a team waits only for a step its members take themselves.
 *
 * `offset 0` keeps each lookup by its key, as in `tellModules`. The columns are
 * a promise to modules: add to them, never change or remove one.
 */
export const workflowStepsView = coreSchema
  .view("workflow_steps_view", {
    orgId: uuid("org_id").notNull(),
    id: uuid("id").notNull(),
    itemId: uuid("item_id").notNull(),
    stepType: text("step_type").notNull(),
    position: integer("position").notNull(),
    state: text("state", { enum: ["waiting", "claimed", "failed"] }).notNull(),
    holderId: uuid("holder_id"),
    teamId: uuid("team_id"),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull(),
    stepName: text("step_name"),
  })
  .with({ securityInvoker: true })
  .as(
    sql`select o.org_id, o.id, o.item_id, s.step_type, o.position, o.state, case when o.state = 'claimed' then o.assignee_id end as holder_id, case when o.state = 'waiting' and s.performer = 'team' then s.team_id end as team_id, o.entered_at, s.name as step_name from core.workflow_run_steps o cross join lateral (select r.definition_id, r.version from core.workflow_runs r where r.org_id = o.org_id and r.id = o.run_id offset 0) r cross join lateral (select s.step_type, s.name, s.performer, s.team_id from core.workflow_steps s where s.org_id = o.org_id and s.definition_id = r.definition_id and s.version = r.version and s.position = o.position offset 0) s cross join lateral (select 1 from core.items i where i.org_id = o.org_id and i.id = o.item_id and i.trashed_at is null offset 0) i where o.finished_at is null`,
  );

/** What happened to a step, and what its history row says besides. */
export type WorkflowMove =
  | { action: "claimed" | "released" }
  /** `from` is who held it before, when somebody did. */
  | { action: "assigned"; details: { userId: string; from?: string } }
  /**
   * `note` is what the person or the module wrote, required for some outcomes.
   * `system` is there for a step the system does.
   */
  | {
      action: "finished";
      details: { outcome: string; note?: string; system?: true };
    }
  /** `note` is the module's reason; none when the module gave up without one. */
  | { action: "failed"; details: { note?: string; system?: true } }
  /** A manager started a failed step once more. */
  | { action: "run_again" }
  /** An approval that was given already, with changes, let the item through. */
  | { action: "passed" }
  /**
   * The exceptions of a manager; `note` is their reason. `from` is who had the
   * step, and `to` the position the item went to: none once it has ended.
   */
  | {
      action: "reassigned";
      details: { userId: string; from?: string; note: string };
    }
  | { action: "skipped"; details: { to?: number; note: string } }
  | { action: "moved_back" | "lifted"; details: { to: number; note: string } }
  | { action: "cancelled"; details: { note: string } };

/**
 * Every move of a run, one row each, written in the transaction that makes it
 * (#173). Its start is not here: the first row of `workflow_run_steps` says who
 * created the item and when. Appended to, never changed. Seen and
 * removed with the item, as the run.
 */
export const workflowHistory = coreSchema
  .table(
    "workflow_history",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      runId: uuid("run_id").notNull(),
      itemId: uuid("item_id").notNull(),
      /** The step's place in the run's version, from 1. */
      position: integer("position").notNull(),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
      /**
       * The order the rows were written in, as in `access_history`. Counted
       * over all organizations, so it never leaves the server.
       */
      seq: bigint("seq", { mode: "number" })
        .notNull()
        .generatedAlwaysAsIdentity(),
      /**
       * The person who made the move; null when the workflow itself gave the
       * step to someone or passed it, when the system did the step, and once
       * that account is deleted.
       */
      actorId: uuid("actor_id").references(() => user.id, {
        onDelete: "set null",
      }),
      action: text("action").$type<WorkflowMove["action"]>().notNull(),
      details: jsonb("details")
        .$type<Record<string, unknown>>()
        .notNull()
        .default({}),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      foreignKey({
        name: "workflow_history_run_fk",
        columns: [table.orgId, table.runId, table.itemId],
        foreignColumns: [
          workflowRuns.orgId,
          workflowRuns.id,
          workflowRuns.itemId,
        ],
      }).onDelete("cascade"),
      index("workflow_history_run_idx").on(table.orgId, table.runId, table.seq),
      pgPolicy("workflow_history_read", {
        for: "select",
        using: seenWithItem(table),
      }),
      pgPolicy("workflow_history_insert", {
        for: "insert",
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

// What an access change was made to, declared once in shared.
export { ACCESS_SUBJECTS, type AccessSubject } from "@mediaapp/shared";

/**
 * Every access change, one row each, written in the same transaction as the
 * change (#105, section 2). `subject_id` has no foreign key: subjects are
 * archived, never deleted.
 */
export const accessHistory = coreSchema
  .table(
    "access_history",
    {
      id: uuid("id").notNull().defaultRandom(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
      /**
       * The order the rows were written in, which the history is read by:
       * `at` is the same for every row of one transaction. Counted over all
       * organizations, so it never leaves the server.
       */
      seq: bigint("seq", { mode: "number" })
        .notNull()
        .generatedAlwaysAsIdentity(),
      /** The person who made the change; null when no person caused it. */
      actorId: uuid("actor_id").references(() => user.id, {
        onDelete: "set null",
      }),
      subjectType: text("subject_type").$type<AccessSubject>().notNull(),
      subjectId: uuid("subject_id").notNull(),
      /** `action` plus the ids and the old and new values involved. */
      change: jsonb("change")
        .$type<{ action: string } & Record<string, unknown>>()
        .notNull(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.id] }),
      index("access_history_subject_idx").on(
        table.orgId,
        table.subjectType,
        table.subjectId,
        table.seq,
      ),
      index("access_history_seq_idx").on(table.orgId, table.seq),
      check(
        "access_history_subject_type",
        sql`${table.subjectType} in ('organization', 'workspace', 'workspace_role', 'team')`,
      ),
      // Appended to, never changed: no policy allows an update or a delete
      // (the cascade from deleting the organization is not subject to it).
      pgPolicy("access_history_read", {
        for: "select",
        using: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("access_history_insert", {
        for: "insert",
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
    ],
  )
  .enableRLS();

export const EMAIL_DELIVERY_STATUSES = ["queued", "sent", "failed"] as const;
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

/**
 * Set by the daily retention job. It reaches every organization's records,
 * but none that still waits to be sent, and none younger than the lowest
 * number of days an install can choose.
 */
const emailRetention = (table: { status: AnyColumn; createdAt: AnyColumn }) =>
  sql`current_setting('app.email_retention', true) = 'on' and ${table.status} <> 'queued' and ${table.createdAt} < now() - make_interval(days => ${sql.raw(String(EMAIL_RECORD_RETENTION.min))})`;

/**
 * One email core sends, and how it went (#104). Only the daily retention job
 * deletes one. Holds the recipient, the type, the times and the result only;
 * never a subject, a body, a token or a link.
 */
export const emailDelivery = coreSchema
  .table(
    "email_deliveries",
    {
      /** Also the Message-ID's left part and the job's id. */
      id: uuid("id").primaryKey(),
      orgId: uuid("org_id")
        .notNull()
        .references(() => organization.orgId, { onDelete: "cascade" }),
      /** What the email is, such as `invitation`. */
      type: text("type").notNull(),
      /** One plain address. */
      recipient: text("recipient").notNull(),
      status: text("status", { enum: EMAIL_DELIVERY_STATUSES })
        .notNull()
        .default("queued"),
      /** Sends tried so far, counting the one under way. */
      attempts: integer("attempts").notNull().default(0),
      /** The last failure, such as `error.email.recipient`. */
      errorCode: text("error_code"),
      /** The SMTP reply code of the last failure, when the server sent one. */
      replyCode: integer("reply_code"),
      /** While set and in the future, one run of the job is sending it. */
      sendingUntil: timestamp("sending_until", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      sentAt: timestamp("sent_at", { withTimezone: true }),
      failedAt: timestamp("failed_at", { withTimezone: true }),
    },
    (table) => [
      index("email_deliveries_org_idx").on(table.orgId, table.createdAt),
      index("email_deliveries_created_idx").on(table.createdAt),
      check(
        "email_deliveries_status",
        sql`${table.status} in ('queued', 'sent', 'failed')`,
      ),
      check("email_deliveries_type", sql`length(${table.type}) <= 64`),
      check(
        "email_deliveries_recipient",
        sql`length(${table.recipient}) <= 254`,
      ),
      check(
        "email_deliveries_error_code",
        sql`length(${table.errorCode}) <= 128`,
      ),
      pgPolicy("email_deliveries_read", {
        for: "select",
        using: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("email_deliveries_insert", {
        for: "insert",
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("email_deliveries_update", {
        for: "update",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      pgPolicy("email_deliveries_retention_read", {
        for: "select",
        using: emailRetention(table),
      }),
      pgPolicy("email_deliveries_retention_delete", {
        for: "delete",
        using: emailRetention(table),
      }),
    ],
  )
  .enableRLS();

/**
 * One row describing this installation. It holds no organization data, so it
 * has no `org_id`. Triggers on `organization` keep `organization_count`
 * current, and the check refuses a second organization while multi-tenancy
 * is off.
 */
export const instance = coreSchema.table(
  "instance",
  {
    id: boolean("id").primaryKey().default(true),
    multiTenant: boolean("multi_tenant").notNull().default(false),
    organizationCount: integer("organization_count").notNull().default(0),
    /** SHA-256 of the first-run setup token, while setup is open. */
    setupTokenHash: bytea("setup_token_hash"),
  },
  (table) => [
    check("instance_single_row", sql`${table.id}`),
    check(
      "instance_organization_limit",
      sql`${table.multiTenant} or ${table.organizationCount} <= 1`,
    ),
  ],
);
