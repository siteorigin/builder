import { readdirSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { publicationTempPrefix, stageEach } from '../../src/main/project/fsutil';
import { unwatched } from '../../src/runtime/policy';

describe('what the preview server does not watch', () => {
  it('checks exact directory, copy and root boundaries even when the project folder itself has spaces and numbers', () => {
    const ignore = unwatched('/projects/Studio 2/siteorigin 3//', 'darwin');
    const root = '/projects/Studio 2/siteorigin 3/';
    for (const p of [
      '.svelte-kit/output',
      'build/',
      'build 2',
      'build 2/nested',
      'node_modules 10/',
      'node_modules 10/src',
      'package.json',
      '.ENV.local'
    ])
      expect(ignore(root + p), p).toBe(true);
    for (const p of [
      '.svelte-kit/output-old',
      'buildMore/page',
      'build 02',
      'build 2-more',
      'outer/build 2',
      'nested/package.json',
      'src/.env',
      'package.json/child',
      'src/lib/siteorigin/page.svelte'
    ])
      expect(ignore(root + p), p).toBe(false);
    expect(ignore('/projects/Studio 2/siteorigin 32/build')).toBe(false);
  });

  it('ignores only this publisher’s temporary names in this project', () => {
    const prefix = '.so-0123456789abcdef-';
    const file = prefix + 'fedcba987654.tmp';
    const ignored = unwatched('/site', 'linux', prefix);
    expect(ignored('/site/src/routes/' + file)).toBe(true);
    expect(ignored('/site/' + file)).toBe(true);
    expect(unwatched('C:\\One', 'win32', prefix)('c:/ONE/src/' + file.toUpperCase())).toBe(true);
    for (const name of [
      '.fedcba987654.tmp',
      'note.tmp',
      prefix + '1.tmp',
      prefix + 'fedcba9876545.tmp',
      prefix + 'ghijklmnopqr.tmp',
      file + '.js',
      'other-' + file,
      'src/route.svelte'
    ]) {
      expect(ignored('/site/src/' + name), name).toBe(false);
    }
    expect(ignored('/site-other/src/' + file)).toBe(false);
    expect(unwatched('/site', 'linux', '.so-1234567890abcdef-')('/site/src/' + file)).toBe(false);
    expect(unwatched('/site', 'linux')('/site/src/' + file)).toBe(false);
  });

  it('hands the preview the real output path and never the staged file beside it', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-staging-')));
    try {
      const target = join(root, '+page.svelte');
      const ignored = unwatched(root, process.platform, publicationTempPrefix);
      const [file] = await stageEach([{ path: () => target, data: '<h1>Page</h1>' }], { within: root });
      if ('error' in file) throw file.error;
      const staged = readdirSync(root);
      expect(staged).toHaveLength(1);
      expect(ignored(join(root, staged[0]))).toBe(true);
      expect(await file.replace()).toBe(true);
      expect(readdirSync(root)).toEqual(['+page.svelte']);
      expect(ignored(target)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves the editor’s data, the build output, node_modules and the build configuration alone, and watches the source', () => {
    const ignored = unwatched('/work/site', 'linux');
    for (const p of [
      '/work/site/.siteorigin',
      '/work/site/.siteorigin/cache/dev/isolated/.draft-x/a.js',
      '/work/site/siteorigin/site.json',
      '/work/site/build/index.html',
      '/work/site/node_modules/vite/package.json',
      '/work/site/.svelte-kit/output/x.js',
      '/work/site/.svelte-kit/cloudflare/worker/index.js',
      '/work/site/.svelte-kit/cache/vite/deps/svelte.js',
      '/work/site/.svelte-kit/cache/other/x.json',
      '/work/site/.vercel/output/config.json',
      '/work/site/.netlify/v1/config.json',
      '/work/site/.wrangler/deploy/config.json',
      '/work/site/vite.config.js',
      '/work/site/svelte.config.js',
      '/work/site/package.json',
      '/work/site/package-lock.json'
    ])
      expect(ignored(p), p).toBe(true);
    for (const p of [
      '/work/site',
      '/work/site/src/lib/siteorigin/generated/Hero.svelte',
      '/work/site/src/routes/+page.svelte',
      '/work/site/static/llms.txt',
      '/work/site/.svelte-kit/generated/x.js',
      '/work/site/siteorigin-notes.txt',
      '/work/site/src/package.json',
      '/work/sitemap/.siteorigin/x'
    ])
      expect(ignored(p), p).toBe(false);
  });

  it('reads a Windows path in either separator and any case, as Vite’s watcher (C:/…) and the publication gate (C:\\…) ask', () => {
    const ignored = unwatched('C:\\Users\\Ana\\OneDrive\\Documents\\SiteOrigin\\my-site', 'win32');
    for (const p of [
      'C:/Users/Ana/OneDrive/Documents/SiteOrigin/my-site/.siteorigin/cache/dev/isolated/.draft-ab12/src/x.svelte',
      'C:\\Users\\Ana\\OneDrive\\Documents\\SiteOrigin\\my-site\\.siteorigin',
      'c:/users/ana/onedrive/documents/siteorigin/my-site/siteorigin/pages/home.json',
      'C:/Users/Ana/OneDrive/Documents/SiteOrigin/my-site/vite.config.js',
      'C:/Users/Ana/OneDrive/Documents/SiteOrigin/my-site/node_modules/svelte/package.json'
    ])
      expect(ignored(p), p).toBe(true);
    for (const p of [
      'C:/Users/Ana/OneDrive/Documents/SiteOrigin/my-site/src/routes/+page.svelte',
      'C:\\Users\\Ana\\OneDrive\\Documents\\SiteOrigin\\my-site\\src\\lib\\siteorigin\\generated\\Hero.svelte',
      'C:/Users/Ana/OneDrive/Documents/SiteOrigin/my-site'
    ])
      expect(ignored(p), p).toBe(false);
  });

  it('keeps case and backslashes meaningful where the platform does', () => {
    const ignored = unwatched('/work/site', 'darwin');
    expect(ignored('/work/site/.SiteOrigin/x')).toBe(false);
    expect(ignored('/work/site\\.siteorigin\\x')).toBe(false);
  });

  it('leaves alone the numbered conflict copies a cloud drive makes of the folders it ignores', () => {
    const ignored = unwatched('/work/site', 'darwin');
    for (const p of [
      '/work/site/node_modules 2',
      '/work/site/node_modules 3/vite/package.json',
      '/work/site/node_modules 12/x.js',
      '/work/site/.siteorigin 2/lock.json',
      '/work/site/siteorigin 2/site.json',
      '/work/site/build 2/index.html',
      '/work/site/.svelte-kit/output 2/x.js',
      '/work/site/.wrangler 2',
      '/work/site/node_modules 7',
      '/work/site/.svelte-kit 2/generated/x.js',
      '/work/site/.git 2/HEAD',
      '/work/site/test-results 3/a.png'
    ])
      expect(ignored(p), p).toBe(true);
    // A cloud drive numbers its copies from 2: anything else is a folder of the author's own.
    for (const p of [
      '/work/site/node_modules 1',
      '/work/site/node_modules 02',
      '/work/site/node_modules 2b/x.js',
      '/work/site/node_modules-2',
      '/work/site/node_modules archive 2/x.js',
      '/work/site/.svelte-kit/generated/x.js',
      '/work/site/build notes/a.md',
      '/work/site/src/build 2/a.js',
      '/work/site/src 2/a.js'
    ])
      expect(ignored(p), p).toBe(false);
    expect(unwatched('C:\\site', 'win32')('C:/site/Node_Modules 2/x.js')).toBe(true);
  });

  describe('in a real preview server on this computer', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-unwatched-')));
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('never opens a watch on the editor’s data, so a component preview’s folder can be moved into place', async () => {
      for (const d of ['.siteorigin/cache/dev/isolated', 'siteorigin', 'src/routes']) mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, 'siteorigin', 'site.json'), '{}');
      writeFileSync(join(root, 'src', 'routes', '+page.svelte'), '<h1>Hi</h1>');
      writeFileSync(join(root, 'vite.config.js'), 'export default {};');
      const temp = join(root, 'src', 'routes', publicationTempPrefix + 'aaaaaaaaaaaa.tmp');
      writeFileSync(temp, 'not a module');
      const ignored = unwatched(root, process.platform, publicationTempPrefix);
      const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        server: { port: 0, watch: { ignored } }
      });
      try {
        const list = () =>
          Object.entries(server.watcher.getWatched()).flatMap(([folder, names]) => [folder, ...names.map((n) => join(folder, n))]);
        // The watcher scans the project once it starts: wait until it holds the source.
        for (let i = 0; i < 100 && !list().some((p) => p.endsWith(join('src', 'routes'))); i++) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 300));
        const watched = list();
        expect(watched).not.toContain(temp);
        expect(watched).toContain(join(root, 'src', 'routes', '+page.svelte'));
        expect(
          watched.some((p) => p.endsWith(join('src', 'routes'))),
          'the source is watched'
        ).toBe(true);
        expect(
          watched.filter(
            (p) => p.startsWith(join(root, '.siteorigin')) || p.startsWith(join(root, 'siteorigin')) || p === join(root, 'vite.config.js')
          )
        ).toEqual([]);
        // What the watcher holds is what the predicate allows, whichever way the platform spells it.
        expect(watched.filter((p) => ignored(p))).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });
});
