import { APIError } from "better-auth/api";
import type { Cache } from "../cache.ts";

/** Better Auth's `secondaryStorage` interface. */
export interface SessionStorage {
  get(key: string): Promise<string | null>;
  getAndDelete(key: string): Promise<string | null>;
  increment(key: string, ttl: number): Promise<number>;
  set(key: string, value: string, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export type CacheErrorReporter = (operation: string, error: unknown) => void;

/**
 * Better Auth's cache in front of PostgreSQL, on Valkey. Sessions are also
 * stored in PostgreSQL, so Valkey can fail without signing anyone out:
 *
 * - a failed read is a miss, and Better Auth reads the session table;
 * - a failed write is reported and skipped;
 * - a failed delete fails the operation with `error.service.unavailable`.
 *   Better Auth deletes from the cache before the database, so a revoked
 *   session can never come back from the cache when Valkey returns.
 */
export function createSessionStorage(
  cache: Cache,
  report: CacheErrorReporter,
): SessionStorage {
  const tolerate = async <T>(
    operation: string,
    fallback: T,
    run: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      report(operation, error);
      return fallback;
    }
  };

  return {
    get: (key) => tolerate("get", null, () => cache.get(key)),
    // Used for one-time values: a failure reads as "not found", which refuses
    // the verification rather than accepting it twice.
    getAndDelete: (key) =>
      tolerate("getAndDelete", null, () => cache.getdel(key)),
    // Used for rate limiting: a failure counts as the first attempt.
    increment: (key, ttl) =>
      tolerate("increment", 1, async () => {
        const result = await cache
          .multi()
          .incr(key)
          .expire(key, ttl, "NX")
          .exec();
        const count = result?.[0]?.[1];
        return typeof count === "number" ? count : 1;
      }),
    set: (key, value, ttl) =>
      tolerate("set", undefined, async () => {
        if (ttl && ttl > 0) await cache.set(key, value, "EX", ttl);
        else await cache.set(key, value);
      }),
    delete: async (key) => {
      try {
        await cache.del(key);
      } catch (error) {
        report("delete", error);
        throw new APIError("SERVICE_UNAVAILABLE", {
          code: "error.service.unavailable",
          message: "error.service.unavailable",
        });
      }
    },
  };
}
