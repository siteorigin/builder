/**
 * The starter's vite.config.js under the project's own tests (#2232): `npm test` runs Vitest, which reads this config
 * in its "test" mode, beside a preview that may be running on it in the same folder. And the adapter it builds with
 * (#2523): a static website's, or a server's, for Node.js unless SITEORIGIN_ADAPTER names a host for that build.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserConfig } from 'vite';

const kit = vi.hoisted(() => ({ options: [] as Array<Record<string, unknown>>, paths: '{}', made: [] as string[] }));
vi.mock('@sveltejs/kit/vite', () => ({
  sveltekit: (options: Record<string, unknown>) => (kit.options.push(options), { name: 'sveltekit' })
}));
// Each adapter notes when it is made: a host's only for its own build.
for (const name of ['node', 'static', 'vercel', 'netlify', 'cloudflare'])
  vi.doMock(`@sveltejs/adapter-${name}`, () => ({ default: (options?: unknown) => (kit.made.push(name), { name, options }) }));
// The project's paths.json, as the generator writes it.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const readFileSync = ((file: unknown, ...rest: unknown[]) =>
    String(file).endsWith('/src/lib/siteorigin/paths.json')
      ? kit.paths
      : (fs.readFileSync as (...a: unknown[]) => unknown)(file, ...rest)) as typeof fs.readFileSync;
  return { ...fs, readFileSync, default: { ...fs, readFileSync } };
});

// The starter's own file, untyped: what a project made from it runs.
const starterConfig = new URL('../../templates/sveltekit-brochure/files/vite.config.js', import.meta.url).href;
const { default: config } = (await import(/* @vite-ignore */ starterConfig)) as {
  default: (env: {
    command: 'serve' | 'build';
    mode: string;
    isPreview?: boolean;
  }) => Promise<UserConfig & { test?: { exclude?: string[] } }>;
};

/** The config as Vite resolves it for `env`, and the options it gave SvelteKit. */
const resolve = async (env: { command: 'serve' | 'build'; mode: string; isPreview?: boolean }) => {
  kit.options.length = 0;
  const resolved = await config(env);
  return { resolved, kit: kit.options[0] };
};

/** The hosts' adapters made so far. */
const hostsMade = () => kit.made.filter((name) => name !== 'node' && name !== 'static');

/** The adapter a production build uses, with the site's paths.json and SITEORIGIN_ADAPTER as given. */
const adapterFor = async (
  paths: object,
  host?: string,
  env: { command: 'serve' | 'build'; mode: string; isPreview?: boolean } = { command: 'build', mode: 'production' }
) => {
  kit.paths = JSON.stringify(paths);
  if (host === undefined) vi.stubEnv('SITEORIGIN_ADAPTER', undefined);
  else vi.stubEnv('SITEORIGIN_ADAPTER', host);
  return (await resolve(env)).kit.adapter as { name: string; options?: Record<string, unknown> };
};

afterEach(() => {
  vi.unstubAllEnvs();
  kit.paths = '{}';
  kit.made.length = 0;
});

describe('the starter’s vite.config.js', () => {
  it('gives the build the date it is built on, which lists comparing a date with today start from (#2266)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 4, 3, 0, 5));
      const { resolved } = await resolve({ command: 'build', mode: 'production' });
      expect(resolved.define).toEqual({ __SO_BUILD_DAY__: '"2026-05-03"' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds a static storefront in the market the store answers in when the site has none of its own, and says so (#3625)', async () => {
    const asked: Array<{ query: string; variables?: Record<string, unknown> }> = [];
    let says = true;
    let sells = true;
    vi.stubEnv('SITEORIGIN_CATALOG', undefined);
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { query: string };
      asked.push(body);
      if (body.query.includes('localization'))
        return Response.json({ data: says ? { localization: { country: { isoCode: 'ZA' }, language: { isoCode: 'EN' } } } : {} });
      const field = body.query.includes('{ products(') ? 'products' : 'collections';
      return Response.json({
        data: {
          [field]: {
            nodes: field === 'products' && sells ? [{ handle: 'candle', updatedAt: '2026-12-01T00:00:00Z' }] : [],
            pageInfo: { hasNextPage: false, endCursor: null }
          }
        }
      });
    });
    const storefront = { endpoint: 'https://harbour-lane.myshopify.com/api/2026-10/graphql.json', token: 'public' };
    const catalog = async (paths: object) => {
      kit.paths = JSON.stringify({ deployTarget: 'static', ...paths });
      return JSON.parse(String((await resolve({ command: 'build', mode: 'production' })).resolved.define?.__SO_CATALOG__));
    };
    try {
      expect(await catalog({ storefront })).toEqual({ products: ['candle'], collections: [], market: { country: 'ZA', language: 'EN' } });
      // Asked once, in no market, so the store answers with its own default.
      const lookups = asked.filter((a) => a.query.includes('localization'));
      expect(lookups).toHaveLength(1);
      expect(lookups[0]!.query).not.toContain('@inContext');
      expect(lookups[0]!.variables).toBeUndefined();
      // A site with a market of its own is built in it, and the store is not asked what its default is.
      asked.length = 0;
      expect((await catalog({ storefront: { ...storefront, market: { country: 'GB', language: 'EN' } } })).market).toEqual({
        country: 'GB',
        language: 'EN'
      });
      expect(asked.some((a) => a.query.includes('localization'))).toBe(false);
      // A store that does not say: built all the same, in a market no buyer's choice is taken for.
      says = false;
      expect(await catalog({ storefront })).toEqual({ products: ['candle'], collections: [], market: null });
      // A build with no pages to make does not ask.
      says = true;
      sells = false;
      asked.length = 0;
      expect(await catalog({ storefront })).toEqual({ products: [], collections: [], market: null });
      expect(asked.some((a) => a.query.includes('localization'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the tests’ generated SvelteKit files apart from the preview’s and the build’s', async () => {
    expect((await resolve({ command: 'serve', mode: 'test' })).kit.outDir).toBe('.svelte-kit/vitest');
    expect((await resolve({ command: 'serve', mode: 'development' })).kit).not.toHaveProperty('outDir');
    expect((await resolve({ command: 'build', mode: 'production' })).kit).not.toHaveProperty('outDir');
  });

  it('looks for tests in the project’s own code, never in the site’s files, a build or the app’s folders', async () => {
    const exclude = (await resolve({ command: 'serve', mode: 'test' })).resolved.test?.exclude ?? [];
    for (const dir of [
      '**/node_modules/**',
      '**/.git/**',
      '.siteorigin/**',
      '.svelte-kit/**',
      'build/**',
      'static/**',
      '.vercel/**',
      '.netlify/**',
      '.wrangler/**'
    ])
      expect(exclude).toContain(dir);
    expect(exclude.some((glob) => glob.startsWith('src') || glob.startsWith('tests'))).toBe(false);
  });
});

describe('the adapter the starter builds with', () => {
  const server = { base: '', deployTarget: 'node' };

  // Whatever the machine running the tests has set, no host is building unless a test says so.
  beforeEach(() => {
    for (const name of ['VERCEL', 'NETLIFY', 'CF_PAGES', 'WORKERS_CI']) vi.stubEnv(name, undefined);
  });

  it('builds a server for the host that is building it, unless SITEORIGIN_ADAPTER names another (#2661)', async () => {
    for (const [variable, adapter] of [
      ['VERCEL', 'vercel'],
      ['NETLIFY', 'netlify'],
      ['WORKERS_CI', 'cloudflare']
    ] as const) {
      vi.stubEnv(variable, '1');
      expect((await adapterFor(server)).name, variable).toBe(adapter);
      expect((await adapterFor(server, 'node')).name, variable).toBe('node');
      vi.stubEnv(variable, undefined);
    }
    vi.stubEnv('CF_PAGES', '1');
    await expect(adapterFor(server)).rejects.toThrow('Cloudflare Workers');
    expect((await adapterFor(server, 'node')).name).toBe('node');
  });

  it('pays no heed to a host’s variables outside a build', async () => {
    vi.stubEnv('VERCEL', '1');
    for (const env of [
      { command: 'serve', mode: 'development' },
      { command: 'serve', mode: 'production', isPreview: true }
    ] as const)
      expect(await adapterFor(server, undefined, env)).toEqual({
        name: 'static',
        options: { pages: 'build', assets: 'build', fallback: undefined, strict: true }
      });
    expect(hostsMade()).toEqual([]);
  });

  it('builds a server for Node.js unless SITEORIGIN_ADAPTER names a host, and makes no host’s adapter for it', async () => {
    expect(await adapterFor(server)).toEqual({ name: 'node', options: { out: 'build' } });
    expect(await adapterFor(server, 'node')).toEqual({ name: 'node', options: { out: 'build' } });
    expect(hostsMade()).toEqual([]);
  });

  it('builds a server with the host’s own adapter for that build alone', async () => {
    for (const host of ['vercel', 'netlify', 'cloudflare']) expect((await adapterFor(server, host)).name).toBe(host);
    expect(hostsMade()).toEqual(['vercel', 'netlify', 'cloudflare']);
    // The next build without it is the Node.js server again: the site's settings never changed.
    expect((await adapterFor(server)).name).toBe('node');
  });

  it('names no host’s adapter where Vite looks for it while loading the config: a new project has none (#3823)', async () => {
    const { readFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const text = readFileSync(new URL(starterConfig), 'utf8');
    // Not by its whole name anywhere: an import, a side-effect import or a require.
    expect(text).not.toMatch(/['"`]@sveltejs\/adapter-(vercel|netlify|cloudflare)['"`]/);
    expect(text).not.toMatch(/['"`]wrangler['"`]/);
  });

  it('refuses a host it does not know, naming the ones it does', async () => {
    for (const host of ['heroku', '', 'Vercel'])
      await expect(adapterFor(server, host)).rejects.toThrow(
        `SITEORIGIN_ADAPTER is "${host}": set it to one of node, vercel, netlify, cloudflare`
      );
    expect(hostsMade()).toEqual([]);
  });

  it('builds a static website as one whatever host is named, and the preview and tests never with a host’s adapter', async () => {
    for (const host of ['vercel', 'netlify', 'cloudflare', 'heroku']) expect((await adapterFor({ base: '' }, host)).name).toBe('static');
    expect((await adapterFor(server, 'cloudflare', { command: 'serve', mode: 'development' })).name).toBe('static');
    expect((await adapterFor(server, 'cloudflare', { command: 'serve', mode: 'test' })).name).toBe('static');
    expect((await adapterFor(server, 'netlify', { command: 'serve', mode: 'production', isPreview: true })).name).toBe('static');
    expect(hostsMade()).toEqual([]);
  });
});
