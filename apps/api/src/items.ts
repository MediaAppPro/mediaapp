import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  CoreError,
  type ModuleRegistry,
  createModuleContext,
  itemCatalog,
  itemsAdmin,
} from "@mediaapp/core/host";
import {
  ITEMS_CAPABILITY,
  type Items,
  itemRoutes,
  itemTypeRoutes,
  linkKindRoutes,
  programmeRoutes,
} from "@mediaapp/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Access, AuthServices } from "./auth.ts";

/**
 * The HTTP side of the `items` capability, at `/api/items/...` (module
 * contract, section 11), and core's routes for programmes, the lists of
 * types and kinds, the trash and history (#91). Each request runs as the
 * signed-in member in their current organization; core checks the
 * permissions.
 */
export function registerItems(
  app: FastifyInstance,
  registry: ModuleRegistry,
  services: AuthServices,
  access: Access,
): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const trustedOrigin = {
    preValidation: (request: FastifyRequest) => access.checkOrigin(request),
  };

  /**
   * Core's `ctx` for the member making the request, in the workspace its
   * header names, if any (module contract, section 20). A new item's home
   * workspace is that one.
   */
  const contextOf = async (request: FastifyRequest) => {
    const organization = await access.requireOrganization(request);
    const { session, orgId, role } = organization;
    const workspace = await access.requestWorkspace(request, organization);
    const userId = session.user.id;
    return createModuleContext({
      services,
      registry,
      moduleId: "core",
      orgId,
      user: { id: userId, role },
      ...(workspace ? { workspace } : {}),
      log: request.log.child({
        orgId,
        userId,
        ...(workspace ? { workspaceId: workspace.id } : {}),
      }),
      ...(services.slowTransactionMs === undefined
        ? {}
        : { slowTransactionMs: services.slowTransactionMs }),
    });
  };

  const itemsOf = async (request: FastifyRequest) => {
    const items = await (
      await contextOf(request)
    ).capability<Items>(ITEMS_CAPABILITY);
    if (!items) throw new Error("core provides the items capability");
    return items;
  };
  const adminOf = async (request: FastifyRequest) =>
    itemsAdmin(await contextOf(request));
  const catalogOf = async (request: FastifyRequest) =>
    itemCatalog(await contextOf(request));

  const s = itemRoutes;

  routes.route({
    ...s.listItems,
    async handler(request) {
      const { cursor, ...filter } = request.query;
      return (await itemsOf(request)).list(filter, cursor);
    },
  });

  routes.route({
    ...s.getItems,
    ...trustedOrigin,
    handler: async (request) => (await itemsOf(request)).get(request.body.ids),
  });

  routes.route({
    ...s.createItem,
    ...trustedOrigin,
    async handler(request, reply) {
      const item = await (await itemsOf(request)).create(request.body);
      return reply.status(201).send(item);
    },
  });

  routes.route({
    ...s.createItems,
    ...trustedOrigin,
    async handler(request, reply) {
      const items = await (
        await itemsOf(request)
      ).createMany(request.body.items);
      return reply.status(201).send({ items });
    },
  });

  routes.route({
    ...s.listTrash,
    async handler(request) {
      const { cursor, limit } = request.query;
      return (await adminOf(request)).listTrash(cursor, limit);
    },
  });

  routes.route({
    ...s.getNewItemWorkflow,
    handler: async (request) => ({
      mode: await (await adminOf(request)).workflowOfNew(request.query),
    }),
  });

  routes.route({
    ...s.getItem,
    async handler(request) {
      const { itemId } = request.params;
      const [item] = (await (await itemsOf(request)).get([itemId])).items;
      if (!item) throw new CoreError("error.item.not_found", 404, { itemId });
      return item;
    },
  });

  routes.route({
    ...s.updateItem,
    ...trustedOrigin,
    handler: async (request) =>
      (await itemsOf(request)).update(request.params.itemId, request.body),
  });

  routes.route({
    ...s.getItemLineage,
    handler: async (request) =>
      (await itemsOf(request)).lineage(request.params.itemId),
  });

  routes.route({
    ...s.listItemHistory,
    async handler(request) {
      const { cursor, limit } = request.query;
      return (await adminOf(request)).history(
        request.params.itemId,
        cursor,
        limit,
      );
    },
  });

  routes.route({
    ...s.trashItem,
    ...trustedOrigin,
    handler: async (request) =>
      (await adminOf(request)).trash(request.params.itemId),
  });

  routes.route({
    ...s.restoreItem,
    ...trustedOrigin,
    handler: async (request) =>
      (await adminOf(request)).restore(request.params.itemId),
  });

  routes.route({
    ...s.moveItem,
    ...trustedOrigin,
    handler: async (request) =>
      (await adminOf(request)).move(
        request.params.itemId,
        request.body.workspaceId,
      ),
  });

  routes.route({
    ...s.deleteItem,
    ...trustedOrigin,
    async handler(request, reply) {
      await (await adminOf(request)).remove(request.params.itemId);
      return reply.status(204).send();
    },
  });

  const p = programmeRoutes;

  routes.route({
    ...p.listProgrammes,
    handler: async (request) => ({
      programmes: await (await catalogOf(request)).listProgrammes(),
    }),
  });

  routes.route({
    ...p.createProgramme,
    ...trustedOrigin,
    async handler(request, reply) {
      const programme = await (
        await catalogOf(request)
      ).createProgramme(request.body);
      return reply.status(201).send(programme);
    },
  });

  routes.route({
    ...p.getProgramme,
    handler: async (request) =>
      (await catalogOf(request)).getProgramme(request.params.programmeId),
  });

  routes.route({
    ...p.updateProgramme,
    ...trustedOrigin,
    handler: async (request) =>
      (await catalogOf(request)).updateProgramme(
        request.params.programmeId,
        request.body,
      ),
  });

  routes.route({
    ...p.listProgrammeSeasons,
    handler: async (request) => ({
      seasons: await (
        await catalogOf(request)
      ).listSeasons(request.params.programmeId),
    }),
  });

  routes.route({
    ...p.listSeasonItems,
    async handler(request) {
      const { season, cursor, limit } = request.query;
      return (await catalogOf(request)).listSeasonItems(
        request.params.programmeId,
        season ?? null,
        cursor,
        limit,
      );
    },
  });

  routes.route({
    ...p.getNextEpisode,
    handler: async (request) =>
      (await catalogOf(request)).nextEpisode(
        request.params.programmeId,
        request.query.season ?? null,
      ),
  });

  for (const [list, defs, param] of [
    ["types", itemTypeRoutes, "typeId"],
    ["kinds", linkKindRoutes, "kindId"],
  ] as const) {
    const listOf = async (request: FastifyRequest) =>
      (await catalogOf(request))[list];

    routes.route({
      ...defs.list,
      handler: async (request) => ({
        entries: await (await listOf(request)).list(),
      }),
    });

    routes.route({
      ...defs.add,
      ...trustedOrigin,
      async handler(request, reply) {
        const entry = await (await listOf(request)).add(request.body.name);
        return reply.status(201).send(entry);
      },
    });

    routes.route({
      ...defs.update,
      ...trustedOrigin,
      handler: async (request) =>
        (await listOf(request)).update(
          (request.params as Record<string, string>)[param] ?? "",
          request.body,
        ),
    });

    routes.route({
      ...defs.reorder,
      ...trustedOrigin,
      handler: async (request) => ({
        entries: await (await listOf(request)).reorder(request.body.ids),
      }),
    });
  }
}
