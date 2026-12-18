/**
 * A variation's draft (#5176): the site a conversation branch's head holds, worked on by one AI request at a time in
 * memory, never in the project's folder. Each batch is checked by the project session exactly as one of its own would be
 * (ProjectSession.apply with a DraftBase), against the draft rather than the open site, and lands in the draft alone;
 * keeping the request moves that conversation's branch head to the draft's design (session-branches.ts commitDraft),
 * and stopping it puts the draft back where the request found it. Nothing of the open site changes either way: its
 * documents, its History steps and its revision are the author's to go on editing meanwhile.
 */
import type { NoteChange } from '@shared/live/notes';
import type { ApplyResult, EditBatch, ToolError } from '@shared/ops';
import type { Diagnostic } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { RunSession } from '@agent/orchestrator-shared';
import type { TurnHistory } from '@shared/turns';
import { stateToDocs } from './documents';
import type { DraftCommit } from './session-branches';
import type { DraftBase } from './session-types';

/** What a draft needs of the project session it belongs to: ProjectSession itself. */
export interface DraftOwner {
  readonly dir: string;
  readonly readOnly: { reason: string; canUnlock?: boolean } | null;
  local(...parts: string[]): string;
  apply(batch: EditBatch, opts: Parameters<RunSession['apply']>[1] & { draft: DraftBase }): Promise<ApplyResult>;
  documentDiagnostics(state: ProjectState): Diagnostic[];
  commitDraft(
    id: string,
    startRef: string,
    runId: string,
    docs: ReadonlyMap<string, string> | null,
    stillWanted?: () => boolean
  ): Promise<DraftCommit>;
  unpinDesign(pin: { readonly ref: string }, sweep?: boolean): void;
  codePartTexts?: RunSession['codePartTexts'];
}

/** Said of a batch or a step asked of a draft whose request has ended, or that was let go of. */
const DRAFT_ENDED = 'That AI request is no longer working on this variation.';

/** Said of the History controls in a variation: its changes are kept, or not, as one. */
const NO_UNDO = 'Undo isn’t available while a variation is being tried: its changes are kept, or not, all at once when it ends.';

/** The design a draft starts from: its branch head's ref and site, and the pin that holds them (session-branches.ts draftSeed). */
export interface DraftSeed {
  ref: string;
  state: ProjectState;
  pin: { readonly ref: string };
}

/**
 * The draft of conversation `conversationId`'s variation, started from `seed`. One request works on it at a time
 * (beginRun); `onChange` hears each state it takes, a batch landing or a rollback, so a preview of it is made again.
 */
export class DraftSession implements RunSession {
  readonly conversationId: string;
  /** The design state the draft started from: its branch head as it was, which it is kept against. */
  readonly startRef: string;
  state: ProjectState;
  /** Counts the states the draft has had, from 1: a preview made of it says which one it shows. */
  revision = 1;
  /** The request working on it now, if one is. */
  private runId: string | null = null;
  /** The draft as its request found it: a rollback goes back here. */
  private start: ProjectState;
  /** Its batches, each after the one before, so each is checked against the draft the last one left. */
  private queue: Promise<unknown> = Promise.resolve();
  private released = false;
  /** The answers to the batches landed in this draft, by their tool call's key. */
  private readonly answered = new Map<string, { fingerprint: string; result: ApplyResult }>();
  private readonly owner: DraftOwner;
  private readonly pin: { readonly ref: string };
  private readonly listeners = new Set<(state: ProjectState, revision: number) => void>();

  constructor(owner: DraftOwner, conversationId: string, seed: DraftSeed) {
    this.owner = owner;
    this.conversationId = conversationId;
    this.startRef = seed.ref;
    this.state = this.start = seed.state;
    this.pin = seed.pin;
  }

  get dir() {
    return this.owner.dir;
  }

  get readOnly() {
    return this.owner.readOnly;
  }

  local(...parts: string[]): string {
    return this.owner.local(...parts);
  }

  /** Whether the draft was let go of (release): nothing more is done to it. */
  get gone() {
    return this.released;
  }

  /** Hear each state the draft takes; the function returned stops hearing. */
  onChange(listener: (state: ProjectState, revision: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private take(state: ProjectState) {
    this.state = state;
    this.revision++;
    for (const l of [...this.listeners]) {
      try {
        l(state, this.revision);
      } catch (e) {
        console.error('A variation’s preview could not be told of its change', e);
      }
    }
  }

  beginRun(runId: string): Promise<string | null> {
    if (this.released) return Promise.resolve(DRAFT_ENDED);
    if (this.runId && this.runId !== runId) return Promise.resolve('Another AI request is already working on this variation.');
    this.runId = runId;
    this.start = this.state;
    return Promise.resolve(null);
  }

  apply(batch: EditBatch, opts: Parameters<RunSession['apply']>[1]): Promise<ApplyResult> {
    const run = this.queue.then(async (): Promise<ApplyResult> => {
      const ended: ApplyResult = {
        ok: false,
        revision: this.revision,
        error: { code: 'CANCELLED', message: DRAFT_ENDED, recoverable: false }
      };
      if (this.released || !this.runId || opts.runId !== this.runId) return ended;
      // A tool call asked again (its key the same) gets its first answer, as the project gives one (ProjectSession.apply).
      const key = opts.idempotencyKey;
      let fingerprint = '';
      if (key) {
        try {
          fingerprint = JSON.stringify(batch.operations);
        } catch {
          fingerprint = '';
        }
        const prior = this.answered.get(key);
        if (prior && prior.fingerprint === fingerprint) return prior.result;
        if (prior)
          return {
            ok: false,
            revision: this.revision,
            error: { code: 'INVALID_ARGUMENT', message: 'That tool call ID was already used for a different request.', recoverable: true }
          };
      }
      const draft: DraftBase = { state: this.state, revision: this.revision };
      const r = await this.owner.apply(batch, { ...opts, draft });
      // Let go of, or rolled back, while it was checked: it lands nowhere.
      if (this.released || opts.runId !== this.runId || this.state !== draft.state) return ended;
      if (r.ok && draft.landed) this.take(draft.landed.state);
      const result = { ...r, revision: this.revision };
      if (key && r.ok) this.answered.set(key, { fingerprint, result });
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  grantFormRouting(): null {
    // The author allows where a form sends only on the site they are working on: a draft is never granted it.
    return null;
  }

  diagnostics(): Diagnostic[] {
    return this.owner.documentDiagnostics(this.state);
  }

  /**
   * Keep the request's draft: its design becomes its conversation's branch head (commitDraft), and the draft holds it as
   * its start from then. True when it changed something and was kept. One kept nowhere (its conversation's design moved,
   * was put on the site or was deleted meanwhile) throws, saying why, with the draft as it is for abortRun to roll back.
   * One that changed nothing records its turn's state when it can, and keeps nothing.
   */
  async completeRun(
    _label: string,
    _guest?: { name: string; grant: string },
    stillWanted?: () => boolean,
    _notes?: NoteChange[]
  ): Promise<boolean> {
    await this.queue;
    const runId = this.runId;
    if (this.released || !runId) return false;
    const docs = stateToDocs(this.state);
    const changed = this.state !== this.start && !sameDocs(docs, stateToDocs(this.start));
    // One that changed nothing records its turn at the design it started from, and moves no head.
    const kept = await this.owner.commitDraft(this.conversationId, this.startRef, runId, changed ? docs : null, stillWanted);
    if (!kept.ok) {
      // A request no longer wanted is cancelled, its draft rolled back; any other is not kept, and says why.
      if (kept.cancelled) throw new Error('Canceled');
      if (!changed) {
        this.runId = null;
        return false;
      }
      throw new Error(kept.message);
    }
    this.runId = null;
    this.start = this.state;
    return changed;
  }

  /**
   * Put the draft back where its request found it. `restart`: a handed-off attempt (#3866) takes the draft from there as
   * request `restart`. `wanted`: as a session's (session-ai-runs.ts abortRun).
   */
  async abortRun(restart?: string, wanted?: () => boolean): Promise<{ restored: boolean; restarted?: true; calledOff?: true }> {
    await this.queue;
    if (wanted && !wanted()) return { restored: false, calledOff: true };
    if (this.state !== this.start) this.take(this.start);
    this.runId = restart && !this.released ? restart : null;
    return { restored: true, ...(restart && !this.released ? { restarted: true as const } : {}) };
  }

  keepSourceDraft(): Promise<string | null> {
    // A variation never writes a component's code (its tools offer none), so there is nothing to keep for recovery.
    return Promise.resolve(null);
  }

  discardAppliedDrafts(): Promise<void> {
    return Promise.resolve();
  }

  runChanged(): boolean {
    return this.state !== this.start;
  }

  runStartState(): ProjectState | null {
    return this.runId ? this.start : null;
  }

  codePartTexts(source: string) {
    return this.owner.codePartTexts ? this.owner.codePartTexts(source) : Promise.resolve(null);
  }

  undoGroup(): Promise<{ ok: boolean; error?: { message: string }; kept?: string[] }> {
    return Promise.resolve({ ok: false, error: { message: NO_UNDO } });
  }

  stepHistoryForRun(): Promise<{ ok: boolean; revision: number; error?: ToolError }> {
    return Promise.resolve({
      ok: false,
      revision: this.revision,
      error: { code: 'SCOPE_MISMATCH', message: NO_UNDO, recoverable: false }
    });
  }

  historyInfo(): TurnHistory {
    // A variation's changes are no step of the open site's History.
    return { entries: [] };
  }

  /**
   * Let go of the draft: its request's changes not kept go with it, its design is no longer held from a sweep, and
   * nothing more lands in it. Once only.
   */
  release(): void {
    if (this.released) return;
    this.released = true;
    this.runId = null;
    this.listeners.clear();
    this.owner.unpinDesign(this.pin);
  }
}

/** Whether two sets of documents hold the same text at the same paths. */
function sameDocs(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, text] of a) if (b.get(path) !== text) return false;
  return true;
}
