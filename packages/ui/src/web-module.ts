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

/** A module's web manifest (module contract, section 14). */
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
