/**
 * Checking a project's own packages for updates (#4632): each one's latest version on the public npm registry, at most
 * four asked at once and all within one budget, how far it is from the version set up (patch, minor, or a major one
 * that leaves its line of releases), and every package that couldn't be asked about named, never taken for current.
 */
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectPackage } from '@shared/api';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '1.0.0' }, utilityProcess: {} }));

const { checkUpdates, releasesAddress, updatable, updateKind, UPDATE_BUDGET_MS, UPDATE_CONCURRENCY } =
  await import('../../src/main/runtime/package-updates');
const { packageDiff } = await import('../../src/main/runtime/package-review');

const pkg = (name: string, installed: string | null, extra: Partial<ProjectPackage> = {}): ProjectPackage => ({
  name,
  wanted: installed ? `^${installed}` : '^1.0.0',
  section: 'dependencies',
  installed,
  tool: false,
  description: null,
  license: null,
  homepage: null,
  repository: null,
  installScripts: false,
  warnings: [],
  ...extra
});
const tarball = (name: string, version: string) =>
  `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`;
/** A lock that resolves each package to its version from the public registry. */
const lockFor = (packages: ProjectPackage[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {},
      ...Object.fromEntries(
        packages
          .filter((p) => p.installed)
          .map((p) => [`node_modules/${p.name}`, { version: p.installed, resolved: tarball(p.name, p.installed!) }])
      ),
      ...extra
    }
  });
const latestUrl = (name: string) => `https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('how far an update goes (#4632)', () => {
  it('tells patch, minor and major apart, a new minor below 1.0 and any change below 0.1 being major', () => {
    expect(updateKind('1.7.0', '1.7.3')).toBe('patch');
    expect(updateKind('1.7.0', '1.8.0')).toBe('minor');
    expect(updateKind('1.7.0', '2.0.0')).toBe('major');
    expect(updateKind('0.4.2', '0.4.5')).toBe('patch');
    expect(updateKind('0.4.2', '0.5.0')).toBe('major');
    expect(updateKind('0.0.3', '0.0.4')).toBe('major');
    // Not newer: no update.
    expect(updateKind('2.0.0', '1.9.0')).toBeNull();
    expect(updateKind('2.0.0', '2.0.0')).toBeNull();
    expect(updateKind('2.1.0-beta.1', '2.0.0')).toBeNull();
  });

  it('marks the same breaking changes in a reviewed change, however high a minor goes below 1.0', () => {
    const files = (v: string) => ({
      'package.json': JSON.stringify({ dependencies: { a: v } }),
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/a': { version: v } } })
    });
    expect(packageDiff(files('0.1000.0'), files('1.0.0'))).toEqual([expect.objectContaining({ major: true })]);
    expect(packageDiff(files('0.0.3'), files('0.0.4'))).toEqual([expect.objectContaining({ major: true })]);
    expect(packageDiff(files('1.2.0'), files('1.9.9'))).toEqual([expect.objectContaining({ major: false })]);
  });

  it('links releases to a GitHub repository’s releases, else the package’s versions on npm', () => {
    expect(releasesAddress('zod', 'git+https://github.com/colinhacks/zod.git')).toBe('https://github.com/colinhacks/zod/releases');
    expect(releasesAddress('zod', { url: 'github:colinhacks/zod' })).toBe('https://github.com/colinhacks/zod/releases');
    expect(releasesAddress('@a/b', 'https://gitlab.com/a/b')).toBe('https://www.npmjs.com/package/@a/b?activeTab=versions');
    expect(releasesAddress('c', null)).toBe('https://www.npmjs.com/package/c?activeTab=versions');
  });
});

describe('which packages a check asks about (#4632)', () => {
  it('asks only about the project’s own registry packages, set up at the version the lock resolves from the public registry', () => {
    const own = [pkg('zod', '4.1.0'), pkg('@scope/kit', '2.0.0')];
    const packages = [
      ...own,
      pkg('svelte', '5.0.0', { tool: true }),
      pkg('not-set-up', null),
      pkg('aliased', '1.0.0', { wanted: 'npm:other@^1.0.0' }),
      pkg('from-git', '1.0.0', { wanted: 'github:a/from-git' }),
      pkg('private-one', '1.0.0'),
      pkg('drifted', '1.1.0')
    ];
    const lock = lockFor(own, {
      'node_modules/private-one': { version: '1.0.0', resolved: 'https://npm.acme.test/private-one/-/private-one-1.0.0.tgz' },
      'node_modules/drifted': { version: '1.0.0', resolved: tarball('drifted', '1.0.0') }
    });
    const r = updatable(packages, lock);
    expect(r.asked.map((p) => p.name)).toEqual(['zod', '@scope/kit']);
    // The website's tools are never counted; every other package of the project's is.
    expect(r.skipped).toBe(5);
    // npm settings that send the scope elsewhere keep its packages from the public registry.
    expect(updatable(packages, lock, { all: false, scopes: new Set(['@scope']) }).asked.map((p) => p.name)).toEqual(['zod']);
    // A lock that can't be read asks about none.
    expect(updatable(packages, '{').asked).toEqual([]);
  });
});

describe('checking for updates (#4632)', () => {
  it('asks at most 4 at once and takes 90 seconds at most, as the issue sets', () => {
    expect(UPDATE_CONCURRENCY).toBe(4);
    expect(UPDATE_BUDGET_MS).toBe(90_000);
  });

  it('asks at most four at once, and names each package it couldn’t check', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', '@s/f'];
    const packages = names.map((n) => pkg(n, '1.0.0'));
    const waiting: Array<() => void> = [];
    let inFlight = 0;
    let most = 0;
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((r) => waiting.push(r));
      inFlight--;
      if (url === latestUrl('c')) return new Response('busy', { status: 503 });
      const name = names.find((n) => latestUrl(n) === url)!;
      return json({ name, version: name === 'd' ? '1.0.0' : name === 'e' ? '2.0.0' : '1.1.0', repository: 'github:o/r' });
    };
    const check = checkUpdates(packages, lockFor(packages), { fetcher, now: () => 42 });
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    expect(most).toBe(4);
    while (asked.length < names.length || waiting.length) {
      waiting.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    const r = await check;
    expect(most).toBe(4);
    expect(asked).toContain(latestUrl('@s/f'));
    expect(r).toEqual({
      checkedAt: 42,
      updates: [
        { name: 'e', installed: '1.0.0', latest: '2.0.0', kind: 'major', releases: 'https://github.com/o/r/releases' },
        { name: '@s/f', installed: '1.0.0', latest: '1.1.0', kind: 'minor', releases: 'https://github.com/o/r/releases' },
        { name: 'a', installed: '1.0.0', latest: '1.1.0', kind: 'minor', releases: 'https://github.com/o/r/releases' },
        { name: 'b', installed: '1.0.0', latest: '1.1.0', kind: 'minor', releases: 'https://github.com/o/r/releases' }
      ],
      current: 1,
      failed: [{ name: 'c', message: expect.stringMatching(/busy/) }],
      skipped: 0,
      timedOut: false
    });
  });

  it('keeps what it found when its time runs out, the rest named as not checked', async () => {
    const packages = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => pkg(n, '1.0.0'));
    const fetcher = async (url: string, init: RequestInit) => {
      if (url === latestUrl('a')) return json({ name: 'a', version: '1.0.1' });
      if (url === latestUrl('b')) return new Response('gone', { status: 404 });
      // The rest never answer, until stopped.
      return new Promise<Response>((_r, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    };
    const r = await checkUpdates(packages, lockFor(packages), { fetcher, budgetMs: 200 });
    expect(r.updates).toEqual([expect.objectContaining({ name: 'a', kind: 'patch' })]);
    expect(r.timedOut).toBe(true);
    expect(r.failed.map((f) => f.name)).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect(r.failed[0].message).toMatch(/has no latest version/);
    expect(r.failed.slice(1).every((f) => /ran out of time/.test(f.message))).toBe(true);
  });

  it('passes over a prerelease tagged latest, and one ahead of it is current', async () => {
    const packages = [pkg('pre', '1.0.0'), pkg('ahead', '3.0.0-rc.1'), pkg('wrong', '1.0.0')];
    const fetcher = async (url: string) =>
      url === latestUrl('pre')
        ? json({ name: 'pre', version: '2.0.0-beta.1' })
        : url === latestUrl('ahead')
          ? json({ name: 'ahead', version: '2.9.0' })
          : json({ name: 'something-else', version: '9.0.0' });
    const r = await checkUpdates(packages, lockFor(packages), { fetcher });
    expect(r).toMatchObject({ updates: [], current: 1, skipped: 1, failed: [{ name: 'wrong' }] });
  });

  it('stops when told to, giving no answer', async () => {
    const packages = [pkg('a', '1.0.0')];
    const stop = new AbortController();
    const fetcher = async (_url: string, init: RequestInit) =>
      new Promise<Response>((_r, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    const check = checkUpdates(packages, lockFor(packages), { fetcher, signal: stop.signal });
    stop.abort();
    await expect(check).rejects.toThrow();
  });
});
