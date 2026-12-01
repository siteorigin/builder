/**
 * What the adapters share to say where a target is served (#2640): a host name as an HTTPS address, which of several
 * custom domains comes first, and whether a name answers over HTTPS yet, for a host whose API cannot say that its
 * certificate is in place.
 */

/** How long a name is given to answer over HTTPS. */
const PROBE_MS = 5_000;

/** Whether `hostname` answers over HTTPS with a certificate for it; rejects only when `signal` is aborted. */
export type HttpsProbe = (hostname: string, signal?: AbortSignal) => Promise<boolean>;

/**
 * Asks for the name's front page without following it anywhere and with nothing of the author's: any answer at all means
 * the connection and its certificate are good; no connection, a refused certificate or no answer in time means it is
 * not serving yet.
 */
export function httpsProbe(get: typeof fetch = (input, init) => fetch(input, init), timeoutMs = PROBE_MS): HttpsProbe {
  return async (hostname, signal) => {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await get(`https://${hostname}/`, { method: 'HEAD', redirect: 'manual', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      await res.body?.cancel().catch(() => undefined);
      return true;
    } catch {
      signal?.throwIfAborted();
      return false;
    }
  };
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
