/**
 * Fixtures for publishing a full site to a Node.js app on the author's own web server (#3333), in the shapes
 * shared/web-server-app.ts and main/hosting/node-server-layout.ts define: a full site's target (over SFTP, a jailed FTP
 * account, and under a path), what a server was found to run in the cases a probe meets, and a Node.js server's
 * build. Nothing connects to a server.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { StagedServerBuild } from '../../../src/main/hosting/provider';
import { webServerAccountId, webServerSiteName, type HostingBinding, type WebServerFolder } from '@shared/hosting';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { WEB_SERVER_STARTUP_FILE, webServerNodeReport, type WebServerExistingApp, type WebServerFacts, type WebServerNodeApp, type WebServerNodeReport, type WebServerNodeVersion } from '@shared/web-server-app';

/** The connection to a web server, and the folder a target of it has. */
export const webServer = (over: Partial<WebServerFolder> = {}): WebServerFolder => ({
  protocol: 'sftp',
  host: 'ftp.books.example',
  port: 22,
  username: 'books',
  folder: 'apps/books',
  publicUrl: 'https://books.example',
  auth: 'password',
  trustedFingerprint: `SHA256:${'A'.repeat(43)}`,
  ...over
});

/** Distinct connection and binding IDs: each target chosen on its own. */
const target = (server: WebServerFolder, id: string) => ({ id: `hb_${id.repeat(24)}`, connectionId: `hc_${id.repeat(24)}`, provider: 'web-server' as const, accountId: webServerAccountId(server), siteName: webServerSiteName(server), receipt: null, replaces: null, server });

/** A static site's target on a web server: a folder. */
export const webServerStaticBinding = (over: Partial<WebServerFolder> = {}): HostingBinding => {
  const server = webServer({ folder: 'public_html', ...over });
  return { ...target(server, 'a'), kind: 'folder', mode: 'static', siteId: server.folder };
};

/** A full site's target on a web server: a Node.js app. */
export const webServerAppBinding = (over: Partial<WebServerFolder> = {}, app: Partial<WebServerNodeApp> = {}, id = 'b'): HostingBinding => {
  const server = webServer(over);
  const own: WebServerNodeApp = { root: 'apps/books', startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION, manualSetup: { confirmed: true }, nodeUnavailable: null, ...app };
  return { ...target(server, id), kind: 'app', mode: 'full', siteId: own.root, app: own };
};

/** An app mounted under a path of its domain, reached over SFTP: the app EXISTING_APPS has at `apps/shop`. */
export const SUBPATH_APP_BINDING: HostingBinding = webServerAppBinding({ folder: 'apps/shop', publicUrl: 'https://books.example/shop' }, { root: 'apps/shop' }, 'c');
/** That same app reached by an FTP account jailed to its folder, which sees it as `/`. */
export const JAILED_APP_BINDING: HostingBinding = webServerAppBinding({ protocol: 'ftps', port: 21, username: 'shop@books.example', folder: '/', publicUrl: 'https://books.example/shop', trustedFingerprint: null }, { root: 'apps/shop' }, 'd');

export const nodeVersion = (name: string, full: string | null = null, enabled = true): WebServerNodeVersion => ({ name, full, enabled });

export const EXISTING_APPS: WebServerExistingApp[] = [
  { root: 'apps/books', domain: 'books.example', path: '', version: '22', startupFile: 'app.cjs', mode: 'production', running: true },
  { root: 'apps/shop', domain: 'books.example', path: 'shop', version: '22', startupFile: 'app.cjs', mode: 'production', running: true },
  { root: 'old-api', domain: 'api.books.example', path: 'v1', version: '18', startupFile: 'server.mjs', mode: 'development', running: false }
];

/** A cPanel server where commands run and CloudLinux's Node.js selector is there, with `over` in place of what it found. */
export const serverFacts = (over: Partial<WebServerFacts> = {}): WebServerFacts => ({
  protocol: 'sftp',
  commands: true,
  selector: 'on',
  versions: [nodeVersion('18', '18.20.8'), nodeVersion('22', '22.18.0'), nodeVersion('24', '24.5.0', false)],
  apps: EXISTING_APPS,
  home: '/home/books',
  folder: 'public_html',
  ...over
});

const nothing = { selector: null, versions: null, apps: null } as const;

/** What a server was found to run, by the case a probe met: the ones the verdict tells apart. */
export const NODE_REPORTS = {
  /** Commands run, the selector is there, and a version is new enough. */
  available: webServerNodeReport(serverFacts()),
  /** Nothing is set up on the account yet. */
  availableWithoutApps: webServerNodeReport(serverFacts({ apps: [] })),
  /** The host without CloudLinux's Node.js selector. */
  noSelector: webServerNodeReport(serverFacts({ selector: 'missing', versions: null, apps: null })),
  /** The host has the selector, with Node.js apps switched off. */
  selectorOff: webServerNodeReport(serverFacts({ selector: 'off', versions: null, apps: null })),
  noVersions: webServerNodeReport(serverFacts({ versions: [nodeVersion('24', '24.5.0', false)], apps: [] })),
  /** The selector lists no version at all. */
  noVersionsListed: webServerNodeReport(serverFacts({ versions: [], apps: [] })),
  onlyOldVersions: webServerNodeReport(serverFacts({ versions: [nodeVersion('18', '18.20.8'), nodeVersion('20'), nodeVersion('22', '22.16.0')], apps: [] })),
  /** The selector names its versions by their major alone. */
  unclearVersion: webServerNodeReport(serverFacts({ versions: [nodeVersion('20'), nodeVersion('22')], apps: [] })),
  /** Versions were read, and the account's apps could not be. */
  appsUnread: webServerNodeReport(serverFacts({ apps: null })),
  /** Commands run, and whether the selector is there was not found out. */
  selectorUnsettled: webServerNodeReport(serverFacts({ ...nothing })),
  /** The selector is there, and what it said could not be read. */
  unreadSelector: webServerNodeReport(serverFacts({ versions: null, apps: null })),
  ftps: webServerNodeReport(serverFacts({ protocol: 'ftps', commands: false, ...nothing, home: null, folder: null })),
  /** An SFTP-only account: its shell refuses commands. */
  sftpOnly: webServerNodeReport(serverFacts({ commands: false, ...nothing, home: null, folder: null })),
  /** The probe timed out before it found out whether commands run. */
  timedOut: webServerNodeReport(serverFacts({ commands: null, ...nothing, home: null, folder: null }))
} satisfies Record<string, WebServerNodeReport>;

/** A Node.js server's build for a web server, by part, for its layout alone (its code starts nothing): each file with its text, under the site's base path `base` (''). */
export const nodeServerFiles = (base = '') => ({
  assets: { [`client${base}/_app/immutable/entry/start.js`]: 'export {};\n', [`client${base}/favicon.svg`]: '<svg xmlns="http://www.w3.org/2000/svg"/>\n', [`prerendered${base}/index.html`]: '<!doctype html><title>Books</title>\n' },
  server: { [WEB_SERVER_STARTUP_FILE]: "import('./index.js');\n", 'index.js': 'export {};\n', 'handler.js': 'export {};\n', 'server/index.js': 'export {};\n', 'server/chunks/hooks.js': 'export {};\n' },
  config: { 'package.json': `${JSON.stringify({ name: 'books', private: true, type: 'module', engines: { node: `>=${NODE_SERVER_MIN_VERSION}` } })}\n` }
});

/** nodeServerFiles written into `root`, as its builder hands it over. */
export function nodeServerBuild(root: string, base = ''): StagedServerBuild {
  const parts = nodeServerFiles(base);
  for (const [path, text] of Object.entries({ ...parts.assets, ...parts.server, ...parts.config })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return {
    provider: 'web-server',
    root,
    assets: { dir: '', files: Object.keys(parts.assets) },
    server: { dir: '', entries: [WEB_SERVER_STARTUP_FILE], files: Object.keys(parts.server) },
    config: { dir: '', files: Object.keys(parts.config) }
  };
}
