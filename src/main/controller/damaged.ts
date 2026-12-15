/**
 * Projects that could not be opened because their files are damaged or missing: what is said of them, and restoring
 * one from a saved version. Only a folder and a version offered here can be restored.
 */
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { RepairProjectResult, RepairVersion } from '@shared/api';
import { LOCAL_DIR, ProjectSession } from '../project/session';
import { DOC_DIR, MANIFEST_FILE, type DamagedFile } from '../project/documents';
import { repairVersions, restoreForRepair } from '../project/repair';
import { safeJoin } from '../project/fsutil';
import { canonicalDir } from '../../runtime/policy';
import { loadSettings } from '../settings';
import { trace } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import type { OpenResult } from './support';
import { INSTANCE_ID } from './opening-shared';

export class DamagedProjects {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** What a damaged project's Show in folder may reveal (#2151), each with the project folder it must still lead into. */
  damagedReveals = new Map<string, string>();
  /**
   * The projects a damaged reply offered saved versions to restore from (#3837), by folder: the versions offered and the
   * file that stopped it opening, none for documents that are inconsistent (#6377). Only those folders, and those
   * versions, can be restored.
   */
  private repairable = new Map<string, { versions: Set<string>; file?: string }>();

  /**
   * The answer for folder `dir` with no manifest (#6370): a damaged project when it holds saved versions that can be
   * read, offered to restore from; null for anything else (a file, an ordinary folder, a project whose versions are gone
   * or can't be read), which is answered as before. Only read, and nothing is offered once `signal` has called it off.
   */
  async lostManifest(dir: string, signal: AbortSignal): Promise<OpenResult | null> {
    const folder = await fs.stat(dir).then(
      (s) => s.isDirectory(),
      () => false
    );
    if (!folder || signal.aborted) return null;
    const real = canonicalDir(dir);
    // Only a project's own folder is looked at further: its documents folder there, and a list of saved versions of
    // its own, a file in folders of its own (never reached through a link, nor a pipe), not a copy kept elsewhere.
    const is = (rel: string, kind: 'dir' | 'file') =>
      fs.lstat(join(real, rel)).then(
        (st) => (kind === 'dir' ? st.isDirectory() : st.isFile()),
        () => false
      );
    const own =
      (await is(DOC_DIR, 'dir')) &&
      (await is(LOCAL_DIR, 'dir')) &&
      (await is(`${LOCAL_DIR}/versions`, 'dir')) &&
      (await is(`${LOCAL_DIR}/versions/versions.json`, 'file'));
    if (!own || signal.aborted) return null;
    const versions = await repairVersions(real).catch(() => []);
    if (!versions.length || signal.aborted) return null;
    const missing = `${MANIFEST_FILE} is missing from this project’s folder`;
    return this.damagedProject(
      real,
      { file: MANIFEST_FILE, reason: `${missing}, so it can’t be opened as it is.` },
      `${missing} in "${real}", so the project was not opened. The folder was not changed.`,
      versions
    );
  }

  /**
   * A project one of whose files could not be read, or whose documents are inconsistent (#6377, no `file`): `message`,
   * and what the author can do about it (DamagedProject).
   */
  async damagedProject(
    dir: string,
    damaged: Omit<DamagedFile, 'file'> & { file?: string },
    message: string,
    read?: RepairVersion[]
  ): Promise<OpenResult> {
    // The file is revealed where it is the project's own; one that is missing, a link leading out, or none shows the manifest.
    let reveal = join(dir, MANIFEST_FILE);
    try {
      const file = damaged.file === undefined ? null : safeJoin(dir, damaged.file);
      if (file && existsSync(file)) reveal = file;
    } catch {
      /* The manifest stands for the folder. */
    }
    this.damagedReveals.set(reveal, canonicalDir(dir));
    const recents = await loadSettings().then(
      (s) => s.recents,
      () => []
    );
    // The entry as it is listed: by this folder, or by a link that leads to it.
    const listed = recents.find((r) => r.dir === dir) ?? recents.find((r) => existsSync(r.dir) && canonicalDir(r.dir) === dir);
    // The saved versions it could be restored from (#3837), read from its own folder with no session (or already read).
    const versions = read ?? (await repairVersions(dir).catch(() => []));
    if (versions.length) this.repairable.set(dir, { versions: new Set(versions.map((v) => v.id)), file: damaged.file });
    else this.repairable.delete(dir);
    return { ok: false, message, damaged: { dir, reason: damaged.reason, reveal, ...(listed ? { recent: listed.dir } : {}), versions } };
  }

  /**
   * Restore a project that would not open from one of its saved versions (#3837), holding its lock while the files
   * change: only a folder a damaged reply offered versions for, and one of those versions, never one another app
   * holds. Open here (its own file damaged underneath it, or open read-only), it is closed first, what is being typed
   * in it saved, as it would be to reopen it. A preview started for it when it was pointed at is stopped first. Nothing
   * is opened: the window opens it as it opens any project, and is told where its own files were kept once it has.
   */
  async repairDamaged(dir: unknown, version: unknown): Promise<RepairProjectResult> {
    const offer = typeof dir === 'string' ? this.repairable.get(dir) : undefined;
    if (typeof dir !== 'string' || typeof version !== 'string' || !offer?.versions.has(version))
      return { ok: false, message: 'This project can’t be restored from here. Open it again, then choose a version.' };
    const closed = !!this.context.session && canonicalDir(this.context.session.dir) === dir;
    if (closed) {
      if (!(await this.peers.lifecycle.mayLeave()))
        return { ok: false, message: 'Nothing was restored: the project stays open while a change in it can’t be saved.' };
      await this.peers.lifecycle.close();
    }
    trace('open', `restoring ${dir} from saved version ${version}`);
    const warm = this.peers.earlyStarts.warmed;
    if (warm?.dir === dir) {
      this.peers.earlyStarts.warmed = null;
      await this.peers.earlyStarts.endWarm(warm);
    }
    await this.peers.earlyStarts.leasings.get(dir);
    await this.peers.earlyStarts.earlyExits.get(dir);
    let r: Awaited<ReturnType<typeof ProjectSession.whileLocked<RepairProjectResult>>>;
    try {
      r = await ProjectSession.whileLocked(dir, INSTANCE_ID, () => restoreForRepair(dir, version, offer.file));
    } catch (e) {
      return { ok: false, message: `The saved version could not be restored: ${(e as Error).message}` };
    }
    if ('locked' in r) return { ok: false, message: `${r.locked.message} Close it there, then restore it. Nothing was changed.` };
    trace(
      'open',
      r.done.ok ? `restored “${r.done.name}”, the project's own files kept in ${r.done.archive}` : `not restored: ${r.done.message}`
    );
    if (r.done.ok) {
      this.repairable.delete(dir);
      if (closed) return { ...r.done, closed };
    }
    return r.done;
  }
}
