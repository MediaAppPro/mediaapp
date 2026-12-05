import type { Bootstrap } from "@mediaapp/shared";
import type { WebModule } from "@mediaapp/ui";
import {
  type AnyRoute,
  Link,
  Outlet,
  type RouterHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  useRouteContext,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { type NavigationItem, navigationFor } from "./navigation.ts";

interface AppContext {
  navigation: NavigationItem[];
}

function Shell() {
  const { t } = useTranslation();
  const { navigation }: AppContext = useRouteContext({ from: "__root__" });
  return (
    <>
      <nav aria-label={t("app.nav.label")}>
        <ul>
          <li>
            <Link to="/">{t("app.nav.home")}</Link>
          </li>
          {navigation.map((item) => (
            <li key={item.key}>
              <Link to={item.path as never}>
                {t(item.key, { ns: item.moduleId })}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}

function Home() {
  const { t } = useTranslation();
  return <h1>{t("app.home.title")}</h1>;
}

function NotFound() {
  const { t } = useTranslation();
  return <p>{t("app.not_found")}</p>;
}

/**
 * The route tree. Module routes are added at run time and left out of the
 * types: their paths are checked by `defineWebModule`, and the app's own
 * links stay checked against the app's own routes.
 */
function createRouteTree(moduleRoutes: (root: AnyRoute) => AnyRoute[]) {
  const root = createRootRouteWithContext<AppContext>()({
    component: Shell,
    notFoundComponent: NotFound,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: Home,
  });
  return root.addChildren([home, ...(moduleRoutes(root) as [])]);
}

/**
 * The router for one user and organization. Only enabled modules get routes:
 * a disabled module's paths are not found and its lazy code is never
 * requested. Each module's routes hang under `/<id>`.
 */
export function createAppRouter(options: {
  modules: readonly WebModule[];
  bootstrap: Pick<Bootstrap, "modules" | "permissions">;
  history?: RouterHistory;
}) {
  const { modules, bootstrap, history } = options;
  const enabled = new Set(bootstrap.modules);
  const routeTree = createRouteTree((root) =>
    modules
      .filter((module) => enabled.has(module.id))
      .flatMap((module) => {
        if (!module.routes) return [];
        const layout = createRoute({
          getParentRoute: () => root,
          path: module.id,
        });
        return [layout.addChildren([...module.routes(layout)])];
      }),
  );
  return createRouter({
    routeTree,
    context: { navigation: navigationFor(modules, bootstrap) },
    ...(history ? { history } : {}),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
