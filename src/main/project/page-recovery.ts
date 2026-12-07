/**
 * Recovery copies of pages a save is about to wipe (#4572). A change that empties a page holding anything, or takes
 * away more than half of its nodes (one operation, an AI request's batch, an Undo, a restored version), first keeps the
 * page's file as it is on disk in `.siteorigin/recovery/pages/<page ID>/`, so its content can be found again even once
 * History has moved on or the project was closed. The folder is bounded: the newest five copies of each page and the
 * newest hundred in all are kept, the oldest removed first. Keeping a copy is best-effort: one that cannot be kept (a
 * full disk, a folder that cannot be written) is logged and never stops the save it comes before.
 *
 * `.siteorigin/` is the project's local state: the file watcher never looks in it, versions and the Git snapshot leave
 * it out (snapshot-inventory.ts), and so do exports (export.ts).
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { NodeTree, ProjectState } from '@shared/types';
import { DOC_DIR } from './documents';
import { atomicWrite, safeJoin } from './fsutil';
import { LOCAL_DIR, sameContent } from './session-shared';
import { readFileAt } from './stable-read';

/** Where the copies go, inside the project. */
export const PAGE_RECOVERY_DIR = `${LOCAL_DIR}/recovery/pages`;
/** The most copies kept of one page. */
export const PAGE_COPIES_PER_PAGE = 5;
/** The most copies kept in all. */
export const PAGE_COPIES_PER_PROJECT = 100;

/** A page's document, by its id. */
const PAGE_DOC = new RegExp(`^${DOC_DIR}/pages/([A-Za-z0-9_-]+)\\.json$`);
/** A copy, in its page's folder: when it was kept (ms since 1970, never before the newest copy's), and a random part. */
const COPY_NAME = /^(\d{1,16})-([0-9a-f]{12})\.json$/;
/** A page's folder of copies: named for the page's ID. */
const PAGE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Whether going from `before` to `after` (undefined: the page is deleted) wipes a page that holds anything: leaves it
 * with no sections, or without more than half of the nodes it had (counted by ID, so content replaced by new nodes
 * counts as taken away). Exactly half is not a wipe.
 */
export function wipesPage(before: NodeTree | undefined, after: NodeTree | undefined): boolean {
  if (!before) return false;
  const ids = Object.keys(before.nodes);
  if (!ids.length && !before.rootIds.length) return false;
  if (!after || (before.rootIds.length && !after.rootIds.length)) return true;
  let gone = 0;
  for (const id of ids) if (!Object.hasOwn(after.nodes, id)) gone++;
  return gone * 2 > ids.length;
}

/** The page documents among `paths` (those a change writes or removes) whose change from `prev` to `next` wipes the page. */
export function wipedPages(prev: ProjectState, next: ProjectState, paths: Iterable<string>): Array<{ path: string; pageId: string }> {
  const wiped: Array<{ path: string; pageId: string }> = [];
  for (const path of paths) {
    const pageId = PAGE_DOC.exec(path)?.[1];
    if (pageId === undefined || !Object.hasOwn(prev.pages, pageId)) continue;
    if (wipesPage(prev.pages[pageId], Object.hasOwn(next.pages, pageId) ? next.pages[pageId] : undefined)) wiped.push({ path, pageId });
  }
  return wiped;
}

interface KeptCopy {
  /** Project-relative. */
  file: string;
  savedAt: number;
  pageId: string;
}

/**
 * The copies kept, oldest first, from each page's folder: only plain files named as copies, in folders of their own
 * (never a link), are counted, or ever removed.
 */
async function keptCopies(root: string): Promise<KeptCopy[]> {
  const list = async (abs: string) => {
    try {
      return await fs.readdir(abs, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  };
  const copies: KeptCopy[] = [];
  for (const page of await list(root)) {
    if (!page.isDirectory() || !PAGE_ID.test(page.name)) continue;
    for (const e of await list(join(root, page.name))) {
      const m = e.isFile() ? COPY_NAME.exec(e.name) : null;
      if (m)
        copies.push({
          file: `${PAGE_RECOVERY_DIR}/${page.name}/${e.name}`,
          // One named past what a number holds exactly is still counted, as late as any.
          savedAt: Math.min(Number(m[1]), Number.MAX_SAFE_INTEGER),
          pageId: page.name
        });
    }
  }
  return copies.sort((a, b) => a.savedAt - b.savedAt || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Throws unless every folder on the way to `rel` (project-relative) is a folder of its own or not there yet. A link or
 * junction is never written or pruned through, even one that stays inside the project: one to static/ would publish
 * the copies with the website.
 */
async function noLinkOnTheWay(dir: string, rel: string): Promise<void> {
  let at = dir;
  for (const part of rel.split('/')) {
    at = join(at, part);
    const st = await fs.lstat(at).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (!st) return;
    if (!st.isDirectory()) throw new Error(`${rel} is not a folder of the project's own.`);
  }
}

/**
 * Make room for one more copy of `pageId` among those `kept`: the page's oldest copies past four go, then the
 * project's oldest past ninety-nine, and a folder of another page left with none.
 */
async function makeRoom(dir: string, kept: KeptCopy[], pageId: string): Promise<void> {
  const own = kept.filter((c) => c.pageId === pageId);
  const leaving = new Set(own.slice(0, Math.max(0, own.length - (PAGE_COPIES_PER_PAGE - 1))));
  const staying = kept.filter((c) => !leaving.has(c));
  for (const c of staying.slice(0, Math.max(0, staying.length - (PAGE_COPIES_PER_PROJECT - 1)))) leaving.add(c);
  for (const c of leaving) await fs.rm(safeJoin(dir, c.file), { force: true });
  for (const id of new Set([...leaving].map((c) => c.pageId)))
    if (id !== pageId && !kept.some((c) => c.pageId === id && !leaving.has(c)))
      await fs.rmdir(safeJoin(dir, `${PAGE_RECOVERY_DIR}/${id}`)).catch(() => undefined);
}

/**
 * Keep one page's file as it is on disk. The copy is written and flushed first, room is made next, and only then is
 * the copy put in place: one a full disk refuses costs none of the copies kept before it, and the folder never holds
 * more than its bounds. `previous` is the page's document as SiteOrigin Builder last wrote it, kept instead when the
 * file on disk is no longer that.
 */
async function keepPageCopy(dir: string, path: string, pageId: string, previous: string, now: number): Promise<void> {
  const read = await readFileAt(safeJoin(dir, path));
  const bytes = typeof read === 'object' && sameContent(path, read.bytes.toString('utf8'), previous) ? read.bytes : previous;
  const folder = `${PAGE_RECOVERY_DIR}/${pageId}`;
  await noLinkOnTheWay(dir, folder);
  const kept = await keptCopies(safeJoin(dir, PAGE_RECOVERY_DIR));
  // Later than every copy kept, whatever the clock says, so the oldest is always the first to go.
  const savedAt = Math.min(Math.max(now, kept.length ? kept[kept.length - 1].savedAt + 1 : 0), Number.MAX_SAFE_INTEGER);
  await atomicWrite(safeJoin(dir, `${folder}/${savedAt}-${randomBytes(6).toString('hex')}.json`), bytes, {
    beforeReplace: async () => {
      await makeRoom(dir, kept, pageId);
      return true;
    }
  });
}

/**
 * Keep a recovery copy of each page in `pages` (wipedPages) before a save wipes it, one after another. `docs` holds each
 * page's document as SiteOrigin Builder last wrote it. A copy that cannot be kept is logged, and never throws.
 */
export async function keepPageCopies(
  dir: string,
  pages: ReadonlyArray<{ path: string; pageId: string }>,
  docs: ReadonlyMap<string, string>,
  now: () => number = Date.now
): Promise<void> {
  for (const { path, pageId } of pages) {
    const previous = docs.get(path);
    if (previous === undefined) continue;
    try {
      await keepPageCopy(dir, path, pageId, previous, now());
    } catch (e) {
      console.warn(`Could not keep a recovery copy of ${path} before saving: ${(e as Error)?.message ?? String(e)}`);
    }
  }
}
