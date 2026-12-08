/**
 * How the website is built and deployed (#1481, shared/deploy-target.ts): a static website unless the author chooses a
 * Node.js server, which the generated paths.json tells the template's vite.config.js, with no host redirect rules,
 * a README that says how it starts, and a server package ready to run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generatePathsJson, generateProject } from '@generator/index';
import {
  generateHostRedirects,
  generateVercelConfig,
  HOST_HEADERS_FILE,
  HOST_REDIRECTS_FILE,
  NOJEKYLL_FILE,
  VERCEL_CONFIG_FILE
} from '@generator/host-redirects';
import { deployTarget, pickedDeployTarget, publishDeployTarget, runsOnNode, settledDeployTarget } from '@shared/deploy-target';
import { HOST_TOOL_PINS, STARTER_PACKAGES } from '@shared/starter-packages';
import { validateOperation } from '@shared/ops';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import {
  cleanBuiltSite,
  explainBuildFailure,
  isGeneratedReadme,
  nodeServerEnvNames,
  nodeServerHostNote,
  nodeServerReadme,
  nodeUncleanedMessage,
  projectReadme,
  writeNodeServerFiles
} from '../../src/main/export';
import { geotaggedJpeg } from './fixtures/photos';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const starter = () => createStarterState('business', 'Harbour Lane', false);
const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-deploy-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the way Publish to web publishes, picked from the site’s server code (#2798)', () => {
  const none = { routes: [] };
  const hook = { routes: [], hook: 'src/hooks.server.ts' };
  const endpoint = { routes: ['/api/contact'] };
  it('picks a server for an endpoint that needs one or a server hook of the site’s own, and a static site otherwise', () => {
    expect(pickedDeployTarget(none)).toBe('static');
    expect(pickedDeployTarget(hook)).toBe('node');
    expect(pickedDeployTarget(endpoint)).toBe('node');
    expect(pickedDeployTarget({ ...endpoint, hook: 'src/hooks.server.ts' })).toBe('node');
  });
  it('follows the pick outside Developer mode, whatever Deployment says', () => {
    for (const deployTarget of [undefined, 'static', 'node'] as const) {
      expect(publishDeployTarget({ deployTarget }, none, false)).toBe('static');
      expect(publishDeployTarget({ deployTarget }, hook, false)).toBe('node');
      expect(publishDeployTarget({ deployTarget }, endpoint, false)).toBe('node');
    }
  });
  it('keeps a developer’s own choice in Developer mode, but never a static site while an endpoint needs a server', () => {
    expect(publishDeployTarget({ deployTarget: 'static' }, hook, true)).toBe('static');
    expect(publishDeployTarget({ deployTarget: 'node' }, none, true)).toBe('node');
    expect(publishDeployTarget({ deployTarget: 'static' }, endpoint, true)).toBe('node');
    // Left to be picked, it is picked.
    expect(publishDeployTarget({}, hook, true)).toBe('node');
    expect(publishDeployTarget({}, none, true)).toBe('static');
  });
  it('settles it from a scan that couldn’t look everywhere only once what it found needs a server', () => {
    expect(settledDeployTarget({}, { ...none, complete: false }, false)).toBeNull();
    expect(settledDeployTarget({}, { ...hook, complete: false }, false)).toBe('node');
    expect(settledDeployTarget({ deployTarget: 'static' }, { ...hook, complete: false }, true)).toBeNull();
    expect(settledDeployTarget({}, { ...none, complete: true }, false)).toBe('static');
  });
});

describe('the deployment target', () => {
  it('is a static website until a Node.js server is chosen; a chosen static site is kept as chosen, and null puts back the pick (#2798)', () => {
    const s = starter();
    expect(deployTarget(s.site)).toBe('static');
    expect(Object.hasOwn(s.site, 'deployTarget')).toBe(false);
    const node = run(s, { type: 'site.update', deployTarget: 'node' });
    expect(node.site.deployTarget).toBe('node');
    expect(runsOnNode(node.site)).toBe(true);
    // A developer's own choice of a static site is kept, so Developer mode keeps it over the pick.
    const back = run(node, { type: 'site.update', deployTarget: 'static' });
    expect(back.site.deployTarget).toBe('static');
    expect(deployTarget(back.site)).toBe('static');
    expect(runsOnNode(back.site)).toBe(false);
    const picked = run(back, { type: 'site.update', deployTarget: null });
    expect(Object.hasOwn(picked.site, 'deployTarget')).toBe(false);
    expect(validateOperation({ type: 'site.update', deployTarget: 'vercel' }).ok).toBe(false);
    for (const deployTarget of ['static', 'node', null] as const)
      expect(validateOperation({ type: 'site.update', deployTarget })).toMatchObject({ ok: true, op: { deployTarget } });
    // Any other change to the site's settings leaves it as it is.
    expect(run(node, { type: 'site.update', name: 'Harbour' }).site.deployTarget).toBe('node');
  });

  it('reaches vite.config.js through paths.json, named only for a Node.js server', () => {
    const s = run(starter(), { type: 'site.update', baseUrl: 'https://harbour.example/studio' });
    expect(generatePathsJson(s)).toBe('{\n\t"base": "/studio"\n}\n');
    expect(JSON.parse(generatePathsJson(run(s, { type: 'site.update', deployTarget: 'node' })))).toEqual({
      base: '/studio',
      deployTarget: 'node'
    });
    // The generated project carries it, and a later change makes the file again.
    const files = generateProject(run(s, { type: 'site.update', deployTarget: 'node' }));
    expect(JSON.parse(files.get('src/lib/siteorigin/paths.json')!)).toEqual({ base: '/studio', deployTarget: 'node' });
  });

  it('gives a Node.js server no host’s redirect rules, keeping each old address’s page', () => {
    const moved = run(starter(), { type: 'redirect.add', from: '/old/', to: '/contact/' });
    expect(generateHostRedirects(moved)).not.toBeNull();
    expect(generateVercelConfig(moved)).not.toBeNull();
    const node = run(moved, { type: 'site.update', deployTarget: 'node' });
    expect(generateHostRedirects(node)).toBeNull();
    expect(generateVercelConfig(node)).toBeNull();
    const files = generateProject(node);
    expect(files.has(HOST_REDIRECTS_FILE)).toBe(false);
    expect(files.has(VERCEL_CONFIG_FILE)).toBe(false);
    // Nor the hosts' caching rules: adapter-node caches its hashed files itself.
    expect(generateProject(moved).has(HOST_HEADERS_FILE)).toBe(true);
    expect(files.has(HOST_HEADERS_FILE)).toBe(false);
    // Nor GitHub Pages' .nojekyll (#1905): a server build is never published there.
    expect(generateProject(starter()).get(NOJEKYLL_FILE)).toBe('');
    expect(generateProject(moved).get(NOJEKYLL_FILE)).toBe('');
    expect(files.has(NOJEKYLL_FILE)).toBe(false);
    expect([...files.keys()].some((f) => f.startsWith('src/routes/old'))).toBe(true);
  });

  it('answers each live old address on a Node.js server with a permanent redirect, keeping the mount, encoding and query', () => {
    let s = run(
      starter(),
      { type: 'site.update', baseUrl: 'https://example.org/venue' },
      { type: 'page.create', pageId: 'pg_hours001', title: 'Hours', route: '/visit-hours/' },
      { type: 'page.create', pageId: 'pg_news0001', title: 'News', route: '/お知らせ/' }
    );
    s = run(
      s,
      { type: 'redirect.add', from: '/開館時間/', to: '/visit-hours/' },
      { type: 'redirect.add', from: '/shop/', to: 'https://shop.example:8443/book?slot=1' },
      { type: 'redirect.add', from: '/members/', to: 'https://shop.example/club#join' },
      { type: 'redirect.add', from: '/unterwegs/', to: '/開館時間/' },
      { type: 'redirect.add', from: '/news/', to: '/お知らせ/' }
    );
    const node = run(s, { type: 'site.update', deployTarget: 'node' });
    const files = generateProject(node);
    // What the module's load answers on the built server, and in the editor's preview or the running site.
    const answer = (file: string, query = '', env = { dev: false, browser: false }) => {
      const module = files.get(file);
      if (module === undefined) return undefined;
      const body = module.replace(/^import .*$/gm, '').replace(/^export (const|function)/gm, '$1');
      // Never prerendered, and answered with or without the trailing slash.
      // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
      const options = new Function('redirect', 'dev', 'browser', `${body}\nreturn { prerender, trailingSlash };`)();
      expect(options).toEqual({ prerender: false, trailingSlash: 'ignore' });
      // Throws what it answers, as SvelteKit's redirect() does.
      const redirect = (status: number, location: string, options?: unknown) => {
        throw { status, location, options };
      };
      // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
      const load = new Function('redirect', 'dev', 'browser', `${body}\nreturn load;`)(redirect, env.dev, env.browser);
      try {
        return load({ url: new URL(`http://127.0.0.1/venue/x/${query}`) });
      } catch (thrown) {
        return thrown;
      }
    };
    expect(answer('src/routes/開館時間/+page.js', '?source=brochure')).toEqual({
      status: 301,
      location: '/venue/visit-hours/?source=brochure',
      options: undefined
    });
    // A chain goes straight to the end; a destination is escaped as a browser sends it.
    expect(answer('src/routes/unterwegs/+page.js')).toEqual({ status: 301, location: '/venue/visit-hours/', options: undefined });
    expect(answer('src/routes/news/+page.js')).toEqual({
      status: 301,
      location: '/venue/%E3%81%8A%E7%9F%A5%E3%82%89%E3%81%9B/',
      options: undefined
    });
    // Another site's address goes as written, allowed by its origin, without this site's query or the old link's
    // section: it names an empty one unless it has its own.
    expect(answer('src/routes/shop/+page.js', '?source=brochure')).toEqual({
      status: 301,
      location: 'https://shop.example:8443/book?slot=1#',
      options: { external: ['https://shop.example:8443'] }
    });
    expect(answer('src/routes/members/+page.js')).toEqual({
      status: 301,
      location: 'https://shop.example/club#join',
      options: { external: ['https://shop.example'] }
    });
    // The preview and a link inside the running site show the page, which sends visitors on itself.
    expect(answer('src/routes/開館時間/+page.js', '', { dev: true, browser: false })).toBeUndefined();
    expect(answer('src/routes/開館時間/+page.js', '', { dev: false, browser: true })).toBeUndefined();
    expect(files.has('src/routes/開館時間/+page.svelte')).toBe(true);
    // A static website has none: its host's rules answer instead. A page given the address back takes it, with no
    // module left beside it.
    expect([...generateProject(s).keys()].some((f) => /^src\/routes\/(開館時間|shop|members|unterwegs|news)\/\+page\.js$/.test(f))).toBe(
      false
    );
    // At the root of its domain, the address has no sub-path in front.
    const rooted = generateProject(run(node, { type: 'site.update', baseUrl: 'https://example.org' })).get('src/routes/開館時間/+page.js');
    expect(rooted).toContain('redirect(301, "/visit-hours/" + url.search);');
    const back = run(node, { type: 'page.update', pageId: 'pg_hours001', route: '/開館時間/' });
    expect(generateProject(back).has('src/routes/開館時間/+page.js')).toBe(false);
    expect(generateProject(back).has('src/routes/開館時間/+page.svelte')).toBe(true);
  });

  it('builds with adapter-node, or a host’s own adapter, from the starter’s own locked tools', () => {
    const dir = join(process.cwd(), 'templates/sveltekit-brochure/files');
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    expect(pkg.devDependencies['@sveltejs/adapter-node']).toBe('6.0.6');
    expect(lock.packages[''].devDependencies['@sveltejs/adapter-node']).toBe('6.0.6');
    expect(lock.packages['node_modules/@sveltejs/adapter-node']).toMatchObject({
      version: '6.0.6',
      dependencies: { '@sveltejs/adapter-server': '^0.2.0' }
    });
    expect(lock.packages['node_modules/@sveltejs/adapter-server']).toMatchObject({ version: '0.2.0' });
    // Each host's adapter (#2523) is pinned, and added before the site's first build for that host (#3820): a new
    // project has none of them, nor anything only they bring (#3823).
    expect(HOST_TOOL_PINS).toEqual({
      '@sveltejs/adapter-vercel': '7.0.5',
      '@sveltejs/adapter-netlify': '7.1.1',
      '@sveltejs/adapter-cloudflare': '9.0.1',
      wrangler: '4.171.0'
    });
    for (const name of Object.keys(HOST_TOOL_PINS)) {
      expect(pkg.devDependencies[name], name).toBeUndefined();
      expect(lock.packages[''].devDependencies[name], name).toBeUndefined();
    }
    expect(
      Object.keys(lock.packages).filter((p) =>
        /node_modules\/(@sveltejs\/adapter-(vercel|netlify|cloudflare)|@cloudflare\/|wrangler|workerd|miniflare|@vercel\/|@netlify\/)/.test(
          p
        )
      )
    ).toEqual([]);
    // What the preview and a static or Node.js build need, and nothing more.
    expect(Object.keys(pkg.devDependencies).sort()).toEqual([...STARTER_PACKAGES].sort());
    expect(Object.keys(lock.packages[''].devDependencies).sort()).toEqual([...STARTER_PACKAGES].sort());
  });

  it('resolves every host’s tools with the starter’s own in the reference lock their first build starts npm from (#3823)', () => {
    const read = (f: string) => JSON.parse(readFileSync(join(process.cwd(), 'templates/sveltekit-brochure', f), 'utf8'));
    const starter = read('files/package.json');
    const starterLock = read('files/package-lock.json');
    const pkg = read('host-tools/package.json');
    const lock = read('host-tools/package-lock.json');
    // The starter's tools at the starter's versions, and each host's at its pin, in both files.
    const wanted = { ...starter.devDependencies, ...HOST_TOOL_PINS };
    expect(pkg.devDependencies).toEqual(wanted);
    expect(lock.packages[''].devDependencies).toEqual(wanted);
    for (const [name, version] of Object.entries(HOST_TOOL_PINS))
      expect(lock.packages[`node_modules/${name}`], name).toMatchObject({ version });
    // The starter's packages are the reference's, wherever they sit: a refresh of one is a refresh of both.
    for (const [path, entry] of Object.entries(starterLock.packages as Record<string, unknown>))
      if (path) expect(lock.packages[path], path).toEqual(entry);
    // Everything comes from the public registry, with the checksum npm verifies it against.
    for (const [path, entry] of Object.entries(lock.packages as Record<string, { resolved?: string; integrity?: string }>)) {
      if (!path) continue;
      expect(entry.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(entry.integrity, path).toBeTruthy();
    }
    // Cloudflare's Vite plugin uses the project's own Wrangler, never a second copy with its own workerd.
    expect(lock.packages['node_modules/@cloudflare/vite-plugin'].dependencies.wrangler).toBe(HOST_TOOL_PINS.wrangler);
    // Vite and the starter use the same Rolldown and native bindings.
    for (const tree of [starterLock, lock]) {
      const copies = Object.keys(tree.packages).filter((path) => path.endsWith('/rolldown'));
      expect(copies).toEqual(['node_modules/rolldown']);
    }
    const copies = Object.keys(lock.packages).filter((p) => /node_modules\/(wrangler|workerd|miniflare)$/.test(p));
    expect(copies.sort()).toEqual(['node_modules/miniflare', 'node_modules/workerd', 'node_modules/wrangler']);
  });
});

describe('a build that stops at an endpoint', () => {
  const failed = {
    ok: false,
    error: 'Encountered dynamic routes',
    logs: [
      '@sveltejs/adapter-static: all routes must be fully prerenderable, but found the following routes that are dynamic:',
      '  - src/routes/api/search',
      '  - src/routes/api/posts/[id]',
      'You have the following options:'
    ]
  };

  it('names the endpoints and the two ways on, on a static website', () => {
    const r = explainBuildFailure(starter(), failed);
    expect(r.message).toBe(
      'The website is set to Static site, which cannot answer pages or API endpoints that need a server: src/routes/api/search and src/routes/api/posts/[id]. Choose Site with server under Deployment in Site settings (with Developer mode on) to publish them to a host or export them as a Node.js server, then publish or export again.'
    );
    // Another failure of a static build is said as before.
    expect(explainBuildFailure(starter(), { error: 'Something else broke', logs: ['  - src/routes/api/search'] }).message).not.toContain(
      'Node.js server'
    );
    expect(r.warnings[0]).toContain('export const prerender = true');
    expect(r.details).toContain(r.message);
    // Each way on leads to where it is fixed, Deployment first (#2141).
    expect(r.fixes).toEqual([
      { kind: 'siteSection', section: 'site-deployment' },
      { kind: 'siteSection', section: 'site-endpoints' }
    ]);
  });

  it('is any other failure on a Node.js server, which builds them', () => {
    const node = explainBuildFailure(run(starter(), { type: 'site.update', deployTarget: 'node' }), failed);
    expect(node.message).not.toContain('Choose Site with server');
    expect(node.fixes ?? []).not.toContainEqual({ kind: 'siteSection', section: 'site-deployment' });
  });
});

describe('what a Node.js server goes out with', () => {
  it('a package that starts it as ES modules, with the packages its server code imports, and a README that says how', async () => {
    const project = temp();
    const out = join(project, 'build');
    mkdirSync(out);
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({
        name: 'harbour',
        version: '1.2.0',
        type: 'module',
        engines: { node: '>=22.17.0' },
        devDependencies: { vite: '8.3.8' },
        dependencies: { nanoid: '^5.0.0' }
      })
    );
    await writeNodeServerFiles(out, starter(), project);
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toEqual({
      name: 'harbour',
      version: '1.2.0',
      private: true,
      type: 'module',
      scripts: { start: 'node index.js' },
      engines: { node: '>=22.17.0' },
      dependencies: { nanoid: '^5.0.0' }
    });
    const readme = readFileSync(join(out, 'README.md'), 'utf8');
    // No lockfile to install from exactly.
    expect(readme).toContain('npm install --omit=dev');
    expect(readme).toContain('node index.js');
    expect(readme).toContain('ORIGIN');
    expect(nodeServerReadme('Harbour Lane')).not.toContain('npm ci');
  });

  it('with the project’s lockfile, and a manifest that lists what it does, when its server code imports packages', async () => {
    const project = temp();
    const out = join(project, 'build');
    mkdirSync(out);
    const lock = JSON.stringify({
      name: 'harbour',
      lockfileVersion: 3,
      packages: { '': { dependencies: { nanoid: '5.0.1' }, devDependencies: { vite: '8.3.8' } } }
    });
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({
        name: 'harbour',
        type: 'module',
        engines: { node: '>=24' },
        devDependencies: { vite: '8.3.8' },
        dependencies: { nanoid: '5.0.1' },
        overrides: { foo: '1.0.0' }
      })
    );
    writeFileSync(join(project, 'package-lock.json'), lock);
    await writeNodeServerFiles(out, starter(), project);
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toMatchObject({
      type: 'module',
      engines: { node: '>=24' },
      dependencies: { nanoid: '5.0.1' },
      devDependencies: { vite: '8.3.8' },
      overrides: { foo: '1.0.0' }
    });
    expect(readFileSync(join(out, 'package-lock.json'), 'utf8')).toBe(lock);
    expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain('npm ci --omit=dev');
    // None at all: no lockfile goes with it.
    const bare = temp();
    mkdirSync(join(bare, 'build'));
    writeFileSync(join(bare, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { vite: '8.3.8' } }));
    writeFileSync(join(bare, 'package-lock.json'), lock);
    await writeNodeServerFiles(join(bare, 'build'), starter(), bare);
    expect(existsSync(join(bare, 'build', 'package-lock.json'))).toBe(false);
    // Packages but no lockfile to install them from: npm ci cannot, npm install can.
    const unlocked = temp();
    mkdirSync(join(unlocked, 'build'));
    writeFileSync(join(unlocked, 'package.json'), JSON.stringify({ name: 'x', dependencies: { nanoid: '^5.0.0' } }));
    await writeNodeServerFiles(join(unlocked, 'build'), starter(), unlocked);
    expect(readFileSync(join(unlocked, 'build', 'README.md'), 'utf8')).toContain('npm install --omit=dev');
    expect(readFileSync(join(unlocked, 'build', 'README.md'), 'utf8')).not.toContain('npm ci');
    // Nor the build's own tools, which npm install would fetch for nothing (or fail to, from a path it does not have).
    const both = temp();
    mkdirSync(join(both, 'build'));
    writeFileSync(
      join(both, 'package.json'),
      JSON.stringify({ name: 'x', dependencies: { nanoid: '^5.0.0' }, devDependencies: { tools: 'file:../tools.tgz' } })
    );
    await writeNodeServerFiles(join(both, 'build'), starter(), both);
    expect(JSON.parse(readFileSync(join(both, 'build', 'package.json'), 'utf8')).devDependencies).toBeUndefined();
  });

  it('names the variables its endpoints declare in its README and a .env.example, never a value (#3055)', async () => {
    const project = temp();
    const out = join(project, 'build');
    mkdirSync(join(project, 'src'), { recursive: true });
    mkdirSync(out);
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'harbour' }));
    // Only valid names are written: one SvelteKit or the server keeps for itself is dropped as the panel drops it.
    writeFileSync(join(project, 'src', 'env-names.json'), JSON.stringify(['SEARCH_API_KEY', 'MAIL_TOKEN', 'PORT', 'not a name']));
    writeFileSync(join(project, '.env'), 'SEARCH_API_KEY=sk-live-secret\nMAIL_TOKEN=tok-secret\nLOCAL_ONLY=x\n');
    const names = await nodeServerEnvNames(project);
    expect(names).toEqual(['SEARCH_API_KEY', 'MAIL_TOKEN']);
    expect(await writeNodeServerFiles(out, starter(), project, false, names)).toBeNull();
    const readme = readFileSync(join(out, 'README.md'), 'utf8');
    const environment = readme.slice(readme.indexOf('## Environment'), readme.indexOf('See [adapter-node'));
    expect(environment).toContain('- `SEARCH_API_KEY`');
    expect(environment).toContain('- `MAIL_TOKEN`');
    expect(environment).toContain('`.env.example`');
    expect(environment).not.toContain('PORT`');
    const example = readFileSync(join(out, '.env.example'), 'utf8');
    expect(example.split('\n').filter((l) => l && !l.startsWith('#'))).toEqual(['SEARCH_API_KEY=', 'MAIL_TOKEN=']);
    for (const text of [readme, example]) {
      expect(text).not.toContain('secret');
      expect(text).not.toContain('LOCAL_ONLY');
    }
    expect(existsSync(join(out, '.env'))).toBe(false);
    const note = nodeServerHostNote(false, ['SEARCH_API_KEY', 'MAIL_TOKEN']);
    expect(note).toContain('SEARCH_API_KEY and MAIL_TOKEN');
    expect(note).toContain('.env.example');
    // Many: the note names a few, and the template and README every one.
    const many = Array.from({ length: 12 }, (_, i) => `KEY_${i}`);
    expect(nodeServerHostNote(false, many)).toContain('KEY_7 and 4 more (all listed in .env.example');
    expect(nodeServerHostNote(false, many)).not.toContain('KEY_8');
    // Whatever the build left at the template's name is replaced, never written through.
    const elsewhere = join(project, 'elsewhere.txt');
    writeFileSync(elsewhere, 'untouched');
    rmSync(join(out, '.env.example'));
    symlinkSync(elsewhere, join(out, '.env.example'));
    expect(await writeNodeServerFiles(out, starter(), project, false, names)).toBeNull();
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
    expect(lstatSync(join(out, '.env.example')).isFile()).toBe(true);
    expect(nodeServerHostNote(true, ['SEARCH_API_KEY'])).toMatch(
      /environment variable its API endpoints read: SEARCH_API_KEY \(.*password/
    );
  });

  it('goes without a .env.example when its endpoints declare no variables (#3055)', async () => {
    for (const names of [null, '[]', 'not json']) {
      const project = temp();
      const out = join(project, 'build');
      mkdirSync(join(project, 'src'), { recursive: true });
      mkdirSync(out);
      writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'harbour' }));
      if (names !== null) writeFileSync(join(project, 'src', 'env-names.json'), names);
      writeFileSync(join(project, '.env'), 'STRAY=value\n');
      expect(await writeNodeServerFiles(out, starter(), project, false, await nodeServerEnvNames(project))).toBeNull();
      expect(existsSync(join(out, '.env.example'))).toBe(false);
      const readme = readFileSync(join(out, 'README.md'), 'utf8');
      expect(readme).toContain('such as API keys its endpoints read');
      expect(readme).not.toContain('.env.example');
      expect(readme).not.toContain('STRAY');
    }
    expect(nodeServerHostNote()).not.toContain('.env.example');
  });

  it('carries project-local runtime tarballs at the paths npm installs them from (#1772)', async () => {
    const project = temp();
    const out = join(project, 'build');
    mkdirSync(out);
    mkdirSync(join(project, 'vendor'));
    writeFileSync(join(project, 'vendor', 'hours.tgz'), 'local hours tarball');
    writeFileSync(join(project, 'vendor', 'policy update.tgz'), 'local policy tarball');
    writeFileSync(join(project, 'package.json'), JSON.stringify({ dependencies: { hours: 'file:vendor/hours.tgz' } }));
    const lock = JSON.stringify({
      packages: {
        'node_modules/hours': { resolved: 'file:vendor/hours.tgz' },
        'node_modules/policy': { resolved: 'file:vendor/policy%20update.tgz' },
        'node_modules/dev-only': { dev: true, resolved: 'file:../dev-only.tgz' }
      }
    });
    writeFileSync(join(project, 'package-lock.json'), lock);

    expect(await writeNodeServerFiles(out, starter(), project)).toBeNull();
    expect(readFileSync(join(out, 'vendor', 'hours.tgz'), 'utf8')).toBe('local hours tarball');
    expect(readFileSync(join(out, 'vendor', 'policy update.tgz'), 'utf8')).toBe('local policy tarball');
    expect(readFileSync(join(out, 'package-lock.json'), 'utf8')).toBe(lock);
  });

  it.each(['file:../hours.tgz', 'file:vendor/missing.tgz', 'file:vendor/hours'])(
    'explains a local runtime package that cannot travel (%s)',
    async (spec) => {
      const project = temp();
      const out = join(project, 'build');
      mkdirSync(out);
      writeFileSync(join(project, 'package.json'), JSON.stringify({ dependencies: { hours: spec } }));

      expect(await writeNodeServerFiles(out, starter(), project)).toMatch(/local package “hours”.*tarball inside the project/);
      expect(existsSync(join(out, 'package.json'))).toBe(false);
    }
  );

  it('nothing rewritten in its build, whose files the server has measured: what would be is listed instead', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'client/_app'), { recursive: true });
    writeFileSync(join(dir, 'client/_app/pkg.jpg'), geotaggedJpeg());
    writeFileSync(join(dir, 'client/index.html'), `<img src="data:image/jpeg;base64,${geotaggedJpeg().toString('base64')}">`);
    const unrewritten: string[] = [];
    expect(await cleanBuiltSite(dir, undefined, { unrewritten })).toEqual([]);
    expect(unrewritten.sort()).toEqual(['client/_app/pkg.jpg', 'client/index.html']);
    expect(readFileSync(join(dir, 'client/_app/pkg.jpg')).equals(geotaggedJpeg())).toBe(true);
    expect(nodeUncleanedMessage(unrewritten)).toContain('_app/pkg.jpg');
    expect(existsSync(join(dir, 'client/_app/pkg.jpg.br'))).toBe(false);
  });

  it('a README names the Shopify storefront only for a site connected to a store, and knows both as its own (#4215)', () => {
    const none = projectReadme('Harbour Lane');
    const shop = projectReadme('Harbour Lane', false, undefined, false, false, null, false, false, '', true);
    expect(none).not.toContain('Shopify');
    expect(none).not.toContain('_shop/');
    expect(shop).toContain('### Shopify storefront');
    expect(shop).toContain('build/_shop/');
    expect(isGeneratedReadme(none)).toBe(true);
    expect(isGeneratedReadme(shop)).toBe(true);
    expect(projectReadme('Harbour Lane', false, undefined, false, false, null, true, false, '', true)).not.toContain(
      '### Shopify storefront'
    );
  });

  it('a project README that says it is a Node.js server, which the app still knows as its own', () => {
    const node = projectReadme('Harbour Lane', false, undefined, false, false, null, true);
    expect(node).toContain('node build/index.js');
    expect(node).toContain('src/env.js');
    expect(node).not.toContain('### Not-found page');
    expect(isGeneratedReadme(node)).toBe(true);
    const plain = projectReadme('Harbour Lane');
    expect(plain).toContain('### Not-found page');
    expect(plain).toContain('build the static website into build/');
    // #1905: the static README says to upload the hidden .nojekyll; a server is never published to GitHub Pages.
    expect(plain).toContain(
      'keep the hidden `.nojekyll` file (`static/.nojekyll`, `build/.nojekyll` after a build) at the top of the folder it publishes'
    );
    expect(node).not.toContain('.nojekyll');
    expect(isGeneratedReadme(plain)).toBe(true);
    // #2523: how the same project builds for each host instead, and where each build goes; a static website's says none.
    expect(node).toContain('### Building for Vercel, Netlify or Cloudflare');
    for (const line of [
      'SITEORIGIN_ADAPTER=vercel npm run build      # .vercel/output/',
      'SITEORIGIN_ADAPTER=netlify npm run build     # build/ and .netlify/',
      'SITEORIGIN_ADAPTER=cloudflare npm run build  # .svelte-kit/cloudflare/, a Cloudflare Worker with static assets'
    ])
      expect(node).toContain(line);
    for (const step of [
      '$env:SITEORIGIN_ADAPTER = "vercel"',
      'Remove-Item Env:SITEORIGIN_ADAPTER',
      'set SITEORIGIN_ADAPTER=vercel',
      'set "SITEORIGIN_ADAPTER="',
      'vercel deploy --prebuilt',
      'npx wrangler deploy --keep-vars',
      'give `--name`',
      'symbolic links'
    ])
      expect(node, step).toContain(step);
    expect(plain).not.toContain('SITEORIGIN_ADAPTER');
    // A server's static/ has no hosts' caching rules (they are a static website's), so its README claims none.
    expect(node).not.toContain('It always holds `_headers`');
    expect(node).toContain('Markdown copies of pages.\n');
    expect(plain).toContain('Markdown copies of pages and `_redirects`. It always holds');
    expect(plain).toContain(
      'It always holds `_headers`, the caching rules Cloudflare Pages and Netlify read (see Caching above), and `.htaccess`, the not-found page, redirect, caching and security header rules Apache and LiteSpeed read (see Redirects and Caching above).'
    );
  });
});
