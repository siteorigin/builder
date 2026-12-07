/**
 * The catalogue answers a storefront's server keeps for a short while (#3219), so a busy page does not ask Shopify for
 * each visitor. Only public catalogue answers are ever kept, and only ones that succeeded: never a cart, a buyer's own
 * answer, a mutation or an error. An entry goes when its time is up or when the oldest make room, with no timer to stop.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/storefront/), beside the Shopify library it imports.
 */
import type { ShopifyMarket } from '../shopify/connection';

/** The answers kept at once, the oldest going first. */
export const CACHE_ENTRIES = 256;
/** How long an answer is kept unless the site says: seconds. */
export const CACHE_SECONDS = 30;
/** The longest a site can keep one, in seconds. */
export const MAX_CACHE_SECONDS = 3600;

/** What an answer depends on: each of these apart, so a price in one market is never shown in another. */
export interface CacheScope {
  shop: string;
  apiVersion: string;
  market?: ShopifyMarket;
  operation: string;
  variables: Record<string, unknown>;
}

/** A value written the same way whatever order its keys were set in; a list keeps its order. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, stable(v)])
  );
}

/** The key an answer is kept under: (shop, API version, country, language, operation, variables). */
export function cacheKey(scope: CacheScope): string {
  return JSON.stringify([
    scope.shop,
    scope.apiVersion,
    scope.market?.country ?? null,
    scope.market?.language ?? null,
    scope.operation,
    stable(scope.variables)
  ]);
}

export interface CatalogueCache {
  /** The kept answer to `scope`, or `ask`'s, kept once it succeeds. */
  read<T>(scope: CacheScope, ask: () => Promise<T>): Promise<T>;
  readonly size: number;
}

/**
 * A cache keeping answers for `seconds` (0 keeps none). Two requests for one answer that is not kept yet each ask:
 * sharing one would let a visitor who leaves cancel it for the other.
 */
export function catalogueCache(seconds: number, now: () => number = Date.now, entries = CACHE_ENTRIES): CatalogueCache {
  const ttl = Math.min(Math.max(Number.isFinite(seconds) ? seconds : CACHE_SECONDS, 0), MAX_CACHE_SECONDS) * 1000;
  const kept = new Map<string, { until: number; value: unknown }>();
  return {
    get size() {
      return kept.size;
    },
    async read<T>(scope: CacheScope, ask: () => Promise<T>): Promise<T> {
      if (!ttl) return ask();
      const key = cacheKey(scope);
      const found = kept.get(key);
      if (found && found.until > now()) return found.value as T;
      const value = await ask();
      kept.delete(key);
      kept.set(key, { until: now() + ttl, value });
      while (kept.size > entries) kept.delete(kept.keys().next().value!);
      return value;
    }
  };
}
