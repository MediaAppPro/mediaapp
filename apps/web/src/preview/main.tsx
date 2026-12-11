// A development-only page that shows the visual direction and every shared
// component inside the real app shell, to check them in English and Arabic
// and in both colour schemes: /preview.html, with ?lng=ar, ?theme=dark and
// ?view=components. The account menu switches language and scheme as well.
// It is not part of the production build, which starts from index.html.
import "../app.css";
import { LOCALES } from "@mediaapp/shared";
import { defineWebModule } from "@mediaapp/ui";
import { createHashHistory, createRoute } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArchiveIcon,
  CircleCheckIcon,
  LayoutGridIcon,
  SettingsIcon,
  WorkflowIcon,
} from "lucide-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import { App } from "../app.tsx";
import { createI18n, loadModuleMessages } from "../i18n.ts";
import { directionOf, resolveLocale } from "../locale.ts";
import { applyTheme, deviceStore, readLocale } from "../preferences.ts";
import { createAppRouter } from "../router.tsx";
import { Preview } from "./preview.tsx";

const NAMESPACE = "preview";

const asked = new URLSearchParams(location.search).get("lng");
const locale =
  LOCALES.find((candidate) => candidate === asked) ??
  resolveLocale([...readLocale(deviceStore()), ...navigator.languages]);
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);

// preview.html has already applied the colour scheme saved on this device.
// `?theme=` overrides it for this visit, without saving.
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "light" || theme === "dark") {
  applyTheme(document.documentElement, theme);
}

// The destinations of the direction's reference board. Each shows the same
// page: they are here for the rail and its sliding indicator.
const destinations = [
  { key: "monitoring", icon: ActivityIcon },
  { key: "projects", icon: LayoutGridIcon },
  { key: "review", icon: CircleCheckIcon },
  { key: "archive", icon: ArchiveIcon },
  { key: "workflows", icon: WorkflowIcon },
  { key: "settings", icon: SettingsIcon },
] as const;

/** The preview's messages are its default namespace, as in a module's page. */
function Page() {
  const { i18n } = useTranslation();
  return (
    <I18nextProvider i18n={i18n} defaultNS={NAMESPACE}>
      <Preview />
    </I18nextProvider>
  );
}

// The preview is a web module like any other: the shell draws its rail from
// this manifest.
const preview = defineWebModule({
  id: NAMESPACE,
  routes: (parent) =>
    destinations.map(({ key }) =>
      createRoute({ getParentRoute: () => parent, path: key, component: Page }),
    ),
  navigation: destinations.map(({ key, icon }) => ({
    key: `${NAMESPACE}.nav.${key}`,
    path: `/${NAMESPACE}/${key}`,
    icon,
  })),
  messages: {
    en: () => import("./messages/en.json"),
    ar: () => import("./messages/ar.json"),
  },
});

const i18n = await createI18n(locale, [preview]);
await loadModuleMessages(i18n, [NAMESPACE]);

// The address stays /preview.html; the page inside it is in the hash.
const history = createHashHistory();
if (history.location.pathname === "/") {
  history.replace(`/${NAMESPACE}/${destinations[0].key}`);
}
// A member: the app's own settings need a session and the API, which the
// preview has not, and their entry in the rail would lead nowhere.
const router = createAppRouter({
  modules: [preview],
  bootstrap: { role: "member", modules: [NAMESPACE], permissions: [] },
  history,
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App i18n={i18n} router={router} />
    </StrictMode>,
  );
}
