import {
  CoreError,
  type ErrorReporter,
  type ModuleManifest,
  type ModuleRegistry,
  createModuleRegistry,
  noopErrorReporter,
} from "@mediaapp/core/host";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "@fastify/type-provider-zod";
import { randomUUID } from "node:crypto";
import {
  type BrowserErrorReporting,
  type RequestPart,
  type SchemaIssue,
  toValidationIssues,
} from "@mediaapp/shared";
import Fastify, {
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { APIError } from "better-auth/api";
import { translateAuthError } from "./auth-errors.ts";
import { type AuthServices, createAccess, registerAuth } from "./auth.ts";
import { registerBootstrap } from "./bootstrap.ts";
import { registerEmail } from "./email.ts";
import {
  captureContextOf,
  registerErrorReportingRoute,
  registerErrorTags,
} from "./error-reporting.ts";
import { registerItems } from "./items.ts";
import { registerModuleAdmin } from "./module-admin.ts";
import { mountModuleRoutes } from "./module-routes.ts";
import { registerNotifications } from "./notifications.ts";
import { registerOrganizationSettings } from "./organization-settings.ts";
import { registerProfile } from "./profile.ts";
import { installed } from "./modules.ts";
import { registerTeams } from "./teams.ts";
import { registerWorkflows } from "./workflows.ts";
import { registerWorkspaceAdmin } from "./workspace-admin.ts";

declare module "fastify" {
  interface FastifyInstance {
    modules: ModuleRegistry;
  }
}

/** Where the API's errors go, and what the browser is told for its own. */
export interface ErrorReporting {
  /** Receives the errors that end in a 5xx answer. The no-op one by default. */
  reporter?: ErrorReporter;
  /** The web app's settings; null (the default) without SENTRY_WEB_DSN. */
  browser?: BrowserErrorReporting | null;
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
 * are not mounted. Errors that end in a 5xx answer go to
 * `reporting.reporter`.
 */
export function buildApp(
  options: FastifyServerOptions = {},
  modules: readonly ModuleManifest[] = installed,
  services?: AuthServices,
  reporting: ErrorReporting = {},
) {
  const registry = createModuleRegistry(modules);
  const errorReporter = reporting.reporter ?? noopErrorReporter;
  const browser = reporting.browser ?? null;
  // Without a DSN on either side, requests are handled as before.
  const reports = errorReporter !== noopErrorReporter || browser !== null;
  const app = Fastify(
    reports ? { genReqId: () => randomUUID(), ...options } : options,
  );
  app.decorate("modules", registry);
  if (reports) registerErrorTags(app);
  registerErrorReportingRoute(app, browser);

  // Every route schema is a Zod schema from packages/shared.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Responses carry codes, never text; the frontend translates them.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CoreError) {
      if (error.report) errorReporter.capture(error, captureContextOf(request));
      return reply.status(error.status).send(error.toJSON());
    }
    // Better Auth errors raised by core's routes, such as a failed sign-in
    // after setup.
    if (error instanceof APIError) {
      const translated = translateAuthError(
        error.statusCode,
        JSON.stringify(error.body ?? null),
        null,
      );
      if (translated.unmapped) {
        request.log.warn(
          // The path without its query, as `auth.ts` logs it.
          {
            betterAuthCode: translated.unmapped,
            path: request.url.split("?")[0],
          },
          "Better Auth error without a mapped code",
        );
      }
      if (translated.status >= 500) {
        errorReporter.capture(error, captureContextOf(request));
      }
      return reply.status(translated.status).send(translated.body);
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
    errorReporter.capture(error, captureContextOf(request));
    return reply.status(500).send({ code: "error.internal", params: {} });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({ code: "error.route.not_found", params: {} }),
  );

  app.get("/health", async () => ({ status: "ok" }));

  if (services) {
    registerAuth(app, services, errorReporter);
    const access = createAccess(services);
    registerProfile(app, services, access);
    registerEmail(app, services, access);
    registerOrganizationSettings(app, services, access);
    registerBootstrap(app, registry, services, access);
    registerModuleAdmin(app, registry, services, access);
    registerItems(app, registry, services, access);
    registerNotifications(app, registry, services, access);
    registerWorkspaceAdmin(app, registry, services, access);
    registerTeams(app, services, access);
    registerWorkflows(app, registry, services, access);
    mountModuleRoutes(app, registry, services, access);
  }

  return app;
}
