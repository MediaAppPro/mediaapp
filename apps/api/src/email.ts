import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { CoreError, createCooldown, sendTestEmail } from "@mediaapp/core/host";
import { LOCALES, emailRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The install's outgoing email, for an organization's owners (#104): its
 * status, and a test email to their own address. Email is configured in the
 * environment; nothing here changes it, and no configuration value is ever
 * returned or logged.
 */
export function registerEmail(
  app: FastifyInstance,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const email = services.email ?? { status: "not_configured" };
  const cooldown =
    services.testEmailCooldown ??
    createCooldown({
      cache: services.cache,
      prefix: "email:test:",
      onCacheError: services.onCacheError,
    });

  const requireOwner = async (request: FastifyRequest) => {
    // Email belongs to the install. With many tenants on one install, an
    // organization's owner does not run it, so neither route exists for them.
    if (services.multiTenant) {
      throw new CoreError("error.route.not_found", 404);
    }
    const context = await access.requireOrganization(request);
    if (context.role !== "owner") {
      throw new CoreError("error.permission.denied", 403);
    }
    return context;
  };

  routes.route({
    ...emailRoutes.getEmailStatus,
    async handler(request) {
      await requireOwner(request);
      return { status: email.status };
    },
  });

  routes.route({
    ...emailRoutes.sendTestEmail,
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
    async handler(request, reply) {
      const { orgId, session } = await requireOwner(request);
      const { user } = session;
      if (!email.transport) {
        throw new CoreError("error.email.not_configured", 409);
      }
      // Only to an address the owner has shown is theirs.
      if (!user.emailVerified) {
        throw new CoreError("error.email.address_unverified", 409);
      }
      const retryAfter = await cooldown.take(user.id);
      if (retryAfter > 0) {
        reply.header("retry-after", String(retryAfter));
        throw new CoreError("error.email.rate_limited", 429, { retryAfter });
      }
      const locale =
        LOCALES.find((option) => option === user["locale"]) ?? "en";
      await sendTestEmail(
        email.transport,
        { address: user.email, locale },
        {
          onOutcome: (outcome) =>
            request.log.info({ orgId, type: "test", ...outcome }, "test email"),
        },
      );
      return { sent: true as const };
    },
  });
}
