/**
 * The main process's one way to fetch from the web (#4573): `safeFetch`, on the system's own network, and
 * `checkFetchTarget`, its checks without the fetch. Every outbound request of the app's features (the assistant's web
 * pages and sitemaps, source and import pictures, Assets' import by address, the font library) goes through these.
 * Tests make their own from core.ts with stand-ins for the network; nothing in the app does but this file.
 */
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { networkInterfaces } from 'node:os';
import { createSafeFetch } from './core';
import { createLimiter, QueueFullError } from './limiter';
import type { SafeFetch, SafeFetchCheck } from './types';

export type {
  SafeFetch,
  SafeFetchCheck,
  SafeFetchErrorCode,
  SafeFetchFailure,
  SafeFetchOptions,
  SafeFetchResult,
  SafeFetchSuccess,
  Sniffed
} from './types';
export { SAFE_FETCH_MESSAGES } from './types';
/** What a body is by its first bytes: for a file read back from disk that a fetch once checked. */
export { sniff } from './body';

/**
 * Names looked up at once. The system's lookups share a few threads with the file system and cannot be stopped, so a
 * fetch given up still holds one until its answer comes: past these, the next waits for one to end.
 */
const MAX_LOOKUPS = 8;
let lookups = 0;
const turns: Array<() => void> = [];

/** Lookups waiting for one of those: past these, a fetch is told the app is busy. */
const MAX_WAITING = 512;

async function systemLookup(host: string, signal: AbortSignal): Promise<Array<{ address: string; family: number }>> {
  while (lookups >= MAX_LOOKUPS) {
    signal.throwIfAborted();
    if (turns.length >= MAX_WAITING) throw new QueueFullError();
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        const i = turns.indexOf(go);
        if (i >= 0) turns.splice(i, 1);
        reject(signal.reason as Error);
      };
      const go = () => {
        signal.removeEventListener('abort', stop);
        resolve();
      };
      signal.addEventListener('abort', stop, { once: true });
      turns.push(go);
    });
  }
  // A fetch given up while it waited starts no lookup.
  signal.throwIfAborted();
  lookups++;
  try {
    return await lookup(host, { all: true, verbatim: true });
  } finally {
    lookups--;
    turns.shift()?.();
  }
}

const system = createSafeFetch({
  lookup: systemLookup,
  interfaces: networkInterfaces,
  request: (url, options) => (url.protocol === 'https:' ? httpsRequest : httpRequest)(options),
  limiter: createLimiter()
});

export const safeFetch: SafeFetch = system.fetch;
export const checkFetchTarget: SafeFetchCheck = system.check;
