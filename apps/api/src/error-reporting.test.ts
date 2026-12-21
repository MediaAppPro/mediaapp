import { CoreError, type ErrorReporter } from "@mediaapp/core/host";
import { buildApp } from "./app.ts";
import { readRelease } from "./error-reporting.ts";

describe("error reporting in the API", () => {
  const reporter = {
    capture: vi.fn<ErrorReporter["capture"]>(),
    redact: vi.fn<ErrorReporter["redact"]>(),
    flush: vi.fn<ErrorReporter["flush"]>(() => Promise.resolve(true)),
  };
  const app = buildApp({ logger: false }, [], undefined, reporter);
  app.get("/fails/:id", () => {
    throw new Error("boom");
  });
  app.get("/core-500", () => {
    throw new CoreError("error.internal", 500);
  });
  app.get("/core-404", () => {
    throw new CoreError("error.asset.not_found", 404);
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
      tags: { request_id: expect.stringMatching(/^req-/) as unknown },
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

  it("reads the release from the root package.json", () => {
    expect(readRelease()).toMatch(/^mediaapp@\d+\.\d+\.\d+/);
  });
});
