import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  CoreError,
  type ModuleRegistry,
  discardParkedJobs,
  isPrimaryOwner,
  listModuleStates,
  releaseParkedJobs,
  setModuleEnabled,
  updateModuleSettings,
  viewModuleSettings,
} from "@mediaapp/core/host";
import { moduleAdminRoutes, moduleSettingsRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes to turn installed modules on and off, see their pending work, decide
 * about held jobs, and read and change each module's settings (module
 * contract, sections 4, 7 and 8). Only the organization's primary owner
 * changes something here (#176). Every owner and admin may still read: the
 * Roles page needs to know which modules are on, and a module's settings are
 * told without their secrets.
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

  const requirePrimaryOwner = async (request: FastifyRequest) => {
    const context = await access.requireOrganization(request);
    const { orgId, session } = context;
    if (!(await isPrimaryOwner(services.db, orgId, session.user.id))) {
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
      const { orgId } = await requirePrimaryOwner(request);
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
      const { orgId } = await requirePrimaryOwner(request);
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

  // A module can be configured while it is off.
  routes.route({
    ...moduleSettingsRoutes.getModuleSettings,
    async handler(request) {
      const { orgId } = await requireAdmin(request);
      return viewModuleSettings(
        services,
        registry,
        orgId,
        request.params.moduleId,
      );
    },
  });

  routes.route({
    ...moduleSettingsRoutes.updateModuleSettings,
    ...trustedOrigin,
    async handler(request) {
      const { orgId } = await requirePrimaryOwner(request);
      const { values, secrets } = request.body;
      return updateModuleSettings(
        services,
        registry,
        orgId,
        request.params.moduleId,
        { ...(values ? { values } : {}), ...(secrets ? { secrets } : {}) },
      );
    },
  });
}
