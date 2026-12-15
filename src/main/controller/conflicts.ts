/**
 * The open project's save conflicts, cloud copies, saved copies and unfinished saves: comparing them, and settling
 * each as the author chooses.
 */
import type { ConflictChoice, FileText, RetrySaveResult, UnfinishedSaveFate, SavedCopy } from '@shared/api';
import type { ProjectSession } from '../project/session';
import { loadSettings } from '../settings';
import type { ControllerContext, Coordinators } from './context';

export class SaveConflicts {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** Both versions of a file in conflict, for the author to compare before choosing. */
  async compareConflict(
    path: string
  ): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.compareConflict(path);
  }

  /** A cloud drive's conflict copy and its original, for the author to compare before choosing (#3836). */
  async compareCloudCopy(path: unknown): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    if (typeof path !== 'string') return { ok: false, message: 'That copy is no longer listed.' };
    return s.compareCloudCopy(path);
  }

  /** Keep the original or a cloud drive's conflict copy of it, in the opening of the project it was chosen in (#3836). */
  async resolveCloudCopy(
    path: unknown,
    choice: unknown,
    opts?: { expect?: unknown; opening?: unknown }
  ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // Settled only in the opening of the project it was chosen in, never another opened at the same folder since.
    if (this.peers.lifecycle.closing || typeof opts?.opening !== 'string' || opts.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed before this could be settled.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish first.' };
    // Only an exact choice is acted on: a missing or mistyped one must never change a file.
    if (typeof path !== 'string' || (choice !== 'original' && choice !== 'copy'))
      return { ok: false, message: 'Choose which version to keep.' };
    const expect = opts?.expect;
    if (expect !== undefined && (typeof expect !== 'string' || !/^[0-9a-f]{64}$/.test(expect)))
      return { ok: false, message: 'Choose which version to keep.' };
    return s.resolveCloudCopy(path, choice, expect);
  }

  /** What a saved copy of a conflict version holds. */
  async readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.readSavedCopy(id);
  }

  /** Take a saved copy off the list; its file stays in the recovery folder. */
  async dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.dismissSavedCopy(id);
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /** Put a saved copy taken off the list back on it (Undo). */
  async restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.restoreSavedCopy(id);
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /**
   * Retry, in Project health, of a save that did not finish (#3840), for the project `opening` names, never another
   * opened since: finished as reopening the project would, and saving goes on (ProjectSession.retrySave).
   */
  async retrySave(opening: unknown): Promise<RetrySaveResult> {
    const s = this.context.session;
    if (!s || this.peers.lifecycle.closing || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    // An AI request still running ends first: what becomes of its changes is its own rollback's to decide.
    if (this.context.aiBusy())
      return { ok: false, message: 'The AI is still working. Wait for it to finish, or stop it, then choose Retry.' };
    return s.retrySave();
  }

  /**
   * What becomes of a save that stopped with its journal on disk if the author leaves the project `opening` names without
   * it, and with `discard`, let go of it when nothing of it reached the files (#6489; ProjectSession.unfinishedSave).
   */
  async unfinishedSave(opening: unknown, revision: unknown, discard: unknown): Promise<UnfinishedSaveFate> {
    const s = this.context.session;
    if (!s || this.peers.lifecycle.closing || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision)) return { ok: true, fate: 'none' };
    return s.unfinishedSave(revision, discard === true);
  }

  /**
   * The author has checked the files a save set aside part way may have left out of step (#6425), in the project
   * `opening` names, never another opened since (ProjectSession.settlePartialSave).
   */
  async settlePartialSave(opening: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || this.peers.lifecycle.closing || typeof opening !== 'string' || opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    const r = await s.settlePartialSave();
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /** Read the project documents from disk now, as the file watcher does (an edit was refused because its file changed). */
  async reloadFromDisk(): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // As the watcher does: the AI's changes are on their way, and its request reads the files when it ends.
    if (this.context.aiBusy()) return { ok: false, message: 'Busy' };
    return s.reloadFromDisk();
  }

  /**
   * Settle a file conflict: keep the version changed outside the app, restore SiteOrigin Studio's version, (a design's
   * own file) convert the edited file into a code component, which needs Developer mode as all code does, (a code
   * component's file deleted outside the app) remove the component with its placements, or (a project document) use
   * the two versions merged difference by difference (#4624). `changed`: refused because the file on disk is no longer
   * the one compared.
   */
  async resolveConflict(
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: unknown; opening?: unknown; content?: unknown }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][]; changed?: true }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // Which versions settling it kept under Saved copies, so the dialog says only what is there.
    const listed = new Set(s.savedCopies.map((c) => c.id));
    const r = await this.resolveConflictIn(s, path, choice, opts);
    return r.ok ? { ...r, saved: s.savedCopies.filter((c) => !listed.has(c.id) && c.path === path).map((c) => c.side) } : r;
  }

  private async resolveConflictIn(
    s: ProjectSession,
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: unknown; opening?: unknown; content?: unknown }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; changed?: true }> {
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish first.' };
    // Only an exact choice is acted on: a missing or mistyped one must never overwrite a file.
    if (
      typeof path !== 'string' ||
      (choice !== 'keep' && choice !== 'restore' && choice !== 'convert' && choice !== 'remove' && choice !== 'merge')
    )
      return { ok: false, message: 'Choose which version to keep.' };
    // A removal is made in the opening of the project it was asked in, never another one opened at the same folder since.
    if (choice === 'remove' && opts?.opening !== undefined && opts.opening !== this.peers.lifecycle.workspaceKey)
      return { ok: false, message: 'The project was closed before this could be settled.' };
    if (choice === 'merge') {
      // Written in the opening it was merged in, over exactly the bytes compared, and never without a file to write.
      if (typeof opts?.opening !== 'string' || opts.opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
        return { ok: false, message: 'The project was closed before this could be settled.' };
      if (typeof opts.expect !== 'string' || !/^[0-9a-f]{64}$/.test(opts.expect) || typeof opts.content !== 'string')
        return { ok: false, message: 'Choose which version of each difference to keep.' };
      return s.resolveConflict(path, 'merge', { expect: opts.expect, content: opts.content });
    }
    if (choice !== 'convert') return s.resolveConflict(path, choice);
    const expect = opts?.expect;
    if (expect !== undefined && (typeof expect !== 'string' || !/^[0-9a-f]{64}$/.test(expect)))
      return { ok: false, message: 'Choose which version to keep.' };
    // Made in the opening of the project it was asked in, never another one opened at the same folder since.
    const closed = { ok: false, message: 'The project was closed before this could be settled.' };
    if (opts?.opening !== undefined && opts.opening !== this.peers.lifecycle.workspaceKey) return closed;
    const codeAllowed = (await loadSettings()).settings.developerMode === true;
    if (
      this.context.session !== s ||
      this.peers.lifecycle.closing ||
      (opts?.opening !== undefined && opts.opening !== this.peers.lifecycle.workspaceKey)
    )
      return closed;
    return s.resolveConflict(path, 'convert', { expect, codeAllowed });
  }
}
