/**
 * Duplicating the open project, or making a redesigned or fresh copy of it, with the checks that its folder stayed the
 * same one while it was copied.
 */
import { existsSync, promises as fs } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DuplicateProjectOptions, DuplicateProjectResult } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { lockPins } from '../packs/kept-releases';
import { copyProjectSource, leaveOutRetiredAssets, replaceEmptyFolder, writeExportedSources } from '../export';
import type { ProjectSession } from '../project/session';
import { DUPLICATE_FOLDER_REPLACED, otherProjectIn, replacedDuplicateMessage, replacedInfo } from '../project/replaced-project';
import { DOC_DIR, MANIFEST_FILE, readState, stateToDocs } from '../project/documents';
import { startFreshSite } from '@engine/fresh-site';
import { GENERATED_MANIFEST } from '../project/snapshot-inventory';
import { readFileAt } from '../project/stable-read';
import { readIfExists, safeJoin, sha } from '../project/fsutil';
import { PUBLISHED_FILE } from '@shared/published';
import { canonicalDir } from '../../runtime/policy';
import { unservableLocation } from '../project-location';
import { addRecent, isTrusted, trust } from '../settings';
import { MAX_COPY_NAME, projectDisplayName, projectFolderName } from '@shared/project-name';
import { newId } from '@shared/ids';
import type { ControllerContext, Coordinators } from './context';
import { CONFIG_FILES, configHash, isInside } from './shared';

/**
 * Rewrites, in the copy at `dir`, each canonical document `next` holds differently from `prev` (the state the copy was
 * taken from), and removes each one `next` no longer has: a fresh site's (#2133). Its generated files go too, so none
 * of them says the first site's details (an analytics ID, a verification tag) while the copy sits unopened: each is
 * still claimed by the copy's generated manifest, so its first opening writes it again from the new documents. Only
 * files still exactly as generated go, and never the setup files the copy's trust is judged by.
 */
async function writeChangedDocs(dir: string, prev: ProjectState, next: ProjectState): Promise<void> {
  const was = stateToDocs(prev);
  const now = stateToDocs(next);
  for (const [path, text] of now) {
    if (path === MANIFEST_FILE || was.get(path) === text) continue;
    const abs = safeJoin(dir, path);
    await fs.mkdir(dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  }
  for (const path of was.keys()) if (!now.has(path)) await fs.rm(safeJoin(dir, path), { force: true });
  // The addresses an export delivered are the first site's, whatever the project held of them when it was copied.
  if (!next.published) await fs.rm(safeJoin(dir, PUBLISHED_FILE), { force: true });
  const manifest = await readIfExists(join(dir, GENERATED_MANIFEST));
  let parsed: { files?: unknown; pending?: unknown } | null = null;
  try {
    parsed = manifest ? JSON.parse(manifest) : null;
  } catch {
    parsed = null;
  }
  // A file is the app's as it was last written, or as a publication that stopped part way was about to write it.
  const claims = new Map<string, Set<string>>();
  for (const list of [parsed?.files, parsed?.pending])
    if (list && typeof list === 'object')
      for (const [path, hash] of Object.entries(list))
        if (typeof hash === 'string') claims.set(path, (claims.get(path) ?? new Set()).add(hash));
  for (const [path, hashes] of claims) {
    if ((CONFIG_FILES as readonly string[]).includes(path)) continue;
    let abs: string;
    try {
      abs = safeJoin(dir, path);
    } catch {
      continue;
    }
    const bytes = await fs.readFile(abs).catch(() => null);
    if (bytes && hashes.has(sha(bytes))) await fs.rm(abs, { force: true });
  }
}

/**
 * The folder at `dir` as it stands (#6454): its identity on its disk ('' when the disk gives none), and its status and
 * modified times. Null when it isn't a folder, or can't be looked at.
 */
async function folderStamp(dir: string): Promise<{ id: string; ctime: bigint; mtime: bigint } | null> {
  const st = await fs.stat(dir, { bigint: true }).catch(() => null);
  if (!st?.isDirectory()) return null;
  const known = st.ino !== 0n && st.ino !== 0xffffffffffffffffn;
  return { id: known ? `${st.dev}:${st.ino}` : '', ctime: st.ctimeNs, mtime: st.mtimeNs };
}

type FolderStamps = Array<{ dir: string; stamp: NonNullable<Awaited<ReturnType<typeof folderStamp>>> }>;

/**
 * The project folder at `dir` and every folder above it that can be looked at, stamped (folderStamp): a folder above
 * moved aside, with another project put where this one was, and back again, leaves this one's own stamp as it was.
 * Null when the project folder itself isn't a folder.
 */
async function folderStamps(dir: string): Promise<FolderStamps | null> {
  const stamps: FolderStamps = [];
  for (let at = dir; ; at = dirname(at)) {
    const stamp = await folderStamp(at);
    if (stamp) stamps.push({ dir: at, stamp });
    else if (at === dir) return null;
    if (dirname(at) === at) return stamps;
  }
}

/**
 * Whether any folder stamped in `was` is no longer the one it was: another in its place, or that one moved, away and
 * back again included, which changes its status time alone. A file or folder added or removed in it (the preview's
 * output folder, the website tools' link, a copy made beside the project) changes both times at once, and is not a move.
 */
async function foldersMoved(was: FolderStamps): Promise<boolean> {
  for (const { dir, stamp } of was) {
    const now = await folderStamp(dir);
    if (!now || now.id !== stamp.id || (now.ctime !== stamp.ctime && now.ctime !== now.mtime)) return true;
  }
  return false;
}

/**
 * Whether the project's documents and manifest in the copy at `copy` are, byte for byte, those the folder at `dir`
 * holds now (#6454): another project's posts and drafts, read while it stood in this one's place, are told even when
 * nothing about the folders says so. The copy only leaves files out, so each one it has is the folder's.
 */
async function copiedAsHeld(copy: string, dir: string): Promise<boolean> {
  // Read as regular files alone, so a pipe put in the folder's place never holds the copy (and the saves behind it).
  const same = async (rel: string) => {
    const [a, b] = await Promise.all([readFileAt(join(copy, rel)), readFileAt(join(dir, rel))]);
    return typeof a !== 'string' && typeof b !== 'string' && a.bytes.equals(b.bytes);
  };
  // A file another app keeps beside the documents (Finder's .DS_Store, a sync tool's) is no document of either project.
  const walk = async (rel: string): Promise<boolean> => {
    for (const e of await fs.readdir(join(copy, rel), { withFileTypes: true })) {
      const inner = join(rel, e.name);
      if (e.name.startsWith('.')) continue;
      if (!(await (e.isDirectory() ? walk(inner) : same(inner)))) return false;
    }
    return true;
  };
  try {
    return (await same(MANIFEST_FILE)) && (await walk(DOC_DIR));
  } catch {
    return false;
  }
}

/** Whether the manifest in `dir` names the project `projectId`: a copy that can't be read as this project's isn't one. */
async function namesProject(dir: string, projectId: string): Promise<boolean> {
  try {
    const manifest: unknown = JSON.parse(await fs.readFile(join(dir, MANIFEST_FILE), 'utf8'));
    return !!manifest && typeof manifest === 'object' && (manifest as { projectId?: unknown }).projectId === projectId;
  } catch {
    return false;
  }
}

export class ProjectDuplication {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** Copies of the open project under way (see duplicate). */
  duplicates = new Set<Promise<unknown>>();

  /**
   * Copy the open project to a new folder named after `opts.name` in `opts.parentDir` (#176), as the opening it was
   * chosen in left it. The copy gets its own project ID and keeps the name it is given in Recent projects and the
   * toolbar (`workingCopyName`), whatever its site is called; the site's visitor-facing name and every page are copied
   * as they are. A fresh site (`mode: 'fresh'`, #2133) is the same copy started over for another client: named `name`,
   * with none of the original's client details, brief or to-do list (engine/fresh-site.ts). The new folder is claimed first, so a folder already there (empty or not, another copy's or an
   * export's) is never taken over, and the copy is built in a private folder beside it and moved into place in one
   * step, so a copy that fails leaves nothing behind. The open project stays open, and nothing in its folder is
   * written. Quitting waits for a copy under way. While the folder does not hold every change yet (the AI is still
   * making changes, or a save failed or did not finish), nothing is copied and the reason is given (#1373).
   */
  async duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    if (this.context.quitting)
      return { ok: false, field: 'form', message: 'SiteOrigin Studio is quitting, so the project was not copied.' };
    const run = this.duplicateProject(opts);
    this.duplicates.add(run);
    try {
      return await run;
    } finally {
      this.duplicates.delete(run);
    }
  }

  /** Wait for every copy under way (quitting): each finishes, or removes what it made. */
  async settleDuplicates(): Promise<void> {
    while (this.duplicates.size) await Promise.all([...this.duplicates].map((run) => run.catch(() => undefined)));
  }

  get isDuplicating(): boolean {
    return this.duplicates.size > 0;
  }

  /**
   * Why the project's folder does not hold every change made to it yet, as Export asks (#753): the AI is still making
   * changes (Stop would take them back), a save did not finish, or a change failed to save. Null when it does.
   */
  private duplicateBlocked(s: ProjectSession): string | null {
    if (this.context.aiBusy()) return 'Wait for the AI to finish before duplicating the project.';
    if (s.saveUnfinished)
      return 'A save did not finish, so the project’s files may be out of date. Choose Retry in Project health to finish it, then duplicate the project.';
    if (s.saveFailure?.kind === 'partial')
      return 'Part of an interrupted save may be in your files, so they may not match each other. Check them in Project health, then duplicate the project.';
    if (s.saveFailure)
      return 'A change could not be saved, so the copy would leave it out. Make the change again (Project health says what went wrong), then duplicate the project.';
    return null;
  }

  private async duplicateProject(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    const s = this.context.session;
    const stale = {
      ok: false as const,
      field: 'form' as const,
      message: 'The project was closed or opened again before it was copied. Choose Duplicate project again.'
    };
    const current = () => this.context.session === s && this.peers.lifecycle.workspaceKey === opts.opening;
    if (!s || !opts || !current()) return stale;
    const name = typeof opts.name === 'string' ? opts.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) return { ok: false, field: 'name', message: 'Enter a name for the copy.' };
    if (name.length > MAX_COPY_NAME) return { ok: false, field: 'name', message: `Use a name of up to ${MAX_COPY_NAME} characters.` };
    if (typeof opts.parentDir !== 'string' || !isAbsolute(opts.parentDir))
      return { ok: false, field: 'location', message: 'Choose a folder for the copy.' };
    const dest = join(opts.parentDir, projectFolderName(name));
    // The copy would land inside the folder it copies, and write into a project that may be read-only here. Named after
    // the project's own folder, beside it, it is that folder: a folder by that name is already there, which another
    // name answers, as for any other.
    const original = existsSync(dest) && canonicalDir(dest) === s.dir;
    if (!original && isInside(s.dir, dest)) return { ok: false, field: 'location', message: 'Choose a folder outside the project folder.' };
    // Judged by where the copy goes, not the project's own folder: a copy made elsewhere is the way out of one (#1366).
    const unservable = unservableLocation(opts.parentDir);
    if (unservable) return { ok: false, field: 'location', message: unservable };
    // A folder by the copy's name: another name answers it as well as another folder does.
    const taken = {
      ok: false as const,
      field: 'name' as const,
      message: `A folder named “${basename(dest)}” is already there. Choose another name or folder.`
    };
    // A change the project does not hold yet would be left out of the copy without a word (#1373): no folder is made.
    const unsaved = this.duplicateBlocked(s);
    if (unsaved) return { ok: false, field: 'form', message: unsaved };
    // Claimed in the folder the author chose, which must still be there: a folder renamed or removed meanwhile is not
    // made again under its old name.
    try {
      await fs.mkdir(dest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return taken;
      if (code === 'ENOENT' || code === 'ENOTDIR')
        return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
        return {
          ok: false,
          field: 'location',
          message: `SiteOrigin Studio does not have permission to write to ${opts.parentDir}. Choose another folder.`
        };
      if (code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'location', message: `The copy could not be made in ${opts.parentDir}: ${(e as Error).message}` };
    }
    const tmp = `${dest}.${randomUUID()}.tmp`;
    // The site's name in the copy, which its manifest keeps as its name: never the copy's own, which is private (#4144).
    let siteName = s.state.site.name;
    // The claim is this attempt's to remove until the move begins: Windows lets go of it then, and a folder made in
    // its place meanwhile is someone else's.
    let claimed = true;
    // The releases the copy records, as the project held them when copied (#5350, #5352).
    let copiedPin: ReturnType<typeof lockPins> = [];
    // The copy is its own project, under its own ID.
    const projectId = newId('p', 12);
    try {
      // Made beside the claim, never with folders above it: a parent moved meanwhile is not made again.
      await fs.mkdir(tmp);
      // Read in turn with the project's own writes, so a save never lands halfway through the copy, and only while the
      // opening it was asked in is still the open one.
      await s.exclusive(async () => {
        if (!current()) throw Object.assign(new Error('stale'), { code: 'STALE_OPENING' });
        // Asked again once the writes queued ahead of the copy have run: one of them may have failed, or the AI started.
        const unsaved = this.duplicateBlocked(s);
        if (unsaved) throw Object.assign(new Error(unsaved), { code: 'UNSAVED' });
        // The copy is the project itself, brief and to-do list and all, with its sources' settings as the project holds them, and as
        // the folder holds them too, so they match the collections copied beside them. A fresh site leaves out the
        // brief and to-do list, and rewrites the documents its client's details were in.
        const sources = await this.peers.sources.sourcesCopyProblem(s);
        if (sources) throw Object.assign(new Error(sources), { code: 'SOURCES' });
        // Before the manifest says whose it is: a folder put in its place from here on is told once the files are copied.
        const folder = await folderStamps(s.dir);
        // Never another project put in its folder (#6368), which a project open read-only here can't tell from its own.
        const id = s.state.manifest.projectId;
        const own = projectDisplayName(s.state);
        const other = await otherProjectIn(s.dir, id);
        if (other) throw Object.assign(new Error(replacedInfo(other.name, own).reason), { code: 'REPLACED' });
        const freshSite = opts.mode === 'fresh';
        await copyProjectSource(s.dir, tmp, { keepPrivate: !freshSite });
        // Nor one put there as the files were copied (#6454), which would be offered under the new name as this one's
        // copy: told by the copy's project (one there only while it was made), the folder's own, and the folder itself
        // (an older copy of this project under its ID, or one moved in and out again while the files were read). Both
        // projects are left as they are.
        for (const dir of [tmp, s.dir]) {
          const put = await otherProjectIn(dir, id);
          if (put) throw Object.assign(new Error(replacedDuplicateMessage(put.name, own)), { code: 'REPLACED' });
        }
        if (!folder || (await foldersMoved(folder)) || !(await namesProject(tmp, id)) || !(await copiedAsHeld(tmp, s.dir)))
          throw Object.assign(new Error(DUPLICATE_FOLDER_REPLACED), { code: 'REPLACED' });
        copiedPin = lockPins(s.state);
        await writeExportedSources(tmp, s.state, { keep: true });
        let kept = s.state;
        if (freshSite) {
          // Started over from the documents the copy holds, which a project open read-only here may hold newer than
          // it shows: nothing of the first client's in them is left behind.
          // The addresses an export delivered go unread: they are the first site's, whatever state their file is in.
          await fs.rm(join(tmp, PUBLISHED_FILE), { force: true });
          const staged = await readState(tmp);
          const fresh = structuredClone(staged);
          const problem = startFreshSite(fresh, name);
          if (problem) throw Object.assign(new Error(problem), { code: 'FRESH' });
          await writeChangedDocs(tmp, staged, fresh);
          kept = fresh;
        }
        siteName = kept.site.name;
        // Not the files kept only for the original's undo and saved versions, which the copy doesn't take (#1378): by
        // everything the copy holds, its sources' settings and converters too.
        await leaveOutRetiredAssets(tmp, kept);
      });
      const manifestPath = join(tmp, MANIFEST_FILE);
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      manifest.projectId = projectId;
      manifest.name = siteName;
      manifest.workingCopyName = name;
      // Whether the writer's Publish updates the live site (#3069) was the first client's choice: a fresh site's host,
      // once one is connected, publishes from the writer only when its author turns that on.
      if (opts.mode === 'fresh') delete manifest.publishPostsLive;
      manifest.createdAt = new Date().toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      await replaceEmptyFolder(tmp, dest, () => {
        if (process.platform === 'win32') claimed = false;
      });
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      // Only while it is still the empty folder claimed above.
      if (claimed) await fs.rmdir(dest).catch(() => undefined);
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'STALE_OPENING') return stale;
      if (err.code === 'UNSAVED' || err.code === 'REPLACED') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'FRESH') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'ENOENT' && !existsSync(opts.parentDir))
        return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (err.code === 'EEXIST') return taken;
      if (err.code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'form', message: `The project could not be copied: ${err.message}` };
    }
    const dir = canonicalDir(dest);
    // The copy is trusted only as the original is: setup files changed since it was trusted are asked about when the
    // copy is opened. Being trusted, and listed, are conveniences: the copy is made either way.
    await configHash(dir)
      .then(async (hash) => {
        if (await isTrusted(s.dir, hash)) await trust(dir, hash);
      })
      .catch(() => undefined);
    // With the release of its theme the copy uses, as the original did, for while the copy's folder can't be read.
    await addRecent(dir, name, projectId, undefined, copiedPin).catch(() => undefined);
    return { ok: true, dir, name };
  }
}
