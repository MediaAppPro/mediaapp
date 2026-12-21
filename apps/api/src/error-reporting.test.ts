import {
  CoreError,
  type ErrorReporter,
  readErrorReportingConfig,
} from "@mediaapp/core/host";
import { buildApp } from "./app.ts";
import { browserErrorReportingOf, readRelease } from "./error-reporting.ts";

describe("error reporting in the API", () => {
  const reporter = {
    capture: vi.fn<ErrorReporter["capture"]>(),
    redact: vi.fn<ErrorReporter["redact"]>(),
    flush: vi.fn<ErrorReporter["flush"]>(() => Promise.resolve(true)),
  };
  const app = buildApp({ logger: false }, [], undefined, { reporter });
  app.get("/fails/:id", () => {
    throw new Error("boom");
  });
  app.get("/core-500", () => {
    throw new CoreError("error.internal", 500);
  });
  app.get("/core-404", () => {
    throw new CoreError("error.asset.not_found", 404);
  });
  app.get("/valkey-down", () => {
    throw new CoreError(
      "error.service.unavailable",
      503,
      {},
      {
        cause: new Error("connect ECONNREFUSED"),
      },
    );
  });
  app.get("/not-configured", () => {
    throw new CoreError(
      "error.service.unavailable",
      503,
      {},
      {
        report: false,
      },
    );
  });

  beforeEach(() => {
    reporter.capture.mockClear();
  });
  afterAll(() => app.close());

  it("reports an unexpected error with the route and request id", async () => {
    const response = await app.inject({
      url: "/fails/42?token=abc",
      headers: { "sentry-trace": `${"a".repeat(32)}-${"b".repeat(16)}-0` },
    });
    expect(response.statusCode).toBe(500);
    expect(reporter.capture).toHaveBeenCalledTimes(1);
    const [error, context] = reporter.capture.mock.calls[0] ?? [];
    expect((error as Error).message).toBe("boom");
    expect(context).toEqual({
      tags: { request_id: response.headers["x-request-id"] },
      trace: { sentryTrace: `${"a".repeat(32)}-${"b".repeat(16)}-0` },
      request: { method: "GET", url: "/fails/:id" },
    });
  });

  it("reports a CoreError only with a 5xx status", async () => {
    expect((await app.inject({ url: "/core-404" })).statusCode).toBe(404);
    expect(reporter.capture).not.toHaveBeenCalled();
    expect((await app.inject({ url: "/core-500" })).statusCode).toBe(500);
    expect(reporter.capture).toHaveBeenCalledTimes(1);
  });

  it("reports a 503 that means something is broken, with its cause", async () => {
    expect((await app.inject({ url: "/valkey-down" })).statusCode).toBe(503);
    expect(reporter.capture).toHaveBeenCalledTimes(1);
    const [error] = reporter.capture.mock.calls[0] ?? [];
    expect(((error as Error).cause as Error).message).toBe(
      "connect ECONNREFUSED",
    );
  });

  it("does not report a 503 that means not configured", async () => {
    const response = await app.inject({ url: "/not-configured" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      code: "error.service.unavailable",
      params: {},
    });
    expect(reporter.capture).not.toHaveBeenCalled();
  });

  it("reads the release from the root package.json", () => {
    expect(readRelease()).toMatch(/^mediaapp@\d+\.\d+\.\d+/);
  });
});

describe("error reporting for the web app", () => {
  const WEB_DSN = "https://webkey@o1.ingest.sentry.io/2";
  const config = readErrorReportingConfig({
    SENTRY_DSN: "https://serverkey@o1.ingest.sentry.io/1",
    SENTRY_WEB_DSN: WEB_DSN,
    SENTRY_ENVIRONMENT: "staging",
    SENTRY_TRACES_SAMPLE_RATE: "0.25",
  });

  it("tells the browser its own DSN and the API's release, never the server's DSN", () => {
    const settings = browserErrorReportingOf(config, "mediaapp@1.2.3");
    expect(settings).toEqual({
      dsn: WEB_DSN,
      environment: "staging",
      release: "mediaapp@1.2.3",
      sendPii: false,
      tracesSampleRate: 0.25,
    });
    expect(JSON.stringify(settings)).not.toContain("serverkey");
  });

  it("answers null, and sends no request id, without SENTRY_WEB_DSN", async () => {
    const app = buildApp({ logger: false }, []);
    const response = await app.inject({ url: "/api/error-reporting" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toBeNull();
    expect(response.headers["x-request-id"]).toBeUndefined();
    await app.close();
  });

  it("answers the settings without a session, and sends each request's id", async () => {
    const browser = browserErrorReportingOf(config, "mediaapp@1.2.3");
    const app = buildApp({ logger: false }, [], undefined, { browser });
    const first = await app.inject({ url: "/api/error-reporting" });
    const second = await app.inject({ url: "/health" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(browser);
    const ids = [first, second].map((r) => r.headers["x-request-id"]);
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    }
    expect(ids[0]).not.toBe(ids[1]);
    await app.close();
  });
});
