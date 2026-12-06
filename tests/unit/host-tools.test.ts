/**
 * A host's build tools (#3820): which packages a site with a server needs for each host, which a project lacks, the
 * versions they are added at (the app's starter's), and what the author is told when they can't be added.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostToolSpecs, hostToolsFailure, hostToolsOf, hostToolsResolvedProblem, missingHostTools } from '../../src/main/runtime/host-tools';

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
  });

  it('takes npm’s files only when they add what was asked and change nothing the project had', () => {
    const light = without(['@sveltejs/adapter-vercel']);
    expect(hostToolsResolvedProblem(light, starter, ['@sveltejs/adapter-vercel'])).toBeNull();
    expect(hostToolsResolvedProblem(light, light, ['@sveltejs/adapter-vercel'])).toMatch(/didn’t add them/);
    const moved = JSON.parse(starter);
    moved.devDependencies.svelte = '5.0.0';
    expect(hostToolsResolvedProblem(light, JSON.stringify(moved), ['@sveltejs/adapter-vercel'])).toMatch(/would also change “svelte”/);
  });

  it('says a download that could not reach the registry can be retried by publishing again', () => {
    expect(hostToolsFailure('netlify', Object.assign(new Error('Installing dependencies failed (exit 1). npm error network'), { code: 'ENOTFOUND' }))).toBe('The build tools for Netlify couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.');
    expect(hostToolsFailure('vercel', new Error('Installing dependencies failed (exit 1). npm error ERESOLVE'))).toBe('The build tools for Vercel couldn’t be added to the project: npm error ERESOLVE. Publish again to retry.');
  });
});
