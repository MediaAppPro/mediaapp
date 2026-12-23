// The web app's error reporting (#140), through the real SDK in a real
// browser: the app is served by Vite's development server and opened in the
// Chrome installed on the machine, as in the layout test. The API and
// Sentry's ingest endpoint are answered by the test, so what the SDK sends
// is read exactly as it would leave the browser.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FILTERED } from "@mediaapp/shared";
import {
  type Browser,
  type Page,
  type Request,
  type Route,
  chromium,
} from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import { dataCollectionFor } from "./data-collection.ts";
import { EARLY_ERRORS_KEPT } from "./error-forwarder.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const en = JSON.parse(
  readFileSync(new URL("./messages/en.json", import.meta.url), "utf8"),
) as Record<string, string>;
const text = (key: string): string => en[key] ?? key;

const SETTINGS = {
  dsn: "https://public@sentry.invalid/1",
  environment: "probe",
  release: "mediaapp@0.0.0-probe",
  sendPii: false,
  tracesSampleRate: 0,
};
const USER_ID = "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c12";
/** Values that must leave the browser in no envelope. */
const SECRETS = {
  query: "probe-query-secret",
  fragment: "probe-fragment-secret",
  console: "probe-console-secret",
};

interface Item {
  header: { type: string };
  payload: Record<string, unknown>;
}

/** What Sentry received: each envelope's items. */
interface Received {
  envelopes: string[];
  items: Item[];
  events(): Record<string, unknown>[];
}

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-error-reporting`,
    server: { port: 5198, strictPort: false, forwardConsole: false },
    // The SDK's chunk is found before the page is served, so the server does
    // not reload the page halfway to add it.
    optimizeDeps: { entries: ["index.html"], include: ["@sentry/react"] },
  });
  await server.listen();
  address = server.resolvedUrls?.local[0] ?? "";
  browser = await chromium.launch({ channel: "chrome", headless: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const json = (route: Route, status: number, body: unknown, id?: string) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: id ? { "x-request-id": id } : {},
    body: JSON.stringify(body),
  });

/** Answers Sentry's ingest endpoint and keeps what it receives. */
async function receive(page: Page): Promise<Received> {
  const received: Received = {
    envelopes: [],
    items: [],
    events: () =>
      received.items
        .filter((item) => item.header.type === "event")
        .map((item) => item.payload),
  };
  await page.route("https://sentry.invalid/**", async (route) => {
    const body = route.request().postData() ?? "";
    received.envelopes.push(body);
    const lines = body.split("\n").filter(Boolean);
    for (let index = 1; index + 1 < lines.length; index += 2) {
      received.items.push({
        header: JSON.parse(lines[index] ?? "{}") as Item["header"],
        payload: JSON.parse(lines[index + 1] ?? "{}") as Item["payload"],
      });
    }
    await route.fulfill({ status: 200, body: "{}" });
  });
  return received;
}

async function until(check: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 20_000) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const sdkReady = (page: Page) =>
  page.waitForFunction(() => "__sentry_original__" in window.fetch);

/** Throws on the page, where nothing catches it. */
const throwOnPage = (page: Page, message: string) =>
  page.evaluate((text) => {
    setTimeout(() => {
      throw new Error(text);
    });
  }, message);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The paths in `resolved` that `ours` does not set. */
function unsetPaths(
  resolved: Record<string, unknown>,
  ours: Record<string, unknown>,
  prefix = "",
): string[] {
  return Object.entries(resolved).flatMap(([key, value]) => {
    if (!(key in ours)) return [`${prefix}${key}`];
    const own = ours[key];
    return isObject(value) && isObject(own)
      ? unsetPaths(value, own, `${prefix}${key}.`)
      : [];
  });
}

/**
 * What the page's SDK resolved, read from its client. The client is the
 * SDK's own and has no public handle outside its chunk.
 */
function readClient(page: Page) {
  return page.evaluate(() => {
    interface Client {
      getDataCollectionOptions(): Record<string, unknown>;
      getOptions(): { integrations: { name: string }[] };
    }
    const carrier = (
      window as unknown as {
        __SENTRY__?: Record<
          string,
          { defaultCurrentScope?: { getClient(): Client | undefined } }
        >;
      }
    ).__SENTRY__;
    const client = carrier?.["11.28.0"]?.defaultCurrentScope?.getClient();
    return {
      resolved: client?.getDataCollectionOptions() ?? {},
      integrations: client?.getOptions().integrations.map((i) => i.name),
    };
  });
}

function expectNoSecret(received: Received): void {
  const sent = received.envelopes.join("\n");
  for (const secret of Object.values(SECRETS)) {
    expect(sent).not.toContain(secret);
  }
}

describe("error reporting in the browser", () => {
  it("keeps the errors from before the SDK, tags the API's request id and scrubs the page's URL", async () => {
    const page = await browser.newPage();
    try {
      const received = await receive(page);
      let answerSettings: () => void = () => undefined;
      const settingsAsked = new Promise<void>((resolve) => {
        answerSettings = resolve;
      });
      await page.route("**/api/error-reporting", async (route) => {
        await settingsAsked;
        await json(route, 200, SETTINGS);
      });
      // The session cannot be read: the app shows that it failed to load
      // and reports why, before the SDK is there.
      await page.route("**/api/auth/get-session", (route) =>
        json(route, 500, { code: "error.internal", params: {} }, "req-42"),
      );
      await page.route("**/api/organizations/current/bootstrap", (route) =>
        json(route, 401, { code: "error.auth.unauthenticated", params: {} }),
      );

      await page.goto(`${address}?token=${SECRETS.query}#${SECRETS.fragment}`);
      await page.getByRole("button", { name: text("app.retry") }).waitFor();
      // More errors than are kept, still before the SDK.
      for (let index = 0; index < EARLY_ERRORS_KEPT + 5; index++) {
        await throwOnPage(page, `early error ${String(index)}`);
      }
      await page.waitForTimeout(200);
      answerSettings();
      await sdkReady(page);
      await until(
        () => received.events().length >= EARLY_ERRORS_KEPT,
        "the kept errors",
      );
      await page.waitForTimeout(500);

      const events = received.events();
      expect(events).toHaveLength(EARLY_ERRORS_KEPT);
      const loadFailure = events.find(
        (event) => (event["tags"] as Record<string, string>)["request_id"],
      );
      expect(loadFailure?.["tags"]).toEqual({ request_id: "req-42" });
      expect(
        (loadFailure?.["exception"] as { values: { type: string }[] }).values[0]
          ?.type,
      ).toBe("ApiError");
      for (const event of events) {
        expect(event["release"]).toBe(SETTINGS.release);
        expect(event["environment"]).toBe(SETTINGS.environment);
        expect((event["request"] as { url: string }).url).toBe(address);
      }
      expectNoSecret(received);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("sends the trace headers to the API, tags the user and scrubs the console", async () => {
    const page = await browser.newPage();
    try {
      const received = await receive(page);
      const signOut: Request[] = [];
      await page.route("**/api/error-reporting", (route) =>
        json(route, 200, SETTINGS),
      );
      // Signed in, in no organization yet.
      await page.route("**/api/auth/get-session", (route) =>
        json(route, 200, {
          user: {
            id: USER_ID,
            name: "Probe",
            email: "probe@example.com",
            locale: null,
            colorScheme: null,
          },
        }),
      );
      await page.route("**/api/organizations/current/bootstrap", (route) =>
        json(route, 409, {
          code: "error.organization.not_selected",
          params: {},
        }),
      );
      await page.route("**/api/organizations", (route) => json(route, 200, []));
      await page.route("**/api/auth/sign-out", async (route) => {
        signOut.push(route.request());
        await json(route, 200, { success: true });
      });

      await page.goto(address);
      const button = page.getByRole("button", { name: text("app.sign_out") });
      await button.waitFor();
      await sdkReady(page);

      // Every category the SDK resolves is one we set, and only the
      // integrations we list run.
      const { resolved, integrations } = await readClient(page);
      expect(Object.keys(resolved).length).toBeGreaterThan(0);
      expect(
        unsetPaths(resolved, { ...dataCollectionFor({ sendPii: false }) }),
      ).toEqual([]);
      expect(resolved).toMatchObject({ userInfo: false, cookies: false });
      expect(integrations).toEqual([
        "EventFilters",
        "FunctionToString",
        "BrowserApiErrors",
        "Breadcrumbs",
        "Console",
        "GlobalHandlers",
        "LinkedErrors",
        "Dedupe",
        "HttpContext",
        "FetchTracing",
      ]);
      await page.evaluate((secret) => {
        console.log(`password: ${secret}`);
      }, SECRETS.console);
      await throwOnPage(page, "after sign-in");
      await until(() => received.events().length === 1, "the event");

      const [event] = received.events();
      expect(event?.["tags"]).toEqual({ user_id: USER_ID });
      expect(event?.["user"]).toBeUndefined();
      const breadcrumbs = event?.["breadcrumbs"] as {
        category: string;
        message?: string;
      }[];
      expect(
        breadcrumbs.some(
          (crumb) =>
            crumb.category === "console" &&
            crumb.message === `password: ${FILTERED}`,
        ),
      ).toBe(true);
      expectNoSecret(received);

      await button.click();
      await until(() => signOut.length === 1, "the sign-out request");
      const headers = await signOut[0]?.allHeaders();
      const trace = /^([0-9a-f]{32})-[0-9a-f]{16}(-[01])?$/.exec(
        headers?.["sentry-trace"] ?? "",
      );
      expect(trace).not.toBeNull();
      expect(headers?.["baggage"]).toContain("sentry-public_key=public");
      expect(headers?.["baggage"]).toContain(`sentry-trace_id=${trace?.[1]}`);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("does not report a 503 the API may answer for a service not set up", async () => {
    const page = await browser.newPage();
    try {
      const received = await receive(page);
      await page.route("**/api/error-reporting", (route) =>
        json(route, 200, SETTINGS),
      );
      await page.route("**/api/auth/get-session", (route) =>
        json(
          route,
          503,
          { code: "error.service.unavailable", params: {} },
          "req-503",
        ),
      );
      await page.route("**/api/organizations/current/bootstrap", (route) =>
        json(route, 401, { code: "error.auth.unauthenticated", params: {} }),
      );
      await page.goto(address);
      await page.getByRole("button", { name: text("app.retry") }).waitFor();
      await sdkReady(page);
      // A marker: once it has arrived, anything sent before it has too.
      await throwOnPage(page, "marker");
      await until(() => received.events().length >= 1, "the marker");
      await page.waitForTimeout(300);
      expect(
        received
          .events()
          .map(
            (event) =>
              (event["exception"] as { values: { value: string }[] }).values[0]
                ?.value,
          ),
      ).toEqual(["marker"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("sends no client report about a dropped event", async () => {
    const page = await browser.newPage();
    try {
      const received = await receive(page);
      await page.route("**/api/error-reporting", (route) =>
        json(route, 200, SETTINGS),
      );
      // Not reported, so the SDK counts it as dropped.
      await page.route("**/api/auth/get-session", (route) =>
        json(route, 503, { code: "error.service.unavailable", params: {} }),
      );
      await page.route("**/api/organizations/current/bootstrap", (route) =>
        json(route, 401, { code: "error.auth.unauthenticated", params: {} }),
      );
      await page.goto(address);
      await page.getByRole("button", { name: text("app.retry") }).waitFor();
      await sdkReady(page);
      // The SDK sends its counts when the page is hidden, and with an event.
      const hide = () =>
        page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
      await page.waitForTimeout(300);
      await hide();
      await throwOnPage(page, "marker");
      await until(() => received.events().length === 1, "the marker");
      await hide();
      await page.waitForTimeout(300);
      expect(received.items.map((item) => item.header.type)).toEqual(["event"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("loads no Sentry code and sends nothing without a web DSN", async () => {
    const page = await browser.newPage();
    try {
      const asked: string[] = [];
      page.on("request", (request) => asked.push(request.url()));
      await page.route("**/api/error-reporting", (route) =>
        json(route, 200, null),
      );
      await page.route("**/api/auth/get-session", (route) =>
        json(route, 200, null),
      );
      await page.route("**/api/organizations/current/bootstrap", (route) =>
        json(route, 401, { code: "error.auth.unauthenticated", params: {} }),
      );
      await page.route("**/api/setup", (route) =>
        json(route, 200, { open: false }),
      );
      await page.goto(address);
      await page.locator("form").first().waitFor();
      await throwOnPage(page, "no DSN");
      await page.waitForTimeout(500);
      expect(
        // The SDK's chunk (`src/error-reporting.ts` while developing), the
        // SDK itself, and Sentry's ingest endpoint.
        asked.filter((url) =>
          /\/src\/error-reporting\.ts|@sentry|sentry\.invalid/i.test(url),
        ),
      ).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
