// The Sentry reporter, through the real SDK. The probe runs in a child
// process on the same runtime as this test, because `Sentry.init` changes
// the process for good.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { FILTERED } from "@mediaapp/shared";

interface ProbeResult {
  resolved: Record<string, unknown>;
  ours: Record<string, unknown>;
  integrations: string[];
  traceId: string;
  events: Record<string, unknown>[];
  envelopes: Envelope[];
}

interface Envelope {
  header: { trace?: { public_key?: string; trace_id?: string } };
  items: { header: { type: string }; payload: unknown }[];
}

const probe = fileURLToPath(new URL("./sentry-probe.ts", import.meta.url));

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The paths in `resolved` that `ours` does not set. Where ours has a leaf
 * (`false`, a list, a number), the SDK's expanded form of it is ours too.
 */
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

describe("the Sentry reporter", () => {
  let result: ProbeResult;

  beforeAll(async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [probe]);
    result = JSON.parse(stdout) as ProbeResult;
  }, 30_000);

  it("sets every dataCollection key the SDK resolves", () => {
    expect(Object.keys(result.resolved).length).toBeGreaterThan(0);
    expect(unsetPaths(result.resolved, result.ours)).toEqual([]);
  });

  it("collects nothing beyond the user's id and the stack", () => {
    expect(result.resolved).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });

  it("runs only the integrations it lists", () => {
    expect(result.integrations).toEqual([
      "EventFilters",
      "FunctionToString",
      "LinkedErrors",
      "Dedupe",
      "OnUncaughtException",
      "OnUnhandledRejection",
      "ContextLines",
      "Context",
      "Http",
      "NodeFetch",
      "Fastify",
      // Only with SENTRY_LOGS, which the probe sets.
      "Pino",
      // Added by the SDK itself: v11 streams spans by default.
      "SpanStreaming",
    ]);
  });

  it("keeps the stack, trace, tags, release and environment of a real event", () => {
    expect(result.events).toHaveLength(1);
    const event = result.events[0] ?? {};
    const exception = (
      event["exception"] as {
        values: {
          type: string;
          value: string;
          stacktrace: { frames: { function?: string }[] };
        }[];
      }
    ).values[0];
    expect(exception?.type).toBe("Error");
    expect(
      exception?.stacktrace.frames.some((f) => f.function === "failingStep"),
    ).toBe(true);
    expect(
      (event["contexts"] as { trace: { trace_id: string } }).trace.trace_id,
    ).toBe(result.traceId);
    expect(event["tags"]).toEqual({
      user_id: "user-1",
      org_id: "org-1",
      request_id: "req-1",
    });
    expect(event["release"]).toBe("mediaapp@0.0.0-probe");
    expect(event["environment"]).toBe("probe");
    // The scrubber keeps only allow-listed headers; none were given here.
    expect(event["request"]).toEqual({
      method: "POST",
      url: "/api/items/:id",
      headers: {},
    });
  });

  it("removes the secret but keeps the sentence around it", () => {
    const text = JSON.stringify(result.events);
    expect(text).not.toContain("probe-database-password-71c2");
    const value = (
      result.events[0]?.["exception"] as { values: { value: string }[] }
    ).values[0]?.value;
    expect(value).toBe(
      `connect failed for postgres://${FILTERED}@db/app; the token expired`,
    );
  });

  describe("the envelopes", () => {
    const envelopeOf = (type: string): Envelope => {
      const found = result.envelopes.filter(
        (envelope) => envelope.items[0]?.header.type === type,
      );
      expect(found).toHaveLength(1);
      return found[0] as Envelope;
    };

    it("keep the DSN's public key in the trace header of an event", () => {
      const { trace } = envelopeOf("event").header;
      expect(trace?.public_key).toBe("public");
      expect(trace?.trace_id).toBe(result.traceId);
    });

    it("keep the DSN's public key in the trace header of a span", () => {
      expect(envelopeOf("span").header.trace?.public_key).toBe("public");
    });

    it("keep the header of a log record", () => {
      expect(envelopeOf("log").header).toEqual({
        sdk: { name: "sentry.javascript.node", version: "11.28.0" },
      });
    });

    it("filter nothing of the SDK's own in a span or a log record", () => {
      for (const type of ["span", "log"]) {
        expect(JSON.stringify(envelopeOf(type))).not.toContain(FILTERED);
      }
    });
  });

  it("sends no breadcrumbs and no user", () => {
    const event = result.events[0] ?? {};
    expect(event["breadcrumbs"] ?? []).toEqual([]);
    expect(event["user"]).toBeUndefined();
  });
});
