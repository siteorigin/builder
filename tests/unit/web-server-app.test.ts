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
import {
  nodeVersionMeets,
  webServerAppAddress,
  webServerAppAwaitsSetup,
  webServerAppNotAnswering,
  webServerAppNotAnsweringMessage,
  webServerAppRoot,
  webServerAppSetupKey,
  webServerAppSetupValues,
  webServerFactsOk,
  webServerMinNodeOk,
  webServerNodeAppOk,
  webServerNodeReport,
  webServerNodeReportOk,
  webServerNodeUnavailableMessage,
  webServerStartupFile,
  type WebServerNodeReport
} from '@shared/web-server-app';
import {
  EXISTING_APPS,
  JAILED_APP_BINDING,
  NODE_REPORTS,
  SUBPATH_APP_BINDING,
  nodeServerBuild,
  nodeServerFiles,
  nodeVersion,
  serverFacts,
  webServerAppBinding,
  webServerStaticBinding
} from './fixtures/web-server-node';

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
    // The author's word for an app they set up (#3343), why its server can't run one, and a receipt whose check
    // expected the site's holding page, kept with what it expected.
    const receipt = {
      url: 'https://books.example/',
      revision: 1,
      publishedAt: '2026-12-03T00:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app' as const,
      mode: 'full' as const,
      forms: {},
      smoke: {
        status: 'failed' as const,
        checks: [{ kind: 'page' as const, result: 'failed' as const, path: '/', answer: 'HTTP 503' }],
        expect: 'unavailable' as const
      }
    };
    const kept = [
      webServerAppBinding({}, { manualSetup: { confirmed: false } }),
      webServerAppBinding({}, { manualSetup: null, nodeUnavailable: 'selector-off' }),
      { ...webServerAppBinding(), receipt }
    ];
    for (const app of [webServerAppBinding(), SUBPATH_APP_BINDING, JAILED_APP_BINDING, ...kept]) {
      // Nothing but the target's own fields is written.
      await writeDeployBinding(dir, owner, { ...app, app: { ...app.app!, password: 'hunter2' } as never });
      expect(await readDeployBindings(dir, owner)).toEqual({ static: folder, full: app });
      const text = readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8');
      expect(JSON.parse(text).bindings.full.app).toEqual(app.app);
      expect(text).not.toContain('hunter2');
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
    const receipt = {
      url: 'https://books.example/',
      revision: 1,
      publishedAt: '2026-12-03T00:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {}
    } as HostingBinding['receipt'] & object;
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
      ['an app of a cloud host', { ...app, provider: 'netlify', server: undefined }],
      ['another account', { ...app, accountId: 'sftp://x@ftp.books.example:22' }],
      ['another name', { ...app, siteName: 'x.example' }],
      ['no folder', { ...app, server: { ...app.server!, folder: null as never } }],
      ['a startup file Passenger can’t load', webServerAppBinding({}, { startupFile: 'index.js' })],
      ['a receipt of a folder', { ...app, receipt: { ...receipt, kind: 'folder', mode: 'static' } }],
      ['a minimum without its release', webServerAppBinding({}, { minNode: '22' })],
      ['an absolute root', webServerAppBinding({}, { root: '/home/books/apps/books' })]
    ];
    // A target saved by a Builder whose build needed an older Node.js stays one: publishing sets the app up for the build it makes now (#3341).
    expect(
      [app, folder, SUBPATH_APP_BINDING, JAILED_APP_BINDING, { ...app, receipt }, webServerAppBinding({}, { minNode: '20.0.0' })].map(
        bindingOk
      )
    ).toEqual(Array(6).fill(true));
    // Not text at all: refused, never thrown on.
    expect(bindingOk({ ...folder, server: { ...folder.server!, host: null, folder: null, publicUrl: null } })).toBe(false);
    expect(refused.filter(([, b]) => bindingOk(b)).map(([what]) => what)).toEqual([]);
  });

  it('takes a static site in a folder and a full site in a Node.js app (#3339), and neither in the other', () => {
    expect(HOSTING_PROVIDER_KINDS['web-server']).toEqual(['folder', 'app']);
    expect(hostingKindTakes('web-server', 'folder', 'full')).toBe(false);
    expect(hostingKindTakes('web-server', 'app', 'static')).toBe(false);
    expect(hostingCan(WEB_SERVER_CAPABILITIES, 'folder', 'static')).toBe(true);
    expect(hostingCan(WEB_SERVER_CAPABILITIES, 'folder', 'full')).toBe(false);
    expect([hostingCan(WEB_SERVER_CAPABILITIES, 'app', 'full'), hostingCan(WEB_SERVER_CAPABILITIES, 'app', 'static')]).toEqual([
      true,
      false
    ]);
    expect([hostingKindNoun('app'), hostingKindNoun('folder'), hostingKindNoun('pages')]).toEqual([
      'Node.js app',
      'folder',
      'pages project'
    ]);
  });

  it('checks the app’s folder, startup file and address', () => {
    expect(['apps/books', 'books/', ' apps/books '].map(webServerAppRoot)).toEqual(['apps/books', 'books', 'apps/books']);
    expect(['', '.', '/', '/home/books/app', '~/app', '../app', 'a//b', 'a\\b', 'a\nb', null].map(webServerAppRoot)).toEqual(
      Array(10).fill(null)
    );
    const long = (n: number) => `${'a'.repeat(n - 4)}.cjs`;
    expect(['app.cjs', 'build/start.cjs', long(255)].map(webServerStartupFile)).toEqual(['app.cjs', 'build/start.cjs', long(255)]);
    expect(
      ['app.js', 'public/app.cjs', 'Client/app.cjs', 'tmp/app.cjs', 'node_modules/a/b.cjs', long(256)].map(webServerStartupFile)
    ).toEqual(Array(6).fill(null));
    expect(
      [
        'app.mjs',
        'app',
        '/app.cjs',
        '../app.cjs',
        'a/../b.cjs',
        './app.cjs',
        'C:app.cjs',
        '-r.cjs',
        'a b.cjs',
        'a;b.cjs',
        'app.cjs\n',
        '.cjs',
        undefined
      ].map(webServerStartupFile)
    ).toEqual(Array(13).fill(null));
    expect(webServerAppAddress('https://books.example')).toEqual({ domain: 'books.example', path: '' });
    expect(webServerAppAddress('https://books.example/shop/uk')).toEqual({ domain: 'books.example', path: 'shop/uk' });
    expect(
      [
        'https://books.example/',
        'http://books.example',
        'https://books.example:8443',
        'https://192.0.2.1',
        'https://books.example/a/../b',
        '',
        null,
        undefined
      ].map(webServerAppAddress)
    ).toEqual(Array(8).fill(null));
    const ok = { root: 'a', startupFile: 'app.cjs', minNode: NODE_SERVER_MIN_VERSION, manualSetup: null, nodeUnavailable: null };
    expect(
      [ok, { ...ok, manualSetup: { confirmed: false } }, { ...ok, manualSetup: { confirmed: true }, nodeUnavailable: 'old-node' }].map(
        webServerNodeAppOk
      )
    ).toEqual([true, true, true]);
    expect(
      [
        null,
        {},
        { root: 'a', startupFile: 'app.cjs' },
        { ...ok, root: 'a/' },
        { ...ok, root: null },
        { ...ok, startupFile: 'app.mjs' },
        { ...ok, manualSetup: undefined },
        { ...ok, manualSetup: {} },
        { ...ok, manualSetup: { confirmed: 'yes' } },
        { ...ok, manualSetup: { confirmed: true, by: 'x' } },
        { ...ok, nodeUnavailable: undefined },
        { ...ok, nodeUnavailable: 'no-commands' }
      ].some(webServerNodeAppOk)
    ).toBe(false);
  });
});

describe('the Setup Node.js App step (#3343)', () => {
  it('gives cPanel’s form this site’s values: an app at the root of its domain', () => {
    const app = webServerAppBinding({ publicUrl: 'https://books.example' });
    expect(webServerAppSetupValues(app.app!, app.server!.publicUrl)).toEqual({
      minNode: NODE_SERVER_MIN_VERSION,
      mode: 'Production',
      root: 'apps/books',
      domain: 'books.example',
      path: '',
      startupFile: 'app.cjs'
    });
  });

  it('gives cPanel’s form this site’s values: an app under a path, reached by an account limited to its folder', () => {
    expect(webServerAppSetupValues(SUBPATH_APP_BINDING.app!, SUBPATH_APP_BINDING.server!.publicUrl)).toEqual({
      minNode: NODE_SERVER_MIN_VERSION,
      mode: 'Production',
      root: 'apps/shop',
      domain: 'books.example',
      path: 'shop',
      startupFile: 'app.cjs'
    });
    // cPanel names the folder the jailed FTP account sees as /: the app's root, never the connection's folder.
    expect(JAILED_APP_BINDING.server!.folder).toBe('/');
    expect(webServerAppSetupValues(JAILED_APP_BINDING.app!, JAILED_APP_BINDING.server!.publicUrl)).toMatchObject({
      root: 'apps/shop',
      path: 'shop'
    });
    // Each value is this app's own: another startup file and Node.js version are given as they are.
    expect(
      webServerAppSetupValues({ root: 'apps/shop', startupFile: 'server.cjs', minNode: '24.1.0' }, 'https://www.books.example/shop/uk')
    ).toEqual({
      minNode: '24.1.0',
      mode: 'Production',
      root: 'apps/shop',
      domain: 'www.books.example',
      path: 'shop/uk',
      startupFile: 'server.cjs'
    });
    // As the form holds them, typed: a folder with a slash after it is the same folder.
    expect(
      webServerAppSetupValues(
        { root: 'apps/shop/', startupFile: 'app.cjs', minNode: NODE_SERVER_MIN_VERSION },
        'https://books.example/shop'
      )
    ).toMatchObject({ root: 'apps/shop' });
    // Nothing cPanel takes: no values.
    for (const [root, url] of [
      ['', 'https://books.example'],
      ['/', 'https://books.example'],
      ['apps/shop', 'https://books.example:8443'],
      ['apps/shop', null],
      ['apps/shop', 'https://192.0.2.1']
    ])
      expect(webServerAppSetupValues({ root: root as string, startupFile: 'app.cjs', minNode: NODE_SERVER_MIN_VERSION }, url)).toBe(null);
  });

  it('waits for the author’s word only where the author sets the app up, and holds it for that very app', () => {
    const app = webServerAppBinding({}, { manualSetup: { confirmed: false } });
    expect(
      [app, webServerAppBinding(), webServerAppBinding({}, { manualSetup: null }), webServerStaticBinding(), null].map(
        webServerAppAwaitsSetup
      )
    ).toEqual([true, false, false, false, false]);
    const key = webServerAppSetupKey(app);
    // The same app, reached the same way: the same word. A password, a receipt or the binding's ID is not the app.
    const same = {
      ...app,
      id: 'hb_other',
      receipt: null,
      app: { ...app.app!, manualSetup: { confirmed: true }, nodeUnavailable: 'old-node' as const }
    };
    expect(webServerAppSetupKey(same)).toBe(key);
    for (const changed of [
      { port: 2222 },
      { protocol: 'ftps' as const },
      { username: 'other' },
      { host: 'other.example' },
      { folder: 'apps/other' },
      { publicUrl: 'https://books.example/shop' },
      { trustedFingerprint: `SHA256:${'B'.repeat(43)}` }
    ])
      expect(webServerAppSetupKey(webServerAppBinding(changed, { manualSetup: { confirmed: false } })), JSON.stringify(changed)).not.toBe(
        key
      );
    for (const changed of [{ root: 'apps/other' }, { startupFile: 'server.cjs' }, { minNode: '24.1.0' }])
      expect(
        webServerAppSetupKey(webServerAppBinding({}, { ...changed, manualSetup: { confirmed: false } })),
        JSON.stringify(changed)
      ).not.toBe(key);
  });

  it('finds no app answering when the page didn’t load, and not when something answered as an app does, the host asked for a sign-in or the check was cut short', () => {
    const page = (answer: string) => ({
      status: 'failed' as const,
      checks: [
        { kind: 'page' as const, result: 'failed' as const, path: '/shop/', answer },
        { kind: 'not-found' as const, result: 'passed' as const }
      ]
    });
    // Nothing, the server's own refusal or not-found page for the folder there, or Passenger's error for an app it can't start.
    expect(['no answer', 'HTTP 403', 'HTTP 404', 'HTTP 500', 'HTTP 502', 'HTTP 503'].map((a) => webServerAppNotAnswering(page(a)))).toEqual(
      Array(6).fill(true)
    );
    // Something answering as an app may: a redirect, a page that isn't HTML, another page, a sign-in to the host.
    expect(
      ['HTTP 302', 'HTTP 401', 'HTTP 200 without a page', 'another page', 'a sign-in to the host'].map((a) =>
        webServerAppNotAnswering(page(a))
      )
    ).toEqual(Array(5).fill(false));
    // An old address the site's own server code redirects did redirect: the app is there, whatever its home page did.
    expect(
      webServerAppNotAnswering({ ...page('HTTP 404'), checks: [...page('HTTP 404').checks, { kind: 'redirect', result: 'passed' }] })
    ).toBe(false);
    // An endpoint's check passes on the server's own refusal (403) as well, so it says nothing of the app.
    for (const result of ['passed', 'failed'] as const)
      expect(
        webServerAppNotAnswering({
          ...page('HTTP 403'),
          checks: [...page('HTTP 403').checks, { kind: 'endpoint', result, ...(result === 'failed' ? { answer: 'HTTP 404' } : {}) }]
        }),
        result
      ).toBe(true);
    expect(
      webServerAppNotAnswering({
        status: 'failed',
        checks: [
          { kind: 'page', result: 'passed' },
          { kind: 'endpoint', result: 'failed', answer: 'HTTP 500' }
        ]
      })
    ).toBe(false);
    expect(webServerAppNotAnswering({ status: 'interrupted', checks: [] })).toBe(false);
    expect(webServerAppNotAnswering({ ...page('HTTP 503'), expect: 'unavailable' })).toBe(false);
    expect([undefined, null].map(webServerAppNotAnswering)).toEqual([false, false]);
    expect(webServerAppNotAnsweringMessage(page('HTTP 503'))).toMatch(
      /^\/shop\/ didn’t load \(HTTP 503\) when it was checked, so the Node\.js app isn’t answering at that address\. Check the Setup Node\.js App step/
    );
    expect(
      webServerAppNotAnsweringMessage({ status: 'failed', checks: [{ kind: 'page', result: 'failed', path: '/', answer: 'no answer' }] })
    ).toMatch(/^The home page didn’t load when/);
    // The app asked first which release it runs (#3340), with nothing else asked: no app there answers it the same way,
    // while its previous release, or cPanel's stub, is an app answering.
    const release = (answer: string) => ({
      status: 'failed' as const,
      checks: [{ kind: 'release' as const, result: 'failed' as const, path: '/', answer }]
    });
    expect(['no answer', 'HTTP 404', 'HTTP 503'].map((a) => webServerAppNotAnswering(release(a)))).toEqual([true, true, true]);
    expect(['the previous version', 'HTTP 200'].map((a) => webServerAppNotAnswering(release(a)))).toEqual([false, false]);
    expect(webServerAppNotAnsweringMessage(release('HTTP 503'))).toMatch(/^The home page didn’t load \(HTTP 503\) when it was checked/);
  });

  it('says in plain words why a server runs no Node.js apps, and that a static site still publishes there', () => {
    expect(webServerNodeUnavailableMessage('no-selector')).toMatch(
      /no Setup Node\.js App.*A static site still publishes to this server\.$/
    );
    expect(webServerNodeUnavailableMessage('selector-off')).toContain('turned Node.js apps off');
    expect(webServerNodeUnavailableMessage('no-versions')).toContain('offers no Node.js version');
    expect(webServerNodeUnavailableMessage('old-node', '22.17.0')).toContain('older than 22.17.0');
    expect(webServerNodeUnavailableMessage('old-node', '24.1.0')).toContain('older than 24.1.0');
  });
});

describe('Node.js versions', () => {
  it('compares by number, and says when a version is not precise enough', () => {
    const meets = (v: string) => nodeVersionMeets(v, '22.17.0');
    expect(['22.17.0', '22.17', '22.18.0', '24', '100.0.0'].map(meets)).toEqual(Array(5).fill(true));
    expect(['22.16.9', '22.9.0', '22.16', '20', '9'].map(meets)).toEqual(Array(5).fill(false));
    expect(meets('22')).toBe(null);
    expect(nodeVersionMeets('22.17', '22.17.1')).toBe(null);
    expect(nodeVersionMeets('22.17.0', '22.17.1')).toBe(false);
    expect(nodeVersionMeets('22', '22.0.1')).toBe(null);
    expect(nodeVersionMeets('22', '22.0.0')).toBe(true);
  });

  it('keeps a full minimum, no older than every Node.js server needs', () => {
    expect(['22.17.0', '24.0.0'].every(webServerMinNodeOk)).toBe(true);
    expect(
      ['22.16.9', '22', '24', '22.17', '>=22.17.0', 'v22.17.0', '022.17.0', '12345.0.0', '22.17.0 ', 22].some(webServerMinNodeOk)
    ).toBe(false);
  });

  it('is the one the brochure starter’s package.json asks for', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../templates/sveltekit-brochure/files/package.json'), 'utf8'));
    expect(pkg.engines.node).toBe(`>=${NODE_SERVER_MIN_VERSION}`);
  });
});

describe('what a web server can run', () => {
  it('comes to a verdict from what was found, with its reason', () => {
    const verdicts = Object.fromEntries(
      Object.entries(NODE_REPORTS).map(([name, r]) => [name, r.reason ? `${r.status}: ${r.reason}` : r.status])
    );
    expect(verdicts).toEqual({
      available: 'available',
      availableWithoutApps: 'available',
      noSelector: 'unavailable: no-selector',
      selectorOff: 'unavailable: selector-off',
      noVersions: 'unavailable: no-versions',
      noVersionsListed: 'unavailable: no-versions',
      appsUnread: 'available',
      selectorUnsettled: 'unknown: unsettled',
      onlyOldVersions: 'unavailable: old-node',
      unclearVersion: 'unknown: version-unclear',
      unreadSelector: 'unknown: unsettled',
      ftps: 'unknown: no-commands',
      sftpOnly: 'unknown: no-commands',
      timedOut: 'unknown: unsettled'
    });
    expect(
      Object.entries(NODE_REPORTS)
        .filter(([, r]) => !webServerNodeReportOk(r))
        .map(([name]) => name)
    ).toEqual([]);
    expect(webServerNodeReport(serverFacts())).toEqual({
      status: 'available',
      reason: null,
      minNode: NODE_SERVER_MIN_VERSION,
      facts: serverFacts()
    });
    // A known version that is new enough settles it beside one that isn't clear.
    expect(webServerNodeReport(serverFacts({ versions: [nodeVersion('22'), nodeVersion('24')] }))).toMatchObject({ status: 'available' });
    // A switched-off version is never the one that makes a server able to run the build.
    expect(
      webServerNodeReport(serverFacts({ versions: [nodeVersion('20', '20.19.0'), nodeVersion('24', '24.5.0', false)] }))
    ).toMatchObject({ status: 'unavailable', reason: 'old-node' });
    // A build can need a newer Node.js than every server does.
    expect(webServerNodeReport(serverFacts(), '24.0.0')).toMatchObject({ status: 'unavailable', reason: 'old-node', minNode: '24.0.0' });
  });

  it('refuses a verdict the facts don’t come to: FTPS and SFTP-only accounts are never unavailable', () => {
    const said = (r: WebServerNodeReport, status: string, reason: string | null) => webServerNodeReportOk({ ...r, status, reason });
    for (const r of [NODE_REPORTS.ftps, NODE_REPORTS.sftpOnly, NODE_REPORTS.timedOut]) {
      for (const reason of ['no-selector', 'selector-off', 'no-versions', 'old-node', null])
        expect(said(r, 'unavailable', reason)).toBe(false);
      expect(said(r, 'available', null)).toBe(false);
    }
    expect(said(NODE_REPORTS.onlyOldVersions, 'available', null)).toBe(false);
    expect(said(NODE_REPORTS.available, 'unknown', 'unsettled')).toBe(false);
    // One of the two changed alone.
    expect(said(NODE_REPORTS.ftps, 'unavailable', 'no-commands')).toBe(false);
    expect(said(NODE_REPORTS.ftps, 'unknown', 'unsettled')).toBe(false);
    // A minimum or facts that are none, and anything beyond the report's own fields.
    expect(webServerNodeReportOk({ ...webServerNodeReport(serverFacts(), '22'), minNode: '22' })).toBe(false);
    expect(webServerNodeReportOk(webServerNodeReport({ ...serverFacts(), output: 'KEY=secret' } as never))).toBe(false);
    expect(webServerNodeReportOk({ ...NODE_REPORTS.available, output: 'KEY=secret' })).toBe(false);
    expect(webServerNodeReportOk({ ...NODE_REPORTS.available, minNode: '24.0.0' })).toBe(false);
    expect([null, {}, [], 'available'].some(webServerNodeReportOk)).toBe(false);
  });

  it('refuses facts that can’t all be true, and anything a probe read beyond them', () => {
    const ftps = NODE_REPORTS.ftps.facts;
    const bad: Record<string, unknown> = {
      'commands over FTPS': { ...ftps, commands: true },
      'FTPS left unsettled': { ...ftps, commands: null },
      'a missing selector where no command ran': { ...ftps, selector: 'missing' },
      'a missing selector where SFTP ran no command': serverFacts({ commands: false, selector: 'missing', versions: null, apps: null }),
      'a protocol that is none': serverFacts({ protocol: 'ftp' as never }),
      'commands that are text': serverFacts({ commands: 'yes' as never }),
      'a selector that is none': serverFacts({ selector: 'maybe' as never, versions: null, apps: null }),
      'versions from a missing selector': serverFacts({ selector: 'missing', apps: null }),
      'apps from an unsettled selector': serverFacts({ selector: null, versions: null }),
      'a full version of another': serverFacts({ versions: [nodeVersion('22', '24.5.0')] }),
      'a version named by its release': serverFacts({ versions: [nodeVersion('22.18', '22.18.0')] }),
      'a full version cut short': serverFacts({ versions: [nodeVersion('22', '22.18')] }),
      'a full version that is none': serverFacts({ versions: [nodeVersion('22', '22.x.0')] }),
      'a version switched on in words': serverFacts({ versions: [{ ...nodeVersion('22'), enabled: 'yes' as never }] }),
      'more versions than are kept': serverFacts({ versions: Array.from({ length: 101 }, (_, i) => nodeVersion(String(i))) }),
      'more apps than are kept': serverFacts({ apps: Array.from({ length: 501 }, (_, i) => ({ ...EXISTING_APPS[0], root: `app${i}` })) }),
      'a full version that only starts alike': serverFacts({ versions: [nodeVersion('2', '22.18.0')] }),
      'a version twice': serverFacts({ versions: [nodeVersion('22'), nodeVersion('22')] }),
      'a version that is none': serverFacts({ versions: [nodeVersion('lts')] }),
      'an app’s variables': serverFacts({ apps: [{ ...EXISTING_APPS[0], env_vars: { KEY: 'secret' } } as never] }),
      'an app outside the home folder': serverFacts({ apps: [{ ...EXISTING_APPS[0], root: '/srv/app' }] }),
      'an app’s path with slashes': serverFacts({ apps: [{ ...EXISTING_APPS[0], path: '/shop' }] }),
      ...Object.fromEntries(
        Object.entries({
          root: 'apps/',
          domain: 'books',
          path: 'shop/../uk',
          version: 'lts',
          startupFile: 'a\nb',
          mode: 'test',
          running: 'yes'
        }).map(([field, v]) => [`an app’s ${field}`, serverFacts({ apps: [{ ...EXISTING_APPS[0], [field]: v } as never] })])
      ),
      'an app twice': serverFacts({ apps: [EXISTING_APPS[0], EXISTING_APPS[0]] }),
      'a list with a hole': serverFacts({ apps: Array(1) as never }),
      'a folder with no home': serverFacts({ home: null }),
      'a home with a slash at its end': serverFacts({ home: '/home/books/' }),
      'a folder with a slash at its end': serverFacts({ folder: 'public_html/' }),
      'an absolute folder in a home at the root': serverFacts({ home: '/', folder: '/srv' }),
      'a home that is no absolute path': serverFacts({ home: 'home/books' }),
      'a folder in the home named absolutely': serverFacts({ folder: '/home/books/public_html' }),
      'raw output': { ...serverFacts(), output: 'KEY=secret' }
    };
    expect(
      Object.entries(bad)
        .filter(([, f]) => webServerFactsOk(f))
        .map(([what]) => what)
    ).toEqual([]);
    expect(
      [
        serverFacts({ folder: '.' }),
        serverFacts({ folder: '/srv/www' }),
        serverFacts({ folder: '/home/books2' }),
        serverFacts({ folder: null }),
        serverFacts({ apps: null }),
        serverFacts({ selector: 'off' }),
        serverFacts({ apps: [{ root: 'x', domain: null, path: null, version: null, startupFile: null, mode: null, running: null }] }),
        serverFacts({ versions: Array.from({ length: 100 }, (_, i) => nodeVersion(String(i))) })
      ].every(webServerFactsOk)
    ).toBe(true);
  });
});

describe('a Node.js server’s build for a web server', () => {
  it('is handed over with every file in its place in the app’s folder, and the file that starts it', async () => {
    for (const base of ['', '/shop']) {
      const root = temp();
      const artifact = await serverArtifact(nodeServerBuild(root, base), { within: root });
      const parts = nodeServerFiles(base);
      expect(artifact.provider).toBe('web-server');
      expect([artifact.assets.dir, artifact.server.dir, artifact.config.dir]).toEqual(['', '', '']);
      expect(artifact.assets.files.map((f) => f.path)).toEqual([
        `client${base}/_app/immutable/entry/start.js`,
        `client${base}/favicon.svg`,
        `prerendered${base}/index.html`
      ]);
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
      'a folder of its own for the code': [server2({ dir: 'server' }), /own folder/],
      'a folder of its own for the settings': [{ ...build, config: { ...config, dir: 'config' } }, /own folder/],
      'code among the prerendered pages': [server2({ files: [...server.files, 'prerendered/secret.js'] }), /where visitors/],
      'a served file named as the folder': [{ ...build, assets: { dir: '', files: ['client'] } }, /outside client/],
      'the host’s rules': [{ ...build, config: { dir: '', files: [...config.files, '.htaccess'] } }, /keeps for itself/],
      'the host’s log': [{ ...build, assets: { dir: '', files: [...assets.files, 'stderr.log'] } }, /keeps for itself/],
      'the file that restarts the app': [server2({ files: [...server.files, 'tmp/restart.txt'] }), /keeps for itself/],
      'server code among the served files': [server2({ files: [...server.files, 'client/secret.js'] }), /where visitors/],
      'settings among the served files': [
        { ...build, config: { dir: '', files: [...config.files, 'Client/config.json'] } },
        /where visitors/
      ],
      'a served file beside the code': [{ ...build, assets: { dir: '', files: [...assets.files, 'robots.txt'] } }, /outside client/],
      'a file that Passenger serves': [server2({ files: [...server.files, 'public/server.js'] }), /keeps for itself/],
      'installed packages': [server2({ files: [...server.files, 'Node_Modules/a/index.js'] }), /keeps for itself/],
      'two startup files': [server2({ entries: ['app.cjs', 'index.js'] }), /starts it/],
      'no startup file': [server2({ entries: [] }), /starts it/],
      'a startup file that is not there': [server2({ entries: ['start.cjs'] }), /starts it/],
      'a startup file that is an ES module': [server2({ entries: ['index.js'] }), /starts it/],
      'a startup file named as one': [server2({ entries: ['app.mjs'], files: [...server.files, 'app.mjs'] }), /starts it/],
      links: [server2({ links: ['again'] }), /links/],
      'no package.json': [{ ...build, config: { dir: '', files: [] } }, /package\.json/]
    };
    expect(nodeServerLayoutProblem(build)).toBe(null);
    expect(nodeServerLayoutProblem(server2({ links: [] }))).toBe(null);
    for (const [what, [b, why]] of Object.entries(bad)) expect(nodeServerLayoutProblem(b), what).toMatch(why);
    writeFileSync(join(root, 'client/secret.js'), 'export {};\n');
    await expect(serverArtifact(server2({ files: [...server.files, 'client/secret.js'] }), { within: root })).rejects.toThrow(
      'client/secret.js is server code where visitors are served files'
    );
    await expect(serverArtifact({ ...build, config: { dir: '', files: [] } }, { within: root })).rejects.toThrow(
      'can’t run on a web server, so it was not published: it has no package.json.'
    );
  });
});
