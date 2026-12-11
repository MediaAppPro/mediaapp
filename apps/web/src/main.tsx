import "./app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api.ts";
import { Session, open, reloadWhenRestored } from "./app.tsx";
import { createI18n } from "./i18n.ts";
import { directionOf, resolveLocale } from "./locale.ts";
import { installed } from "./modules.ts";
import { deviceStore, readLocale } from "./preferences.ts";
import { invitationLinkOf, loadInvitation, loadSession } from "./session.ts";

// The language chosen on this device comes before the browser's own. The
// colour scheme is applied by index.html, before the first paint.
const locale = resolveLocale([
  ...readLocale(deviceStore()),
  ...navigator.languages,
]);
document.documentElement.lang = locale;
document.documentElement.dir = directionOf(locale);

reloadWhenRestored();

// Another invitation link opened in this tab changes only the fragment, which
// loads no page: load it, so that the page shows that invitation.
window.addEventListener("hashchange", () => {
  if (invitationLinkOf(window.location)) window.location.reload();
});

const i18n = await createI18n(locale, installed);
const root = document.getElementById("root");

if (root) {
  const options = { i18n, modules: installed, api: createApi() };
  // Who is signed in and where they stand, before the first render: the
  // page opens on the right step and never flashes another.
  const link = invitationLinkOf(window.location);
  const initial = await (
    link ? loadInvitation(options.api, link) : loadSession(options.api)
  )
    .then((state) => open(options, state))
    .catch(() => open(options, "failed"));
  createRoot(root).render(
    <StrictMode>
      <Session {...options} initial={initial} />
    </StrictMode>,
  );
}
