/**
 * The security check of a project's packages (#4632): never `npm audit`, only the real names and exact versions that
 * package-lock.json resolves from the public registry's own tarballs, posted once to npm's bulk advisories endpoint.
 * Packages from another registry (by address or by npm settings), a folder, Git or a workspace are counted and never
 * named; what npm answers is read for the packages and versions sent alone.
 */
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '1.0.0' }, utilityProcess: {} }));

const { ADVISORIES, advisoryQuery, fetchAdvisories, provenance, readAdvisories, registryOverrides } =
  await import('../../src/main/runtime/package-advisories');

const tarball = (name: string, version: string) =>
  `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`;

/** A lock of npm 7's format or later with `packages`, under a root that names the project. */
const lockOf = (packages: Record<string, unknown>) =>
  JSON.stringify({
    name: 'secret-client-site',
    lockfileVersion: 3,
    packages: { '': { name: 'secret-client-site', version: '1.0.0', workspaces: ['packages/*'] }, ...packages }
  });

const MIXED = lockOf({
  'node_modules/lodash': { version: '4.17.20', resolved: tarball('lodash', '4.17.20') },
  'node_modules/@sveltejs/kit': { version: '2.5.0', resolved: tarball('@sveltejs/kit', '2.5.0') },
  // The same package nested at another version, and again at the same one: each pair once.
  'node_modules/svelte-thing/node_modules/lodash': { version: '4.17.21', resolved: tarball('lodash', '4.17.21') },
  'node_modules/other/node_modules/lodash': { version: '4.17.20', resolved: tarball('lodash', '4.17.20') },
  // An alias goes by its real name, its tarball the real package's.
  'node_modules/my-fmt': { name: 'actual-formatter', version: '1.2.0', resolved: tarball('actual-formatter', '1.2.0') },
  // A private registry's package, by its address; its tarball named like the public one's but at another host.
  'node_modules/@acme/internal': { version: '3.0.0', resolved: 'https://npm.acme.test/@acme/internal/-/internal-3.0.0.tgz' },
  'node_modules/@acme/look-alike': { version: '1.0.0', resolved: 'https://registry.npmjs.org.acme.test/@acme/look-alike/-/x-1.0.0.tgz' },
  // A tarball of another package than the one named, or with credentials: not confirmed public.
  'node_modules/renamed': { version: '1.0.0', resolved: tarball('lodash', '1.0.0') },
  'node_modules/tokened': { version: '1.0.0', resolved: `${tarball('tokened', '1.0.0')}?token=s3cret` },
  'node_modules/signed-in': { version: '1.0.0', resolved: tarball('signed-in', '1.0.0').replace('https://', 'https://me:pw@') },
  // No `resolved`: where it came from can't be told.
  'node_modules/unknown-source': { version: '1.0.0' },
  'node_modules/bundled': { version: '1.0.0', inBundle: true },
  'node_modules/from-git': { version: '1.0.0', resolved: 'git+ssh://git@github.com/acme/from-git.git#abc123' },
  'node_modules/local-dir': { resolved: '../local-dir', link: true },
  'node_modules/local-tgz': { version: '1.0.0', resolved: 'file:../local-tgz-1.0.0.tgz' },
  // A workspace and the link to it: one workspace.
  'packages/site-kit': { name: '@acme/site-kit', version: '0.1.0' },
  'node_modules/@acme/site-kit': { resolved: 'packages/site-kit', link: true },
  // Not a version the registry has.
  'node_modules/range-only': { version: '^1.0.0', resolved: tarball('range-only', '1.0.0') }
});

describe('what the security check sends (#4632)', () => {
  it('sends only public registry packages, by real name and exact version, and counts the rest by where they come from', () => {
    const q = advisoryQuery(MIXED);
    expect(q.packages).toEqual({
      '@sveltejs/kit': ['2.5.0'],
      'actual-formatter': ['1.2.0'],
      lodash: ['4.17.20', '4.17.21']
    });
    expect(q.skipped).toEqual({ private: 2, local: 2, git: 1, workspace: 1, unverified: 6 });
    expect(q.over).toBe(0);
    // Nothing of the project itself: not its name, nor a path, nor a private package's name.
    const sent = JSON.stringify(q.packages);
    for (const secret of ['secret-client-site', '@acme', 'from-git', 'local-dir', 'unknown-source', 'my-fmt', 'site-kit', 'signed-in'])
      expect(sent).not.toContain(secret);
  });

  it('treats a package npm settings send to another registry as private, though the lock records the public address', () => {
    const all = registryOverrides(['registry=https://npm.acme.test/\n']);
    expect(all.all).toBe(true);
    expect(advisoryQuery(MIXED, all).packages).toEqual({});
    const scoped = registryOverrides([null, '@sveltejs:registry=https://mirror.acme.test/\n//npm.acme.test/:_authToken=x\n']);
    expect(scoped).toEqual({ all: false, scopes: new Set(['@sveltejs']) });
    expect(Object.keys(advisoryQuery(MIXED, scoped).packages)).toEqual(['actual-formatter', 'lodash']);
    // The public registry named as such is no other registry, spaces, case and comments as npm reads them.
    expect(
      registryOverrides(['registry=https://registry.npmjs.org/ # the public one\n@A:Registry = https://registry.npmjs.org/\n'])
    ).toEqual({ all: false, scopes: new Set() });
    expect(registryOverrides(['; registry=https://npm.acme.test/\n# registry=https://npm.acme.test/\n']).all).toBe(false);
    expect(registryOverrides(['@Acme:registry = https://npm.acme.test/ ; ours\n'])).toEqual({ all: false, scopes: new Set(['@acme']) });
    expect(registryOverrides(['registry=https://npm.acme.test/ ; ours\n']).all).toBe(true);
    expect(registryOverrides(['color=false\rregistry=https://npm.acme.test/']).all).toBe(true);
    expect(registryOverrides(['color=false\nsave-exact\n']).all).toBe(false);
    // Settings that choose no registry are read whatever they hold, a Windows path included.
    expect(registryOverrides(['cafile=C:\\certs\\company.pem\nsave-exact=true\n//npm.pkg.github.com/:_authToken=${NPM_TOKEN}\n']).all).toBe(
      false
    );
    // A scope's registry in a shape npm reads but this doesn't may be any scope's.
    expect(registryOverrides(['scope=acme:team\n@acme:team:registry=https://mirror.example/\n']).all).toBe(true);
    // A line npm could read another way (quoted, escaped, naming a variable) may send packages anywhere; never guessed.
    for (const line of [
      '"registry" = "https://npm.acme.test/"',
      '@a:registry = "https://registry.npmjs.org/"',
      "'@Acme:registry' = https://npm.acme.test/",
      '"\\u0072egistry"=https://npm.acme.test/',
      'registry=https://registry.npmjs.org\\;@private.example/../',
      'scope="\'acme\'"',
      '${KEY}=x',
      '@acme:registry=${REG}',
      '"//${PRIVATE_HOST}/:_authToken"=${NPM_TOKEN}'
    ])
      expect(registryOverrides([`${line}\n`], { KEY: 'color', REG: 'https://registry.npmjs.org/' }).all, line).toBe(true);
    // So may one loading settings from another file.
    for (const line of ['userconfig=~/company.npmrc', 'globalconfig=/etc/npmrc', 'prefix=/opt/company'])
      expect(registryOverrides([`${line}\n`]).all, line).toBe(true);
    // A registry's own settings choose none.
    expect(registryOverrides(['//npm.acme.test/:_authToken=${NPM_TOKEN}\n']).all).toBe(false);
    // `scope=` makes its registry every unscoped package's too, wherever either is set.
    expect(registryOverrides(['scope=acme\n@acme:registry=https://npm.acme.test/\n', 'scope=other # theirs\n']).all).toBe(true);
    expect(registryOverrides(['scope=acme\n']).all).toBe(false);
    // So do npm's variables, `_` read as `-`.
    expect(registryOverrides([], { npm_config_registry: 'https://npm.acme.test/' }).all).toBe(true);
    expect(registryOverrides([], { 'npm_config_@acme_team:registry': 'https://npm.acme.test/' }).scopes).toEqual(new Set(['@acme-team']));
    expect(registryOverrides([], { npm_config_registry: '${REG}', REG: 'https://registry.npmjs.org/' }).all).toBe(true);
    expect(registryOverrides([], { npm_config_userconfig: '/elsewhere/.npmrc' }).all).toBe(true);
    expect(registryOverrides([], { 'npm_config_${KEY}': 'https://npm.acme.test/' }).all).toBe(true);
    expect(registryOverrides([], { npm_config_cafile: 'C:\\certs\\company.pem' }).all).toBe(false);
    expect(registryOverrides([], { NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/', HOME: '/x' }).all).toBe(false);
    expect(provenance({ resolved: tarball('zod', '4.0.0') }, 'zod', { all: false, scopes: new Set(['@x']) })).toBe('public');
  });

  it('counts a folder the lock installs from as local unless the project declares it a workspace', () => {
    const lock = (workspaces?: unknown) =>
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'site', workspaces },
          'vendor/lib': { version: '1.0.0' },
          'node_modules/lib': { resolved: 'vendor/lib', link: true },
          'packages/ui': { version: '1.0.0' },
          'node_modules/ui': { resolved: 'packages/ui', link: true }
        }
      });
    expect(advisoryQuery(lock()).skipped).toMatchObject({ workspace: 0, local: 2 });
    expect(advisoryQuery(lock(['packages/*'])).skipped).toMatchObject({ workspace: 1, local: 1 });
    expect(advisoryQuery(lock({ packages: ['./packages/**'] })).skipped).toMatchObject({ workspace: 1, local: 1 });
    expect(advisoryQuery(lock(['packages/**/ui'])).skipped).toMatchObject({ workspace: 1, local: 1 });
    expect(advisoryQuery(lock(['packages/*', '!packages/ui'])).skipped).toMatchObject({ workspace: 0, local: 2 });
  });

  it('refuses a lock it can’t read, or one too old to list what is set up, without sending anything', async () => {
    expect(() => advisoryQuery('{')).toThrow(/can’t be read/);
    expect(() => advisoryQuery(JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.0.0' } } }))).toThrow(/older format/);
    const fetcher = vi.fn();
    expect(await fetchAdvisories(advisoryQuery(lockOf({})), fetcher)).toEqual({ advisories: [], unreadable: 0 });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('what npm answers (#4632)', () => {
  it('posts the query once, as JSON and nothing else, and reads advisories for what was sent alone', async () => {
    const asked: Array<{ url: string; init: RequestInit }> = [];
    const answer = {
      lodash: [
        {
          id: 1,
          severity: 'high',
          title: 'Prototype pollution',
          url: 'https://github.com/advisories/GHSA-1',
          vulnerable_versions: '<4.17.21'
        },
        { id: 2, severity: 'moderate', title: 'ReDoS', url: 'javascript:alert(1)', vulnerable_versions: '<4.17.22' },
        // Unreadable: no range, a severity npm doesn't use.
        { id: 3, severity: 'high', title: 'No range' },
        { id: 4, severity: 'apocalyptic', title: 'Odd', vulnerable_versions: '*' }
      ],
      '@sveltejs/kit': [
        { id: 5, severity: 'critical', title: 'XSS', url: 'https://github.com/advisories/GHSA-5', vulnerable_versions: '>=2.0.0 <2.5.1' }
      ],
      // Of a package not sent: passed over.
      'not-sent': [{ id: 6, severity: 'critical', title: 'Elsewhere', vulnerable_versions: '*' }]
    };
    const fetcher = async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return new Response(JSON.stringify(answer), { status: 200 });
    };
    const q = advisoryQuery(MIXED);
    const r = await fetchAdvisories(q, fetcher);
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toBe(ADVISORIES);
    expect(asked[0].init).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit' });
    expect(JSON.parse(String(asked[0].init.body))).toEqual(q.packages);
    expect(r.unreadable).toBe(2);
    expect(r.advisories).toEqual([
      expect.objectContaining({
        name: '@sveltejs/kit',
        severity: 'critical',
        versions: ['2.5.0'],
        url: 'https://github.com/advisories/GHSA-5'
      }),
      expect.objectContaining({ name: 'lodash', severity: 'high', versions: ['4.17.20'], title: 'Prototype pollution', id: '1' }),
      // Both versions sent are in its range; its link is no web address, so none is given.
      expect.objectContaining({ name: 'lodash', severity: 'moderate', versions: ['4.17.20', '4.17.21'], url: null })
    ]);
  });

  it('reads an answer that isn’t a list of advisories as unreadable, never as none', () => {
    expect(readAdvisories({ lodash: 'nope' }, { lodash: ['1.0.0'] })).toEqual({ advisories: [], unreadable: 1 });
    expect(readAdvisories({ lodash: [{ severity: 'low', vulnerable_versions: '<0.1.0' }] }, { lodash: ['1.0.0'] })).toEqual({
      advisories: [],
      unreadable: 0
    });
  });

  it('refuses a redirect, and an answer that isn’t an object', async () => {
    const q = advisoryQuery(MIXED);
    await expect(
      fetchAdvisories(q, async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } }))
    ).rejects.toThrow(/doesn’t follow/);
    await expect(fetchAdvisories(q, async () => new Response('[]', { status: 200 }))).rejects.toThrow(/can’t read/);
  });
});
