import {
  LOCALES,
  type Locale,
  NOTIFICATION_TYPE,
  NOTIFICATION_TYPE_MAX,
  RESERVED_MODULE_IDS,
  moduleId,
} from "@mediaapp/shared";
import type { AnyRoute } from "@tanstack/react-router";
import type { ComponentType } from "react";

/** A module's messages for one language: flat keys starting with its id. */
export type Messages = Readonly<Record<string, string>>;

/** Loads one language's messages, usually `() => import("./ar.json")`. */
export type MessagesLoader = () => Promise<Messages | { default: Messages }>;

/**
 * An icon for the navigation rail: a component that draws one SVG and takes
 * a class, such as an icon from `lucide-react`. The rail sets its size and
 * colour.
 */
export type NavigationIcon = ComponentType<{
  className?: string;
  "aria-hidden"?: "true";
}>;

/** A link in the app's navigation. */
export interface NavigationEntry {
  /** Message key of the label, starting with the module id. */
  key: string;
  /**
   * Message key of one line on what the page is for, starting with the
   * module id. The rail shows it in the entry's card, under the label;
   * without one, the card has the icon and the label alone.
   */
  description?: string;
  /** Where the link goes: the module's path, `/<id>` or below it. */
  path: string;
  /** Shown only to users who have this permission. */
  permission?: string;
  /** Drawn in the rail. Without one, the rail shows the label's first letter. */
  icon?: NavigationIcon;
}

/** What a panel on the item page is given: the item it is about. */
export interface ItemPanelProps {
  itemId: string;
}

/**
 * A panel a module adds to the item page (module contract, section 11). The
 * app draws the page and places the panels. A panel loads its own data from
 * its module's API, so a slow one does not hold up the page, and its code is
 * downloaded only when an item page is opened while the module is enabled.
 */
export interface ItemPanel {
  /** Message key of the panel's title, starting with the module id. */
  key: string;
  /** Shown only to users who have this permission. */
  permission?: string;
  /** Loads the panel, usually `() => import("./item-panel.tsx")`. */
  load: () => Promise<{ default: ComponentType<ItemPanelProps> }>;
}

/**
 * What a notification's link is built from: the parameters of the target
 * the module sent with `ctx.notify`, and the target's route key.
 */
export type NotificationLinkParams = Readonly<Record<string, unknown>>;

/**
 * How the web app shows one notification type a module sends (#92). Its
 * text comes from the module's messages: `<id>.notifications.<type>` for
 * the line in the inbox, with the notification's parameters and `actor`,
 * and `<id>.notifications.<type>.label` for the settings page.
 */
export interface NotificationKind {
  /**
   * The app path a notification of this type opens, such as
   * `/projects/tasks/${String(params.taskId)}`. Given the target's
   * parameters and route key; a notification sent without a target gets
   * empty parameters and no route.
   */
  to: (params: NotificationLinkParams, route?: string) => string;
}

/** A module's web manifest (module contract, section 15). */
export interface WebModule {
  /** The id of the module's server manifest. */
  id: string;
  /**
   * The module's routes under `/<id>`, built on `parent`. Keep this part
   * small and load components lazily, so a module's code is downloaded only
   * when it is enabled and the route is visited:
   * `createRoute({ getParentRoute: () => parent, path: "tasks", component:
   * lazyRouteComponent(() => import("./tasks.tsx"), "Tasks") })`.
   */
  routes?: (parent: AnyRoute) => readonly AnyRoute[];
  navigation?: readonly NavigationEntry[];
  /** Panels on the item page, in the order given. */
  itemPanels?: readonly ItemPanel[];
  /**
   * The notification types the server manifest declares, by type
   * (`task_assigned`), each with its link. A notification of a type not
   * listed here is not shown.
   */
  notifications?: Readonly<Record<string, NotificationKind>>;
  /** One loader per language; a language is downloaded only when used. */
  messages: Readonly<Record<Locale, MessagesLoader>>;
}

/** Thrown when a web manifest breaks the module contract. */
export class WebModuleDefinitionError extends Error {
  override name = "WebModuleDefinitionError";
}

/** Why a web manifest breaks the module contract, or an empty list. */
export function webModuleProblems(manifest: WebModule): string[] {
  const { id } = manifest;
  if (!moduleId.safeParse(id).success) {
    return [`web module id "${id}" must be lower-case kebab`];
  }
  if (RESERVED_MODULE_IDS.includes(id)) {
    return [`web module id "${id}" is reserved for core`];
  }
  const at = `web module "${id}"`;
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const entry of manifest.navigation ?? []) {
    if (!entry.key.startsWith(`${id}.`)) {
      problems.push(
        `${at} navigation key "${entry.key}" must start with "${id}."`,
      );
    }
    if (keys.has(entry.key)) {
      problems.push(`${at} lists navigation key "${entry.key}" twice`);
    }
    keys.add(entry.key);
    if (
      entry.description !== undefined &&
      !entry.description.startsWith(`${id}.`)
    ) {
      problems.push(
        `${at} navigation description "${entry.description}" must start with "${id}."`,
      );
    }
    if (entry.path !== `/${id}` && !entry.path.startsWith(`/${id}/`)) {
      problems.push(
        `${at} navigation path "${entry.path}" must be under "/${id}"`,
      );
    }
    if (
      entry.permission !== undefined &&
      !entry.permission.startsWith(`${id}.`)
    ) {
      problems.push(
        `${at} navigation permission "${entry.permission}" must start with "${id}."`,
      );
    }
  }
  const panels = new Set<string>();
  for (const panel of manifest.itemPanels ?? []) {
    if (!panel.key.startsWith(`${id}.`)) {
      problems.push(
        `${at} item panel key "${panel.key}" must start with "${id}."`,
      );
    }
    if (panels.has(panel.key)) {
      problems.push(`${at} lists item panel key "${panel.key}" twice`);
    }
    panels.add(panel.key);
    if (
      panel.permission !== undefined &&
      !panel.permission.startsWith(`${id}.`)
    ) {
      problems.push(
        `${at} item panel permission "${panel.permission}" must start with "${id}."`,
      );
    }
    if (typeof panel.load !== "function") {
      problems.push(`${at} item panel "${panel.key}" has no loader`);
    }
  }
  for (const [type, kind] of Object.entries(manifest.notifications ?? {})) {
    if (!NOTIFICATION_TYPE.test(type) || type.length > NOTIFICATION_TYPE_MAX) {
      problems.push(
        `${at} notification type "${type}" must be lower-case snake, at most ${NOTIFICATION_TYPE_MAX} characters`,
      );
    }
    if (typeof kind?.to !== "function") {
      problems.push(`${at} notification type "${type}" has no link`);
    }
  }
  for (const locale of LOCALES) {
    if (typeof manifest.messages?.[locale] !== "function") {
      problems.push(`${at} has no messages for "${locale}"`);
    }
  }
  return problems;
}

/** The message keys a manifest names, which both languages must have. */
export function webModuleMessageKeys(manifest: WebModule): string[] {
  const { id } = manifest;
  return [
    ...(manifest.navigation ?? []).flatMap((entry) =>
      entry.description === undefined
        ? [entry.key]
        : [entry.key, entry.description],
    ),
    ...(manifest.itemPanels ?? []).map((panel) => panel.key),
    ...Object.keys(manifest.notifications ?? {}).flatMap((type) => [
      `${id}.notifications.${type}`,
      `${id}.notifications.${type}.label`,
    ]),
  ];
}

/**
 * The messages a manifest names but does not ship, per language, or an
 * empty list. A test of each web package calls it: messages are loaded
 * lazily, so `defineWebModule` cannot check them at startup.
 */
export async function webModuleMessageProblems(
  manifest: WebModule,
): Promise<string[]> {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const loaded = await manifest.messages[locale]();
    const messages: Messages =
      "default" in loaded ? (loaded.default as Messages) : loaded;
    for (const key of webModuleMessageKeys(manifest)) {
      // A plural message is there when one of its forms is.
      const present =
        key in messages ||
        Object.keys(messages).some((name) => name.startsWith(`${key}_`));
      if (!present) {
        problems.push(
          `web module "${manifest.id}" has no "${key}" in "${locale}"`,
        );
      }
    }
  }
  return problems;
}

/**
 * Declares a module's web manifest. The web package's entry exports exactly
 * one. Throws `WebModuleDefinitionError` at startup when it breaks the
 * module contract.
 */
export function defineWebModule<const T extends WebModule>(manifest: T): T {
  const problems = webModuleProblems(manifest);
  if (problems.length > 0) {
    throw new WebModuleDefinitionError(problems.join("; "));
  }
  return manifest;
}
