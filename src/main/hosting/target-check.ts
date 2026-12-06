/**
 * The host asked, before a publish builds anything, whether the saved token still reaches the target it is bound to
 * (#2652): someone offline, with a revoked token or with a deleted site finds out at once rather than after minutes of
 * building and checking pages. Only a definite answer stops the publish; a slow host, or any other answer, lets the
 * build go ahead after a few seconds, and the upload says what it finds, as it always has.
 */
import { HostingError, HostingUnreachable, type EnvTarget, type HostingProviderAdapter } from './provider';

/** How long the host has to answer before the build goes ahead without its answer. */
export const TARGET_CHECK_MS = 3_000;

/**
 * Why the publish cannot go ahead, from the host's answer within `ms`: it could not be reached, it refused the token,
 * or it has no such target. Null when it can, or the host did not say in time, or said anything else, or `signal` was
 * aborted meanwhile (the caller says why). The host's request is called off once the time is up, and a late answer
 * is never left unhandled.
 */
export async function checkTarget(
  adapter: HostingProviderAdapter,
  token: string,
  target: EnvTarget,
  signal: AbortSignal,
  ms = TARGET_CHECK_MS
): Promise<HostingError | null> {
  if (typeof adapter.checkTarget !== 'function' || signal.aborted) return null;
  const probe = new AbortController();
  const stop = () => probe.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = Promise.resolve()
      .then(() => adapter.checkTarget!(token, target, probe.signal))
      .then(
        () => null,
        (e: unknown) => e
      );
    const unanswered = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        probe.abort(new Error('The host did not answer in time.'));
        resolve(null);
      }, ms);
      probe.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    const e = await Promise.race([answer, unanswered]);
    if (probe.signal.aborted) return null;
    return e instanceof HostingUnreachable ||
      (e instanceof HostingError && (e.code === 'auth-rejected' || e.code === 'permission-required' || e.code === 'not-found'))
      ? e
      : null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
