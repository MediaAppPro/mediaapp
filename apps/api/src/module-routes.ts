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

/**
 * Mounts each installed module's routes at `/api/m/<module-id>` behind one
 * guard (module contract, sections 5 and 7). Before a module's handler runs,
 * the guard checks, in order: the origin of a state-changing request, the
 * session, the organization and membership, and whether the organization has
 * the module enabled. Then it attaches the request's `ctx`. Modules never
 * check any of this themselves.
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
      const { session, orgId, role } =
        await access.requireOrganization(request);
      if (!(await isModuleEnabled(services, orgId, moduleId))) {
        throw new CoreError("error.module.disabled", 403, { moduleId });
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
          log: request.log.child({ moduleId, orgId, userId }),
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
