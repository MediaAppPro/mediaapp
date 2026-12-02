/** Connection URLs for tests that need PostgreSQL and Valkey. */
export function serviceUrls(): { databaseUrl: string; cacheUrl: string } {
  const databaseUrl = process.env["DATABASE_URL"];
  const cacheUrl = process.env["CACHE_URL"];
  if (!databaseUrl || !cacheUrl) {
    throw new Error(
      "DATABASE_URL and CACHE_URL must be set. Run `docker compose up -d` and copy .env.example to .env.",
    );
  }
  return { databaseUrl, cacheUrl };
}

/**
 * Requests in flight at once. Node.js on Windows refuses new connections
 * beyond roughly 200 pending ones, so the tests stay below that. It is still
 * far above the pool size, so transactions queue and interleave on the pool.
 */
export const IN_FLIGHT = 150;

/** Runs `total` calls of `work`, keeping `limit` of them in flight. */
export async function fireConcurrently<T>(
  total: number,
  limit: number,
  work: (index: number) => Promise<T>,
): Promise<T[]> {
  const results = new Array<T>(total);
  let next = 0;
  const lane = async () => {
    while (next < total) {
      const index = next++;
      results[index] = await work(index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, total) }, lane));
  return results;
}

/** The runtime the test is running on, for reports. */
export function runtimeName(): string {
  return process.versions.bun
    ? `Bun ${process.versions.bun}`
    : `Node.js ${process.versions.node}`;
}
