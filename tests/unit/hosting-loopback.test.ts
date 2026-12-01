/**
 * The listener a host's sign-in comes back to (#2632, src/main/hosting/loopback.ts): on 127.0.0.1 only, on the first
 * free registered port, answering its callback path once and only with this sign-in's `state`, and closed on its
 * answer, a cancellation or a timeout, with nothing left listening.
 */
import { createServer, request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { LoopbackError, startLoopback, type LoopbackOptions } from '../../src/main/hosting/loopback';

const STATE = 'state-abc_123';
const PATH = '/oauth/cloudflare/callback';

/** Ports free on this machine just now, found by listening on 0 and letting go. */
async function freePorts(n: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: n }, () => new Promise<Server>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => resolve(s)); })));
  const ports = servers.map((s) => (s.address() as { port: number }).port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

const holders: Server[] = [];
/** Another program on `port`. */
const occupy = (port: number) =>
  new Promise<void>((resolve) => {
    const s = createServer();
    holders.push(s);
    s.listen(port, '127.0.0.1', () => resolve());
  });
afterEach(async () => {
  await Promise.all(holders.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** A GET to the listener, as a browser makes it (Host is the address it was sent to unless `host` says otherwise). */
function get(port: number, path: string, o: { method?: string; host?: string } = {}): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { Host: o.host ?? `127.0.0.1:${port}` }, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Whether anything accepts a connection on `port`. */
const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.end();
  });

const start = (ports: number[], o: Partial<LoopbackOptions> = {}) => startLoopback({ ports, path: PATH, state: STATE, hostLabel: 'Cloudflare', ...o });
const reason = (p: Promise<unknown>) => p.then(() => 'resolved', (e) => (e instanceof LoopbackError ? e.reason : String(e)));

describe('the sign-in loopback listener', () => {
  it('listens on 127.0.0.1 at the first registered port, takes the code with the right state once, and closes', async () => {
    const [a, b] = await freePorts(2);
    const lb = await start([a, b]);
    expect(lb.port).toBe(a);
    expect(lb.redirectUri).toBe(`http://127.0.0.1:${a}${PATH}`);
    const ok = await get(a, `${PATH}?code=the-code&state=${STATE}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatch(/Return to SiteOrigin Builder/);
    // Nothing from anywhere else: no script, stylesheet, image or font, and a policy that allows none.
    expect(ok.body).not.toMatch(/<script|<link|<img|src=|url\(/i);
    expect(ok.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['referrer-policy']).toBe('no-referrer');
    await expect(lb.code).resolves.toBe('the-code');
    expect(await listening(a)).toBe(false);
  });

  it('refuses a callback with a wrong or missing state, and goes on waiting for its own', async () => {
    const [a] = await freePorts(1);
    const lb = await start([a]);
    for (const q of [`code=x&state=wrong`, `code=x`, `code=x&state=${STATE}&state=other`, `code=x&state=`]) {
      const r = await get(a, `${PATH}?${q}`);
      expect(r.status).toBe(400);
      expect(r.body).toMatch(/Return to SiteOrigin Builder/);
    }
    const settled = await Promise.race([lb.code.then(() => 'settled', () => 'settled'), new Promise((r) => setTimeout(() => r('waiting'), 50))]);
    expect(settled).toBe('waiting');
    expect((await get(a, `${PATH}?code=real&state=${STATE}`)).status).toBe(200);
    await expect(lb.code).resolves.toBe('real');
  });

  it('answers only its callback path, with GET, at its own address', async () => {
    const [a] = await freePorts(1);
    const lb = await start([a]);
    expect((await get(a, '/')).status).toBe(404);
    expect((await get(a, '/favicon.ico')).status).toBe(404);
    expect((await get(a, `${PATH}/x?code=c&state=${STATE}`)).status).toBe(404);
    expect((await get(a, `${PATH}?code=c&state=${STATE}`, { method: 'POST' })).status).toBe(405);
    // Reached under another name (DNS rebinding): refused before anything is read.
    expect((await get(a, `${PATH}?code=c&state=${STATE}`, { host: `evil.example:${a}` })).status).toBe(400);
    expect((await get(a, `${PATH}?code=c&state=${STATE}`, { host: `localhost:${a}` })).status).toBe(400);
    lb.close();
    expect(await reason(lb.code)).toBe('cancelled');
  });

  it('ends the sign-in when the host sends back a refusal with the right state', async () => {
    const [a] = await freePorts(1);
    const lb = await start([a]);
    const r = await get(a, `${PATH}?error=access_denied&state=${STATE}`);
    expect(r.status).toBe(400);
    expect(r.body).toMatch(/declined/);
    const e = await lb.code.catch((x) => x);
    expect(e).toBeInstanceOf(LoopbackError);
    expect(e).toMatchObject({ reason: 'denied', hostError: 'access_denied' });
    expect(await listening(a)).toBe(false);
  });

  it('moves on to the next registered port when one is taken', async () => {
    const [a, b, c] = await freePorts(3);
    await occupy(a);
    await occupy(b);
    const lb = await start([a, b, c]);
    expect(lb.port).toBe(c);
    expect(lb.redirectUri).toBe(`http://127.0.0.1:${c}${PATH}`);
    lb.close();
    await lb.code.catch(() => undefined);
  });

  it('says every port is busy when every registered port is taken', async () => {
    const [a, b] = await freePorts(2);
    await occupy(a);
    await occupy(b);
    expect(await reason(start([a, b]))).toBe('ports-busy');
  });

  it('closes, leaving nothing listening, when the app calls it off', async () => {
    const [a] = await freePorts(1);
    const abort = new AbortController();
    const lb = await start([a], { signal: abort.signal });
    expect(await listening(a)).toBe(true);
    abort.abort();
    expect(await reason(lb.code)).toBe('cancelled');
    expect(await listening(a)).toBe(false);
    // Called off before it starts: it never listens.
    expect(await reason(start([a], { signal: abort.signal }))).toBe('cancelled');
    expect(await listening(a)).toBe(false);
  });

  it('gives up, leaving nothing listening, when no answer comes in time', async () => {
    const [a] = await freePorts(1);
    const lb = await start([a], { timeoutMs: 30 });
    expect(await reason(lb.code)).toBe('timeout');
    expect(await listening(a)).toBe(false);
  });

  it('answers a callback that comes after it ended as ended, never with a second code', async () => {
    const [a] = await freePorts(1);
    // A keep-alive connection held open by the browser is closed with the listener.
    const lb = await start([a]);
    await get(a, `${PATH}?code=first&state=${STATE}`);
    await expect(lb.code).resolves.toBe('first');
    await expect(get(a, `${PATH}?code=second&state=${STATE}`)).rejects.toThrow();
  });
});

describe('a sign-in whose state is known only once the port is', () => {
  it('refuses every callback until its state is set, then takes the one that brings it back', async () => {
    const [a] = await freePorts(1);
    const lb = await startLoopback({ ports: [a], path: PATH, hostLabel: 'Netlify' });
    expect((await get(a, `${PATH}?code=early&state=${STATE}`)).status).toBe(400);
    lb.expectState(STATE);
    expect(() => lb.expectState('another')).toThrow();
    expect((await get(a, `${PATH}?code=later&state=${STATE}`)).status).toBe(200);
    await expect(lb.code).resolves.toBe('later');
  });
});
