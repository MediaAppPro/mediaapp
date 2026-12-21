// What the web app needs to report its errors to Sentry (#140). The server
// reads SENTRY_WEB_DSN at boot and hands the browser these settings at
// runtime, so no DSN is ever built into the bundle. Without a web DSN the
// answer is null and the browser loads no Sentry code.
import * as z from "zod";
import { defineRoutes } from "./routes.ts";

/**
 * The response header that carries the API's id for the request. The API
 * tags its own error event with the same id, so a browser event and the API
 * event of one request can be matched exactly.
 */
export const REQUEST_ID_HEADER = "x-request-id";

export const browserErrorReporting = z.object({
  /** SENTRY_WEB_DSN. A browser DSN is public by design; it has no secret. */
  dsn: z.string().max(2048),
  environment: z.string().max(64),
  /** `mediaapp@<version>`, the same value the API reports with. */
  release: z.string().max(200),
  sendPii: z.boolean(),
  tracesSampleRate: z.number().min(0).max(1),
});

export type BrowserErrorReporting = z.infer<typeof browserErrorReporting>;

export const errorReportingRoutes = defineRoutes({
  /**
   * Public: no session needed, so errors on the sign-in and setup pages are
   * reported too. Null when SENTRY_WEB_DSN is not set.
   */
  getErrorReporting: {
    method: "GET",
    url: "/api/error-reporting",
    schema: {
      response: { 200: browserErrorReporting.nullable() },
    },
  },
});
