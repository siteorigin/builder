/**
 * What the adapters share to say where a target is served (#2640): a host name as an HTTPS address, which of several
 * custom domains comes first, and whether a name answers over HTTPS yet, for a host whose API cannot say that its
 * certificate is in place.
 */

import { HostingError } from './provider';

/** How long a name is given to answer over HTTPS. */
const PROBE_MS = 8_000;

/**
 * Whether `hostname` answers over HTTPS with a certificate for it. Rejects when `signal` is aborted, and when the name
 * gave no answer in time, which says neither.
 */
export type HttpsProbe = (hostname: string, signal?: AbortSignal) => Promise<boolean>;

/**
 * Asks for the name's front page without following it anywhere and with nothing of the author's: any answer at all means
 * the connection and its certificate are good; no connection or a refused certificate means it is not serving yet.
 */
export function httpsProbe(get: typeof fetch = (input, init) => fetch(input, init), timeoutMs = PROBE_MS): HttpsProbe {
  return async (hostname, signal) => {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await get(`https://${hostname}/`, {
        method: 'HEAD',
        redirect: 'manual',
        credentials: 'omit',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      await res.body?.cancel().catch(() => undefined);
      return true;
    } catch {
      signal?.throwIfAborted();
      if (timeout.aborted)
        throw new HostingError(
          'failed',
          `${hostname} did not answer in time, so the site’s address could not be confirmed. Try again in a few minutes.`
        );
      return false;
    }
  };
}

/** How many names are asked at once: a project with many domains does not run into the host's request limits. */
const AT_ONCE = 4;

/**
 * The first of `names`, in their order, that `serves`, or null when none does. A few are asked at once, so a slow one
 * costs those beside it no time, and one further down is never waited for once an earlier one serves. With none serving,
 * one that could not be checked leaves the answer unknown, and its failure is thrown.
 */
export async function firstServing(names: readonly string[], serves: HttpsProbe, signal?: AbortSignal): Promise<string | null> {
  let unknown: { error: unknown } | null = null;
  for (let from = 0; from < names.length; from += AT_ONCE) {
    signal?.throwIfAborted();
    const batch = names.slice(from, from + AT_ONCE);
    // Each failure is held from the start, so one nobody waits for is never left unhandled.
    const answers = batch.map((name) =>
      (async () => serves(name, signal))().then(
        (served) => ({ served, failed: false as const }),
        (error: unknown) => ({ served: false, failed: true as const, error })
      )
    );
    for (const [i, answer] of answers.entries()) {
      const a = await answer;
      if (a.served) return batch[i];
      if (a.failed) unknown ??= a;
    }
  }
  signal?.throwIfAborted();
  if (unknown) throw unknown.error;
  return null;
}

/** `v` as a host name, lower-cased, or null when it is none (an address, a wildcard, a name with no dot). */
export function hostName(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(v) || !v.includes('.')) return null;
  try {
    const name = v.toLowerCase();
    return new URL(`https://${name}/`).hostname === name ? name : null;
  } catch {
    return null;
  }
}

/** Custom domains of a host that has no primary one: the shortest first (`example.com` before `www.example.com`). */
export const byLength = (names: readonly string[]): string[] => [...names].sort((a, b) => a.length - b.length || a.localeCompare(b));
