// Child process for the OpenTelemetry finding. Starts the OpenTelemetry SDK
// with Fastify and pg instrumentation before either is loaded, serves one
// request that runs a pg query, and prints the finished spans as JSON.
import type { AddressInfo } from "node:net";
import { FastifyOtelInstrumentation } from "@fastify/otel";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";

// pg and Fastify are CommonJS packages, so the SDK's require hook is enough;
// no ESM loader hook is registered.
const exporter = new InMemorySpanExporter();
const fastifyOtel = new FastifyOtelInstrumentation();
const sdk = new NodeSDK({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
  instrumentations: [new PgInstrumentation(), fastifyOtel],
});
sdk.start();

// Load Fastify and pg only after the SDK has started.
const { default: Fastify } = await import("fastify");
const { createDatabase } = await import("@mediaapp/core/host");

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
const client = createDatabase({ url: databaseUrl, max: 1 });

const app = Fastify();
await app.register(fastifyOtel.plugin());
app.get("/traced", async () => {
  await client.pool.query("select 1");
  return { ok: true };
});
await app.listen({ port: 0, host: "127.0.0.1" });
const { port } = app.server.address() as AddressInfo;
const status = (await fetch(`http://127.0.0.1:${port}/traced`)).status;

await app.close();
await client.close();

// Read the spans before shutdown: shutting down clears the in-memory exporter.
const finished = exporter.getFinishedSpans();
await sdk.shutdown();

const spans = finished.map((span) => ({
  name: span.name,
  scope: span.instrumentationScope.name,
  traceId: span.spanContext().traceId,
  spanId: span.spanContext().spanId,
  parentSpanId: span.parentSpanContext?.spanId ?? null,
}));
process.stdout.write(JSON.stringify({ status, spans }));
