// What the browser SDK may collect (#140), each category set explicitly, as
// on the server. Apart from `error-reporting.ts` so that a test can compare
// it with what the SDK resolved, without loading the SDK.
import type { BrowserErrorReporting } from "@mediaapp/shared";
import type { BrowserOptions } from "@sentry/react";

/** The request headers that may be sent; the scrubber keeps the same list. */
const REQUEST_HEADERS = [
  "user-agent",
  "accept-language",
  "content-type",
  "content-length",
];

/** Every category the SDK collects, each set explicitly. */
export function dataCollectionFor(
  settings: Pick<BrowserErrorReporting, "sendPii">,
): NonNullable<BrowserOptions["dataCollection"]> {
  return {
    userInfo: settings.sendPii,
    cookies: false,
    httpHeaders: { request: { allow: REQUEST_HEADERS }, response: false },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 5,
  };
}
