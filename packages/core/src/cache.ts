import { Redis } from "ioredis";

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
