/**
 * The edit pipeline simulator (#4574): a seeded run of the real ProjectSession (its `applyOperations`, journal,
 * conflict checks, History, undo, redo, retry and project lock) over the in-memory disk, with faults and external edits
 * injected at named calls. Every step is checked against invariants the project must keep whatever failed, and recorded
 * in a trace whose digest is the same for the same seed on every machine.
 *
 * The invariants, checked after every step:
 * - No lost update: each canonical document on disk is what the session holds, except where something the session
 *   was told of explains the difference: an external edit not yet delivered, or a save left unfinished whose journal
 *   names the document (then the disk holds the version from before or after that save, nothing else, and the journal
 *   carries or names a stored copy of every version it would write, so reopening can finish it; unless the journal was
 *   reported not durable, it and those copies are also what a power loss would leave).
 * - No stale snapshot over a newer generation: an external edit stays on disk, byte for byte, until the session loads it
 *   or a conflict choice replaces it and keeps it as a listed saved copy; no save, undo or redo replaces it unseen, and
 *   none removes it with its document.
 * - A valid canonical project: no error the fixture did not have, the documents no step edits (the manifest, the
 *   theme's) exactly as they began, and once settled, the disk reads back through the real loader into the same
 *   documents.
 * - An edit saved is the edit asked for: the state before it with each operation's own change made, and nothing else.
 * - Undo and redo move History exactly one entry in the direction asked, leave its entries as they were, put every
 *   document the entry names at its version before (or after) by content hash and leave every other as it was, and a
 *   redo right after an undo puts back the very bytes.
 * - A refusal changes nothing: a step refused, or a save that failed before it landed, leaves the session's documents,
 *   revision and History as they were; the revision never goes back.
 * - Every failure has its cause: a write fails only where a fault that fails one fired, with its error; a save conflicts
 *   only with an external edit of a document it writes (any document, for a page's removal, which reads the whole
 *   project); and a refusal the run gives no reason for (a retry or conflict choice that fails) stops the run.
 * - Durable when it says so: after a command that succeeded, every file the project keeps (documents, History and its
 *   versions) is as a power loss would leave it, History on disk is the session's, no journal or temporary file is left
 *   behind or would come back, and no removed document would; nothing is ever read or written off the disk, no file is
 *   left open, and closing the project leaves no lock behind.
 *
 * A broken invariant throws an InvariantViolation naming the seed, the step and the trace up to it: `simulate(seed,
 * steps)` with that seed and at least that many steps replays the same run exactly, on any machine.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ApplyResult } from '@shared/ops';
import { normalizeRoute } from '@shared/routes';
import { HISTORY_LIMIT } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '../../src/pipeline/apply';
import { validateState } from '../../src/pipeline/validate';
import { ProjectSession } from '../../src/main/project/session';
import { ProjectLockedError } from '../../src/main/project/project-lock';
import { isCanonicalPath, readProject, stateToDocs } from '../../src/main/project/documents';
import { FATAL_CODES, sameContent } from '../../src/main/project/session-shared';
import type { HistoryEntry, HistoryFile } from '../../src/main/project/session-types';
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
  | 'recovered'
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

/** The fault points that make a write fail, and the error each injects: only these may explain a failed write. */
const THROWS: Partial<Record<FaultPoint, string>> = {
  'journal-write': 'ENOSPC',
  'journal-rename': 'EIO',
  'journal-flush': 'EIO',
  'doc-rename': 'EIO',
  'docs-flush': 'EIO'
};

/** Fault points that need an edit of two documents. */
const TWO_DOCS: ReadonlySet<FaultPoint> = new Set(['doc-rename', 'external-between-docs']);

/**
 * When a step runs. `wait`: how long the clock runs before it (5 s unless given: History joins edits with the same key
 * made less than 4 s apart, the sweep runs 1 s after a change, the lock's heartbeat every 30 s). `during`: how far the
 * clock jumps once an edit, undo or redo has started, so the sweep, the heartbeat or a rename's retry may fire before
 * it finishes.
 */
export interface Timing {
  wait?: number;
  during?: number;
}

export type Action = (
  | { kind: 'edit'; ops: EditOperation[]; stale?: boolean; fault?: FaultPoint; coalesce?: boolean }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'external'; path: string }
  | { kind: 'notify' }
  | { kind: 'retry' }
  | { kind: 'resolve'; path: string; choice: 'keep' | 'restore' }
  | { kind: 'contend' }
  | { kind: 'takeover' }
  | { kind: 'crash' }
) &
  Timing;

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
  state: ProjectState;
  history: HistoryFile;
  revision: number;
  /** The external edits not yet delivered when the step began, and the documents an edit would write. */
  externals: Set<string>;
  writes: string[];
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
  'reload-refused'
]);

/** Outcomes nothing in a run gives a reason for: each is a failure of the run, not a class to count. */
const UNEXPLAINED: ReadonlySet<Outcome> = new Set<Outcome>(['refused', 'resolve-refused', 'retry-failed']);

/** A value with its object keys in order, so two states compare by content alone. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  );
}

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

/**
 * Files the durability check leaves alone: the lock and its claims, which say who has the project open now and which a
 * power loss may take back or leave behind (the lock judges a claim left by a process that is gone as stale).
 */
const VOLATILE = /^\.siteorigin\/lock\.json(\.[0-9a-f]+\.claim\.\d+)?$/;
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
  /** Every session this run opened and has not closed: the current one, and another only while a step holds it. */
  private live = new Set<ProjectSession>();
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
  /** The canonical documents no simulated step changes (the manifest, the theme's), as the run began. */
  private fixed = new Map<string, string>();
  /** The fixture's own error diagnostics: a step may add none. */
  private baseline = new Set<string>();
  /** The command that left the session unsettled, with what was there before it: what a power loss may go back to. */
  private pendingSave: { action: Action; before: Before } | null = null;
  /** Lock claims a power loss brought back from a process it ended: no one is left to take them away. */
  readonly orphanClaims = new Set<string>();
  /** The unfinished save's journal was reported not durable (its folder could not be flushed) and not yet settled. */
  private journalUndurable = false;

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
    this.live.add(this.session);
    const locked = await settle(this.session.acquireLock(this.instance));
    if (locked) this.fail(`The new project's lock could not be taken: ${locked.message}`);
    for (const [p, t] of this.memory()) if (!TRACED.test(p)) this.fixed.set(p, t);
    this.baseline = this.diagnostics();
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

  /** History as the session holds it. */
  history(): HistoryFile {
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
    const action = this.pickAction();
    const r = this.rng;
    const wait = r.weighted([
      [5_000, 8],
      [1_000, 2],
      [0, 1]
    ]);
    const inFlight = action.kind === 'edit' || action.kind === 'undo' || action.kind === 'redo';
    const during = inFlight && r.chance(20) ? r.pick([1_000, 30_000]) : 0;
    return { ...action, ...(wait === 5_000 ? {} : { wait }), ...(during ? { during } : {}) };
  }

  private pickAction(): Action {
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
      ['takeover', pending ? 0 : 2],
      // Most telling while a save is unfinished: its journal must finish it, or leave none of it.
      ['crash', unsettled ? 10 : 2]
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
      // Typing in one field, as the editor saves it: History joins it to the last step with the same key.
      const coalesce = ops.length === 1 && ops[0].type === 'page.update' && r.chance(40);
      return { kind: 'edit', ops, stale: this.session.revision > 0 && r.chance(8), ...(coalesce ? { coalesce } : {}) };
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
    this.disk.externalWrite(path, next, { inPlace: this.rng.chance(40) });
    this.externals.set(path, next);
  }

  /** The documents an edit writes, in the order the save writes them (stateToDocs'), then those it removes. */
  private planned(ops: EditOperation[]): string[] {
    try {
      const next = stateToDocs(applyOperations(this.session.state, ops).state);
      const now = this.memory();
      const written = [...next].filter(([p, t]) => now.get(p) !== t).map(([p]) => p);
      return [...written, ...[...now.keys()].filter((p) => !next.has(p))];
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
          // Saved 1 ms into the rename's first wait (10 ms), so only a retry that waits sees it before it renames.
          faults: [
            { label: point, op: 'rename', path: first, code: 'EBUSY', also: (rel) => void setTimeout(() => this.externalWrite(rel), 1) }
          ],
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
    if (code === 'INVALID_ARGUMENT' || code === 'VALIDATION_FAILED') return { outcome: 'invalid', code };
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
          const r = await this.inFlight(
            s.apply(
              { operations: action.ops, expectedRevision: action.stale ? s.revision - 1 : s.revision },
              {
                label: 'Simulated edit',
                source: 'user',
                ...(action.coalesce ? { coalesceKey: `title:${(action.ops[0] as { pageId: string }).pageId}` } : {})
              }
            ),
            action.during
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
          const r = await this.inFlight(action.kind === 'undo' ? s.undo() : s.redo(), action.during);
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
          this.live.add(other);
          await this.shut(other);
          this.fail(`A second instance (${id}) opened the project while ${this.instance} held it.`);
        } catch (e) {
          if (e instanceof ProjectLockedError) return { outcome: 'lock-contended', code: 'LOCKED' };
          throw e;
        }
      }
      case 'takeover':
        return this.takeover();
      case 'crash':
        return this.crash();
    }
  }

  /**
   * The power goes between commands: the disk keeps only what was flushed, the app's process is gone (its timers with
   * it, its lock left behind), and the project is opened again, which finishes an unfinished save from its journal.
   * What it opens to must be what the session had saved; or, with a save unfinished whose journal survived, that save
   * finished, as its operations ask, with any external edit of a document it writes held in conflict beside it; or,
   * where its journal did not survive, each document as it was before that save or as the save would leave it.
   */
  private async crash(): Promise<StepRecord> {
    const was = this.session;
    const journal = inner(was).unsettled ? this.journal() : null;
    const journalText = journal ? this.disk.readText(JOURNAL) : null;
    const memory = this.memory();
    const history = structuredClone(this.history());
    const pending = this.pendingSave;
    const claims = new Set(this.disk.files('.siteorigin').filter((p) => VOLATILE.test(p)));
    const time = Date.now();
    this.disk.powerLoss();
    // The process goes, and its timers with it. Clearing them puts the fake clock back where it started, so it is run
    // on to where it was (no timer is left to fire on the way).
    vi.clearAllTimers();
    vi.advanceTimersByTime(time - Date.now());
    this.live.delete(was);
    // An external edit the power loss took (written into a file whose name was not yet flushed in its folder) is gone
    // from the disk before the app could see it: nothing the app does can keep it.
    for (const [p, text] of this.externals) if (this.disk.readText(p) !== text) this.externals.delete(p);
    for (const p of this.disk.files('.siteorigin'))
      if (VOLATILE.test(p) && p !== '.siteorigin/lock.json' && !claims.has(p)) this.orphanClaims.add(p);
    // The journal the power loss left: the unfinished save's, or none where it was reported not durable. Reopening must
    // finish the save from it whenever it is there, with the versions it names.
    const survived = this.disk.readText(JOURNAL);
    if (survived !== null && survived !== journalText) this.fail('A power loss brought back another journal than the unfinished save’s.');
    if (journal && survived === null && !this.journalUndurable)
      this.fail("The unfinished save's journal, reported in place, did not survive a power loss.");
    const stored = (blob: string) => {
      const text = journal?.versions?.[blob] ?? this.disk.readText(`.siteorigin/history/blobs/${blob}.json`);
      return text !== null && sha(text) === blob;
    };
    const reliable = !!journal && survived !== null && journal.writes.every((w) => stored(w.blob));
    const id = `sim-c${++this.others}`;
    let next: ProjectSession;
    try {
      next = await settle(ProjectSession.open(this.disk.root, id));
    } catch (e) {
      if (!(e instanceof ProjectLockedError)) throw e;
      next = await settle(ProjectSession.open(this.disk.root, id, { force: e.owner.token }));
    }
    this.live.add(next);
    this.session = next;
    this.instance = id;
    this.undone = null;
    this.journalUndurable = false;
    this.pendingSave = null;
    const now = this.memory();
    const hashOf = (t: string | null | undefined) => (t === null || t === undefined ? null : sha(t));
    const preSave = pending?.before.memory;
    const named = (p: string) => ({
      w: journal?.writes.find((x) => x.path === p),
      d: journal?.deletes.find((x) => x.path === p)
    });
    const journaled = [...(journal?.writes ?? []), ...(journal?.deletes ?? [])].map((x) => x.path);
    const isHeld = (p: string) => next.conflicts.some((c) => c.path === p);
    // The journal names every document the edit changes (as the engine makes it from the state before the save), or
    // finishing it from the journal cannot finish the edit.
    if (reliable && pending?.action.kind === 'edit') {
      const missing = pending.before.writes.filter((p) => !journaled.includes(p));
      if (missing.length) this.fail(`The unfinished save's journal leaves out ${missing.join(', ')}, which its edit changes.`);
      // And takes each from the version the session held before the save, which is what recovery compares the disk with.
      for (const x of [...journal!.writes, ...journal!.deletes])
        if (x.before !== hashOf(pending.before.memory.get(x.path)))
          this.fail(`${x.path}: the unfinished save's journal says it replaced another version than the session held.`);
    }
    for (const p of new Set([...memory.keys(), ...now.keys(), ...journaled, ...(preSave?.keys() ?? [])])) {
      const { w, d } = named(p);
      if (this.externals.has(p)) {
        // An external edit of a document the save writes, made while it was unfinished: kept on disk as it is, held in
        // conflict, with the save's own version beside it in the project, for the user to choose between. Bytes that
        // are the save's own version, or the one it replaced, compete with nothing: finishing the save may take them.
        if (!reliable || !(w || d)) continue;
        const h = sha(this.externals.get(p)!);
        if (h === w?.blob || h === (w ?? d)!.before) {
          this.externals.delete(p);
          continue;
        }
        if (this.disk.readText(p) !== this.externals.get(p))
          this.fail(`${p}: finishing the unfinished save after a power loss replaced an external edit.`);
        if (w && !isHeld(p))
          this.fail(`${p}: finishing the unfinished save after a power loss did not hold an external edit of it in conflict.`);
        if (w && hashOf(now.get(p)) !== w.blob)
          this.fail(`${p}: the project reopened beside an external edit without the unfinished save's version of it.`);
        continue;
      }
      const got = hashOf(now.get(p));
      const allowed = new Set<string | null>();
      if (reliable && (w || d)) allowed.add(w ? w.blob : null);
      else {
        allowed.add(hashOf(memory.get(p)));
        if (preSave) allowed.add(hashOf(preSave.get(p)));
        if (w) allowed.add(w.blob);
        if (d) allowed.add(null);
      }
      if (!allowed.has(got))
        this.fail(`${p}: after a power loss the project opened to a version that is neither what was saved nor the unfinished save.`);
    }
    const held = next.conflicts.filter((c) => !this.externals.has(c.path));
    if (held.length)
      this.fail(
        `After a power loss the project opened holding ${held.map((c) => c.path).join(', ')} in conflict, with no external edit there.`
      );
    // A finished save is the edit its command asked for, measured from what was there before it, not from its journal:
    // a journal that left out part of the edit is caught here. Documents an external edit took that the project loaded
    // (not held), and any another command changed since, are not the edit's.
    if (reliable && pending?.action.kind === 'edit') {
      const skip = new Set([...this.externals.keys()].filter((p) => !isHeld(p) && !pending.before.writes.includes(p)));
      for (const p of new Set([...memory.keys(), ...pending.before.memory.keys()]))
        if (memory.get(p) !== pending.before.memory.get(p) && !pending.before.writes.includes(p)) skip.add(p);
      this.expectEdit(pending.before.state, pending.action.ops, skip);
    }
    if (reliable && pending?.action.kind === 'edit') this.expectRecoveredStep(pending.before.history, journal!, !!pending.action.coalesce);
    // History: the journal's where it survived (or, carrying none, the History the session had saved); where it did
    // not, the History from before the save or the one it would leave.
    const as = (h: HistoryFile) => stable({ c: h.cursor, e: h.entries });
    const options = reliable
      ? [journal!.history ?? history]
      : [history, ...(journal?.history ? [journal.history] : []), ...(pending ? [pending.before.history] : [])];
    if (!options.some((h) => as(h) === as(this.history())))
      this.fail('After a power loss the project opened with other History than it had saved.');
    return { outcome: 'recovered' };
  }

  /**
   * After a power loss finished an unfinished edit, History holds it as the step that edit makes, worked out from the
   * History before it and not from the journal: the entries applied then, with the redo ones gone and the oldest let go
   * past the limit, then one entry for the edit (or the last one, joined to it), taking each document the save writes
   * from the version it replaced to the save's, with every version Undo and Redo need stored.
   */
  private expectRecoveredStep(prior: HistoryFile, journal: NonNullable<ReturnType<Simulation['journal']>>, coalesce: boolean) {
    const h = this.history();
    const applied = prior.entries.slice(0, prior.cursor);
    const entry = h.entries[h.cursor - 1];
    const joined = !!entry && applied.length > 0 && entry.id === applied[applied.length - 1].id;
    if (joined && !coalesce)
      this.fail('After a power loss History has no step of its own for the recovered edit: its last entry is the one before it.');
    const base = joined ? applied.slice(0, -1) : applied;
    const kept = Math.min(base.length, HISTORY_LIMIT - 1);
    if (
      !entry ||
      h.entries.length !== h.cursor ||
      h.cursor !== kept + 1 ||
      stable(h.entries.slice(0, kept)) !== stable(base.slice(base.length - kept))
    )
      this.fail(`After a power loss the recovered edit is not the step History takes after its ${applied.length} applied entries.`);
    const changes = [
      ...journal.writes.map((w) => ({ path: w.path, before: w.before, after: w.blob as string | null })),
      ...journal.deletes.map((d) => ({ path: d.path, before: d.before as string | null, after: null }))
    ];
    // The step: each document the save writes, from the version it replaced to the save's; joined, the last entry's
    // documents as they were, with those the save writes taken on from where that entry took them (a page it made
    // from none).
    const last = joined ? applied[applied.length - 1] : undefined;
    const want: HistoryEntry['docs'] = { ...(last?.docs ?? {}) };
    for (const c of changes) want[c.path] = { before: last?.docs[c.path] ? last.docs[c.path].before : c.before, after: c.after };
    if (stable(entry.docs) !== stable(want))
      this.fail(
        `The recovered edit's History entry does not take ${Object.keys(want).join(', ')} from the versions they had to the save's.`
      );
    const blob = (hash: string) => this.disk.readText(`.siteorigin/history/blobs/${hash}.json`);
    for (const [p, step] of Object.entries(entry.docs))
      for (const hash of [step.before, step.after])
        if (hash !== null && (blob(hash) === null || sha(blob(hash)!) !== hash))
          this.fail(`${p}: a version the recovered edit's History entry needs for Undo or Redo is not stored.`);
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
      this.live.add(other);
      await this.shut(other);
      this.fail(`A second instance (${id}) opened the project while ${this.instance} held it.`);
    } catch (e) {
      if (!(e instanceof ProjectLockedError)) throw e;
      token = e.owner.token;
    }
    const was = this.session;
    const next = await settle(ProjectSession.open(this.disk.root, id, { force: token ?? true }));
    this.live.add(next);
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
    await this.shut(was);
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

  /** The project's error diagnostics, by code and path. */
  private diagnostics(): Set<string> {
    return new Set(
      validateState(this.session.state, { sectionLinks: false })
        .filter((d) => d.severity === 'error')
        .map((d) => stable(d))
    );
  }

  private journal(): {
    writes: Array<{ path: string; blob: string; before: string | null }>;
    deletes: Array<{ path: string; before: string }>;
    versions?: Record<string, string>;
    history?: HistoryFile;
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
    for (const w of journal?.writes ?? []) {
      journaled.set(w.path, new Set([w.before, w.blob]));
      // Reopening finishes the save from the journal: each version it writes must be in it, or stored already.
      const text = journal?.versions?.[w.blob] ?? this.disk.readText(`.siteorigin/history/blobs/${w.blob}.json`);
      if (text === null || sha(text) !== w.blob)
        this.fail(
          `${w.path}: the unfinished save's journal names a version that is neither in it nor stored, so reopening could not finish it.`
        );
    }
    for (const d of journal?.deletes ?? []) journaled.set(d.path, new Set([d.before, null]));
    // An unfinished save whose journal was placed and flushed (all but one whose folder flush failed): a power loss now
    // must leave that journal, and every version it names but does not carry, as they are, or reopening cannot finish it.
    if (rec.outcome === 'not-durable' && rec.kind === 'unfinished') this.journalUndurable = true;
    if (!inner(s).unsettled) this.journalUndurable = false;
    if (journal && !this.journalUndurable) {
      const durable = this.disk.durableFiles();
      if (!durable.get(JOURNAL)?.equals(this.disk.read(JOURNAL)!))
        this.fail("The unfinished save's journal would not survive a power loss as it is, though it was reported in place.");
      for (const w of journal.writes) {
        if (journal.versions?.[w.blob] !== undefined) continue;
        const blob = `.siteorigin/history/blobs/${w.blob}.json`;
        if (!durable.get(blob)?.equals(this.disk.read(blob)!))
          this.fail(`${w.path}: the version the unfinished save's journal names would not survive a power loss.`);
      }
    }
    // Every path an external edit was made to, too: one whose document is gone from disk and session alike was lost.
    for (const p of new Set([...disk.keys(), ...memory.keys(), ...this.externals.keys()])) {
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
    const added = [...this.diagnostics()].filter((d) => !this.baseline.has(d));
    if (added.length) this.fail(`The project has errors the fixture did not: ${added.join('; ')}`);
    // The documents no step edits (the manifest, the theme's) stay exactly as the run began, on disk and in the session:
    // they are not in the trace, so a change to them must stop the run here.
    for (const p of new Set([...disk.keys(), ...memory.keys(), ...this.fixed.keys()])) {
      if (TRACED.test(p)) continue;
      const was = this.fixed.get(p);
      if (was === undefined || memory.get(p) !== was || disk.get(p) !== was) this.fail(`${p}: changed, though no step edits it.`);
    }
    const settled = !inner(s).unsettled && !this.externals.size && !s.conflicts.length;
    if (settled) {
      const read = await settle(readProject(this.disk.root));
      const back = stateToDocs(read.state);
      for (const p of new Set([...back.keys(), ...memory.keys()]))
        if (back.get(p) !== memory.get(p)) this.fail(`${p}: the project read back from disk differs from the session's.`);
    }

    // Durable when it says so: every file the project keeps (its documents, History and its versions, the revision), not
    // only the documents, and no journal for a power loss to bring back. A fault that fired and still let the command
    // succeed (a rename busy for a moment) is held to it too.
    const thrown = rec.outcome === 'write-failed' || rec.outcome === 'not-durable';
    const clean = !thrown && !(rec.fault && rec.fired && rec.outcome !== 'applied');
    if (clean && !inner(s).unsettled) {
      if (this.disk.read(JOURNAL)) this.fail('A journal was left behind by a save that finished.');
      const durable = this.disk.durableFiles();
      if (durable.has(JOURNAL)) this.fail('The journal of a save that finished would come back after a power loss.');
      for (const p of this.disk.files()) {
        if (VOLATILE.test(p)) continue;
        const kept = durable.get(p);
        if (kept === undefined || kept === null || !kept.equals(this.disk.read(p)!))
          this.fail(
            `${p}: visible but ${kept === undefined ? 'not in its folder as flushed' : 'not flushed'}, after a command that succeeded.`
          );
      }
      // History as stored is History as the session has it.
      const stored = this.disk.readText('.siteorigin/history/history.json');
      const h = this.history();
      if (stored === null ? h.entries.length > 0 : true) {
        const file = (stored === null ? null : JSON.parse(stored)) as HistoryFile | null;
        if (!file || file.schemaVersion !== h.schemaVersion || file.cursor !== h.cursor || stable(file.entries) !== stable(h.entries))
          this.fail('History on disk is not the History the session holds, after a command that succeeded.');
      }
      // A removed document must stay removed. (An unused version the sweep deletes may come back: the next sweep takes it.)
      for (const p of durable.keys())
        if (isCanonicalPath(p) && this.disk.read(p) === null) this.fail(`${p}: removed, but a power loss would bring it back.`);
    }

    // History is a list with a position in it, and the revision only goes forward.
    const h = this.history();
    if (h.cursor < 0 || h.cursor > h.entries.length)
      this.fail(`History's position ${h.cursor} is outside its ${h.entries.length} entries.`);
    if (!before) return;
    if (s.revision < before.revision) this.fail(`The revision went back from ${before.revision} to ${s.revision}.`);

    // Every failure has its cause in the run: a write fails only where a fault fired, a save conflicts only with an
    // external edit there is, and nothing is refused for a reason the run never gave.
    const injected = rec.fault ? THROWS[rec.fault as FaultPoint] : undefined;
    if (thrown && !(injected && rec.fired && rec.code === injected))
      this.fail(`A command failed to write (${rec.code}) where no fault that fails a write with it fired.`);
    // A page's removal reads the whole project (readsWholeProject in session.ts: it points every link to the page, or is
    // refused by one), so any document changed outside explains its conflict; any other edit, one it writes.
    const wholeProject = action?.kind === 'edit' && action.ops.some((o) => o.type === 'page.remove');
    const reaches = wholeProject ? [...new Set([...before.externals, ...this.externals.keys()])] : before.writes;
    if (rec.outcome === 'conflict' && !reaches.some((p) => before.externals.has(p) || this.externals.has(p)))
      this.fail(
        `A save was refused as a conflict with no external edit of a document it writes (it writes ${before.writes.join(', ') || 'nothing'}; external edits: ${[...new Set([...before.externals, ...this.externals.keys()])].join(', ') || 'none'}).`
      );
    if (UNEXPLAINED.has(rec.outcome)) this.fail(`A ${rec.outcome} step (${rec.code ?? 'no code'}) that nothing in the run explains.`);

    // A refusal, or a write that failed before it took the session's place, leaves everything the session holds as it
    // was: its documents, revision and History.
    const unchanged =
      REFUSALS.has(rec.outcome) || ((rec.outcome === 'write-failed' || rec.outcome === 'not-durable') && rec.kind !== 'landed');
    if (unchanged) {
      if (s.revision !== before.revision) this.fail(`A ${rec.outcome} step moved the revision from ${before.revision} to ${s.revision}.`);
      if (h.cursor !== before.history.cursor || stable(h.entries) !== stable(before.history.entries))
        this.fail(`A ${rec.outcome} step changed History.`);
      for (const p of new Set([...memory.keys(), ...before.memory.keys()]))
        if (memory.get(p) !== before.memory.get(p)) this.fail(`${p}: a ${rec.outcome} step changed the session's version.`);
    }
    if (rec.kind === 'landed' && s.revision !== before.revision + 1) this.fail('A save that landed did not take its revision.');
    // An edit the session says it saved holds what each of its operations asked for (the last word on each field).
    if (rec.outcome === 'applied' && action?.kind === 'edit') {
      if (s.revision <= before.revision) this.fail('An edit the session saved did not move its revision on.');
      this.expectEdit(before.state, action.ops);
    }

    // Undo and redo move exactly one entry, document by document.
    if (rec.outcome === 'undo-applied') {
      const undo = action?.kind === 'undo';
      const redo = !undo;
      const want = before.history.cursor + (undo ? -1 : 1);
      if (h.cursor !== want)
        this.fail(`${undo ? 'Undo' : 'Redo'} moved History from ${before.history.cursor} to ${h.cursor}, not ${want}.`);
      if (stable(h.entries) !== stable(before.history.entries)) this.fail(`${undo ? 'Undo' : 'Redo'} changed History's entries.`);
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

  /**
   * An edit the session saved left the project as its operations ask, and changed nothing else: the state before it,
   * with each operation's own change made (a title, a node's name, a node locked or not, a page made or removed), is the
   * state after it, field for field. A page made is checked by its title, and the site's settings only when a page was
   * made or removed (its page list changes then).
   */
  private expectEdit(prior: ProjectState, ops: EditOperation[], skip = new Set<string>()) {
    const want = structuredClone(prior);
    const made = new Map<string, { title: string; route: string }>();
    for (const op of ops) {
      const o = op as {
        type: string;
        pageId?: string;
        owner?: { id: string };
        nodeId?: string;
        title?: string;
        route?: string;
        name?: string;
        locked?: boolean;
      };
      const pageId = o.pageId ?? o.owner?.id ?? '';
      if (o.type === 'page.create') {
        made.set(pageId, { title: o.title ?? '', route: o.route ?? '' });
        continue;
      }
      if (o.type === 'page.remove') {
        delete want.pages[pageId];
        made.delete(pageId);
        continue;
      }
      const page = want.pages[pageId] as unknown as Record<string, unknown> & {
        nodes: Record<string, { name?: string; locked?: boolean }>;
      };
      if (!page) this.fail(`An edit of ${pageId}, a page that was not there, was saved.`);
      if (o.type === 'page.update') {
        // Every field the operation gives, as it gives it.
        const { type: _type, pageId: _pageId, ...fields } = op as unknown as Record<string, unknown>;
        Object.assign(page, fields);
        continue;
      }
      const node = o.nodeId ? page.nodes[o.nodeId] : undefined;
      if (!node) this.fail(`An edit of ${o.nodeId}, a node that was not there, was saved.`);
      if (o.type === 'node.rename') node.name = o.name;
      else if (o.type === 'node.setLocked') {
        if (o.locked) node.locked = true;
        else delete node.locked;
      } else this.fail(`The simulator cannot say what a ${o.type} should leave: give it an expectation before scripting one.`);
    }
    const state = structuredClone(this.session.state);
    // Documents `skip` names are not the edit's to answer for: they are compared as they are.
    const skipped = new Set<string>();
    for (const p of skip) {
      const id = /^siteorigin\/pages\/([^/]+)\.json$/.exec(p)?.[1];
      if (!id) continue;
      skipped.add(id);
      made.delete(id);
      delete want.pages[id];
      delete state.pages[id];
    }
    const siteSkipped = skip.has('siteorigin/site.json');
    // A page made is new and empty, at the route it was given; it goes into the page list and nothing else of the site.
    for (const [id, { title, route }] of made) {
      const page = state.pages[id];
      if (!page || page.title !== title || page.route !== route || page.rootIds.length || Object.keys(page.nodes).length)
        this.fail(`${id} was not saved as made: a new, empty page titled "${title}" at ${route}.`);
      delete state.pages[id];
    }
    const order = (st: ProjectState) => [...st.site.pageOrder].filter((id) => !skipped.has(id)).sort();
    const listed = order(want)
      .filter((id) => id in want.pages)
      .concat([...made.keys()])
      .sort();
    if (!siteSkipped && stable(order(state)) !== stable(listed))
      this.fail(`The page list is ${order(state).join(', ')}, not ${listed.join(', ')}.`);
    const strip = (st: ProjectState) => ({ ...st, site: siteSkipped ? null : { ...st.site, pageOrder: null } });
    if (stable(strip(state)) !== stable(strip(want))) {
      const differs = [...new Set([...Object.keys(want.pages), ...Object.keys(state.pages)])].filter(
        (id) => stable(want.pages[id] ?? null) !== stable(state.pages[id] ?? null)
      );
      this.fail(
        `The saved project is not what the edit asked for${differs.length ? ` (pages ${differs.join(', ')})` : ' (outside the pages)'}.`
      );
    }
  }

  // --- The loop -----------------------------------------------------------------------------------------------------

  /** Wait for `work`, the clock jumping `during` ms first while it is still in flight. */
  private async inFlight<T>(work: Promise<T>, during = 0): Promise<T> {
    if (during) {
      work.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(during);
    }
    return settle(work);
  }

  /** Let the simulated clock run on between steps (sweeps and the lock's heartbeat fire), then wait for the session. */
  async advance(ms = 5_000) {
    if (ms) await vi.advanceTimersByTimeAsync(ms);
    await drain();
    await settle(this.session.exclusive(async () => undefined));
  }

  /** The operations the simulator knows what to expect of, and only with these fields: a script may use no others. */
  private supported(ops: EditOperation[]) {
    const fields: Record<string, string[]> = {
      'page.update': ['type', 'pageId', 'title'],
      'page.create': ['type', 'pageId', 'title', 'route'],
      'page.remove': ['type', 'pageId'],
      'node.rename': ['type', 'owner', 'nodeId', 'name'],
      'node.setLocked': ['type', 'owner', 'nodeId', 'locked']
    };
    // Each with every one of its fields, and in the form the engine keeps (trimmed text, a normalized route), so what
    // it leaves is the field as given.
    const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v === v.trim();
    const valid: Record<string, (v: unknown) => boolean> = {
      pageId: text,
      title: text,
      name: text,
      nodeId: text,
      route: (v) => typeof v === 'string' && v !== '/' && normalizeRoute(v) === v,
      locked: (v) => typeof v === 'boolean',
      owner: (v) => {
        const o = v as Record<string, unknown> | null;
        return (
          !!o &&
          typeof o === 'object' &&
          Object.hasOwn(o, 'kind') &&
          Object.hasOwn(o, 'id') &&
          Object.keys(o).length === 2 &&
          o.kind === 'page' &&
          text(o.id)
        );
      }
    };
    const made = new Set<string>();
    const touches = new Map<string, number>();
    for (const op of ops) {
      const o = op as unknown as Record<string, unknown>;
      const owner = o.owner as Record<string, unknown> | undefined;
      const page = o.pageId ?? owner?.id;
      const allowed = fields[op.type];
      const ok =
        !!allowed &&
        stable(Object.keys(o).sort()) === stable([...allowed].sort()) &&
        Object.keys(o).every((k) => k === 'type' || valid[k](o[k])) &&
        // Removing the home page makes another page home, which the simulator does not model.
        !(op.type === 'page.remove' && page === this.session.state.site.homePageId);
      if (!ok)
        this.fail(
          `The simulator cannot say what ${JSON.stringify(op)} should leave: it knows ${Object.entries(fields)
            .map(([t, f]) => `${t} (${f.slice(1).join(', ')})`)
            .join('; ')}, each field given, with trimmed text and a normalized route other than /, and no removal of the home page.`
        );
      touches.set(page as string, (touches.get(page as string) ?? 0) + 1);
      if (op.type === 'page.create') made.add(page as string);
    }
    // A page made is checked as made: a batch may do nothing else to it.
    for (const id of made) if (touches.get(id)! > 1) this.fail(`A batch that makes ${id} may not do anything else to it.`);
  }

  async step(i: number, action: Action = this.choose()) {
    this.stepIndex = i;
    if (action.kind === 'edit') this.supported(action.ops);
    await this.advance(action.wait);
    const before: Before = {
      docs: this.diskDocs(),
      memory: this.memory(),
      state: structuredClone(this.session.state),
      history: structuredClone(this.history()),
      revision: this.session.revision,
      externals: new Set(this.externals.keys()),
      writes: action.kind === 'edit' ? this.planned(action.ops) : []
    };
    const rec = await this.perform(action);
    await drain();
    await settle(this.session.exclusive(async () => undefined));
    this.delivered();
    await this.check(rec, before, action);
    if (!inner(this.session).unsettled) this.pendingSave = null;
    else if (!this.pendingSave && action.kind !== 'crash') this.pendingSave = { action: structuredClone(action), before };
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
      join: action.kind === 'edit' && action.coalesce ? 1 : 0,
      t: [action.wait ?? 5_000, action.during ?? 0],
      o: rec.outcome,
      code: rec.code ?? '',
      kind: rec.kind ?? '',
      fault: rec.fault ?? '',
      fired: rec.fired === undefined ? '' : rec.fired ? 1 : 0,
      changed: [...(rec.changed ?? [])].sort(),
      rev: this.session.revision,
      cur: h.cursor,
      n: h.entries.length,
      lab: h.entries[h.cursor - 1]?.label ?? '',
      who: this.instance,
      ext: [...this.externals.keys()].sort(),
      mem: docsDigest(this.memory()),
      disk: docsDigest(this.diskDocs())
    });
  }

  private async shut(session: ProjectSession) {
    await settle(session.close());
    this.live.delete(session);
  }

  /** Close every session the run opened, the current one last. */
  async close() {
    for (const s of [...this.live].filter((s) => s !== this.session)) await this.shut(s);
    if (this.live.has(this.session)) await this.shut(this.session);
  }

  /** After a failure: close whatever is still open, as far as it will close, so nothing outlives the run. */
  async abandon() {
    for (const s of [...this.live]) await settle(s.close()).catch(() => undefined);
    this.live.clear();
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
  // What the run changed, put back in reverse whatever happens, a failure to start included.
  const restore: Array<() => void> = [];
  let sim: Simulation | undefined;
  let closed = false;
  try {
    restore.push(await pinEnvironment(ids, bytes));
    restore.push(mount(disk));
    sim = new Simulation(seed, disk, choices);
    await sim.start();
    if (script) await script(sim);
    else for (let i = 0; i < steps; i++) await sim.step(i);
    await sim.close();
    closed = true;
    const left = disk.files('.siteorigin').filter((p) => VOLATILE.test(p) && !sim!.orphanClaims.has(p));
    if (left.length) sim.fail(`Closing the project left its lock behind: ${left.join(', ')}`);
    if (disk.violations.length) sim.fail(`Off the simulated disk: ${disk.violations.join('; ')}`);
    if (disk.openHandles) sim.fail(`${disk.openHandles} file handles were left open after closing.`);
  } finally {
    try {
      if (sim && !closed) await sim.abandon();
    } finally {
      disk.armed = false;
      disk.disarm();
      for (const undo of restore.reverse()) undo();
    }
  }
  const done = sim!;
  const digest = sha(done.trace.map((l) => `${l}\n`).join(''));
  return { seed, steps: done.trace.length, digest, trace: done.trace, counts: done.counts };
}

export type { Simulation };
