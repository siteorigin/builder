/**
 * A host's build tools (#3820): which packages a site with a server needs for each host, which a project lacks, the
 * versions they are added at (SiteOrigin Builder's pins), and what the author is told when they can't be added. A new
 * project has none of them (#3823).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  hostToolSpecs,
  hostToolsFailure,
  hostToolsLockProblem,
  hostToolsOf,
  hostToolsResolvedProblem,
  missingHostTools,
  seededHostToolsLock
} from '../../src/main/runtime/host-tools';
import { HOST_TOOL_PINS } from '../../src/shared/starter-packages';

/** The starter's package.json, as a new project has it. */
const lean = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/files/package.json'), 'utf8');
/** A project with every host's build tools added. */
const equipped = (() => {
  const pkg = JSON.parse(lean);
  Object.assign(pkg.devDependencies, HOST_TOOL_PINS);
  return JSON.stringify(pkg, null, 2);
})();
const without = (names: string[]) => {
  const pkg = JSON.parse(equipped);
  for (const n of names) delete pkg.devDependencies[n];
  return JSON.stringify(pkg, null, 2);
};

describe('a host’s build tools (#3820)', () => {
  it('names each host’s adapter, with Wrangler for Cloudflare, and nothing for a web server', () => {
    expect(hostToolsOf('vercel')).toEqual(['@sveltejs/adapter-vercel']);
    expect(hostToolsOf('netlify')).toEqual(['@sveltejs/adapter-netlify']);
    expect(hostToolsOf('cloudflare')).toEqual(['@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(hostToolsOf('web-server')).toEqual([]);
  });

  it('finds every host’s tools missing in a new project, none once added, and the ones a project lacks, in any section', () => {
    expect(missingHostTools(lean, 'cloudflare')).toEqual(['@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(missingHostTools(lean, 'vercel')).toEqual(['@sveltejs/adapter-vercel']);
    expect(missingHostTools(lean, 'netlify')).toEqual(['@sveltejs/adapter-netlify']);
    expect(missingHostTools(lean, 'web-server')).toEqual([]);
    for (const host of ['vercel', 'netlify', 'cloudflare', 'web-server'] as const) expect(missingHostTools(equipped, host)).toEqual([]);
    const light = without(['@sveltejs/adapter-vercel', '@sveltejs/adapter-netlify', '@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(missingHostTools(light, 'cloudflare')).toEqual(['@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(missingHostTools(light, 'vercel')).toEqual(['@sveltejs/adapter-vercel']);
    // Declared by the author as a dependency of their own: kept, never added again.
    const own = JSON.parse(light);
    own.dependencies = { wrangler: '^4.0.0' };
    expect(missingHostTools(JSON.stringify(own), 'cloudflare')).toEqual(['@sveltejs/adapter-cloudflare']);
  });

  it('asks npm for each at the exact version SiteOrigin Builder pins', () => {
    expect(hostToolSpecs(['@sveltejs/adapter-cloudflare', 'wrangler'])).toEqual([
      `@sveltejs/adapter-cloudflare@${HOST_TOOL_PINS['@sveltejs/adapter-cloudflare']}`,
      `wrangler@${HOST_TOOL_PINS.wrangler}`
    ]);
    for (const host of ['vercel', 'netlify', 'cloudflare'] as const)
      expect(hostToolSpecs(hostToolsOf(host))).toHaveLength(hostToolsOf(host).length);
    expect(() => hostToolSpecs(['left-pad'])).toThrow(/no version of left-pad/);
    // Inherited names are no pins.
    expect(() => hostToolSpecs(['toString'])).toThrow(/no version of toString/);
    expect(() => hostToolSpecs(['wrangler'], { wrangler: '^4.0.0' })).toThrow(/no version of wrangler/);
    for (const bad of ['4.0.0-..', '04.1.0', '4.1', '4.1.0-'])
      expect(() => hostToolSpecs(['wrangler'], { wrangler: bad }), bad).toThrow(/no version of wrangler/);
    expect(hostToolSpecs(['wrangler'], { wrangler: '4.169.0-beta.1+build.5' })).toEqual(['wrangler@4.169.0-beta.1+build.5']);
  });

  it('seeds the project’s lock with the reference’s packages where it has none, leaving its own and what sits under them (#3823)', () => {
    const starterLock = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/files/package-lock.json'), 'utf8');
    const reference = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/host-tools/package-lock.json'), 'utf8');
    const ref = JSON.parse(reference).packages as Record<string, unknown>;
    const seeded = JSON.parse(seededHostToolsLock(starterLock, reference));
    // A new project's lock gains every package of the reference, and keeps its own root and name.
    expect(seeded.packages).toEqual({ ...ref, '': JSON.parse(starterLock).packages[''] });
    expect(seeded.name).toBe(JSON.parse(starterLock).name);
    // The author's own version of a package stays, and nothing of the reference's goes under it.
    const mine = JSON.parse(starterLock);
    mine.packages['node_modules/@cloudflare/vite-plugin'] = {
      version: '0.1.0',
      resolved: 'https://registry.npmjs.org/@cloudflare/vite-plugin/-/vite-plugin-0.1.0.tgz',
      integrity: 'sha512-mine'
    };
    const nested = Object.keys(ref).find((p) => p.startsWith('node_modules/') && p.includes('/node_modules/', 'node_modules/'.length));
    const kept = JSON.parse(seededHostToolsLock(JSON.stringify(mine), reference)).packages;
    expect(kept['node_modules/@cloudflare/vite-plugin']).toEqual(mine.packages['node_modules/@cloudflare/vite-plugin']);
    expect(kept['node_modules/wrangler']).toEqual(ref['node_modules/wrangler']);
    expect(nested).toBeDefined();
    const parent = nested!.slice(0, nested!.lastIndexOf('/node_modules/'));
    const other = JSON.parse(starterLock);
    other.packages[parent] = { version: '0.0.1', resolved: 'https://registry.npmjs.org/x/-/x-0.0.1.tgz', integrity: 'sha512-other' };
    expect(JSON.parse(seededHostToolsLock(JSON.stringify(other), reference)).packages[nested!]).toBeUndefined();
    // The same version from another place, or with another checksum, is another package too.
    const elsewhere = JSON.parse(starterLock);
    elsewhere.packages[parent] = { ...(ref[parent] as object), integrity: 'sha512-another' };
    expect(JSON.parse(seededHostToolsLock(JSON.stringify(elsewhere), reference)).packages[nested!]).toBeUndefined();
    // The reference's own, at the same place: what sits under it is seeded.
    const same = JSON.parse(starterLock);
    same.packages[parent] = ref[parent];
    expect(JSON.parse(seededHostToolsLock(JSON.stringify(same), reference)).packages[nested!]).toEqual(ref[nested!]);
    // What can't be read, or holds no list of its packages, is left as it is.
    for (const lock of ['', 'not json', JSON.stringify({ lockfileVersion: 1, dependencies: {} })])
      expect(seededHostToolsLock(lock, reference)).toBe(lock);
    expect(seededHostToolsLock(starterLock, 'not json')).toBe(starterLock);
  });

  it('takes npm’s files only when they add what was asked, where asked, and change nothing the project had', () => {
    const light = without(['@sveltejs/adapter-vercel']);
    const spec = [`@sveltejs/adapter-vercel@${JSON.parse(equipped).devDependencies['@sveltejs/adapter-vercel']}`];
    expect(hostToolsResolvedProblem(light, equipped, spec)).toBeNull();
    expect(hostToolsResolvedProblem(light, light, spec)).toMatch(/didn’t add them/);
    // Saved as a dependency, or at another version: not as asked.
    const elsewhere = JSON.parse(light);
    elsewhere.dependencies = { '@sveltejs/adapter-vercel': JSON.parse(equipped).devDependencies['@sveltejs/adapter-vercel'] };
    expect(hostToolsResolvedProblem(light, JSON.stringify(elsewhere), spec)).toMatch(/didn’t add them/);
    expect(hostToolsResolvedProblem(light, equipped, ['@sveltejs/adapter-vercel@1.0.0'])).toMatch(/didn’t add them/);
    const changed = JSON.parse(equipped);
    changed.devDependencies.svelte = '5.0.0';
    expect(hostToolsResolvedProblem(light, JSON.stringify(changed), spec)).toMatch(/would also change “svelte”/);
    // A package the author declared moved to another section at the same version, or a peer made required.
    const own = JSON.parse(light);
    own.dependencies = { zod: '4.1.0' };
    own.peerDependencies = { svelte: '^5.0.0' };
    own.peerDependenciesMeta = { svelte: { optional: true } };
    const ownAfter = JSON.parse(JSON.stringify(own));
    ownAfter.devDependencies['@sveltejs/adapter-vercel'] = JSON.parse(equipped).devDependencies['@sveltejs/adapter-vercel'];
    expect(hostToolsResolvedProblem(JSON.stringify(own), JSON.stringify(ownAfter), spec)).toBeNull();
    const moved = JSON.parse(JSON.stringify(ownAfter));
    delete moved.dependencies.zod;
    moved.devDependencies.zod = '4.1.0';
    expect(hostToolsResolvedProblem(JSON.stringify(own), JSON.stringify(moved), spec)).toMatch(/would also change “zod”/);
    const required = JSON.parse(JSON.stringify(ownAfter));
    delete required.peerDependenciesMeta;
    expect(hostToolsResolvedProblem(JSON.stringify(own), JSON.stringify(required), spec)).toMatch(/would also change “svelte”/);
  });

  it('takes npm’s dedupe of a dependency also declared alike as an optional one', () => {
    const light = JSON.parse(without(['@sveltejs/adapter-vercel']));
    light.dependencies = { sharp: '0.34.0' };
    light.optionalDependencies = { sharp: '0.34.0' };
    const after = JSON.parse(JSON.stringify(light));
    delete after.dependencies.sharp;
    after.devDependencies['@sveltejs/adapter-vercel'] = JSON.parse(equipped).devDependencies['@sveltejs/adapter-vercel'];
    const spec = [`@sveltejs/adapter-vercel@${after.devDependencies['@sveltejs/adapter-vercel']}`];
    expect(hostToolsResolvedProblem(JSON.stringify(light), JSON.stringify(after), spec)).toBeNull();
    // npm's own rule: an optional declaration wins over a dependency of another range, which it drops.
    const ranged = JSON.parse(JSON.stringify(light));
    ranged.optionalDependencies.sharp = '^0.34.0';
    const rangedAfter = JSON.parse(JSON.stringify(after));
    rangedAfter.optionalDependencies.sharp = '^0.34.0';
    expect(hostToolsResolvedProblem(JSON.stringify(ranged), JSON.stringify(rangedAfter), spec)).toBeNull();
    // Dropped while the optional declaration changed too: a change.
    after.optionalDependencies.sharp = '0.35.0';
    expect(hostToolsResolvedProblem(JSON.stringify(light), JSON.stringify(after), spec)).toMatch(/would also change “sharp”/);
  });

  it('trusts a lock only when every package it adds or changes comes from the public npm registry, with its checksum', () => {
    const lock = (packages: Record<string, object>) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
    const kit = { version: '3.4.1', resolved: 'https://registry.npmjs.org/@sveltejs/kit/-/kit-3.4.1.tgz', integrity: 'sha512-kit' };
    const before = lock({ 'node_modules/@sveltejs/kit': kit });
    const adapter = {
      version: '7.0.5',
      resolved: 'https://registry.npmjs.org/@sveltejs/adapter-vercel/-/adapter-vercel-7.0.5.tgz',
      integrity: 'sha512-a'
    };
    expect(
      hostToolsLockProblem('vercel', before, lock({ 'node_modules/@sveltejs/kit': kit, 'node_modules/@sveltejs/adapter-vercel': adapter }))
    ).toBeNull();
    const elsewhere = lock({
      'node_modules/@sveltejs/kit': kit,
      'node_modules/@sveltejs/adapter-vercel': {
        ...adapter,
        resolved: 'https://npm.example.com/@sveltejs/adapter-vercel/-/adapter-vercel-7.0.5.tgz'
      }
    });
    expect(hostToolsLockProblem('vercel', before, elsewhere)).toMatch(
      /^npm would get @sveltejs\/adapter-vercel from somewhere other than the public npm registry.*Add @sveltejs\/adapter-vercel to package.json yourself/
    );
    expect(
      hostToolsLockProblem(
        'vercel',
        before,
        lock({ 'node_modules/@sveltejs/kit': kit, 'node_modules/@sveltejs/adapter-vercel': { ...adapter, integrity: undefined } })
      )
    ).toMatch(/other than the public npm registry/);
    // A package the project had, moved to another registry by the change, counts too; one left as it was does not.
    expect(
      hostToolsLockProblem(
        'vercel',
        before,
        lock({
          'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' },
          'node_modules/@sveltejs/adapter-vercel': adapter
        })
      )
    ).toMatch(/get @sveltejs\/kit from somewhere other/);
    // A lock with no list of its packages (lockfileVersion 1) can't be checked.
    expect(
      hostToolsLockProblem(
        'vercel',
        before,
        JSON.stringify({
          lockfileVersion: 1,
          dependencies: { '@sveltejs/adapter-vercel': { version: '7.0.5', resolved: 'https://npm.example.com/a.tgz' } }
        })
      )
    ).toMatch(/older kind, which can’t be checked/);
    const mirrored = lock({ 'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' } });
    expect(
      hostToolsLockProblem(
        'vercel',
        mirrored,
        lock({
          'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' },
          'node_modules/@sveltejs/adapter-vercel': adapter
        })
      )
    ).toBeNull();
  });

  it('says a download that could not reach the registry can be retried by publishing again', () => {
    expect(
      hostToolsFailure(
        'netlify',
        Object.assign(new Error('Installing dependencies failed (exit 1). npm error network'), { code: 'ENOTFOUND' })
      )
    ).toBe('The build tools for Netlify couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.');
    // npm told to work offline by the project's own settings: publishing again alone would fail the same way.
    expect(hostToolsFailure('vercel', Object.assign(new Error('npm error code ENOTCACHED'), { code: 'ENOTCACHED' }))).toMatch(
      /npm’s settings \(the project’s \.npmrc, or this computer’s\) tell it to work offline. Turn that off/
    );
    expect(hostToolsFailure('vercel', new Error('Installing dependencies failed (exit 1). npm error ERESOLVE'))).toBe(
      'The build tools for Vercel couldn’t be added to the project: npm error ERESOLVE. Publish again to retry.'
    );
  });
});
