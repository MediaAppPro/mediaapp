// A development-only page that shows the visual direction and every shared
// component, to check them in English and Arabic and in both colour schemes:
// /preview.html, with ?lng=ar, ?theme=dark and ?view=components. It is not
// part of the production build, which starts from index.html.
import "../app.css";
import { LOCALES } from "@mediaapp/shared";
import { DirectionProvider } from "@mediaapp/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createI18n, loadModuleMessages } from "../i18n.ts";
import { directionOf, resolveLocale } from "../locale.ts";
import { Preview } from "./preview.tsx";

const NAMESPACE = "preview";

const asked = new URLSearchParams(location.search).get("lng");
const locale =
  LOCALES.find((candidate) => candidate === asked) ??
  resolveLocale(navigator.languages);
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);

// Without a choice the colour scheme follows the system; the theme does that
// on its own. A `light` or `dark` class on <html> overrides it.
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "light" || theme === "dark") {
  document.documentElement.classList.add(theme);
}

const i18n = await createI18n(locale, [
  {
    id: NAMESPACE,
    messages: {
      en: () => import("./messages/en.json"),
      ar: () => import("./messages/ar.json"),
    },
  },
]);
await loadModuleMessages(i18n, [NAMESPACE]);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <DirectionProvider direction={directionOf(locale)}>
        <I18nextProvider i18n={i18n} defaultNS={NAMESPACE}>
          <Preview />
        </I18nextProvider>
      </DirectionProvider>
    </StrictMode>,
  );
}
