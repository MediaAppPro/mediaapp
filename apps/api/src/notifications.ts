import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  type ModuleRegistry,
  type Recipient,
  addNotificationMute,
  countUnreadNotifications,
  listNotificationMutes,
  listNotificationTypes,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  removeNotificationMute,
  setNotificationPreference,
} from "@mediaapp/core/host";
import { notificationRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The signed-in user's inbox in the current organization: notifications,
 * read state, the types they receive and the group keys they muted (#92).
 * Every route reads and writes only the user's own rows.
 */
export function registerNotifications(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = notificationRoutes;
  const { db } = services;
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
      return {
        types: await listNotificationTypes(
          db,
          registry,
          await recipient(request),
        ),
      };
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
        request.params.type,
        request.body.enabled,
      );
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
