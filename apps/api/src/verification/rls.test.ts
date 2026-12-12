// Verification test 1: Row-Level Security under concurrency.
// Several hundred concurrent HTTP requests for four organizations share a
// small pool. Each request sets the organization inside its own transaction.
// No request may see another organization's rows, and a query outside a
// transaction must see no rows at all.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import {
  createDatabase,
  withOrgContext,
  type DatabaseClient,
} from "@mediaapp/core/host";
import {
  fireConcurrently,
  IN_FLIGHT,
  runtimeName,
  serviceUrls,
} from "./services.ts";

const REQUESTS = 600;
const POOL_SIZE = 5;
const ROWS_PER_ORG = [3, 5, 7, 11];

interface Row extends Record<string, unknown> {
  org_id: string;
  label: string;
}

describe(`RLS under concurrency (${runtimeName()})`, () => {
  const table = `rls_probe_${randomUUID().replaceAll("-", "")}`;
  const orgs = ROWS_PER_ORG.map((rows) => ({ id: randomUUID(), rows }));
  let client: DatabaseClient;
  let app: FastifyInstance;
  let baseUrl: string;

  beforeAll(async () => {
    client = createDatabase({ url: serviceUrls().databaseUrl, max: POOL_SIZE });
    const { db, pool } = client;

    await pool.query(`
      create table ${table} (
        id serial primary key,
        org_id uuid not null,
        label text not null
      );
      alter table ${table} enable row level security;
      alter table ${table} force row level security;
      create policy org_isolation on ${table}
        using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
        with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
    `);

    // Seed through the same path the app uses, so the policy's WITH CHECK runs.
    for (const org of orgs) {
      await withOrgContext(db, org.id, async (tx) => {
        for (let i = 0; i < org.rows; i++) {
          await tx.execute(
            sql`insert into ${sql.identifier(table)} (org_id, label) values (${org.id}, ${`row-${i}`})`,
          );
        }
      });
    }

    app = Fastify();
    app.get("/rows", async (request) => {
      const orgId = String(request.headers["x-org-id"]);
      const result = await withOrgContext(db, orgId, async (tx) => {
        // A short random pause keeps transactions overlapping on the pool.
        await tx.execute(sql`select pg_sleep(random() * 0.005)`);
        return tx.execute<Row>(
          sql`select org_id, label from ${sql.identifier(table)}`,
        );
      });
      return result.rows;
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
    await client?.pool.query(`drop table if exists ${table}`);
    await client?.close();
  });

  it("connects as a role that RLS applies to", async () => {
    const { rows } = await client.pool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      "select rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it(`isolates ${REQUESTS} concurrent requests across ${orgs.length} organizations`, async () => {
    const responses = await fireConcurrently(REQUESTS, IN_FLIGHT, async (i) => {
      const org = orgs[i % orgs.length];
      if (!org) throw new Error(`No organization at index ${i}`);
      const res = await fetch(`${baseUrl}/rows`, {
        headers: { "x-org-id": org.id },
      });
      return { org, status: res.status, rows: (await res.json()) as Row[] };
    });

    const leaks = responses.filter(({ org, rows }) =>
      rows.some((row) => row.org_id !== org.id),
    );
    const wrongCounts = responses.filter(
      ({ org, rows }) => rows.length !== org.rows,
    );

    expect(responses.every(({ status }) => status === 200)).toBe(true);
    expect(leaks.length).toBe(0);
    expect(wrongCounts.length).toBe(0);
  });

  it("sees no rows outside a transaction, on every pooled connection", async () => {
    // More queries than connections, so every connection that served a
    // request above is reused here.
    const counts = await Promise.all(
      Array.from({ length: POOL_SIZE * 4 }, async () => {
        const { rows } = await client.pool.query<{ count: string }>(
          `select count(*)::text as count from ${table}`,
        );
        return rows[0]?.count;
      }),
    );
    expect(counts.every((count) => count === "0")).toBe(true);

    const viaDrizzle = await client.db.execute<{ count: string }>(
      sql`select count(*)::text as count from ${sql.identifier(table)}`,
    );
    expect(viaDrizzle.rows[0]?.count).toBe("0");
  });
});
