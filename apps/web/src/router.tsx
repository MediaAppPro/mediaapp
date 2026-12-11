import type { Bootstrap, Role, SessionUser } from "@mediaapp/shared";
import type { WebModule } from "@mediaapp/ui";
import {
  type AnyRoute,
  type RouterHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  notFound,
  redirect,
  useRouteContext,
} from "@tanstack/react-router";
import type { Api } from "./api.ts";
import { listMembers } from "./member-admin.ts";
import { isAdmin, listModules } from "./module-admin.ts";
import { type NavigationItem, navigationFor } from "./navigation.ts";
import { Home, NotFound } from "./pages/home.tsx";
import {
  MembersFailed,
  MembersLoading,
  MembersPage,
} from "./pages/members.tsx";
import {
  ModulesFailed,
  ModulesLoading,
  ModulesPage,
} from "./pages/modules.tsx";
import { Failed, Loading } from "./pages/states.tsx";
import { Shell } from "./shell/shell.tsx";

interface AppContext {
  navigation: NavigationItem[];
  role: Role;
  /** Whether any installed module is turned on for the organization. */
  modulesOn: boolean;
  /** Who is signed in. Absent where there is no session, as on the preview. */
  user?: SessionUser;
  /** Ends the session and leaves the app. Absent where there is no session. */
  signOut?: () => Promise<void>;
  /** The way to the API. Absent where there is no session. */
  api?: Api;
  /**
   * Loads the messages of every installed module, on or off, for a page
   * that names them all.
   */
  loadModuleNames?: () => Promise<void>;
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
  // The organization's settings are for its owners and admins. For anyone
  // else the address is not found, like a disabled module's.
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
      // Settings has no page of its own: its first page is the members.
      throw redirect({ to: "/settings/members", replace: true });
    },
  });
  const members = createRoute({
    getParentRoute: () => root,
    path: "settings/members",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loader: ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      return listMembers(api);
    },
    component: MembersPage,
    pendingComponent: MembersLoading,
    errorComponent: MembersFailed,
  });
  const modules = createRoute({
    getParentRoute: () => root,
    path: "settings/modules",
    beforeLoad: ({ context }) => {
      if (!isAdmin(context.role)) throw notFound();
    },
    loader: async ({ context }) => {
      const { api } = context;
      if (!api) throw notFound();
      const [states] = await Promise.all([
        listModules(api),
        context.loadModuleNames?.(),
      ]);
      return states;
    },
    component: ModulesPage,
    pendingComponent: ModulesLoading,
    errorComponent: ModulesFailed,
  });
  return root.addChildren([
    home,
    settings,
    members,
    modules,
    ...(moduleRoutes(root) as []),
  ]);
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
  api?: Api;
  loadModuleNames?: () => Promise<void>;
  history?: RouterHistory;
}) {
  const { modules, bootstrap, user, signOut, history } = options;
  const { api, loadModuleNames } = options;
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
    // For every page that brings none of its own, a module's included: a
    // line while it waits, and the reason with a way on when it fails.
    defaultPendingComponent: Loading,
    defaultErrorComponent: Failed,
    context: {
      navigation: navigationFor(modules, bootstrap),
      role: bootstrap.role,
      modulesOn: modules.some((module) => enabled.has(module.id)),
      ...(user ? { user } : {}),
      ...(signOut ? { signOut } : {}),
      ...(api ? { api } : {}),
      ...(loadModuleNames ? { loadModuleNames } : {}),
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
