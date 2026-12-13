// Tables owned by core; drizzle-kit generates migrations from this file.
// Triggers, FORCE ROW LEVEL SECURITY and the instance row are in the custom
// migration that follows the generated one.
import { type AnyColumn, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Role } from "@mediaapp/shared";
import { user } from "./auth-schema.ts";

export * from "./auth-schema.ts";

export const coreSchema = pgSchema("core");

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** The organization set with `set_config('app.org_id', ..., true)`. */
const currentOrg = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
/** The user set with `set_config('app.user_id', ..., true)`. */
const currentUser = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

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
    },
    (table) => [
      pgPolicy("organization_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      // A user may see the organizations they belong to, to choose one.
      pgPolicy("organization_member", {
        for: "select",
        using: sql`exists (select 1 from core.membership m where m.org_id = ${table.orgId} and m.user_id = ${currentUser})`,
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
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.userId] }),
      index("membership_user_id_idx").on(table.userId),
      check(
        "membership_role",
        sql`${table.role} in ('owner', 'admin', 'member')`,
      ),
      pgPolicy("membership_current", {
        for: "all",
        using: sql`${table.orgId} = ${currentOrg}`,
        withCheck: sql`${table.orgId} = ${currentOrg}`,
      }),
      // A user may list their own memberships across organizations.
      pgPolicy("membership_own", {
        for: "select",
        using: sql`${table.userId} = ${currentUser}`,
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
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      uniqueIndex("invitation_pending_email")
        .on(table.orgId, table.email)
        .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
      check(
        "invitation_role",
        sql`${table.role} in ('owner', 'admin', 'member')`,
      ),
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

/**
 * A user's choice for one notification type in one organization. No row
 * means the type's default.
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
      enabled: boolean("enabled").notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.orgId, table.userId, table.type] }),
      check("notification_preferences_type", sql`length(${table.type}) <= 128`),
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
