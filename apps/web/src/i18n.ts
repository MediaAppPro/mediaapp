import type { Locale } from "@mediaapp/shared";
import {
  type Messages,
  type MessagesLoader,
  UI_NAMESPACE,
  type WebModule,
  uiMessages,
} from "@mediaapp/ui";
import i18next, { type BackendModule, type i18n } from "i18next";
import { initReactI18next } from "react-i18next";

/** The web app's own messages, in the `app` namespace. */
const appMessages: Record<Locale, MessagesLoader> = {
  en: () => import("./messages/en.json"),
  ar: () => import("./messages/ar.json"),
};

/** The namespace of the web app's own messages. */
export const APP_NAMESPACE = "app";

/**
 * Creates the translator. The app's messages and the shared components'
 * (`ui`) are loaded at once. Each module's messages are a namespace named
 * after its id, loaded only for enabled modules (`loadModuleMessages`) and
 * only in the languages actually shown. Keys are flat (`projects.nav.tasks`).
 * Plural forms follow `Intl.PluralRules`: Arabic keys take the suffixes
 * `_zero`, `_one`, `_two`, `_few`, `_many` and `_other`.
 */
export async function createI18n(
  locale: Locale,
  modules: readonly WebModule[],
): Promise<i18n> {
  const loaders = new Map<string, WebModule["messages"]>([
    ...modules.map((module) => [module.id, module.messages] as const),
    [APP_NAMESPACE, appMessages],
    [UI_NAMESPACE, uiMessages],
  ]);
  const backend: BackendModule = {
    type: "backend",
    init: () => undefined,
    read(language, namespace, callback) {
      const loader = loaders.get(namespace)?.[language as Locale];
      if (!loader) {
        callback(
          new Error(`no messages for ${namespace} in ${language}`),
          false,
        );
        return;
      }
      loader().then(
        (loaded) => {
          const messages: Messages =
            "default" in loaded ? (loaded.default as Messages) : loaded;
          const prefix = `${namespace}.`;
          const stray = Object.keys(messages).find(
            (key) => !key.startsWith(prefix),
          );
          if (stray !== undefined) {
            callback(
              new Error(`message "${stray}" must start with "${prefix}"`),
              false,
            );
            return;
          }
          callback(null, messages);
        },
        (error: unknown) => callback(error as Error, false),
      );
    },
  };
  const instance = i18next.createInstance();
  await instance
    .use(backend)
    .use(initReactI18next)
    .init({
      lng: locale,
      fallbackLng: false,
      ns: [APP_NAMESPACE, UI_NAMESPACE],
      defaultNS: APP_NAMESPACE,
      keySeparator: false,
      nsSeparator: false,
      // React escapes what it renders.
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    });
  requireMessages(instance, [APP_NAMESPACE, UI_NAMESPACE]);
  return instance;
}

/**
 * Refuses to go on without the app's own messages. i18next reports a file
 * that did not arrive and carries on, and every page would then show keys
 * where sentences belong; the app says it could not load instead.
 */
function requireMessages(instance: i18n, namespaces: readonly string[]): void {
  const missing = namespaces.find(
    (namespace) => !instance.hasResourceBundle(instance.language, namespace),
  );
  if (missing !== undefined) {
    throw new Error(`no messages for ${missing} in ${instance.language}`);
  }
}

/** Loads the messages of the given modules in the current language. */
export async function loadModuleMessages(
  instance: i18n,
  moduleIds: readonly string[],
): Promise<void> {
  // A module whose messages do not arrive is shown by its keys, and the app
  // still opens: refusing here would close the app, the modules page with
  // it, to everyone in an organization that has the module turned on.
  if (moduleIds.length > 0) await instance.loadNamespaces([...moduleIds]);
}
