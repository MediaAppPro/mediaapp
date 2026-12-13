/** The pages layout.html can show, by the name given in `?page=`. */
export const LAYOUT_PAGES = [
  "home",
  "home-empty",
  "members",
  "modules",
  "modules-empty",
  "loading",
  "failed",
  "not-found",
  "module",
  "items",
  "items-empty",
  "item",
  "programmes",
  "programme",
  "trash",
  "inbox",
  "inbox-empty",
  "inbox-panel",
  "notification-settings",
  "sign-in",
  "setup",
  "invitation",
  "organizations",
  "load-failed",
] as const;

export type LayoutPage = (typeof LAYOUT_PAGES)[number];
