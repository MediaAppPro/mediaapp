// Measures what response schemas cost on a list of 1,000 items: the same
// route with and without a response schema, on whichever runtime runs it.
//   bun apps/api/src/verification/response-schema-bench.ts
//   node apps/api/src/verification/response-schema-bench.ts
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { accountRoutes } from "@mediaapp/shared";
import { buildApp } from "../app.ts";

const ITEMS = 1_000;
const WARMUP = 500;
const RUNS = 1_000;
const ROUNDS = 7;

// The organizations list is the route most like a future list route.
const items = Array.from({ length: ITEMS }, (_, i) => ({
  orgId: randomUUID(),
  slug: `organization-${i}`,
  name: `Organization ${i}`,
  role: "member" as const,
}));

const app = buildApp({ logger: false }, []);
const routes = app.withTypeProvider<ZodTypeProvider>();
routes.route({
  method: "GET",
  url: "/with-schema",
  schema: { response: accountRoutes.listOrganizations.schema.response },
  handler: async () => items,
});
routes.route({
  method: "GET",
  url: "/without-schema",
  handler: async () => items,
});
await app.ready();

async function measure(url: string): Promise<number> {
  const start = performance.now();
  for (let i = 0; i < RUNS; i++) {
    const response = await app.inject({ method: "GET", url });
    if (response.statusCode !== 200) throw new Error(response.body);
  }
  return (performance.now() - start) / RUNS;
}

for (const url of ["/without-schema", "/with-schema"]) {
  for (let i = 0; i < WARMUP; i++) await app.inject({ method: "GET", url });
}

// Alternate the two routes and keep the median round of each, so a pause in
// one round does not decide the result.
const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const withoutRounds: number[] = [];
const withRounds: number[] = [];
for (let round = 0; round < ROUNDS; round++) {
  withoutRounds.push(await measure("/without-schema"));
  withRounds.push(await measure("/with-schema"));
}
const without = median(withoutRounds);
const withSchema = median(withRounds);
const runtime =
  typeof process.versions["bun"] === "string"
    ? `Bun ${process.versions["bun"]}`
    : `Node.js ${process.versions.node}`;

console.log(
  `${runtime}: ${ITEMS} items, median of ${ROUNDS} rounds of ${RUNS} responses. ` +
    `Without schema ${without.toFixed(3)} ms, with schema ${withSchema.toFixed(3)} ms, ` +
    `schema cost ${(withSchema - without).toFixed(3)} ms per response.`,
);
await app.close();
