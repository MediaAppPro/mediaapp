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
 * - a failed increment, used for rate limiting, counts in this process
 *   instead, so attempts stay limited while Valkey is down;
 * - a failed delete fails the operation with `error.service.unavailable`.
 *   Better Auth deletes from the cache before the database, so a revoked
 *   session can never come back from the cache when Valkey returns.
 */
export function createSessionStorage(
  cache: Cache,
  report: CacheErrorReporter,
): SessionStorage {
  const fallbackCounts = createLocalCounter();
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
    // Used for rate limiting. While Valkey is down each process counts on
    // its own, which limits attempts per process instead of not at all.
    increment: async (key, ttl) => {
      try {
        const result = await cache
          .multi()
          .incr(key)
          .expire(key, ttl, "NX")
          .exec();
        const count = result?.[0]?.[1];
        if (typeof count !== "number") throw new Error("no count returned");
        return count;
      } catch (error) {
        report("increment", error);
        return fallbackCounts.increment(key, ttl);
      }
    },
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

/** The most keys the fallback counter holds before it drops the oldest. */
const LOCAL_COUNTER_MAX_KEYS = 100_000;

/** Counters with an expiry, kept in this process's memory. */
function createLocalCounter() {
  const counts = new Map<string, { count: number; expiresAt: number }>();

  const prune = (now: number) => {
    for (const [key, entry] of counts) {
      if (entry.expiresAt <= now) counts.delete(key);
    }
    for (const key of counts.keys()) {
      if (counts.size <= LOCAL_COUNTER_MAX_KEYS) break;
      counts.delete(key);
    }
  };

  return {
    increment(key: string, ttlSeconds: number): number {
      const now = Date.now();
      if (counts.size >= LOCAL_COUNTER_MAX_KEYS) prune(now);
      const entry = counts.get(key);
      if (entry && entry.expiresAt > now) {
        entry.count += 1;
        return entry.count;
      }
      counts.set(key, { count: 1, expiresAt: now + ttlSeconds * 1000 });
      return 1;
    },
  };
}
