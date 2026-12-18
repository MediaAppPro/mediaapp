// The workspace the app works in (#105, sections 3 and 7). Every request
// names it by id in the workspace header; the address names it by number on
// workspace-level pages (`/w/2/...`). The choice is kept per browser tab, so
// two tabs can work in two workspaces, and the last one used is remembered
// per user on this device, so the next sign-in opens there.
import type { VisibleWorkspace } from "@mediaapp/shared";
import type { Store } from "./preferences.ts";

/** Where this tab keeps its workspace: `<user id> <workspace id>`. */
export const TAB_WORKSPACE_KEY = "mediaapp.workspace";

/** Where the last workspace a user chose on this device is kept. */
export const deviceWorkspaceKey = (userId: string) =>
  `mediaapp.workspace.${userId}`;

/** The tab's own storage, or nothing outside a browser or when it is blocked. */
export function tabStore(): Store | undefined {
  if (typeof document === "undefined") return undefined;
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function read(store: Store | undefined, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(store: Store | undefined, key: string, value: string | null) {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    // Storage is full or blocked: the choice lasts while the page is open.
  }
}

/** The workspaces a person can switch to: the open ones, in their order. */
export function openWorkspaces(
  workspaces: readonly VisibleWorkspace[],
): VisibleWorkspace[] {
  return workspaces.filter((workspace) => !workspace.archived);
}

/** What the person asked for, strongest first. */
export interface Wanted {
  /** The number in the address of a workspace-level page. */
  number?: number;
  /** The id chosen in this tab. */
  tab?: string;
  /** The id this user chose last on this device. */
  device?: string;
}

/**
 * The workspace to work in: the one the address names, else the tab's,
 * else the one last used on this device, else the first open one. One that
 * is archived, removed or not the person's is passed over without a word.
 * None for a member in no workspace.
 */
export function pickWorkspace(
  workspaces: readonly VisibleWorkspace[],
  wanted: Wanted,
): VisibleWorkspace | undefined {
  const open = openWorkspaces(workspaces);
  return (
    open.find((one) => one.number === wanted.number) ??
    open.find((one) => one.id === wanted.tab) ??
    open.find((one) => one.id === wanted.device) ??
    open[0]
  );
}

/** The workspace number in the address of a workspace-level page. */
export function workspaceNumberIn(pathname: string): number | undefined {
  const found = /^\/w\/(\d{1,10})(?:\/|$)/.exec(pathname);
  return found?.[1] === undefined ? undefined : Number(found[1]);
}

/**
 * The same page in another workspace: a workspace-level page keeps its
 * kind (the projects list stays the projects list); any other page stays
 * as it is.
 */
export function pathInWorkspace(pathname: string, number: number): string {
  return workspaceNumberIn(pathname) === undefined
    ? pathname
    : pathname.replace(/^\/w\/\d+/, `/w/${number}`);
}

/**
 * Where switching to workspace `number` leads from a workspace-level page.
 * A record of one workspace is not in another, so the page is the module's
 * navigation entry the address is on or under, else the module's first
 * entry, else the same address in the other workspace.
 */
export function switchedPath(
  pathname: string,
  number: number,
  navigation: readonly { moduleId: string; path: string }[],
): string {
  const moved = pathInWorkspace(pathname, number);
  const inside = moved.replace(/^\/w\/\d+/, "");
  const moduleId = /^\/([^/]+)/.exec(inside)?.[1];
  const entries = navigation
    .filter((entry) => entry.moduleId === moduleId)
    .map((entry) => entry.path.replace(/^\/w\/\d+/, ""));
  const under = entries
    .filter((path) => inside === path || inside.startsWith(`${path}/`))
    .sort((a, b) => b.length - a.length)[0];
  const target = under ?? entries[0];
  return target === undefined ? moved : `/w/${number}${target}`;
}

/**
 * The address of a module's page in a workspace: `/notes/list` becomes
 * `/w/2/notes/list`. Without a workspace it is left as it is, and shows
 * that the person is in no workspace yet.
 */
export function workspacePath(
  path: string,
  workspace: { number: number } | null | undefined,
): string {
  return workspace ? `/w/${workspace.number}${path}` : path;
}

/** The workspace the app works in, kept per tab and remembered per user. */
export interface WorkspaceChoice {
  /** The id every request names in the workspace header, if any. */
  current(): string | undefined;
  /** What this tab and this device chose before, for `pickWorkspace`. */
  wanted(userId: string): Omit<Wanted, "number">;
  /** Works in `id` from now on (none with undefined), and remembers it. */
  keep(userId: string, id: string | undefined): void;
  /** Switches to `id`: kept, and the app is read again for it. */
  choose(userId: string, id: string): void;
  /**
   * The server refused `id`, the workspace the app works in: it is
   * forgotten, in this tab and on this device, and the app is read again
   * without it. True too for a later refusal of the same `id` (requests
   * that were on their way), which the app read again already. False,
   * changing nothing, when the app has moved on from `id` otherwise, or
   * nothing would read it again (no app open yet).
   */
  drop(id: string): boolean;
  /** Calls `listener` on every switch; returns the way to stop. */
  subscribe(listener: () => void): () => void;
}

export function createWorkspaceChoice(
  tab: Store | undefined,
  device: Store | undefined,
): WorkspaceChoice {
  const saved = read(tab, TAB_WORKSPACE_KEY)?.split(" ");
  // The tab's choice goes with the first request, to save asking twice;
  // it is checked against the person's list once they are known.
  let current: string | undefined = saved?.[1];
  let owner: string | undefined = saved?.[0];
  const listeners = new Set<() => void>();
  // Workspaces dropped since they were last chosen.
  const dropped = new Set<string>();
  const keep = (userId: string, id: string | undefined) => {
    current = id;
    owner = userId;
    if (id !== undefined) dropped.delete(id);
    write(tab, TAB_WORKSPACE_KEY, id === undefined ? null : `${userId} ${id}`);
    if (id !== undefined) write(device, deviceWorkspaceKey(userId), id);
  };
  return {
    current: () => current,
    wanted(userId) {
      const [owner, id] = read(tab, TAB_WORKSPACE_KEY)?.split(" ") ?? [];
      const last = read(device, deviceWorkspaceKey(userId));
      return {
        ...(owner === userId && id ? { tab: id } : {}),
        ...(last ? { device: last } : {}),
      };
    },
    keep,
    choose(userId, id) {
      keep(userId, id);
      for (const listener of listeners) listener();
    },
    drop(id) {
      if (listeners.size === 0) return false;
      if (dropped.has(id)) return true;
      if (id !== current) return false;
      dropped.add(id);
      current = undefined;
      write(tab, TAB_WORKSPACE_KEY, null);
      if (
        owner !== undefined &&
        read(device, deviceWorkspaceKey(owner)) === id
      ) {
        write(device, deviceWorkspaceKey(owner), null);
      }
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
