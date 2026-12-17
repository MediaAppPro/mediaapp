import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  CoreError,
  readOrganizationSettings,
  updateOrganizationSettings,
} from "@mediaapp/core/host";
import { organizationSettingsRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The current organization's time zone and default language (#105,
 * "Organization settings"). Every member reads them, because the app needs
 * them; owners and admins change them.
 */
export function registerOrganizationSettings(
  app: FastifyInstance,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const { db } = services;

  routes.route({
    ...organizationSettingsRoutes.getOrganizationSettings,
    async handler(request) {
      const { orgId } = await access.requireOrganization(request);
      return readOrganizationSettings(db, orgId);
    },
  });

  routes.route({
    ...organizationSettingsRoutes.updateOrganizationSettings,
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
    async handler(request) {
      const { orgId, role } = await access.requireOrganization(request);
      if (role !== "owner" && role !== "admin") {
        throw new CoreError("error.permission.denied", 403);
      }
      return updateOrganizationSettings(db, orgId, request.body);
    },
  });
}
