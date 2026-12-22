// Request and job scope of reported errors (#140, change 3). The probe runs
// the API and the job runtime with the Sentry reporter in a child process on
// the same runtime as this test, because `Sentry.init` changes the process
// for good.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runtimeName, serviceUrls } from "./services.ts";

interface Sent {
  marker: string;
  route: "body" | "query" | "hook";
  userId: string;
  orgId: string;
  traceId: string | null;
  status: number;
}

interface ProbeEvent {
  exception?: {
    values?: { value?: string; stacktrace?: { frames?: unknown[] } }[];
  };
  tags?: Record<string, string>;
  contexts?: { trace?: { trace_id?: string } };
  request?: { method?: string; url?: string };
  release?: string;
  environment?: string;
}

interface ProbeResult {
  requests: Sent[];
  jobs: { marker: string; orgId: string }[];
  users: { alpha: string; beta: string };
  secrets: string[];
  events: ProbeEvent[];
  itemTypes: string[];
}

const probe = fileURLToPath(new URL("./sentry-probe.ts", import.meta.url));

/** The marker each probe error ends its message with. */
const markerOf = (event: ProbeEvent) =>
  event.exception?.values?.[0]?.value?.split(" ").pop() ?? "";

describe(`Reported errors keep their own scope (${runtimeName()})`, () => {
  let result: ProbeResult;
  const eventsOf = (marker: string) =>
    result.events.filter((event) => markerOf(event) === marker);

  beforeAll(async () => {
    const { databaseUrl, cacheUrl } = serviceUrls();
    const { stdout } = await promisify(execFile)(process.execPath, [probe], {
      env: { ...process.env, DATABASE_URL: databaseUrl, CACHE_URL: cacheUrl },
      maxBuffer: 64 * 1024 * 1024,
    });
    result = JSON.parse(stdout) as ProbeResult;
  }, 120_000);

  it("reports each failed request once, with its own user, organization and request id", () => {
    expect(result.requests.length).toBe(150);
    const requestIds = new Set<string>();
    for (const sent of result.requests) {
      expect(sent.status).toBe(500);
      const events = eventsOf(sent.marker);
      expect(events).toHaveLength(1);
      const tags = events[0]?.tags ?? {};
      expect(tags["user_id"]).toBe(sent.userId);
      expect(tags["org_id"]).toBe(sent.orgId);
      expect(tags["request_id"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      requestIds.add(tags["request_id"] ?? "");
    }
    expect(requestIds.size).toBe(result.requests.length);
    // Both users, both organizations, all three routes.
    expect(new Set(result.requests.map((sent) => sent.userId))).toEqual(
      new Set([result.users.alpha, result.users.beta]),
    );
    expect(new Set(result.requests.map((sent) => sent.route)).size).toBe(3);
  });

  it("continues the caller's trace, and starts a new one without it", () => {
    const traces = new Set<string>();
    for (const sent of result.requests) {
      const traceId = eventsOf(sent.marker)[0]?.contexts?.trace?.trace_id;
      expect(traceId).toMatch(/^[0-9a-f]{32}$/);
      if (sent.traceId) expect(traceId).toBe(sent.traceId);
      traces.add(traceId ?? "");
    }
    expect(traces.size).toBe(result.requests.length);
  });

  it("names the route, never the URL", () => {
    for (const sent of result.requests) {
      expect(eventsOf(sent.marker)[0]?.request).toEqual({
        method: sent.route === "body" ? "POST" : "GET",
        url: `/probe/${sent.route}`,
        headers: {},
      });
    }
  });

  it("reports two jobs running at once with their own organization and trace", () => {
    const traces = new Set<string>();
    expect(result.jobs).toHaveLength(2);
    for (const job of result.jobs) {
      const events = eventsOf(job.marker);
      expect(events).toHaveLength(1);
      expect(events[0]?.tags).toMatchObject({
        queue: "jobs",
        job: "probe.fail",
        module_id: "probe",
        org_id: job.orgId,
        attempt: "1",
        last_attempt: "false",
      });
      expect(events[0]?.tags?.["user_id"]).toBeUndefined();
      traces.add(events[0]?.contexts?.trace?.trace_id ?? "");
    }
    expect(traces.size).toBe(2);
  });

  it("keeps the stack, release and environment", () => {
    for (const event of result.events) {
      expect(
        event.exception?.values?.[0]?.stacktrace?.frames?.length,
      ).toBeGreaterThan(0);
      expect(event.release).toBe("mediaapp@0.0.0-probe");
      expect(event.environment).toBe("probe");
    }
  });

  // Neither passes the scrubber. On Node.js the HTTP server channel would
  // count every request as a session and send the counts on flush (Bun has
  // no such channel), and on both runtimes the SDK would report the event it
  // dropped in a client report.
  it("sends only events: no request-session counts or client reports", () => {
    expect(result.itemTypes).toEqual(["event"]);
  });

  it("sends no body, job data, password or session cookie", () => {
    const text = JSON.stringify(result.events);
    expect(result.secrets.length).toBeGreaterThanOrEqual(5);
    for (const secret of result.secrets) {
      expect(text).not.toContain(secret);
    }
  });
});
