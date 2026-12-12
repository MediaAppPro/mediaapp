// The throwaway test databases: dropped after use, and leftovers swept by a
// later run without touching a database a live run still uses (#66).
import { type DatabaseClient, createDatabase } from "@mediaapp/core/host";
import {
  STALE_TEST_DATABASE_SECONDS,
  createTestDatabase,
  dropTestDatabase,
  serviceUrls,
  sweepStaleTestDatabases,
  testDatabaseName,
} from "./testing.ts";

describe("test databases", () => {
  let admin: DatabaseClient;
  const created: string[] = [];

  const exists = async (name: string) =>
    (
      await admin.pool.query("select 1 from pg_database where datname = $1", [
        name,
      ])
    ).rowCount === 1;

  /** Creates a database named as if it were made `ageSeconds` ago. */
  const databaseAged = async (ageSeconds: number) => {
    const name = await testDatabaseName(admin, ageSeconds);
    await admin.pool.query(`create database ${name}`);
    created.push(name);
    return name;
  };

  /** Sweeps until nothing more is dropped; other runs' leftovers count too. */
  const sweepAll = async () => {
    for (let round = 0; round < 50; round += 1) {
      if ((await sweepStaleTestDatabases(admin)).length === 0) return;
    }
  };

  beforeAll(() => {
    admin = createDatabase({ url: serviceUrls().databaseUrl, max: 1 });
  });

  afterAll(async () => {
    try {
      for (const name of created) {
        await dropTestDatabase(serviceUrls().databaseUrl, name);
      }
    } finally {
      await admin.close();
    }
  });

  it("drops its database after use", async () => {
    const database = await createTestDatabase();
    const { rows } = await database.client.pool.query<{ name: string }>(
      "select current_database() as name",
    );
    const name = rows[0]?.name ?? "";
    expect(name).toMatch(/^mediaapp_test_\d+_[0-9a-f]+$/);

    await database.drop();
    expect(await exists(name)).toBe(false);
  });

  it("sweeps an old leftover but spares a recent one", async () => {
    const old = await databaseAged(STALE_TEST_DATABASE_SECONDS + 60);
    const recent = await databaseAged(STALE_TEST_DATABASE_SECONDS - 60);

    await sweepAll();

    expect(await exists(old)).toBe(false);
    expect(await exists(recent)).toBe(true);
  });

  it("spares an old database that someone is still connected to", async () => {
    // Another run's sweep may drop the database before the connection is
    // open; then make a new one. The connection is checked out for the whole
    // test, so the pool cannot close it as idle.
    const connectToOld = async () => {
      for (let attempt = 1; ; attempt += 1) {
        const name = await databaseAged(STALE_TEST_DATABASE_SECONDS + 60);
        const url = new URL(serviceUrls().databaseUrl);
        url.pathname = `/${name}`;
        const client = createDatabase({ url: url.toString(), max: 1 });
        try {
          return { name, client, connection: await client.pool.connect() };
        } catch (error) {
          await client.close();
          if (attempt >= 3) throw error;
        }
      }
    };
    const { name: old, client: user, connection } = await connectToOld();
    try {
      await sweepAll();

      expect(await exists(old)).toBe(true);
    } finally {
      connection.release();
      await user.close();
    }
  });
});
