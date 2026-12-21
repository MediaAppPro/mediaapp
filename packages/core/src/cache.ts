import { Redis } from "ioredis";
import { CoreError } from "./errors.ts";

export type Cache = Redis;

export interface CacheOptions {
  /**
   * Fail commands at once while Valkey is unreachable instead of queueing
   * them until it reconnects, and give up on a command after half a second.
   * For caches with a fallback, such as sessions, so an outage costs a
   * fallback rather than seconds per request.
   */
  failFast?: boolean;
  /** Prefixes every key, so tests sharing one Valkey stay apart. */
  keyPrefix?: string;
}

/** Connects to Valkey (or Redis) through ioredis. */
export function createCache(
  url: string,
  { failFast = false, keyPrefix }: CacheOptions = {},
): Cache {
  return new Redis(url, {
    ...(failFast
      ? {
          maxRetriesPerRequest: 0,
          enableOfflineQueue: false,
          commandTimeout: 500,
        }
      : { maxRetriesPerRequest: 3 }),
    ...(keyPrefix ? { keyPrefix } : {}),
  });
}

/**
 * A Valkey connection for BullMQ. It waits through outages instead of
 * failing commands, as BullMQ's workers require.
 */
export function createQueueConnection(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

/** Reports a Valkey failure that a caller falls back from. */
export type CacheErrorReporter = (operation: string, error: unknown) => void;

/**
 * Deletes a cached value that a change makes stale. Called inside the
 * transaction that makes the change, so if Valkey is down the change fails
 * with `error.service.unavailable` instead of leaving a stale value behind.
 */
export async function forgetCached(
  cache: Cache,
  key: string,
  onCacheError?: CacheErrorReporter,
): Promise<void> {
  try {
    await cache.del(key);
  } catch (error) {
    onCacheError?.("delete", error);
    throw new CoreError("error.service.unavailable", 503, {}, { cause: error });
  }
}
