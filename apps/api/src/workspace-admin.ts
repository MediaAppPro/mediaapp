import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  CORE_ID,
  CORE_PERMISSIONS,
  CoreError,
  type ModuleRegistry,
  addWorkspace,
  addWorkspaceMember,
  addWorkspaceTeam,
  changeWorkspaceMember,
  changeWorkspaceTeam,
  createWorkspaceRole,
  listAccessHistory,
  listWorkspaceMembers,
  listWorkspaceRoles,
  listWorkspaces,
  readWorkspaceRole,
  removeWorkspaceMember,
  removeWorkspaceTeam,
  setRolePermissions,
  updateWorkspace,
  updateWorkspaceRole,
  workspaceAccessHistory,
} from "@mediaapp/core/host";
import { workspaceRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes for workspaces, their members, workspace roles and the access
 * history (#105, PR 6). Owners and admins create, rename and archive
 * workspaces, define roles and read the whole history; owners, admins and
 * the holders of `workspace.members.manage` in a workspace manage its
 * members and teams and read its history. A workspace is named by its number.
 */
export function registerWorkspaceAdmin(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = workspaceRoutes;
  const { db } = services;
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  /** The declared workspace-scoped permissions, by module, core's first. */
  const declared = [
    ...CORE_PERMISSIONS.map((permission) => ({
      permission,
      moduleId: CORE_ID,
    })),
    ...registry.modules.flatMap((manifest) =>
      (manifest.permissions ?? []).map((permission) => ({
        permission,
        moduleId: manifest.id,
      })),
    ),
  ]
    .filter(({ permission }) => permission.scope === "workspace")
    .map(({ permission, moduleId }) => ({ key: permission.key, moduleId }));
  const declaredKeys = new Set(declared.map(({ key }) => key));

  const actor = async (request: FastifyRequest) => {
    const { session, orgId, role } = await access.requireOrganization(request);
    return { orgId, actorId: session.user.id, role };
  };

  /** Owners and admins only; the database checks the same. */
  const administrator = async (
    request: FastifyRequest,
    refusal = () => new CoreError("error.permission.denied", 403),
  ) => {
    const context = await actor(request);
    if (context.role !== "owner" && context.role !== "admin") throw refusal();
    return context;
  };

  /** A workspace the caller may not act on gets one answer, whatever why. */
  const notMember = () => new CoreError("error.workspace.not_member", 403);

  routes.route({
    ...s.listWorkspaces,
    async handler(request) {
      const { orgId, actorId } = await administrator(request);
      return { workspaces: await listWorkspaces(db, orgId, actorId) };
    },
  });

  routes.route({
    ...s.createWorkspace,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await administrator(request);
      const created = await addWorkspace(db, orgId, actorId, request.body.name);
      return reply.status(201).send(created);
    },
  });

  routes.route({
    ...s.updateWorkspace,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await administrator(request, notMember);
      return updateWorkspace(
        db,
        orgId,
        actorId,
        request.params.number,
        request.body,
      );
    },
  });

  routes.route({
    ...s.listWorkspaceMembers,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return listWorkspaceMembers(db, orgId, actorId, request.params.number);
    },
  });

  routes.route({
    ...s.addWorkspaceMember,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const member = await addWorkspaceMember(
        db,
        orgId,
        actorId,
        request.params.number,
        request.body,
      );
      return reply.status(201).send(member);
    },
  });

  routes.route({
    ...s.changeWorkspaceMember,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      const { number, userId } = request.params;
      return changeWorkspaceMember(db, orgId, actorId, number, {
        userId,
        roleId: request.body.roleId,
      });
    },
  });

  routes.route({
    ...s.removeWorkspaceMember,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const { number, userId } = request.params;
      await removeWorkspaceMember(db, orgId, actorId, number, userId);
      return reply.status(204).send();
    },
  });

  routes.route({
    ...s.addWorkspaceTeam,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const added = await addWorkspaceTeam(
        db,
        orgId,
        actorId,
        request.params.number,
        request.body,
      );
      return reply.status(201).send(added);
    },
  });

  routes.route({
    ...s.changeWorkspaceTeam,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      const { number, teamId } = request.params;
      return changeWorkspaceTeam(db, orgId, actorId, number, {
        teamId,
        roleId: request.body.roleId,
      });
    },
  });

  routes.route({
    ...s.removeWorkspaceTeam,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await actor(request);
      const { number, teamId } = request.params;
      await removeWorkspaceTeam(db, orgId, actorId, number, teamId);
      return reply.status(204).send();
    },
  });

  routes.route({
    ...s.workspaceHistory,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      return workspaceAccessHistory(
        db,
        orgId,
        actorId,
        request.params.number,
        request.query,
      );
    },
  });

  routes.route({
    ...s.listWorkspaceRoles,
    async handler(request) {
      const { orgId, actorId } = await administrator(request);
      return {
        roles: await listWorkspaceRoles(db, orgId, actorId),
        permissions: declared,
      };
    },
  });

  routes.route({
    ...s.createWorkspaceRole,
    ...trustedOrigin,
    async handler(request, reply) {
      const { orgId, actorId } = await administrator(request);
      const role = await createWorkspaceRole(db, orgId, actorId, request.body);
      return reply.status(201).send(role);
    },
  });

  routes.route({
    ...s.updateWorkspaceRole,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await administrator(request);
      return updateWorkspaceRole(
        db,
        orgId,
        actorId,
        request.params.roleId,
        request.body,
      );
    },
  });

  routes.route({
    ...s.changeRolePermissions,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await administrator(request);
      const { grant = [], revoke = [] } = request.body;
      // `setRolePermissions` trusts its caller: only declared
      // workspace-scoped permissions may be granted or revoked here.
      const unknown = [
        ...new Set(
          [...grant, ...revoke].filter((key) => !declaredKeys.has(key)),
        ),
      ];
      if (unknown.length > 0) {
        throw new CoreError("error.workspace_role.permission_unknown", 400, {
          permissions: unknown,
        });
      }
      const { roleId } = request.params;
      await setRolePermissions(db, orgId, actorId, roleId, { grant, revoke });
      return readWorkspaceRole(db, orgId, actorId, roleId);
    },
  });

  routes.route({
    ...s.listAccessHistory,
    async handler(request) {
      const { orgId, actorId } = await administrator(request);
      return listAccessHistory(db, orgId, actorId, request.query);
    },
  });
}
