/**
 * The edit pipeline simulator (#4574): a seeded run of the real ProjectSession (its `applyOperations`, journal,
 * conflict checks, History, undo, redo, retry and project lock) over the in-memory disk, with faults and external edits
 * injected at named calls. Every step is checked against invariants the project must keep whatever failed, and recorded
 * in a trace whose digest is the same for the same seed on every machine.
 *
 * The invariants, checked after every step:
 * - No lost update: each canonical document on disk is what the session holds, except where something the session
 *   was told of explains the difference: an external edit not yet delivered, or a save left unfinished whose journal
 *   names the document (then the disk holds the version from before or after that save, nothing else).
 * - No stale snapshot over a newer generation: an external edit stays on disk, byte for byte, until the session loads it
 *   or a conflict choice keeps it as a copy; no save, undo or redo replaces it unseen.
 * - A valid canonical project: the session's state has no structural error, and once settled the disk reads back
 *   through the real loader into the same documents.
 * - Undo and redo move exactly one History entry: every document it names goes to that entry's version before (or
 *   after) by content hash, every other stays as it was, and a redo right after an undo puts back the very bytes.
 * - A refusal changes nothing: a step refused, or a save that failed before it landed, leaves the session's documents,
 *   revision and History as they were. An edit the session says it saved holds what its operations asked for, and
 *   moves the revision on; the revision never goes back.
 * - Durable when it says so: after a command that succeeded with no fault, what a power loss would leave is what is
 *   visible, and no journal or temporary file is left behind; nothing is ever read or written off the disk, and no
 *   file is left open.
 *
 * A broken invariant throws an InvariantViolation naming the seed, the step and the trace up to it: `simulate(seed,
 * steps)` with that seed and at least that many steps replays the same run exactly, on any machine.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ApplyResult } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '../../src/pipeline/apply';
import { validateState } from '../../src/pipeline/validate';
import { ProjectSession } from '../../src/main/project/session';
import { ProjectLockedError } from '../../src/main/project/project-lock';
import { isCanonicalPath, readProject, stateToDocs } from '../../src/main/project/documents';
import { FATAL_CODES, sameContent } from '../../src/main/project/session-shared';
import type { HistoryFile } from '../../src/main/project/session-types';
import { Random } from './random';
import { mount, VirtualDisk, type Fault, type Hook } from './virtual-disk';
import { drain, pinEnvironment, settle } from './environment';

/** The outcome classes #4575's gate requires every batch of seeds to reach. */
export const REQUIRED_OUTCOMES = [
  'applied',
  'conflict',
  'lock-contended',
  'write-failed',
  'not-durable',
  'undo-applied',
  'undo-rejected'
] as const;

export type Outcome =
  | (typeof REQUIRED_OUTCOMES)[number]
  | 'node-locked'
  | 'stale-revision'
  | 'invalid'
  | 'save-blocked'
  | 'external-written'
  | 'external-reloaded'
  | 'reload-refused'
  | 'retried'
  | 'retry-failed'
  | 'conflict-resolved'
  | 'resolve-refused'
  | 'lock-taken'
  | 'refused';

/** Where an edit's save is made to fail, or raced by an external edit. */
export type FaultPoint =
  /** The journal's temporary file cannot be written (a full disk): nothing of the save is on disk. */
  | 'journal-write'
  /** The journal cannot be renamed into place: it never lands, and nothing more is saved until a retry. */
  | 'journal-rename'
  /** The journal is in place but its folder cannot be flushed: not durable, and the save is unfinished. */
  | 'journal-flush'
  /** The second of two documents cannot be renamed into place: the first has landed, the save is unfinished. */
  | 'doc-rename'
  /** The documents are in place but their folder cannot be flushed at the end: not durable, the save has landed. */
  | 'docs-flush'
  /** A document is busy for a moment: the rename is retried after a wait, and the save goes through. */
  | 'doc-busy'
  /** A document is busy, and saved by another program while the rename waits: the retry must not replace it. */
  | 'doc-busy-external'
  /** Another program saves a document the edit writes just after the journal lands, before the document is checked. */
  | 'external-after-journal'
  /** Another program saves the second of two documents just after the first lands. */
  | 'external-between-docs';

export const FAULT_POINTS: readonly FaultPoint[] = [
  'journal-write',
  'journal-rename',
  'journal-flush',
  'doc-rename',
  'docs-flush',
  'doc-busy',
  'doc-busy-external',
  'external-after-journal',
  'external-between-docs'
];

/** Fault points that need an edit of two documents. */
const TWO_DOCS: ReadonlySet<FaultPoint> = new Set(['doc-rename', 'external-between-docs']);

export type Action =
  | { kind: 'edit'; ops: EditOperation[]; stale?: boolean; fault?: FaultPoint }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'external'; path: string }
  | { kind: 'notify' }
  | { kind: 'retry' }
  | { kind: 'resolve'; path: string; choice: 'keep' | 'restore' }
  | { kind: 'contend' }
  | { kind: 'takeover' };

/** What a step did, as the trace records it. */
export interface StepRecord {
  outcome: Outcome;
  /** The error code a refusal gave, or the system error a write failed with. */
  code?: string;
  /** What persist recorded of a write that failed (WriteFailure): failed, landed, unfinished or blocked. */
  kind?: string;
  /** The fault or interleaving armed for the step, and whether it fired. */
  fault?: string;
  fired?: boolean;
  changed?: string[];
}

export interface SimulationResult {
  seed: number;
  steps: number;
  /** SHA-256 of the trace, the same for the same seed and steps on every machine. */
  digest: string;
  trace: string[];
  counts: Partial<Record<Outcome, number>>;
}

/** An invariant broken at a step: the seed and step reproduce it, and the trace so far says how it got there. */
export class InvariantViolation extends Error {
  constructor(
    readonly seed: number,
    readonly step: number,
    readonly detail: string,
    readonly trace: string[]
  ) {
    super(`Simulator seed ${seed}, step ${step}: ${detail}\nLast steps:\n${trace.slice(-8).join('\n')}`);
    this.name = 'InvariantViolation';
  }
}

/** What a step starts from: the documents on disk and in the session, History and the revision. */
interface Before {
  docs: Map<string, string>;
  memory: Map<string, string>;
  history: HistoryFile;
  revision: number;
}

/** Outcomes that change nothing the session holds. */
const REFUSALS: ReadonlySet<Outcome> = new Set<Outcome>([
  'stale-revision',
  'node-locked',
  'invalid',
  'save-blocked',
  'conflict',
  'undo-rejected',
  'lock-contended',
  'reload-refused',
  'resolve-refused',
  'refused'
]);

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const JOURNAL = '.siteorigin/journal.json';
const HOME_NODE = 'n_simhome';
const ABOUT_PAGE = 'pg_simabout';
/** Every so far: the virtual root and disk of each run are new, so nothing a module keeps by path carries over. */
let runs = 0;

/**
 * The documents the simulated edits change (the pages and the site's settings) as a digest: their paths and the
 * hashes of their bytes, in path order. The theme's own documents (its components, tokens and lock) and the manifest
 * are left out, so a theme release or a format change does not change a run's digest; the invariants check them all.
 */
const TRACED = /^siteorigin\/(pages\/[^/]+|site)\.json$/;
function docsDigest(docs: Map<string, string>): string {
  const traced = [...docs].filter(([p]) => TRACED.test(p)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha(traced.map(([p, t]) => `${p}\0${sha(t)}\n`).join('')).slice(0, 16);
}

const toJson = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

interface Inner {
  history: HistoryFile;
  unsettled: boolean;
  sweepDelayMs: number;
}
const inner = (s: ProjectSession) => s as unknown as Inner;

/** The fixture every run starts from: two pages, each with a section and a text in it, through the real pipeline. */
function fixture(): ProjectState {
  const start = createStarterState('blank', 'Simulator', false);
  const home = start.site.homePageId;
  const ops: EditOperation[] = [
    { type: 'page.create', pageId: ABOUT_PAGE, title: 'About', route: '/about/' },
    { type: 'node.insert', owner: { kind: 'page', id: home }, newNodeId: HOME_NODE, primitive: 'container' },
    { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: HOME_NODE, newNodeId: 'n_simhead', primitive: 'heading' },
    { type: 'node.insert', owner: { kind: 'page', id: ABOUT_PAGE }, newNodeId: 'n_simabout', primitive: 'container' },
    { type: 'node.insert', owner: { kind: 'page', id: ABOUT_PAGE }, parentId: 'n_simabout', newNodeId: 'n_simtext', primitive: 'paragraph' }
  ] as EditOperation[];
  return applyOperations(start, ops).state;
}

class Simulation {
  session!: ProjectSession;
  private instance = 'sim-a';
  private others = 0;
  readonly trace: string[] = [];
  readonly counts: Partial<Record<Outcome, number>> = {};
  /** External edits on disk the session has not loaded: path to the exact bytes written. */
  readonly externals = new Map<string, string>();
  private names = 0;
  private generation = 0;
  private pagesMade = 0;
  /** The last successful undo and the documents just before it, for a redo right after it to put back. */
  private undone: { entry: string; docs: Map<string, string> } | null = null;
  private stepIndex = -1;

  constructor(
    readonly seed: number,
    readonly disk: VirtualDisk,
    private readonly rng: Random
  ) {}

  fail(detail: string): never {
    throw new InvariantViolation(this.seed, this.stepIndex, detail, this.trace);
  }

  async start() {
    this.disk.armed = true;
    const state = fixture();
    this.session = await settle(ProjectSession.create(this.disk.root, state));
    const locked = await settle(this.session.acquireLock(this.instance));
    if (locked) this.fail(`The new project's lock could not be taken: ${locked.message}`);
    await this.check({ outcome: 'applied' }, null);
  }

  // --- Observing ----------------------------------------------------------------------------------------------------

  memory(): Map<string, string> {
    return stateToDocs(this.session.state);
  }

  diskDocs(): Map<string, string> {
    const out = new Map<string, string>();
    for (const p of this.disk.files()) if (isCanonicalPath(p)) out.set(p, this.disk.readText(p)!);
    return out;
  }

  private history(): HistoryFile {
    return inner(this.session).history;
  }

  private pages(): string[] {
    return Object.keys(this.session.state.pages).sort();
  }

  private pagePath(id: string) {
    return `siteorigin/pages/${id}.json`;
  }

  /** The nodes of a page that the simulator edits: every node it has, by ID. */
  private nodesOf(pageId: string): string[] {
    return Object.keys(this.session.state.pages[pageId]?.nodes ?? {}).sort();
  }

  // --- Choosing -----------------------------------------------------------------------------------------------------

  private title() {
    return `T${++this.names}`;
  }

  /** One operation that changes the project, most often valid, sometimes on a locked node or a page now gone. */
  private someOp(pageId: string): EditOperation {
    const r = this.rng;
    const nodes = this.nodesOf(pageId);
    const choice = r.weighted<'title' | 'rename' | 'lock' | 'create' | 'remove'>([
      ['title', 5],
      ['rename', nodes.length ? 4 : 0],
      ['lock', nodes.length ? 3 : 0],
      ['create', this.pages().length < 4 ? 1 : 0],
      ['remove', this.pages().length > 2 && pageId !== this.session.state.site.homePageId ? 1 : 0]
    ]);
    if (choice === 'title') return { type: 'page.update', pageId, title: this.title() } as EditOperation;
    if (choice === 'rename')
      return { type: 'node.rename', owner: { kind: 'page', id: pageId }, nodeId: r.pick(nodes), name: this.title() } as EditOperation;
    if (choice === 'lock') {
      const nodeId = r.pick(nodes);
      const node = this.session.state.pages[pageId].nodes[nodeId] as { locked?: boolean };
      return { type: 'node.setLocked', owner: { kind: 'page', id: pageId }, nodeId, locked: !node.locked } as EditOperation;
    }
    if (choice === 'create') {
      const n = ++this.pagesMade;
      return { type: 'page.create', pageId: `pg_simp${n.toString(36)}x`, title: this.title(), route: `/p${n}/` } as EditOperation;
    }
    return { type: 'page.remove', pageId } as EditOperation;
  }

  /** Two titles on two different pages: an edit that writes two documents, in the order stateToDocs lists them. */
  private twoDocEdit(): EditOperation[] {
    const [a, b] = this.pages();
    return [
      { type: 'page.update', pageId: a, title: this.title() },
      { type: 'page.update', pageId: b, title: this.title() }
    ] as EditOperation[];
  }

  choose(): Action {
    const r = this.rng;
    const unsettled = inner(this.session).unsettled;
    const held = this.session.conflicts.filter((c) => c.kind === 'canonical');
    const pending = this.externals.size > 0;
    const h = this.history();
    const kind = r.weighted<Action['kind'] | 'fault'>([
      ['edit', 30],
      ['fault', unsettled ? 0 : 14],
      // Mostly when there is a step to take, sometimes when there is none (refused).
      ['undo', h.cursor > 0 ? 9 : 1],
      ['redo', h.cursor < h.entries.length ? 9 : 1],
      ['external', this.externals.size < 2 ? 7 : 0],
      ['notify', pending ? 14 : 0],
      ['retry', unsettled ? 30 : this.session.saveFailure ? 6 : 0],
      ['resolve', held.length ? 20 : 0],
      ['contend', 3],
      ['takeover', pending ? 0 : 2]
    ]);
    if (kind === 'fault') {
      const point = r.pick(FAULT_POINTS);
      if (TWO_DOCS.has(point)) return { kind: 'edit', ops: this.twoDocEdit(), fault: point };
      const pageId = r.pick(this.pages());
      return { kind: 'edit', ops: [{ type: 'page.update', pageId, title: this.title() } as EditOperation], fault: point };
    }
    if (kind === 'edit') {
      const pageId = r.pick(this.pages());
      const ops = [this.someOp(pageId)];
      if (r.chance(30)) ops.push(this.someOp(r.pick(this.pages())));
      return { kind: 'edit', ops, stale: this.session.revision > 0 && r.chance(8) };
    }
    if (kind === 'external') return { kind: 'external', path: this.pagePath(r.pick(this.pages())) };
    if (kind === 'resolve') return { kind: 'resolve', path: r.pick(held).path, choice: r.chance(50) ? 'keep' : 'restore' };
    return { kind } as Action;
  }

  // --- Doing --------------------------------------------------------------------------------------------------------

  /** Another program saves a page document: the bytes on disk, its title changed, in the documents' own format. */
  externalWrite(path: string) {
    const text = this.disk.readText(path);
    if (text === null) return;
    const doc = JSON.parse(text) as { title?: string };
    doc.title = `External ${++this.generation}`;
    const next = toJson(doc);
    this.disk.externalWrite(path, next);
    this.externals.set(path, next);
  }

  /** The documents an edit writes, in the order the save writes them (stateToDocs'). */
  private planned(ops: EditOperation[]): string[] {
    try {
      const next = stateToDocs(applyOperations(this.session.state, ops).state);
      const now = this.memory();
      return [...next].filter(([p, t]) => now.get(p) !== t).map(([p]) => p);
    } catch {
      return [];
    }
  }

  private arm(point: FaultPoint, writes: string[]): { faults: Fault[]; hooks: Hook[] } {
    const pages = /^siteorigin\/pages\/[^/]+\.json$/;
    const first = writes[0] ?? '';
    const other = (rel: string) => writes.find((p) => p !== rel && pages.test(p));
    switch (point) {
      case 'journal-write':
        return { faults: [{ label: point, op: 'write', path: /^\.siteorigin\/\.[0-9a-f]{12}\.tmp$/, code: 'ENOSPC' }], hooks: [] };
      case 'journal-rename':
        return { faults: [{ label: point, op: 'rename', path: JOURNAL, code: 'EIO' }], hooks: [] };
      case 'journal-flush':
        return { faults: [{ label: point, op: 'sync', path: '.siteorigin', code: 'EIO' }], hooks: [] };
      case 'doc-rename':
        return { faults: [{ label: point, op: 'rename', path: pages, nth: 2, code: 'EIO' }], hooks: [] };
      case 'docs-flush':
        return { faults: [{ label: point, op: 'sync', path: 'siteorigin/pages', code: 'EIO' }], hooks: [] };
      case 'doc-busy':
        return { faults: [{ label: point, op: 'rename', path: first, code: 'EBUSY' }], hooks: [] };
      case 'doc-busy-external':
        return {
          faults: [{ label: point, op: 'rename', path: first, code: 'EBUSY', also: (rel) => this.externalWrite(rel) }],
          hooks: []
        };
      case 'external-after-journal':
        return { faults: [], hooks: [{ label: point, op: 'rename', path: JOURNAL, when: 'after', run: () => this.externalWrite(first) }] };
      case 'external-between-docs':
        return {
          faults: [],
          hooks: [
            {
              label: point,
              op: 'rename',
              path: pages,
              when: 'after',
              run: (rel) => {
                const b = other(rel);
                if (b) this.externalWrite(b);
              }
            }
          ]
        };
    }
  }

  /** What a write that threw was: the session's own record of it (persist's WriteFailure) and the system's error. */
  private failed(e: unknown): StepRecord {
    const code = (e as { code?: unknown })?.code;
    const kind = this.session.writeFailure(e) ?? undefined;
    if (code === 'not-durable')
      return { outcome: 'not-durable', code: String((e as { cause?: { code?: string } }).cause?.code ?? code), kind };
    if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) return { outcome: 'write-failed', code, kind };
    this.fail(`A command threw what no write failure is: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }

  /**
   * What a refusal was. `blocked`: the session could save nothing when the command began (an unfinished save, or a
   * file held in conflict), which turns every save away before it reads anything.
   */
  private refused(result: Pick<ApplyResult, 'error'>, direction?: 'undo' | 'redo', blocked = false): StepRecord {
    const code = result.error?.code ?? 'UNKNOWN';
    if (direction) return { outcome: 'undo-rejected', code };
    const details = result.error?.details as { locked?: boolean; save?: string } | undefined;
    if (code === 'STALE_REVISION') return { outcome: 'stale-revision', code };
    if (code === 'CONFLICT')
      return { outcome: blocked ? 'save-blocked' : 'conflict', code, ...(details?.save ? { kind: details.save } : {}) };
    if (code === 'SCOPE_MISMATCH' || code === 'BUSY') return { outcome: this.session.readOnly ? 'lock-contended' : 'refused', code };
    if (details?.locked) return { outcome: 'node-locked', code };
    if (code === 'INVALID_ARGUMENT' || code === 'VALIDATION_FAILED' || code === 'NOT_FOUND') return { outcome: 'invalid', code };
    if (code === 'SAVE_BLOCKED' || code === 'UNSETTLED') return { outcome: 'save-blocked', code };
    return { outcome: 'refused', code };
  }

  async perform(action: Action): Promise<StepRecord> {
    const s = this.session;
    const blocked = inner(s).unsettled || s.conflicts.some((c) => c.kind === 'canonical');
    switch (action.kind) {
      case 'edit': {
        const armed = action.fault ? this.arm(action.fault, this.planned(action.ops)) : null;
        for (const f of armed?.faults ?? []) this.disk.arm(f);
        for (const h of armed?.hooks ?? []) this.disk.hook(h);
        const fault = action.fault ? { fault: action.fault } : {};
        let rec: StepRecord;
        try {
          const r = await settle(
            s.apply(
              { operations: action.ops, expectedRevision: action.stale ? s.revision - 1 : s.revision },
              { label: 'Simulated edit', source: 'user' }
            )
          );
          rec = r.ok ? { outcome: 'applied', changed: r.changed } : this.refused(r, undefined, blocked);
        } catch (e) {
          rec = this.failed(e);
        }
        const missed = this.disk.disarm();
        return action.fault ? { ...rec, ...fault, fired: missed.length === 0 } : rec;
      }
      case 'undo':
      case 'redo': {
        try {
          const r = await settle(action.kind === 'undo' ? s.undo() : s.redo());
          return r.ok ? { outcome: 'undo-applied', changed: r.changed } : this.refused(r, action.kind);
        } catch (e) {
          return this.failed(e);
        }
      }
      case 'external':
        this.externalWrite(action.path);
        return { outcome: 'external-written' };
      case 'notify': {
        const r = await settle(s.reloadChanged([...this.externals.keys()]));
        return { outcome: r.ok ? 'external-reloaded' : 'reload-refused' };
      }
      case 'retry': {
        const r = await settle(s.retrySave());
        return { outcome: r.ok ? 'retried' : 'retry-failed' };
      }
      case 'resolve': {
        const ext = this.externals.get(action.path);
        const r = await settle(s.resolveConflict(action.path, action.choice));
        if (!r.ok) return { outcome: 'resolve-refused' };
        if (ext !== undefined) {
          const mine = this.memory().get(action.path) ?? null;
          if (!sameContent(action.path, mine, ext)) {
            // Replaced on disk by the app's version: the external one must be kept as a saved copy, listed for its path
            // as the external side, byte for byte.
            if (!this.savedCopies().some((c) => c.path === action.path && c.side === 'external' && this.disk.readText(c.file) === ext))
              this.fail(`Restoring ${action.path} replaced an external edit without keeping a saved copy of it.`);
          }
          this.externals.delete(action.path);
        }
        return { outcome: 'conflict-resolved' };
      }
      case 'contend': {
        const id = `sim-b${++this.others}`;
        try {
          const other = await settle(ProjectSession.open(this.disk.root, id));
          await settle(other.close());
          this.fail(`A second instance (${id}) opened the project while ${this.instance} held it.`);
        } catch (e) {
          if (e instanceof ProjectLockedError) return { outcome: 'lock-contended', code: 'LOCKED' };
          throw e;
        }
      }
      case 'takeover':
        return this.takeover();
    }
  }

  /**
   * Another instance takes the project over: refused at first, then forced with the token it was shown. The one that
   * held it can save nothing more, and leaves the new owner's lock in place when it closes; the new owner carries on.
   */
  private async takeover(): Promise<StepRecord> {
    const id = `sim-b${++this.others}`;
    let token: string | undefined;
    try {
      const other = await settle(ProjectSession.open(this.disk.root, id));
      await settle(other.close());
      this.fail(`A second instance (${id}) opened the project while ${this.instance} held it.`);
    } catch (e) {
      if (!(e instanceof ProjectLockedError)) throw e;
      token = e.owner.token;
    }
    const was = this.session;
    const next = await settle(ProjectSession.open(this.disk.root, id, { force: token ?? true }));
    // The one taken from may save nothing: its next edit is refused, and it is read-only.
    const pageId = this.pages()[0];
    let refusedBefore: StepRecord;
    try {
      const r = await settle(
        was.apply(
          { operations: [{ type: 'page.update', pageId, title: this.title() } as EditOperation] },
          { label: 'Late edit', source: 'user' }
        )
      );
      if (r.ok) this.fail(`${this.instance} saved an edit after ${id} took the project over.`);
      refusedBefore = this.refused(r);
    } catch (e) {
      refusedBefore = this.failed(e);
    }
    if (refusedBefore.outcome !== 'lock-contended')
      this.fail(`${this.instance}'s edit after the takeover was ${refusedBefore.outcome}, not refused for the lock.`);
    await settle(was.close());
    const lock = JSON.parse(this.disk.readText('.siteorigin/lock.json') ?? '{}') as { instance?: string };
    if (lock.instance !== id)
      this.fail(`Closing ${this.instance} after the takeover left the lock as ${String(lock.instance)}, not ${id}.`);
    if (next.revision < was.revision) this.fail(`${id} opened at revision ${next.revision}, behind ${this.instance}'s ${was.revision}.`);
    this.session = next;
    this.instance = id;
    this.undone = null;
    return { outcome: 'lock-taken', code: refusedBefore.code };
  }

  // --- Checking -----------------------------------------------------------------------------------------------------

  /** The saved copies the recovery folder lists. */
  savedCopies(): { path: string; side: string; file: string }[] {
    const text = this.disk.readText('.siteorigin/recovery/copies.json');
    return text === null ? [] : (JSON.parse(text) as { copies: { path: string; side: string; file: string }[] }).copies;
  }

  /**
   * External edits the session now holds are its own from here on: loaded by a reload, by a Retry (which reads the
   * project again from disk), by the owner that took the project over, or kept by a conflict choice.
   */
  private delivered() {
    const memory = this.memory();
    for (const [p, text] of this.externals) if (sameContent(p, memory.get(p) ?? null, text)) this.externals.delete(p);
  }

  private journal(): {
    writes: Array<{ path: string; blob: string; before: string | null }>;
    deletes: Array<{ path: string; before: string }>;
  } | null {
    const text = this.disk.readText(JOURNAL);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      this.fail('The journal on disk is not readable JSON.');
    }
  }

  /** Every invariant, after `rec` (the step's record of `action`) from what was there `before` (null at the start). */
  async check(rec: StepRecord, before: Before | null, action?: Action) {
    const s = this.session;
    const disk = this.diskDocs();
    const memory = this.memory();
    if (this.disk.violations.length) this.fail(`Off the simulated disk: ${this.disk.violations.join('; ')}`);
    if (this.disk.openHandles) this.fail(`${this.disk.openHandles} file handles were left open.`);
    const temps = this.disk.files().filter((p) => p.endsWith('.tmp'));
    if (temps.length) this.fail(`Temporary files were left behind: ${temps.join(', ')}`);

    // No lost update, and no stale snapshot over a newer generation.
    const journal = inner(s).unsettled ? this.journal() : null;
    const journaled = new Map<string, Set<string | null>>();
    for (const w of journal?.writes ?? []) journaled.set(w.path, new Set([w.before, w.blob]));
    for (const d of journal?.deletes ?? []) journaled.set(d.path, new Set([d.before, null]));
    for (const p of new Set([...disk.keys(), ...memory.keys()])) {
      const onDisk = disk.get(p) ?? null;
      const external = this.externals.get(p);
      if (external !== undefined) {
        if (onDisk !== external)
          this.fail(`${p}: an external edit not yet loaded was replaced on disk (${onDisk === null ? 'removed' : 'overwritten'}).`);
        continue;
      }
      const mine = memory.get(p) ?? null;
      if (onDisk === mine) continue;
      const allowed = journaled.get(p);
      if (allowed) {
        const h = onDisk === null ? null : sha(onDisk);
        if (allowed.has(h) || (mine !== null && onDisk !== null && sha(mine) === h)) continue;
        this.fail(`${p}: on disk is neither the version before nor after the unfinished save its journal names.`);
      }
      this.fail(
        `${p}: the disk ${onDisk === null ? 'lacks it' : 'holds other bytes'} where the session holds ${mine === null ? 'no document' : 'its own version'}.`
      );
    }

    // A valid canonical project, and one that reads back from disk as the same documents once nothing is in between.
    const fatal = validateState(s.state, { sectionLinks: false }).filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    if (fatal.length) this.fail(`The project is no longer valid: ${fatal.map((d) => `${d.code}: ${d.message}`).join('; ')}`);
    const settled = !inner(s).unsettled && !this.externals.size && !s.conflicts.length;
    if (settled) {
      const read = await settle(readProject(this.disk.root));
      const back = stateToDocs(read.state);
      for (const p of new Set([...back.keys(), ...memory.keys()]))
        if (back.get(p) !== memory.get(p)) this.fail(`${p}: the project read back from disk differs from the session's.`);
    }

    // Durable when it says so.
    const clean = rec.outcome !== 'not-durable' && rec.outcome !== 'write-failed' && !(rec.fault && rec.fired);
    if (clean && !inner(s).unsettled) {
      if (this.disk.read(JOURNAL)) this.fail('A journal was left behind by a save that finished.');
      const durable = this.disk.durableFiles();
      for (const [p, text] of disk) {
        const kept = durable.get(p);
        if (kept === undefined || kept === null || kept.toString('utf8') !== text)
          this.fail(
            `${p}: visible but ${kept === undefined ? 'not in its folder as flushed' : 'not flushed'}, after a save that succeeded.`
          );
      }
      for (const p of durable.keys())
        if (isCanonicalPath(p) && !disk.has(p)) this.fail(`${p}: removed, but its folder still holds it as flushed.`);
    }

    // History is a list with a position in it, and the revision only goes forward.
    const h = this.history();
    if (h.cursor < 0 || h.cursor > h.entries.length)
      this.fail(`History's position ${h.cursor} is outside its ${h.entries.length} entries.`);
    if (!before) return;
    if (s.revision < before.revision) this.fail(`The revision went back from ${before.revision} to ${s.revision}.`);

    // A refusal, or a write that failed before it took the session's place, leaves everything the session holds as it
    // was: its documents, revision and History.
    const unchanged =
      REFUSALS.has(rec.outcome) || ((rec.outcome === 'write-failed' || rec.outcome === 'not-durable') && rec.kind !== 'landed');
    if (unchanged) {
      if (s.revision !== before.revision) this.fail(`A ${rec.outcome} step moved the revision from ${before.revision} to ${s.revision}.`);
      if (h.cursor !== before.history.cursor || h.entries.length !== before.history.entries.length)
        this.fail(`A ${rec.outcome} step changed History.`);
      for (const p of new Set([...memory.keys(), ...before.memory.keys()]))
        if (memory.get(p) !== before.memory.get(p)) this.fail(`${p}: a ${rec.outcome} step changed the session's version.`);
    }
    if (rec.kind === 'landed' && s.revision !== before.revision + 1) this.fail('A save that landed did not take its revision.');
    // An edit the session says it saved holds what each of its operations asked for (the last word on each field).
    if (rec.outcome === 'applied' && action?.kind === 'edit') {
      if (s.revision <= before.revision) this.fail('An edit the session saved did not move its revision on.');
      this.asked(action.ops);
    }

    // Undo and redo move exactly one entry, document by document.
    if (rec.outcome === 'undo-applied') {
      const undo = h.cursor === before.history.cursor - 1;
      const redo = h.cursor === before.history.cursor + 1;
      if (!undo && !redo) this.fail(`Undo or redo moved History from ${before.history.cursor} to ${h.cursor}.`);
      const entry = before.history.entries[undo ? before.history.cursor - 1 : before.history.cursor];
      for (const p of new Set([...disk.keys(), ...before.docs.keys()])) {
        const now = disk.get(p) ?? null;
        const step = entry.docs[p];
        if (step) {
          const want = undo ? step.before : step.after;
          if ((now === null ? null : sha(now)) !== want)
            this.fail(`${p}: ${undo ? 'undo' : 'redo'} of "${entry.label}" left other bytes than History's version.`);
        } else if (now !== (before.docs.get(p) ?? null))
          this.fail(`${p}: ${undo ? 'undo' : 'redo'} of "${entry.label}" changed a document it does not name.`);
      }
      if (redo && this.undone?.entry === entry.id) {
        for (const p of new Set([...disk.keys(), ...this.undone.docs.keys()]))
          if ((disk.get(p) ?? null) !== (this.undone.docs.get(p) ?? null))
            this.fail(`${p}: redo right after undo did not put back the very bytes.`);
      }
      this.undone = undo ? { entry: entry.id, docs: before.docs } : null;
    } else if (rec.outcome !== 'undo-rejected') this.undone = null;
  }

  /** Each field `ops` set holds the last value they gave it; a page removed is gone, one made is there. */
  private asked(ops: EditOperation[]) {
    const state = this.session.state;
    const seen = new Set<string>();
    const removed = new Set(ops.filter((o) => o.type === 'page.remove').map((o) => (o as { pageId: string }).pageId));
    for (const op of [...ops].reverse()) {
      const o = op as {
        type: string;
        pageId?: string;
        owner?: { id: string };
        nodeId?: string;
        title?: string;
        name?: string;
        locked?: boolean;
      };
      const pageId = o.pageId ?? o.owner?.id ?? '';
      const key = `${o.type === 'page.remove' || o.type === 'page.create' ? 'page' : o.type}:${pageId}:${o.nodeId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const page = state.pages[pageId];
      if (o.type === 'page.remove') {
        if (page) this.fail(`${pageId} is still there after the edit that removed it was saved.`);
        continue;
      }
      if (!page) {
        if (!removed.has(pageId)) this.fail(`${pageId} is missing after an edit of it was saved.`);
        continue;
      }
      const node = o.nodeId ? (page.nodes[o.nodeId] as { name?: string; locked?: boolean } | undefined) : undefined;
      if ((o.type === 'page.update' || o.type === 'page.create') && page.title !== o.title)
        this.fail(`${pageId}'s title is "${page.title}" after an edit that set it to "${o.title}" was saved.`);
      if (o.type === 'node.rename' && node?.name !== o.name) this.fail(`${o.nodeId}'s name was not saved as "${o.name}".`);
      if (o.type === 'node.setLocked' && !!node?.locked !== o.locked)
        this.fail(`${o.nodeId} was not saved ${o.locked ? 'locked' : 'unlocked'}.`);
    }
  }

  // --- The loop -----------------------------------------------------------------------------------------------------

  /** Let the simulated clock run on between steps (sweeps and the lock's heartbeat fire), then wait for the session. */
  async advance() {
    await vi.advanceTimersByTimeAsync(5_000);
    await drain();
    await settle(this.session.exclusive(async () => undefined));
  }

  async step(i: number, action: Action = this.choose()) {
    this.stepIndex = i;
    await this.advance();
    const before: Before = {
      docs: this.diskDocs(),
      memory: this.memory(),
      history: structuredClone(this.history()),
      revision: this.session.revision
    };
    const rec = await this.perform(action);
    await drain();
    await settle(this.session.exclusive(async () => undefined));
    this.delivered();
    await this.check(rec, before, action);
    this.counts[rec.outcome] = (this.counts[rec.outcome] ?? 0) + 1;
    this.trace.push(this.line(i, action, rec));
    return rec;
  }

  /** One step of the trace: fixed field order, project-relative paths, no times, temporary names or messages. */
  private line(i: number, action: Action, rec: StepRecord): string {
    const what =
      action.kind === 'edit'
        ? action.ops.map((o) => {
            const r = o as {
              type: string;
              pageId?: string;
              owner?: { id: string };
              nodeId?: string;
              title?: string;
              name?: string;
              locked?: boolean;
            };
            return [
              r.type,
              r.pageId ?? r.owner?.id ?? '',
              r.nodeId ?? '',
              r.title ?? r.name ?? (r.locked === undefined ? '' : String(r.locked))
            ].join(':');
          })
        : action.kind === 'external' || action.kind === 'resolve'
          ? [action.path, action.kind === 'resolve' ? action.choice : '']
          : [];
    const h = this.history();
    return JSON.stringify({
      i,
      a: action.kind,
      w: what,
      stale: action.kind === 'edit' && action.stale ? 1 : 0,
      o: rec.outcome,
      code: rec.code ?? '',
      kind: rec.kind ?? '',
      fault: rec.fault ?? '',
      fired: rec.fired === undefined ? '' : rec.fired ? 1 : 0,
      changed: [...(rec.changed ?? [])].sort(),
      rev: this.session.revision,
      cur: h.cursor,
      n: h.entries.length,
      who: this.instance,
      ext: [...this.externals.keys()].sort(),
      mem: docsDigest(this.memory()),
      disk: docsDigest(this.diskDocs())
    });
  }

  async close() {
    await settle(this.session.close());
  }
}

/** One simulated run: `steps` seeded steps from the fixture, every invariant checked after each. */
export async function simulate(seed: number, steps: number, script?: (sim: Simulation) => Promise<void>): Promise<SimulationResult> {
  const rng = new Random(seed);
  const choices = rng.fork('actions');
  const ids = rng.fork('ids');
  const bytes = rng.fork('bytes');
  const disk = new VirtualDisk(resolve(`/siteorigin-sim/run-${++runs}`));
  disk.makeFolder('');
  const restoreEnv = await pinEnvironment(ids, bytes);
  const unmount = mount(disk);
  const sim = new Simulation(seed, disk, choices);
  let closed = false;
  try {
    await sim.start();
    if (script) await script(sim);
    else for (let i = 0; i < steps; i++) await sim.step(i);
    await sim.close();
    closed = true;
    if (disk.violations.length) sim.fail(`Off the simulated disk: ${disk.violations.join('; ')}`);
    if (disk.openHandles) sim.fail(`${disk.openHandles} file handles were left open after closing.`);
  } finally {
    if (!closed) await settle(sim.session.close()).catch(() => undefined);
    disk.armed = false;
    disk.disarm();
    unmount();
    restoreEnv();
  }
  const digest = sha(sim.trace.map((l) => `${l}\n`).join(''));
  return { seed, steps: sim.trace.length, digest, trace: sim.trace, counts: sim.counts };
}

export type { Simulation };
