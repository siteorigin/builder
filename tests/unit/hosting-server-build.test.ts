/**
 * A host adapter's build found in the staged project (#2524, main/hosting/server-build.ts), past what the publish tests'
 * fixture builds show: Vercel's links from each route to its function, settled into plain files, and the builds the
 * locator refuses.
 */
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { NODE_APP_RELEASE_FILE, NODE_APP_RELEASE_HEADER, WEB_SERVER_STARTUP_FILE } from '@shared/web-server-app';
import { newRelease, newReleaseKey, releaseAsk, releaseFileText, type AppRelease } from '../../src/main/hosting/web-server-release';
import { serverArtifact } from '../../src/main/hosting/publish';
import { locateServerBuild, ServerBuildError, unservedBuiltFile, vercelAliases, WEB_SERVER_MANIFEST, WEB_SERVER_STARTUP, windowsHandler, type LocatedServerBuild } from '../../src/main/hosting/server-build';
import { writeAdapterNodeBuild } from './fixtures/fake-adapter-node';
import { askSocket, freePort, hostEnv, listeningPort, loaderSocket, PASSENGER_LOADER, startNode, whenReady, type StartedNode } from './fixtures/passenger-loader';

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
    const one = { client: served, prerendered: served };
    expect(await unservedBuiltFile(project, one, 'cloudflare')).toBeNull();
    // Only a Worker's build swaps the stand-in for the file itself.
    expect(await unservedBuiltFile(project, one, 'netlify')).toBe('_app/immutable/assets/m.wasm.js');
    expect(await unservedBuiltFile(project, one, 'vercel')).toBe('_app/immutable/assets/m.wasm.js');
    // Each of a client file, a page, a file a page depends on and its data is looked for.
    for (const missing of ['_app/immutable/app.js', 'index.html', 'feed.xml', 'remote.json']) {
      rmSync(join(served, missing));
      expect(await unservedBuiltFile(project, one, 'cloudflare')).toBe(missing);
      write(served, missing, 'x');
    }
  });

  it('looks for client files and prerendered pages each in the folder a Node.js server serves them from, never the other', async () => {
    const project = temp();
    // A client file and a page's dependency at the same address: each copy is its own folder's.
    for (const f of ['client/feed.xml', 'client/_app/app.js', 'prerendered/pages/index.html', 'prerendered/dependencies/feed.xml']) write(project, `.svelte-kit/output/${f}`, 'x');
    const served = { client: join(project, 'build/client/venue'), prerendered: join(project, 'build/prerendered/venue') };
    for (const [root, f] of [[served.client, 'feed.xml'], [served.client, '_app/app.js'], [served.prerendered, 'index.html'], [served.prerendered, 'feed.xml']]) write(root, f, 'x');
    expect(await unservedBuiltFile(project, served, 'web-server')).toBeNull();
    for (const [root, f] of [[served.client, 'feed.xml'], [served.prerendered, 'feed.xml'], [served.client, '_app/app.js'], [served.prerendered, 'index.html']]) {
      rmSync(join(root, f));
      expect(await unservedBuiltFile(project, served, 'web-server'), `${root} ${f}`).toBe(f);
      // Nor is a folder of that name the file.
      mkdirSync(join(root, f));
      expect(await unservedBuiltFile(project, served, 'web-server'), `${root} ${f}/`).toBe(f);
      rmSync(join(root, f), { recursive: true });
      write(root, f, 'x');
    }
  });
});

/** adapter-node's output for a site under `base`, in a staged project's build/: a page, a script and a file of the site's own. */
function adapterNodeOutput(base = '/venue') {
  const project = temp();
  const out = join(project, 'build');
  write(out, `client${base}/_app/immutable/entry/start.js`, 'export {};\n');
  write(out, `client${base}/favicon.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  write(out, `prerendered${base}/index.html`, '<!doctype html><title>Books</title>\n');
  writeAdapterNodeBuild(out, base, { listen: true });
  return { project, out };
}

/** The files a build publishes, copied into a folder of their own: the app's folder as the host has it, nothing installed. */
function publishedApart(located: LocatedServerBuild): string {
  const app = temp();
  for (const part of [located.build.assets, located.build.server, located.build.config])
    for (const f of part.files) {
      mkdirSync(dirname(join(app, f)), { recursive: true });
      cpSync(join(located.build.root, part.dir, f), join(app, f));
    }
  for (let dir = app; dir !== dirname(dir); dir = dirname(dir)) expect(existsSync(join(dir, 'node_modules')), dir).toBe(false);
  return app;
}

/** A POST to `path` on `socket` whose body is sent in two parts: `first` now, the rest once `finish` is called. */
function openRequest(socket: string, path: string, first: string) {
  let finish: (rest: string) => void = () => undefined;
  const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ socketPath: socket, path, method: 'POST', headers: { host: 'books.example', 'content-type': 'text/plain' }, signal: AbortSignal.timeout(10_000) }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.write(first);
    finish = (rest) => req.end(rest);
  });
  return { response, finish: (rest: string) => finish(rest) };
}

/** What `ask` gets from the server `started`, which is stopped once it has, whatever it got. */
async function answering<T>(started: StartedNode, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } finally {
    await started.stop();
  }
}

describe('a Node.js server’s build for a web server (#3337)', () => {
  it('is adapter-node’s folder as the app’s own, with the startup file Passenger loads and the package.json its modules need', async () => {
    const { project, out } = adapterNodeOutput();
    const located = await locateServerBuild(project, 'web-server');
    expect(located.build).toEqual({
      provider: 'web-server',
      root: out,
      assets: { dir: '', files: ['client/venue/_app/immutable/entry/start.js', 'client/venue/favicon.svg', 'prerendered/venue/index.html'] },
      server: { dir: '', entries: [WEB_SERVER_STARTUP_FILE], files: ['adapter-node.js', 'handler.js', 'index.js', 'server/adapter-index.js', 'server/handler.js', 'server/server.js', WEB_SERVER_STARTUP_FILE] },
      config: { dir: '', files: ['package.json'] }
    });
    expect(located.assetsRoot).toBe(out);
    expect(located.served).toEqual({ client: join(out, 'client'), prerendered: join(out, 'prerendered') });
    expect(located.code).toEqual([...located.build.server.files, 'package.json'].map((f) => join(out, ...f.split('/'))));
    expect(readFileSync(join(out, WEB_SERVER_STARTUP_FILE), 'utf8')).toBe(WEB_SERVER_STARTUP);
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toEqual({ private: true, type: 'module', scripts: { start: `node ${WEB_SERVER_STARTUP_FILE}` }, engines: { node: `>=${NODE_SERVER_MIN_VERSION}` } });
    // As publishing takes it over: every file listed, the layout a web server's app has.
    const artifact = await serverArtifact(located.build, { within: project });
    expect(artifact.server.entries).toEqual([WEB_SERVER_STARTUP_FILE]);
    // Looked at again, the same build is found the same.
    expect(await locateServerBuild(project, 'web-server')).toEqual(located);
  });

  it('starts from its startup file as Passenger loads it, with nothing installed, on the socket it is given, and on PORT by hand', async () => {
    const { project } = adapterNodeOutput();
    const app = publishedApart(await locateServerBuild(project, 'web-server'));
    // Started from somewhere else, as the host starts it, by the startup file's own path.
    const host = temp();
    writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
    const socket = loaderSocket(host, 'passenger');
    // As Passenger gives it: no PORT, only the socket it binds in place of the one the server asks for.
    const passenger = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), socket], host, hostEnv());
    const got = await answering(passenger, async () => {
      const page = await whenReady(passenger, () => askSocket(socket, '/venue/'));
      return { page, file: await askSocket(socket, '/venue/favicon.svg'), endpoint: await askSocket(socket, '/venue/api/echo'), said: passenger.said() };
    });
    expect(got.page).toMatchObject({ status: 200, body: '<!doctype html><title>Books</title>\n' });
    expect(got.file).toMatchObject({ status: 200, body: '<svg xmlns="http://www.w3.org/2000/svg"/>\n' });
    expect(got.endpoint).toMatchObject({ status: 200, body: JSON.stringify({ method: 'GET', body: '' }) });
    // The server's own word that it listens, from the callback it gave listen(), which the loader keeps.
    expect(got.said).toContain('Listening on');
    const port = await freePort();
    const byHand = startNode([join(app, WEB_SERVER_STARTUP_FILE)], host, hostEnv({ HOST: '127.0.0.1', PORT: String(port) }));
    const tcp = await answering(byHand, async () => {
      // On the PORT it was given.
      expect(await whenReady(byHand, () => listeningPort(byHand.said()))).toBe(port);
      const ask = async (path: string) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5_000) });
        return { status: res.status, body: await res.text() };
      };
      return { page: await ask('/venue/'), file: await ask('/venue/favicon.svg'), endpoint: await ask('/venue/api/echo') };
    });
    expect(tcp).toEqual({ page: { status: 200, body: got.page.body }, file: { status: 200, body: got.file.body }, endpoint: { status: 200, body: got.endpoint.body } });
  }, 60_000);

  it('answers a release check for the release named in its folder as it started, and nothing else of the site changes (#3340)', async () => {
    const { project } = adapterNodeOutput();
    const app = publishedApart(await locateServerBuild(project, 'web-server'));
    const host = temp();
    writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
    const key = newReleaseKey();
    const first: AppRelease = { key, release: newRelease() };
    const name = (r: AppRelease) => write(app, NODE_APP_RELEASE_FILE, releaseFileText({ ...r, deployId: 'ws_0123456789abcdef' }));
    name(first);
    /** What the app on `socket` says of `asked`: its signed answer read as releaseAsk reads it, and the response. */
    const askRelease = async (socket: string, asked: AppRelease, header?: string) => {
      const ask = releaseAsk(asked);
      const res = await askSocket(socket, '/venue/', { method: 'OPTIONS', headers: { [NODE_APP_RELEASE_HEADER]: header ?? ask.header } });
      return { said: ask.answer((res.headers[NODE_APP_RELEASE_HEADER] as string | undefined) ?? null), res };
    };
    const socket = loaderSocket(host, 'release-1');
    const passenger = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), socket], host, hostEnv());
    const second: AppRelease = { key, release: newRelease() };
    const got = await answering(passenger, async () => {
      const page = await whenReady(passenger, () => askSocket(socket, '/venue/'));
      const same = await askRelease(socket, first);
      const different = await askRelease(socket, second);
      // Named again by the next publish while it runs: it still answers for the release it started with (a check about
      // the new one is what has it leave, #3382, below).
      name(second);
      const stillFirst = await askRelease(socket, first);
      // Without the key's proof, or another key's: the request is anyone's, answered by the site as ever.
      const unproven = await askRelease(socket, first, `${'0'.repeat(32)}.${'0'.repeat(64)}.${'0'.repeat(64)}`);
      const otherKey = await askRelease(socket, { key: newReleaseKey(), release: first.release });
      const plain = await askSocket(socket, '/venue/', { method: 'OPTIONS' });
      // Asked with a GET: the page, as ever, with no answer.
      const getAsked = await askSocket(socket, '/venue/', { headers: { [NODE_APP_RELEASE_HEADER]: releaseAsk(first).header } });
      return { page, same, different, stillFirst, unproven, otherKey, plain, getAsked, answered: passenger.said(), running: passenger.exitCode() === undefined };
    });
    expect(got.page).toMatchObject({ status: 200, body: '<!doctype html><title>Books</title>\n' });
    expect(got.page.headers[NODE_APP_RELEASE_HEADER]).toBeUndefined();
    expect(got.same.said).toBe('same');
    expect(got.different.said).toBe('different');
    expect(got.stillFirst.said).toBe('same');
    expect(got.running).toBe(true);
    for (const r of [got.unproven, got.otherKey]) {
      expect(r.said).toBeNull();
      expect(r.res.headers[NODE_APP_RELEASE_HEADER]).toBeUndefined();
      // The site's own answer to anyone's OPTIONS, as without a release file.
      expect({ status: r.res.status, body: r.res.body }).toEqual({ status: got.plain.status, body: got.plain.body });
    }
    // The check's answer is the site's own response with one header more: its status and body are the site's.
    expect({ status: got.same.res.status, body: got.same.res.body }).toEqual({ status: got.plain.status, body: got.plain.body });
    expect(got.getAsked).toMatchObject({ status: 200, body: got.page.body });
    expect(got.getAsked.headers[NODE_APP_RELEASE_HEADER]).toBeUndefined();
    // Nothing of the key or release is said or logged.
    for (const secret of [key, first.release, second.release]) expect(got.answered).not.toContain(secret);

    // Restarted: it reads the release named now.
    const restarted = loaderSocket(host, 'release-2');
    const again = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), restarted], host, hostEnv());
    const now = await answering(again, async () => {
      await whenReady(again, () => askSocket(restarted, '/venue/'));
      return { first: await askRelease(restarted, first), second: await askRelease(restarted, second) };
    });
    expect(now.first.said).toBe('different');
    expect(now.second.said).toBe('same');

    // With no release file, or one that isn't a publish's: it starts and serves the site, answering no check.
    for (const named of [null, '{"key":"not hex"}\n', 'x'.repeat(2048)]) {
      rmSync(join(app, NODE_APP_RELEASE_FILE), { force: true });
      if (named !== null) write(app, NODE_APP_RELEASE_FILE, named);
      const bare = loaderSocket(host, `bare-${named === null ? 'none' : named.length}`);
      const started = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), bare], host, hostEnv());
      const seen = await answering(started, async () => ({ page: await whenReady(started, () => askSocket(bare, '/venue/')), check: await askRelease(bare, second) }));
      expect(seen.page).toMatchObject({ status: 200, body: got.page.body });
      expect(seen.check.said).toBeNull();
    }
  }, 90_000);

  it('leaves once a check proves the folder names another release, finishing the requests it has open, so the host starts the new one (#3382)', async () => {
    const { project } = adapterNodeOutput();
    const app = publishedApart(await locateServerBuild(project, 'web-server'));
    const host = temp();
    writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
    const key = newReleaseKey();
    const first: AppRelease = { key, release: newRelease() };
    const second: AppRelease = { key, release: newRelease() };
    const name = (r: AppRelease) => write(app, NODE_APP_RELEASE_FILE, releaseFileText({ ...r, deployId: 'ws_0123456789abcdef' }));
    const askRelease = async (socket: string, asked: AppRelease) => {
      const ask = releaseAsk(asked);
      const res = await askSocket(socket, '/venue/', { method: 'OPTIONS', headers: { [NODE_APP_RELEASE_HEADER]: ask.header } });
      return { said: ask.answer((res.headers[NODE_APP_RELEASE_HEADER] as string | undefined) ?? null), res };
    };
    name(first);
    const socket = loaderSocket(host, 'stale');
    // As LiteSpeed's lsnode keeps it: the process the first publish started, never restarted.
    const stale = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), socket], host, hostEnv());
    try {
      await whenReady(stale, () => askSocket(socket, '/venue/'));
      // Each check here isn't for the release the folder names, so it stays: one while the folder names this server's
      // own, one while the next publish's release file is part-way written, one for a release a publish since has
      // replaced, and one about the folder's release by a key it no longer names.
      expect((await askRelease(socket, second)).said).toBe('different');
      write(app, NODE_APP_RELEASE_FILE, `{"key":"${key}","rel`);
      expect((await askRelease(socket, second)).said).toBe('different');
      name({ key, release: newRelease() });
      expect((await askRelease(socket, second)).said).toBe('different');
      name({ key: newReleaseKey(), release: second.release });
      expect((await askRelease(socket, second)).said).toBe('different');
      expect(stale.exitCode()).toBeUndefined();
      expect(await askSocket(socket, '/venue/')).toMatchObject({ status: 200 });

      // Named by the next publish: a visitor's request open as the check comes in, its body still on the way.
      name(second);
      const open = openRequest(socket, '/venue/api/echo', 'first half, ');
      // Answered on a connection of its own after the open one's: that one is the server's by now.
      await askSocket(socket, '/venue/');
      const checked = await askRelease(socket, second);
      expect(checked.said).toBe('different');
      // Its answer closes its connection, and then the server takes no new one.
      expect(checked.res.headers.connection).toBe('close');
      await whenReady(stale, () =>
        askSocket(socket, '/venue/').then(
          () => Promise.reject(new Error('still taking connections')),
          () => 'closed'
        ),
        5_000
      );
      // The open request is finished all the same.
      open.finish('second half');
      expect(await open.response).toMatchObject({ status: 200, body: JSON.stringify({ method: 'POST', body: 'first half, second half' }) });
      // Then it exits on its own, saying why, and nothing of the key or the releases.
      const until = Date.now() + 5_000;
      while (stale.exitCode() === undefined && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      expect(stale.exitCode()).toBe(0);
      expect(stale.said()).toContain('A newer version of this app was published');
      for (const secret of [key, first.release, second.release]) expect(stale.said()).not.toContain(secret);
    } finally {
      await stale.stop();
    }

    // The host's next start reads the release the folder names now, and stays.
    const fresh = loaderSocket(host, 'fresh');
    const started = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), fresh], host, hostEnv());
    const now = await answering(started, async () => {
      await whenReady(started, () => askSocket(fresh, '/venue/'));
      const seen = { first: (await askRelease(fresh, first)).said, second: (await askRelease(fresh, second)).said };
      return { ...seen, page: await askSocket(fresh, '/venue/'), running: started.exitCode() === undefined };
    });
    expect(now).toMatchObject({ first: 'different', second: 'same', page: { status: 200 }, running: true });
  }, 60_000);

  it('leaves all the same once a request it has open hasn’t ended in ten seconds (#3382)', async () => {
    const { project } = adapterNodeOutput();
    const app = publishedApart(await locateServerBuild(project, 'web-server'));
    const host = temp();
    writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
    const key = newReleaseKey();
    const named = (release: string) => write(app, NODE_APP_RELEASE_FILE, releaseFileText({ key, release, deployId: 'ws_0123456789abcdef' }));
    named(newRelease());
    const socket = loaderSocket(host, 'held');
    const held = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), socket], host, hostEnv());
    try {
      await whenReady(held, () => askSocket(socket, '/venue/'));
      const second = newRelease();
      named(second);
      // A request whose body never ends.
      const open = openRequest(socket, '/venue/api/echo', 'never finished');
      const cut = open.response.then(
        () => 'answered',
        () => 'cut'
      );
      await askSocket(socket, '/venue/');
      const ask = releaseAsk({ key, release: second });
      const res = await askSocket(socket, '/venue/', { method: 'OPTIONS', headers: { [NODE_APP_RELEASE_HEADER]: ask.header } });
      expect(ask.answer((res.headers[NODE_APP_RELEASE_HEADER] as string | undefined) ?? null)).toBe('different');
      const asked = Date.now();
      // Waiting on the open request at first, rather than leaving at once.
      await new Promise((r) => setTimeout(r, 1_500));
      expect(held.exitCode()).toBeUndefined();
      while (held.exitCode() === undefined && Date.now() - asked < 15_000) await new Promise((r) => setTimeout(r, 100));
      expect(held.exitCode()).toBe(0);
      expect(Date.now() - asked).toBeGreaterThanOrEqual(9_000);
      expect(await cut).toBe('cut');
    } finally {
      await held.stop();
    }
  }, 60_000);

  it('stops, saying why, when the server it starts can’t be loaded, whatever it had started and however Node.js takes a failed import', async () => {
    const { project } = adapterNodeOutput();
    const located = await locateServerBuild(project, 'web-server');
    // A timer the server set going before it failed, which would keep it running.
    writeFileSync(join(located.build.root, 'server/adapter-index.js'), `setInterval(() => {}, 1000);\nawait Promise.resolve();\nthrow new Error('The server has no settings.');\n`);
    const app = publishedApart(located);
    const host = temp();
    writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
    for (const args of [[join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), loaderSocket(host, 'broken')], [join(app, WEB_SERVER_STARTUP_FILE)]]) {
      // A failed import only warned about, as a host may have Node.js do: the startup file ends it all the same.
      const started = startNode(['--unhandled-rejections=warn', ...args], host, hostEnv());
      try {
        await expect(whenReady(started, () => askSocket('nowhere', '/'), 20_000)).rejects.toThrow(/exited \(1\)[\s\S]*The server has no settings\./);
      } finally {
        await started.stop();
      }
    }
  }, 60_000);

  it('refuses a build adapter-node didn’t finish, or with what the host keeps or the project’s own build setup wrote at the app’s files, leaving it as it was', async () => {
    await expect(locateServerBuild(temp(), 'web-server')).rejects.toThrow('no build folder');
    const unfinished = adapterNodeOutput();
    rmSync(join(unfinished.out, 'index.js'));
    await expect(locateServerBuild(unfinished.project, 'web-server')).rejects.toThrow('no build/index.js');
    for (const [rel, why] of [
      ['tmp/restart.txt', 'tmp/restart.txt is in a place the host keeps for itself'],
      ['Node_Modules/so/index.js', 'Node_Modules/so/index.js is in a place the host keeps for itself'],
      ['notes.txt', null]
    ] as const) {
      const { project, out } = adapterNodeOutput();
      write(out, rel, 'x');
      if (why) await expect(locateServerBuild(project, 'web-server')).rejects.toThrow(why);
      else expect((await locateServerBuild(project, 'web-server')).build.server.files).toContain(rel);
    }
    // A file the project's own build setup put at the startup file's or the package.json's name (or a folder there),
    // which its server may need as it is: never replaced, and nothing else written.
    for (const [rel, named] of [
      ['package.json', 'package.json'],
      ['app.cjs', 'app.cjs'],
      ['APP.cjs', 'APP.cjs'],
      ['package.json/x.js', 'package.json'],
      ['package.json/', 'package.json'],
      ['PACKAGE.JSON/', 'PACKAGE.JSON']
    ] as const) {
      const { project, out } = adapterNodeOutput();
      if (rel.endsWith('/')) mkdirSync(join(out, rel));
      else write(out, rel, '{"type":"module","imports":{"#site":"./site.js"}}');
      await expect(locateServerBuild(project, 'web-server'), rel).rejects.toThrow(`already has build/${named}, which a build for a web server writes itself`);
      if (!rel.endsWith('/')) expect(readFileSync(join(out, rel), 'utf8')).toBe('{"type":"module","imports":{"#site":"./site.js"}}');
      expect(existsSync(join(out, 'app.cjs')) && readFileSync(join(out, 'app.cjs'), 'utf8') === WEB_SERVER_STARTUP, rel).toBe(false);
    }
    // A credential or key, which never goes to a host.
    for (const rel of ['.env.local', 'server/id_rsa', 'client/venue/.auth/state.json']) {
      const { project, out } = adapterNodeOutput();
      write(out, rel, 'SECRET=1');
      await expect(locateServerBuild(project, 'web-server'), rel).rejects.toThrow(`build/${rel}, a private file (a credential or key) that never leaves this computer`);
      expect(existsSync(join(out, WEB_SERVER_STARTUP_FILE))).toBe(false);
    }
    const linked = adapterNodeOutput();
    symlinkSync(join(linked.out, 'index.js'), join(linked.out, 'start.js'));
    await expect(locateServerBuild(linked.project, 'web-server')).rejects.toThrow('build/start.js, which is not a plain file');
    for (const p of [linked, unfinished]) expect(existsSync(join(p.out, WEB_SERVER_STARTUP_FILE))).toBe(false);
  });
});
