/**
 * The project's own API endpoints on disk (#1481, shared/endpoints.ts): the `+server.js` and `+server.ts` files under
 * `src/routes/`, listed, read and written for the Endpoints panel. They are the developer's files: the generator never
 * writes one, so a file generated-manifest.json lists is never offered. Nothing is followed through a link, and a write
 * replaces the file only while it still holds what the editor read (its hash), so an edit made meanwhile in another
 * editor is never overwritten. Nothing here depends on Electron, so it is unit tested directly.
 */
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, promises as fs, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { endpointFileFor, endpointLanguage, endpointMethods, endpointRoute, endpointStarter, isEndpointFile, MAX_ENDPOINT_BYTES, newEndpointProblem, type EndpointFile, type EndpointDelete, type EndpointLanguage, type EndpointWrite } from '@shared/endpoints';
import { atomicWrite, safeJoin } from './fsutil';

export type { EndpointDelete, EndpointWrite };

const MANIFEST_PATH = 'siteorigin/generated-manifest.json';
/** Where new endpoints are made: deleting one cleans up the folders it leaves empty below it, never the folder itself. */
const API_FOLDER = 'src/routes/api';
/** How deep below src/routes the list looks, and how many endpoints it lists at most. */
const MAX_DEPTH = 12;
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
  const generated = await generatedFiles(dir);
  const found: EndpointFile[] = [];
  let complete = true;
  // Routes reached through a link (src, or src/routes, a link to somewhere else) are not the project's own.
  if (!(await isPlainFolder(dir, 'src/routes'))) return { endpoints: found, complete };
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || found.length >= MAX_LISTED) {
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
      if (e.isDirectory() && !e.name.startsWith('.')) await walk(path, depth + 1);
      else if (e.isFile() && isEndpointFile(path) && !generated.has(folded(path))) {
        const text = await readEndpointText(dir, path).catch(() => null);
        found.push({ file: path, route: endpointRoute(path), language: endpointLanguage(path), methods: text === null ? [] : endpointMethods(text) });
      }
      if (found.length >= MAX_LISTED) return;
    }
  };
  await walk('src/routes', 0);
  return { endpoints: found.sort((a, b) => (a.route < b.route ? -1 : a.route > b.route ? 1 : a.file < b.file ? -1 : 1)), complete: complete && found.length < MAX_LISTED };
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
  if (kind === 'other') throw new Error(`${file} is not a plain file in the project (it is a folder, or reached through a link), so it is not opened.`);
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
export async function readEndpoint(dir: string, file: string): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }> {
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
export async function saveEndpoint(dir: string, file: string, text: string, expected: string, fence: (write: () => Promise<void>) => Promise<boolean>): Promise<EndpointWrite> {
  const no = await endpointRefusal(dir, file);
  if (no) return { ok: false, message: no };
  if (Buffer.byteLength(text) > MAX_ENDPOINT_BYTES) return { ok: false, message: `An endpoint can be at most ${MAX_ENDPOINT_BYTES / 1024} KB.` };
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
        outcome = { ok: false, message: `${file} changed outside SiteOrigin Builder since it was opened. Open it again to see the change.`, conflict: true };
        return;
      }
      // Looked at again just before the file is replaced, and before any retry of the rename.
      const unchanged = async () => endpointHash(await fs.readFile(abs, 'utf8').catch(() => '')) === expected;
      if (!(await atomicWrite(abs, text, { beforeReplace: unchanged, retryCheck: unchanged }))) {
        outcome = { ok: false, message: `${file} changed outside SiteOrigin Builder while it was being saved. Open it again to see the change.`, conflict: true };
        return;
      }
      outcome = { ok: true, hash: endpointHash(text), endpoint: { file, route: endpointRoute(file), language: endpointLanguage(file), methods: endpointMethods(text) } };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: `${file} changed while it was being saved. Open it again.`, conflict: true };
}

/**
 * Make a new endpoint at `route` (under /api/), in `language`, with a starter handler: refused where the route already
 * has an endpoint in either language, or anything else is at the file's path.
 */
export async function createEndpoint(dir: string, route: string, language: EndpointLanguage, fence: (write: () => Promise<void>) => Promise<boolean>): Promise<EndpointWrite> {
  const problem = newEndpointProblem(route);
  if (problem) return { ok: false, message: problem };
  const file = endpointFileFor(route, language);
  const other = endpointFileFor(route, language === 'ts' ? 'js' : 'ts');
  const text = endpointStarter(route, language);
  let outcome = null as EndpointWrite | null;
  try {
    const wrote = await fence(async () => {
      // One the route already has in a group of its own (`src/routes/(shop)/api/cart`) is the same route to SvelteKit.
      const same = (await listEndpoints(dir)).find((e) => e.route === route);
      if (same) {
        outcome = { ok: false, message: `${route} already has an endpoint: ${same.file}.` };
        return;
      }
      for (const f of [file, other]) {
        if (plainFile(dir, f).exists) {
          outcome = { ok: false, message: `${route} already has an endpoint: ${f}.` };
          return;
        }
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
export async function deleteEndpoint(dir: string, file: string, expected: string, fence: (write: () => Promise<void>) => Promise<boolean>): Promise<EndpointDelete> {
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
      // Moved aside first, then looked at: what is deleted is the file that was moved, so a save made in another editor
      // after the check above is put back rather than lost. Looked at again just before the move, so a folder turned
      // into a link meanwhile is never followed.
      if (lookPlain(dir, file).kind !== 'file') {
        outcome = { ok: false, message: changed, conflict: true };
        return;
      }
      const aside = `${abs}.deleting-${randomBytes(6).toString('hex')}`;
      await fs.rename(abs, aside);
      const moved = await fs.readFile(aside, 'utf8').catch(() => null);
      if (moved === null || endpointHash(moved) !== expected) {
        // Put back where it was, unless something has taken its place meanwhile: then it stays beside it, said.
        const back = await fs.link(aside, abs).then(
          () => fs.unlink(aside).then(() => true),
          () => false
        );
        outcome = { ok: false, message: back ? changed : `${file} changed outside SiteOrigin Builder while it was being deleted. Its earlier text is kept beside it as ${aside.slice(dir.length + 1)}.`, conflict: true };
        return;
      }
      await fs.unlink(aside);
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
