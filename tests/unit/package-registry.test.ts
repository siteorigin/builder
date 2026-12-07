/**
 * What Packages asks the public npm registry (#4631): only the registry and its download counts, over HTTPS, without
 * credentials or redirects, each answer within its deadline and cap, and the cautions of what it says (deprecated,
 * very new, few downloads, install scripts), none of which stops a package being added. The permission to ask is kept
 * per project in the app's settings folder, never in the project.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '1.0.0' }, utilityProcess: {} }));

const { DOWNLOADS, PACKUMENT_MAX, REGISTRY, cautionsOf, fetchRegistryJson, registryDetails, registryResult, searchRegistry } =
  await import('../../src/main/runtime/package-registry');
const { registryConsentStore } = await import('../../src/main/runtime/registry-consent');

type Answer = Response | ((init: RequestInit) => Response | Promise<Response>);
/** A registry that answers each address as `answers` says, recording what was asked and how. */
function registry(answers: Record<string, Answer>) {
  const asked: Array<{ url: string; init: RequestInit }> = [];
  // A fixed answer is read once and sent again as new each time it is asked for.
  const bodies = new Map<string, Promise<string>>();
  const fetcher = async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const a = answers[url];
    if (!a) throw new TypeError('fetch failed');
    if (typeof a === 'function') return a(init);
    if (!bodies.has(url)) bodies.set(url, a.text());
    return new Response(await bodies.get(url)!, { status: a.status, headers: a.headers });
  };
  return { asked, fetcher };
}
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
/** A body sent in pieces of `chunk` bytes, `total` in all, without saying its length first. */
const streamed = (total: number, chunk = 256 * 1024) =>
  new Response(
    new ReadableStream({
      pull(c) {
        const sent = (this as unknown as { sent?: number }).sent ?? 0;
        if (sent >= total) return c.close();
        const n = Math.min(chunk, total - sent);
        (this as unknown as { sent: number }).sent = sent + n;
        c.enqueue(new Uint8Array(n).fill(0x20));
      }
    }),
    { status: 200 }
  );

const NOW = Date.parse('2026-12-07T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const packument = (extra: Record<string, unknown> = {}, latest: Record<string, unknown> = {}) => ({
  name: 'zod',
  'dist-tags': { latest: '4.1.0' },
  time: { created: iso(NOW - 900 * DAY) },
  versions: {
    '3.0.0': { version: '3.0.0', description: 'Old', deprecated: 'Use 4', scripts: { install: 'node-gyp rebuild' } },
    '4.1.0': {
      version: '4.1.0',
      description: 'TypeScript-first schema validation',
      license: 'MIT',
      homepage: 'https://zod.dev',
      repository: { url: 'git+https://github.com/colinhacks/zod.git' },
      ...latest
    }
  },
  ...extra
});

describe('asking the npm registry (#4631)', () => {
  it('searches the registry alone, without credentials or redirects, and keeps only names a package can have', async () => {
    const url = `${REGISTRY}-/v1/search?text=date+picker&size=10`;
    const { asked, fetcher } = registry({
      [url]: json({
        objects: [
          { package: { name: 'svelte-date-picker', version: '2.0.0', description: 'Pick dates' } },
          { package: { name: '@scope/dates', version: '1.0.0' } },
          { package: { name: '../../etc', version: '1.0.0' } },
          { package: { name: 'No Caps', version: '1.0.0' } },
          { package: { name: 'svelte-date-picker', version: '2.0.0' } },
          { package: { name: 'no-version' } }
        ]
      })
    });
    expect(await searchRegistry('  date picker ', fetcher)).toEqual([
      { name: 'svelte-date-picker', version: '2.0.0', description: 'Pick dates' },
      { name: '@scope/dates', version: '1.0.0', description: null }
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0].init).toMatchObject({ redirect: 'manual', credentials: 'omit' });
    expect(await searchRegistry('   ', fetcher)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it('refuses a redirect without following it, and any host but the registry’s', async () => {
    const target = 'https://evil.example/zod';
    const { asked, fetcher } = registry({
      [`${REGISTRY}-/v1/search?text=zod&size=10`]: new Response(null, { status: 302, headers: { location: target } })
    });
    await expect(searchRegistry('zod', fetcher)).rejects.toMatchObject({ retry: false, message: expect.stringMatching(/doesn’t follow/) });
    expect(asked.map((a) => a.url)).not.toContain(target);
    await expect(fetchRegistryJson(target, { maxBytes: 10, ms: 1000, what: 'x' }, fetcher)).rejects.toThrow(/only the public npm registry/);
    await expect(fetchRegistryJson('http://registry.npmjs.org/zod', { maxBytes: 10, ms: 1000, what: 'x' }, fetcher)).rejects.toThrow(
      /only the public npm registry/
    );
    expect(asked).toHaveLength(1);
  });

  it('stops reading a record over 4 MiB, said or not, and one that takes too long', async () => {
    const url = `${REGISTRY}big`;
    const cap = { maxBytes: PACKUMENT_MAX, ms: 5000, what: 'record of “big”' };
    let cancelled = false;
    // A body that never ends: reading stops at the cap and tells the sender to stop.
    const { fetcher } = registry({
      [url]: () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new Uint8Array(256 * 1024).fill(0x20));
            },
            cancel() {
              cancelled = true;
            }
          })
        )
    });
    // One body read straight through: the cap holds without a length to go by.
    const { fetcher: plain } = registry({ [url]: streamed(PACKUMENT_MAX + 1) });
    await expect(fetchRegistryJson(url, cap, plain)).rejects.toMatchObject({
      retry: false,
      message: expect.stringMatching(/larger than Packages reads/)
    });
    await expect(fetchRegistryJson(url, cap, fetcher)).rejects.toThrow(/larger than Packages reads/);
    expect(cancelled).toBe(true);
    // Exactly at the cap is read.
    const { fetcher: exact } = registry({ [url]: () => new Response(`"${' '.repeat(PACKUMENT_MAX - 2)}"`) });
    expect(await fetchRegistryJson(url, cap, exact)).toHaveLength(PACKUMENT_MAX - 2);
    const { fetcher: said } = registry({ [url]: new Response('{}', { headers: { 'content-length': String(PACKUMENT_MAX + 1) } }) });
    await expect(fetchRegistryJson(url, cap, said)).rejects.toThrow(/larger than Packages reads/);
    // Never answering: the deadline ends it, worth trying again.
    const { fetcher: hung } = registry({
      [url]: (init) => new Promise<Response>((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
    });
    await expect(fetchRegistryJson(url, { ...cap, ms: 30 }, hung)).rejects.toMatchObject({
      retry: true,
      message: expect.stringMatching(/took too long/)
    });
    // Offline, and the registry busy: worth trying again.
    const { fetcher: offline } = registry({});
    await expect(fetchRegistryJson(url, cap, offline)).rejects.toMatchObject({
      retry: true,
      message: expect.stringMatching(/couldn’t be reached/)
    });
    const { fetcher: busy } = registry({ [url]: new Response('', { status: 503 }) });
    await expect(fetchRegistryJson(url, cap, busy)).rejects.toMatchObject({ retry: true });
    const { fetcher: garbled } = registry({ [url]: new Response('{not json') });
    await expect(fetchRegistryJson(url, cap, garbled)).rejects.toMatchObject({ retry: false });
  });

  it('describes a package at its latest version or the one set up, with its downloads and cautions', async () => {
    const { asked, fetcher } = registry({
      [`${REGISTRY}zod`]: json(packument()),
      [`${DOWNLOADS}zod`]: json({ downloads: 31_000_000, package: 'zod' })
    });
    const latest = await registryDetails('zod', null, { fetcher, now: NOW });
    expect(latest).toEqual({
      name: 'zod',
      version: '4.1.0',
      description: 'TypeScript-first schema validation',
      license: 'MIT',
      homepage: 'https://zod.dev/',
      repository: 'https://github.com/colinhacks/zod',
      deprecated: null,
      created: iso(NOW - 900 * DAY),
      weeklyDownloads: 31_000_000,
      installScripts: false,
      cautions: [],
      missing: {}
    });
    expect(asked.every((a) => a.init.redirect === 'manual' && a.init.credentials === 'omit')).toBe(true);
    const old = await registryDetails('zod', '3.0.0', { fetcher, now: NOW });
    expect(old).toMatchObject({ version: '3.0.0', deprecated: 'Use 4', installScripts: true, cautions: ['deprecated', 'install-scripts'] });
    // A version the registry doesn't have is never described by another: what it says of the package alone is kept.
    const unknown = await registryDetails('zod', '9.9.9', { fetcher, now: NOW });
    expect(unknown).toMatchObject({ version: null, deprecated: null, installScripts: null, weeklyDownloads: 31_000_000, cautions: [] });
    expect(unknown.missing.record).toBe('The npm registry has no version 9.9.9 of “zod”.');
    // A native build counts as an install script, as npm runs one for it.
    const { fetcher: native } = registry({
      [`${REGISTRY}zod`]: json(packument({}, { gypfile: true })),
      [`${DOWNLOADS}zod`]: json({ downloads: 31_000_000 })
    });
    expect(await registryDetails('zod', null, { fetcher: native, now: NOW })).toMatchObject({
      installScripts: true,
      cautions: ['install-scripts']
    });
  });

  it('asks for a scoped package’s record and downloads at their own addresses', async () => {
    const { asked, fetcher } = registry({
      [`${REGISTRY}@scope%2fcharts`]: json({ ...packument(), name: '@scope/charts' }),
      [`${DOWNLOADS}@scope/charts`]: json({ downloads: 900 })
    });
    expect(await registryDetails('@scope/charts', null, { fetcher, now: NOW })).toMatchObject({ weeklyDownloads: 900, missing: {} });
    expect(asked.map((a) => a.url).sort()).toEqual([`${DOWNLOADS}@scope/charts`, `${REGISTRY}@scope%2fcharts`]);
    await expect(registryDetails('../../etc', null, { fetcher })).rejects.toThrow(/isn’t a package name/);
    expect(asked).toHaveLength(2);
  });

  it('gives each caution at its threshold, and none it can’t know', () => {
    const base = {
      name: 'x',
      version: '1.0.0',
      description: null,
      license: null,
      homepage: null,
      repository: null,
      deprecated: null,
      created: iso(NOW - 14 * DAY),
      weeklyDownloads: 500,
      installScripts: false,
      missing: {}
    };
    expect(cautionsOf(base, NOW)).toEqual([]);
    expect(cautionsOf({ ...base, created: iso(NOW - 14 * DAY + 1), weeklyDownloads: 499 }, NOW)).toEqual(['very-new', 'few-downloads']);
    expect(cautionsOf({ ...base, deprecated: 'gone', installScripts: true }, NOW)).toEqual(['deprecated', 'install-scripts']);
    expect(cautionsOf({ ...base, created: null, weeklyDownloads: null, installScripts: null }, NOW)).toEqual([]);
  });

  it('shows what it could read when the record is too large or the downloads are missing, and nothing for a package the registry hasn’t', async () => {
    // Too large to read: the version's own manifest says the rest, all but when the package was first published.
    const huge = registry({
      [`${REGISTRY}huge`]: new Response('{}', { headers: { 'content-length': String(PACKUMENT_MAX + 1) } }),
      [`${REGISTRY}huge/latest`]: json({
        name: 'huge',
        version: '9.0.0',
        deprecated: 'Moved',
        scripts: { preinstall: 'x' },
        license: 'MIT'
      }),
      [`${REGISTRY}huge/1.0.0`]: json({ name: 'huge', version: '1.0.0' }),
      [`${DOWNLOADS}huge`]: json({ downloads: 12 })
    });
    const d = await registryDetails('huge', null, { fetcher: huge.fetcher, now: NOW });
    expect(d).toMatchObject({
      version: '9.0.0',
      created: null,
      weeklyDownloads: 12,
      installScripts: true,
      deprecated: 'Moved',
      license: 'MIT',
      cautions: ['deprecated', 'few-downloads', 'install-scripts']
    });
    expect(d.missing).toEqual({
      record: 'The npm registry’s record of “huge” is larger than Packages reads, so when it was first published is unknown.'
    });
    expect(await registryDetails('huge', '1.0.0', { fetcher: huge.fetcher, now: NOW })).toMatchObject({
      version: '1.0.0',
      installScripts: false
    });
    // Neither readable: what the record would say is unknown, and asking again may bring the manifest.
    const hugeOffline = registry({
      [`${REGISTRY}huge`]: new Response('{}', { headers: { 'content-length': String(PACKUMENT_MAX + 1) } }),
      [`${DOWNLOADS}huge`]: json({ downloads: 12 })
    });
    const h = await registryDetails('huge', null, { fetcher: hugeOffline.fetcher, now: NOW });
    expect(h).toMatchObject({ version: null, installScripts: null, cautions: ['few-downloads'], missing: { retry: true } });
    expect(h.missing.record).toMatch(/larger than Packages reads/);
    const noCount = registry({ [`${REGISTRY}zod`]: json(packument({ time: { created: iso(NOW - DAY) } })) });
    const n = await registryDetails('zod', null, { fetcher: noCount.fetcher, now: NOW });
    expect(n).toMatchObject({ weeklyDownloads: null, cautions: ['very-new'], missing: { retry: true } });
    expect(n.missing.downloads).toMatch(/couldn’t be reached/);
    const gone = registry({ [`${REGISTRY}nope`]: new Response('{}', { status: 404 }), [`${DOWNLOADS}nope`]: json({ downloads: 0 }) });
    expect(await registryResult(() => registryDetails('nope', null, { fetcher: gone.fetcher }))).toEqual({
      ok: false,
      retry: false,
      message: 'The npm registry has no record of “nope”.'
    });
    // Offline: nothing to show, and worth trying again.
    const offline = registry({});
    expect(await registryResult(() => registryDetails('zod', null, { fetcher: offline.fetcher }))).toMatchObject({
      ok: false,
      retry: true
    });
  });
});

describe('the permission to ask the registry (#4631)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const store = () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-registry-consent-'));
    dirs.push(dir);
    const file = join(dir, 'npm-registry-consent.json');
    return { file, consent: registryConsentStore(() => file) };
  };

  it('is kept per project, in a file only the author can read, and taken back', async () => {
    const { file, consent } = store();
    expect(await consent.allowed('a')).toBe(false);
    await Promise.all([consent.set('a', true), consent.set('b', true), consent.set('c', true)]);
    expect(await consent.allowed('a')).toBe(true);
    expect(await consent.allowed('b')).toBe(true);
    expect(await consent.allowed('d')).toBe(false);
    await consent.set('a', false);
    expect(await consent.allowed('a')).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ projects: ['b', 'c'] });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // A second store over the same file (another window) sees it.
    expect(await registryConsentStore(() => file).allowed('b')).toBe(true);
    expect(await consent.allowed('')).toBe(false);
  });

  it('allows nothing from a file that can’t be read', async () => {
    const { file, consent } = store();
    writeFileSync(file, '{ not json');
    expect(await consent.allowed('a')).toBe(false);
    await consent.set('a', true);
    expect(await consent.allowed('a')).toBe(true);
    expect(existsSync(file)).toBe(true);
  });
});
