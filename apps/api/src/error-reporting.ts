// What the API reports with an unexpected error (#140). Each request carries
// its own tags and its own trace headers, and the error handler reports with
// exactly those. Nothing depends on async context surviving body parsing or
// on the runtime publishing Node's HTTP diagnostics channels (Bun 1.4 does
// not), so tags and traces never cross between requests, on Bun or Node.js.
import { readFileSync } from "node:fs";
import type { CaptureContext } from "@mediaapp/core/host";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * `mediaapp@<version>`, the `version` of the root `package.json`, read once
 * at startup. The web app's settings route hands the browser the same value.
 */
export function readRelease(
  packageJson: URL = new URL("../../../package.json", import.meta.url),
): string {
  const { version } = JSON.parse(readFileSync(packageJson, "utf8")) as {
    version?: unknown;
  };
  if (typeof version !== "string" || version === "") {
    throw new Error(`${packageJson.pathname} has no version`);
  }
  return `mediaapp@${version}`;
}

declare module "fastify" {
  interface FastifyRequest {
    /** The tags reported with this request's errors; see `tagRequest`. */
    errorTags: Record<string, string>;
  }
}

/**
 * Gives every request its own tags, starting with its request id. Only
 * registered when errors are reported, so an install without a DSN runs no
 * extra hook.
 */
export function registerErrorTags(app: FastifyInstance): void {
  app.decorateRequest("errorTags", null as unknown as Record<string, string>);
  app.addHook("onRequest", (request, _reply, done) => {
    request.errorTags = { request_id: request.id };
    done();
  });
}

/**
 * Adds tags to this request's errors, such as `user_id` once the session is
 * known and `org_id` once the membership is checked.
 */
export function tagRequest(
  request: FastifyRequest,
  tags: Record<string, string>,
): void {
  // Requests that never passed `onRequest`, such as in unit tests of a
  // route's helpers, have no tags to add to.
  if (request.errorTags) Object.assign(request.errorTags, tags);
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" && value.length <= 8192 ? value : undefined;
}

/** What is reported with an error from this request. */
export function captureContextOf(request: FastifyRequest): CaptureContext {
  const sentryTrace = header(request, "sentry-trace");
  const baggage = header(request, "baggage");
  return {
    tags: { ...(request.errorTags ?? { request_id: request.id }) },
    ...(sentryTrace
      ? { trace: { sentryTrace, ...(baggage ? { baggage } : {}) } }
      : {}),
    // The route's pattern, never the URL: no ids, tokens or query string.
    request: {
      method: request.method,
      url: request.routeOptions.url ?? "(no route)",
    },
  };
}
