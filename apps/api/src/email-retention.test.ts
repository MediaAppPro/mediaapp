// How long the record of an email is kept (#202): the daily job deletes those
// older than the install's number of days, in every organization, and never
// one that still waits to be sent.
import { randomUUID } from "node:crypto";
import {
  coreDailyJobs,
  deleteExpiredEmailRecords,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { sql } from "drizzle-orm";
import {
  TEST_KEY,
  type TestDatabase,
  createTestDatabase,
  insertBareOrganization,
} from "./testing.ts";

describe("the retention of email records", () => {
  let database: TestDatabase;
  const orgA = randomUUID();
  const orgB = randomUUID();

  const db = () => database.client.db;

  const insertAged = async (
    days: number,
    { orgId = orgA, status = "sent", type = "notification" } = {},
  ) => {
    const id = randomUUID();
    await withOrgContext(db(), orgId, (tx) =>
      tx.execute(
        sql`insert into core.email_deliveries (id, org_id, type, recipient, status, created_at)
            values (${id}, ${orgId}, ${type}, 'ana@example.com', ${status}, now() - make_interval(days => ${days}))`,
      ),
    );
    return id;
  };

  const kept = async (orgId = orgA) =>
    (
      await withOrgContext(db(), orgId, (tx) =>
        tx.execute<{ id: string }>(sql`select id from core.email_deliveries`),
      )
    ).rows.map(({ id }) => id);

  /** Under the retention setting, with no organization. */
  const asRetention = (query: ReturnType<typeof sql>) =>
    db().transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.email_retention', 'on', true)`,
      );
      return tx.execute<{ id: string }>(query);
    });

  beforeAll(async () => {
    database = await createTestDatabase();
    await syncMultiTenant(db(), true);
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await withOrgContext(db(), orgId, (tx) =>
        insertBareOrganization(tx, orgId, slug),
      );
    }
  });

  beforeEach(async () => {
    // The tests' own database: the policies let no role empty the table.
    await db().execute(sql`truncate core.email_deliveries cascade`);
  });

  afterAll(async () => {
    await database.drop();
  });

  it("deletes those older than the number of days, of every kind, and keeps younger ones", async () => {
    await insertAged(31);
    await insertAged(31, { type: "invitation" });
    await insertAged(400, { status: "failed" });
    const young = [
      await insertAged(29),
      await insertAged(0, { status: "failed" }),
    ];
    const deleteOld = () =>
      deleteExpiredEmailRecords(db(), 30, { batchSize: 2 });
    expect(await deleteOld()).toBe(3);
    expect((await kept()).sort()).toEqual(young.sort());
    expect(await deleteOld()).toBe(0);
  });

  it("keeps one that still waits to be sent, whatever its age", async () => {
    const waiting = await insertAged(400, { status: "queued" });
    await insertAged(400);
    expect(await deleteExpiredEmailRecords(db(), 7)).toBe(1);
    expect(await kept()).toEqual([waiting]);
    // Nor does the database let the job delete it.
    const forced = await asRetention(
      sql`delete from core.email_deliveries returning id`,
    );
    expect(forced.rows).toEqual([]);
  });

  it("reaches every organization in one run, and lets none read another's", async () => {
    await insertAged(91);
    await insertAged(91, { orgId: orgB });
    const own = await insertAged(1);
    const others = await insertAged(1, { orgId: orgB });
    expect(await deleteExpiredEmailRecords(db(), 90)).toBe(2);
    expect(await kept(orgA)).toEqual([own]);
    expect(await kept(orgB)).toEqual([others]);
  });

  it("is the only way to delete one, and sees only what is old", async () => {
    const id = await insertAged(400);
    const young = await insertAged(6);
    await withOrgContext(db(), orgA, (tx) =>
      tx.execute(sql`delete from core.email_deliveries`),
    );
    expect((await kept()).sort()).toEqual([id, young].sort());
    // With neither an organization nor the setting, nothing is read.
    const bare = await db().execute(sql`select id from core.email_deliveries`);
    expect(bare.rows).toEqual([]);
    const seen = await asRetention(sql`select id from core.email_deliveries`);
    expect(seen.rows).toEqual([{ id }]);
  });

  it("leaves the invitation an email belonged to", async () => {
    const email = await insertAged(8, { type: "invitation" });
    const invitation = randomUUID();
    await withOrgContext(db(), orgA, async (tx) => {
      const columns = sql`(id, org_id, email, role, token_hash, expires_at, email_delivery_id)`;
      await tx.execute(
        sql`insert into core.invitation ${columns} values (${invitation}, ${orgA}, 'ana@example.com', 'member', ${randomUUID()}, now(), ${email})`,
      );
    });
    expect(await deleteExpiredEmailRecords(db(), 7)).toBe(1);
    const { rows } = await withOrgContext(db(), orgA, (tx) =>
      tx.execute(
        sql`select email_delivery_id from core.invitation where id = ${invitation}`,
      ),
    );
    expect(rows).toEqual([{ email_delivery_id: null }]);
  });

  it("is a daily job with the install's number of days", async () => {
    await insertAged(31);
    const young = await insertAged(29);
    const job = coreDailyJobs(db(), {
      emailRecordRetentionDays: 30,
      encryptionKey: TEST_KEY,
    }).find(({ name }) => name === "core.email-record-retention");
    expect(await job?.run()).toBe(1);
    expect(await kept()).toEqual([young]);
  });
});
