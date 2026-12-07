/**
 * The host asked whether the token still reaches the target before a publish builds (#2652, target-check.ts): only a
 * definite answer within the time stops the publish; the host's request is called off at the deadline or when the
 * publish is, and an answer that comes late, or a check that throws at once, never escapes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostingError, HostingUnreachable, type HostingProviderAdapter } from '../../src/main/hosting/provider';
import { checkTarget, TARGET_CHECK_MS } from '../../src/main/hosting/target-check';

const target = { accountId: 'acc', kind: 'site' as const, siteId: 'site-1' };
const adapterWith = (check?: HostingProviderAdapter['checkTarget']) =>
  ({ id: 'netlify', capabilities: { targets: {} }, ...(check ? { checkTarget: check } : {}) }) as unknown as HostingProviderAdapter;

afterEach(() => vi.useRealTimers());

describe('checking the target before a publish builds', () => {
  it('stops only on the host being unreachable, refusing the token, or having no such target', async () => {
    const live = new AbortController().signal;
    const offline = new HostingUnreachable('Netlify could not be reached.');
    expect(
      await checkTarget(
        adapterWith(async () => Promise.reject(offline)),
        'tok',
        target,
        live
      )
    ).toBe(offline);
    const refused = new HostingError('auth-rejected', 'Refused.');
    expect(
      await checkTarget(
        adapterWith(async () => Promise.reject(refused)),
        'tok',
        target,
        live
      )
    ).toBe(refused);
    const gone = new HostingError('not-found', 'Gone.');
    expect(
      await checkTarget(
        adapterWith(async () => Promise.reject(gone)),
        'tok',
        target,
        live
      )
    ).toBe(gone);
    // Anything else decides nothing: a busy host, a plain failure, an error that only looks like a refusal.
    expect(
      await checkTarget(
        adapterWith(async () => Promise.reject(new HostingError('failed', 'Busy.'))),
        'tok',
        target,
        live
      )
    ).toBeNull();
    expect(
      await checkTarget(
        adapterWith(async () => Promise.reject(Object.assign(new Error('x'), { code: 'auth-rejected' }))),
        'tok',
        target,
        live
      )
    ).toBeNull();
    expect(
      await checkTarget(
        adapterWith(async () => undefined),
        'tok',
        target,
        live
      )
    ).toBeNull();
    // An adapter without a check, and a publish already called off, ask nothing.
    expect(await checkTarget(adapterWith(), 'tok', target, live)).toBeNull();
    const asked = vi.fn(async () => undefined);
    const off = new AbortController();
    off.abort();
    expect(await checkTarget(adapterWith(asked), 'tok', target, off.signal)).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('takes a refusal thrown at once, before any promise, as the host’s answer', async () => {
    const refused = new HostingError('auth-rejected', 'Refused.');
    const sync = adapterWith(() => {
      throw refused;
    });
    expect(await checkTarget(sync, 'tok', target, new AbortController().signal)).toBe(refused);
  });

  it('waits until the deadline and no longer, calls the host off then, and leaves a late answer handled', async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    let refuse!: () => void;
    const slow = adapterWith(
      (_t, _target, s) =>
        new Promise<void>((_, reject) => {
          signal = s;
          refuse = () => reject(new HostingError('auth-rejected', 'Too late.'));
        })
    );
    let settled: HostingError | null | undefined;
    void checkTarget(slow, 'tok', target, new AbortController().signal, 1000).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBeUndefined();
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBeNull();
    expect(signal.aborted).toBe(true);
    refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBeNull();
    expect(TARGET_CHECK_MS).toBe(3000);
  });

  it('clears its timer once the host answers, and calls the host off with the publish', async () => {
    vi.useFakeTimers();
    expect(
      await checkTarget(
        adapterWith(async () => undefined),
        'tok',
        target,
        new AbortController().signal,
        1000
      )
    ).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    let signal!: AbortSignal;
    const never = adapterWith((_t, _target, s) => ((signal = s), new Promise<void>(() => undefined)));
    const publish = new AbortController();
    let settled: HostingError | null | undefined;
    void checkTarget(never, 'tok', target, publish.signal, 60_000).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(10);
    publish.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(true);
    expect(settled).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
