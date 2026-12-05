import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  CoreError,
  type ModuleRegistry,
  discardParkedJobs,
  listModuleStates,
  releaseParkedJobs,
  setModuleEnabled,
} from "@mediaapp/core";
import { moduleAdminRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes for an organization's owners and admins to turn installed modules on
 * and off, see their pending work, and decide about held jobs (module
 * contract, sections 7 and 8).
 */
export function registerModuleAdmin(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = moduleAdminRoutes;
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  const requireAdmin = async (request: FastifyRequest) => {
    const context = await access.requireOrganization(request);
    if (context.role !== "owner" && context.role !== "admin") {
      throw new CoreError("error.permission.denied", 403);
    }
    return context;
  };

  const requireInstalled = (moduleId: string) => {
    if (!registry.module(moduleId)) {
      throw new CoreError("error.module.not_installed", 404, { moduleId });
    }
  };

  const stateOf = async (orgId: string, moduleId: string) => {
    const states = await listModuleStates(services, registry, orgId);
    const state = states.find((entry) => entry.id === moduleId);
    if (!state) {
      throw new CoreError("error.module.not_installed", 404, { moduleId });
    }
    return state;
  };

  routes.route({
    ...s.listModules,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      return { modules: await listModuleStates(services, registry, orgId) };
    },
  });

  routes.route({
    ...s.setModuleEnabled,
    ...trustedOrigin,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      const { moduleId } = request.params;
      await setModuleEnabled(
        services,
        registry,
        orgId,
        moduleId,
        request.body.enabled,
      );
      return stateOf(orgId, moduleId);
    },
  });

  routes.route({
    ...s.decideHeldJobs,
    ...trustedOrigin,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      const { moduleId } = request.params;
      requireInstalled(moduleId);
      const { action, ids } = request.body;
      const count =
        action === "release"
          ? await releaseParkedJobs(services, orgId, moduleId, ids)
          : await discardParkedJobs(services, orgId, moduleId, ids);
      return { count };
    },
  });
}
