// The web app's Sentry reporter (#140). The only file that imports
// `@sentry/react`: `main.tsx` loads it with a dynamic `import()`, and only
// when the server hands out a web DSN, so Vite puts it and the SDK in a
// chunk of their own that an install without one never downloads.
//
// As on the server, nothing is left to the SDK's defaults: every
// `dataCollection` key is set, the integrations are listed, and every
// event, breadcrumb and log record goes through the scrubber from `shared`.
import { type BrowserErrorReporting, createScrubber } from "@mediaapp/shared";
import * as Sentry from "@sentry/react";
import { ApiError, UNAVAILABLE, UNEXPECTED } from "./api.ts";
import { dataCollectionFor } from "./data-collection.ts";
import type { ErrorIds, ErrorSink } from "./error-forwarder.ts";

/** Requests that get the `sentry-trace` and `baggage` headers: the API's. */
const TRACE_TARGETS = [/^\/api\//];

/**
 * The integrations, listed instead of taken from the defaults, so an upgrade
 * cannot add one. Left out: sessions (release health), the culture context,
 * and AI conversation ids. `httpClientIntegration` is never added: it sends
 * the cookies of failed requests.
 */
function integrations() {
  return [
    Sentry.eventFiltersIntegration(),
    Sentry.functionToStringIntegration(),
    Sentry.browserApiErrorsIntegration(),
    // Clicks, navigation, fetch and console: each goes through the
    // scrubber, which removes a URL's query and fragment.
    Sentry.breadcrumbsIntegration(),
    Sentry.consoleIntegration(),
    Sentry.globalHandlersIntegration(),
    Sentry.linkedErrorsIntegration(),
    Sentry.dedupeIntegration(),
    // The page's URL and the user agent.
    Sentry.httpContextIntegration(),
    // Adds `sentry-trace` and `baggage` to the API's requests, also with a
    // sample rate of 0, so the API's event of the same request carries the
    // same trace id.
    Sentry.fetchTracingIntegration(),
  ];
}

/**
 * Whether an error is one the app expects, and so is not reported:
 *
 * - a refusal with a code the page translates (a 4xx), or no connection;
 * - `error.service.unavailable`: a 503 that may mean "not configured" (no
 *   search provider), which must not send an event per request. When it
 *   means something is broken, the API reports it itself, with the request
 *   id; a proxy's 502 to 504 reads the same.
 *
 * Other answers the API could not give (a 5xx) and answers that do not
 * match the route's schema are reported.
 */
function isExpected(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === UNAVAILABLE) return true;
  return error.status < 500 && error.code !== UNEXPECTED;
}

export interface StartOptions {
  /** Replaces the network transport, for tests. */
  transport?: Sentry.BrowserOptions["transport"];
}

/** Starts the SDK and returns what the forwarder passes errors to. */
export function startErrorReporting(
  settings: BrowserErrorReporting,
  options: StartOptions = {},
): ErrorSink {
  const scrubber = createScrubber({ sendPii: settings.sendPii });
  let idTags: Record<string, string> = {};

  Sentry.init({
    dsn: settings.dsn,
    environment: settings.environment,
    release: settings.release,
    dataCollection: dataCollectionFor(settings),
    defaultIntegrations: false,
    integrations: integrations(),
    tracePropagationTargets: TRACE_TARGETS,
    tracesSampleRate: settings.tracesSampleRate,
    // No counts of dropped events: they are sent past the scrubber.
    sendClientReports: false,
    beforeSend(event, hint) {
      const error = hint.originalException;
      if (isExpected(error)) return null;
      const tags: Record<string, string> = { ...idTags };
      // The API's id for the request, which its own event is tagged with.
      if (error instanceof ApiError && error.requestId) {
        tags["request_id"] = error.requestId;
      }
      return scrubber.event({ ...event, tags: { ...event.tags, ...tags } });
    },
    beforeSendSpan: (span) => scrubber.log(span),
    beforeBreadcrumb: (breadcrumb) => scrubber.breadcrumb(breadcrumb),
    // The browser sends no log records (step 3 is the server's pino).
    beforeSendLog: () => null,
    ...(options.transport ? { transport: options.transport } : {}),
  });

  const handler = Sentry.reactErrorHandler();
  return {
    root: (_kind, error, info) => {
      handler(error, { componentStack: info.componentStack ?? null });
    },
    report: (error) => {
      Sentry.captureException(error);
    },
    identify: (ids: ErrorIds) => {
      idTags = {
        ...(ids.userId ? { user_id: ids.userId } : {}),
        ...(ids.orgId ? { org_id: ids.orgId } : {}),
      };
    },
  };
}
