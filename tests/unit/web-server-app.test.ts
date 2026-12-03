/**
 * A full site's target on the author's own web server, what a server was found to run, and the layout of a Node.js
 * server's build (#3335): the shapes the rest of publishing to cPanel's Node.js apps builds against, and their checks.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bindingOk, DEPLOY_STATE_FILE, readDeployBinding, readDeployBindings, writeDeployBinding } from '../../src/main/hosting/binding';
import { nodeServerLayoutProblem } from '../../src/main/hosting/node-server-layout';
import type { StagedServerBuild } from '../../src/main/hosting/provider';
import { serverArtifact } from '../../src/main/hosting/publish';
import { WEB_SERVER_CAPABILITIES } from '../../src/main/hosting/web-server-host';
import { HOSTING_PROVIDER_KINDS, hostingCan, hostingKindNoun, hostingKindTakes, type HostingBinding } from '@shared/hosting';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { nodeVersionMeets, webServerAppAddress, webServerAppRoot, webServerFactsOk, webServerMinNodeOk, webServerNodeAppOk, webServerNodeReport, webServerNodeReportOk, webServerStartupFile, type WebServerNodeReport } from '@shared/web-server-app';
import { EXISTING_APPS, JAILED_APP_BINDING, NODE_REPORTS, nodeServerBuild, nodeServerFiles, nodeVersion, serverFacts, webServerAppBinding, webServerStaticBinding } from './fixtures/web-server-node';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-web-server-app-')));
  dirs.push(d);
  return d;
};

describe('a full site’s target on a web server', () => {
  it('is kept in deploy.json beside the static site’s, each as it was written', async () => {
    const dir = temp();
    const owner = { projectId: 'p1', dir };
    mkdirSync(join(dir, '.siteorigin'));
    const folder = webServerStaticBinding();
    await writeDeployBinding(dir, owner, folder);
    for (const app of [webServerAppBinding(), JAILED_APP_BINDING]) {
      // Nothing but the target's own fields is written.
      await writeDeployBinding(dir, owner, { ...app, app: { ...app.app!, password: 'hunter2' } as never });
      expect(await readDeployBindings(dir, owner)).toEqual({ static: folder, full: app });
      expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain('hunter2');
    }
    // A damaged full site's target leaves the static one as it is.
    const path = join(dir, DEPLOY_STATE_FILE);
    const stored = JSON.parse(readFileSync(path, 'utf8'));
    delete stored.bindings.full.app;
    writeFileSync(path, JSON.stringify(stored));
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(folder);
    await expect(readDeployBinding(dir, owner, 'full')).rejects.toThrow();
  });

  it('is an app or a folder, never one read as the other, and names its app by its folder in cPanel', () => {
    const app = webServerAppBinding();
    const folder = webServerStaticBinding();
    const refused: Array<[string, HostingBinding]> = [
      ['no app', { ...app, app: undefined }],
      ['no server', { ...app, server: undefined }],
      ['an app on a folder', { ...folder, app: app.app }],
      ['a static app', { ...app, mode: 'static' }],
      ['a full folder', { ...folder, mode: 'full' }],
      ['another site ID', { ...JAILED_APP_BINDING, siteId: JAILED_APP_BINDING.server!.folder }],
      ['a folder under another ID', { ...folder, siteId: 'elsewhere' }],
      ['an app at another host', { ...app, provider: 'cloudflare', kind: 'worker', server: undefined }],
      ['an address with a port', webServerAppBinding({ publicUrl: 'https://books.example:8443' })],
      ['an old minimum', webServerAppBinding({}, { minNode: '20.0.0' })],
      ['an absolute root', webServerAppBinding({}, { root: '/home/books/apps/books' })]
    ];
    expect([app, folder, JAILED_APP_BINDING].map(bindingOk)).toEqual([true, true, true]);
    expect(refused.filter(([, b]) => bindingOk(b)).map(([what]) => what)).toEqual([]);
  });

  it('can’t be published to yet: a web server still takes a static site alone', () => {
    expect(HOSTING_PROVIDER_KINDS['web-server']).toEqual(['folder', 'app']);
    expect(hostingKindTakes('web-server', 'folder', 'full')).toBe(false);
    expect(hostingKindTakes('web-server', 'app', 'static')).toBe(false);
    expect(hostingCan(WEB_SERVER_CAPABILITIES, 'folder', 'static')).toBe(true);
    expect(hostingCan(WEB_SERVER_CAPABILITIES, 'app', 'full')).toBe(false);
    expect([hostingKindNoun('app'), hostingKindNoun('folder'), hostingKindNoun('pages')]).toEqual(['Node.js app', 'folder', 'pages project']);
  });

  it('checks the app’s folder, startup file and address', () => {
    expect(['apps/books', 'books/', ' apps/books '].map(webServerAppRoot)).toEqual(['apps/books', 'books', 'apps/books']);
    expect(['', '.', '/', '/home/books/app', '~/app', '../app', 'a//b', 'a\\b', 'a\nb', null].map(webServerAppRoot)).toEqual(Array(10).fill(null));
    expect(['app.js', 'app.cjs', 'build/start.cjs'].map(webServerStartupFile)).toEqual(['app.js', 'app.cjs', 'build/start.cjs']);
    expect(['app.mjs', 'app', '/app.js', '../app.cjs', 'a/../b.js', './app.js', 'C:app.js', '-r.js', 'a b.js', 'a;b.js', 'app.js\n', '.js', undefined].map(webServerStartupFile)).toEqual(Array(13).fill(null));
    expect(webServerAppAddress('https://books.example')).toEqual({ domain: 'books.example', path: '' });
    expect(webServerAppAddress('https://books.example/shop/uk')).toEqual({ domain: 'books.example', path: 'shop/uk' });
    expect(['https://books.example/', 'http://books.example', 'https://books.example:8443', 'https://192.0.2.1', 'https://books.example/a/../b', '', undefined].map(webServerAppAddress)).toEqual(Array(7).fill(null));
    expect(webServerNodeAppOk({ root: 'a', startupFile: 'app.cjs', minNode: NODE_SERVER_MIN_VERSION })).toBe(true);
    expect([null, {}, { root: 'a', startupFile: 'app.cjs' }, { root: 'a/', startupFile: 'app.cjs', minNode: NODE_SERVER_MIN_VERSION }].some(webServerNodeAppOk)).toBe(false);
  });
});

describe('Node.js versions', () => {
  it('compares by number, and says when a version is not precise enough', () => {
    const meets = (v: string) => nodeVersionMeets(v, '22.17.0');
    expect(['22.17.0', '22.17', '22.18.0', '24', '100.0.0'].map(meets)).toEqual(Array(5).fill(true));
    expect(['22.16.9', '22.9.0', '22.16', '20', '9'].map(meets)).toEqual(Array(5).fill(false));
    expect(meets('22')).toBe(null);
    expect(nodeVersionMeets('22.17', '22.17.1')).toBe(null);
    expect(nodeVersionMeets('22', '22.0.0')).toBe(true);
  });

  it('keeps a full minimum, no older than every Node.js server needs', () => {
    expect(['22.17.0', '24.0.0'].every(webServerMinNodeOk)).toBe(true);
    expect(['22.16.9', '22', '24', '22.17', '>=22.17.0', 'v22.17.0', '022.17.0', '22.17.0 ', 22].some(webServerMinNodeOk)).toBe(false);
  });

  it('is the one the projects’ own package.json asks for', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), 'utf8'));
    expect(pkg.engines.node).toBe(`>=${NODE_SERVER_MIN_VERSION}`);
  });
});

describe('what a web server can run', () => {
  it('comes to a verdict from what was found, with its reason', () => {
    const verdicts = Object.fromEntries(Object.entries(NODE_REPORTS).map(([name, r]) => [name, r.reason ? `${r.status}: ${r.reason}` : r.status]));
    expect(verdicts).toEqual({
      available: 'available',
      availableWithoutApps: 'available',
      noSelector: 'unavailable: no-selector',
      selectorOff: 'unavailable: selector-off',
      noVersions: 'unavailable: no-versions',
      onlyOldVersions: 'unavailable: old-node',
      unclearVersion: 'unknown: version-unclear',
      unreadSelector: 'unknown: unsettled',
      ftps: 'unknown: no-commands',
      sftpOnly: 'unknown: no-commands',
      timedOut: 'unknown: unsettled'
    });
    expect(Object.entries(NODE_REPORTS).filter(([, r]) => !webServerNodeReportOk(r)).map(([name]) => name)).toEqual([]);
    // A switched-off version is never the one that makes a server able to run the build.
    expect(webServerNodeReport(serverFacts({ versions: [nodeVersion('20', '20.19.0'), nodeVersion('24', '24.5.0', false)] }))).toMatchObject({ status: 'unavailable', reason: 'old-node' });
    // A build can need a newer Node.js than every server does.
    expect(webServerNodeReport(serverFacts(), '24.0.0')).toMatchObject({ status: 'unavailable', reason: 'old-node', minNode: '24.0.0' });
  });

  it('refuses a verdict the facts don’t come to: FTPS and SFTP-only accounts are never unavailable', () => {
    const said = (r: WebServerNodeReport, status: string, reason: string | null) => webServerNodeReportOk({ ...r, status, reason });
    for (const r of [NODE_REPORTS.ftps, NODE_REPORTS.sftpOnly, NODE_REPORTS.timedOut]) {
      for (const reason of ['no-selector', 'selector-off', 'no-versions', 'old-node', null]) expect(said(r, 'unavailable', reason)).toBe(false);
      expect(said(r, 'available', null)).toBe(false);
    }
    expect(said(NODE_REPORTS.onlyOldVersions, 'available', null)).toBe(false);
    expect(said(NODE_REPORTS.available, 'unknown', 'unsettled')).toBe(false);
    expect(webServerNodeReportOk({ ...NODE_REPORTS.available, minNode: '24.0.0' })).toBe(false);
    expect([null, {}, [], 'available'].some(webServerNodeReportOk)).toBe(false);
  });

  it('refuses facts that can’t all be true, and anything a probe read beyond them', () => {
    const ftps = NODE_REPORTS.ftps.facts;
    const bad: Record<string, unknown> = {
      'commands over FTPS': { ...ftps, commands: true },
      'FTPS left unsettled': { ...ftps, commands: null },
      'a missing selector where no command ran': { ...ftps, selector: 'missing' },
      'versions from a missing selector': serverFacts({ selector: 'missing', apps: null }),
      'apps from an unsettled selector': serverFacts({ selector: null, versions: null }),
      'a full version of another': serverFacts({ versions: [nodeVersion('22', '24.5.0')] }),
      'a full version that only starts alike': serverFacts({ versions: [nodeVersion('2', '22.18.0')] }),
      'a version twice': serverFacts({ versions: [nodeVersion('22'), nodeVersion('22')] }),
      'a version that is none': serverFacts({ versions: [nodeVersion('lts')] }),
      'an app’s variables': serverFacts({ apps: [{ ...EXISTING_APPS[0], env_vars: { KEY: 'secret' } } as never] }),
      'an app outside the home folder': serverFacts({ apps: [{ ...EXISTING_APPS[0], root: '/srv/app' }] }),
      'an app’s path with slashes': serverFacts({ apps: [{ ...EXISTING_APPS[0], path: '/shop' }] }),
      'an app twice': serverFacts({ apps: [EXISTING_APPS[0], EXISTING_APPS[0]] }),
      'a list with a hole': serverFacts({ apps: Array(1) as never }),
      'a folder with no home': serverFacts({ home: null }),
      'a home that is no absolute path': serverFacts({ home: 'home/books' }),
      'a folder in the home named absolutely': serverFacts({ folder: '/home/books/public_html' }),
      'raw output': { ...serverFacts(), output: 'KEY=secret' }
    };
    expect(Object.entries(bad).filter(([, f]) => webServerFactsOk(f)).map(([what]) => what)).toEqual([]);
    expect([serverFacts({ folder: '.' }), serverFacts({ folder: '/srv/www' }), serverFacts({ folder: '/home/books2' }), serverFacts({ folder: null }), serverFacts({ apps: null })].every(webServerFactsOk)).toBe(true);
  });
});

describe('a Node.js server’s build for a web server', () => {
  it('is handed over with every file in its place in the app’s folder, and the file that starts it', async () => {
    for (const base of ['', '/shop']) {
      const root = temp();
      const artifact = await serverArtifact(nodeServerBuild(root, base), { within: root });
      const parts = nodeServerFiles(base);
      expect(artifact.provider).toBe('web-server');
      expect(artifact.assets.files.map((f) => f.path)).toEqual(Object.keys(parts.assets));
      expect(artifact.server).toMatchObject({ dir: '', entries: ['app.cjs'] });
      expect(artifact.server.files.map((f) => f.path)).toEqual(Object.keys(parts.server));
      expect(artifact.config.files.map((f) => f.path)).toEqual(['package.json']);
      expect(artifact.server.files.find((f) => f.path === 'app.cjs')!.size).toBe(Buffer.byteLength(parts.server['app.cjs']));
    }
  });

  it('is refused with files out of place, or with no one file that starts it', async () => {
    const root = temp();
    const build = nodeServerBuild(root);
    const { assets, server, config } = build;
    const server2 = (over: Partial<StagedServerBuild['server']>) => ({ ...build, server: { ...server, ...over } });
    const bad: Record<string, [StagedServerBuild, RegExp]> = {
      'a folder of its own': [{ ...build, assets: { dir: 'client', files: ['favicon.svg'] } }, /own folder/],
      'server code among the served files': [server2({ files: [...server.files, 'client/secret.js'] }), /where visitors/],
      'settings among the served files': [{ ...build, config: { dir: '', files: [...config.files, 'Client/config.json'] } }, /where visitors/],
      'a served file beside the code': [{ ...build, assets: { dir: '', files: [...assets.files, 'robots.txt'] } }, /outside client/],
      'a file that Passenger serves': [server2({ files: [...server.files, 'public/server.js'] }), /keeps for itself/],
      'installed packages': [server2({ files: [...server.files, 'Node_Modules/a/index.js'] }), /keeps for itself/],
      'two startup files': [server2({ entries: ['app.cjs', 'index.js'] }), /starts it/],
      'no startup file': [server2({ entries: [] }), /starts it/],
      'a startup file that is not there': [server2({ entries: ['start.cjs'] }), /starts it/],
      'a startup file Passenger can’t require': [server2({ entries: ['app.mjs'], files: [...server.files, 'app.mjs'] }), /starts it/],
      'links': [server2({ links: ['again'] }), /links/],
      'no package.json': [{ ...build, config: { dir: '', files: [] } }, /package\.json/]
    };
    expect(nodeServerLayoutProblem(build)).toBe(null);
    for (const [what, [b, why]] of Object.entries(bad)) expect(nodeServerLayoutProblem(b), what).toMatch(why);
    await expect(serverArtifact({ ...build, config: { dir: '', files: [] } }, { within: root })).rejects.toThrow('can’t run on a web server, so it was not published: it has no package.json.');
  });
});
