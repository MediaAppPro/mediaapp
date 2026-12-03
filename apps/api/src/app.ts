import {
  type ModuleManifest,
  type ModuleRegistry,
  createModuleRegistry,
} from "@mediaapp/core";
import Fastify, { type FastifyServerOptions } from "fastify";
import { installed } from "./modules.ts";

declare module "fastify" {
  interface FastifyInstance {
    modules: ModuleRegistry;
  }
}

/**
 * Builds the API. Checking the installed modules comes first, so a build
 * whose modules cannot run together never starts serving.
 */
export function buildApp(
  options: FastifyServerOptions = {},
  modules: readonly ModuleManifest[] = installed,
) {
  const registry = createModuleRegistry(modules);
  const app = Fastify(options);
  app.decorate("modules", registry);

  app.get("/health", async () => ({ status: "ok" }));

  return app;
}
