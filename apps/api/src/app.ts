import {
  CoreError,
  type ModuleManifest,
  type ModuleRegistry,
  createModuleRegistry,
} from "@mediaapp/core";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "@fastify/type-provider-zod";
import {
  type RequestPart,
  type SchemaIssue,
  toValidationIssues,
} from "@mediaapp/shared";
import Fastify, {
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { type AuthServices, createAccess, registerAuth } from "./auth.ts";
import { mountModuleRoutes } from "./module-routes.ts";
import { installed } from "./modules.ts";

declare module "fastify" {
  interface FastifyInstance {
    modules: ModuleRegistry;
  }
}

const PARTS: Record<string, RequestPart> = {
  body: "body",
  querystring: "query",
  params: "params",
};

/**
 * Turns a failed Zod validation into the `issues` of `error.request.invalid`.
 * Fastify hands over each Zod issue with its code as `keyword`, its path as
 * `instancePath` and the rest under `params`.
 */
function requestIssues(
  request: FastifyRequest,
  context: string | undefined,
  validation: readonly {
    keyword: string;
    instancePath: string;
    params: Record<string, unknown>;
  }[],
) {
  const part = PARTS[context ?? ""] ?? "body";
  const data =
    part === "query"
      ? request.query
      : part === "params"
        ? request.params
        : request.body;
  const issues = validation.map(
    ({ keyword, instancePath, params }): SchemaIssue => ({
      ...params,
      code: keyword,
      path: instancePath.split("/").filter(Boolean),
    }),
  );
  return toValidationIssues(part, issues, data);
}

/**
 * Builds the API. Checking the installed modules comes first, so a build
 * whose modules cannot run together never starts serving. Without `services`
 * only the routes that need no database are registered, and module routes
 * are not mounted.
 */
export function buildApp(
  options: FastifyServerOptions = {},
  modules: readonly ModuleManifest[] = installed,
  services?: AuthServices,
) {
  const registry = createModuleRegistry(modules);
  const app = Fastify(options);
  app.decorate("modules", registry);

  // Every route schema is a Zod schema from packages/shared.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Responses carry codes, never text; the frontend translates them.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CoreError) {
      return reply.status(error.status).send(error.toJSON());
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        code: "error.request.invalid",
        params: {
          issues: requestIssues(
            request,
            error.validationContext,
            error.validation,
          ),
        },
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply
        .status(status)
        .send({ code: "error.request.invalid", params: {} });
    }
    request.log.error(error);
    return reply.status(500).send({ code: "error.internal", params: {} });
  });

  app.get("/health", async () => ({ status: "ok" }));

  if (services) {
    registerAuth(app, services);
    mountModuleRoutes(app, registry, services, createAccess(services));
  }

  return app;
}
