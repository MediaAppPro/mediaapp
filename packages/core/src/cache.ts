import { Redis } from "ioredis";

export type Cache = Redis;

/** Connects to Valkey (or Redis) through ioredis. */
export function createCache(url: string): Cache {
  return new Redis(url, { maxRetriesPerRequest: 3 });
}
