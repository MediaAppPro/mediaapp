// The in-app inbox: what a module sends with `ctx.notify`, and the routes a
// signed-in user reads notifications, preferences and mutes with (#92).
import * as z from "zod";
import { id, timestamp } from "./common.ts";
import { moduleId } from "./modules.ts";
import { defineRoutes } from "./routes.ts";
import { workspaceLabel } from "./workspaces.ts";

/** A type as a module declares it: `task_assigned`. */
export const NOTIFICATION_TYPE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const NOTIFICATION_TYPE_MAX = 63;

/** A type's full key, `<module-id>.<type>`: `projects.task_assigned`. */
export const notificationType = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);

/** Groups notifications about one object, such as a task's id. */
export const groupKey = z.string().min(1).max(200);

/** The most recipients one `ctx.notify` call may name. */
export const NOTIFY_RECIPIENTS_MAX = 500;
/** The most teams one `ctx.notify` call may name. */
export const NOTIFY_TEAMS_MAX = 100;
/** The most bytes `params` and `target` may take as JSON. */
export const NOTIFY_PARAMS_BYTES = 4096;
export const NOTIFY_TARGET_BYTES = 1024;

const jsonBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/** A plain JSON object of at most `bytes` bytes. */
const boundedObject = (bytes: number) =>
  z
    .record(z.string().max(100), z.json())
    .refine((value) => jsonBytes(value) <= bytes, {
      message: `at most ${bytes} bytes as JSON`,
    });

/**
 * Where a notification leads: a route key of the sending module and its
 * parameters. Never a URL; the module's web manifest builds the link.
 */
export const notificationTarget = z.strictObject({
  route: z
    .string()
    .max(100)
    .regex(/^[a-z][a-zA-Z0-9_.-]*$/),
  params: boundedObject(NOTIFY_TARGET_BYTES).default({}),
});

/** What a module passes to `ctx.notify(type, input)`. */
export const notifyInput = z.strictObject({
  /** The recipients, user ids. Core keeps only members of the organization. */
  to: z.array(id).max(NOTIFY_RECIPIENTS_MAX).default([]),
  /**
   * Teams whose members are recipients too, team ids. Core expands them
   * when it delivers, to the members of each active team at that moment;
   * an archived team, or an id that names no team of the organization,
   * adds nobody. Someone named directly and through a team, or in two
   * teams, gets one notification.
   */
  teams: z.array(id).max(NOTIFY_TEAMS_MAX).default([]),
  /** The values the message needs, such as a task's title when it was sent. */
  params: boundedObject(NOTIFY_PARAMS_BYTES).default({}),
  target: notificationTarget.optional(),
  groupKey: groupKey.optional(),
  /**
   * The id of the workspace it is about. Required for a type declared with
   * `scope: "workspace"`, and refused for an organization-scoped one; never
   * taken from `ctx.workspace`.
   */
  workspace: id.optional(),
  /**
   * Who caused it, left out of the recipients. Defaults to the signed-in
   * user, or in an event handler to the user behind the event; a job that
   * acts for a user passes it here.
   */
  actorId: id.optional(),
});

export type NotifyInput = z.input<typeof notifyInput>;
export type NotificationTarget = z.output<typeof notificationTarget>;

/** A notification as its recipient reads it. Codes and values, no text. */
export const notification = z.object({
  id,
  type: notificationType,
  moduleId,
  /** Who caused it; null for a reminder or a job. */
  actorId: id.nullable(),
  params: z.record(z.string(), z.json()),
  target: z
    .object({ route: z.string(), params: z.record(z.string(), z.json()) })
    .nullable(),
  groupKey: z.string().nullable(),
  /**
   * The workspace it is about, to a viewer who can open it. Null with
   * `workspaceHidden` false for an organization-level notification; null
   * with `workspaceHidden` true when the viewer cannot open that workspace
   * now, which is then never named (#105, section 2).
   */
  workspace: workspaceLabel.nullable(),
  workspaceHidden: z.boolean(),
  createdAt: timestamp,
  readAt: timestamp.nullable(),
});

export type Notification = z.infer<typeof notification>;

/**
 * A cursor's two parts: the creation time to the microsecond, and the id.
 * Neither is checked here; `notificationCursor` checks both.
 */
export function splitNotificationCursor(cursor: string): {
  createdAt: string;
  id: string;
} {
  const at = cursor.lastIndexOf("_");
  return { createdAt: cursor.slice(0, at), id: cursor.slice(at + 1) };
}

/**
 * The position after the last notification of a page. Both parts are
 * checked as a real time and a UUID, so the query that casts them never
 * fails on, say, February 31st.
 */
export const notificationCursor = z
  .string()
  .max(100)
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z_[0-9a-f-]{36}$/)
  .refine((cursor) => {
    const parts = splitNotificationCursor(cursor);
    return (
      timestamp.safeParse(parts.createdAt).success &&
      id.safeParse(parts.id).success
    );
  });

export const NOTIFICATION_PAGE_MAX = 100;

const count = z.number().int().nonnegative();
const preference = z.enum(["on", "off"]);

/** A type the user can turn on or off, with their current setting. */
const notificationTypeSetting = z.object({
  type: notificationType,
  moduleId,
  default: preference,
  enabled: z.boolean(),
});

const mute = z.object({ groupKey: z.string(), createdAt: timestamp });

export const notificationRoutes = defineRoutes({
  listNotifications: {
    method: "GET",
    url: "/api/notifications",
    schema: {
      querystring: z.strictObject({
        filter: z.enum(["unread", "all"]).default("all"),
        cursor: notificationCursor.optional(),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(NOTIFICATION_PAGE_MAX)
          .default(30),
      }),
      response: {
        200: z.object({
          notifications: z.array(notification),
          /** Pass as `cursor` for the next page; null on the last one. */
          nextCursor: z.string().nullable(),
        }),
      },
    },
  },

  countUnread: {
    method: "GET",
    url: "/api/notifications/unread-count",
    schema: {
      response: {
        200: z.object({
          count,
          /**
           * The server's build (see `bootstrapResponse`). It travels here
           * because an open page asks for the count every minute.
           */
          build: id.optional(),
        }),
      },
    },
  },

  markRead: {
    method: "POST",
    url: "/api/notifications/read",
    schema: {
      body: z.strictObject({
        ids: z.array(id).min(1).max(NOTIFICATION_PAGE_MAX),
        /** False marks them unread again. */
        read: z.boolean(),
      }),
      response: { 200: z.object({ count }) },
    },
  },

  markAllRead: {
    method: "POST",
    url: "/api/notifications/read-all",
    schema: { response: { 200: z.object({ count }) } },
  },

  listNotificationTypes: {
    method: "GET",
    url: "/api/notifications/types",
    schema: {
      response: {
        200: z.object({ types: z.array(notificationTypeSetting) }),
      },
    },
  },

  setNotificationPreference: {
    method: "PUT",
    url: "/api/notifications/types/:type",
    schema: {
      params: z.strictObject({ type: notificationType }),
      body: z.strictObject({ enabled: z.boolean() }),
      response: { 200: notificationTypeSetting },
    },
  },

  listMutes: {
    method: "GET",
    url: "/api/notifications/mutes",
    schema: { response: { 200: z.object({ mutes: z.array(mute) }) } },
  },

  addMute: {
    method: "POST",
    url: "/api/notifications/mutes",
    schema: {
      body: z.strictObject({ groupKey }),
      response: { 200: mute },
    },
  },

  // The key is free text, so it travels in the query string, not the path.
  removeMute: {
    method: "DELETE",
    url: "/api/notifications/mutes",
    schema: {
      querystring: z.strictObject({ groupKey }),
      response: { 204: z.undefined() },
    },
  },
});
