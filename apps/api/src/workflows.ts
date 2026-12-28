import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  type ModuleRegistry,
  availableWorkflowSteps,
  createModuleContext,
  workflowDefinitionsOf,
} from "@mediaapp/core/host";
import { workflowRoutes } from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * Routes for workflow definitions, at `/api/workflows` (module contract,
 * section 14; #173). Each request runs as the signed-in member in their
 * current organization; core checks `workflows.manage`.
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

  const definitionsOf = async (request: FastifyRequest) => {
    const { session, orgId, role } = await access.requireOrganization(request);
    const userId = session.user.id;
    const ctx = createModuleContext({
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
    return workflowDefinitionsOf(ctx, () =>
      availableWorkflowSteps(services, registry, orgId),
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
}
