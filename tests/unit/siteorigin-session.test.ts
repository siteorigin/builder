import { describe, expect, it, vi } from 'vitest';
import { SiteOriginAuthError } from '@agent/siteorigin';
import { createSiteOriginSession, RENEW_BEFORE_MS } from '../../src/main/siteorigin-session';

const ORIGIN = 'http://127.0.0.1:9999';
const FILE = '/userData/siteorigin-ai-session.json';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const issued = (token: string, expiresIn = 900) => json(200, { access_token: token, token_type: 'Bearer', expires_in: expiresIn });

/** A credential file in memory, written the way the real one is: whole, each time. */
function disk(initial: string | null = null) {
  const store = { text: initial, writes: 0 };
  return {
    store,
    read: vi.fn(async () => store.text),
    write: vi.fn(async (_: string, text: string) => {
      store.text = text;
      store.writes++;
    })
  };
}

const signal = () => new AbortController().signal;
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe('the SiteOrigin AI session (#3865)', () => {
  it('makes and keeps an installation secret on first use, and trades it for a token it reuses until near expiry', async () => {
    let now = 1_000_000;
    const d = disk();
    const fetch = vi.fn().mockResolvedValueOnce(issued('tok-first-0000000000')).mockResolvedValueOnce(issued('tok-second-000000000'));
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, now: () => now, read: d.read, write: d.write });
    expect(await s.auth.token(signal())).toBe('tok-first-0000000000');
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/v1/sessions`);
    expect(init.redirect).toBe('error');
    const secret = JSON.parse(d.store.text!).installations[ORIGIN];
    expect(secret).toMatch(/^sid_[A-Za-z0-9_-]{43}$/);
    expect((init.headers as Record<string, string>).authorization).toBe(`Device ${secret}`);
    // Fresh: no second session.
    now += 900_000 - RENEW_BEFORE_MS - 1;
    expect(await s.auth.token(signal())).toBe('tok-first-0000000000');
    expect(fetch).toHaveBeenCalledTimes(1);
    // About to expire: renewed, with the same secret.
    now += 2;
    expect(await s.auth.token(signal())).toBe('tok-second-000000000');
    expect(((fetch.mock.calls[1] as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBe(`Device ${secret}`);
    expect(d.store.writes).toBe(1);

    // Another launch reads the same secret: the same allowance, not a new one.
    const again = vi.fn(async () => issued('tok-third-0000000000'));
    const s2 = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch: again, read: d.read, write: d.write });
    await s2.auth.token(signal());
    expect(((again.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBe(
      `Device ${secret}`
    );
    expect(d.store.writes).toBe(1);
  });

  it('keeps one secret per origin, so a test server never learns the production one', async () => {
    const d = disk(JSON.stringify({ installations: { 'https://ai.siteorigin.com': 'sid_production-secret-0000000000000000000000000' } }));
    const fetch = vi.fn(async () => issued('tok-local-0000000000'));
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    await s.auth.token(signal());
    const saved = JSON.parse(d.store.text!).installations;
    expect(saved['https://ai.siteorigin.com']).toBe('sid_production-secret-0000000000000000000000000');
    expect(saved[ORIGIN]).not.toBe(saved['https://ai.siteorigin.com']);
    // The test server is sent its own new secret, and nothing of the production one.
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/v1/sessions`);
    expect((init.headers as Record<string, string>).authorization).toBe(`Device ${saved[ORIGIN]}`);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('production-secret');
  });

  it('issues one session for requests that ask at the same time', async () => {
    const answer = deferred<Response>();
    const fetch = vi.fn(() => answer.promise);
    const d = disk();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    const both = Promise.all([s.auth.token(signal()), s.auth.token(signal())]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    answer.resolve(issued('tok-shared-000000000'));
    expect(await both).toEqual(['tok-shared-000000000', 'tok-shared-000000000']);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('forgets a refused token, but not a newer one a late refusal names an older token of', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(issued('tok-one-000000000000')).mockResolvedValueOnce(issued('tok-two-000000000000'));
    const d = disk();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    const one = await s.auth.token(signal());
    s.auth.rejected(one);
    const two = await s.auth.token(signal());
    expect(two).toBe('tok-two-000000000000');
    // A request still holding the first token is refused late: the second stays.
    s.auth.rejected(one);
    expect(await s.auth.token(signal())).toBe('tok-two-000000000000');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('goes on issuing for a request still waiting when another stops, and stops once none is', async () => {
    const answer = deferred<Response>();
    let sent: AbortSignal | undefined;
    const fetch = vi.fn((_: unknown, init?: RequestInit) => {
      sent = init?.signal ?? undefined;
      return answer.promise;
    });
    const d = disk();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    const first = new AbortController();
    const second = new AbortController();
    const a = s.auth.token(first.signal);
    const b = s.auth.token(second.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    first.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent?.aborted).toBe(false);
    second.abort();
    await expect(b).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent?.aborted).toBe(true);
  });

  it('keeps no token issued while AI features were turned off, and starts afresh after', async () => {
    const answer = deferred<Response>();
    const fetch = vi
      .fn()
      .mockImplementationOnce(() => answer.promise)
      .mockResolvedValueOnce(issued('tok-after-0000000000'));
    const d = disk();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    const waiting = s.auth.token(signal());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    s.reset();
    answer.resolve(issued('tok-before-000000000'));
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(await s.secrets()).not.toContain('tok-before-000000000');
    expect(await s.auth.token(signal())).toBe('tok-after-0000000000');
  });

  it('reports a refused or unreadable session in the contract’s terms', async () => {
    const d = disk();
    const refused = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => json(401, { error: { code: 'unauthenticated' } })),
      read: d.read,
      write: d.write
    });
    await expect(refused.auth.token(signal())).rejects.toBeInstanceOf(SiteOriginAuthError);
    await expect(refused.auth.token(signal())).rejects.toMatchObject({ failure: { code: 'auth' } });
    const quota = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => json(429, { error: { code: 'quota_exhausted', reset_at: '2026-12-07T00:00:00Z' } })),
      read: d.read,
      write: d.write
    });
    await expect(quota.auth.token(signal())).rejects.toMatchObject({
      failure: { code: 'quota_exhausted', resetAt: '2026-12-07T00:00:00.000Z' }
    });
    const garbled = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => json(200, { access_token: 'short', token_type: 'Bearer', expires_in: 900 })),
      read: d.read,
      write: d.write
    });
    await expect(garbled.auth.token(signal())).rejects.toMatchObject({ failure: { code: 'unknown' } });
  });

  it('never writes over a session file it can’t read, and sends nothing', async () => {
    const fetch = vi.fn();
    const write = vi.fn();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: async () => Promise.reject(new Error('locked')), write });
    await expect(s.auth.token(signal())).rejects.toMatchObject({ failure: { code: 'auth' } });
    expect(write).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await expect(s.secrets()).rejects.toThrow('locked');
  });

  it('lists its secrets for a publication’s leak check without ever starting a session', async () => {
    const fetch = vi.fn(async () => issued('tok-listed-000000000'));
    const d = disk();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    expect(await s.secrets()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
    await s.auth.token(signal());
    const secret = JSON.parse(d.store.text!).installations[ORIGIN];
    expect(await s.secrets()).toEqual([secret, 'tok-listed-000000000']);
  });

  it.each([
    ['truncated JSON', '{"installations":{"https://ai.siteorigin.com":"sid_'],
    ['no installations map', '{"other":1}'],
    ['a secret that isn’t one', JSON.stringify({ installations: { [ORIGIN]: 42 } })],
    [
      'a string that isn’t a secret this app makes',
      JSON.stringify({ installations: { 'https://ai.siteorigin.com': 'not-a-device-secret-at-all' } })
    ]
  ])('keeps a damaged session file (%s) as it is, sends nothing, and fails a publication’s leak check', async (_, text) => {
    const d = disk(text);
    const fetch = vi.fn();
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write: d.write });
    await expect(s.auth.token(signal())).rejects.toMatchObject({
      failure: { code: 'auth', message: expect.stringMatching(/could not be read/) }
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
    expect(d.store.text).toBe(text);
    await expect(s.secrets()).rejects.toThrow('damaged');
  });

  it('makes one installation secret, even when AI features go off and on while the first is being saved', async () => {
    const d = disk();
    const saving = deferred<void>();
    let writes = 0;
    const write = vi.fn(async (f: string, t: string) => {
      writes++;
      await saving.promise;
      await d.write(f, t);
    });
    const fetch = vi.fn(async () => issued('tok-only-00000000000'));
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read: d.read, write });
    const first = s.auth.token(signal());
    await vi.waitFor(() => expect(writes).toBe(1));
    s.reset();
    const second = s.auth.token(signal());
    saving.resolve();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(await second).toBe('tok-only-00000000000');
    expect(write).toHaveBeenCalledTimes(1);
    // The issuance abandoned by the reset never asked the service.
    expect(fetch).toHaveBeenCalledTimes(1);
    const secret = JSON.parse(d.store.text!).installations[ORIGIN];
    for (const call of fetch.mock.calls as unknown as Array<[string, RequestInit]>)
      expect((call[1].headers as Record<string, string>).authorization).toBe(`Device ${secret}`);
  });

  it('starts a new issuance for a request that comes after every earlier one stopped waiting', async () => {
    const d = disk();
    const reading = deferred<string | null>();
    const read = vi
      .fn()
      .mockImplementationOnce(() => reading.promise)
      .mockImplementation(d.read);
    const fetch = vi.fn(async () => issued('tok-fresh-0000000000'));
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, read, write: d.write });
    const gone = new AbortController();
    const a = s.auth.token(gone.signal);
    gone.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    // The stopped issuance is still reading its file: a new request doesn't join it.
    const b = s.auth.token(signal());
    reading.resolve(null);
    expect(await b).toBe('tok-fresh-0000000000');
  });

  it('reports a session body that drops as a network failure, and a secret it couldn’t save as its own', async () => {
    const d = disk();
    const body = new ReadableStream<Uint8Array>({ start: (c) => c.error(new TypeError('terminated')) });
    const dropped = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => new Response(body, { status: 200 })),
      read: d.read,
      write: d.write
    });
    await expect(dropped.auth.token(signal())).rejects.toMatchObject({
      failure: { code: 'network', message: expect.stringMatching(/dropped/) }
    });
    const fetch = vi.fn();
    const unsaved = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch,
      read: async () => null,
      write: async () => Promise.reject(new Error('disk full'))
    });
    await expect(unsaved.auth.token(signal())).rejects.toMatchObject({
      failure: { code: 'auth', message: expect.stringMatching(/could not be saved.*disk full/) }
    });
    expect(fetch).not.toHaveBeenCalled();
    // A failed save is tried again by the next request.
    const d2 = disk();
    const write = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockImplementation(d2.write);
    const again = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => issued('tok-retry-0000000000')),
      read: d2.read,
      write
    });
    await expect(again.auth.token(signal())).rejects.toBeInstanceOf(SiteOriginAuthError);
    expect(await again.auth.token(signal())).toBe('tok-retry-0000000000');
    // A refusal whose body drops is still read from its status and wait.
    const limited = new Response(new ReadableStream<Uint8Array>({ start: (c) => c.error(new TypeError('terminated')) }), {
      status: 429,
      headers: { 'retry-after': '120' }
    });
    const refused = createSiteOriginSession({
      origin: ORIGIN,
      file: FILE,
      fetch: vi.fn(async () => limited),
      read: d.read,
      write: d.write
    });
    await expect(refused.auth.token(signal())).rejects.toMatchObject({ failure: { code: 'rate_limit', retryAfterMs: 120_000 } });
  });

  it('keeps a renewed token’s predecessor in the leak check until it expires', async () => {
    let now = 1_000_000;
    const d = disk();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(issued('tok-old-000000000000', 600))
      .mockResolvedValueOnce(issued('tok-new-000000000000', 600));
    const s = createSiteOriginSession({ origin: ORIGIN, file: FILE, fetch, now: () => now, read: d.read, write: d.write });
    await s.auth.token(signal());
    now += 600_000 - RENEW_BEFORE_MS + 1;
    await s.auth.token(signal());
    // A request may still be streaming with the old one.
    expect(await s.secrets()).toEqual(expect.arrayContaining(['tok-old-000000000000', 'tok-new-000000000000']));
    // The old token expires while the file is being read: it isn't listed.
    const reading = deferred<string | null>();
    d.read.mockImplementationOnce(() => reading.promise);
    const listed = s.secrets();
    now += RENEW_BEFORE_MS;
    reading.resolve(d.store.text);
    expect(await listed).not.toContain('tok-old-000000000000');
    expect(await listed).toContain('tok-new-000000000000');
  });
});
