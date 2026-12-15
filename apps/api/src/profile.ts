import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { readProfile, updateProfile } from "@mediaapp/core/host";
import { profileRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The signed-in person's profile (#50): their name, language and colour
 * scheme. It belongs to the account, not to an organization, so it needs a
 * session and no organization. Better Auth's own `update-user` stays off.
 */
export function registerProfile(
  app: FastifyInstance,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const { auth } = services;

  routes.route({
    ...profileRoutes.getProfile,
    async handler(request) {
      const session = await access.requireSession(request);
      return readProfile(auth, session.user.id);
    },
  });

  routes.route({
    ...profileRoutes.updateProfile,
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
    async handler(request) {
      const session = await access.requireSession(request);
      return updateProfile(auth, session.user.id, request.body);
    },
  });
}
