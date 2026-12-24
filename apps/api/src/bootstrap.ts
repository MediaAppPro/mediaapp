import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { type ModuleRegistry, loadBootstrap } from "@mediaapp/core/host";
import { bootstrapRoutes } from "@mediaapp/shared";
import type { FastifyInstance } from "fastify";
import type { Access, AuthServices } from "./auth.ts";
import { mayReadEmailStatus } from "./email.ts";

/**
 * The bootstrap response: the modules enabled for the current organization,
 * the user's permissions and the workspaces they can open, from which the
 * web app builds its navigation and routes (module contract, sections 15
 * and 20). A request that names a workspace in its header gets the
 * workspace-scoped permissions the user holds there; the web app reads it
 * again when the workspace changes.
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
      const organization = await access.requireOrganization(request);
      const { session, orgId, role } = organization;
      const workspace = await access.requestWorkspace(request, organization);
      return {
        orgId,
        role,
        ...(await loadBootstrap(
          services,
          registry,
          orgId,
          { id: session.user.id, role },
          workspace,
        )),
        workspace: workspace ?? null,
        emailSettings: mayReadEmailStatus(services, role),
        ...(services.buildId ? { build: services.buildId } : {}),
      };
    },
  });
}
