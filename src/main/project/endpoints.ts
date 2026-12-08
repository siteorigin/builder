/**
 * The project's own API endpoints on disk (#1481, shared/endpoints.ts): the `+server.js` and `+server.ts` files under
 * `src/routes/`, listed, read and written for the Endpoints panel. They are the developer's files: the generator never
 * writes one, so a file generated-manifest.json lists is never offered. Nothing is followed through a link, and a write
 * replaces the file only while it still holds what the editor read (its hash), so an edit made meanwhile in another
 * editor is never overwritten. Nothing here depends on Electron, so it is unit tested directly.
 */
import { createHash } from 'node:crypto';
import { lstatSync, promises as fs, type Dirent } from 'node:fs';
import { join, posix } from 'node:path';
import {
  conflictingRoute,
  endpointFileFor,
  endpointLanguage,
  endpointMethods,
  endpointRoute,
  endpointStarter,
  isEndpointFile,
  MAX_ENDPOINT_BYTES,
  newEndpointProblem,
  sameRouteMessage,
  type EndpointFile,
  type RouteLeaf,
  type EndpointDelete,
  type EndpointLanguage,
  type EndpointWrite
} from '@shared/endpoints';
import { atomicWrite, RenameConflict, safeJoin } from './fsutil';
import { hashFileAt } from './stable-read';
import { endpointMatcherProblem } from './param-matchers';
import { endpointCheck } from './endpoint-checks';

export type { EndpointDelete, EndpointWrite };

const MANIFEST_PATH = 'siteorigin/generated-manifest.json';
/** Where new endpoints are made: deleting one cleans up the folders it leaves empty below it, never the folder itself. */
const API_FOLDER = 'src/routes/api';
/** How deep below src/routes the list looks, and how many endpoints it lists at most. */
const MAX_DEPTH = 12;
/** How deep below src/routes the digests of a website export look (endpointDigests): every endpoint it builds with. */
const MAX_EXPORT_DEPTH = 64;
/** How many endpoint files a website export's print holds at most (#3052): past that they are not known, so its record stays small. */
const MAX_DIGESTED = 5000;
export const MAX_LISTED = 500;

/** The hash an endpoint's text is known by, so a save can tell it was not changed meanwhile. */
export const endpointHash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A path as the disk compares it: without case on macOS and Windows, where another spelling is the same file. */
const folded = (rel: string) => (process.platform === 'darwin' || process.platform === 'win32' ? rel.toLowerCase() : rel);

/** The files generated-manifest.json lists as SiteOrigin Builder's, as the disk compares them (folded). */
async function generatedFiles(dir: string): Promise<Set<string>> {
  try {
    const manifest = JSON.parse(await fs.readFile(join(dir, MANIFEST_PATH), 'utf8')) as { files?: Record<string, unknown> };
    return new Set(Object.keys(manifest?.files ?? {}).map(folded));
  } catch {
    return new Set();
  }
}

/**
 * Every endpoint file of the project's, by route then file: walked from src/routes without following links, folders
 * whose names start with a dot left out, at most MAX_LISTED of them.
 */
export async function listEndpoints(dir: string): Promise<EndpointFile[]> {
  return (await endpointInventory(dir)).endpoints;
}

/**
 * Every endpoint file of the project's, as listEndpoints gives them, and whether that is all of them: `complete` is
 * false when the walk stopped at its depth or count limit, or a folder could not be read, so one may be missing. A
 * check that must see every endpoint that could answer (a test request, History bringing one back) refuses then.
 */
export async function endpointInventory(dir: string): Promise<{ endpoints: EndpointFile[]; complete: boolean }> {
  const { files, complete } = await endpointFiles(dir);
  const found: EndpointFile[] = [];
  for (const file of files) {
    const text = await readEndpointText(dir, file).catch(() => null);
    found.push({ file, route: endpointRoute(file), language: endpointLanguage(file), methods: text === null ? [] : endpointMethods(text) });
  }
  return { endpoints: found.sort((a, b) => (a.route < b.route ? -1 : a.route > b.route ? 1 : a.file < b.file ? -1 : 1)), complete };
}

/**
 * The first of the project's own endpoint files that may import one of the component files `paths` (project-relative,
 * as defFile gives them), so a component one of them may import for its server is not taken away from under it
 * (#4549): one whose text names the file (`/Receipt.svelte`), the way codeNeeds reads a code component's source, or
 * imports a `#` specifier the project's package.json `imports` resolve to it (see packageImport), and one that cannot
 * be read, which might. `file` is null when not every endpoint could be looked at. `moved` holds the text endpoint files
 * will have once a History step moves them (null for one it takes away), read in place of what is there now. Null when
 * none may.
 */
export async function endpointNaming(
  dir: string,
  paths: readonly string[],
  moved: ReadonlyMap<string, string | null> = new Map()
): Promise<{ file: string | null; path: string } | null> {
  if (!paths.length) return null;
  // src/routes that cannot be looked at may hold any endpoint, where one that is not there holds none.
  const routes = await fs.lstat(join(dir, 'src/routes')).then(
    () => null,
    (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : e)
  );
  if (routes) return { file: null, path: paths[0] };
  // The imports of the package.json nearest each endpoint, as Vite finds it, with the folder it sits in: a plain file
  // that parses (a byte order mark let go), else the next one up, to the project's own.
  const nearest = new Map<string, Promise<{ at: string; imports: Record<string, unknown> }>>();
  const packageOf = (folder: string): Promise<{ at: string; imports: Record<string, unknown> }> => {
    const up = () => (folder ? packageOf(posix.dirname(folder) === '.' ? '' : posix.dirname(folder)) : { at: '', imports: {} });
    if (!nearest.has(folder))
      nearest.set(
        folder,
        (async () => {
          const abs = join(dir, folder, 'package.json');
          const read = await fs
            .stat(abs)
            .then((st) => (st.isFile() ? fs.readFile(abs, 'utf8') : null))
            .catch(() => null);
          let pkg: { imports?: unknown } | null = null;
          try {
            pkg = read === null ? null : (JSON.parse(read.replace(/^\uFEFF/, '')) as { imports?: unknown });
          } catch {
            pkg = null;
          }
          if (!pkg || typeof pkg !== 'object') return up();
          return { at: folder, imports: pkg.imports && typeof pkg.imports === 'object' ? (pkg.imports as Record<string, unknown>) : {} };
        })()
      );
    return nearest.get(folder)!;
  };
  const { files, complete } = await endpointFiles(dir, { all: true, asBuilt: true });
  for (const file of new Set([...files, ...moved.keys()])) {
    let text: string | null;
    if (moved.has(file)) text = moved.get(file)!;
    else
      try {
        text = await readEndpointText(dir, file);
      } catch {
        return { file, path: paths[0] };
      }
    if (text === null) continue;
    // The specifier as written, without a fragment after it, and without each query on it, as Vite tries them.
    const tried = (spec: string) => {
      const forms = new Set([spec, upTo(spec, spec.indexOf('#', 1))]);
      for (let at = spec.indexOf('?'), n = 0; at >= 0 && n < 16; at = spec.indexOf('?', at + 1), n++) forms.add(spec.slice(0, at));
      return [...forms];
    };
    // As the module parses; one this parser cannot read may still build (syntax only the build knows), so then
    // whatever follows any quote with a `#` counts, whether or not that quote opens a string.
    const parsed = await endpointCheck({ kind: 'imports', language: endpointLanguage(file), text });
    const specs = (parsed ?? [...text.matchAll(/['"`](#[^'"`\n]*)/g)].map((m) => m[1])).filter((s) => s.startsWith('#'));
    const pkg = specs.length ? await packageOf(posix.dirname(file)) : null;
    // Paths compared in any case, as a volume that ignores it resolves them.
    const reached = new Set(
      pkg
        ? specs.flatMap((s) => tried(s).flatMap((spec) => packageImport(pkg.imports, spec).map((t) => posix.join(pkg.at, t).toLowerCase())))
        : []
    );
    const lower = text.toLowerCase();
    const path = paths.find((p) => lower.includes(`/${p.split('/').pop()!.toLowerCase()}`) || reached.has(p.toLowerCase()));
    if (path) return { file, path };
  }
  return complete ? null : { file: null, path: paths[0] };
}

/**
 * The project-relative files `spec` (a `#` specifier, with no query) may resolve to through package.json `imports`:
 * the key that is `spec` itself, which Node and Vite both take first, else every key with one `*` that matches it
 * (they rank those differently), every `*` of its targets taking the part `spec` has there, and a target with none
 * taking it on its end, as Vite does with a folder; and a folder key (`#lib/`) the rest of `spec` after it. Every
 * condition's target counts, as the build may take any of them.
 */
export function packageImport(imports: Record<string, unknown>, spec: string): string[] {
  // Conditions nest only a few deep: past that, nothing is read.
  const targets = (v: unknown, depth = 0): string[] =>
    typeof v === 'string' ? [v] : v && typeof v === 'object' && depth < 32 ? Object.values(v).flatMap((t) => targets(t, depth + 1)) : [];
  // From the package's folder, its `./` and `..` worked out; a target's query (`?raw`) reads the same file, and one
  // with a fragment may too.
  const plain = (t: string) => {
    const file = upTo(t, t.indexOf('?'));
    return [...new Set([file, upTo(file, file.indexOf('#', 1))])].map((f) => posix.normalize(f));
  };
  if (Object.hasOwn(imports, spec) && !spec.includes('*')) return [...new Set(targets(imports[spec]).flatMap(plain))];
  const out = new Set<string>();
  for (const key of Object.keys(imports)) {
    const star = key.indexOf('*');
    if (star < 0 && key.endsWith('/') && spec.startsWith(key) && spec !== key)
      for (const t of targets(imports[key])) for (const f of plain(t + spec.slice(key.length))) out.add(f);
    if (star < 0 || key.indexOf('*', star + 1) >= 0) continue;
    const [base, trailer] = [key.slice(0, star), key.slice(star + 1)];
    if (!spec.startsWith(base) || spec === base || spec.length < key.length || !spec.endsWith(trailer)) continue;
    const match = spec.slice(base.length, spec.length - trailer.length);
    for (const t of targets(imports[key])) {
      // A path past the longest a file system takes is no file: never built, however many `*` the target repeats.
      const stars = t.split('*').length - 1;
      if (t.length + Math.max(stars, 1) * match.length > MAX_PATH) continue;
      for (const f of stars ? plain(t.replaceAll('*', match)) : [...plain(t), ...plain(t + match)]) out.add(f);
    }
  }
  return [...out];
}

/** The longest path a target may expand to and still name a file (Linux's PATH_MAX; macOS and Windows take less). */
const MAX_PATH = 4096;

/** `text` before `at`, or all of it when `at` is -1. */
const upTo = (text: string, at: number): string => (at < 0 ? text : text.slice(0, at));

/**
 * The paths of the project's own endpoint files, in the order the walk met them (see endpointInventory), and whether
 * that is all of them.
 */
async function endpointFiles(
  dir: string,
  opts: { all?: boolean; kept?: (abs: string) => boolean; asBuilt?: boolean } = {}
): Promise<{ files: string[]; complete: boolean }> {
  const generated = await generatedFiles(dir);
  const files: string[] = [];
  let complete = true;
  const [maxDepth, maxListed] = opts.all ? [MAX_EXPORT_DEPTH, Infinity] : [MAX_DEPTH, MAX_LISTED];
  // Whether `abs`, followed through any link, may hold endpoints the walk does not read: a folder, or one that cannot be
  // looked at. One that is not there holds none.
  const unread = (abs: string) =>
    fs.stat(abs).then(
      (st) => st.isDirectory(),
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT' && e.code !== 'ENOTDIR'
    );
  // Routes reached through a link (src, or src/routes, a link to somewhere else) are not the project's own. The site
  // still builds them, so for `asBuilt` they are endpoints not read.
  if (!(await isPlainFolder(dir, 'src/routes'))) return { files, complete: !opts.asBuilt || !(await unread(join(dir, 'src/routes'))) };
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > maxDepth || files.length >= maxListed) {
      complete = false;
      return;
    }
    let entries: Dirent[];
    try {
      entries = await fs.readdir(join(dir, rel), { withFileTypes: true });
    } catch {
      complete = false;
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = `${rel}/${e.name}`;
      if (opts.kept && !opts.kept(join(dir, path))) continue;
      // `asBuilt`: a hidden folder too (`.well-known`), whose routes the site builds.
      if (e.isDirectory() && (opts.asBuilt || !e.name.startsWith('.'))) await walk(path, depth + 1);
      // `asBuilt`: every endpoint the site builds, one with a path longer than the editor opens too.
      else if (e.isFile() && (isEndpointFile(path) || (opts.asBuilt && /^\+server\.(js|ts)$/.test(e.name))) && !generated.has(folded(path)))
        files.push(path);
      // And a link to an endpoint or to a folder of them, which the build follows and this walk does not.
      else if (opts.asBuilt && e.isSymbolicLink() && (/^\+server\.(js|ts)$/.test(e.name) || (await unread(join(dir, path)))))
        complete = false;
      if (files.length >= maxListed) return;
    }
  };
  await walk('src/routes', 0);
  return { files, complete: complete && files.length < maxListed };
}

/** One of the project's own endpoint files as the website it builds has it (#3052): its path, route and content's digest. */
export interface EndpointDigest {
  file: string;
  route: string;
  hash: string;
}

/**
 * Every endpoint file of the project's in `dir` (the project, or the staged copy an export builds from) with a digest
 * of its bytes (#3052), so the website's export can tell an endpoint added, edited or deleted since: with no limit on
 * how many, and only those `kept` keeps (the paths a website export copies). Null when what is there is not known: a
 * folder could not be looked in, or a file could not be read.
 */
export async function endpointDigests(dir: string, kept?: (abs: string) => boolean): Promise<EndpointDigest[] | null> {
  // src/routes that cannot be looked at is not known, where one that is not there (or is a link) has no endpoints.
  for (const rel of ['src', 'src/routes']) {
    const problem = await fs.lstat(join(dir, rel)).then(
      () => null,
      (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : e)
    );
    if (problem) return null;
  }
  const { files, complete } = await endpointFiles(dir, { all: true, ...(kept ? { kept } : {}) });
  if (!complete || files.length > MAX_DIGESTED) return null;
  const found: EndpointDigest[] = [];
  for (const file of files) {
    let at: ReturnType<typeof lookPlain>;
    try {
      at = lookPlain(dir, file);
    } catch {
      return null;
    }
    if (at.kind === 'missing') continue;
    if (at.kind === 'other') return null;
    const read = await hashFileAt(at.abs, () => undefined);
    if (read === 'missing') continue;
    if (typeof read === 'string') return null;
    found.push({ file, route: endpointRoute(file), hash: read.hash });
  }
  return found;
}

/** Why `file` cannot be read or written as an endpoint of the project's, or null. */
export async function endpointRefusal(dir: string, file: string): Promise<string | null> {
  if (!isEndpointFile(file)) return 'That is not an endpoint file: endpoints are +server.js or +server.ts files in src/routes.';
  if ((await generatedFiles(dir)).has(folded(file))) return 'That file is SiteOrigin Builder’s own, not an endpoint of yours.';
  return null;
}

/**
 * What is at `rel` below the project folder `root`, looked at part by part without following any link: a plain file
 * reached through plain folders, nothing (`missing`: a part is not there), or anything else (`other`: a link on the
 * way or at the end, a file where a folder should be, a folder where the file should be).
 */
export function lookPlain(root: string, rel: string): { abs: string; kind: 'file' | 'missing' | 'other' } {
  const abs = safeJoin(root, rel);
  const parts = rel.split('/');
  let at = root;
  for (let i = 0; i < parts.length; i++) {
    at = join(at, parts[i]);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(at);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { abs, kind: 'missing' };
      if (code === 'ENOTDIR') return { abs, kind: 'other' };
      throw e;
    }
    if (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile())) return { abs, kind: 'other' };
  }
  return { abs, kind: 'file' };
}

/** Whether `rel` below `dir` is a folder reached through plain folders, with no link on the way. */
async function isPlainFolder(dir: string, rel: string): Promise<boolean> {
  let at = dir;
  for (const part of rel.split('/')) {
    at = join(at, part);
    const st = await fs.lstat(at).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

/** The plain file at `file` below `dir`, reached through no link, or none there. Throws for anything else. */
function plainFile(dir: string, file: string): { abs: string; exists: boolean } {
  const { abs, kind } = lookPlain(dir, file);
  if (kind === 'other')
    throw new Error(`${file} is not a plain file in the project (it is a folder, or reached through a link), so it is not opened.`);
  return { abs, exists: kind === 'file' };
}

async function readEndpointText(dir: string, file: string): Promise<string> {
  const { abs, exists } = plainFile(dir, file);
  if (!exists) throw Object.assign(new Error(`${file} is not there any more.`), { code: 'ENOENT' });
  const st = await fs.stat(abs);
  if (st.size > MAX_ENDPOINT_BYTES) throw new Error(`${file} is too large to open here (over ${MAX_ENDPOINT_BYTES / 1024} KB).`);
  return fs.readFile(abs, 'utf8');
}

/** An endpoint's text and the hash a save of it names, or why it cannot be opened. */
export async function readEndpoint(
  dir: string,
  file: string
): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }> {
  const no = await endpointRefusal(dir, file);
  if (no) return { ok: false, message: no };
  try {
    const text = await readEndpointText(dir, file);
    return { ok: true, text, hash: endpointHash(text) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Replace an endpoint's text with `text`, only while it still holds the text whose hash is `expected`: one changed
 * meanwhile is a conflict, and nothing is written. `fence` runs the write (the controller's writeFence), saying false
 * when the project is no longer this app's to write.
 */
export async function saveEndpoint(
  dir: string,
  file: string,
  text: string,
  expected: string,
  fence: (write: () => Promise<void>) => Promise<boolean>
): Promise<EndpointWrite> {
  const no = await endpointRefusal(dir, file);
  if (no) return { ok: false, message: no };
  if (Buffer.byteLength(text) > MAX_ENDPOINT_BYTES)
    return { ok: false, message: `An endpoint can be at most ${MAX_ENDPOINT_BYTES / 1024} KB.` };
  let outcome = null as EndpointWrite | null;
  try {
    const wrote = await fence(async () => {
      const { abs } = plainFile(dir, file);
      const now = await readEndpointText(dir, file).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
      if (now === null) {
        outcome = { ok: false, message: `${file} was removed outside SiteOrigin Builder.`, conflict: true };
        return;
      }
      if (endpointHash(now) !== expected) {
        outcome = {
          ok: false,
          message: `${file} changed outside SiteOrigin Builder since it was opened. Open it again to see the change.`,
          conflict: true
        };
        return;
      }
      // Looked at again just before the file is replaced, and before any retry of the rename.
      const unchanged = async () => endpointHash(await fs.readFile(abs, 'utf8').catch(() => '')) === expected;
      // Saved outside the app while its rename waited to be tried again: changed while it was being saved, too.
      const written = await atomicWrite(abs, text, { beforeReplace: unchanged, retryCheck: unchanged, within: dir }).catch((e: unknown) =>
        e instanceof RenameConflict ? false : Promise.reject(e)
      );
      if (!written) {
        outcome = {
          ok: false,
          message: `${file} changed outside SiteOrigin Builder while it was being saved. Open it again to see the change.`,
          conflict: true
        };
        return;
      }
      outcome = {
        ok: true,
        hash: endpointHash(text),
        endpoint: { file, route: endpointRoute(file), language: endpointLanguage(file), methods: endpointMethods(text) }
      };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: `${file} changed while it was being saved. Open it again.`, conflict: true };
}

/** The files SvelteKit builds a route from: a folder with an endpoint or a page in it. */
const SERVER_FILE = /^\+server\.(?:js|ts)$/;
const PAGE_FILE = /^\+page(?:@.*)?\.svelte$|^\+page(?:\.server)?\.(?:js|ts)$/;
/** Files SvelteKit leaves out of its routes, whatever they are called. */
const NOT_ROUTE_FILE = /\.(?:test|spec|stories)\./;

/**
 * Every endpoint and page file under src/routes, as SvelteKit builds a route from each folder holding one: walked
 * without following links, folders whose names start with a dot left out, with no limit on how many or on a path's
 * length (a route it conflicts with must not be missed), generated ones included. `unseen` names a place the walk could
 * not look in (a folder it could not read, one too deep, or a link to a folder, which SvelteKit follows and this does not).
 */
export async function routeLeaves(dir: string): Promise<{ leaves: RouteLeaf[]; unseen: string | null }> {
  const leaves: RouteLeaf[] = [];
  let unseen: string | null = null;
  if (!(await isPlainFolder(dir, 'src/routes'))) return { leaves, unseen };
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > MAX_EXPORT_DEPTH) {
      unseen ??= rel;
      return;
    }
    let entries: Dirent[];
    try {
      entries = await fs.readdir(join(dir, rel), { withFileTypes: true });
    } catch {
      unseen ??= rel;
      return;
    }
    for (const e of entries) {
      const path = `${rel}/${e.name}`;
      if (e.name.startsWith('.')) continue;
      const routeFile = (SERVER_FILE.test(e.name) || PAGE_FILE.test(e.name)) && !NOT_ROUTE_FILE.test(e.name);
      // A link to a folder may hold routes this does not look for; a route file that is a link is a route where it is.
      if (e.isSymbolicLink() && !routeFile) {
        if (
          await fs.stat(join(dir, path)).then(
            (st) => st.isDirectory(),
            () => false
          )
        )
          unseen ??= path;
      } else if (e.isDirectory()) await walk(path, depth + 1);
      else if (routeFile) leaves.push({ file: path, page: !SERVER_FILE.test(e.name) });
    }
  };
  await walk('src/routes', 0);
  return { leaves, unseen };
}

/**
 * Why a new endpoint at `route` cannot be made beside the site's routes, or null when it can: one the route already
 * has, in either language or in a group of its own (`src/routes/(shop)/api/cart`), a page there (see conflictingRoute), a route SvelteKit
 * cannot tell apart from it (`/api/posts/[slug]` beside `/api/posts/[id]`), which stops the site building, or a matcher
 * it names that the site does not define. Asked as it is written, where nothing else writes meanwhile; with `signal`, the
 * look at the matchers is called off with it.
 */
export async function routeTaken(dir: string, route: string, signal?: AbortSignal): Promise<string | null> {
  const { leaves, unseen } = await routeLeaves(dir);
  const same = conflictingRoute(route, leaves);
  if (same) return sameRouteMessage(route, same);
  if (unseen)
    return `${unseen} could not be looked in (it is a link, or could not be read), so a route ${route} would conflict with may be missed: nothing was made.`;
  for (const f of [endpointFileFor(route, 'ts'), endpointFileFor(route, 'js')])
    if (plainFile(dir, f).exists) return `${route} already has an endpoint: ${f}.`;
  return endpointMatcherProblem(dir, route, signal);
}

/**
 * Make a new endpoint at `route` (under /api/), in `language`, with a starter handler: refused where the route already
 * has an endpoint in either language, or anything else is at the file's path.
 */
export async function createEndpoint(
  dir: string,
  route: string,
  language: EndpointLanguage,
  fence: (write: () => Promise<void>) => Promise<boolean>
): Promise<EndpointWrite> {
  const problem = newEndpointProblem(route);
  if (problem) return { ok: false, message: problem };
  const file = endpointFileFor(route, language);
  const text = endpointStarter(route, language);
  let outcome = null as EndpointWrite | null;
  try {
    const wrote = await fence(async () => {
      const taken = await routeTaken(dir, route);
      if (taken) {
        outcome = { ok: false, message: taken };
        return;
      }
      const { abs } = plainFile(dir, file);
      // Made only where nothing is: a file that turned up meanwhile is kept.
      await fs.mkdir(join(abs, '..'), { recursive: true });
      const handle = await fs.open(abs, 'wx');
      try {
        await handle.writeFile(text);
      } finally {
        await handle.close();
      }
      outcome = { ok: true, hash: endpointHash(text), text, endpoint: { file, route, language, methods: endpointMethods(text) } };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, message: `${route} already has an endpoint: ${file}.` };
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: 'The endpoint could not be made.' };
}

/**
 * Delete an endpoint the author has open, only while it still holds the text whose hash is `expected` (one changed
 * meanwhile is a conflict, and nothing goes), then the folders below src/routes/api (kept) it leaves empty: a folder
 * with anything else in it stays, as does anything reached through a link, and an endpoint elsewhere leaves its folders.
 */
export async function deleteEndpoint(
  dir: string,
  file: string,
  expected: string,
  fence: (write: () => Promise<void>) => Promise<boolean>
): Promise<EndpointDelete> {
  const no = await endpointRefusal(dir, file);
  if (no) return { ok: false, message: no };
  let outcome = null as EndpointDelete | null;
  try {
    const wrote = await fence(async () => {
      const { abs } = plainFile(dir, file);
      const now = await readEndpointText(dir, file).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
      if (now === null) {
        outcome = { ok: false, message: `${file} was removed outside SiteOrigin Builder.`, conflict: true };
        return;
      }
      const changed = `${file} changed outside SiteOrigin Builder since it was opened. Open it again to see the change.`;
      if (endpointHash(now) !== expected) {
        outcome = { ok: false, message: changed, conflict: true };
        return;
      }
      // Looked at again just before it goes, as a save looks just before it replaces: a file or folder replaced since
      // the read above, or a folder on the way turned into a link, keeps the file. A write landing between this look and
      // the unlink cannot be told apart on a path-based filesystem, as with any save.
      const still = lookPlain(dir, file).kind === 'file' ? await fs.readFile(abs, 'utf8').catch(() => null) : null;
      if (still === null || endpointHash(still) !== expected) {
        outcome = { ok: false, message: changed, conflict: true };
        return;
      }
      await fs.unlink(abs);
      outcome = { ok: true, removed: await removeEmptyFolders(dir, file) };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: `${file} could not be deleted.` };
}

/**
 * The folders above `file` below src/routes/api that are now empty, removed from the deepest up and stopping at the
 * first that is not (or is not a plain folder), never src/routes/api itself. Returns the folders removed, relative to
 * the project.
 */
async function removeEmptyFolders(dir: string, file: string): Promise<string[]> {
  const removed: string[] = [];
  if (!file.startsWith(API_FOLDER + '/')) return removed;
  const parts = file.split('/').slice(0, -1);
  while (parts.length > API_FOLDER.split('/').length) {
    const rel = parts.join('/');
    if (lookPlainFolder(dir, rel) !== 'folder') break;
    try {
      // rmdir removes only an empty folder: one that gained a file meanwhile stays.
      await fs.rmdir(safeJoin(dir, rel));
    } catch {
      break;
    }
    removed.push(rel);
    parts.pop();
  }
  return removed;
}

/** Whether `rel` below `root` is a folder reached through plain folders, looked at part by part without following a link. */
function lookPlainFolder(root: string, rel: string): 'folder' | 'other' {
  let at = root;
  for (const part of rel.split('/')) {
    at = join(at, part);
    try {
      const st = lstatSync(at);
      if (st.isSymbolicLink() || !st.isDirectory()) return 'other';
    } catch {
      return 'other';
    }
  }
  return 'folder';
}
