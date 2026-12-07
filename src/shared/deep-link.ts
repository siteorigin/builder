/**
 * `siteorigin://open` links (#4578): a link on a team's page or in its docs that opens a project folder on this
 * computer, or clones a Git repository and opens the project in it. Anything a web page can link to reaches the app
 * this way, so the link is read strictly here, and nothing it names happens until the author has confirmed it in the
 * app (src/main/deep-links.ts).
 *
 * Two shapes are taken, and nothing else:
 *
 * - `siteorigin://open?folder=<absolute path>`: a folder on this computer, opened as Open Project opens one.
 * - `siteorigin://open?repo=<address>[&branch=<name>][&path=<folder>][&page=<address>][&v=1]`: a repository cloned
 *   into a new folder, then the project in it opened, in `path` when it is in a folder of the repository, and shown at
 *   the page whose address is `page`.
 *
 * Each value is percent-decoded once and must then be plain: no escape left in it (a value encoded twice), no control,
 * format or direction character (which can make a name read differently from what it is), and none starting with a
 * hyphen, which a program could take for an option. A repository is reached over HTTPS or SSH only, at a public host
 * name: never a plain `http:` address (a network could change what comes back), a file on this computer, a Git
 * transport helper (`ext::` runs a command), an IP address or a name only a local network answers.
 */
import { validateRoute } from './routes';

/** The scheme the app registers with the system. */
export const DEEP_LINK_SCHEME = 'siteorigin';

/** The longest link taken, in characters: far more than any real one needs. */
export const DEEP_LINK_MAX = 2048;

/** A repository's address, as Git is given it and as the confirmation shows it. */
export interface RepoAddress {
  /** The address Git clones from: `https://host/path`, `ssh://[user@]host/path` or `user@host:path`, all ASCII. */
  url: string;
  transport: 'https' | 'ssh';
  /** The host, lowercase ASCII (an international name in its `xn--` form). */
  host: string;
  /** The repository on the host, as it is in `url` (`owner/site.git`). */
  path: string;
  /** The name a clone's folder is given: the repository's own, without `.git`, made safe for a folder. */
  name: string;
}

export type DeepLink =
  | { kind: 'folder'; folder: string }
  | {
      kind: 'repo';
      repo: RepoAddress;
      /** The branch to clone; the repository's default when there is none. */
      branch?: string;
      /** The project's folder inside the repository, `/`-separated; the repository's own folder when there is none. */
      path?: string;
      /** The address of the page to show, as a route (`/about/`); the project's own choice when there is none. */
      page?: string;
    };

export type DeepLinkResult = { ok: true; link: DeepLink } | { ok: false; reason: string };

export interface DeepLinkOptions {
  /** Which system's paths `folder` is read as (`process.platform`): Windows (`win32`) takes `C:\…`, every other `/…`. */
  platform: string;
}

const PARAMS = new Set(['folder', 'repo', 'branch', 'path', 'page', 'v']);
/** The link as the system hands it over: printable ASCII only (a browser escapes everything else). */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
/** What may not be in a decoded value: control, format (direction marks, zero-width joiners) and separator characters. */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/u;
/** An escape still in a value once it has been decoded: the value was encoded twice. */
const ESCAPE = /%[0-9a-f]{2}/i;
/** The longest value of each kind, in characters. */
const MAX_FOLDER = 1024;
const MAX_REPO = 512;
const MAX_BRANCH = 200;
const MAX_PATH = 255;

const fail = (reason: string): DeepLinkResult => ({ ok: false, reason });

/** Read a `siteorigin://open` link. Never throws: anything not exactly one of the two shapes is refused, with why. */
export function parseDeepLink(raw: unknown, opts: DeepLinkOptions): DeepLinkResult {
  if (typeof raw !== 'string') return fail('The link is not text.');
  if (raw.length > DEEP_LINK_MAX) return fail('The link is too long.');
  if (!PRINTABLE_ASCII.test(raw)) return fail('The link has spaces or characters a link cannot have.');
  // `siteorigin://open?…`, the scheme in any case; a system may add a slash before the question mark.
  const head = /^siteorigin:\/\/open\/?\?/i.exec(raw);
  if (!head) return fail('The link is not a siteorigin://open link.');
  const query = raw.slice(head[0].length);
  if (query.includes('#')) return fail('The link has a part after "#", which it cannot have.');
  const values = new Map<string, string>();
  for (const part of query.split('&')) {
    const eq = part.indexOf('=');
    if (eq <= 0) return fail('The link has a part that is not a name and a value.');
    const name = part.slice(0, eq);
    if (!PARAMS.has(name)) return fail(`The link has "${name.slice(0, 40)}", which it cannot have.`);
    if (values.has(name)) return fail(`The link has "${name}" more than once.`);
    let value: string;
    try {
      value = decodeURIComponent(part.slice(eq + 1));
    } catch {
      return fail(`The link's "${name}" is not encoded properly.`);
    }
    if (!value) return fail(`The link's "${name}" is empty.`);
    if (ESCAPE.test(value)) return fail(`The link's "${name}" is encoded twice.`);
    if (HIDDEN_CHARS.test(value)) return fail(`The link's "${name}" has hidden or control characters.`);
    if (value.startsWith('-')) return fail(`The link's "${name}" starts with a hyphen.`);
    values.set(name, value);
  }
  const version = values.get('v');
  if (version !== undefined && version !== '1') return fail('The link is for a newer version of SiteOrigin Builder.');
  const folder = values.get('folder');
  const repo = values.get('repo');
  if (folder !== undefined && repo !== undefined) return fail('The link names both a folder and a repository.');
  if (folder !== undefined) {
    for (const name of ['branch', 'path', 'page', 'v']) if (values.has(name)) return fail(`A folder’s link cannot have "${name}".`);
    const checked = checkFolder(folder, opts.platform);
    return typeof checked === 'string' ? { ok: true, link: { kind: 'folder', folder: checked } } : checked;
  }
  if (repo === undefined) return fail('The link names no folder or repository.');
  const address = checkRepo(repo);
  if (!('url' in address)) return address;
  const link: DeepLink = { kind: 'repo', repo: address };
  const branch = values.get('branch');
  if (branch !== undefined) {
    const problem = branchProblem(branch);
    if (problem) return fail(problem);
    link.branch = branch;
  }
  const path = values.get('path');
  if (path !== undefined) {
    const checked = checkRepoPath(path);
    if (typeof checked !== 'string') return checked;
    if (checked) link.path = checked;
  }
  const page = values.get('page');
  if (page !== undefined) {
    if (!page.startsWith('/')) return fail('The link’s page must be an address starting with "/".');
    const route = page.endsWith('/') ? page : `${page}/`;
    if (validateRoute(route)) return fail('The link’s page is not an address a page can have.');
    link.page = route;
  }
  return { ok: true, link };
}

/** A folder on this computer, as an absolute path in this system's form, with one trailing separator taken off. */
function checkFolder(folder: string, platform: string): string | DeepLinkResult {
  if (folder.length > MAX_FOLDER) return fail('The link’s folder is too long.');
  const windows = platform === 'win32';
  let root: string;
  let rest: string;
  if (windows) {
    // A drive's folder (`C:\Sites\…`). Never a network share or device path (`\\server\…`, `\\?\…`): opening one sends
    // this computer's sign-in to whoever runs the server.
    const m = /^([A-Za-z]):[\\/](.*)$/s.exec(folder);
    if (!m) return fail('The link’s folder is not a full path on this computer.');
    root = `${m[1].toUpperCase()}:\\`;
    rest = m[2];
    if (/[<>:"|?*]/.test(rest)) return fail('The link’s folder has characters a folder cannot have.');
    // Windows drops a name's trailing dots and spaces, so `site.` would open `site`.
    if (/[. ](?:[\\/]|$)/.test(rest)) return fail('The link’s folder has a name ending in a dot or a space.');
  } else {
    if (!folder.startsWith('/') || folder.startsWith('//')) return fail('The link’s folder is not a full path on this computer.');
    root = '/';
    rest = folder.slice(1);
  }
  const sep = windows ? /[\\/]/ : /\//;
  const parts = rest.split(sep);
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  if (parts.length === 1 && parts[0] === '') return fail('The link’s folder is the top of the disk, not a project.');
  for (const p of parts) {
    if (p === '') return fail('The link’s folder has an empty part between two separators.');
    if (p === '.' || p === '..') return fail('The link’s folder has "." or ".." in it.');
  }
  return root + parts.join(windows ? '\\' : '/');
}

/** A repository's address: HTTPS, SSH or `user@host:path`, at a public host name. */
function checkRepo(repo: string): RepoAddress | DeepLinkResult {
  if (repo.length > MAX_REPO) return fail('The link’s repository address is too long.');
  // Printable ASCII only: an international host comes as its `xn--` form.
  if (!PRINTABLE_ASCII.test(repo)) return fail('The link’s repository address has characters an address cannot have.');
  // A Git transport helper (`ext::sh -c …`, `fd::…`) runs a program of its own: never.
  if (repo.includes('::')) return fail('The link’s repository address uses a Git transport that is not allowed.');
  let transport: RepoAddress['transport'];
  let user: string | undefined;
  let hostPart: string;
  let path: string;
  let scp = false;
  let m: RegExpExecArray | null;
  if ((m = /^https:\/\/([^/?#@]+)\/([^?#]*)$/i.exec(repo))) {
    transport = 'https';
    hostPart = m[1];
    path = m[2];
  } else if ((m = /^ssh:\/\/(?:([^/?#@:]+)@)?([^/?#@]+)\/([^?#]*)$/i.exec(repo))) {
    transport = 'ssh';
    user = m[1];
    hostPart = m[2];
    path = m[3];
  } else if ((m = /^([A-Za-z0-9._-]+)@([^/?#@:]+):([^?#]*)$/.exec(repo))) {
    transport = 'ssh';
    user = m[1];
    hostPart = m[2];
    path = m[3];
    scp = true;
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(repo) && !/^(https|ssh):/i.test(repo))
      return fail('The link’s repository must be reached over HTTPS or SSH.');
    if (/^(https|ssh):\/\/[^/]*@/i.test(repo)) return fail('The link’s repository address has a user name or password in it.');
    return fail('The link’s repository address is not one Git can clone from.');
  }
  // A user name for SSH (`git@`) is how the host is signed in to, and never a password; an HTTPS address carries none.
  if (user !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(user))
    return fail('The link’s repository address has a user name that is not allowed.');
  if (user?.startsWith('-')) return fail('The link’s repository address has a user name that is not allowed.');
  const host = checkHost(hostPart);
  if (typeof host !== 'string') return host;
  // One trailing slash, as a browser's address bar may leave, and nothing else: a leading one in `user@host:/path` would
  // make the path the host's own, not the user's.
  if (!scp) path = path.replace(/\/$/, '');
  const segments = path.split('/');
  if (!path || segments.length > 10) return fail('The link’s repository address names no repository.');
  for (const s of segments) {
    if (!/^[A-Za-z0-9._~+-]+$/.test(s) || s === '.' || s === '..' || s.startsWith('-'))
      return fail('The link’s repository address has a part that is not allowed.');
  }
  const url =
    transport === 'https' ? `https://${host}/${path}` : scp ? `${user}@${host}:${path}` : `ssh://${user ? `${user}@` : ''}${host}/${path}`;
  return { url, transport, host, path, name: folderName(segments[segments.length - 1]) };
}

/** Names that are only ever a local network's, or kept for tests and documentation, never a public host's. */
const LOCAL_SUFFIXES = [
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'home.arpa',
  'test',
  'example',
  'invalid',
  'onion'
];

/** A public host name, in lowercase ASCII: no port, no IP address, no name only this computer or its network answers. */
function checkHost(hostPart: string): string | DeepLinkResult {
  if (hostPart.startsWith('[') || /:/.test(hostPart))
    return fail('The link’s repository host has a port or an IP address, which it cannot have.');
  // Letters, digits, dots and hyphens only, before the URL parser sees it: it would read a backslash as a slash.
  if (!/^[A-Za-z0-9.-]+$/.test(hostPart)) return fail('The link’s repository host is not a host name.');
  let host: string;
  try {
    // The URL parser gives an international name its ASCII form, and reads every spelling of an IP address as one.
    host = new URL(`https://${hostPart}/`).hostname;
  } catch {
    return fail('The link’s repository host is not a host name.');
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  const labels = host.split('.');
  if (/^[\d.]+$/.test(host) || /^\d+$/.test(labels[labels.length - 1])) return fail('The link’s repository host is an IP address.');
  if (labels.length < 2) return fail('The link’s repository host is not a public host name.');
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) || host.length > 253)
    return fail('The link’s repository host is not a host name.');
  if (LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`)))
    return fail('The link’s repository host is a local network’s, not a public one.');
  return host;
}

/** The folder a clone goes in by default: the repository's name, made safe on every system. */
function folderName(last: string): string {
  const base = last
    .replace(/\.git$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(0, 80)
    .replace(/^[.-]+|[.-]+$/g, '');
  if (!base) return 'repository';
  // Windows keeps a device's name (`con`, `con.site`) for the device, whatever follows its first dot.
  const dot = base.indexOf('.');
  const first = dot < 0 ? base : base.slice(0, dot);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(first) ? `${first}-site${base.slice(first.length)}` : base;
}

/** Why `branch` is not a branch's name Git takes (`git check-ref-format --branch`, made stricter), or null. */
function branchProblem(branch: string): string | null {
  const bad = 'The link’s branch is not a branch name Git takes.';
  if (branch.length > MAX_BRANCH) return 'The link’s branch is too long.';
  if (!/^[A-Za-z0-9._/+-]+$/.test(branch)) return bad;
  if (branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.') || branch.endsWith('.lock')) return bad;
  if (branch.includes('..') || branch.includes('//') || branch === '@') return bad;
  if (branch.split('/').some((p) => p.startsWith('.') || p.startsWith('-') || p.endsWith('.lock'))) return bad;
  return null;
}

/** The project's folder inside the repository: a relative `/`-separated path, never leaving it. Empty for its top. */
function checkRepoPath(path: string): string | DeepLinkResult {
  if (path.length > MAX_PATH) return fail('The link’s folder in the repository is too long.');
  const parts = path.split('/');
  if (parts.length > 10) return fail('The link’s folder in the repository is too deep.');
  for (const p of parts) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._ -]*$/.test(p) || /[. ]$/.test(p))
      return fail('The link’s folder in the repository has a part that is not allowed.');
  }
  return parts.join('/');
}

/**
 * A link as the editor asks about it (`deep-link:request`): what it opens, in the words and values the confirmation
 * shows, and the ID its answer names. The link itself stays in the main process, which acts only on its own copy.
 */
export type DeepLinkPrompt =
  | { id: number; kind: 'folder'; folder: string }
  | {
      id: number;
      kind: 'repo';
      /** The address Git is given, as RepoAddress.url. */
      url: string;
      host: string;
      transport: RepoAddress['transport'];
      branch?: string;
      path?: string;
      page?: string;
      /** The new folder the repository is cloned into. */
      destination: string;
    }
  /** A link that was refused, said so the author knows why nothing opened. */
  | { id: number; kind: 'refused'; reason: string };

/** How the editor answers a prompt: go ahead, cancel it, or set it aside unasked (a dialog was open, say). */
export type DeepLinkAnswer = 'confirm' | 'cancel' | 'dismiss';

/**
 * What confirming a link came to: the folder to open (and the page to show), or why there is none. `kept`: a folder the
 * clone left on disk all the same (it finished just before Cancel, or what it made could not be removed).
 */
export type DeepLinkOutcome = { ok: true; dir: string; page?: string } | { ok: false; message?: string; canceled?: boolean; kept?: string };
