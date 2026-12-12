import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { type ModuleRegistry, loadBootstrap } from "@mediaapp/core/host";
import { bootstrapRoutes } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The bootstrap response: the modules enabled for the current organization
 * and the user's permissions, from which the web app builds its navigation
 * and routes (module contract, section 14).
 */
export function registerBootstrap(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    ...bootstrapRoutes.getBootstrap,
    async handler(request) {
      const { orgId, role } = await access.requireOrganization(request);
      return {
        orgId,
        role,
        ...(await loadBootstrap(services, registry, orgId, role)),
      };
    },
  });
}
