import "./app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, Notice } from "./app.tsx";
import { fetchBootstrap } from "./bootstrap.ts";
import { createI18n, loadModuleMessages } from "./i18n.ts";
import { directionOf, resolveLocale } from "./locale.ts";
import { installed } from "./modules.ts";
import { deviceStore, readLocale } from "./preferences.ts";
import { createAppRouter } from "./router.tsx";

// The language chosen on this device comes before the browser's own. The
// colour scheme is applied by index.html, before the first paint.
const locale = resolveLocale([
  ...readLocale(deviceStore()),
  ...navigator.languages,
]);
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);

const i18n = await createI18n(locale, installed);
const root = document.getElementById("root");

if (root) {
  const view = await fetchBootstrap().then(
    async (bootstrap) => {
      if (!bootstrap) return <Notice i18n={i18n} message="app.signed_out" />;
      const installedIds = new Set(installed.map((module) => module.id));
      await loadModuleMessages(
        i18n,
        bootstrap.modules.filter((id) => installedIds.has(id)),
      );
      const router = createAppRouter({ modules: installed, bootstrap });
      return <App i18n={i18n} router={router} />;
    },
    () => <Notice i18n={i18n} message="app.load_failed" />,
  );
  createRoot(root).render(<StrictMode>{view}</StrictMode>);
}
