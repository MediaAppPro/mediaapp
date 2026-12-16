import {
  CoreError,
  type ModuleRegistry,
  attachModuleContext,
  createModuleContext,
  isModuleEnabled,
} from "@mediaapp/core/host";
import type {
  FastifyInstance,
  FastifyPluginAsync,
  FastifyRequest,
} from "fastify";
import type { Access, AuthServices } from "./auth.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * `"required"` marks a workspace-level route: core refuses a request to
     * it that names no workspace, such as one from a member who belongs to
     * none (module contract, section 20).
     */
    workspace?: "required";
  }
}

/**
 * Mounts each installed module's routes at `/api/m/<module-id>` behind one
 * guard (module contract, sections 5, 7 and 20). Before a module's handler
 * runs, the guard checks, in order: the origin of a state-changing request,
 * the session, the organization and membership, whether the organization has
 * the module enabled, and the workspace the request names in its header,
 * which the user must be able to open (and must be named for a route marked
 * `config: { workspace: "required" }`). Then it attaches the request's
 * `ctx`. Modules never check any of this themselves.
 */
export function mountModuleRoutes(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  for (const manifest of registry.modules) {
    if (!manifest.routes) continue;
    const moduleId = manifest.id;
    const routes = manifest.routes as unknown as FastifyPluginAsync;

    const guard = async (request: FastifyRequest) => {
      if (!SAFE_METHODS.has(request.method)) await access.checkOrigin(request);
      const organization = await access.requireOrganization(request);
      const { session, orgId, role } = organization;
      if (!(await isModuleEnabled(services, orgId, moduleId))) {
        throw new CoreError("error.module.disabled", 403, { moduleId });
      }
      const workspace = await access.requestWorkspace(request, organization);
      if (!workspace && request.routeOptions.config.workspace === "required") {
        throw new CoreError("error.workspace.required", 403);
      }
      const userId = session.user.id;
      attachModuleContext(
        request,
        createModuleContext({
          services,
          registry,
          moduleId,
          orgId,
          user: { id: userId, role },
          ...(workspace ? { workspace } : {}),
          log: request.log.child({
            moduleId,
            orgId,
            userId,
            ...(workspace ? { workspaceId: workspace.id } : {}),
          }),
          ...(services.slowTransactionMs === undefined
            ? {}
            : { slowTransactionMs: services.slowTransactionMs }),
        }),
      );
    };

    void app.register(
      async (scope) => {
        // Runs before body parsing and validation, so a refused request
        // never reaches the module's schemas or code.
        scope.addHook("onRequest", guard);
        await scope.register(routes);
      },
      { prefix: `/api/m/${moduleId}` },
    );
  }
}
