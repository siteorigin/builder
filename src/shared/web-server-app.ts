/**
 * A full site on the author's own web server (#3333): a Node.js app cPanel's Setup Node.js App (CloudLinux's Node.js
 * selector) runs with Phusion Passenger. What a project's target keeps of the app, beside the connection and upload
 * folder every web server target has (shared/hosting.ts, WebServerFolder); what Builder found a host can run; and the
 * checks of both. Nothing here connects to a server. How a Node.js server's build is laid out for one is
 * main/hosting/node-server-layout.ts.
 */
import { NODE_SERVER_MIN_VERSION } from './deploy-target';
import {
  hostingDomainName,
  WEB_SERVER_PROTOCOLS,
  webServerFolder,
  webServerPublicUrl,
  type HostingSmoke,
  type WebServerFolder,
  type WebServerProtocol
} from './hosting';

/** The startup file a Node.js server's build has for Passenger, which loads it with `require()`: CommonJS, whatever its package.json says. */
export const WEB_SERVER_STARTUP_FILE = 'app.cjs';

/**
 * The Node.js app a full site is published to, as its target keeps it (HostingBinding.app). The folder as the upload
 * connection sees it, and the public address with the path the app is mounted at, are the target's `server` (its
 * `folder` and `publicUrl`): a jailed FTP account can see as `/` the folder cPanel names `apps/books`.
 */
export interface WebServerNodeApp {
  /** The app's folder as cPanel names it (Application root): below the account's home folder, never the home folder itself. */
  root: string;
  /** The file that starts the app, below its folder (Application startup file). */
  startupFile: string;
  /** The oldest Node.js the build ran on when the target was saved, as a full version (`22.17.0`). A publish sets the app up for its own build's (#3341). */
  minNode: string;
  /**
   * The author sets the app up in cPanel's Setup Node.js App (#3343), as Builder can't run commands on the server to see
   * it or set it up (its Node.js apps are *unknown* to it): `confirmed` once the author says it is set up with the values
   * Builder showed (webServerAppSetupValues), and nothing is published to it until then. Null where Test and connect
   * found the server's Node.js apps *available*.
   */
  manualSetup: { confirmed: boolean } | null;
  /**
   * Why the server can't run the app after all (#3343): Test and connect found its Node.js apps *unavailable* once the
   * target was saved, so nothing is published to it until it is saved again with them available or *unknown*.
   */
  nodeUnavailable: WebServerNodeUnavailable | null;
}

/** `input` as an app's folder as cPanel names it, or null when it is not one: webServerFolder's rules, below the home folder. */
export function webServerAppRoot(input: unknown): string | null {
  const folder = webServerFolder(input);
  return folder === null || folder === '.' || folder.startsWith('/') || folder.startsWith('~') ? null : folder;
}

/** The folders of a Node.js server's build whose files visitors are served, as the server itself reads them. */
export const NODE_SERVER_SERVED_DIRS: readonly string[] = ['client', 'prerendered'];

/**
 * What an app's folder has that is never a build's, by the first part of a path: what Passenger serves as files
 * (`public`), what restarts the app (`tmp`), and what cPanel puts there (the link to its installed packages, its rules, its log).
 */
export const NODE_SERVER_RESERVED: readonly string[] = ['public', 'tmp', 'node_modules', '.htaccess', 'stderr.log'];

/**
 * The file in an app's folder whose new modification time tells Passenger (and LiteSpeed's lsnode.js) to restart the app
 * at its next request, so it runs the files just published (#3339). Never part of a build, nor of Builder's record.
 */
export const NODE_APP_RESTART_FILE = 'tmp/restart.txt';

/**
 * The file in an app's folder that names the release just published there (#3340): a key kept from one publish to the
 * next, the release's own value and the publish's ID. The startup file reads it once, as the app starts, so the app can
 * answer privately, to whoever holds the key, whether it runs that release. Written once a publish's files are all in
 * place, just before the app is asked to restart; beside the restart file, so never part of a build or Builder's
 * record, and never served.
 */
export const NODE_APP_RELEASE_FILE = 'tmp/siteorigin-release.json';

/** The header a release check is asked with, and answered in (#3340): a name that says nothing of Builder or the site. */
export const NODE_APP_RELEASE_HEADER = 'x-release-check';

/**
 * `input` as a startup file, or null when it is not one: a `.cjs` file in the app's folder or below it, in plain letters,
 * never where visitors are served files or the host keeps its own. Only `.cjs` is CommonJS whatever the package.json
 * beside it says, and older Passenger releases load nothing else.
 */
export function webServerStartupFile(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 255 || !/^(?:\w[\w.-]*\/)*\w[\w.-]*\.cjs$/.test(input)) return null;
  const top = input.split('/')[0].toLowerCase();
  return NODE_SERVER_SERVED_DIRS.includes(top) || NODE_SERVER_RESERVED.includes(top) ? null : input;
}

/**
 * The address a Node.js app is mounted at, as cPanel takes it: the domain, and the path below it without slashes at
 * either end (`''` at the domain's root). Null for an address cPanel can't mount an app at: one with a port or an IP
 * address, or one that is no web server's Public URL.
 */
export function webServerAppAddress(publicUrl: unknown): { domain: string; path: string } | null {
  const url = webServerPublicUrl(publicUrl);
  if (url === null || url !== publicUrl) return null;
  const { host, pathname } = new URL(url);
  return hostingDomainName(host) === host ? { domain: host, path: pathname.replace(/^\/+|\/+$/g, '') } : null;
}

/** A Node.js version as a host names it: a major alone (`22`), or with its minor and patch (`22.17.0`). */
const NODE_VERSION_RE = /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){0,2}$/;
export const nodeVersionOk = (v: unknown): v is string => typeof v === 'string' && NODE_VERSION_RE.test(v);

/**
 * Whether Node.js `version` is `min` or newer; null when it is not precise enough to say: CloudLinux's selector names
 * its versions by their major, and a `22` may be older or newer than 22.17.0. A `24` is newer whatever its minor.
 */
export function nodeVersionMeets(version: string, min: string): boolean | null {
  const has = version.split('.').map(Number);
  const needs = min.split('.').map(Number);
  for (let i = 0; i < needs.length; i++) {
    if (has[i] === undefined) return needs.slice(i).every((n) => n === 0) ? true : null;
    if (has[i] !== needs[i]) return has[i] > needs[i];
  }
  return true;
}

/** Whether `v` is a minimum Node.js version as a target keeps it: a full version, no older than every Node.js server build needs. */
export const webServerMinNodeOk = (v: unknown): v is string =>
  nodeVersionOk(v) && v.split('.').length === 3 && nodeVersionMeets(v, NODE_SERVER_MIN_VERSION) === true;

/** Whether `v` is how a Node.js app is set up, as a target keeps it. */
const manualSetupOk = (v: unknown): boolean =>
  v === null ||
  (!!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === 1 &&
    typeof (v as { confirmed?: unknown }).confirmed === 'boolean');

/**
 * Whether `v` is a Node.js app as a target keeps it. Its minimum is what the build needed when the target was saved, any
 * full version: a later Builder's build may need a newer one, which publishing sets the app up for (#3341).
 */
export function webServerNodeAppOk(v: unknown): v is WebServerNodeApp {
  const a = v as WebServerNodeApp;
  return (
    !!a &&
    typeof a === 'object' &&
    webServerAppRoot(a.root) !== null &&
    webServerAppRoot(a.root) === a.root &&
    webServerStartupFile(a.startupFile) !== null &&
    nodeVersionOk(a.minNode) &&
    a.minNode.split('.').length === 3 &&
    manualSetupOk(a.manualSetup) &&
    (a.nodeUnavailable === null || WEB_SERVER_NODE_UNAVAILABLE.includes(a.nodeUnavailable))
  );
}

/**
 * What the author enters in cPanel's Setup Node.js App to set an app up for this site (#3343), field by field: a
 * Node.js version of `minNode` or newer, Production as its Application mode, its Application root, its Application URL
 * (the domain chosen from cPanel's list, and the path typed beside it, `''` at the domain's root) and its Application
 * startup file.
 */
export interface WebServerAppSetupValues {
  minNode: string;
  mode: 'Production';
  root: string;
  domain: string;
  path: string;
  startupFile: string;
}

/** The values cPanel's Setup Node.js App is given for `app` reached at `publicUrl`; null when either is not one cPanel takes. */
export function webServerAppSetupValues(
  app: Pick<WebServerNodeApp, 'root' | 'startupFile' | 'minNode'>,
  publicUrl: unknown
): WebServerAppSetupValues | null {
  const root = webServerAppRoot(app.root);
  const address = webServerAppAddress(publicUrl);
  if (!root || !address) return null;
  return { minNode: app.minNode, mode: 'Production', root, domain: address.domain, path: address.path, startupFile: app.startupFile };
}

/** A full site's target as the author's word that its app is set up is given for (#3343): the server, how it is reached, the folder, the address and the app. */
type AppTarget = {
  provider: string;
  server?: Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username' | 'folder' | 'publicUrl' | 'trustedFingerprint'>;
  app?: WebServerNodeApp;
};

/** A hosting account's way in, as what a test found of its Node.js apps is kept for (#3343). */
export type WebServerNodeAccount = Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username'>;

/**
 * Whether `a` and `b` reach the same hosting account's Node.js apps (#3343): the same user on the same server, over SFTP
 * and FTPS (cPanel's two ways in to one account), or at the very same port. Two SFTP services on one host name at
 * different ports may be different machines.
 */
export const webServerSameNodeAccount = (a: WebServerNodeAccount, b: WebServerNodeAccount): boolean =>
  a.host === b.host && a.username === b.username && (a.protocol !== b.protocol || a.port === b.port);

/** Whether `b` is a Node.js app the author sets up in cPanel and hasn't yet said is set up (#3343): nothing is published to it until they do. */
export const webServerAppAwaitsSetup = (b: AppTarget | null | undefined): boolean =>
  !!b && b.provider === 'web-server' && !!b.server && b.app?.manualSetup?.confirmed === false;

/**
 * The app an author's word that it is set up holds for (#3343): its server, the account and the identity accepted
 * there, the folder it is reached at, its address, and what cPanel is given for it. Any change to one is another app
 * to set up, or the same one set up another way.
 */
export const webServerAppSetupKey = (b: AppTarget): string => {
  const s = b.server;
  const a = b.app;
  return JSON.stringify(
    s && a ? [s.protocol, s.host, s.port, s.username, s.trustedFingerprint, s.folder, s.publicUrl, a.root, a.startupFile, a.minNode] : null
  );
};

/**
 * What a page answers where no Node.js app does (#3343): nothing, the server's own refusal or not-found page for the
 * folder at that address (403, 404), or Passenger's error for an app it can't start (5xx).
 */
const NO_APP_ANSWER = /^(?:no answer|HTTP (?:403|404|5\d\d))$/;

/**
 * Whether a full site's check at its address (#3339) found no Node.js app answering there (#3343): its home page didn't
 * load, or the app wasn't there to say which release it runs (#3340, asked first, and nothing else until it does), as
 * when the app isn't set up for that address, or won't start, and the old address only the site's own server code
 * redirects didn't redirect either. (An endpoint's check passes on the server's own refusal, 403, so it says nothing of
 * the app.) A host asking visitors to sign in, a page that came back as something else (a redirect, a page that isn't
 * HTML, the app's previous release), and a check of a held or locked site are not that.
 */
export const webServerAppNotAnswering = (smoke: HostingSmoke | null | undefined): boolean =>
  smoke?.status === 'failed' &&
  !smoke.expect &&
  smoke.checks.some((c) => (c.kind === 'page' || c.kind === 'release') && c.result === 'failed' && NO_APP_ANSWER.test(c.answer ?? '')) &&
  !smoke.checks.some((c) => c.kind === 'redirect' && c.result === 'passed');

/** What a publish says when its app is set up by the author and their word for it isn't given yet (#3343). */
export const WEB_SERVER_APP_SETUP_NEEDED =
  'Set up the Node.js app in cPanel’s Setup Node.js App with the values shown under the web server, then confirm it there. Nothing was published.';

/**
 * What a full site's check says when it found no Node.js app the author set up answering at its address (#3343,
 * webServerAppNotAnswering): the page that didn't load, and the step to check.
 */
export function webServerAppNotAnsweringMessage(smoke: HostingSmoke): string {
  const page = smoke.checks.find((c) => (c.kind === 'page' || c.kind === 'release') && c.result === 'failed');
  const at = !page?.path || page.path === '/' ? 'The home page' : page.path;
  const how = !page?.answer || page.answer === 'no answer' ? 'didn’t load' : `didn’t load (${page.answer})`;
  return `${at} ${how} when it was checked, so the Node.js app isn’t answering at that address. Check the Setup Node.js App step: in cPanel, the app’s Application root, Application URL and Application startup file must be the values shown under the web server, with a Node.js version new enough, and the app must be started. Then publish again.`;
}

/** Why a site with a server can't go to a server whose Node.js apps are unavailable (#3343), in plain words. */
export function webServerNodeUnavailableMessage(reason: WebServerNodeUnavailable, minNode: string = NODE_SERVER_MIN_VERSION): string {
  const why: Record<WebServerNodeUnavailable, string> = {
    'no-selector': 'it has no Setup Node.js App (CloudLinux’s Node.js selector) to run a Node.js app',
    'selector-off': 'your host has turned Node.js apps off there',
    'no-versions': 'its Setup Node.js App offers no Node.js version an app can use',
    'old-node': `every Node.js version it offers is older than ${minNode}, which the site needs`
  };
  return `A site with a server can’t be published to this server: ${why[reason]}. Ask your host about Node.js apps, or choose another host for it. A static site still publishes to this server.`;
}

/** A Node.js version CloudLinux's selector offers. */
export interface WebServerNodeVersion {
  /** As the selector names it, and takes it: its major (`22`). */
  name: string;
  /** The version it is, when the host says: `22.18.0`. */
  full: string | null;
  /** Whether the host lets an app use it. */
  enabled: boolean;
}

/**
 * A Node.js app already set up on the account, as the selector reports it: what it says that Builder can use, null where
 * it doesn't say. Never its environment variables, whose values are the account's secrets.
 */
export interface WebServerExistingApp {
  /** Its folder as cPanel names it (WebServerNodeApp.root). */
  root: string;
  domain: string | null;
  /** The path it is mounted at below its domain, without slashes at either end: '' at the root. */
  path: string | null;
  /** The Node.js version it runs on, as the selector names it. */
  version: string | null;
  startupFile: string | null;
  mode: 'production' | 'development' | null;
  running: boolean | null;
}

/**
 * What was found out about a server, each fact on its own: null where it was not settled (the probe timed out, its
 * output could not be read), which is never the same as "none". The selector, its versions and the account's apps can
 * only be known where commands run.
 */
export interface WebServerFacts {
  protocol: WebServerProtocol;
  /** Whether the account can run commands there: never over FTPS, and not for an SFTP-only account. */
  commands: boolean | null;
  /** CloudLinux's Node.js selector (`cloudlinux-selector`): `off`, it is there and the host has switched Node.js apps off. */
  selector: 'on' | 'off' | 'missing' | null;
  versions: WebServerNodeVersion[] | null;
  apps: WebServerExistingApp[] | null;
  /** The account's home folder, absolute. */
  home: string | null;
  /** Where the connected folder is: below the home folder (`.` for the home folder itself), or absolute when it is outside it. Known only with `home`. */
  folder: string | null;
}

/** Why a server's Node.js apps are unavailable: each one found out by running commands there, never assumed. */
export type WebServerNodeUnavailable =
  /** The server has no Node.js selector. */
  | 'no-selector'
  /** The host has switched Node.js apps off. */
  | 'selector-off'
  /** The selector offers no version an app can use. */
  | 'no-versions'
  /** Every version it offers is older than the build needs. */
  | 'old-node';

/** Every reason a server's Node.js apps are unavailable. */
export const WEB_SERVER_NODE_UNAVAILABLE: readonly WebServerNodeUnavailable[] = ['no-selector', 'selector-off', 'no-versions', 'old-node'];

/** Why it isn't known whether a server can run Node.js apps. */
export type WebServerNodeUnknown =
  /** Commands can't be run there (FTPS, or an SFTP-only account), so nothing could be looked at. */
  | 'no-commands'
  /** Whether commands run, whether the selector is there, or what it offers could not be found out. */
  | 'unsettled'
  /** The selector offers a version that may be new enough, without saying which release it is. */
  | 'version-unclear';

export type WebServerNodeVerdict =
  | { status: 'available'; reason: null }
  | { status: 'unavailable'; reason: WebServerNodeUnavailable }
  | { status: 'unknown'; reason: WebServerNodeUnknown };

/**
 * What Test and connect found a web server can run (#3336), as the editor gets it: the verdict, and the host report as
 * plain text for the author to copy. The facts it was worked out from stay in the main process.
 */
export type WebServerHostReport = WebServerNodeVerdict & { text: string };

/** What a web server can run, as Builder found it: whether a build that needs Node.js `minNode` can run there as a Node.js app, and what that was worked out from. */
export type WebServerNodeReport = WebServerNodeVerdict & { minNode: string; facts: WebServerFacts };

/**
 * What `facts` say of a server's ability to run a build that needs Node.js `minNode` as an app CloudLinux's Node.js selector
 * manages, which is the one way Builder publishes there (#3333). An app the author set up may still run the build where nothing could be looked at.
 */
export function webServerNodeVerdict(facts: WebServerFacts, minNode: string): WebServerNodeVerdict {
  const unknown = (reason: WebServerNodeUnknown): WebServerNodeVerdict => ({ status: 'unknown', reason });
  const unavailable = (reason: WebServerNodeUnavailable): WebServerNodeVerdict => ({ status: 'unavailable', reason });
  if (facts.commands === false) return unknown('no-commands');
  if (facts.commands === null || facts.selector === null) return unknown('unsettled');
  if (facts.selector === 'missing') return unavailable('no-selector');
  if (facts.selector === 'off') return unavailable('selector-off');
  if (facts.versions === null) return unknown('unsettled');
  const offered = facts.versions.filter((v) => v.enabled).map((v) => nodeVersionMeets(v.full ?? v.name, minNode));
  if (!offered.length) return unavailable('no-versions');
  if (offered.includes(true)) return { status: 'available', reason: null };
  return offered.includes(null) ? unknown('version-unclear') : unavailable('old-node');
}

/** The most versions and apps a report keeps. */
export const WEB_SERVER_REPORT_VERSIONS = 100;
export const WEB_SERVER_REPORT_APPS = 500;

/** Whether `v` is an object with exactly the fields of `keys`: nothing a probe read beyond them (an app's environment variables) rides along. */
const exactly = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const orNull = (v: unknown, ok: (v: unknown) => boolean): boolean => v === null || ok(v);
const shortLine = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 255 && !/[\u0000-\u001f\u007f]/.test(v);
const listOf = (v: unknown, max: number, ok: (v: unknown) => boolean, key: string): boolean =>
  Array.isArray(v) && v.length <= max && [...v].every(ok) && new Set(v.map((x: Record<string, unknown>) => x[key])).size === v.length;

/** Whether `v` is a Node.js version the selector offers, as a report keeps it. */
export const webServerNodeVersionOk = (v: unknown): v is WebServerNodeVersion =>
  exactly(v, ['name', 'full', 'enabled']) &&
  nodeVersionOk(v.name) &&
  !v.name.includes('.') &&
  // The full version is one of the version it is named by: 22.18.0 of 22.
  (v.full === null || (nodeVersionOk(v.full) && v.full.split('.').length === 3 && `${v.full}.`.startsWith(`${v.name}.`))) &&
  typeof v.enabled === 'boolean';

const mountPathOk = (v: unknown): boolean =>
  v === '' || (shortLine(v) && (v as string).split('/').every((p) => p !== '' && p !== '.' && p !== '..'));

/** Whether `v` is a Node.js app already on the account, as a report keeps it. */
export const webServerExistingAppOk = (v: unknown): v is WebServerExistingApp =>
  exactly(v, ['root', 'domain', 'path', 'version', 'startupFile', 'mode', 'running']) &&
  webServerAppRoot(v.root) !== null &&
  webServerAppRoot(v.root) === v.root &&
  orNull(v.domain, (d) => hostingDomainName(d) !== null && hostingDomainName(d) === d) &&
  orNull(v.path, mountPathOk) &&
  orNull(v.version, nodeVersionOk) &&
  // Any file the host names: an app of the author's own may start from one a Builder build never has (server.mjs).
  orNull(v.startupFile, shortLine) &&
  (v.mode === null || v.mode === 'production' || v.mode === 'development') &&
  (v.running === null || typeof v.running === 'boolean');

/** Whether `home` and `folder` say where the connected folder is as WebServerFacts does: below the home folder wherever it is in it. */
function placeOk(home: unknown, folder: unknown): boolean {
  if (home === null) return folder === null;
  if (typeof home !== 'string' || !home.startsWith('/') || webServerFolder(home) !== home) return false;
  if (folder === null) return true;
  if (typeof folder !== 'string' || webServerFolder(folder) !== folder) return false;
  return !folder.startsWith('/') || !`${folder}/`.startsWith(home === '/' ? '/' : `${home}/`);
}

/** Whether `v` is facts about a server that can all be true together. */
export function webServerFactsOk(v: unknown): v is WebServerFacts {
  if (!exactly(v, ['protocol', 'commands', 'selector', 'versions', 'apps', 'home', 'folder'])) return false;
  const f = v as unknown as WebServerFacts;
  return (
    WEB_SERVER_PROTOCOLS.includes(f.protocol) &&
    (f.commands === null || typeof f.commands === 'boolean') &&
    // FTPS has no commands to run.
    (f.protocol !== 'ftps' || f.commands === false) &&
    (f.selector === null || f.selector === 'on' || f.selector === 'off' || f.selector === 'missing') &&
    (f.selector === null || f.commands === true) &&
    // Only a selector that is there lists versions and apps.
    ((f.versions === null && f.apps === null) || f.selector === 'on' || f.selector === 'off') &&
    orNull(f.versions, (x) => listOf(x, WEB_SERVER_REPORT_VERSIONS, webServerNodeVersionOk, 'name')) &&
    orNull(f.apps, (x) => listOf(x, WEB_SERVER_REPORT_APPS, webServerExistingAppOk, 'root')) &&
    placeOk(f.home, f.folder)
  );
}

/** The report of `facts` for a build that needs Node.js `minNode`. */
export const webServerNodeReport = (facts: WebServerFacts, minNode: string = NODE_SERVER_MIN_VERSION): WebServerNodeReport => ({
  ...webServerNodeVerdict(facts, minNode),
  minNode,
  facts
});

/**
 * Whether `v` is a report as the app writes one: facts that can be true together, and the verdict they come to. So FTPS
 * and SFTP-only accounts are never *unavailable*, and no report is *available* without a version new enough.
 */
export function webServerNodeReportOk(v: unknown): v is WebServerNodeReport {
  if (!exactly(v, ['status', 'reason', 'minNode', 'facts']) || !webServerMinNodeOk(v.minNode) || !webServerFactsOk(v.facts)) return false;
  const verdict = webServerNodeVerdict(v.facts, v.minNode);
  return v.status === verdict.status && v.reason === verdict.reason;
}
