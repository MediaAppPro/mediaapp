import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  type ModuleRegistry,
  availableWorkflowSteps,
  createModuleContext,
  listWorkflowSettings,
  setWorkflowSetting,
  workflowDefinitionsOf,
  workflowRunsOf,
} from "@mediaapp/core/host";
import {
  workflowRoutes,
  workflowRunRoutes,
  workflowSettingRoutes,
} from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes for workflow definitions, at `/api/workflows` (module contract,
 * section 14; #173). Each request runs as the signed-in member in their
 * current organization; core checks `workflows.manage`. Also the setting of
 * each item type in a workspace, for those who manage that workspace, and
 * the workflow of an item, at `/api/items/:itemId/workflow`.
 */
export function registerWorkflows(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const s = workflowRoutes;
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  const contextOf = async (request: FastifyRequest) => {
    const { session, orgId, role } = await access.requireOrganization(request);
    const userId = session.user.id;
    return createModuleContext({
      services,
      registry,
      moduleId: "core",
      orgId,
      user: { id: userId, role },
      log: request.log.child({ orgId, userId }),
      ...(services.slowTransactionMs === undefined
        ? {}
        : { slowTransactionMs: services.slowTransactionMs }),
    });
  };
  const definitionsOf = async (request: FastifyRequest) => {
    const ctx = await contextOf(request);
    return workflowDefinitionsOf(ctx, () =>
      availableWorkflowSteps(services, registry, ctx.org.id),
    );
  };
  const runsOf = async (request: FastifyRequest) => {
    const ctx = await contextOf(request);
    return workflowRunsOf(ctx, () =>
      availableWorkflowSteps(services, registry, ctx.org.id),
    );
  };

  routes.route({
    ...s.listWorkflows,
    handler: async (request) => ({
      workflows: await (await definitionsOf(request)).list(),
    }),
  });

  routes.route({
    ...s.listWorkflowStepTypes,
    handler: async (request) => ({
      stepTypes: await (await definitionsOf(request)).stepTypes(),
    }),
  });

  routes.route({
    ...s.createWorkflow,
    ...trustedOrigin,
    async handler(request, reply) {
      const created = await (await definitionsOf(request)).create(request.body);
      return reply.status(201).send(created);
    },
  });

  routes.route({
    ...s.getWorkflow,
    handler: async (request) =>
      (await definitionsOf(request)).get(request.params.workflowId),
  });

  routes.route({
    ...s.saveWorkflow,
    ...trustedOrigin,
    handler: async (request) =>
      (await definitionsOf(request)).save(
        request.params.workflowId,
        request.body.steps,
      ),
  });

  routes.route({
    ...s.setWorkflowActive,
    ...trustedOrigin,
    handler: async (request) =>
      (await definitionsOf(request)).setActive(
        request.params.workflowId,
        request.body.active,
      ),
  });

  const r = workflowRunRoutes;

  routes.route({
    ...r.getItemWorkflow,
    handler: async (request) => ({
      workflow: await (await runsOf(request)).get(request.params.itemId),
    }),
  });

  routes.route({
    ...r.listItemWorkflowHistory,
    handler: async (request) =>
      (await runsOf(request)).history(
        request.params.itemId,
        request.query.cursor,
      ),
  });

  routes.route({
    ...r.claimWorkflowStep,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      return (await runsOf(request)).claim(itemId, stepId);
    },
  });

  routes.route({
    ...r.releaseWorkflowStep,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      return (await runsOf(request)).release(itemId, stepId);
    },
  });

  routes.route({
    ...r.assignWorkflowStep,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      const { userId } = request.body;
      return (await runsOf(request)).assign(itemId, stepId, userId);
    },
  });

  routes.route({
    ...r.finishWorkflowStep,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      const { outcome, note } = request.body;
      return (await runsOf(request)).finish(itemId, stepId, outcome, note);
    },
  });

  routes.route({
    ...r.runWorkflowStepAgain,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      return (await runsOf(request)).again(itemId, stepId);
    },
  });

  routes.route({
    ...r.makeWorkflowException,
    ...trustedOrigin,
    async handler(request) {
      const { itemId, stepId } = request.params;
      return (await runsOf(request)).except(itemId, stepId, request.body);
    },
  });

  const actor = async (request: FastifyRequest) => {
    const { session, orgId } = await access.requireOrganization(request);
    return { orgId, actorId: session.user.id };
  };

  routes.route({
    ...workflowSettingRoutes.listWorkflowSettings,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      const { number } = request.params;
      return {
        settings: await listWorkflowSettings(
          services.db,
          orgId,
          actorId,
          number,
        ),
      };
    },
  });

  routes.route({
    ...workflowSettingRoutes.setWorkflowSetting,
    ...trustedOrigin,
    async handler(request) {
      const { orgId, actorId } = await actor(request);
      const { number, typeId } = request.params;
      return setWorkflowSetting(services.db, orgId, actorId, number, {
        typeId,
        mode: request.body.mode,
      });
    },
  });
}
