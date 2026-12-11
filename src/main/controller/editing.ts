/**
 * Changes to the open project, moved out of the Controller (#3716): the editor's edits and those saved while the AI
 * asks, undo and history, an AI turn's review, saved versions, storage, and copying and pasting components.
 */
import { app } from 'electron';
import type {
  AiTurnCaptures,
  AiTurnChanges,
  AiTurnReview,
  SavedInsertPlace,
  SavedInsertResult,
  RestoreVersionItemResult,
  RestoreReviewed,
  RestoreVersionResult,
  StorageInfo,
  VersionDiff,
  VersionItemTarget,
  VersionReview,
  ComponentCopy,
  HistoryExpectation,
  ThemeOrigin
} from '@shared/api';
import type { ApplyResult, EditBatch, EditOperation, ToolError } from '@shared/ops';
import type { AdoptVariationResult, VariationReview, VariationSelection, VariationStamp } from '@shared/variation-adopt';
import type { ProjectState } from '@shared/types';
import { componentCopy, type ComponentCapture } from '../app-clipboard';
import { findSiteTheme, findTheme } from '@catalogue/index';
import { heldSummary } from '@shared/held';
import { ProjectSession, operationsRefusal } from '../project/session';
import type { CommitOptions } from '../project/session-types';
import { written } from '../project/save-error';
import type { AuthorSave } from '@agent/orchestrator';
import { loadSettings } from '../settings';
import { newId } from '@shared/ids';
import { decodeComponentPackage } from '@shared/component-package';
import { collectionsRead } from '@engine/component-package';
import { themeCopyHere, themeCopyRefusal } from '@shared/component-lineage';
import { definitionRole } from '@engine/insert-role';
import { samplesWanted } from '@engine/theme-content';
import { definitionHash } from '@shared/definition-hash';
import { packComponent } from '../project/component-package';
import { isShopifyOp } from '@shared/shopify-setup';
import { isViewAsRole, type ViewAsRole } from '@shared/view-as';
import { viewAsGuard } from './view-as-guard';
import { timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { STALE_PASTE, type LandingFailure } from './support';

/** An edit batch as the editor window sent it: anything without a list of operations is refused before it is read. */
const editBatch = (batch: unknown): batch is EditBatch =>
  !!batch && typeof batch === 'object' && Array.isArray((batch as { operations?: unknown }).operations);

const badBatch = (session: ProjectSession | null): ApplyResult => ({
  ok: false,
  revision: session?.revision ?? 0,
  error: { code: 'INVALID_ARGUMENT', message: 'That change could not be read, so nothing was saved.', recoverable: false }
});

/** An edit made in an opening the request does not name as text: never applied to the open project. */
const otherOpening = (session: ProjectSession | null): ApplyResult => ({
  ok: false,
  revision: session?.revision ?? 0,
  error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false }
});

/** A press that waited behind another (#4058) for an opening no longer open: History moved on, and it is dropped. */
const historyElsewhere = (session: ProjectSession | null): ApplyResult => ({
  ok: false,
  revision: session?.revision ?? 0,
  error: { code: 'STALE_REVISION', message: 'Nothing was changed: the project was closed since that was pressed.', recoverable: true }
});

/**
 * An edit's options as the editor window sent them: a label or coalescing key that is not text is dropped. An opening
 * that is not text names no opening, so the options are refused (null) rather than the opening dropped and the edit
 * taken as the open project's, or matched against no opening while one closes.
 */
function editOptions(opts: unknown): EditOptions | null {
  const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
  if (o.opening !== undefined && typeof o.opening !== 'string') return null;
  // A role the edit is held to that is not one: refused, never taken as an edit held to none. A preview is named only
  // with its role.
  if (o.viewAs !== undefined && !isViewAsRole(o.viewAs)) return null;
  if (o.preview !== undefined && (typeof o.preview !== 'string' || o.viewAs === undefined)) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  // Keys that are not all text are no steps: the session refuses a batch whose steps do not match its operations.
  const steps =
    o.steps === undefined
      ? undefined
      : Array.isArray(o.steps) && Array.from(o.steps as unknown[], (k) => typeof k === 'string').every(Boolean)
        ? (o.steps as string[])
        : [];
  return {
    label: text(o.label),
    coalesceKey: text(o.coalesceKey),
    ...(steps ? { steps } : {}),
    opening: o.opening,
    ...(o.viewAs !== undefined ? { viewAs: o.viewAs } : {}),
    ...(typeof o.preview === 'string' ? { preview: o.preview } : {})
  };
}

type EditOptions = {
  label?: string;
  coalesceKey?: string;
  steps?: string[];
  opening?: string;
  viewAs?: ViewAsRole;
  preview?: string;
  /**
   * The main process's own say over its edit (a record import called off, #5394), asked as the session checks the
   * change and again as its journal is about to take its place. Never one the editor window sends: editOptions drops it.
   */
  guard?: CommitOptions['guard'];
};

/** The label a batch carries, when it is text. */
const batchLabel = (batch: EditBatch): string | undefined => (typeof batch.label === 'string' ? batch.label : undefined);

/** Edits to the open project, its history and its saved versions. */
export class EditingCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  apply(batch: unknown, opts: EditOptions = {}): Promise<ApplyResult> {
    if (!editBatch(batch)) return Promise.resolve(badBatch(this.context.session));
    const options = editOptions(opts);
    if (!options) return Promise.resolve(otherOpening(this.context.session));
    // The editor window may send no options at all (null): a guard is only ever a main-process caller's.
    const guard = (opts as EditOptions | null)?.guard;
    const checked = typeof guard === 'function' ? { ...options, guard } : options;
    // An edit's whole time in the main process, from the editor's request to its answer (src/shared/perf.ts).
    return timed(
      'controller.apply',
      () => this.applyNow(batch, checked),
      (r) => ({
        operations: Array.isArray(batch?.operations) ? batch.operations.length : 0,
        ok: r?.ok ?? false,
        revision: r?.revision ?? null
      })
    )();
  }

  private async applyNow(batch: EditBatch, opts: EditOptions): Promise<ApplyResult> {
    const session = this.context.session;
    if (!session)
      return { ok: false, revision: 0, error: { code: 'INVALID_ARGUMENT', message: 'No project is open.', recoverable: false } };
    // Made in an opening of a project that has since started closing, closed or been switched away from (even
    // one reopened at the same folder): never applied to this one.
    if (opts.opening !== undefined && opts.opening !== this.peers.lifecycle.workspaceKey)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false }
      };
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.context.aiBusy())
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'The AI is making changes. Stop it before editing.', recoverable: true }
      };
    // Code, and copies that would make new code, need Developer mode: the session checks the batch as it applies it.
    const codeAllowed = (await loadSettings()).settings.developerMode;
    // A source's settings are saved only once they have been tested against what the source has (saveSource).
    if (batch.operations.some((o) => (o as { type?: unknown })?.type === 'source.upsert'))
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'INVALID_ARGUMENT',
          message: 'A source’s settings are saved from Connect external source, which tests them first.',
          recoverable: true
        }
      };
    // So is the site's Shopify connection, and a product or collection chosen again from its store (#3218).
    if (batch.operations.some((o) => !!o && typeof o === 'object' && isShopifyOp(o as EditOperation)))
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'INVALID_ARGUMENT',
          message: 'The site’s Shopify connection is changed in Site settings > Shopify, which tests the store first.',
          recoverable: true
        }
      };
    const save = async (b: EditBatch, guard?: CommitOptions['guard']): Promise<ApplyResult> => {
      // An edit belongs to the project it was made in: one closing, closed or switched meanwhile never receives it.
      if (this.context.session !== session || this.peers.lifecycle.closing)
        return {
          ok: false,
          revision: session.revision,
          error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false }
        };
      // Asked again for an edit that waited its turn to add sample pictures, during which the AI may have started.
      if (this.context.aiBusy())
        return {
          ok: false,
          revision: session.revision,
          error: { code: 'BUSY', message: 'The AI is making changes. Stop it before editing.', recoverable: true }
        };
      // Held to the role the author views the editor as (#5206), first: the batch as it is saved, samples included.
      const viewing = viewAsGuard(session, b.operations, opts.viewAs);
      const held: CommitOptions['guard'] | undefined = viewing && guard ? (next) => viewing(next) ?? guard(next) : (viewing ?? guard);
      return written(
        session,
        session.apply(b, {
          label: opts.label ?? batchLabel(batch) ?? 'Edit',
          coalesceKey: opts.coalesceKey,
          ...(opts.steps ? { steps: opts.steps } : {}),
          source: 'user',
          codeAllowed,
          // A copy editor's edit credits no author it was not given, as a live session guest's does (#4327), and is one
          // History step, as a guest's is. Its steps say which preview made them (HistoryEntry.preview).
          ...(opts.viewAs === 'copy-editor' ? { guest: true, steps: undefined } : {}),
          ...(opts.preview ? { preview: opts.preview } : {}),
          ...(held ? { guard: held } : {})
        })
      );
    };
    // The edit's own guard, asked with any the save adds.
    const own = opts.guard;
    const saveHeld = (b: EditBatch, guard?: CommitOptions['guard']) =>
      save(b, own && guard ? (next) => guard(next) ?? own(next) : (guard ?? own));
    // A frame from Figma placing the pictures it brought adds their records in the same change (#5383), as a page layout
    // or pattern showing sample pictures the library lacks adds them (#4055). A batch saved as steps keeps one operation
    // to a step, and adds none.
    if (!opts.steps && this.peers.library.figmaImagesWanted(session, batch.operations))
      return this.peers.library.saveWithFigmaImages(session, batch, saveHeld);
    return !opts.steps && samplesWanted(session.state, batch.operations).length
      ? this.peers.library.saveWithSamples(session, batch, saveHeld)
      : saveHeld(batch);
  }

  /**
   * Whether the project open as `opening`, still at `revision`, would switch to theme `themeId` in place (#4992): the
   * switch checked in its turn as the editor's own would be saved (the code check, the site's problems), without saving
   * anything. Site styles' theme picker offers Switch theme only for a theme this answers ok for.
   */
  async checkThemeSwitch(themeId: unknown, opening: unknown, revision: unknown): Promise<ApplyResult> {
    const session = this.context.session;
    if (typeof themeId !== 'string' || typeof opening !== 'string' || typeof revision !== 'number') return badBatch(session);
    if (!session || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
      return {
        ok: false,
        revision: session?.revision ?? 0,
        error: { code: 'CANCELLED', message: 'That project is no longer open.', recoverable: false }
      };
    if (this.context.aiBusy())
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'The AI is making changes. Stop it before switching themes.', recoverable: true }
      };
    const codeAllowed = (await loadSettings()).settings.developerMode;
    // Asked again once the settings are read, as a switch is: the project may have closed or the AI started meanwhile.
    if (this.context.session !== session || this.peers.lifecycle.closing)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CANCELLED', message: 'That project is no longer open.', recoverable: false }
      };
    if (this.context.aiBusy())
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'The AI is making changes. Stop it before switching themes.', recoverable: true }
      };
    return session.apply(
      { operations: [{ type: 'theme.apply', themeId }], expectedRevision: revision },
      { label: 'Check theme switch', source: 'user', codeAllowed, checkOnly: true }
    );
  }

  /**
   * Save the author's held edit while AI request `runId` waits for their answer, without stopping it (#1281): see
   * ProjectSession.apply's `asking`. Admitted before anything is awaited, so an answer given after this waits for the
   * save, and the request hears what it changed with the answer; one given before it refuses the save.
   */
  async saveWhileAsking(
    batch: unknown,
    opts: { runId?: unknown; base?: unknown; label?: string; opening?: string } = {}
  ): Promise<ApplyResult> {
    if (!editBatch(batch)) return badBatch(this.context.session);
    const checked = editOptions(opts);
    if (!checked) return otherOpening(this.context.session);
    opts = { ...checked, runId: (opts as { runId?: unknown } | null)?.runId, base: (opts as { base?: unknown } | null)?.base };
    const session = this.context.session;
    if (!session)
      return { ok: false, revision: 0, error: { code: 'INVALID_ARGUMENT', message: 'No project is open.', recoverable: false } };
    const closed: ApplyResult = {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false }
    };
    if (opts.opening !== undefined && opts.opening !== this.peers.lifecycle.workspaceKey) return closed;
    const { runId, base } = opts;
    if (typeof runId !== 'string' || !Array.isArray(base) || !Array.isArray(batch?.operations))
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'INVALID_ARGUMENT',
          message: 'A held edit is saved with the request it waits on and what its fields held.',
          recoverable: false
        }
      };
    // One the session will refuse is refused before it is admitted, so an answer given meanwhile never waits for it:
    // operations it can't read, or a field's earlier value missing for one of them (heldRefusal).
    const refused: ToolError | null =
      operationsRefusal(batch.operations) ??
      (base.length === batch.operations.length
        ? null
        : { code: 'INVALID_ARGUMENT', message: 'Only a typed edit can be saved while the AI waits for your answer.', recoverable: false });
    if (refused) return { ok: false, revision: session.revision, error: refused };
    const admitted = this.context.admitSave(runId);
    if (!admitted)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'The AI is no longer waiting for your answer.', recoverable: true }
      };
    let saved: AuthorSave | null = null;
    try {
      const codeAllowed = (await loadSettings()).settings.developerMode;
      if (this.context.session !== session || this.peers.lifecycle.closing) return closed;
      const label = opts.label || (batchLabel(batch) ?? 'Edit');
      const before = session.state;
      const r = await written(
        session,
        session.apply({ operations: batch.operations }, { label, source: 'user', codeAllowed, asking: { runId, base } })
      );
      // Saved, or its documents in place with only the rest of the save left: the request hears of the edit either way.
      const landed = r.ok || (r.error?.code === 'SAVE_FAILED' && (r.error.details as { save?: unknown } | undefined)?.save === 'landed');
      if (landed)
        saved = { summary: heldSummary(before, batch.operations, label), operations: batch.operations, before, after: session.state };
      return r;
    } finally {
      admitted.done(saved);
    }
  }

  /**
   * Undo one history entry for the notification that offered it. `key` is the opening of the project the change was
   * made in (from its snapshot): an Undo left over from a project that has since closed never reaches another one.
   */
  /**
   * Undo the latest History step (see ProjectSession.undo). A live-session guest's step is taken back only as the
   * author confirmed it (`confirmed`, in the opening `confirmed.workspaceKey`), and the guest is told (#2192).
   * `expected`: a press that waited behind another (#4058), taken only while History is as the editor showed it.
   */
  undo(
    confirmed?: { workspaceKey: string; entryId: string; revision: number },
    expected?: HistoryExpectation
  ): Promise<ApplyResult> | undefined {
    const session = this.context.session;
    if (!session) return expected ? Promise.resolve(historyElsewhere(null)) : undefined;
    if (confirmed && this.peers.lifecycle.workspaceKey !== confirmed.workspaceKey)
      return Promise.resolve({
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false }
      });
    if (expected && this.peers.lifecycle.workspaceKey !== expected.workspaceKey) return Promise.resolve(historyElsewhere(session));
    const guard = expected && { revision: expected.revision, entryId: expected.entryId, count: expected.count };
    return session.undo(
      confirmed && { entryId: confirmed.entryId, revision: confirmed.revision },
      (entry) => {
        // Named for the guest without the name History adds for the host: it is their own change.
        const suffix = ` (${entry.guestName})`;
        const label = entry.label.endsWith(suffix) ? entry.label.slice(0, -suffix.length) : entry.label;
        if (entry.guestGrant && this.context.session === session) this.context.live.historyUndone(entry.guestGrant, label);
      },
      guard
    );
  }

  /** Redo the next History step (see ProjectSession.redo). `expected` as for undo. */
  redo(expected?: HistoryExpectation): Promise<ApplyResult> | undefined {
    const session = this.context.session;
    if (!session) return expected ? Promise.resolve(historyElsewhere(null)) : undefined;
    if (expected && this.peers.lifecycle.workspaceKey !== expected.workspaceKey) return Promise.resolve(historyElsewhere(session));
    return session.redo(expected && { revision: expected.revision, entryId: expected.entryId, count: expected.count });
  }

  undoEntry(entryId: string, key: string): Promise<ApplyResult> {
    if (!this.context.session || !key || this.peers.lifecycle.workspaceKey !== key)
      return Promise.resolve({
        ok: false,
        revision: this.context.session?.revision ?? 0,
        error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false }
      });
    // A request still running holds History, even once its changes are kept while it captures a review edition (#1984).
    if (this.context.aiBusy())
      return Promise.resolve({
        ok: false,
        revision: this.context.session.revision,
        error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true }
      });
    return this.context.session.undoEntry(entryId);
  }

  /** What an AI turn's History step changed and what came after it (see ProjectSession.reviewAiEntry), in the opening `key`. */
  async reviewAiTurn(entryId: string, key: string, items?: string[]): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.reviewAiEntry(entryId, items);
  }

  /** AI turn `entryId`'s changes, one row each (see ProjectSession.aiTurnChanges), in the opening `key` only (#4549). */
  async aiTurnChanges(entryId: string, key: string): Promise<AiTurnChanges> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { state: 'unavailable', message: 'That project is no longer open.' };
    return s.aiTurnChanges(entryId);
  }

  /** Keep AI turn `entryId`'s changes `items`, or all of them (null), as ProjectSession.keepAiItems does, in the opening `key` only (#4549). */
  async keepAiTurnChanges(
    entryId: string,
    items: string[] | null,
    key: string,
    history?: string
  ): Promise<{ ok: boolean; message?: string }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    // A request still running holds History, even once its changes are kept while it captures a review edition (#1984).
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.keepAiItems(entryId, items, history);
  }

  /**
   * The pictures of the components AI turn `entryId` changed, before and after it (#3466), in the opening `key` only.
   * Asking starts none: they are taken as the turn is kept.
   */
  async aiTurnCaptures(entryId: string, key: string): Promise<AiTurnCaptures> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { state: 'unavailable', message: 'That project is no longer open.' };
    const turn = s.aiTurnComponents(entryId);
    if (!turn) return { state: 'gone' };
    const captures = await this.context.turnCaptures.read(s.dir, key, turn);
    if (this.peers.lifecycle.openedAs(key) !== s) return { state: 'unavailable', message: 'That project is no longer open.' };
    return { state: 'found', entryId: turn.entryId, runId: turn.runId, captures };
  }

  /** Take an AI turn back on its own as reviewed (see ProjectSession.revertAiEntry), in the opening `key` only. */
  revertAiTurn(entryId: string, expected: { revision: number; history: string }, key: string, items?: string[]): Promise<ApplyResult> {
    if (!this.context.session || !key || this.peers.lifecycle.workspaceKey !== key)
      return Promise.resolve({
        ok: false,
        revision: this.context.session?.revision ?? 0,
        error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false }
      });
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.context.aiBusy())
      return Promise.resolve({
        ok: false,
        revision: this.context.session.revision,
        error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true }
      });
    return this.context.session.revertAiEntry(entryId, expected, items);
  }

  /**
   * Step History to the entry chosen in it (see ProjectSession.stepTo), as it was shown (`expected`). `key` is the
   * opening of the project History was shown for: a choice left over from a project that has since closed never
   * reaches another one.
   */
  stepHistory(
    entryId: string,
    direction: 'undo' | 'redo',
    expected: { revision?: number; count?: number },
    key: string
  ): Promise<ApplyResult> {
    if (!this.context.session || !key || this.peers.lifecycle.workspaceKey !== key)
      return Promise.resolve({
        ok: false,
        revision: this.context.session?.revision ?? 0,
        error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false }
      });
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.context.aiBusy())
      return Promise.resolve({
        ok: false,
        revision: this.context.session.revision,
        error: { code: 'BUSY', message: `Stop the AI before ${direction === 'undo' ? 'undoing' : 'redoing'}.`, recoverable: true }
      });
    return this.context.session.stepTo(entryId, direction, expected);
  }

  /** What the open project's media and undo history take on disk, and what freeing up space would do. */
  async storageInfo(key: string): Promise<StorageInfo | null> {
    const s = this.context.session;
    if (!s || !key || this.peers.lifecycle.workspaceKey !== key) return null;
    const info = await s.storageInfo();
    if (this.context.session !== s || this.peers.lifecycle.workspaceKey !== key) return null;
    return !info.blocked && this.context.aiBusy() ? { ...info, blocked: 'Wait for the AI to finish, then try again.' } : info;
  }

  /**
   * Free the space `plan` (from storageInfo) offered in the opening `key` of the project. Undo steps the plan named
   * are dropped for good, so only a plan the author confirmed is carried out, and only in the project it was made for.
   */
  async reclaimStorage(plan: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    const s = this.context.session;
    if (!s || !key || this.peers.lifecycle.workspaceKey !== key || this.peers.lifecycle.closing)
      return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.reclaimStorage(plan);
  }

  /**
   * Copy page content for the editor's Paste, in the opening `key` only (#240): a Copy pressed in one project never
   * reads another that opened meanwhile, which may be a duplicate holding the same page and element IDs.
   */
  copy(
    pageId: string,
    nodeId: string | readonly string[],
    expectedRevision: number,
    key: string
  ): Promise<{ ok: boolean; clipboardId?: string; message?: string }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return Promise.resolve({ ok: false, message: 'That project is no longer open.' });
    return s.copy(pageId, nodeId, expectedRevision);
  }

  /** The project open in the opening `key`, as the app's clipboard names it (shared/api HeldCopy), or null. */
  copiedFrom(key: string): { dir: string; projectId: string } | null {
    const s = this.peers.lifecycle.openedAs(key);
    return s ? { dir: s.dir, projectId: s.state.manifest.projectId } : null;
  }

  /** The local project open in the opening `opening`, for the copies of text typed in it and not saved yet
   *  (draft-copies.ts), or null: not a read-only one, which takes no typing. */
  draftCopyProject(opening: unknown): { dir: string; projectId: string } | null {
    const s = typeof opening === 'string' ? this.peers.lifecycle.openedAs(opening) : null;
    return s && !s.readOnly ? { dir: s.dir, projectId: s.state.manifest.projectId } : null;
  }

  /**
   * The component `definitionId` of the opening `key`, as the app's clipboard holds it (#3467; see componentCopy). One
   * of the project's own is captured as it is now, for a Paste into another project once this one has closed (#3475):
   * what can't travel is no refusal of the copy, which still pastes here, and is said by a Paste elsewhere.
   */
  async copyComponent(
    definitionId: string,
    key: string
  ): Promise<{ ok: true; copy: ComponentCopy; capture?: ComponentCapture } | { ok: false; message: string }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    const state = s.state;
    const r = componentCopy(state, s.dir, definitionId);
    // A theme's component, installed or not (#3473), travels as the theme's: nothing of it is captured.
    if (!r.ok || r.copy.theme || !Object.hasOwn(state.components, definitionId) || state.components[definitionId].owner !== 'project')
      return r;
    // Taken from the project as it was when Copy was pressed, which may close meanwhile: the copy is the author's still.
    const capture = await this.captureComponent(s.dir, state, definitionId);
    // One that can't travel still pastes in its own project; the editor is told why it goes no further.
    return { ok: true, copy: capture.ok ? r.copy : { ...r.copy, stays: capture.message }, capture };
  }

  /** The package of the component `definitionId` as `state` has it, read from the project in `dir` (#3475), or why not. */
  private async captureComponent(dir: string, state: ProjectState, definitionId: string): Promise<ComponentCapture> {
    try {
      const { text, links } = await packComponent(dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      // Held as an import reads a package file: what lands is what a file of it would land.
      const pkg = decodeComponentPackage(text);
      return { ok: true, pkg, links, collections: collectionsRead(state, pkg.definitions, pkg.rootId) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * Paste a copied component into the project open as `opening`, still at `revision` (#3475): another project than the
   * one it was copied in, which may have closed since. What was captured when it was copied is landed as a saved
   * component's package is (#3468): a component here that matches it is used, one that differs is kept beside it under
   * a numbered name, and nothing here is replaced. Its placement goes at `place`, by the role it had where it was
   * copied, in the same change, so one Undo takes it all back, or at `again.place` when it lands as the component
   * `again.definitionId` this project has: another placement of the one selected goes beside it, as Insert puts it.
   * Code it brings asks first, as an import does.
   */
  async pasteComponent(
    held: { copy: ComponentCopy; capture?: ComponentCapture },
    place: SavedInsertPlace,
    opening: string,
    revision: number,
    again?: { definitionId: string; place: SavedInsertPlace }
  ): Promise<SavedInsertResult & LandingFailure> {
    const s = this.peers.lifecycle.openedAs(opening);
    const closed = { ok: false, message: 'The project was closed before the component could be pasted.' };
    if (!s) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before pasting a component.' };
    const { copy, capture } = held;
    // Where it was copied, a paste places the component itself (the editor's own Paste), never a copy of it.
    if (copy.dir === s.dir && copy.projectId === s.state.manifest.projectId)
      return { ok: false, message: `${copy.label} was copied in this project. Paste it again to add another.` };
    if (copy.stays) return { ok: false, message: `Nothing was pasted. ${copy.label} can’t go into another project: ${copy.stays}` };
    if (copy.theme) return this.pasteThemeComponent(s, copy, copy.theme, place, revision);
    if (!capture)
      return { ok: false, message: `Nothing was pasted. ${copy.label} could not be copied for another project. Copy it again.` };
    if (!capture.ok) return { ok: false, message: `Nothing was pasted. ${copy.label} can’t go into another project: ${capture.message}` };
    // A design that lists a collection's entries needs that collection where it goes, which this project's own checks
    // then hold its query to: one this project doesn't have is said by the name it had where it was copied.
    const missing = capture.collections.filter((c) => !Object.hasOwn(s.state.collections, c.id));
    if (missing.length) {
      const names = missing.map((c) => `“${c.name}”`);
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
      return {
        ok: false,
        message: `Nothing was pasted. ${missing[0].by} shows the entries of ${list}, ${names.length === 1 ? 'a collection' : 'collections'} of the site it was copied from that this project doesn’t have.`
      };
    }
    const pkg = capture.pkg;
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? copy.label;
    const r = await this.peers.library.landPackage(s, pkg, {
      ask: true,
      closed,
      opening,
      revision,
      place: { ...place, role: copy.role },
      ...(again ? { again: { definitionId: again.definitionId, place: { ...again.place, role: copy.role } } } : {}),
      label: `Paste ${name}`,
      pasting: true
    });
    if (!r.ok || !capture.links) return r;
    // Said where it lands: the links it had to its own site's pages went nowhere here.
    const n = capture.links;
    return {
      ...r,
      notes: [
        `${n === 1 ? 'A link' : `${n} links`} to pages or documents of the site it was copied from ${n === 1 ? 'was' : 'were'} left out.`,
        ...(r.notes ?? [])
      ]
    };
  }

  /**
   * Paste a theme's component copied in another project (#3480) into `s`, which must use that theme: it places this
   * project's own version of it, the one installed here or, on first use, the version the theme here has, installed in
   * the same change, so it stays the theme's original and keeps receiving the theme's updates. Never a copy of the
   * definition it was copied with. Placed at `place`, worked out for this project's version of it, as Insert places one;
   * a note says when that version differs from the one copied. One this project has changed outside the theme is no
   * longer the theme's original, and is not placed.
   */
  private async pasteThemeComponent(
    s: ProjectSession,
    copy: ComponentCopy,
    theme: ThemeOrigin,
    place: SavedInsertPlace,
    revision: number
  ): Promise<SavedInsertResult & LandingFailure> {
    const state = s.state;
    const refusal = themeCopyRefusal(state, copy);
    if (refusal) return { ok: false, message: refusal };
    // The one this project has is placed, whatever the theme in this app has now; the theme's only on first use.
    const here = Object.hasOwn(state.components, copy.definitionId) ? state.components[copy.definitionId] : undefined;
    const lock = here && Object.hasOwn(state.themeLock.components, here.id) ? state.themeLock.components[here.id] : undefined;
    if (here && (!themeCopyHere(state, copy) || here.owner !== 'theme' || lock?.hash !== definitionHash(here)))
      return {
        ok: false,
        message: `Nothing was pasted. This project’s ${here.name} was changed outside the ${theme.packName} theme, so it is no longer the theme’s own ${copy.label}.`
      };
    // The site's own theme's from the release the project adopted (#5351), as placing it installs it.
    const pack = theme.packId === state.site.themeId ? findSiteTheme(state) : findTheme(theme.packId);
    const source = here ? undefined : pack?.components.find((c) => c.componentId === theme.componentId);
    const def = here ?? source;
    if (!def) return { ok: false, message: `Nothing was pasted. The ${theme.packName} theme in this app has no ${copy.label}.` };
    const nodeId = newId('n');
    const what = here ? { definitionId: here.id } : { componentId: theme.componentId };
    // An element going straight onto a page goes in a new section of its own, as Insert puts one (renderer insertOps).
    const role = here ? definitionRole(state, here.id) : def.insertAs === 'element' ? 'element' : 'section';
    const loose = role === 'element' && place.owner.kind === 'page' && !place.parentId;
    const sectionId = newId('n');
    const operations: EditOperation[] = loose
      ? [
          {
            type: 'node.insert',
            newNodeId: sectionId,
            owner: place.owner,
            parentId: null,
            index: place.index,
            componentId: 'layout.section'
          },
          { type: 'node.insert', newNodeId: nodeId, owner: place.owner, parentId: sectionId, slot: 'content', ...what }
        ]
      : [
          {
            type: 'node.insert',
            newNodeId: nodeId,
            owner: place.owner,
            parentId: place.parentId,
            ...(place.slot !== undefined ? { slot: place.slot } : {}),
            ...(place.index !== undefined ? { index: place.index } : {}),
            ...what
          }
        ];
    const r = await s.apply({ operations, expectedRevision: revision }, { label: `Paste ${def.name}`, source: 'user' });
    if (!r.ok) {
      if (r.error?.code === 'STALE_REVISION') return { ok: false, stale: true, message: STALE_PASTE };
      return {
        ok: false,
        message: `“${def.name}” was not pasted: ${(r.error?.message ?? 'it could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}`
      };
    }
    // The version placed is this project's; what differs from the one copied is said, as it may look different.
    const version = lock?.version ?? def.provenance?.packVersion ?? '';
    const versions =
      version && theme.version && version !== theme.version
        ? `, from ${theme.packName} ${version}. The copy was from ${theme.packName} ${theme.version}.`
        : ', which differs from the one copied.';
    const notes = definitionHash(def) === theme.hash ? [] : [`Placed this project’s version of ${def.name}${versions}`];
    return {
      ok: true,
      definitionId: def.id,
      name: def.name,
      nodeId,
      entryId: r.entryId,
      revision: r.revision,
      ...(notes.length ? { notes } : {})
    };
  }

  /**
   * Save the site as it is now as a named version (issue 260), in the opening `key` only, and only of the design the
   * editor showed as `designSeen` designs had been put on the site, when it says (#5438).
   */
  async saveVersion(
    name: string,
    key: string,
    designSeen?: number
  ): Promise<{ ok: boolean; message?: string; id?: string; missing?: string[] }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.saveVersion(name, designSeen);
  }

  /** What restoring saved version `id` would change in the opening `key`. */
  async reviewVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.reviewVersion(id);
  }

  /** File `path` of saved version `id`'s review in the opening `key`, now and as the version holds it (#4620). */
  async versionDiff(id: string, path: string, key: string): Promise<VersionDiff> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.versionDiff(id, path);
  }

  /** Drop the saved version diff reads of the opening `key` not yet under way (#4620). */
  cancelVersionDiffs(key: string): void {
    this.peers.lifecycle.openedAs(key)?.cancelVersionDiffs();
  }

  /** Restore saved version `id` as reviewed at `revision` with the `reviewed` files to put back, in the opening `key` only. */
  async restoreVersion(id: string, revision: number, reviewed: RestoreReviewed, key: string): Promise<RestoreVersionResult> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.restoreVersion(id, revision, reviewed);
  }

  /** Put back one page, entry or media file of saved version `id` as reviewed at `revision` (#4619), in the opening `key` only. */
  async restoreVersionItem(id: string, revision: number, target: VersionItemTarget, key: string): Promise<RestoreVersionItemResult> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.restoreVersionItem(id, revision, target);
  }

  /** What applying conversation `conversationId`'s design would change (#5177), in the opening `key` only. */
  async reviewVariation(conversationId: string, into: string, key: string): Promise<VariationReview> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.reviewVariation(conversationId, into);
  }

  /** Whether a reviewed variation's pick can be applied now, and what it would bring (#5177), in the opening `key` only. */
  async checkVariation(stamp: VariationStamp, selection: VariationSelection, title: string, key: string): Promise<AdoptVariationResult> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.checkVariation(stamp, selection, title);
  }

  /** Apply a reviewed variation's design, or what was picked of it (#5177), in the opening `key` only. */
  async adoptVariation(stamp: VariationStamp, selection: VariationSelection, title: string, key: string): Promise<AdoptVariationResult> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.adoptVariation(stamp, selection, title);
  }

  /** Rename saved version `id` in the opening `key` only. */
  async renameVersion(id: string, name: string, key: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.renameVersion(id, name);
  }

  /** Pin or unpin saved version `id` in the opening `key` only (#2405). */
  async pinVersion(id: string, pinned: boolean, key: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.pinVersion(id, pinned);
  }

  /** Delete saved version `id` in the opening `key` only. */
  async deleteVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    const s = this.peers.lifecycle.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.deleteVersion(id);
  }
}
