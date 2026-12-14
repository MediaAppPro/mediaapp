import { LOCALES, type Locale, moduleId } from "@mediaapp/shared";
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
  for (const locale of LOCALES) {
    if (typeof manifest.messages?.[locale] !== "function") {
      problems.push(`${at} has no messages for "${locale}"`);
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
