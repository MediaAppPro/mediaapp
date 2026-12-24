import "./app.css";
import { errorReportingRoutes } from "@mediaapp/shared";
import { createBrowserHistory } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api.ts";
import { Session, open, reloadWhenRestored } from "./app.tsx";
import { createErrorForwarder } from "./error-forwarder.ts";
import { createI18n } from "./i18n.ts";
import { directionOf, resolveLocale } from "./locale.ts";
import { installed } from "./modules.ts";
import { deviceStore, readLocale } from "./preferences.ts";
import { INVITATION_PATH, invitationLinkOf, loadStart } from "./session.ts";
import { createUpdates } from "./updates.ts";
import { createWorkspaceChoice, tabStore } from "./workspace-choice.ts";

// Error reporting (#140). From here on, the first errors are kept until
// Sentry's SDK has loaded. It is loaded only when the server hands out a
// web DSN, in a chunk of its own; otherwise nothing is kept and the browser
// never downloads it. The settings come in parallel with the messages.
const errors = createErrorForwarder(window, {
  report: (error) => reportError(error),
  log: (error) => console.error(error),
});
// `fetch` is looked up at each request: once loaded, the SDK wraps it to
// add its trace headers to the API's requests.
const send: typeof fetch = (input, init) => fetch(input, init);
createApi(send)(errorReportingRoutes.getErrorReporting)
  .then(async (settings) => {
    if (!settings) return errors.stop();
    const { startErrorReporting } = await import("./error-reporting.ts");
    errors.connect(startErrorReporting(settings));
  })
  .catch(() => errors.stop());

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

// Without the app's own messages there is nothing to show. The page before
// the app says so (index.html): it shows its notice for an error nothing
// caught, which is what this reports. A first render that throws reaches
// it the same way, through React's own report.
const i18n = await createI18n(locale, installed).catch((error: unknown) => {
  reportError(error);
  return null;
});
const root = document.getElementById("root");

if (i18n && root) {
  // The workspace this tab works in, named in every request.
  const workspace = createWorkspaceChoice(tabStore(), deviceStore());
  const options = {
    i18n,
    modules: installed,
    // A workspace refused on the way is dropped, and the app loads again.
    api: createApi(send, workspace.current, workspace.drop),
    workspace,
    errors,
    updates: createUpdates({
      build: import.meta.env.VITE_BUILD_ID,
      store: tabStore(),
      reload: () => window.location.reload(),
    }),
    // One history for the page: the app builds a new router when the
    // session changes (a module turned on or off), and each would otherwise
    // wrap the browser's history again and never let go of it.
    history: createBrowserHistory(),
  };
  // Who is signed in and where they stand, before the first render: the
  // page opens on the right step and never flashes another.
  const initial = await loadStart(options.api, window.location, () =>
    options.history.replace(INVITATION_PATH),
  )
    .then((state) => open(options, state))
    .catch((error: unknown) => open(options, "failed", error));
  createRoot(root, errors.rootOptions).render(
    <StrictMode>
      <Session {...options} initial={initial} />
    </StrictMode>,
  );
}
