import {
  CoreError,
  type ModuleManifest,
  type ModuleRegistry,
  createModuleRegistry,
} from "@mediaapp/core";
import Fastify, { type FastifyServerOptions } from "fastify";
import { type AuthServices, registerAuth } from "./auth.ts";
import { installed } from "./modules.ts";

declare module "fastify" {
  interface FastifyInstance {
    modules: ModuleRegistry;
  }
}

/**
 * Builds the API. Checking the installed modules comes first, so a build
 * whose modules cannot run together never starts serving. Without `services`
 * only the routes that need no database are registered.
 */
export function buildApp(
  options: FastifyServerOptions = {},
  modules: readonly ModuleManifest[] = installed,
  services?: AuthServices,
) {
  const registry = createModuleRegistry(modules);
  const app = Fastify(options);
  app.decorate("modules", registry);

  // Responses carry codes, never text; the frontend translates them.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CoreError) {
      return reply.status(error.status).send(error.toJSON());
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

  if (services) registerAuth(app, services);

  return app;
}
