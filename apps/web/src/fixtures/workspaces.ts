// Made-up workspaces for tests (#105): the bootstrap's list and the one
// the app works in.
import type { Bootstrap, VisibleWorkspace } from "@mediaapp/shared";

const id = (suffix: string) => `0198f2c4-7b8e-7a51-9b3c-2f4d6e8a${suffix}`;

export const MAIN: VisibleWorkspace = {
  id: id("0f00"),
  number: 0,
  key: "default",
  name: null,
  archived: false,
};

export const NEWS: VisibleWorkspace = {
  id: id("0f01"),
  number: 1,
  key: null,
  name: "Evening News",
  archived: false,
};

export const SPORT: VisibleWorkspace = {
  id: id("0f02"),
  number: 2,
  key: null,
  name: "Sport",
  archived: false,
};

export const ARCHIVED: VisibleWorkspace = {
  id: id("0f03"),
  number: 3,
  key: null,
  name: "Old desk",
  archived: true,
};

/** A bootstrap's workspaces: `list`, working in `current`. */
export function inWorkspace(
  current: VisibleWorkspace | null,
  list: VisibleWorkspace[] = current ? [current] : [],
): Pick<Bootstrap, "workspaces" | "workspace"> {
  return {
    workspaces: list,
    workspace: current && { id: current.id, number: current.number },
  };
}
