import { SCHEMA_VERSION } from '@shared/types';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ProjectSnapshot, RunStatus } from '@shared/api';
import type { ApplyResult, DetailDeparture, EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { written } from '../../src/main/project/save-error';
import { saveStatusAnnouncement as saveAnnouncement } from '../../src/renderer/src/lib/announce';
import { heldPrompt } from '@shared/held';
import { draftCount, readUnsent, settle, typedBeingSent } from '../../src/renderer/src/lib/pending';
import { denyAccess } from './deny-access';
import { renameLabels } from '../../src/renderer/src/lib/page-navigation';

/**
 * The "Undo the AI’s changes and apply my edit" handoff end to end: the renderer store, talking through a stand-in for
 * the preload bridge to a real orchestrator and project session, so cancellation and rollback are real.
 */

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

class FakeAdapter implements AgentModelAdapter {
  constructor(private turns: Turn[]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    };
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    const events = await turn(req);
    for (const ev of events) {
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const aiEdit = (id: string, operations: unknown[]) =>
  call(id, 'apply_operations', { expectedRevision: 0, scope: { kind: 'site', targetIds: [] }, operations });

const gates: Array<() => void> = [];

/** A model turn that waits until the test releases it: the AI is "in the middle of" its request. */
function gate() {
  let release!: () => void;
  const opened = new Promise<void>((r) => (release = r));
  gates.push(release);
  const turn: Turn = async () => {
    await opened;
    return call('g', 'read_project', {});
  };
  return { turn, release };
}

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** What the test uses of the renderer store. The store is renderer code (it reads `window`), outside
 *  the Node type-check project, so it is loaded by path at run time rather than imported for its types. */
interface Held {
  id: number;
  seq: number;
  phase: string;
  cause?: 'elsewhere';
  label: string;
  place: string;
  text: string | null;
  currentText?: string | null;
  note?: string;
  waitsForEnd?: boolean;
  save?: 'failed' | 'unfinished' | 'blocked';
}
interface StoreState {
  snapshot: ProjectSnapshot | null;
  heldEdits: Held[];
  aiOutcome: { run: RunStatus | null; runId?: string; edit?: 'saved' | 'held' } | null;
  runStatus: RunStatus | null;
  runMode: 'ask' | 'edit' | null;
  runSaveable: boolean;
  runKeeping?: boolean;
  pendingSave: number;
  toasts: Array<{ text: string; kind: string; action?: { label: string }; here?: true }>;
  renameOffer: { opening: string; pageId: string; from: string; to: string; route: string; revision: number; also?: string } | null;
  detailDepartures: Array<DetailDeparture & { opening: string; revision: number }>;
  workspace: string | null;
}
interface StoreModule {
  ownSince(opening: string, from: number, to: number): boolean;
  provideEditing(apply: typeof applyOperations): void;
  applyOps(operations: EditOperation[], label: string, coalesceKey?: string, expectedRevision?: number): Promise<unknown>;
  commitOps(
    operations: EditOperation[],
    label: string,
    coalesceKey?: string,
    expectedRevision?: number,
    opts?: { replanStale?: boolean }
  ): Promise<{ ok: boolean } | null>;
  renamePage(pageId: string, from: string, title: string): Promise<unknown>;
  updateRenameLabels(
    offer: NonNullable<StoreState['renameOffer']>,
    picked: ReturnType<typeof renameLabels>,
    revision: number
  ): Promise<boolean>;
  applyHeld(id: number, opts?: { replace?: boolean; stopRunId?: string }): Promise<void>;
  saveHeldNow(id: number): Promise<void>;
  discardHeld(id: number): void;
  retryUnfinishedSave(): Promise<{ ok: boolean; finished?: boolean; notes?: string[]; message?: string }>;
  commitDraft(
    base: ProjectSnapshot | null,
    commit: () => void,
    text?: string | null,
    opts?: { check?: boolean; shown?: string; review?: boolean; refused?: () => void; control?: object; tentative?: boolean }
  ): void;
  commitIfUnchanged(
    base: ProjectSnapshot,
    commit: () => unknown,
    opts?: { checkOnly?: boolean; unsent?: { key: string; label: string; text: string } }
  ): Promise<{ kind: string; message?: string }>;
  holdEdit(
    base: ProjectSnapshot,
    operations: EditOperation[],
    label: string,
    opts?: { text?: string | null; seq?: number }
  ): { id: number | null } | null;
  applyAiEvent(e: AiEvent): void;
  aiActivity(): number;
  getState(): StoreState;
  setState(patch: Partial<StoreState>): void;
  useStore: { subscribe(fn: (s: StoreState, prev: StoreState) => void): () => void };
}
const STORE_PATH = '../../src/renderer/src/store';
/** Loaded by path for the same reason as the store. */
const NOT_FOUND_LINKS_PATH = '../../src/renderer/src/lib/not-found-links';
let store: StoreModule;
let current: { session: ProjectSession; orch: Orchestrator; dir: string } | null = null;
const stopCalls: string[] = [];
let applyCalls = 0;
/** The batches the author's edits sent to the project, in order. */
const sentBatches: Array<{ operations: EditOperation[]; expectedRevision?: number }> = [];
/** Runs once, just before the next write reaches the session: something that happens meanwhile. */
let beforeApply: (() => Promise<void> | void) | null = null;
const dirs: string[] = [];

function snapshot(): ProjectSnapshot | null {
  if (!current) return null;
  const { session, orch, dir } = current;
  // As the controller reports it: only a request that may change the site holds the project.
  return {
    dir,
    workspaceKey: `${dir}#1`,
    state: structuredClone(session.state),
    revision: session.revision,
    aiBusy: orch.editing,
    aiRunId: orch.editing ? orch.runId : null,
    conflicts: []
  } as unknown as ProjectSnapshot;
}

beforeAll(async () => {
  // The preload bridge, as the renderer sees it, backed by the real session and orchestrator.
  (globalThis as unknown as { window: unknown }).window = {
    builder: {
      platform: 'test',
      ai: {
        stop: (runId?: string) => {
          if (!current) return Promise.resolve();
          if (runId) stopCalls.push(runId);
          return runId ? current.orch.stopRun(runId) : Promise.resolve(current.orch.stop());
        }
      },
      project: {
        snapshot: async () => snapshot(),
        reloadFromDisk: () => current!.session.reloadFromDisk(),
        // As the controller answers it (Controller.retrySave): only for the project still open.
        retrySave: async (opening: string) =>
          opening === `${current!.dir}#1`
            ? current!.session.retrySave()
            : { ok: false, message: 'The project was closed, so nothing was changed.' },
        apply: (
          batch: { operations: EditOperation[]; expectedRevision?: number },
          opts?: { label?: string; coalesceKey?: string; opening?: string }
        ) => {
          applyCalls++;
          sentBatches.push(batch);
          const meanwhile = beforeApply;
          beforeApply = null;
          // As the controller answers it (Controller.apply): a save that could not be written is a refusal that says so.
          const save = () =>
            written(
              current!.session,
              current!.session.apply(batch, { label: opts?.label ?? 'Edit', coalesceKey: opts?.coalesceKey, source: 'user' })
            );
          if (meanwhile) return Promise.resolve(meanwhile()).then(save);
          if (opts?.opening !== undefined && opts.opening !== `${current!.dir}#1`)
            return Promise.resolve({
              ok: false,
              revision: 0,
              error: { code: 'INVALID_ARGUMENT', message: 'That project is no longer open.' }
            });
          // As the controller does: the AI owns the project from the moment it starts.
          if (current!.orch.editing)
            return Promise.resolve({
              ok: false,
              revision: current!.session.revision,
              error: { code: 'BUSY', message: 'The AI is making changes.' }
            });
          return save();
        },
        // As the controller does (Controller.saveWhileAsking): admitted by the request, then saved into its checkpoint too.
        saveWhileAsking: async (
          batch: { operations: EditOperation[] },
          opts: { runId: string; base: unknown[]; label?: string; opening?: string }
        ) => {
          applyCalls++;
          const admitted = current!.orch.admitSave(opts.runId);
          if (!admitted)
            return {
              ok: false,
              revision: current!.session.revision,
              error: { code: 'BUSY', message: 'The AI is no longer waiting for your answer.' }
            };
          let saved: { summary: string; operations: EditOperation[]; before: ProjectState; after: ProjectState } | null = null;
          try {
            const before = current!.session.state;
            const r = await written(
              current!.session,
              current!.session.apply(
                { operations: batch.operations },
                { label: opts.label ?? 'Edit', source: 'user', asking: { runId: opts.runId, base: opts.base } }
              )
            );
            if (r.ok) saved = { summary: opts.label ?? 'Edit', operations: batch.operations, before, after: current!.session.state };
            return r;
          } finally {
            admitted.done(saved);
          }
        }
      }
    }
  };
  store = (await import(/* @vite-ignore */ STORE_PATH)) as StoreModule;
  // As the editor hands the store the engine's editing when a project opens (editor-entry.ts).
  store.provideEditing(applyOperations);
});

afterEach(async () => {
  gates.splice(0).forEach((release) => release());
  if (current) {
    current.orch.stop();
    const orch = current.orch;
    await until(() => !orch.busy, 'the request to end');
  }
  await current?.session.close().catch(() => undefined);
  current = null;
  stopCalls.length = 0;
  applyCalls = 0;
  sentBatches.length = 0;
  beforeApply = null;
  store.setState({
    snapshot: null,
    heldEdits: [],
    aiOutcome: null,
    runStatus: null,
    runSaveable: false,
    pendingSave: 0,
    renameOffer: null,
    detailDepartures: [],
    toasts: [],
    workspace: null
  });
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function setup(turns: Turn[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-held-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns);
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    // Events and snapshots reach the store as they reach the renderer.
    emit: (e: AiEvent) => store.applyAiEvent(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => store.setState({ snapshot: snapshot() })
  });
  current = { session, orch, dir };
  store.setState({ snapshot: snapshot() });
  const about = Object.values(session.state.pages).find((p) => p.title === 'About')!.id;
  const ctx: ChatContext = { pageId: about, pageTitle: 'About', selection: null, selectionLabel: null, viewport: 1280 };
  const send = async (text: string, mode?: 'ask') => {
    const r = await orch.send(text, { ...ctx, ...(mode ? { mode } : {}) });
    expect(r.ok).toBe(true);
    return r.runId!;
  };
  return { session, orch, dir, about, send };
}

const statusOf = () => store.getState().runStatus;
const browserTitle = (pageId: string, value: string): EditOperation => ({ type: 'page.update', pageId, seoTitle: value });

/** Commit a typed edit, as a text field does when it is left. */
async function typeAndCommit(
  op: EditOperation,
  label: string,
  text: string | null = null,
  base = store.getState().snapshot,
  check = false
) {
  let result: Promise<unknown> = Promise.resolve();
  store.commitDraft(base, () => void (result = store.applyOps([op], label)), text, { check });
  return result;
}

/** The author commits a typed field while the AI works: the edit is held, not saved and not dropped. */
async function commitWhileBusy(op: EditOperation, label = 'Change browser title') {
  expect(store.getState().snapshot?.aiBusy).toBe(true);
  expect(await typeAndCommit(op, label)).toBeNull();
  const held = store.getState().heldEdits.at(-1)!;
  expect(held).toMatchObject({ phase: 'waiting', label });
  return held;
}

/** "Undo the AI’s changes and apply my edit", for the request the row shows. */
const stopAndApply = (id: number) => store.applyHeld(id, { stopRunId: store.getState().snapshot!.aiRunId! });

const outcomeText = () => saveAnnouncement('working', 'saved', store.getState().aiOutcome);

describe('Save now while the AI waits for an answer (#1281)', () => {
  it('saves the edit without stopping the request, which goes on waiting and then finishes', async () => {
    const { session, orch, about, send } = await setup([
      () => call('q', 'request_clarification', { question: 'Formal or conversational?', choices: ['Formal', 'Conversational'] })
    ]);
    const runId = await send('Offer formal and conversational choices before editing');
    await until(() => statusOf() === 'awaiting-input', 'the clarification');
    store.setState({ snapshot: snapshot() });
    expect(store.getState().runSaveable).toBe(true);
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    expect(heldPrompt(held, true, 'asking', store.getState().runSaveable).actions[0]).toBe('save-now');

    await store.saveHeldNow(held.id);
    expect(store.getState().heldEdits).toEqual([]);
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    // Nothing was stopped: the request still waits for its answer.
    expect(stopCalls).toEqual([]);
    expect(statusOf()).toBe('awaiting-input');
    expect(orch.runId).toBe(runId);
    expect(
      store.getState().toasts.some((t) => (t as { text?: string }).text === 'Your edit is saved. The AI is still waiting for your answer.')
    ).toBe(true);
    const q = orch.conversation!.messages.at(-1)!.questions!.at(-1)!;
    expect(orch.answer(runId, q.id!, 'Formal')).toBe(true);
    await until(() => !orch.busy && statusOf() === null, 'the request to end');
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
  });

  it('keeps an edit of a field the request changed held, saying it waits for the request to end', async () => {
    let aboutId = '';
    const { session, orch, about, send } = await setup([
      () => aiEdit('t', [{ type: 'page.update', pageId: aboutId, seoTitle: 'AI title' }]),
      () => call('q', 'request_clarification', { question: 'Keep going?', choices: ['Yes', 'No'] })
    ]);
    aboutId = about;
    await send('Retitle the About page, then ask');
    await until(() => statusOf() === 'awaiting-input', 'the clarification');
    store.setState({ snapshot: snapshot() });
    // The author saw the AI's title and edited it: stopping would take the AI's title back, so it is not saved early.
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    await store.saveHeldNow(held.id);
    const kept = store.getState().heldEdits[0];
    expect(kept).toMatchObject({ id: held.id, phase: 'waiting', waitsForEnd: true });
    expect(kept.note).toMatch(/once the AI request ends/);
    expect(heldPrompt(kept, true, 'asking', true).actions).toEqual(['stop-apply', 'discard']);
    expect(session.state.pages[about].seo.title).toBe('AI title');
    expect(stopCalls).toEqual([]);
    // Once that request has ended, the edit no longer waits on it: a later request's question may save it.
    const q = orch.conversation!.messages.at(-1)!.questions!.at(-1)!;
    expect(orch.answer(orch.runId!, q.id!, 'Yes')).toBe(true);
    await until(() => !orch.busy && statusOf() === null, 'the request to end');
    expect(store.getState().heldEdits[0]).toMatchObject({ id: held.id, phase: 'waiting' });
    expect(store.getState().heldEdits[0].waitsForEnd).toBeUndefined();
    expect(store.getState().heldEdits[0].note).toBeUndefined();
  });
});

describe('Undo the AI’s changes and apply my edit', () => {
  it('saves an edit typed while a read-only question runs, never holding it or treating the question as an edit (#203)', async () => {
    const g = gate();
    const { session, orch, about, send } = await setup([
      g.turn,
      () => [{ type: 'done', stopReason: 'end', text: 'The title is set.', toolCalls: [] }]
    ]);
    const before = store.aiActivity();
    await send('What is the browser title of About?', 'ask');
    await until(() => statusOf() === 'running', 'the question to start');
    expect(store.getState().runMode).toBe('ask');
    expect(store.getState().snapshot?.aiBusy).toBe(false);
    // Typed after the question started, so a field would check whether the AI had run since it began.
    await typeAndCommit(
      browserTitle(about, 'Typed meanwhile'),
      'Change browser title',
      'Typed meanwhile',
      store.getState().snapshot,
      store.aiActivity() !== before
    );
    expect(store.getState().heldEdits).toEqual([]);
    expect(session.state.pages[about].seo.title).toBe('Typed meanwhile');
    g.release();
    await until(() => !orch.busy && statusOf() === null, 'the question to end');
    expect(store.aiActivity()).toBe(before);
    expect(store.getState().runMode).toBeNull();
    expect(store.getState().aiOutcome).toBeNull();
  });

  it('applies an edit made while the AI waits for an answer, after the request is cancelled (issue #177)', async () => {
    const { session, about, send, dir } = await setup([
      () => call('q', 'request_clarification', { question: 'Formal or conversational?', choices: ['Formal', 'Conversational'] })
    ]);
    const before = session.state.pages[about].seo.title;
    const runId = await send('Offer formal and conversational choices before editing');
    await until(() => statusOf() === 'awaiting-input', 'the clarification');
    store.setState({ snapshot: snapshot() });

    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    expect(held.text).toBe('Meet our design team');
    expect(held.place).toBe('About');
    // Held, not written: the request still owns the project.
    expect(session.state.pages[about].seo.title).toBe(before);

    await stopAndApply(held.id);
    expect(stopCalls).toEqual([runId]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    // One ordinary edit of the author's, which Undo takes back.
    expect(session.historyInfo().entries).toHaveLength(1);
    expect(store.getState().aiOutcome).toMatchObject({ run: 'cancelled', edit: 'saved' });
    expect(outcomeText()).toBe('AI stopped. Your edit was saved');
    await session.close();
    const again = await ProjectSession.open(dir, 'reopen');
    expect(again.state.pages[about].seo.title).toBe('Meet our design team');
    await again.close();
  });

  it('applies an edit to a field the stopped request did not change, and rolls back the request', async () => {
    const g = gate();
    let aboutId = '';
    const { session, about, send } = await setup([
      () => aiEdit('d', [{ type: 'page.update', pageId: aboutId, description: 'Written by the AI' }]),
      g.turn
    ]);
    aboutId = about;
    const original = session.state.pages[about].seo.description;
    await send('Improve the About page');
    await until(() => session.state.pages[about].seo.description === 'Written by the AI', 'the AI edit');
    store.setState({ snapshot: snapshot() });

    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    const applying = stopAndApply(held.id);
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'applying', stopping: true });
    g.release();
    await applying;
    expect(session.state.pages[about].seo.description).toBe(original);
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(store.getState().heldEdits).toEqual([]);
  });

  it('keeps an edit of a field the stopped request had changed, and replaces it only when asked', async () => {
    const g = gate();
    let aboutId = '';
    const { session, about, send } = await setup([
      () => aiEdit('t', [{ type: 'page.update', pageId: aboutId, seoTitle: 'AI title' }]),
      g.turn
    ]);
    aboutId = about;
    await send('Retitle the About page');
    await until(() => session.state.pages[about].seo.title === 'AI title', 'the AI edit');
    store.setState({ snapshot: snapshot() });

    // The author saw the AI's title and edited it.
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    // Rolled back to the title before the request; the author's draft is kept, not written over it.
    expect(session.state.pages[about].seo.title).toBeUndefined();
    const kept = store.getState().heldEdits[0];
    expect(kept).toMatchObject({ phase: 'changed', text: 'Meet our design team', currentText: '' });
    expect(store.getState().aiOutcome).toMatchObject({ run: 'cancelled', edit: 'held' });
    expect(saveAnnouncement('working', 'held', store.getState().aiOutcome)).toBe('AI stopped. Your edit was not applied. Review it below');

    // Something else changes the field after the author reviewed it: replacing it needs a new review.
    await session.apply({ operations: [browserTitle(about, 'Changed again')] }, { label: 'Other', source: 'user' });
    await store.applyHeld(kept.id, { replace: true });
    expect(session.state.pages[about].seo.title).toBe('Changed again');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', currentText: 'Changed again' });

    await store.applyHeld(kept.id, { replace: true });
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(store.getState().heldEdits).toEqual([]);
  });

  it('keeps an edit whose target the stopped request had created, and creates nothing', async () => {
    const g = gate();
    const { session, send } = await setup([() => aiEdit('p', [{ type: 'page.create', title: 'Team' }]), g.turn]);
    await send('Add a team page');
    await until(() => Object.values(session.state.pages).some((p) => p.title === 'Team'), 'the new page');
    const team = Object.values(session.state.pages).find((p) => p.title === 'Team')!.id;
    store.setState({ snapshot: snapshot() });

    const held = await commitWhileBusy(browserTitle(team, 'Our people'));
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    expect(session.state.pages[team]).toBeUndefined();
    expect(Object.values(session.state.pages).some((p) => p.title === 'Team')).toBe(false);
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'gone', note: 'page', text: 'Our people' });
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('holds a typed edit against the project as it was when typing began, so a page the AI removed meanwhile gets it back', async () => {
    const g = gate();
    let aboutId = '';
    let homeId = '';
    const { session, orch, about, send } = await setup([
      () => aiEdit('r', [{ type: 'page.remove', pageId: aboutId, replacementPageId: homeId }]),
      g.turn
    ]);
    aboutId = about;
    homeId = session.state.site.homePageId;
    // Typing begins while About exists.
    const typingBegan = snapshot();
    const runId = await send('Tidy the pages');
    await until(() => statusOf() === 'awaiting-input', 'the page removal review');
    const review = orch.conversation!.messages.at(-1)!.questions!.at(-1)!;
    expect(session.state.pages[about]).toBeDefined();
    expect(review.choices).toEqual(['Keep the page', 'Save a version and delete']);
    expect(orch.answer(runId, review.id!, 'Save a version and delete')).toBe(true);
    await until(() => !session.state.pages[about], 'the AI to remove About');
    store.setState({ snapshot: snapshot() });

    expect(
      await typeAndCommit(browserTitle(about, 'Meet our design team'), 'Change browser title', 'Meet our design team', typingBegan)
    ).toBeNull();
    const held = store.getState().heldEdits[0];
    expect(held).toMatchObject({ phase: 'waiting', place: 'About' });

    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    // Stopping restored About; the edit lands there, never on the page the panel moved on to.
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(session.state.pages[session.state.site.homePageId].seo.title).toBeUndefined();
  });

  it('offers "Apply my edit" after the request ends on its own, and stops nothing', async () => {
    const g = gate();
    let aboutId = '';
    const { session, about, send, orch } = await setup([
      g.turn,
      () => aiEdit('d', [{ type: 'page.update', pageId: aboutId, description: 'Kept by the AI' }])
    ]);
    aboutId = about;
    await send('Describe the About page');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    g.release();
    await until(() => !orch.busy && store.getState().snapshot?.aiBusy === false, 'the request to finish');
    expect(store.getState().aiOutcome?.run).toBe('completed');

    await store.applyHeld(held.id);
    expect(stopCalls).toEqual([]);
    expect(session.state.pages[about].seo.description).toBe('Kept by the AI');
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(store.getState().aiOutcome).toEqual({ run: null, edit: 'saved' });
    expect(outcomeText()).toBe('Your edit was saved');
  });

  it('ignores the stop reply for a draft discarded while the AI was stopping', async () => {
    const g = gate();
    const { session, about, send } = await setup([g.turn]);
    const runId = await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Never mind'));
    const applying = stopAndApply(held.id);
    store.discardHeld(held.id);
    g.release();
    await applying;
    // The request was stopped as asked; the discarded draft was not written when the stop answered.
    expect(stopCalls).toEqual([runId]);
    expect(store.getState().aiOutcome?.run).toBe('cancelled');
    expect(session.state.pages[about].seo.title).toBeUndefined();
    expect(applyCalls).toBe(0);
    expect(store.getState().heldEdits).toEqual([]);
  });

  it('never stops another request from a row held during an earlier one', async () => {
    const first = gate();
    const { session, about, send, orch } = await setup([first.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    first.release();
    await until(() => !orch.busy, 'the first request to finish');
    const second = gate();
    (orch as unknown as { deps: { adapter: () => Promise<unknown> } }).deps.adapter = async () => ({
      adapter: new FakeAdapter([second.turn]),
      model: 'fake',
      provider: 'openai'
    });
    const secondId = await send('Something else');
    store.setState({ snapshot: snapshot() });
    // "Apply my edit" (offered when the row was drawn) stops nothing: the new request keeps working.
    await store.applyHeld(held.id);
    expect(stopCalls).toEqual([]);
    expect(orch.runId).toBe(secondId);
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'waiting', note: 'The AI is working on another request.' });
    expect(session.state.pages[about].seo.title).toBeUndefined();
    // Stopping is only ever for the request the author chose: one that has already ended stops nothing.
    await store.applyHeld(held.id, { stopRunId: 'run_finished' });
    expect(orch.runId).toBe(secondId);
    second.release();
  });

  it('checks again when the project changes between the check and the write', async () => {
    const g = gate();
    const { session, about, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    // Another edit lands after the check: the write is refused as stale, checked again, then made.
    beforeApply = async () =>
      void (await session.apply(
        { operations: [{ type: 'page.update', pageId: about, description: 'Elsewhere' }] },
        { label: 'Other', source: 'user' }
      ));
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    expect(applyCalls).toBe(2);
    expect(session.state.pages[about].seo).toMatchObject({ title: 'Meet our design team', description: 'Elsewhere' });
    expect(store.getState().heldEdits).toEqual([]);
  });

  it('cannot discard an edit whose save is already on its way', async () => {
    const g = gate();
    const { session, about, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    beforeApply = () => {
      expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'applying', writing: true, stopping: false });
      store.discardHeld(held.id);
      expect(store.getState().heldEdits).toHaveLength(1);
    };
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(store.getState().aiOutcome).toMatchObject({ run: 'cancelled', edit: 'saved' });
  });

  it('holds a typed edit whose write main refuses because the AI has just started', async () => {
    const g = gate();
    const { session, about, send } = await setup([g.turn]);
    const idle = snapshot();
    await send('Think about it');
    // The renderer has not heard yet that the AI started.
    store.setState({ snapshot: idle });
    expect(await typeAndCommit(browserTitle(about, 'Meet our design team'), 'Change browser title', 'Meet our design team')).toBeNull();
    expect(applyCalls).toBe(1);
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'waiting', text: 'Meet our design team' });
    store.setState({ snapshot: snapshot() });
    const applying = stopAndApply(store.getState().heldEdits[0].id);
    g.release();
    await applying;
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
  });

  it('reports how a request ended on its own when the stop arrived too late, and still applies the edit', async () => {
    const g = gate();
    const { session, about, send, orch } = await setup([g.turn]);
    const runId = await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    g.release();
    await until(() => !orch.busy, 'the request to finish');
    // The click was for the request the row showed, which has just ended.
    await store.applyHeld(held.id, { stopRunId: runId });
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(store.getState().aiOutcome).toMatchObject({ run: 'no-changes', edit: 'saved' });
  });

  it('applies an edit held while a request ran that ended partial, its changes kept, when the stop arrived too late (#741)', async () => {
    const g = gate();
    // A blank page the request asked to build: kept, but the request is not finished.
    const { session, about, send, orch } = await setup([g.turn, () => aiEdit('p', [{ type: 'page.create', title: 'Pricing' }])]);
    const runId = await send('Build a Pricing page');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    g.release();
    await until(() => !orch.busy, 'the request to finish');
    await store.applyHeld(held.id, { stopRunId: runId });
    expect(store.getState().aiOutcome).toMatchObject({ run: 'partial', edit: 'saved' });
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(true);
  });

  it('keeps the newest of two commits of a field when the older one comes back refused late', async () => {
    const g = gate();
    const { about, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const second = await commitWhileBusy(browserTitle(about, 'Second'));
    // The first commit was sent before the AI started, and its BUSY reply arrives now.
    expect(
      store.holdEdit(snapshot()!, [browserTitle(about, 'First')], 'Change browser title', { seq: second.seq - 1, text: 'First' })
    ).toEqual({ id: null });
    expect(store.getState().heldEdits.map((h) => h.text)).toEqual(['Second']);
    // Not even once the newer one is discarded: the author moved on from the older text.
    store.discardHeld(second.id);
    expect(
      store.holdEdit(snapshot()!, [browserTitle(about, 'First')], 'Change browser title', { seq: second.seq - 1, text: 'First' })
    ).toEqual({ id: null });
    expect(store.getState().heldEdits).toEqual([]);
    // A different field is its own: an older commit of it is held.
    expect(
      store.holdEdit(snapshot()!, [{ type: 'page.update', pageId: about, description: 'Older' }], 'Change page description', {
        seq: second.seq - 1
      })?.id
    ).toEqual(expect.any(Number));
  });

  it('checks an edit typed while the AI ran and has since finished: applied when its field is as seen, kept when not', async () => {
    const g = gate();
    let aboutId = '';
    const { session, about, send, orch } = await setup([
      g.turn,
      () => aiEdit('d', [{ type: 'page.update', pageId: aboutId, seoTitle: 'Kept by the AI' }])
    ]);
    aboutId = about;
    const typingBegan = snapshot();
    await send('Retitle the About page');
    g.release();
    await until(() => !orch.busy && store.getState().snapshot?.aiBusy === false, 'the request to finish');
    // The description was typed from what the author saw; the AI did not change it, so it applies at once.
    expect(
      await typeAndCommit(
        { type: 'page.update', pageId: about, description: 'About us' },
        'Change page description',
        'About us',
        typingBegan,
        true
      )
    ).toBeNull();
    await until(() => store.getState().heldEdits.length === 0, 'the checked edit to save');
    expect(session.state.pages[about].seo.description).toBe('About us');
    // The browser title was typed over what the AI then replaced: it is kept for review, never written blindly.
    expect(
      await typeAndCommit(browserTitle(about, 'Meet our design team'), 'Change browser title', 'Meet our design team', typingBegan, true)
    ).toBeNull();
    await until(() => store.getState().heldEdits[0]?.phase === 'changed', 'the check');
    expect(store.getState().heldEdits[0]).toMatchObject({ currentText: 'Kept by the AI' });
    expect(session.state.pages[about].seo.title).toBe('Kept by the AI');
    expect(stopCalls).toEqual([]);
  });

  it('keeps the draft when the stop reaches a request that had already failed', async () => {
    const g = gate();
    const bad = { type: 'page.update', pageId: 'pg_nope', title: 'X' };
    const { session, about, send, orch } = await setup([
      g.turn,
      () => aiEdit('f1', [bad]),
      () => aiEdit('f2', [bad]),
      () => aiEdit('f3', [bad])
    ]);
    const runId = await send('Rename a page');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    g.release();
    await until(() => !orch.busy, 'the request to fail');
    expect(store.getState().aiOutcome).toMatchObject({ run: 'failed', runId });
    // The click was for that request, which ended failed: whether it undid everything is not known.
    await store.applyHeld(held.id, { stopRunId: runId });
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'failed', text: 'Meet our design team' });
    expect(session.state.pages[about].seo.title).toBeUndefined();
    expect(applyCalls).toBe(0);
    // The author may still choose to apply it, checked as always.
    await store.applyHeld(held.id);
    expect(session.state.pages[about].seo.title).toBe('Meet our design team');
  });

  it('shows the text the author typed, even when the edit stores it inside a structured value', async () => {
    const g = gate();
    const { session, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    const header = session.state.site.shell.header.rootIds[0];
    const op: EditOperation = {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: header,
      prop: 'logo',
      value: { assetId: null, alt: 'Studio logo' }
    };
    expect(await typeAndCommit(op, 'Edit Logo', 'Studio logo')).toBeNull();
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'waiting', text: 'Studio logo', place: 'Header' });
  });

  it('replaces an older held edit of the same field, and keeps edits of other fields', async () => {
    const g = gate();
    const { about, send, session } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await commitWhileBusy(browserTitle(about, 'First'));
    await commitWhileBusy(browserTitle(about, 'Second'));
    await commitWhileBusy({ type: 'page.update', pageId: about, description: 'About us' }, 'Change page description');
    expect(store.getState().heldEdits.map((h) => h.text)).toEqual(['Second', 'About us']);
    const [title, description] = store.getState().heldEdits;
    const applying = stopAndApply(title.id);
    g.release();
    await applying;
    // The other row waits for its own click: one click applies one edit.
    expect(store.getState().heldEdits.map((h) => h.id)).toEqual([description.id]);
    await store.applyHeld(description.id);
    expect(session.state.pages[about].seo).toMatchObject({ title: 'Second', description: 'About us' });
  });

  it('refuses a gesture as before: only typed field edits are held', async () => {
    const g = gate();
    const { about, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    expect(await store.applyOps([{ type: 'page.remove', pageId: about }], 'Delete page About')).toBeNull();
    // A switch or a reset button writes fields too, but nothing was typed: refused, not held.
    expect(await store.applyOps([{ type: 'page.update', pageId: about, noindex: true }], 'Update page settings')).toBeNull();
    // A typed edit that is not one field (a gesture inside a draft) is refused as well.
    expect(
      await typeAndCommit(
        { type: 'page.reorder', pageIds: [...store.getState().snapshot!.state.site.pageOrder].reverse() },
        'Reorder pages'
      )
    ).toBeNull();
    expect(store.getState().heldEdits).toEqual([]);
    // Its name says what becomes of the AI's changes.
    expect(store.getState().toasts.at(-1)?.action?.label).toBe('Stop and undo');
    // Stopped already, its changes being checked and kept (#6943): nothing here undoes them.
    store.setState({ runKeeping: true });
    expect(await store.applyOps([{ type: 'page.remove', pageId: about }], 'Delete page About')).toBeNull();
    expect(store.getState().toasts.at(-1)).toMatchObject({
      text: 'The AI is stopping and its changes are being checked. Edit again in a moment.'
    });
    expect(store.getState().toasts.at(-1)?.action).toBeUndefined();
    store.setState({ runKeeping: false });
    expect(applyCalls).toBe(0);
    g.release();
  });
});

describe('a contact detail changed in one place on a page (#6839)', () => {
  const OLD = 'bookings@spoke.example';
  const NEW = 'repairs@spoke.example';
  let answer: {
    applyDetailEverywhere(departure: StoreState['detailDepartures'][number], to: string): Promise<boolean>;
  };
  let sending: { noteDepartures(opening: string | undefined, saved: ApplyResult): void };
  beforeAll(async () => {
    sending = await import(/* @vite-ignore */ join(process.cwd(), 'src/renderer/src/store/sending.ts'));
    answer = await import(/* @vite-ignore */ join(process.cwd(), 'src/renderer/src/lib/detail-offer.ts'));
  });

  /** The business starter with an email address in Site details, and how often its pages and shared parts say each address. */
  async function withEmail(turns: Turn[] = []) {
    const made = await setup(turns);
    const { session } = made;
    expect(
      (await session.apply({ operations: [{ type: 'site.update', identity: { email: OLD } }] }, { label: 'Email', source: 'user' })).ok
    ).toBe(true);
    store.setState({ snapshot: snapshot() });
    const says = (email: string) => JSON.stringify([session.state.pages, session.state.site.shell]).split(email).length - 1;
    return { ...made, says };
  }
  /** The Contact page's email row given another text, as typing on the page saves it. */
  const footerRow = (state: ProjectState, value: string): EditOperation => {
    const { nodes, rootIds } = state.site.shell.footer;
    const node = nodes[rootIds[0]] as InstanceNode;
    const item = (node.props.contact as Array<{ id: string; label?: unknown }>).find((i) => String(i.label).includes('@'))!;
    return {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: node.id,
      prop: 'contact',
      itemId: item.id,
      field: 'label',
      value
    };
  };
  function emailRow(state: ProjectState, value: string): EditOperation {
    const page = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    for (const node of Object.values(page.nodes)) {
      const items = node.kind === 'instance' ? node.props.items : undefined;
      const item = Array.isArray(items)
        ? (items as Array<{ id: string; value?: unknown }>).find((i) => String(i.value).includes('@'))
        : null;
      if (item)
        return {
          type: 'instance.setProp',
          owner: { kind: 'page', id: page.id },
          nodeId: node.id,
          prop: 'items',
          itemId: item.id,
          field: 'value',
          value
        };
    }
    throw new Error('No email row');
  }
  const departure = () => store.getState().detailDepartures[0];

  it('is offered once it is saved, and taken to every other place as one step Undo takes back', async () => {
    const { session, says } = await withEmail();
    const all = says(OLD);
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    store.setState({ snapshot: snapshot() });
    expect(departure()).toMatchObject({ detail: 'email', from: OLD, opening: `${current!.dir}#1`, revision: session.revision });
    const left = says(OLD);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(all);

    expect(await answer.applyDetailEverywhere(departure(), NEW)).toBe(true);
    expect(store.getState().detailDepartures).toEqual([]);
    expect(says(OLD)).toBe(0);
    expect(says(NEW)).toBe(all);
    expect(session.state.site.identity).toMatchObject({ email: NEW });

    expect((await session.undo()).ok).toBe(true);
    expect(says(OLD)).toBe(left);
    expect(session.state.site.identity).toMatchObject({ email: OLD });
  });

  it('is worked out again when the project moved on, and never takes a value the author was not shown', async () => {
    const { session, about, says } = await withEmail();
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    store.setState({ snapshot: snapshot() });
    // Saved meanwhile, unseen by this window: another edit, which changes nothing offered.
    beforeApply = async () => {
      await session.apply(
        { operations: [{ type: 'page.update', pageId: about, title: 'Our story' }] },
        { label: 'Rename', source: 'user' }
      );
    };
    expect(await answer.applyDetailEverywhere(departure(), NEW)).toBe(true);
    expect(says(OLD)).toBe(0);
    expect(session.state.pages[about].title).toBe('Our story');

    store.setState({ snapshot: snapshot() });
    await typeAndCommit(emailRow(session.state, 'third@spoke.example'), 'Edit email');
    store.setState({ snapshot: snapshot() });
    // The same row typed in again, saved as the button was pressed.
    beforeApply = async () => {
      await session.apply({ operations: [emailRow(session.state, 'fourth@spoke.example')] }, { label: 'Edit email', source: 'user' });
    };
    expect(await answer.applyDetailEverywhere(departure(), 'third@spoke.example')).toBe(false);
    expect(session.state.site.identity).toMatchObject({ email: NEW });
    // Still there, to offer what the row shows now.
    expect(departure()).toMatchObject({ from: NEW });
  });

  it('takes in the places of each edit made while it is offered, the latest save first', async () => {
    const { session, says } = await withEmail();
    await typeAndCommit(emailRow(session.state, 'first@spoke.example'), 'Edit email');
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(footerRow(session.state, NEW), 'Edit footer');
    store.setState({ snapshot: snapshot() });
    const kinds = () => departure().spots.map((s) => s.owner.kind);
    expect(store.getState().detailDepartures).toHaveLength(1);
    expect([kinds()[0], kinds().at(-1)]).toEqual(['shell', 'page']);
    // The footer's address is the latest, so it is the one offered: the row keeps the other.
    expect(await answer.applyDetailEverywhere(departure(), 'first@spoke.example')).toBe(false);
    expect(await answer.applyDetailEverywhere(departure(), NEW)).toBe(true);
    expect(says(OLD)).toBe(0);
    expect(says('first@spoke.example')).toBeGreaterThan(0);
  });

  it('keeps the latest save’s places first when an earlier one is answered after it, and drops another value’s', async () => {
    const { session } = await withEmail();
    const opening = `${current!.dir}#1`;
    const spot = (key: string) => ({ owner: { kind: 'shell' as const, id: 'footer' as const }, nodeId: 'n', key });
    const answered = (revision: number, from: string, key: string) =>
      sending.noteDepartures(opening, { ok: true, revision, departed: [{ detail: 'email', from, spots: [spot(key)] }] });
    answered(session.revision + 2, OLD, 'late');
    answered(session.revision + 1, OLD, 'early');
    expect(departure()).toMatchObject({ revision: session.revision + 2, spots: [spot('late'), spot('early')] });
    answered(session.revision, 'older@spoke.example', 'other');
    expect(departure()).toMatchObject({ from: OLD, spots: [spot('late'), spot('early')] });
    answered(session.revision + 3, NEW, 'next');
    expect(departure()).toMatchObject({ from: NEW, spots: [spot('next')] });
    // Another opening's answer is never this one's.
    sending.noteDepartures('elsewhere', { ok: true, revision: 99, departed: [{ detail: 'telephone', from: '1', spots: [spot('x')] }] });
    expect(store.getState().detailDepartures).toHaveLength(1);
  });

  it('takes in an edit saved as the button was pressed, and says when the project kept changing', async () => {
    const { session, about, says } = await withEmail();
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    store.setState({ snapshot: snapshot() });
    const pressed = departure();
    beforeApply = async () => {
      const r = await session.apply({ operations: [footerRow(session.state, NEW)] }, { label: 'Edit footer', source: 'user' });
      sending.noteDepartures(`${current!.dir}#1`, r);
    };
    expect(await answer.applyDetailEverywhere(pressed, NEW)).toBe(true);
    // Both places follow Site details: its next change reaches them.
    await session.apply(
      { operations: [{ type: 'site.update', identity: { email: 'later@spoke.example' } }] },
      { label: 'L', source: 'user' }
    );
    expect(says(NEW)).toBe(0);

    store.setState({ snapshot: snapshot() });
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    store.setState({ snapshot: snapshot() });
    let n = 0;
    const again = async () => {
      await session.apply({ operations: [{ type: 'page.update', pageId: about, title: `T${++n}` }] }, { label: 'T', source: 'user' });
      beforeApply = again;
    };
    beforeApply = again;
    expect(await answer.applyDetailEverywhere(departure(), NEW)).toBe(false);
    beforeApply = null;
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('was not changed') });
    expect(departure()).toMatchObject({ from: 'later@spoke.example' });
  });

  it('is offered for an edit saved while the AI waits for an answer', async () => {
    const { session, orch, send } = await withEmail([
      () => call('q', 'request_clarification', { question: 'Formal?', choices: ['Formal', 'Casual'] })
    ]);
    await send('Rewrite it');
    await until(() => store.getState().runSaveable, 'the question');
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    await store.saveHeldNow(store.getState().heldEdits.at(-1)!.id);
    expect(store.getState().heldEdits).toEqual([]);
    expect(departure()).toMatchObject({ detail: 'email', from: OLD });
    orch.stop();
  });

  it('keeps the first edit’s places while the address is typed on', async () => {
    const { session, says } = await withEmail();
    await typeAndCommit(emailRow(session.state, 'repairs@'), 'Edit email');
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    store.setState({ snapshot: snapshot() });
    expect(store.getState().detailDepartures).toHaveLength(1);
    expect(await answer.applyDetailEverywhere(departure(), NEW)).toBe(true);
    expect(says(OLD)).toBe(0);
  });

  it('is offered for an edit held while the AI works only once it is saved, and never for the AI’s own', async () => {
    const g = gate();
    const { session, send } = await withEmail([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(emailRow(session.state, NEW), 'Edit email');
    expect(store.getState().detailDepartures).toEqual([]);
    const applying = stopAndApply(store.getState().heldEdits.at(-1)!.id);
    g.release();
    await applying;
    expect(departure()).toMatchObject({ detail: 'email', from: OLD, revision: session.revision });
    const back = await session.apply({ operations: [emailRow(session.state, OLD)] }, { label: 'Back', source: 'user' });
    expect([back.ok, back.departed]).toEqual([true, undefined]);
    const ai = await session.apply({ operations: [emailRow(session.state, NEW)] }, { label: 'AI', source: 'ai' });
    expect([ai.ok, ai.departed]).toEqual([true, undefined]);
  });
});

describe('the labels a page rename leaves behind (#28)', () => {
  /** Rename a page as the Pages panel and the inspector do: a typed edit, committed when the field is left. */
  async function rename(pageId: string, from: string, title: string) {
    let result: Promise<unknown> = Promise.resolve();
    store.commitDraft(store.getState().snapshot, () => void (result = store.renamePage(pageId, from, title)), title);
    await result;
  }

  it('offers them once the rename is saved, from the title the author renamed', async () => {
    const { about, session } = await setup([]);
    await rename(about, 'About', 'Our story');
    expect(session.state.pages[about].title).toBe('Our story');
    // From the revision the rename was saved at: a snapshot from before it does not show it.
    expect(store.getState().renameOffer).toEqual({
      pageId: about,
      from: 'About',
      to: 'Our story',
      route: '/about/',
      opening: `${current!.dir}#1`,
      revision: session.revision
    });
    expect(store.getState().heldEdits).toEqual([]);
    // Renamed again before answering: the labels still say the name before both, and the address is the one from before
    // both too, though it moved in between (#4235).
    expect(
      (await session.apply({ operations: [{ type: 'page.update', pageId: about, route: '/story/' }] }, { label: 'Move', source: 'user' }))
        .ok
    ).toBe(true);
    store.setState({ snapshot: snapshot() });
    await rename(about, 'Our story', 'Our studio');
    expect(store.getState().renameOffer).toMatchObject({ from: 'About', to: 'Our studio', route: '/about/' });
  });

  it('offers a rename held while the AI works only once it is saved, and never one discarded', async () => {
    const g = gate();
    const { about, send, session } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await rename(about, 'About', 'Our story');
    const held = store.getState().heldEdits.at(-1)!;
    expect(held).toMatchObject({ phase: 'waiting', label: 'Rename page About to Our story' });
    // Not saved yet: nothing to offer.
    expect(store.getState().renameOffer).toBeNull();
    store.discardHeld(held.id);
    expect(store.getState().renameOffer).toBeNull();

    await rename(about, 'About', 'Our studio');
    const again = store.getState().heldEdits.at(-1)!;
    expect(store.getState().renameOffer).toBeNull();
    const applying = stopAndApply(again.id);
    g.release();
    await applying;
    expect(session.state.pages[about].title).toBe('Our studio');
    expect(store.getState().renameOffer).toEqual({
      opening: `${current!.dir}#1`,
      pageId: about,
      from: 'About',
      to: 'Our studio',
      route: '/about/',
      revision: session.revision
    });
  });

  it('keeps the address the author saw when the save reports none, as a live session’s guest is told (#4235)', async () => {
    const { about } = await setup([]);
    const { project } = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<object> } } } })
      .window.builder;
    const apply = project.apply;
    project.apply = async (...args) => ({ ...(await apply(...args)), results: [{}] });
    try {
      await rename(about, 'About', 'Our story');
    } finally {
      project.apply = apply;
    }
    expect(store.getState().renameOffer).toMatchObject({ to: 'Our story', route: '/about/' });
  });

  it('takes the offer’s address from the save, not from the page as an unfinished AI request had it (#4235)', async () => {
    const g = gate();
    const { about, send } = await setup([g.turn]);
    await send('Think about it');
    // The page as the author sees it while the request works: at an address that stopping it takes back.
    const seen = snapshot()!;
    seen.state.pages[about].route = '/temp/';
    store.setState({ snapshot: seen });
    await rename(about, 'About', 'Our story');
    const applying = stopAndApply(store.getState().heldEdits.at(-1)!.id);
    g.release();
    await applying;
    expect(store.getState().renameOffer).toMatchObject({ to: 'Our story', route: '/about/' });
  });

  it('offers a rename main held back because the AI had just started, once it is saved', async () => {
    const g = gate();
    const { session, about, send } = await setup([g.turn]);
    const idle = snapshot();
    await send('Think about it');
    // The renderer has not heard yet that the AI started: main answers that it is busy, and the rename is held then.
    store.setState({ snapshot: idle });
    await rename(about, 'About', 'Our story');
    expect(applyCalls).toBe(1);
    const held = store.getState().heldEdits.at(-1)!;
    expect(held).toMatchObject({ phase: 'waiting', label: 'Rename page About to Our story' });
    expect(store.getState().renameOffer).toBeNull();
    store.setState({ snapshot: snapshot() });
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    expect(session.state.pages[about].title).toBe('Our story');
    expect(store.getState().renameOffer).toMatchObject({ pageId: about, from: 'About', to: 'Our story', revision: session.revision });
  });

  it('gives the offer only to the rename itself, never to another edit of the page held while it commits', async () => {
    const g = gate();
    const { about, send } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await rename(about, 'About', 'Our story');
    await commitWhileBusy(browserTitle(about, 'Meet the team'));
    const [title, seo] = store.getState().heldEdits as Array<Held & { rename?: unknown }>;
    expect(title.rename).toMatchObject({ pageId: about, to: 'Our story' });
    expect(seo.rename).toBeUndefined();
    g.release();
  });

  it('keeps each held rename’s offer with it: another page’s discarded, or a refused rename of the same page, takes nothing', async () => {
    const g = gate();
    const { about, send, session } = await setup([g.turn]);
    const contact = Object.values(session.state.pages).find((p) => p.title === 'Contact')!.id;
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await rename(about, 'About', 'Our story');
    const kept = store.getState().heldEdits.at(-1)!;
    await rename(contact, 'Contact', 'Visit us');
    store.discardHeld(store.getState().heldEdits.at(-1)!.id);
    g.release();
    await until(() => store.getState().snapshot?.aiBusy === false && statusOf() === null, 'the request to end');
    store.setState({ snapshot: snapshot() });
    // A title the project refuses is not held: the held rename of the same page keeps its own offer.
    await rename(about, 'About', '');
    expect(store.getState().heldEdits.map((h) => h.id)).toEqual([kept.id]);
    await store.applyHeld(kept.id);
    expect(session.state.pages[about].title).toBe('Our story');
    expect(store.getState().renameOffer).toMatchObject({ pageId: about, from: 'About', to: 'Our story' });
  });

  it('offers a rename typed while the AI ran and checked once it had ended', async () => {
    const { about, session } = await setup([]);
    const base = store.getState().snapshot;
    // The AI ran while the author typed; the edit is checked against what they saw, then saved.
    let result: Promise<unknown> = Promise.resolve();
    store.commitDraft(base, () => void (result = store.renamePage(about, 'About', 'Our story')), 'Our story', { check: true });
    await result;
    await until(
      () => session.state.pages[about].title === 'Our story' && store.getState().heldEdits.length === 0,
      'the checked rename to be saved'
    );
    expect(store.getState().renameOffer).toMatchObject({ pageId: about, from: 'About', to: 'Our story' });
  });

  it('offers the labels of a title changed elsewhere that the rename replaced, as well as the author’s', async () => {
    const { session, about } = await setup([]);
    const header = session.state.site.shell.header;
    const menu = header.nodes[header.rootIds[0]] as unknown as { id: string; props: { links: Array<{ id: string; label: string }> } };
    const aboutLink = menu.props.links.find((l) => l.label === 'About')!;
    const base = snapshot();
    // While the author types, the title and its header link are changed somewhere else.
    await session.apply(
      {
        operations: [
          { type: 'page.update', pageId: about, title: 'Team' },
          {
            type: 'instance.setProp',
            owner: { kind: 'shell', id: 'header' },
            nodeId: menu.id,
            prop: 'links',
            itemId: aboutLink.id,
            field: 'label',
            value: 'Team'
          }
        ]
      },
      { label: 'Elsewhere', source: 'user' }
    );
    store.setState({ snapshot: snapshot() });
    let result: Promise<unknown> = Promise.resolve();
    store.commitDraft(base, () => void (result = store.renamePage(about, 'About', 'Our story')), 'Our story');
    await result;
    const held = store.getState().heldEdits.at(-1)!;
    expect(held).toMatchObject({ phase: 'changed', currentText: 'Team' });
    expect(store.getState().renameOffer).toBeNull();
    await store.applyHeld(held.id, { replace: true });
    expect(session.state.pages[about].title).toBe('Our story');
    expect(store.getState().renameOffer).toMatchObject({
      pageId: about,
      from: 'About',
      also: 'Team',
      to: 'Our story',
      revision: session.revision
    });
  });

  it('offers nothing for a rename that was refused', async () => {
    const { about } = await setup([]);
    await rename(about, 'About', '');
    expect(store.getState().renameOffer).toBeNull();
  });

  /** The header's menu link to the page, and a save of another page made where this window has not heard of it yet. */
  const headerLink = (session: ProjectSession, pageId: string) => {
    const header = session.state.site.shell.header;
    const menu = header.nodes[header.rootIds[0]] as unknown as {
      props: { links: Array<{ id: string; label: string; link: { target?: string } }> };
    };
    return menu.props.links.find((l) => l.link?.target === pageId)!;
  };
  const elsewhere = (session: ProjectSession, operations: EditOperation[]) =>
    session.apply({ operations }, { label: 'Elsewhere', source: 'user' });

  it('updates the labels the author picked after a save they had not seen yet, quietly (#3107)', async () => {
    const { about, session } = await setup([]);
    const contact = Object.values(session.state.pages).find((p) => p.title === 'Contact')!.id;
    const menuId = session.state.site.shell.header.rootIds[0];
    await rename(about, 'About', 'Our story');
    store.setState({ snapshot: snapshot() });
    const offer = store.getState().renameOffer!;
    // The card as the author answers it: the labels read from the project this window has, and only the header link picked.
    const shown = store.getState().snapshot!;
    const all = renameLabels(shown.state, about, 'About');
    const picked = all.filter((l) => l.key === `header:${menuId}:${headerLink(session, about).id}`);
    expect(picked).toHaveLength(1);
    // An unrelated save lands first (a field left for the button, a redirect added): the project has moved on.
    await elsewhere(session, [{ type: 'page.update', pageId: contact, title: 'Visit us' }]);
    expect(session.revision).toBeGreaterThan(shown.revision);
    expect(await store.updateRenameLabels(offer, picked, shown.revision)).toBe(true);
    expect(headerLink(session, about).label).toBe('Our story');
    // What the author left unticked keeps saying the old name.
    expect(renameLabels(session.state, about, 'About').map((l) => l.key)).toEqual(all.filter((l) => l !== picked[0]).map((l) => l.key));
    expect(session.historyInfo().undoLabel).toBe('Update label to match page title');
    expect(store.getState().renameOffer).toBeNull();
    expect(store.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);
  });

  it('never updates a picked label rewritten meanwhile, nor any once the page is renamed again (#3107)', async () => {
    const { about, session } = await setup([]);
    const menuId = session.state.site.shell.header.rootIds[0];
    const link = headerLink(session, about);
    // The header link says a title changed elsewhere while the author typed: both old names are offered.
    await elsewhere(session, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'header' },
        nodeId: menuId,
        prop: 'links',
        itemId: link.id,
        field: 'label',
        value: 'Team'
      }
    ]);
    await rename(about, 'About', 'Our story');
    store.setState({ snapshot: snapshot(), renameOffer: { ...store.getState().renameOffer!, also: 'Team' } });
    const offer = store.getState().renameOffer!;
    const shown = store.getState().snapshot!;
    const picked = renameLabels(shown.state, about, ['About', 'Team']).filter((l) => l.key.startsWith('header:'));
    expect(picked.map((l) => l.text)).toEqual(['Team']);
    // Rewritten meanwhile to the other old name: still on offer, but not the label the author said yes to.
    await elsewhere(session, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'header' },
        nodeId: menuId,
        prop: 'links',
        itemId: link.id,
        field: 'label',
        value: 'About'
      }
    ]);
    const revision = session.revision;
    expect(await store.updateRenameLabels(offer, picked, shown.revision)).toBe(false);
    expect(headerLink(session, about).label).toBe('About');
    expect(session.revision).toBe(revision);

    // Renamed again before the answer reached the project: the name the author said yes to is not written anywhere.
    await rename(about, 'Our story', 'Our studio');
    store.setState({ snapshot: snapshot() });
    const again = store.getState().renameOffer!;
    const before = store.getState().snapshot!;
    const offered = renameLabels(before.state, about, again.from);
    expect(offered.length).toBeGreaterThan(0);
    await elsewhere(session, [{ type: 'page.update', pageId: about, title: 'Team' }]);
    const after = session.revision;
    expect(await store.updateRenameLabels(again, offered, before.revision)).toBe(false);
    expect(session.revision).toBe(after);
    expect(store.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);
  });

  it('keeps the offer while the author is out of the page editor, for any workspace, for back there (#4085)', async () => {
    const { about, session } = await setup([]);
    for (const workspace of ['site', 'seo', 'posts']) {
      // Renamed again before answering: the labels still say the name before every rename.
      await rename(about, session.state.pages[about].title, `Our story ${workspace}`);
      const offer = store.getState().renameOffer!;
      expect(offer).toMatchObject({ from: 'About', to: `Our story ${workspace}` });
      expect(renameLabels(session.state, about, offer.from)).toHaveLength(2);
      store.setState({ workspace });
      expect(store.getState().renameOffer).toBe(offer);
      // Back in the page editor, it is there to answer.
      store.setState({ workspace: null, snapshot: snapshot() });
      expect(store.getState().renameOffer).toBe(offer);
    }
  });

  it('updates the picked labels that still say the old name after a visit to Site settings, from the project as it is then (#4085)', async () => {
    const { about, session } = await setup([]);
    const contact = Object.values(session.state.pages).find((p) => p.title === 'Contact')!.id;
    await rename(about, 'About', 'Our story');
    const offer = store.getState().renameOffer!;
    const left = renameLabels(session.state, about, 'About');
    expect(left.map((l) => l.key.split(':')[0])).toEqual(['header', 'footer']);
    // Site settings, a change saved there, then Close: the project has moved on from the revision the rename was saved at.
    store.setState({ workspace: 'site' });
    await elsewhere(session, [{ type: 'page.update', pageId: contact, title: 'Visit us' }]);
    store.setState({ snapshot: snapshot() });
    // Not answered from there: the card is out of sight.
    const away = session.revision;
    expect(await store.updateRenameLabels(offer, left, away)).toBe(false);
    expect(session.revision).toBe(away);
    store.setState({ workspace: null });
    expect(store.getState().renameOffer).toBe(offer);
    expect(session.revision).toBeGreaterThan(offer.revision);
    // The card as it is then: the labels read from the project as it is, all but the header link picked, and answered
    // against it in one save.
    const shown = store.getState().snapshot!;
    const offered = renameLabels(shown.state, about, offer.from);
    expect(offered.map((l) => l.key)).toEqual(left.map((l) => l.key));
    const picked = offered.filter((l) => !l.key.startsWith('header:'));
    const calls = applyCalls;
    expect(await store.updateRenameLabels(offer, picked, shown.revision)).toBe(true);
    expect(applyCalls - calls).toBe(1);
    expect(sentBatches.at(-1)).toEqual({ operations: picked.map((l) => l.op), expectedRevision: shown.revision });
    expect(renameLabels(session.state, about, 'About').map((l) => l.key)).toEqual(
      offered.filter((l) => l.key.startsWith('header:')).map((l) => l.key)
    );
    expect(headerLink(session, about).label).toBe('About');
    expect(session.historyInfo().undoLabel).toBe('Update label to match page title');
    expect(store.getState().renameOffer).toBeNull();
    expect(store.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);
  });

  it('finishes an answer on its way when the author leaves the page editor, leaving a label rewritten meanwhile (#4085)', async () => {
    const { about, session } = await setup([]);
    const menuId = session.state.site.shell.header.rootIds[0];
    await rename(about, 'About', 'Our story');
    store.setState({ snapshot: snapshot() });
    const offer = store.getState().renameOffer!;
    const shown = store.getState().snapshot!;
    const picked = renameLabels(shown.state, about, 'About');
    const footer = picked.find((l) => l.key.startsWith('footer:'))!;
    // Update is pressed, then Site settings opened while a save elsewhere rewrites the header link before it lands.
    beforeApply = async () => {
      store.setState({ workspace: 'site' });
      await elsewhere(session, [
        {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: 'header' },
          nodeId: menuId,
          prop: 'links',
          itemId: headerLink(session, about).id,
          field: 'label',
          value: 'Who we are'
        }
      ]);
    };
    expect(await store.updateRenameLabels(offer, picked, shown.revision)).toBe(true);
    expect(headerLink(session, about).label).toBe('Who we are');
    expect(renameLabels(session.state, about, 'About').map((l) => l.key)).not.toContain(footer.key);
    expect(session.historyInfo().undoLabel).toBe('Update label to match page title');
    expect(store.getState().renameOffer).toBeNull();
    expect(store.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);
  });

  it('never retries an answer on its way once a newer rename’s offer has taken its place (#4085)', async () => {
    const { about, session } = await setup([]);
    const contact = Object.values(session.state.pages).find((p) => p.title === 'Contact')!.id;
    await rename(about, 'About', 'Our story');
    store.setState({ snapshot: snapshot() });
    const offer = store.getState().renameOffer!;
    const shown = store.getState().snapshot!;
    const picked = renameLabels(shown.state, about, 'About');
    // Update is pressed; before it lands, a save elsewhere moves the project on and Contact is renamed, whose offer
    // replaces this one.
    beforeApply = async () => {
      await elsewhere(session, [{ type: 'page.update', pageId: about, seoTitle: 'Our story, told' }]);
      await rename(contact, 'Contact', 'Visit us');
    };
    expect(await store.updateRenameLabels(offer, picked, shown.revision)).toBe(false);
    expect(renameLabels(session.state, about, 'About').map((l) => l.key)).toEqual(picked.map((l) => l.key));
    expect(store.getState().renameOffer).toMatchObject({ pageId: contact, from: 'Contact', to: 'Visit us' });
    expect(store.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);
  });

  it('offers the labels of a page renamed beside a post’s preview, which is on the canvas (#3107)', async () => {
    const { about } = await setup([]);
    const preview = {
      workspace: null,
      post: { collectionId: 'posts', entryId: 'p1' },
      postView: 'preview',
      mode: 'preview'
    } as unknown as Partial<StoreState>;
    store.setState(preview);
    await rename(about, 'About', 'Our story');
    expect(store.getState().renameOffer).toMatchObject({ to: 'Our story' });
    // Back to the page from the preview: still the page editor.
    store.setState({ postView: 'write', mode: 'edit', post: null } as unknown as Partial<StoreState>);
    expect(store.getState().renameOffer).toMatchObject({ to: 'Our story' });
  });

  it('keeps the offer of a rename saved once the author has left the page editor, for any workspace, for back there (#4085)', async () => {
    const { about, session } = await setup([]);
    for (const workspace of ['site', 'seo', 'posts']) {
      store.setState({ workspace: null, renameOffer: null, snapshot: snapshot() });
      const from = session.state.pages[about].title;
      // The rename is on its way when the author opens the workspace (the title field is left for it).
      beforeApply = () => store.setState({ workspace });
      await rename(about, from, `Our story ${workspace}`);
      expect(session.state.pages[about].title).toBe(`Our story ${workspace}`);
      expect(store.getState().renameOffer).toEqual({
        opening: `${current!.dir}#1`,
        pageId: about,
        from,
        to: `Our story ${workspace}`,
        route: '/about/',
        revision: session.revision
      });
    }
  });

  it('keeps the offer of a rename held while the AI worked and saved once the author has left the page editor (#4085)', async () => {
    const g = gate();
    const { about, send, session } = await setup([g.turn]);
    await send('Think about it');
    store.setState({ snapshot: snapshot() });
    await rename(about, 'About', 'Our story');
    const held = store.getState().heldEdits.at(-1)!;
    expect(held).toMatchObject({ phase: 'waiting', label: 'Rename page About to Our story' });
    store.setState({ workspace: 'site' });
    const applying = stopAndApply(held.id);
    g.release();
    await applying;
    expect(session.state.pages[about].title).toBe('Our story');
    expect(store.getState().renameOffer).toEqual({
      opening: `${current!.dir}#1`,
      pageId: about,
      from: 'About',
      to: 'Our story',
      route: '/about/',
      revision: session.revision
    });
  });

  it('keeps a refusal of a choice the project moved on from to the workspace it was made in (#3107)', async () => {
    const { about, session } = await setup([]);
    const stale = session.revision;
    await elsewhere(session, [{ type: 'page.update', pageId: about, title: 'Team' }]);
    store.setState({ toasts: [{ id: -1, text: 'Something else went wrong.', kind: 'error' }] as unknown as StoreState['toasts'] });
    expect(await store.commitOps([{ type: 'page.update', pageId: about, title: 'Our story' }], 'Rename', undefined, stale)).toBeNull();
    const refusal = () => store.getState().toasts.filter((t) => t.text === STALE);
    expect(refusal()).toMatchObject([{ kind: 'error', here: true }]);
    // Said where the choice was made, it stays there: a new project snapshot keeps it.
    store.setState({ snapshot: snapshot() });
    expect(refusal()).toHaveLength(1);
    store.setState({ workspace: 'site' });
    expect(refusal()).toEqual([]);
    // Any other error is left for the author to dismiss.
    expect(store.getState().toasts.map((t) => t.text)).toEqual(['Something else went wrong.']);
  });

  it('shows a refusal that arrives once the author has left only as long as a passing notice (#3107)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { about, session } = await setup([]);
      const stale = session.revision;
      await elsewhere(session, [{ type: 'page.update', pageId: about, title: 'Team' }]);
      // The author leaves for Site settings while the choice is on its way.
      beforeApply = () => store.setState({ workspace: 'site' });
      expect(await store.commitOps([{ type: 'page.update', pageId: about, title: 'Our story' }], 'Rename', undefined, stale)).toBeNull();
      const refusal = () => store.getState().toasts.filter((t) => t.text === STALE);
      expect(refusal()).toHaveLength(1);
      expect(refusal()[0].here).toBeUndefined();
      vi.advanceTimersByTime(4000);
      expect(refusal()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

const STALE = 'The project changed while you were choosing. Choose again.';

describe('Orchestrator.stopRun', () => {
  it('resolves only after the request is rolled back, and never reports it running again', async () => {
    const statuses: RunStatus[] = [];
    const { session, send, orch } = await setup([
      () => aiEdit('p', [{ type: 'page.create', title: 'Temporary' }]),
      () => call('q', 'request_clarification', { question: 'Formal or conversational?', choices: ['Formal', 'Conversational'] })
    ]);
    const runId = await send('Add a page, then ask');
    await until(() => statusOf() === 'awaiting-input', 'the clarification');
    // There is something to roll back.
    expect(Object.values(session.state.pages).some((p) => p.title === 'Temporary')).toBe(true);
    const unsubscribe = store.useStore.subscribe((s, prev) => {
      if (s.runStatus !== prev.runStatus && s.runStatus) statuses.push(s.runStatus);
    });
    const r = await orch.stopRun(runId);
    unsubscribe();
    expect(r).toEqual({ stopped: true, status: 'cancelled' });
    expect(orch.busy).toBe(false);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Temporary')).toBe(false);
    expect(statuses).toEqual(['stopping']);
  });

  it('leaves a request alone when asked to stop another one', async () => {
    const g = gate();
    const { send, orch } = await setup([g.turn]);
    const runId = await send('Think about it');
    expect(await orch.stopRun('run_someother')).toEqual({ stopped: false });
    expect(orch.busy).toBe(true);
    expect(orch.runId).toBe(runId);
    g.release();
    await until(() => !orch.busy, 'the request to finish');
    // It finished on its own, not cancelled.
    expect(store.getState().aiOutcome?.run).toBe('no-changes');
    expect(await orch.stopRun(runId)).toEqual({ stopped: false });
  });

  it('ends a request whose rollback fails, and applies no held edit over what it could not undo', async () => {
    const g = gate();
    const { session, about, send, orch } = await setup([() => aiEdit('p', [{ type: 'page.create', title: 'Temporary' }]), g.turn]);
    await send('Add a page');
    await until(() => Object.values(session.state.pages).some((p) => p.title === 'Temporary'), 'the AI edit');
    store.setState({ snapshot: snapshot() });
    const held = await commitWhileBusy(browserTitle(about, 'Meet our design team'));
    (session as unknown as { abortRun: () => Promise<never> }).abortRun = () => Promise.reject(new Error('disk full'));
    const quiet = console.error;
    console.error = () => undefined;
    try {
      const applying = stopAndApply(held.id);
      g.release();
      await applying;
    } finally {
      console.error = quiet;
    }
    // Nothing waits on "Stopping AI…": the request ended, and the app was told it is idle.
    expect(orch.busy).toBe(false);
    expect(statusOf()).toBeNull();
    expect(store.getState().snapshot?.aiBusy).toBe(false);
    // The draft is kept for the author to decide, and nothing was written.
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'failed', text: 'Meet our design team' });
    expect(applyCalls).toBe(0);
    expect(store.getState().aiOutcome).toMatchObject({ run: 'failed', edit: 'held' });
  });

  it('never reports a request stopped while preparing as running', async () => {
    const statuses: RunStatus[] = [];
    const { send, orch } = await setup([]);
    // Preparing (finding the model) takes a moment, and the stop comes during it.
    const deps = (orch as unknown as { deps: { adapter: () => Promise<unknown> } }).deps;
    const adapter = deps.adapter;
    deps.adapter = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return adapter();
    };
    const unsubscribe = store.useStore.subscribe((s, prev) => {
      if (s.runStatus !== prev.runStatus && s.runStatus) statuses.push(s.runStatus);
    });
    const runId = await send('Think about it');
    const r = await orch.stopRun(runId);
    unsubscribe();
    expect(r).toEqual({ stopped: true, status: 'cancelled' });
    expect(statuses).not.toContain('running');
  });
});

describe('a field changed somewhere else while it was typed (#82)', () => {
  const description = (pageId: string, value: string): EditOperation => ({ type: 'page.update', pageId, description: value });
  /** The page's document on disk, as another editor would open it. */
  const pageFile = (dir: string, pageId: string) => join(dir, 'siteorigin', 'pages', `${pageId}.json`);
  /** Save the page's document from another editor: `change` edits it as parsed JSON. */
  function saveOutside(dir: string, pageId: string, change: (page: { title: string; seo: Record<string, unknown> }) => void) {
    const page = JSON.parse(readFileSync(pageFile(dir, pageId), 'utf8'));
    change(page);
    writeFileSync(pageFile(dir, pageId), JSON.stringify(page, null, 2) + '\n');
  }
  const onDisk = (dir: string, pageId: string) =>
    JSON.parse(readFileSync(pageFile(dir, pageId), 'utf8')) as { title: string; seo: Record<string, unknown> };
  /** The file watcher's part: the project reads the file, and this window hears of it. */
  async function watcherDelivers(session: ProjectSession) {
    expect((await session.reloadFromDisk()).ok).toBe(true);
    store.setState({ snapshot: snapshot() });
  }
  /** Every held edit that appears, even for a moment. */
  function heldSeen() {
    const seen: Held[] = [];
    const off = store.useStore.subscribe((st) => seen.push(...st.heldEdits));
    return { seen, off };
  }

  it('keeps both the value saved outside the app and the typed text when the same field changed, until the author chooses', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    // The author starts typing in Home's description.
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.description = 'Written in another editor'));
    await watcherDelivers(session);
    // Tab out: the draft commits against the project as it was when typing began.
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);

    // Nothing was written over the external value...
    expect(session.state.pages[home].seo.description).toBe('Written in another editor');
    expect(onDisk(dir, home).seo.description).toBe('Written in another editor');
    // ...and the typed text is kept beside it, for the author to choose.
    const held = store.getState().heldEdits;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      phase: 'changed',
      cause: 'elsewhere',
      text: 'Typed in the inspector',
      currentText: 'Written in another editor'
    });
    // Held before anything was sent, and not an AI matter: the toolbar's account of the AI is left alone.
    expect(applyCalls).toBe(0);
    expect(store.getState().aiOutcome).toBeNull();

    // Changed outside once more before the author chose: replacing it needs a new look.
    saveOutside(dir, home, (p) => (p.seo.description = 'Saved again in another editor'));
    await watcherDelivers(session);
    await store.applyHeld(held[0].id, { replace: true });
    expect(onDisk(dir, home).seo.description).toBe('Saved again in another editor');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', currentText: 'Saved again in another editor' });

    // Replace with my edit: written over the reviewed value, as an ordinary edit.
    await store.applyHeld(held[0].id, { replace: true });
    expect(store.getState().heldEdits).toEqual([]);
    expect(session.state.pages[home].seo.description).toBe('Typed in the inspector');
    expect(onDisk(dir, home).seo.description).toBe('Typed in the inspector');
    expect(store.getState().aiOutcome).toBeNull();
  });

  it('keeps the external value when the author discards the typed text', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.description = 'Written in another editor'));
    await watcherDelivers(session);
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    store.discardHeld(store.getState().heldEdits[0].id);
    expect(store.getState().heldEdits).toEqual([]);
    expect(onDisk(dir, home).seo.description).toBe('Written in another editor');
  });

  it('merges the typed text with a change to another field saved outside the app, with nothing held', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.title = 'Title from another editor'));
    await watcherDelivers(session);
    // This window has heard of the change, so the typed text is checked against it.
    expect(store.getState().snapshot!.revision).toBeGreaterThan(base!.revision);
    const { seen, off } = heldSeen();
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    off();
    expect(seen).toEqual([]);
    expect(session.state.pages[home].seo).toMatchObject({ title: 'Title from another editor', description: 'Typed in the inspector' });
    expect(onDisk(dir, home).seo).toMatchObject({ title: 'Title from another editor', description: 'Typed in the inspector' });
  });

  it('checks the typed text against a file saved outside the app that the app has not read yet', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // Saved just before Tab: the watcher has not fired, so neither the project nor this window knows of it.
    saveOutside(dir, home, (p) => (p.seo.description = 'Written in another editor'));
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(onDisk(dir, home).seo.description).toBe('Written in another editor');
    expect(session.state.pages[home].seo.description).toBe('Written in another editor');
    expect(store.getState().heldEdits[0]).toMatchObject({
      phase: 'changed',
      cause: 'elsewhere',
      text: 'Typed in the inspector',
      currentText: 'Written in another editor'
    });
    // The project carries on: the next edit is saved, beside the value saved outside the app.
    await typeAndCommit(browserTitle(home, 'Later title'), 'Change browser title', 'Later title', store.getState().snapshot);
    expect(onDisk(dir, home).seo).toMatchObject({ title: 'Later title', description: 'Written in another editor' });
  });

  it('merges with a change to another field saved outside the app that the app has not read yet', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.title = 'Title from another editor'));
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(store.getState().heldEdits).toEqual([]);
    expect(onDisk(dir, home).seo).toMatchObject({ title: 'Title from another editor', description: 'Typed in the inspector' });
  });

  it('checks the typed text against the project itself when this window has not heard of the change yet', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.description = 'Written in another editor'));
    // The project read the file, but its new snapshot has not reached this window.
    expect((await session.reloadFromDisk()).ok).toBe(true);
    expect(store.getState().snapshot?.revision).toBe(base?.revision);
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(onDisk(dir, home).seo.description).toBe('Written in another editor');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', cause: 'elsewhere', currentText: 'Written in another editor' });
  });

  it('saves the typed text when only the author changed something else meanwhile', async () => {
    const { session, about } = await setup([]);
    const base = store.getState().snapshot;
    await typeAndCommit(browserTitle(about, 'Other field'), 'Change browser title', 'Other field', base);
    store.setState({ snapshot: snapshot() });
    const { seen, off } = heldSeen();
    await typeAndCommit(description(about, 'Typed meanwhile'), 'Change description', 'Typed meanwhile', base);
    off();
    expect(seen).toEqual([]);
    expect(session.state.pages[about].seo).toMatchObject({ title: 'Other field', description: 'Typed meanwhile' });
  });

  it('saves the typed text over the author’s own save of the same field that this window had not heard of yet', async () => {
    const { session, about } = await setup([]);
    const before = store.getState().snapshot;
    // Saved from this window; its snapshot has not arrived when the author starts typing in the field again.
    await typeAndCommit(description(about, 'First words'), 'Change description', 'First words', before);
    const { seen, off } = heldSeen();
    // Only the author's own save changed the field since typing began, so writing over it loses nothing they did not see.
    await typeAndCommit(description(about, 'Second words'), 'Change description', 'Second words', before);
    off();
    expect(seen).toEqual([]);
    expect(session.state.pages[about].seo.description).toBe('Second words');
  });

  it('holds the typed text when the field was changed by anything other than the author’s own last save of it', async () => {
    const { session, about } = await setup([]);
    const before = store.getState().snapshot;
    await typeAndCommit(description(about, 'First words'), 'Change description', 'First words', before);
    // Changed again since the author's own save, by someone else.
    await session.apply({ operations: [description(about, 'Someone else’s words')] }, { label: 'Other', source: 'user' });
    await typeAndCommit(description(about, 'Typed'), 'Change description', 'Typed', before);
    expect(session.state.pages[about].seo.description).toBe('Someone else’s words');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', cause: 'elsewhere', currentText: 'Someone else’s words' });
  });

  it('checks the typed text again when anything else changed before the author’s own save of the field', async () => {
    const { session, about } = await setup([]);
    const before = store.getState().snapshot;
    // Something else lands first (a route a link names could be one), then the author's own save of the field.
    await session.apply({ operations: [browserTitle(about, 'Changed elsewhere')] }, { label: 'Other', source: 'user' });
    await typeAndCommit(description(about, 'First words'), 'Change description', 'First words', before);
    expect(session.state.pages[about].seo.description).toBe('First words');
    // Typed from the project as it was before both: the author's own save is not the only change since.
    await typeAndCommit(description(about, 'Second words'), 'Change description', 'Second words', before);
    expect(session.state.pages[about].seo.description).toBe('First words');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', cause: 'elsewhere', currentText: 'First words' });
  });

  it('checks a typed edit built on a revision of its own, as the image focus fields build theirs', async () => {
    const { session, about } = await setup([]);
    const base = store.getState().snapshot;
    await session.apply({ operations: [description(about, 'Changed elsewhere')] }, { label: 'Other', source: 'user' });
    store.setState({ snapshot: snapshot() });
    // The editor reads the field as it is now and builds on that revision, as a typed coordinate does.
    let done: Promise<unknown> = Promise.resolve();
    store.commitDraft(
      base,
      () => void (done = store.applyOps([description(about, 'Typed')], 'Change description', undefined, session.revision)),
      'Typed'
    );
    await done;
    expect(session.state.pages[about].seo.description).toBe('Changed elsewhere');
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', cause: 'elsewhere', currentText: 'Changed elsewhere' });
  });

  it('waits for the author when the text was typed over something other than what the project held then', async () => {
    const { session, about } = await setup([]);
    const base = store.getState().snapshot;
    // The page showed older text than the project held when editing began: nothing to compare tells it apart, so
    // the edit is shown to the author rather than saved over text they never saw.
    let done: Promise<unknown> = Promise.resolve();
    store.commitDraft(
      base,
      () => void (done = store.applyOps([description(about, 'Typed on the page')], 'Edit text')),
      'Typed on the page',
      {
        review: true,
        shown: 'What the page showed'
      }
    );
    await done;
    expect(applyCalls).toBe(0);
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'changed', cause: 'elsewhere', text: 'Typed on the page' });
    expect(session.state.pages[about].seo.description).not.toBe('Typed on the page');
    // Unless the field holds just what the page showed.
    store.discardHeld(store.getState().heldEdits[0].id);
    const shown = session.state.pages[about].seo.description ?? '';
    store.commitDraft(
      base,
      () => void (done = store.applyOps([description(about, 'Typed on the page')], 'Edit text')),
      'Typed on the page',
      {
        review: true,
        shown
      }
    );
    await done;
    expect(session.state.pages[about].seo.description).toBe('Typed on the page');
  });

  it('never writes the typed text unchecked when the project cannot be read to check it', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    saveOutside(dir, home, (p) => (p.seo.description = 'Written in another editor'));
    // The project read the file; this window has not heard, and asking for the project fails.
    expect((await session.reloadFromDisk()).ok).toBe(true);
    const bridge = (globalThis as unknown as { window: { builder: { project: { snapshot: () => Promise<unknown> } } } }).window.builder
      .project;
    const snapshotOf = bridge.snapshot;
    bridge.snapshot = () => Promise.reject(new Error('The editor is not answering'));
    try {
      await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    } finally {
      bridge.snapshot = snapshotOf;
    }
    expect(onDisk(dir, home).seo.description).toBe('Written in another editor');
    const held = store.getState().heldEdits[0];
    expect(held).toMatchObject({ phase: 'failed', cause: 'elsewhere', text: 'Typed in the inspector' });
    expect(held.note).toMatch(/not answering/);
  });

  it('keeps the typed text, with why, when the file saved outside the app cannot be read', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    writeFileSync(pageFile(dir, home), '{ not json');
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(readFileSync(pageFile(dir, home), 'utf8')).toBe('{ not json');
    const held = store.getState().heldEdits[0];
    expect(held).toMatchObject({ phase: 'failed', cause: 'elsewhere', text: 'Typed in the inspector' });
    expect(held.note).toMatch(/changed outside SiteOrigin Studio/);
    expect(session.state.pages[home].seo.description).not.toBe('Typed in the inspector');
  });
});

describe('a typed edit the project folder cannot be written for (#1435)', () => {
  const description = (pageId: string, value: string): EditOperation => ({ type: 'page.update', pageId, description: value });
  const pagesDir = (dir: string) => join(dir, 'siteorigin', 'pages');
  const pageFile = (dir: string, pageId: string) => join(pagesDir(dir), `${pageId}.json`);
  const onDisk = (dir: string, pageId: string) =>
    JSON.parse(readFileSync(pageFile(dir, pageId), 'utf8')) as { title: string; seo: Record<string, unknown> };
  const lastError = () =>
    store
      .getState()
      .toasts.filter((t) => t.kind === 'error')
      .at(-1)?.text ?? '';
  /** Nothing of the system's own words: Electron's prefix, the error code, the temporary file or the whole path. */
  const plain = (text: string, dir: string) => {
    expect(text).not.toMatch(/remote method|EACCES|EPERM|\.tmp|permission denied/i);
    expect(text).not.toContain(dir);
  };
  /** The bridge's apply, as the editor's preload has it, swapped for `apply` until the returned function puts it back. */
  function bridgeApply(apply: (fallback: (...a: unknown[]) => Promise<unknown>, ...a: unknown[]) => Promise<unknown>) {
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    bridge.apply = (...a: unknown[]) => apply(was, ...a);
    return () => (bridge.apply = was);
  }
  /** The next time the session puts a change's journal in place, `fail` runs in its place, once. */
  function failJournal(session: ProjectSession, fail: (beforeReplace: () => Promise<boolean>) => Promise<void>) {
    const s = session as unknown as { placeJournal: (j: unknown, beforeReplace: () => Promise<boolean>) => Promise<void> };
    const placeJournal = s.placeJournal.bind(session);
    s.placeJournal = (_j, beforeReplace) => {
      s.placeJournal = placeJournal;
      return fail(beforeReplace);
    };
  }
  /** As Node reports a file in the project's own folder that could not be made or moved into place. */
  const denied = (dir: string, code: string, syscall: string, extra: object = {}) =>
    Object.assign(new Error(`${code}: operation not permitted, ${syscall} '${join(dir, '.siteorigin', '.0123456789ab.tmp')}'`), {
      code,
      syscall,
      path: join(dir, '.siteorigin', '.0123456789ab.tmp'),
      ...extra
    });

  it('says which folder could not be written, keeps the typed text to copy, and finishes the save once the project is reopened', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const about = session.state.site.pageOrder.find((id) => id !== home)!;
    const before = onDisk(dir, home).seo.description;
    const base = store.getState().snapshot;
    const allow = denyAccess(pagesDir(dir), 'write');
    // Leaving as the save is on its way hears that leaving loses nothing of it: reopening finishes it. The field it was
    // typed in keeps nothing of it either, so leaving finds no draft there.
    let settled: ReturnType<typeof settle>;
    let refused = 0;
    try {
      let committing: Promise<unknown> = Promise.resolve();
      store.commitDraft(
        base,
        () => void (committing = store.applyOps([description(home, 'A description I spent ages on')], 'Change description')),
        'A description I spent ages on',
        { refused: () => refused++ }
      );
      settled = settle({ leaving: true, blur: () => undefined, wait: (ms) => new Promise((r) => setTimeout(r, ms)) });
      await committing;
    } finally {
      allow();
    }
    const { problems, finish } = await settled;
    finish();
    expect(problems).toEqual([]);
    expect(refused).toBe(0);
    expect(onDisk(dir, home).seo.description).toBe(before);
    // Its journal is on disk, so reopening finishes it: the toast says so, in plain words, and names the folder.
    expect(session.saveFailure).toMatchObject({ kind: 'unfinished', label: 'Change description' });
    expect(lastError()).toBe(
      'That change is not saved yet: the folder “siteorigin/pages” cannot be written to. Check that you can save files there, then choose Retry in Project health to finish saving it.'
    );
    plain(lastError(), dir);
    // The typed text is kept to copy, never only put back. It is not sent again from here: main refuses every save until
    // the project is reopened, which finishes this one.
    const [held] = store.getState().heldEdits;
    expect(store.getState().heldEdits).toHaveLength(1);
    expect(held).toMatchObject({
      phase: 'failed',
      cause: 'elsewhere',
      save: 'unfinished',
      text: 'A description I spent ages on',
      note: lastError()
    });
    expect(heldPrompt(held, false)).toEqual({ message: lastError(), actions: ['copy', 'dismiss'] });
    const sent = applyCalls;
    await store.applyHeld(held.id);
    expect(applyCalls).toBe(sent);
    expect(store.getState().heldEdits[0]).toMatchObject({ id: held.id, phase: 'failed', save: 'unfinished' });
    // Leaving loses nothing of it, so leaving does not say it would.
    expect(draftCount()).toBe(0);

    // Typed after it: refused, kept to copy, and said to need making again, never to be finished by reopening.
    const later = store.getState().snapshot;
    await typeAndCommit(description(about, 'Typed after it'), 'Change description', 'Typed after it', later);
    const after = store.getState().heldEdits.find((h) => h.text === 'Typed after it')!;
    expect(after).toMatchObject({ phase: 'failed', cause: 'elsewhere', save: 'blocked' });
    expect(heldPrompt(after, false)).toEqual({
      message:
        'Not saved: An earlier save did not finish, so nothing more is saved until it is finished: choose Retry in Project health, or close and reopen the project. This edit can be saved again once it is.',
      actions: ['copy', 'discard']
    });
    await store.applyHeld(after.id);
    expect(applyCalls).toBe(sent + 1);
    // Leaving would lose that one: leaving says so.
    expect(draftCount()).toBe(1);

    // Close and reopen: the save finishes, and the page holds the typed text; the one typed after it is not there.
    await session.close();
    current = null;
    const reopened = await ProjectSession.open(dir, 'test');
    try {
      expect(reopened.state.pages[home].seo.description).toBe('A description I spent ages on');
      expect(onDisk(dir, home).seo.description).toBe('A description I spent ages on');
      expect(reopened.saveFailure).toBeNull();
      expect(reopened.state.pages[about].seo.description).not.toBe('Typed after it');
    } finally {
      await reopened.close();
    }
  });

  it('finishes the save in place with Retry once the folder can be written, and lets the edit refused meanwhile be saved again (#3840)', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const about = session.state.site.pageOrder.find((id) => id !== home)!;
    const base = store.getState().snapshot;
    const allow = denyAccess(pagesDir(dir), 'write');
    let held: Held;
    try {
      await typeAndCommit(description(home, 'A description I spent ages on'), 'Change description', 'A description I spent ages on', base);
      [held] = store.getState().heldEdits;
      expect(held).toMatchObject({ save: 'unfinished' });
      await typeAndCommit(description(about, 'Typed after it'), 'Change description', 'Typed after it', store.getState().snapshot);
      // Still unwritable: Retry says why, and keeps both edits as they were, and the save unfinished.
      const again = await store.retryUnfinishedSave();
      expect(again).toEqual({
        ok: false,
        message:
          'The save still could not be finished: the folder “siteorigin/pages” cannot be written to. Check that you can save files there, then choose Retry again.'
      });
      plain(again.message!, dir);
      expect(session.saveFailure).toMatchObject({ kind: 'unfinished', retryError: again.message });
      expect(store.getState().heldEdits.map((h) => h.save)).toEqual(['unfinished', 'blocked']);
    } finally {
      allow();
    }
    // The folder can be written again: Retry finishes the save, as reopening would.
    const r = await store.retryUnfinishedSave();
    expect(r).toEqual({ ok: true, finished: true, notes: [expect.stringMatching(/^Finished an interrupted save/)] });
    expect(session.saveFailure).toBeNull();
    expect(onDisk(dir, home).seo.description).toBe('A description I spent ages on');
    // Its toast tells what finishing it found, as reopening does.
    expect(store.getState().toasts.some((t) => /^Finished an interrupted save/.test(t.text))).toBe(true);
    // The edit whose save stopped is in the project now, so its row goes. The one refused meanwhile stays, to save again.
    const rows = store.getState().heldEdits;
    expect(rows.map((h) => h.text)).toEqual(['Typed after it']);
    const [after] = rows;
    expect(after).toMatchObject({ phase: 'failed', save: 'failed' });
    expect(heldPrompt(after, false).actions).toEqual(['retry', 'copy', 'discard']);
    // Saving goes on in the same session: the author saves it again from its row.
    await store.applyHeld(after.id);
    expect(store.getState().heldEdits).toEqual([]);
    expect(onDisk(dir, about).seo.description).toBe('Typed after it');
    expect(session.historyInfo().undoLabel).toBe('Change description');
  });

  it('keeps the typed text to try again when nothing of the save was written, and saves it once the folder can be written', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // The journal itself cannot be made: nothing of the change reaches the project.
    failJournal(session, () => Promise.reject(denied(dir, 'EACCES', 'open')));
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(session.saveFailure?.kind).toBe('failed');
    expect(lastError()).toBe(
      'That change could not be saved: the folder “.siteorigin” cannot be written to. Check that you can save files there, then try again.'
    );
    plain(lastError(), dir);
    const [held] = store.getState().heldEdits;
    expect(held).toMatchObject({ phase: 'failed', cause: 'elsewhere', save: 'failed', text: 'Typed in the inspector' });
    expect(heldPrompt(held, false)).toEqual({ message: lastError(), actions: ['retry', 'copy', 'discard'] });
    // Try again, once the folder can be written: saved, and the row goes.
    await store.applyHeld(held.id);
    expect(store.getState().heldEdits).toEqual([]);
    expect(onDisk(dir, home).seo.description).toBe('Typed in the inspector');
    expect(session.saveFailure).toBeNull();
  });

  it('says reopening finishes a held edit whose second try did not finish either', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    failJournal(session, () => Promise.reject(denied(dir, 'EACCES', 'open')));
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    const [held] = store.getState().heldEdits;
    expect(held.save).toBe('failed');
    const allow = denyAccess(pagesDir(dir), 'write');
    try {
      await store.applyHeld(held.id);
    } finally {
      allow();
    }
    expect(store.getState().heldEdits[0]).toMatchObject({ id: held.id, phase: 'failed', save: 'unfinished' });
    expect(heldPrompt(store.getState().heldEdits[0], false).actions).toEqual(['copy', 'dismiss']);
    expect(store.getState().heldEdits[0].note).toMatch(
      /^That change is not saved yet: the folder “siteorigin\/pages” cannot be written to\./
    );
  });

  it('never says reopening finishes a save whose journal did not take its place', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // The journal was written beside its place but could not be moved there: nothing of the change is on disk, and yet
    // nothing more is saved until the project is reopened.
    // What is in the journal's place already names the revision this save makes, and is still not its journal.
    failJournal(session, async (beforeReplace) => {
      writeFileSync(join(dir, '.siteorigin', 'journal.json'), JSON.stringify({ revision: session.revision + 1 }));
      await beforeReplace();
      throw denied(dir, 'EPERM', 'rename', { dest: join(dir, '.siteorigin', 'journal.json') });
    });
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    rmSync(join(dir, '.siteorigin', 'journal.json'));
    expect(lastError()).toBe(
      'That change could not be saved: the folder “.siteorigin” cannot be written to. Check that you can save files there, then choose Retry in Project health, and save this change again.'
    );
    plain(lastError(), dir);
    // The save indicator names no change for reopening to finish.
    expect(session.saveFailure).toEqual({ kind: 'unfinished', message: expect.any(String) });
    const [held] = store.getState().heldEdits;
    expect(held).toMatchObject({ phase: 'failed', save: 'blocked', text: 'Typed in the inspector' });
    expect(heldPrompt(held, false).actions).toEqual(['copy', 'discard']);
    expect(draftCount()).toBe(1);
    const sent = applyCalls;
    await store.applyHeld(held.id);
    expect(applyCalls).toBe(sent);
  });

  it('never takes an older journal put in this one’s place for this save’s journal', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // The journal takes its place, and something else (a sync of the folder, say) puts an older one there before the
    // page can be written.
    const s = session as unknown as { placeJournal: (j: unknown, beforeReplace: () => Promise<boolean>) => Promise<void> };
    const placeJournal = s.placeJournal.bind(session);
    s.placeJournal = async (j, beforeReplace) => {
      s.placeJournal = placeJournal;
      await placeJournal(j, beforeReplace);
      writeFileSync(
        join(dir, '.siteorigin', 'journal.json'),
        JSON.stringify({ schemaVersion: SCHEMA_VERSION, writes: [], deletes: [], revision: session.revision })
      );
    };
    const allow = denyAccess(pagesDir(dir), 'write');
    try {
      await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    } finally {
      allow();
    }
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'failed', save: 'blocked', text: 'Typed in the inspector' });
    rmSync(join(dir, '.siteorigin', 'journal.json'));
  });

  it('never takes something else in the journal’s place for this save’s journal', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // A folder where the journal goes: the journal cannot be moved there, and what is there names no save.
    mkdirSync(join(dir, '.siteorigin', 'journal.json'));
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(session.saveFailure?.kind).toBe('unfinished');
    expect(lastError()).toMatch(
      /^That change could not be saved: the folder “\.siteorigin” .*choose Retry in Project health, and save this change again\.$/
    );
    expect(store.getState().heldEdits[0]).toMatchObject({ phase: 'failed', save: 'blocked', text: 'Typed in the inspector' });
    rmSync(join(dir, '.siteorigin', 'journal.json'), { recursive: true });
  });

  it('holds nothing for a change whose documents landed, and says what is left unfinished', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    const s = session as unknown as { publishGenerated: (...a: unknown[]) => Promise<string[]> };
    const publishGenerated = s.publishGenerated.bind(session);
    s.publishGenerated = async () => {
      s.publishGenerated = publishGenerated;
      throw Object.assign(new Error(`EACCES: permission denied, open '${join(dir, 'src', 'routes', '.0123456789ab.tmp')}'`), {
        code: 'EACCES',
        syscall: 'open',
        path: join(dir, 'src', 'routes', '.0123456789ab.tmp')
      });
    };
    await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    expect(onDisk(dir, home).seo.description).toBe('Typed in the inspector');
    expect(lastError()).toBe(
      'That change is saved, but saving did not finish: the folder “src/routes” cannot be written to. Check that you can save files there, then choose Retry in Project health to finish.'
    );
    expect(store.getState().heldEdits).toEqual([]);
    expect(session.saveFailure?.kind).toBe('unfinished');
  });

  it('keeps an edit checked after the AI ran, whose save did not finish, to copy, and loses nothing by leaving', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    const allow = denyAccess(pagesDir(dir), 'write');
    let settled: ReturnType<typeof settle>;
    try {
      // Typed while the AI ran: held, checked and then saved, as the AI has finished.
      const committing = typeAndCommit(
        description(home, 'Typed in the inspector'),
        'Change description',
        'Typed in the inspector',
        base,
        true
      );
      settled = settle({ leaving: true, blur: () => undefined, wait: (ms) => new Promise((r) => setTimeout(r, ms)) });
      await committing;
      await until(() => store.getState().heldEdits[0]?.phase === 'failed', 'the held edit to fail');
    } finally {
      allow();
    }
    const { problems, finish } = await settled;
    finish();
    expect(problems).toEqual([]);
    expect(store.getState().heldEdits[0]).toMatchObject({ save: 'unfinished', text: 'Typed in the inspector' });
  });

  it('keeps a typed edit stopped part way by a file changed outside the app to copy, as reopening finishes it', async () => {
    const { session } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    const message =
      'A file was changed outside SiteOrigin Studio while this change was being saved, so the save did not finish. Choose Retry in Project health, or close and reopen the project, to finish it: Project health then shows the file in conflict.';
    const restore = bridgeApply(() =>
      Promise.resolve({
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message, recoverable: false, details: { save: 'unfinished' } }
      })
    );
    try {
      await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    } finally {
      restore();
    }
    const [held] = store.getState().heldEdits;
    expect(held).toMatchObject({ phase: 'failed', save: 'unfinished', note: message });
    expect(heldPrompt(held, false).actions).toEqual(['copy', 'dismiss']);
    expect(draftCount()).toBe(0);
  });

  it('keeps the typed text, in plain words, when main does not answer with what became of the save', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    // As Electron rejects an invoke whose handler threw: the handler's error behind its own prefix.
    const restore = bridgeApply(() =>
      Promise.reject(new Error("Error invoking remote method 'project:apply': Error: The editor lost its connection"))
    );
    try {
      await typeAndCommit(description(home, 'Typed in the inspector'), 'Change description', 'Typed in the inspector', base);
    } finally {
      restore();
    }
    expect(lastError()).toBe('That change could not be saved: The editor lost its connection');
    plain(lastError(), dir);
    const [held] = store.getState().heldEdits;
    expect(held).toMatchObject({ phase: 'failed', cause: 'elsewhere', text: 'Typed in the inspector' });
    expect(held.save).toBeUndefined();
    expect(heldPrompt(held, false).actions).toEqual(['retry', 'copy', 'discard']);
  });

  it('reports a failed save of a field committed again since as that later commit does', async () => {
    const { session, dir } = await setup([]);
    const home = session.state.site.homePageId;
    const base = store.getState().snapshot;
    failJournal(session, () => Promise.reject(denied(dir, 'EACCES', 'open')));
    // The first commit fails while the second, of the same field, waits behind it; the second is saved. A save (or a
    // leave) waiting on both hears nothing could not be saved.
    const first = typeAndCommit(description(home, 'First'), 'Change description', 'First', base);
    const second = typeAndCommit(description(home, 'Second'), 'Change description', 'Second', base);
    const settled = settle({ blur: () => undefined, wait: (ms) => new Promise((r) => setTimeout(r, ms)) });
    await Promise.all([first, second]);
    const { problems, finish } = await settled;
    finish();
    expect(problems).toEqual([]);
    expect(store.getState().heldEdits.filter((h) => h.text === 'First')).toEqual([]);
    expect(onDisk(dir, home).seo.description).toBe('Second');
  });
});

describe('Rapid typed edits of different fields in one window (#2177)', () => {
  it('keeps the saves from this opening only, even when the last answer arrives after switching', async () => {
    const { session, about } = await setup([]);
    const { workspaceKey, revision } = snapshot()!;
    const mine = (from: number) => store.ownSince(workspaceKey, from, from + 1);
    await typeAndCommit(browserTitle(about, 'First title'), 'Change title', 'First title');
    store.setState({ snapshot: snapshot() });
    expect(mine(revision)).toBe(true);
    beforeApply = () => store.setState({ snapshot: { ...snapshot()!, workspaceKey: workspaceKey + '-next' } });
    await typeAndCommit(browserTitle(about, 'Second title'), 'Change title', 'Second title');
    expect(session.revision).toBe(revision + 2);
    expect(store.getState().snapshot?.workspaceKey).toBe(workspaceKey + '-next');
    expect([mine(revision), mine(revision + 1)]).toEqual([false, false]);
  });

  it('does not remember a gesture that finishes after leaving the project', async () => {
    const { session, about } = await setup([]);
    const { workspaceKey, revision } = snapshot()!;
    beforeApply = () => store.setState({ snapshot: null });
    await store.commitOps([{ type: 'page.update', pageId: about, title: 'Our story' }], 'Rename');
    expect(session.revision).toBe(revision + 1);
    expect(session.state.pages[about].title).toBe('Our story');
    expect(store.ownSince(workspaceKey, revision, revision + 1)).toBe(false);
  });

  it('saves every field when several commits from the same revision race, and holds nothing', async () => {
    const { session } = await setup([]);
    const pages = Object.keys(session.state.pages);
    // Tabbing down a form: each field commits from the revision the window had when typing began, none waiting for the last.
    const base = store.getState().snapshot;
    const toastsBefore = store.getState().toasts.length;
    const edits = pages.flatMap((id, i) => [
      { op: { type: 'page.update', pageId: id, description: `Description ${i}` } as EditOperation, text: `Description ${i}` },
      { op: browserTitle(id, `Title ${i}`), text: `Title ${i}` }
    ]);
    // More commits than one retry per earlier commit allows for.
    expect(edits).toHaveLength(6);
    await Promise.all(edits.map((e) => typeAndCommit(e.op, 'Edit field', e.text, base)));
    expect(store.getState().heldEdits).toEqual([]);
    pages.forEach((id, i) => expect(session.state.pages[id].seo).toMatchObject({ description: `Description ${i}`, title: `Title ${i}` }));
    expect(
      store
        .getState()
        .toasts.slice(toastsBefore)
        .filter((t) => t.kind === 'error')
    ).toEqual([]);
  });

  it('saves every cell of a new row tabbed across while the first cell’s save is still answering', async () => {
    const { session, about } = await setup([]);
    const owner = { kind: 'page' as const, id: about };
    const inserted = await session.apply(
      { operations: [{ type: 'node.insert', owner, componentId: 'data.table' }] },
      { label: 'Insert table', source: 'user' }
    );
    const nodeId = inserted.results![0].nodeId as string;
    const table = (op: Record<string, unknown>) => ({ type: 'instance.editTable', owner, nodeId, prop: 'table', ...op }) as EditOperation;
    const read = () =>
      (
        session.state.pages[about].nodes[nodeId] as unknown as {
          props: { table: { columns: Array<{ id: string }>; rows: Array<{ id: string; cells: Record<string, unknown> }> } };
        }
      ).props.table;
    while (read().columns.length < 7)
      await session.apply({ operations: [table({ action: 'insertColumn' })] }, { label: 'Add column', source: 'user' });
    await session.apply({ operations: [table({ action: 'insertRow' })] }, { label: 'Add row', source: 'user' });
    const row = read().rows.at(-1)!.id;
    const columns = read().columns.map((c) => c.id);
    store.setState({ snapshot: snapshot() });
    const base = store.getState().snapshot;
    const toastsBefore = store.getState().toasts.length;
    const seen: Held[] = [];
    const off = store.useStore.subscribe((st) => seen.push(...st.heldEdits));
    // The window hears of the first cell's save (the row now has a name) before main's answer to it arrives.
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    let first = true;
    bridge.apply = async (...a: unknown[]) => {
      const r = await was(...a);
      if (first) {
        first = false;
        store.setState({ snapshot: snapshot() });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return r;
    };
    try {
      await Promise.all(
        columns.map((c, i) =>
          typeAndCommit(table({ action: 'setCell', rowId: row, columnId: c, value: `Cell ${i + 1}` }), 'Edit cell', `Cell ${i + 1}`, base)
        )
      );
    } finally {
      bridge.apply = was;
      off();
    }
    expect(seen).toEqual([]);
    expect(store.getState().heldEdits).toEqual([]);
    const cells = read().rows.find((r) => r.id === row)!.cells;
    expect(columns.map((c) => JSON.stringify(cells[c]))).toEqual(columns.map((_, i) => JSON.stringify([{ text: `Cell ${i + 1}` }])));
    expect(
      store
        .getState()
        .toasts.slice(toastsBefore)
        .filter((t) => t.kind === 'error')
    ).toEqual([]);
  });

  it('adds a not-found link clicked while the label left a moment before is still saving, keeping both', async () => {
    const { changeNotFoundLinks } = (await import(/* @vite-ignore */ NOT_FOUND_LINKS_PATH)) as {
      changeNotFoundLinks: (
        i: number,
        shown: null,
        edit: (current: Array<{ label: string; link: { type: string; target: string } }>) => unknown[] | null,
        commitAt: (patch: Record<string, unknown>, revision: number, replan: boolean) => Promise<{ ok: boolean } | null>
      ) => Promise<boolean>;
    };
    const { session, about } = await setup([]);
    const home = session.state.site.homePageId;
    const aboutLink = { type: 'page', target: about };
    await session.apply(
      { operations: [{ type: 'site.update', notFoundLinks: [{ label: 'About us', link: aboutLink }] } as EditOperation] },
      { label: 'Add link', source: 'user' }
    );
    store.setState({ snapshot: snapshot() });
    const toastsBefore = store.getState().toasts.length;
    // The label's save reaches the project first, and its answer reaches the window a moment later.
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    let first = true;
    bridge.apply = async (...a: unknown[]) => {
      const r = await was(...a);
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 30));
        store.setState({ snapshot: snapshot() });
      }
      return r;
    };
    try {
      const label = typeAndCommit(
        { type: 'site.update', notFoundLinkText: { label: 'Meet the team', link: aboutLink } } as EditOperation,
        'Update the not-found page',
        'Meet the team'
      );
      // Add link, clicked as the label's field is left.
      const added = changeNotFoundLinks(
        -1,
        null,
        (current) => [...current, { label: 'Start here', link: { type: 'page', target: home } }],
        (patch, revision, replan) =>
          store.commitOps([{ type: 'site.update', ...patch } as EditOperation], 'Update the not-found page', undefined, revision, {
            replanStale: replan
          })
      );
      await label;
      expect(await added).toBe(true);
      // Planned once the label had landed, so with it: sent once, never refused as stale and planned again.
      expect(applyCalls).toBe(2);
    } finally {
      bridge.apply = was;
    }
    expect(session.state.site.notFoundLinks).toEqual([
      { label: 'Meet the team', link: aboutLink },
      { label: 'Start here', link: { type: 'page', target: home } }
    ]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(
      store
        .getState()
        .toasts.slice(toastsBefore)
        .filter((t) => t.kind === 'error')
    ).toEqual([]);
  });

  /** Hold the next write's answer until the returned release is called; the write itself reaches the project first. */
  function holdNextAnswer() {
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    bridge.apply = async (...a: unknown[]) => {
      bridge.apply = was;
      const r = await was(...a);
      await gate;
      return r;
    };
    return () => {
      bridge.apply = was;
      release();
    };
  }

  it('offers text still waiting its turn back as unsent, until it is on its way', async () => {
    const { session, about } = await setup([]);
    const release = holdNextAnswer();
    const first = typeAndCommit({ type: 'page.update', pageId: about, description: 'First field' }, 'Change description', 'First field');
    const second = typeAndCommit(browserTitle(about, 'Second field'), 'Change browser title', 'Second field');
    // Its field has let it go and nothing has sent it: a project taken away now (a host ending the session) offers it.
    expect(readUnsent()).toEqual([expect.objectContaining({ label: 'Change browser title', text: 'Second field' })]);
    // Never offered as another project's: once its own has closed (Leave Anyway), it is no text of the one open.
    const opening = store.getState().snapshot!;
    store.setState({ snapshot: { ...opening, workspaceKey: 'another#1' } });
    expect(readUnsent()).toEqual([]);
    store.setState({ snapshot: opening });
    release();
    await Promise.all([first, second]);
    expect(readUnsent()).toEqual([]);
    expect(session.state.pages[about].seo).toMatchObject({ description: 'First field', title: 'Second field' });
  });

  it('checks a cell on the project’s own copy when the window has not heard of the row name saved just ahead of it', async () => {
    const { session, about } = await setup([]);
    const owner = { kind: 'page' as const, id: about };
    const inserted = await session.apply(
      { operations: [{ type: 'node.insert', owner, componentId: 'data.table' }] },
      { label: 'Insert table', source: 'user' }
    );
    const nodeId = inserted.results![0].nodeId as string;
    const table = (op: Record<string, unknown>) => ({ type: 'instance.editTable', owner, nodeId, prop: 'table', ...op }) as EditOperation;
    const read = () =>
      (
        session.state.pages[about].nodes[nodeId] as unknown as {
          props: { table: { columns: Array<{ id: string }>; rows: Array<{ id: string; cells: Record<string, unknown> }> } };
        }
      ).props.table;
    await session.apply({ operations: [table({ action: 'insertRow' })] }, { label: 'Add row', source: 'user' });
    const row = read().rows.at(-1)!.id;
    const [name, second] = read().columns.map((c) => c.id);
    store.setState({ snapshot: snapshot() });
    const base = store.getState().snapshot;
    // The window hears of the first save only: the row name typed again, and saved, is news it has not had yet.
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    let first = true;
    bridge.apply = async (...a: unknown[]) => {
      const r = await was(...a);
      if (first) store.setState({ snapshot: snapshot() });
      first = false;
      return r;
    };
    const calls = applyCalls;
    try {
      await Promise.all([
        typeAndCommit(table({ action: 'setCell', rowId: row, columnId: name, value: 'Mon' }), 'Edit cell', 'Mon', base),
        typeAndCommit(table({ action: 'setCell', rowId: row, columnId: name, value: 'Monday' }), 'Edit cell', 'Monday', base),
        typeAndCommit(
          table({ action: 'setCell', rowId: row, columnId: second, value: 'Wheel throwing' }),
          'Edit cell',
          'Wheel throwing',
          base
        )
      ]);
    } finally {
      bridge.apply = was;
    }
    expect(store.getState().heldEdits).toEqual([]);
    const cells = read().rows.find((r) => r.id === row)!.cells;
    expect([JSON.stringify(cells[name]), JSON.stringify(cells[second])]).toEqual([
      JSON.stringify([{ text: 'Monday' }]),
      JSON.stringify([{ text: 'Wheel throwing' }])
    ]);
    // Each written once, none refused as stale first.
    expect(applyCalls - calls).toBe(3);
  });
});

describe('a post’s text saved while its fields save as the author pauses (#3138)', () => {
  const entry = (fields: Record<string, unknown>) =>
    ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', ...fields }) as EditOperation;
  const excerpt = (text: string) => entry({ excerpt: text });
  const body = (text: string) => [{ type: 'p', spans: [{ text }] }];
  const bridge = () =>
    (
      globalThis as unknown as {
        window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown>; snapshot: () => Promise<unknown> } } };
      }
    ).window.builder.project;
  const stored = (session: ProjectSession) => session.state.collections.posts.entries.en_spring as unknown as Record<string, unknown>;

  async function post() {
    const ctx = await setup([]);
    const made = await ctx.session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts', name: 'Posts' } as EditOperation,
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring', draft: true } as EditOperation
        ]
      },
      { label: 'Add post', source: 'user' }
    );
    expect(made.error).toBeUndefined();
    store.setState({ snapshot: snapshot() });
    return ctx;
  }

  /** Save the post's text as the writer does: checked against `base` with the text the writer last saved (checkedBase). */
  function saveText(
    text: string,
    agreed: unknown,
    base = store.getState().snapshot!,
    opts: { unsent?: { key: string; label: string; text: string } } = {}
  ) {
    const posts = base.state.collections.posts;
    const from = {
      ...base,
      state: {
        ...base.state,
        collections: {
          ...base.state.collections,
          posts: { ...posts, entries: { ...posts.entries, en_spring: { ...posts.entries.en_spring, body: agreed } } }
        }
      }
    } as ProjectSnapshot;
    return store.commitIfUnchanged(
      from,
      () => store.commitOps([entry({ body: body(text) })], 'Edit post text', `post-text:en_spring:${text}`),
      opts
    );
  }

  /** A field typed in `control` from `base`, saved as the author pauses (tentative) or as it is left. */
  async function typeIn(control: object, base: ProjectSnapshot, text: string, tentative = false) {
    let result: Promise<unknown> = Promise.resolve();
    store.commitDraft(base, () => void (result = store.applyOps([excerpt(text)], 'Edit post details')), text, {
      control,
      ...(tentative ? { tentative } : {})
    });
    return result;
  }

  /** Each write the bridge is asked for, with the revision it names, and the snapshots read from it. */
  function watchBridge() {
    const b = bridge();
    const [apply, snap] = [b.apply, b.snapshot];
    const sent: Array<{ keys: string[]; expectedRevision?: number }> = [];
    let reads = 0;
    b.apply = (...a: unknown[]) => {
      const batch = a[0] as { operations: Array<Record<string, unknown>>; expectedRevision?: number };
      sent.push({
        keys: batch.operations.flatMap((op) => Object.keys(op).filter((k) => !['type', 'collectionId', 'entryId'].includes(k))),
        expectedRevision: batch.expectedRevision
      });
      return apply(...a);
    };
    b.snapshot = () => {
      reads++;
      return snap();
    };
    return {
      sent,
      reads: () => reads,
      restore: () => {
        b.apply = apply;
        b.snapshot = snap;
      }
    };
  }

  it('saves the text and every field, holding nothing, when the field saves land around the text’s save', async () => {
    const { session } = await post();
    // Each answer reaches the window a moment after its write reaches the project, as main's do.
    const b = bridge();
    const was = b.apply;
    b.apply = async (...a: unknown[]) => {
      const r = await was(...a);
      await new Promise((resolve) => setTimeout(resolve, 2));
      return r;
    };
    const toastsBefore = store.getState().toasts.length;
    const fields: Array<[string, string]> = [
      ['excerpt', 'A short look ahead'],
      ['seoTitle', 'Spring open studio'],
      ['description', 'Come and see the studio'],
      ['slug', 'spring-open-studio'],
      ['authors', 'Ana Ruiz'],
      ['publishedAt', '2027-03-02']
    ];
    const texts: Array<{ kind: string; message?: string }> = [];
    try {
      // The fields save as the author pauses in each, one after another, while the text saves as it is typed.
      const typed = fields.map(([k, v]) =>
        typeAndCommit(entry({ [k]: k === 'authors' ? [{ credit: v }] : v }), 'Edit post details', v, store.getState().snapshot)
      );
      let agreed: unknown = stored(session).body;
      for (let i = 1; i <= 4; i++) {
        const outcome = await saveText(`Draft ${i}`, agreed);
        if (outcome.kind === 'applied') agreed = body(`Draft ${i}`);
        texts.push(outcome);
      }
      await Promise.all(typed);
    } finally {
      b.apply = was;
    }
    expect(texts.map((t) => t.kind)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(store.getState().heldEdits).toEqual([]);
    expect(stored(session).body).toEqual(body('Draft 4'));
    expect(stored(session)).toMatchObject({
      excerpt: 'A short look ahead',
      slug: 'spring-open-studio',
      authors: [{ credit: 'Ana Ruiz' }],
      publishedAt: '2027-03-02',
      seo: { title: 'Spring open studio', description: 'Come and see the studio' }
    });
    expect(
      store
        .getState()
        .toasts.slice(toastsBefore)
        .filter((t) => t.kind === 'error')
    ).toEqual([]);
  });

  it('sends the text once, in turn after the field saves committed before it, on the revision they left', async () => {
    const { session } = await post();
    const r0 = session.revision;
    // The first field's write is held at the bridge, before it reaches the project.
    const b = bridge();
    const was = b.apply;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    b.apply = async (...a: unknown[]) => {
      if (first) {
        first = false;
        await gate;
      }
      return was(...a);
    };
    const watch = watchBridge();
    try {
      const base = store.getState().snapshot!;
      const fields = [
        typeAndCommit(entry({ excerpt: 'A short look ahead' }), 'Edit post details', 'A short look ahead', base),
        typeAndCommit(entry({ authors: [{ credit: 'Ana Ruiz' }] }), 'Edit post details', 'Ana Ruiz', base)
      ];
      const text = saveText('Opening day', stored(session).body, base);
      const after = typeAndCommit(entry({ slug: 'spring-open-studio' }), 'Edit post details', 'spring-open-studio', base);
      await new Promise((resolve) => setTimeout(resolve, 20));
      // Nothing but the first field has been asked for while it is on its way: the text waits its turn.
      expect(watch.sent.map((w) => w.keys)).toEqual([['excerpt']]);
      release();
      expect(await text).toMatchObject({ kind: 'applied' });
      await Promise.all([...fields, after]);
    } finally {
      watch.restore();
      b.apply = was;
    }
    // Each written once, on the revision the one ahead of it left, never refused as stale first.
    expect(watch.sent).toEqual([
      { keys: ['excerpt'], expectedRevision: r0 },
      { keys: ['authors'], expectedRevision: r0 + 1 },
      { keys: ['body'], expectedRevision: r0 + 2 },
      { keys: ['slug'], expectedRevision: r0 + 3 }
    ]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(stored(session)).toMatchObject({
      excerpt: 'A short look ahead',
      authors: [{ credit: 'Ana Ruiz' }],
      slug: 'spring-open-studio',
      body: body('Opening day')
    });
  });

  it('checks the text on the window’s copy when it is current, and a field after the text on the project’s own', async () => {
    const { session } = await post();
    const r0 = session.revision;
    const watch = watchBridge();
    try {
      // The window is current: the text is checked and sent on its copy, never reading the project's.
      expect(await saveText('Opening day', stored(session).body)).toMatchObject({ kind: 'applied' });
      expect(watch.reads()).toBe(0);
      // The window has not heard of the text's save: the field typed next reads the project's own copy, and is sent once.
      await typeAndCommit(entry({ excerpt: 'A short look ahead' }), 'Edit post details', 'A short look ahead', store.getState().snapshot);
    } finally {
      watch.restore();
    }
    expect(watch.sent).toEqual([
      { keys: ['body'], expectedRevision: r0 },
      { keys: ['excerpt'], expectedRevision: r0 + 1 }
    ]);
    expect(store.getState().heldEdits).toEqual([]);
  });

  it('saves a field left after its pause-save and a save of the text that landed after it, holding nothing', async () => {
    const { session } = await post();
    const base = store.getState().snapshot!;
    const control = {};
    // The excerpt saves as the author pauses in it.
    expect(await typeIn(control, base, 'A short', true)).not.toBeNull();
    expect(stored(session).excerpt).toBe('A short');
    // The text, typed a moment before, saves after it; the window hears of both, and the excerpt is still checked from
    // where typing in it began (DraftField's settle keeps that base when something else saved after its pause-save).
    expect(await saveText('Opening day', stored(session).body)).toMatchObject({ kind: 'applied' });
    store.setState({ snapshot: snapshot() });
    expect(store.getState().snapshot!.revision).toBe(base.revision + 2);
    // Paused again, then left: each is written over only the author's own excerpt.
    expect(await typeIn(control, base, 'A short look', true)).not.toBeNull();
    expect(stored(session).excerpt).toBe('A short look');
    store.setState({ snapshot: snapshot() });
    expect(await typeIn(control, base, 'A short look ahead')).not.toBeNull();
    expect(store.getState().heldEdits).toEqual([]);
    expect(stored(session)).toMatchObject({ excerpt: 'A short look ahead', body: body('Opening day') });
  });

  it.each([
    [
      'a change made elsewhere',
      (session: ProjectSession) => session.apply({ operations: [excerpt('Written elsewhere')] }, { label: 'Edit excerpt', source: 'user' })
    ],
    [
      'an edit of this window’s that writes the field with another',
      () => store.applyOps([entry({ excerpt: 'Written elsewhere', authors: [{ credit: 'Ana Ruiz' }] })], 'Edit post details')
    ]
  ])('still holds a field left after its pause-save when %s changed it after', async (_, change) => {
    const { session } = await post();
    const base = store.getState().snapshot!;
    const control = {};
    expect(await typeIn(control, base, 'A short', true)).not.toBeNull();
    expect(stored(session).excerpt).toBe('A short');
    await change(session);
    store.setState({ snapshot: snapshot() });
    expect(await typeIn(control, base, 'A short look ahead')).toBeNull();
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', currentText: 'Written elsewhere' })]);
    expect(stored(session).excerpt).toBe('Written elsewhere');
  });

  it('offers the text waiting its turn back as unsent, then hands it over with its save', async () => {
    const { session } = await post();
    const b = bridge();
    const was = b.apply;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // What each write is handed over with, for a live session's host to keep while it is on its way (sendTyped).
    const handed: Array<string | null> = [];
    const send = async (...a: unknown[]) => {
      handed.push(typedBeingSent());
      return was(...a);
    };
    b.apply = async (...a: unknown[]) => {
      b.apply = send;
      handed.push(typedBeingSent());
      const r = await was(...a);
      await gate;
      return r;
    };
    try {
      const field = typeAndCommit(entry({ excerpt: 'A short look ahead' }), 'Edit post details', 'A short look ahead');
      const text = saveText('Opening day', stored(session).body, store.getState().snapshot!, {
        unsent: { key: 'post-text:en_spring', label: 'Edit post text', text: 'Opening day' }
      });
      expect(readUnsent()).toEqual([expect.objectContaining({ label: 'Edit post text', text: 'Opening day' })]);
      release();
      await Promise.all([field, text]);
    } finally {
      b.apply = was;
    }
    expect(readUnsent()).toEqual([]);
    expect(handed).toEqual(['A short look ahead', 'Opening day']);
    expect(stored(session).body).toEqual(body('Opening day'));
  });
});

describe('fields typed just after choosing who publishes the site (#2156)', () => {
  const identity = (patch: Record<string, unknown>): EditOperation => ({ type: 'site.update', identity: patch }) as EditOperation;
  const identityOf = (session: ProjectSession) => session.state.site.identity as Record<string, unknown> | undefined;

  it.each([
    ['LocalBusiness', { telephone: '+27 21 555 0134' }],
    ['Person', { email: 'owner@example.com' }],
    ['LocalBusiness', { sameAs: ['https://example.com/profile'] }],
    ['Person', { address: '1 Main Road, Cape Town' }],
    ['LocalBusiness', { name: 'Corner Bakery' }]
  ])('saves a field typed while choosing %s was still saving, and holds nothing', async (kind, patch) => {
    const { session } = await setup([]);
    expect(identityOf(session)?.kind).toBeUndefined();
    // The author starts typing before the window hears of the kind they chose a moment ago.
    const base = store.getState().snapshot;
    const toastsBefore = store.getState().toasts.length;
    const chosen = store.applyOps([identity({ kind })], 'Update site settings');
    const [field] = Object.keys(patch);
    const value = (patch as Record<string, unknown>)[field];
    const typed = typeAndCommit(identity(patch), 'Update site settings', Array.isArray(value) ? value.join('\n') : String(value), base);
    await Promise.all([chosen, typed]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(identityOf(session)).toMatchObject({ kind, ...patch });
    expect(
      store
        .getState()
        .toasts.slice(toastsBefore)
        .filter((t) => t.kind === 'error')
    ).toEqual([]);
  });

  it('saves two fields typed from the same revision as the kind was chosen', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    const chosen = store.applyOps([identity({ kind: 'LocalBusiness' })], 'Update site settings');
    await Promise.all([
      chosen,
      typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base),
      typeAndCommit(identity({ email: 'owner@example.com' }), 'Update site settings', 'owner@example.com', base)
    ]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(identityOf(session)).toMatchObject({ kind: 'LocalBusiness', telephone: '+27 21 555 0134', email: 'owner@example.com' });
  });

  it('waits for the choice’s answer when the window hears of its project first', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    // The kind lands and the window's copy follows before main's answer to the choice reaches it.
    const bridge = (globalThis as unknown as { window: { builder: { project: { apply: (...a: unknown[]) => Promise<unknown> } } } }).window
      .builder.project;
    const was = bridge.apply;
    let release!: () => void;
    const answer = new Promise<void>((r) => (release = r));
    bridge.apply = async (...a: unknown[]) => {
      bridge.apply = was;
      const r = await was(...a);
      store.setState({ snapshot: snapshot() });
      await answer;
      return r;
    };
    let chosen: Promise<unknown> = Promise.resolve();
    let typed: Promise<unknown> = Promise.resolve();
    try {
      chosen = store.applyOps([identity({ kind: 'Person' })], 'Update site settings');
      await until(() => store.getState().snapshot!.revision > base!.revision, 'the kind to reach the window');
      typed = typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
      await new Promise((r) => setTimeout(r, 20));
      // The field waits for the choice's answer: neither held nor sent yet.
      expect(store.getState().heldEdits).toEqual([]);
      expect(applyCalls).toBe(1);
    } finally {
      release();
      bridge.apply = was;
      await Promise.all([chosen, typed]);
    }
    expect(store.getState().heldEdits).toEqual([]);
    expect(identityOf(session)).toMatchObject({ kind: 'Person', telephone: '+27 21 555 0134' });
  });

  it('still holds a field when another editor changed the publisher before the author’s own choice landed', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    // Someone else makes the site a person's, then the author's own choice of Person lands on top of it.
    await session.apply({ operations: [identity({ kind: 'Person', name: 'Someone else' })] }, { label: 'Elsewhere', source: 'user' });
    expect(await store.applyOps([identity({ kind: 'Person' })], 'Update site settings')).not.toBeNull();
    await typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
    expect(identityOf(session)?.telephone).toBeUndefined();
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', cause: 'elsewhere' })]);
  });

  it('holds opening hours typed for a local business when the author then chose Person, to copy', async () => {
    const { session } = await setup([]);
    await session.apply({ operations: [identity({ kind: 'LocalBusiness' })] }, { label: 'Choose kind', source: 'user' });
    store.setState({ snapshot: snapshot() });
    const base = store.getState().snapshot;
    // Hours typed, then Person chosen before the hours' save is checked: a person has no hours to keep.
    expect(await store.applyOps([identity({ kind: 'Person' })], 'Update site settings')).not.toBeNull();
    await typeAndCommit(identity({ openingHours: ['Mo-Fr 09:00-17:00'] }), 'Update site settings', 'Mo-Fr 09:00-17:00', base);
    expect(identityOf(session)).toEqual({ kind: 'Person' });
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', text: 'Mo-Fr 09:00-17:00' })]);
  });

  it('saves opening hours typed just after choosing Local business', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    const chosen = store.applyOps([identity({ kind: 'LocalBusiness' })], 'Update site settings');
    await Promise.all([
      chosen,
      typeAndCommit(identity({ openingHours: ['Mo-Fr 09:00-17:00'] }), 'Update site settings', 'Mo-Fr 09:00-17:00', base)
    ]);
    expect(store.getState().heldEdits).toEqual([]);
    expect(identityOf(session)).toMatchObject({ kind: 'LocalBusiness', openingHours: ['Mo-Fr 09:00-17:00'] });
  });

  it('holds a field the author’s own save changed along with the publisher', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    expect(await store.applyOps([identity({ kind: 'Person', email: 'saved@example.com' })], 'Update site settings')).not.toBeNull();
    await typeAndCommit(identity({ email: 'typed@example.com' }), 'Update site settings', 'typed@example.com', base);
    expect(identityOf(session)).toMatchObject({ kind: 'Person', email: 'saved@example.com' });
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', text: 'typed@example.com' })]);
  });

  it('holds a field when the publisher changed somewhere else after the author’s own choice', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    expect(await store.applyOps([identity({ kind: 'Person' })], 'Update site settings')).not.toBeNull();
    await session.apply({ operations: [identity({ kind: 'Organization' })] }, { label: 'Elsewhere', source: 'user' });
    await typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
    expect(identityOf(session)).toEqual({ kind: 'Organization' });
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed' })]);
  });

  it('never counts a choice the project refused as the author’s own', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot!;
    await session.apply({ operations: [identity({ kind: 'Person' })] }, { label: 'Elsewhere', source: 'user' });
    // The author's choice, planned on the revision before, is refused: its answer names the other editor's revision.
    expect(await store.applyOps([identity({ kind: 'Person' })], 'Update site settings', undefined, base.revision)).toBeNull();
    await typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
    expect(identityOf(session)?.telephone).toBeUndefined();
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed' })]);
  });

  it('never recreates an identity the author cleared while the field was typed', async () => {
    const { session } = await setup([]);
    await session.apply({ operations: [identity({ kind: 'Person', name: 'Owner' })] }, { label: 'Choose kind', source: 'user' });
    store.setState({ snapshot: snapshot() });
    const base = store.getState().snapshot;
    expect(await store.applyOps([{ type: 'site.update', identity: null } as EditOperation], 'Update site settings')).not.toBeNull();
    await typeAndCommit(identity({ email: 'owner@example.com' }), 'Update site settings', 'owner@example.com', base);
    expect(identityOf(session)).toBeUndefined();
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', text: 'owner@example.com' })]);
  });

  it('still holds a field whose publisher was changed somewhere else', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    await session.apply({ operations: [identity({ kind: 'Person' })] }, { label: 'Elsewhere', source: 'user' });
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
    expect(identityOf(session)?.telephone).toBeUndefined();
    expect(store.getState().heldEdits).toEqual([expect.objectContaining({ phase: 'changed', cause: 'elsewhere' })]);
  });

  it('saves a field typed after the kind landed but before this window heard of it', async () => {
    const { session } = await setup([]);
    const base = store.getState().snapshot;
    expect(await store.applyOps([identity({ kind: 'Person' })], 'Update site settings')).not.toBeNull();
    store.setState({ snapshot: snapshot() });
    await typeAndCommit(identity({ telephone: '+27 21 555 0134' }), 'Update site settings', '+27 21 555 0134', base);
    expect(store.getState().heldEdits).toEqual([]);
    expect(identityOf(session)).toMatchObject({ kind: 'Person', telephone: '+27 21 555 0134' });
  });
});
