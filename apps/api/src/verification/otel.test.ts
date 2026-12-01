// OpenTelemetry finding: does auto-instrumentation for Fastify and pg produce
// request spans? The probe runs in a child process on the same runtime as
// this test, because instrumentation must start before the modules load.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runtimeName, serviceUrls } from "./services.ts";

interface ProbeSpan {
  name: string;
  scope: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
}

interface ProbeResult {
  status: number;
  spans: ProbeSpan[];
}

const probe = fileURLToPath(new URL("./otel-probe.ts", import.meta.url));

describe(`OpenTelemetry auto-instrumentation (${runtimeName()})`, () => {
  it("produces a request span with the pg query nested under it", async () => {
    const { databaseUrl } = serviceUrls();
    const { stdout } = await promisify(execFile)(process.execPath, [probe], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    const { status, spans } = JSON.parse(stdout) as ProbeResult;
    console.log(
      `OpenTelemetry spans on ${runtimeName()}: ${spans.map((s) => s.name).join(", ")}`,
    );

    const request = spans.find(
      (s) => s.scope === "@fastify/otel" && s.parentSpanId === null,
    );
    const handler = spans.find(
      (s) => s.scope === "@fastify/otel" && s.parentSpanId === request?.spanId,
    );
    const query = spans.find(
      (s) =>
        s.scope === "@opentelemetry/instrumentation-pg" &&
        s.name.startsWith("pg.query"),
    );

    expect(status).toBe(200);
    expect(request).toBeDefined();
    expect(handler).toBeDefined();
    expect(query?.traceId).toBe(request?.traceId);
    expect(query?.parentSpanId).toBe(handler?.spanId);
  }, 30_000);
});
