import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  type ModuleRegistry,
  type Recipient,
  addNotificationMute,
  countUnreadNotifications,
  listNotificationMutes,
  listNotificationRules,
  listNotificationSettings,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  removeNotificationMute,
  setEmailFrequency,
  setNotificationPreference,
  setNotificationRule,
  setSummaryTimes,
} from "@mediaapp/core/host";
import { notificationRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The signed-in user's inbox in the current organization: notifications,
 * read state, the types they receive and the group keys they muted (#92).
 * Those routes read and write only the user's own rows. The organization's
 * rules for notifications (#202) are for its owners and admins.
 */
export function registerNotifications(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = notificationRoutes;
  const { db, notificationChannels: channels } = services;
  // Read at startup, like the rest of the environment.
  const emailConfigured = services.email?.transport !== undefined;
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  const recipient = async (request: FastifyRequest): Promise<Recipient> => {
    const { session, orgId } = await access.requireOrganization(request);
    return { orgId, userId: session.user.id };
  };

  routes.route({
    ...s.listNotifications,
    async handler(request) {
      return listNotifications(
        db,
        registry,
        await recipient(request),
        request.query,
      );
    },
  });

  routes.route({
    ...s.countUnread,
    async handler(request) {
      return {
        count: await countUnreadNotifications(
          db,
          registry,
          await recipient(request),
        ),
        ...(services.buildId ? { build: services.buildId } : {}),
      };
    },
  });

  routes.route({
    ...s.markRead,
    ...trustedOrigin,
    async handler(request) {
      const { ids, read } = request.body;
      return {
        count: await markNotificationsRead(
          db,
          registry,
          await recipient(request),
          ids,
          read,
        ),
      };
    },
  });

  routes.route({
    ...s.markAllRead,
    ...trustedOrigin,
    async handler(request) {
      return {
        count: await markAllNotificationsRead(
          db,
          registry,
          await recipient(request),
        ),
      };
    },
  });

  routes.route({
    ...s.listNotificationTypes,
    async handler(request) {
      const settings = await listNotificationSettings(
        db,
        registry,
        await recipient(request),
        channels,
      );
      return { ...settings, emailConfigured };
    },
  });

  routes.route({
    ...s.setNotificationPreference,
    ...trustedOrigin,
    async handler(request) {
      return setNotificationPreference(
        db,
        registry,
        await recipient(request),
        request.params,
        request.body.enabled,
        channels,
      );
    },
  });

  routes.route({
    ...s.setEmailFrequency,
    ...trustedOrigin,
    async handler(request) {
      return setEmailFrequency(
        db,
        await recipient(request),
        request.body.emailFrequency,
      );
    },
  });

  routes.route({
    ...s.listNotificationRules,
    async handler(request) {
      const { orgId, userId } = await recipient(request);
      const rules = await listNotificationRules(
        db,
        registry,
        orgId,
        userId,
        channels,
      );
      return { ...rules, emailConfigured };
    },
  });

  routes.route({
    ...s.setNotificationRule,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, userId } = await recipient(request);
      return setNotificationRule(
        db,
        registry,
        orgId,
        userId,
        request.params,
        request.body.rule,
        channels,
      );
    },
  });

  routes.route({
    ...s.setSummaryTimes,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, userId } = await recipient(request);
      return setSummaryTimes(db, orgId, userId, request.body);
    },
  });

  routes.route({
    ...s.listMutes,
    async handler(request) {
      return {
        mutes: await listNotificationMutes(db, await recipient(request)),
      };
    },
  });

  routes.route({
    ...s.addMute,
    ...trustedOrigin,
    async handler(request) {
      return addNotificationMute(
        db,
        await recipient(request),
        request.body.groupKey,
      );
    },
  });

  routes.route({
    ...s.removeMute,
    ...trustedOrigin,
    async handler(request, reply) {
      await removeNotificationMute(
        db,
        await recipient(request),
        request.query.groupKey,
      );
      return reply.status(204).send();
    },
  });
}
