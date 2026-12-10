import type { Bootstrap, Role, SessionUser } from "@mediaapp/shared";
import { PageHeader, type WebModule } from "@mediaapp/ui";
import {
  type AnyRoute,
  type RouterHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  useRouteContext,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { type NavigationItem, navigationFor } from "./navigation.ts";
import { Shell } from "./shell/shell.tsx";

interface AppContext {
  navigation: NavigationItem[];
  role: Role;
  /** Who is signed in. Absent where there is no session, as on the preview. */
  user?: SessionUser;
  /** Ends the session and leaves the app. Absent where there is no session. */
  signOut?: () => Promise<void>;
}

function Root() {
  const context: AppContext = useRouteContext({ from: "__root__" });
  return (
    <Shell
      navigation={context.navigation}
      role={context.role}
      {...(context.user ? { user: context.user } : {})}
      {...(context.signOut ? { onSignOut: context.signOut } : {})}
    />
  );
}

function Home() {
  const { t } = useTranslation();
  return <PageHeader title={t("app.home.title")} />;
}

function NotFound() {
  const { t } = useTranslation();
  return (
    <PageHeader
      title={t("app.not_found.title")}
      description={t("app.not_found")}
    />
  );
}

/**
 * The route tree. Module routes are added at run time and left out of the
 * types: their paths are checked by `defineWebModule`, and the app's own
 * links stay checked against the app's own routes.
 */
function createRouteTree(moduleRoutes: (root: AnyRoute) => AnyRoute[]) {
  const root = createRootRouteWithContext<AppContext>()({
    component: Root,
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
  bootstrap: Pick<Bootstrap, "modules" | "permissions" | "role">;
  user?: SessionUser;
  signOut?: () => Promise<void>;
  history?: RouterHistory;
}) {
  const { modules, bootstrap, user, signOut, history } = options;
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
    context: {
      navigation: navigationFor(modules, bootstrap),
      role: bootstrap.role,
      ...(user ? { user } : {}),
      ...(signOut ? { signOut } : {}),
    },
    ...(history ? { history } : {}),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
