/**
 * A host adapter's build found in the staged project (#2524, main/hosting/server-build.ts), past what the publish tests'
 * fixture builds show: Vercel's links from each route to its function, settled into plain files, and the builds the
 * locator refuses.
 */
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { locateServerBuild, ServerBuildError, unservedBuiltFile, vercelAliases, windowsHandler } from '../../src/main/hosting/server-build';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-server-build-')));
  dirs.push(d);
  return d;
};
const write = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A Vercel output with a function for each of `functions`, and `links` from a route's name to one of them. */
function vercelOutput(functions: string[], links: Record<string, string>, routes: Array<{ src?: string; dest?: string; handle?: string }>) {
  const project = temp();
  const out = join(project, '.vercel/output');
  write(out, 'static/index.html', '<!doctype html>');
  for (const fn of functions) {
    write(out, `functions/${fn}.func/index.js`, `export default '${fn}';\n`);
    write(out, `functions/${fn}.func/.vc-config.json`, JSON.stringify({ handler: 'index.js', launcherType: 'Nodejs' }));
  }
  for (const [link, to] of Object.entries(links)) {
    const at = join(out, 'functions', `${link}.func`);
    mkdirSync(dirname(at), { recursive: true });
    // Relative, as the adapter makes them: from the link's folder back up to functions/.
    symlinkSync(join(...link.split('/').slice(1).map(() => '..'), `${to}.func`), at);
  }
  write(out, 'config.json', JSON.stringify({ version: 3, routes }));
  return { project, out };
}

describe('Vercel’s links from each route to its function', () => {
  it('points every route at the one function its links lead to, and removes the links', async () => {
    const { project, out } = vercelOutput(['![-]/catchall'], { index: '![-]/catchall', 'api/hello': '![-]/catchall' }, [
      // A page's other spelling, before Vercel's own files are looked for: no route to a function, whatever it names.
      { src: '^/api/hello/$', dest: '/api/hello' },
      { handle: 'filesystem' },
      { src: '^/?(?:/__data.json)?$', dest: '/' },
      { src: '^/api/hello/?(?:/__data.json)?$', dest: '/api/hello?from=route' },
      { src: '/.*', dest: '/![-]/catchall' }
    ]);
    const located = await locateServerBuild(project, 'vercel');
    expect(JSON.parse(readFileSync(join(out, 'config.json'), 'utf8')).routes.map((r: { dest?: string }) => r.dest)).toEqual(['/api/hello', undefined, '/![-]/catchall', '/![-]/catchall?from=route', '/![-]/catchall']);
    expect(existsSync(join(out, 'functions/api/hello.func'))).toBe(false);
    expect(existsSync(join(out, 'functions/index.func'))).toBe(false);
    expect(located.build.server).toEqual({ dir: 'functions', entries: ['![-]/catchall.func/index.js'], files: ['![-]/catchall.func/index.js'] });
  });

  it('makes each link a copy of its function when routes lead to functions of their own', async () => {
    const { project, out } = vercelOutput(['![-]/0', '![-]/1', '![-]/catchall'], { docs: '![-]/0', 'api/hello': '![-]/1' }, [{ handle: 'filesystem' }, { src: '^/docs/?$', dest: '/docs' }, { src: '^/api/hello/?$', dest: '/api/hello' }, { src: '/.*', dest: '/![-]/catchall' }]);
    const located = await locateServerBuild(project, 'vercel');
    expect(lstatSync(join(out, 'functions/docs.func')).isDirectory()).toBe(true);
    expect(readFileSync(join(out, 'functions/docs.func/index.js'), 'utf8')).toContain("'![-]/0'");
    expect(readFileSync(join(out, 'functions/api/hello.func/index.js'), 'utf8')).toContain("'![-]/1'");
    // Its routes still name each route's own function, which is now a plain one.
    expect(JSON.parse(readFileSync(join(out, 'config.json'), 'utf8')).routes.map((r: { dest?: string }) => r.dest)).toEqual([undefined, '/docs', '/api/hello', '/![-]/catchall']);
    expect(located.build.server.entries).toEqual(['![-]/0.func/index.js', '![-]/1.func/index.js', '![-]/catchall.func/index.js', 'api/hello.func/index.js', 'docs.func/index.js']);
  });

  it('refuses incremental static regeneration, and a link to no function', async () => {
    const isr = vercelOutput(['![-]/catchall'], { news: '![-]/catchall' }, [{ src: '^/news$', dest: '/news?__pathname=$1' }]);
    write(isr.out, 'functions/news.prerender-config.json', '{}');
    await expect(vercelAliases(isr.out)).rejects.toThrow('incremental static regeneration');

    // Its routes kept in a file linked to one elsewhere (a hard link): that one is left as it was.
    const hard = vercelOutput(['![-]/catchall'], { 'api/hello': '![-]/catchall' }, [{ handle: 'filesystem' }, { src: '^/api/hello$', dest: '/api/hello' }]);
    const kept = join(temp(), 'config.json');
    linkSync(join(hard.out, 'config.json'), kept);
    const before = readFileSync(kept, 'utf8');
    await locateServerBuild(hard.project, 'vercel');
    expect(readFileSync(kept, 'utf8')).toBe(before);
    expect(readFileSync(join(hard.out, 'config.json'), 'utf8')).toContain('/![-]/catchall');

    // Its output reached through a link: nothing in it is touched.
    const elsewhere = vercelOutput(['![-]/catchall'], { 'api/hello': '![-]/catchall' }, [{ handle: 'filesystem' }, { src: '^/api/hello$', dest: '/api/hello' }]);
    const linked = temp();
    symlinkSync(join(elsewhere.project, '.vercel'), join(linked, '.vercel'));
    await expect(locateServerBuild(linked, 'vercel')).rejects.toThrow('has .vercel, which is not a plain folder');
    expect(lstatSync(join(elsewhere.out, 'functions/api/hello.func')).isSymbolicLink()).toBe(true);

    const nowhere = vercelOutput(['![-]/catchall'], { 'api/hello': '![-]/missing' }, []);
    await expect(locateServerBuild(nowhere.project, 'vercel')).rejects.toThrow(new ServerBuildError('The website’s server build has functions/api/hello.func, which does not lead to one of its functions, so it was not published.'));
  });
});

describe('a function adapter-vercel built on Windows', () => {
  // As adapter-vercel 7 writes it there: backslashes, measured from C:\C:\Users\me\site.
  const BUILT = '..\\..\\..\\..\\Users\\me\\site\\.svelte-kit\\vercel-tmp\\fn\\index.js';

  it('finds the handler the function holds at the end of the path, with forward slashes', () => {
    // The shorter ends first: the longest one that is a file of the function is the handler.
    const files = ['index.js', 'fn/index.js', 'node_modules/x/index.js', '.svelte-kit/vercel-tmp/fn/index.js'];
    expect(windowsHandler(BUILT, files)).toBe('.svelte-kit/vercel-tmp/fn/index.js');
    expect(windowsHandler('.svelte-kit\\vercel-tmp\\fn\\index.js', files)).toBe('.svelte-kit/vercel-tmp/fn/index.js');
    // Elsewhere it is written as Vercel reads it, and left alone.
    expect(windowsHandler('.svelte-kit/vercel-tmp/fn/index.js', files)).toBe(null);
    expect(windowsHandler('..\\..\\elsewhere\\main.js', files)).toBe(null);
  });

  it('is published with the handler written back as Vercel reads it', async () => {
    const { project, out } = vercelOutput(['![-]/catchall'], {}, [{ handle: 'filesystem' }, { src: '/.*', dest: '/![-]/catchall' }]);
    const fn = join(out, 'functions/![-]/catchall.func');
    write(fn, '.svelte-kit/vercel-tmp/fn/index.js', 'export default {};\n');
    rmSync(join(fn, 'index.js'));
    const original = JSON.stringify({ handler: BUILT, launcherType: 'Nodejs', runtime: 'nodejs22.x' });
    writeFileSync(join(fn, '.vc-config.json'), original);
    // A hard link to it elsewhere keeps what it said.
    const elsewhere = join(temp(), 'vc-config.json');
    linkSync(join(fn, '.vc-config.json'), elsewhere);
    const located = await locateServerBuild(project, 'vercel');
    expect(readFileSync(elsewhere, 'utf8')).toBe(original);
    expect(located.build.server.entries).toEqual(['![-]/catchall.func/.svelte-kit/vercel-tmp/fn/index.js']);
    expect(JSON.parse(readFileSync(join(fn, '.vc-config.json'), 'utf8'))).toEqual({ handler: '.svelte-kit/vercel-tmp/fn/index.js', launcherType: 'Nodejs', runtime: 'nodejs22.x' });
  });
});

describe('a host’s build as the locator finds it', () => {
  it('refuses one its adapter did not finish', async () => {
    const project = temp();
    await expect(locateServerBuild(project, 'vercel')).rejects.toThrow('no readable .vercel/output/config.json');
    await expect(locateServerBuild(project, 'netlify')).rejects.toThrow('no build folder');
    await expect(locateServerBuild(project, 'cloudflare')).rejects.toThrow('no .svelte-kit/cloudflare/client folder');
  });

  it('finds every file SvelteKit built for visitors among those the host serves, but Vite’s own and a Worker’s stand-ins', async () => {
    const project = temp();
    const built = ['client/_app/immutable/app.js', 'client/_app/immutable/assets/m.wasm', 'client/_app/immutable/assets/m.wasm.js', 'client/.vite/manifest.json', 'prerendered/pages/index.html', 'prerendered/dependencies/feed.xml', 'prerendered/data/remote.json'];
    for (const f of built) write(project, `.svelte-kit/output/${f}`, 'x');
    const served = join(project, 'served/venue');
    const all = ['_app/immutable/app.js', '_app/immutable/assets/m.wasm', 'index.html', 'feed.xml', 'remote.json'];
    for (const f of all) write(served, f, 'x');
    expect(await unservedBuiltFile(project, served, 'cloudflare')).toBeNull();
    // Only a Worker's build swaps the stand-in for the file itself.
    expect(await unservedBuiltFile(project, served, 'netlify')).toBe('_app/immutable/assets/m.wasm.js');
    expect(await unservedBuiltFile(project, served, 'vercel')).toBe('_app/immutable/assets/m.wasm.js');
    // Each of a client file, a page, a file a page depends on and its data is looked for.
    for (const missing of ['_app/immutable/app.js', 'index.html', 'feed.xml', 'remote.json']) {
      rmSync(join(served, missing));
      expect(await unservedBuiltFile(project, served, 'cloudflare')).toBe(missing);
      write(served, missing, 'x');
    }
  });
});
