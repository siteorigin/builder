/**
 * A host's build tools (#3820): which packages a site with a server needs for each host, which a project lacks, the
 * versions they are added at (the app's starter's), and what the author is told when they can't be added.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostToolSpecs, hostToolsFailure, hostToolsLockProblem, hostToolsOf, hostToolsResolvedProblem, missingHostTools } from '../../src/main/runtime/host-tools';

const starter = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/files/package.json'), 'utf8');
const without = (names: string[]) => {
  const pkg = JSON.parse(starter);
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

  it('finds nothing missing in today’s starter, and the ones a lighter project lacks, in any section', () => {
    for (const host of ['vercel', 'netlify', 'cloudflare', 'web-server'] as const) expect(missingHostTools(starter, host)).toEqual([]);
    const light = without(['@sveltejs/adapter-vercel', '@sveltejs/adapter-netlify', '@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(missingHostTools(light, 'cloudflare')).toEqual(['@sveltejs/adapter-cloudflare', 'wrangler']);
    expect(missingHostTools(light, 'vercel')).toEqual(['@sveltejs/adapter-vercel']);
    // Declared by the author as a dependency of their own: kept, never added again.
    const own = JSON.parse(light);
    own.dependencies = { wrangler: '^4.0.0' };
    expect(missingHostTools(JSON.stringify(own), 'cloudflare')).toEqual(['@sveltejs/adapter-cloudflare']);
  });

  it('asks npm for each at the exact version the app’s starter pins', () => {
    const pinned = JSON.parse(starter).devDependencies;
    expect(hostToolSpecs(['@sveltejs/adapter-cloudflare', 'wrangler'], starter)).toEqual([`@sveltejs/adapter-cloudflare@${pinned['@sveltejs/adapter-cloudflare']}`, `wrangler@${pinned.wrangler}`]);
    expect(() => hostToolSpecs(['left-pad'], starter)).toThrow(/no version of left-pad/);
    const ranged = JSON.parse(starter);
    ranged.devDependencies.wrangler = '^4.0.0';
    expect(() => hostToolSpecs(['wrangler'], JSON.stringify(ranged))).toThrow(/no version of wrangler/);
    for (const bad of ['4.0.0-..', '04.1.0', '4.1', '4.1.0-']) {
      ranged.devDependencies.wrangler = bad;
      expect(() => hostToolSpecs(['wrangler'], JSON.stringify(ranged)), bad).toThrow(/no version of wrangler/);
    }
    ranged.devDependencies.wrangler = '4.169.0-beta.1+build.5';
    expect(hostToolSpecs(['wrangler'], JSON.stringify(ranged))).toEqual(['wrangler@4.169.0-beta.1+build.5']);
  });

  it('takes npm’s files only when they add what was asked, where asked, and change nothing the project had', () => {
    const light = without(['@sveltejs/adapter-vercel']);
    const spec = [`@sveltejs/adapter-vercel@${JSON.parse(starter).devDependencies['@sveltejs/adapter-vercel']}`];
    expect(hostToolsResolvedProblem(light, starter, spec)).toBeNull();
    expect(hostToolsResolvedProblem(light, light, spec)).toMatch(/didn’t add them/);
    // Saved as a dependency, or at another version: not as asked.
    const elsewhere = JSON.parse(light);
    elsewhere.dependencies = { '@sveltejs/adapter-vercel': JSON.parse(starter).devDependencies['@sveltejs/adapter-vercel'] };
    expect(hostToolsResolvedProblem(light, JSON.stringify(elsewhere), spec)).toMatch(/didn’t add them/);
    expect(hostToolsResolvedProblem(light, starter, ['@sveltejs/adapter-vercel@1.0.0'])).toMatch(/didn’t add them/);
    const changed = JSON.parse(starter);
    changed.devDependencies.svelte = '5.0.0';
    expect(hostToolsResolvedProblem(light, JSON.stringify(changed), spec)).toMatch(/would also change “svelte”/);
    // A package the author declared moved to another section at the same version, or a peer made required.
    const own = JSON.parse(light);
    own.dependencies = { zod: '4.1.0' };
    own.peerDependencies = { svelte: '^5.0.0' };
    own.peerDependenciesMeta = { svelte: { optional: true } };
    const ownAfter = JSON.parse(JSON.stringify(own));
    ownAfter.devDependencies['@sveltejs/adapter-vercel'] = JSON.parse(starter).devDependencies['@sveltejs/adapter-vercel'];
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
    after.devDependencies['@sveltejs/adapter-vercel'] = JSON.parse(starter).devDependencies['@sveltejs/adapter-vercel'];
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
    const adapter = { version: '7.0.5', resolved: 'https://registry.npmjs.org/@sveltejs/adapter-vercel/-/adapter-vercel-7.0.5.tgz', integrity: 'sha512-a' };
    expect(hostToolsLockProblem('vercel', before, lock({ 'node_modules/@sveltejs/kit': kit, 'node_modules/@sveltejs/adapter-vercel': adapter }))).toBeNull();
    const elsewhere = lock({ 'node_modules/@sveltejs/kit': kit, 'node_modules/@sveltejs/adapter-vercel': { ...adapter, resolved: 'https://npm.example.com/@sveltejs/adapter-vercel/-/adapter-vercel-7.0.5.tgz' } });
    expect(hostToolsLockProblem('vercel', before, elsewhere)).toMatch(/^npm would get @sveltejs\/adapter-vercel from somewhere other than the public npm registry.*Add @sveltejs\/adapter-vercel to package.json yourself/);
    expect(hostToolsLockProblem('vercel', before, lock({ 'node_modules/@sveltejs/kit': kit, 'node_modules/@sveltejs/adapter-vercel': { ...adapter, integrity: undefined } }))).toMatch(/other than the public npm registry/);
    // A package the project had, moved to another registry by the change, counts too; one left as it was does not.
    expect(hostToolsLockProblem('vercel', before, lock({ 'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' }, 'node_modules/@sveltejs/adapter-vercel': adapter }))).toMatch(/get @sveltejs\/kit from somewhere other/);
    // A lock with no list of its packages (lockfileVersion 1) can't be checked.
    expect(hostToolsLockProblem('vercel', before, JSON.stringify({ lockfileVersion: 1, dependencies: { '@sveltejs/adapter-vercel': { version: '7.0.5', resolved: 'https://npm.example.com/a.tgz' } } }))).toMatch(/older kind, which can’t be checked/);
    const mirrored = lock({ 'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' } });
    expect(hostToolsLockProblem('vercel', mirrored, lock({ 'node_modules/@sveltejs/kit': { ...kit, resolved: 'https://npm.example.com/kit.tgz' }, 'node_modules/@sveltejs/adapter-vercel': adapter }))).toBeNull();
  });

  it('says a download that could not reach the registry can be retried by publishing again', () => {
    expect(hostToolsFailure('netlify', Object.assign(new Error('Installing dependencies failed (exit 1). npm error network'), { code: 'ENOTFOUND' }))).toBe('The build tools for Netlify couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.');
    // npm told to work offline by the project's own settings: publishing again alone would fail the same way.
    expect(hostToolsFailure('vercel', Object.assign(new Error('npm error code ENOTCACHED'), { code: 'ENOTCACHED' }))).toMatch(/npm’s settings \(the project’s \.npmrc, or this computer’s\) tell it to work offline. Turn that off/);
    expect(hostToolsFailure('vercel', new Error('Installing dependencies failed (exit 1). npm error ERESOLVE'))).toBe('The build tools for Vercel couldn’t be added to the project: npm error ERESOLVE. Publish again to retry.');
  });
});
