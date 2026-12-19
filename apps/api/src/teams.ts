import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  addTeamMembers,
  changeTeamMember,
  createTeam,
  getTeam,
  listTeams,
  removeTeamMember,
  teamHistory,
  updateTeam,
} from "@mediaapp/core/host";
import { teamRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes for teams, at `/api/teams` (#103, step 3). Every member reads all
 * teams, their members and their history; owners and admins change them;
 * a lead adds and removes the ordinary members of their own team. Core
 * checks who may do what, and Row-Level Security checks it again.
 */
export function registerTeams(
  app: FastifyInstance,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = teamRoutes;
  const { db } = services;
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  const actor = async (request: FastifyRequest) => {
    const { session, orgId } = await access.requireOrganization(request);
    return { orgId, actorId: session.user.id };
  };

  routes.route({
    ...s.listTeams,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return { teams: await listTeams(db, orgId, actorId, request.query) };
    },
  });

  routes.route({
    ...s.createTeam,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const created = await createTeam(db, orgId, actorId, request.body);
      return reply.status(201).send(created);
    },
  });

  routes.route({
    ...s.getTeam,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return getTeam(db, orgId, actorId, request.params.teamId);
    },
  });

  routes.route({
    ...s.updateTeam,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return updateTeam(
        db,
        orgId,
        actorId,
        request.params.teamId,
        request.body,
      );
    },
  });

  routes.route({
    ...s.addTeamMembers,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return addTeamMembers(
        db,
        orgId,
        actorId,
        request.params.teamId,
        request.body.userIds,
      );
    },
  });

  routes.route({
    ...s.changeTeamMember,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      const { teamId, userId } = request.params;
      return changeTeamMember(
        db,
        orgId,
        actorId,
        teamId,
        userId,
        request.body.isLead,
      );
    },
  });

  routes.route({
    ...s.removeTeamMember,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const { teamId, userId } = request.params;
      await removeTeamMember(db, orgId, actorId, teamId, userId);
      return reply.status(204).send();
    },
  });

  routes.route({
    ...s.teamHistory,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return teamHistory(
        db,
        orgId,
        actorId,
        request.params.teamId,
        request.query,
      );
    },
  });
}
