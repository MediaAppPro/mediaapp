// Verification test 2: request context through AsyncLocalStorage.
// A Fastify hook stores the request id. The route awaits a pg query and an
// ioredis command and reads the id back after each await. Every request must
// read its own id.
import { AsyncLocalStorage } from "node:async_hooks";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import {
  createCache,
  createDatabase,
  type Cache,
  type DatabaseClient,
} from "@mediaapp/core/host";
import {
  fireConcurrently,
  IN_FLIGHT,
  runtimeName,
  serviceUrls,
} from "./services.ts";

const REQUESTS = 500;

interface Store {
  requestId: string;
}

describe(`Request context with AsyncLocalStorage (${runtimeName()})`, () => {
  const context = new AsyncLocalStorage<Store>();
  const current = () => context.getStore()?.requestId;
  let client: DatabaseClient;
  let cache: Cache;
  let app: FastifyInstance;
  let baseUrl: string;

  beforeAll(async () => {
    const urls = serviceUrls();
    client = createDatabase({ url: urls.databaseUrl, max: 5 });
    cache = createCache(urls.cacheUrl);

    app = Fastify();
    app.addHook("onRequest", (request, _reply, done) => {
      context.run({ requestId: String(request.headers["x-request-id"]) }, done);
    });
    app.get("/context", async () => {
      const start = current();

      await client.pool.query("select pg_sleep(random() * 0.005)");
      const afterPg = current();

      const key = `context-probe:${String(start)}`;
      await cache.set(key, String(start), "EX", 60);
      const stored = await cache.get(key);
      const afterCache = current();

      return { start, afterPg, afterCache, stored };
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
    await client?.close();
    cache?.disconnect();
  });

  it(`keeps each request's id across pg and ioredis awaits for ${REQUESTS} concurrent requests`, async () => {
    const results = await fireConcurrently(REQUESTS, IN_FLIGHT, async (i) => {
      const id = `req-${i}-${Math.random().toString(36).slice(2)}`;
      const res = await fetch(`${baseUrl}/context`, {
        headers: { "x-request-id": id },
      });
      return { id, body: (await res.json()) as Record<string, unknown> };
    });

    const mismatches = results.filter(
      ({ id, body }) =>
        body["start"] !== id ||
        body["afterPg"] !== id ||
        body["afterCache"] !== id ||
        body["stored"] !== id,
    );
    expect(mismatches.length).toBe(0);
  });
});
