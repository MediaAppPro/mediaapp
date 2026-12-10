import type { Locale } from "@mediaapp/shared";
import type { MessagesLoader } from "./web-module.ts";

/** The namespace of the strings built into these components. */
export const UI_NAMESPACE = "ui";

/**
 * The components' own strings, such as a dialog's "Close". The web app loads
 * them like a module's messages: flat keys starting with `ui.`.
 */
export const uiMessages: Readonly<Record<Locale, MessagesLoader>> = {
  en: () => import("./messages/en.json"),
  ar: () => import("./messages/ar.json"),
};
