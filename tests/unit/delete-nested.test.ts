import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, InstanceNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

// Deleting a layer takes everything it holds with it, at once and asking nothing, and its notice says so; keeping what
// a placement holds is Ungroup's, offered beside Wrap in only where it can land. The editor's actions run against a
// real project session through a stand-in for the preload bridge that records every change sent, so each is checked
// end to end: what was sent, what the project holds after it, the notice and its Undo, and the one History step it makes.
let session: ProjectSession;
const OPENING = 'opening#1';
let opening = OPENING;
let pending: Promise<unknown> = Promise.resolve();
const track = <T>(p: Promise<T>) => ((pending = p), p);
type Batch = Parameters<ProjectSession['apply']>[0];
/** Every change the editor sent, in order. */
let sent: Array<Batch & { label?: string }> = [];
/** Set: the project refuses every change with this reason, as one open read-only does. */
let refusing: string | null = null;
/** Set: replies wait for it (a save still on its way). */
let held: Promise<void> | null = null;
const snapshotNow = () =>
  ({
    state: session.state,
    revision: session.revision,
    history: session.historyInfo(),
    workspaceKey: opening,
    aiBusy: false
  }) as unknown as ProjectSnapshot;
const bridge = {
  project: {
    apply: (batch: Batch, opts: { label?: string; coalesceKey?: string; opening?: string } = {}) => {
      sent.push({ ...batch, label: opts.label });
      // Named by the opening it was sent in: one that has closed since takes nothing.
      const accepted = opts.opening === undefined || opts.opening === opening;
      return track(
        (async () => {
          if (held) await held;
          if (!accepted)
            return {
              ok: false,
              revision: session.revision,
              error: { code: 'CONFLICT' as const, message: 'The project was closed before this change could be saved.', recoverable: false }
            };
          if (refusing)
            return {
              ok: false,
              revision: session.revision,
              error: { code: 'SCOPE_MISMATCH' as const, message: refusing, recoverable: false }
            };
          return session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' });
        })().then(refresh)
      );
    },
    snapshot: async () => snapshotNow(),
    undo: () => track(session.undo().then(refresh)),
    undoEntry: (entryId: string, workspaceKey: string) =>
      track(
        (workspaceKey === opening
          ? session.undoEntry(entryId)
          : Promise.resolve({
              ok: false,
              revision: session.revision,
              error: { code: 'CONFLICT' as const, message: 'That project is no longer open.', recoverable: false }
            })
        ).then(refresh)
      )
  },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge });

// The editor's store and actions are DOM code, outside this test project's types, so they are loaded by a path the
// type checker does not follow, with just the shapes this test uses.
interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  action?: { label: string; run: () => void };
}
interface EditorState {
  toasts: Toast[];
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: { owner: OwnerRef; ids: string[]; anchor: string } | null;
  modal: unknown;
  pageId: string | null;
}
interface Question {
  title: string;
  resolve: (ok: boolean | null) => void;
}
/** What a menu acts on (planLayers), as the actions take it. */
type Plan = { group: { ids: string[] } } | null;
const load = (path: string) => import(/* @vite-ignore */ path);
const { deleteSelection, deleteLayers, ungroupLayers, wrapOffers, planOne, planLayers } = (await load(
  '../../src/renderer/src/lib/actions'
)) as {
  deleteSelection: () => Promise<void>;
  deleteLayers: (plan?: Plan) => Promise<void>;
  ungroupLayers: (plan?: Plan, follow?: boolean) => Promise<boolean>;
  wrapOffers: (plan: Plan) => { wrap: boolean; ungroup: boolean; placement?: boolean };
  planOne: (ref: ElementRef | null, s?: EditorState) => Plan;
  planLayers: (s?: EditorState) => Plan;
};
const { heldItems, keptByUngroup, removalKey } = (await load('../../src/renderer/src/lib/delete-content')) as {
  heldItems: (tree: NodeTree, nodeId: string) => string[];
  keptByUngroup: (state: ProjectState, tree: NodeTree, nodeId: string) => string[] | null;
  removalKey: (state: ProjectState, owner: OwnerRef, tree: NodeTree, nodeId: string) => string;
};
const { appliesLanded } = (await load('../../src/renderer/src/lib/pending')) as { appliesLanded: () => Promise<unknown> };
const { getState, setState, getConfirm, pendingConfirms } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
  getConfirm: () => Question | null;
  pendingConfirms: () => readonly Question[];
};

/** What the main process sends after every change (`project:changed`). */
function refresh<T>(r: T): T {
  setState({ snapshot: snapshotNow() });
  return r;
}

const home = (s: ProjectState = session.state) => s.pages[s.site.homePageId];
const page = (s: ProjectState = session.state): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const slot = (id: string, name = 'content', s: ProjectState = session.state) => (home(s).nodes[id] as InstanceNode).slots?.[name];
const ref = (nodeId: string, owner: OwnerRef = page()): ElementRef => ({ owner, instancePath: [], nodeId });

/**
 * A blank site with a Split of the project's own (two slots, Left and Right, shown one after the other) inside a
 * Section, between two paragraphs. Left holds a heading and a Card placement with a style of its own; Right a Stack
 * holding a paragraph. An empty Section sits below it. Card's own design holds a Stack with a Badge placement and a
 * paragraph. `contract` limits the Section's Content slot (on a copy of the Section's design).
 */
function fixture(contract?: { max?: number }): ProjectState {
  const s0 = createStarterState('blank', 'Blank', false);
  const o = page(s0);
  const c = applyOperations(s0, [
    { type: 'component.create', name: 'Split' },
    { type: 'component.create', name: 'Card' },
    { type: 'component.create', name: 'Badge' }
  ]);
  const [split, card, badge] = c.results.map((r) => r.definitionId as string);
  const own = { kind: 'component' as const, id: split };
  const cardOwn = { kind: 'component' as const, id: card };
  const ops: EditOperation[] = [
    { type: 'component.setSlot', definitionId: split, slot: 'left', label: 'Left' },
    { type: 'component.setSlot', definitionId: split, slot: 'right', label: 'Right' },
    { type: 'node.insert', owner: own, parentId: c.results[0].rootNodeId as string, primitive: 'slot', bind: 'left' },
    { type: 'node.insert', owner: own, parentId: c.results[0].rootNodeId as string, primitive: 'slot', bind: 'right' },
    { type: 'node.insert', owner: cardOwn, parentId: c.results[1].rootNodeId as string, primitive: 'heading', text: 'Card' },
    { type: 'node.insert', newNodeId: 'd_stack', owner: cardOwn, parentId: c.results[1].rootNodeId as string, primitive: 'stack' },
    { type: 'node.insert', newNodeId: 'd_badge', owner: cardOwn, parentId: 'd_stack', definitionId: badge },
    { type: 'node.insert', newNodeId: 'd_text', owner: cardOwn, parentId: 'd_stack', primitive: 'paragraph', text: 'Badge note' },
    { type: 'node.insert', newNodeId: 'n_section', owner: o, componentId: 'layout.section' },
    {
      type: 'node.insert',
      newNodeId: 'n_before',
      owner: o,
      parentId: 'n_section',
      slot: 'content',
      primitive: 'paragraph',
      text: 'Before'
    },
    { type: 'node.insert', newNodeId: 'n_split', owner: o, parentId: 'n_section', slot: 'content', definitionId: split },
    { type: 'node.insert', newNodeId: 'n_after', owner: o, parentId: 'n_section', slot: 'content', primitive: 'paragraph', text: 'After' },
    { type: 'node.insert', newNodeId: 'n_heading', owner: o, parentId: 'n_split', slot: 'left', primitive: 'heading', text: 'Our story' },
    { type: 'node.insert', newNodeId: 'n_card', owner: o, parentId: 'n_split', slot: 'left', definitionId: card },
    { type: 'node.setStyle', owner: o, nodeId: 'n_card', scope: 'base', property: 'background', value: '#e8f0ff' },
    { type: 'node.insert', newNodeId: 'n_stack', owner: o, parentId: 'n_split', slot: 'right', primitive: 'stack' },
    { type: 'node.insert', newNodeId: 'n_para', owner: o, parentId: 'n_stack', primitive: 'paragraph', text: 'Inside' },
    { type: 'node.insert', newNodeId: 'n_empty', owner: o, componentId: 'layout.section' }
  ];
  const s = applyOperations(c.state, ops).state;
  if (!contract) return s;
  // The Split alone in a Section of the project's own, whose Content slot takes no more than `contract` says.
  const f = applyOperations(s, [{ type: 'component.fork', definitionId: (home(s).nodes.n_section as InstanceNode).definitionId }]);
  const forked = f.results[0].definitionId as string;
  return applyOperations(f.state, [
    { type: 'node.insert', newNodeId: 'n_own', owner: o, definitionId: forked },
    { type: 'node.move', owner: o, nodeId: 'n_split', parentId: 'n_own', slot: 'content', index: 0 },
    { type: 'component.setSlot', definitionId: forked, slot: 'content', label: 'Content', ...contract }
  ]).state;
}
const cardId = (s: ProjectState = session.state) => (home(s).nodes.n_card as InstanceNode).definitionId;

const dirs: string[] = [];
async function open(state: ProjectState) {
  if (session) await session.close();
  const dir = mkdtempSync(join(tmpdir(), 'so-del-nested-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, state);
  opening = OPENING;
  sent = [];
  refusing = null;
  held = null;
  setState({ toasts: [], selection: null, layerSet: null, modal: null, pageId: session.state.site.homePageId });
  refresh(null);
}
beforeEach(() => open(fixture()));
afterEach(async () => {
  // A question left open by a failed test would otherwise be the next test's.
  for (const q of [...pendingConfirms()]) q.resolve(null);
  await pending;
  await session.close();
  session = undefined as unknown as ProjectSession;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const select = (r: ElementRef | string) => setState({ selection: typeof r === 'string' ? ref(r) : r, layerSet: null });
/** Start deleting `target` as the Delete key does; `done` settles once the change has landed or been given up. */
function startDelete(target: ElementRef | string): { done: Promise<void> } {
  select(target);
  pending = Promise.resolve();
  return { done: deleteSelection() };
}
/** Delete `target` as the Delete key does, and let the change land. */
async function del(target: ElementRef | string) {
  const { done } = startDelete(target);
  // Nothing is asked: the deletion is sent as soon as the action has read the project.
  expect(getConfirm()).toBeNull();
  await done;
  await pending;
}
/** Ungroup `target` as its menu or ⇧⌘G does, and let the change land. */
async function ungroup(target: ElementRef | string) {
  select(target);
  pending = Promise.resolve();
  const ok = await ungroupLayers(planLayers(getState()), false);
  await pending;
  return ok;
}
const appliedSteps = () => session.historyInfo().entries.filter((e) => e.applied).length;
const lastToast = () => getState().toasts.at(-1);
/** Click a notification's action and let the change it starts finish. */
async function click(t: Toast | undefined) {
  pending = Promise.resolve();
  t!.action!.run();
  await pending;
}
/** The changes sent since `from`: each one's operations, as type and node. */
const sentSince = (from: number) =>
  sent.slice(from).map((b) => b.operations.map((o) => `${o.type} ${(o as { nodeId?: string }).nodeId}`).join(', '));

describe('what a layer holds', () => {
  it('lists what a container or a placement’s slots hold directly, and nothing for a leaf, an empty Section or a slotless placement', () => {
    expect(heldItems(home(), 'n_split')).toEqual(['n_heading', 'n_card', 'n_stack']);
    expect(heldItems(home(), 'n_section')).toEqual(['n_before', 'n_split', 'n_after']);
    expect(heldItems(home(), 'n_stack')).toEqual(['n_para']);
    for (const id of ['n_para', 'n_empty', 'n_card', 'missing']) expect(heldItems(home(), id), id).toEqual([]);
  });

  it('keeps by Ungroup what a placement’s declared slots hold, in their order, and nothing of a container or slotless placement', () => {
    expect(keptByUngroup(session.state, home(), 'n_split')).toEqual(['n_heading', 'n_card', 'n_stack']);
    expect(keptByUngroup(session.state, home(), 'n_section')).toEqual(['n_before', 'n_split', 'n_after']);
    expect(keptByUngroup(session.state, home(), 'n_empty')).toEqual([]);
    for (const id of ['n_stack', 'n_card', 'n_para', 'missing']) expect(keptByUngroup(session.state, home(), id), id).toBeNull();
  });
});

describe('what a deletion planned again compares', () => {
  it('in a design, also the parts on what it removes, their variant styles, and what placements set for those parts', () => {
    const card = cardId();
    const owner: OwnerRef = { kind: 'component', id: card };
    const key = (s: ProjectState) => removalKey(s, owner, s.components[card].tree!, 'd_stack');
    const s0 = applyOperations(session.state, [{ type: 'component.setVariant', definitionId: card, variant: 'bold', label: 'Bold' }]).state;
    expect(key(structuredClone(s0))).toBe(key(s0));
    // What it holds goes with it; a style elsewhere in the design does not.
    expect(key(applyOperations(s0, [{ type: 'node.setContent', owner, nodeId: 'd_text', field: 'text', value: 'Other' }]).state)).not.toBe(
      key(s0)
    );
    const elsewhere = applyOperations(s0, [
      {
        type: 'node.setStyle',
        owner,
        nodeId: s0.components[card].tree!.rootIds[0],
        variant: 'bold',
        scope: 'base',
        property: 'gap',
        value: { token: 'space.lg' }
      }
    ]).state;
    expect(key(elsewhere)).toBe(key(s0));
    const styled = applyOperations(s0, [
      { type: 'node.setStyle', owner, nodeId: 'd_stack', variant: 'bold', scope: 'base', property: 'gap', value: { token: 'space.lg' } }
    ]).state;
    expect(key(styled)).not.toBe(key(s0));
    const part = applyOperations(s0, [
      { type: 'component.setPart', definitionId: card, partId: 'box', nodeId: 'd_stack', label: 'Box' }
    ]).state;
    expect(key(part)).not.toBe(key(s0));
    const overridden = applyOperations(part, [
      {
        type: 'node.setStyle',
        owner: page(),
        nodeId: 'n_card',
        partId: 'box',
        scope: 'base',
        property: 'gap',
        value: { token: 'space.lg' }
      }
    ]).state;
    expect(key(overridden)).not.toBe(key(part));
    // A new option, or a new placement, that sets nothing on what goes changes nothing it takes.
    expect(
      key(applyOperations(overridden, [{ type: 'component.setVariant', definitionId: card, variant: 'quiet', label: 'Quiet' }]).state)
    ).toBe(key(overridden));
    expect(
      key(
        applyOperations(overridden, [{ type: 'node.insert', owner: page(), parentId: 'n_section', slot: 'content', definitionId: card }])
          .state
      )
    ).toBe(key(overridden));
  });
});

describe('deleting at once', () => {
  it('deletes anything, holding a placement or not, as one plain change asking nothing, and says when its contents went', async () => {
    const cases: Array<[string, string]> = [
      ['n_card', 'Deleted Card'],
      ['n_para', 'Deleted Text'],
      ['n_heading', 'Deleted Heading 2'],
      ['n_stack', 'Deleted Stack and its contents'],
      ['n_split', 'Deleted Split and its contents'],
      ['n_section', 'Deleted Section and its contents'],
      ['n_empty', 'Deleted Section']
    ];
    for (const [id, text] of cases) {
      await open(fixture());
      const steps = appliedSteps();
      const revision = session.revision;
      await del(id);
      expect(sentSince(0), id).toEqual([`node.remove ${id}`]);
      expect(sent.at(-1)!.expectedRevision, id).toBe(revision);
      expect(home().nodes, id).not.toHaveProperty(id);
      expect(appliedSteps(), id).toBe(steps + 1);
      expect(lastToast()?.text, id).toBe(text);
      expect(lastToast()?.action?.label, id).toBe('Undo');
    }
  });

  it('takes the Split and everything inside it in one step, leaves the library alone, and one Undo puts it back', async () => {
    const before = structuredClone(session.state);
    await del('n_split');
    expect(slot('n_section')).toEqual(['n_before', 'n_after']);
    for (const id of ['n_split', 'n_heading', 'n_card', 'n_stack', 'n_para']) expect(home().nodes).not.toHaveProperty(id);
    expect(session.state.components).toEqual(before.components);
    expect(session.historyInfo().undoLabel).toBe('Delete Split on Home');
    expect(getState().selection).toBeNull();
    await click(lastToast());
    expect(session.state).toEqual(before);
  });

  it('in a component’s own design, deletes a Stack holding a placement at once, and one Undo puts it back', async () => {
    const card = cardId();
    const owner: OwnerRef = { kind: 'component', id: card };
    const before = structuredClone(session.state);
    await del(ref('d_stack', owner));
    expect(sent.map((b) => b.operations)).toEqual([[{ type: 'node.remove', owner, nodeId: 'd_stack' }]]);
    expect(session.state.components[card].tree!.nodes).not.toHaveProperty('d_stack');
    expect(lastToast()?.text).toBe('Deleted Stack and its contents');
    await click(lastToast());
    expect(session.state).toEqual(before);
  });

  it('says the layers selected together went with their contents', async () => {
    setState({ selection: ref('n_before'), layerSet: { owner: page(), ids: ['n_before', 'n_split'], anchor: 'n_before' } });
    pending = Promise.resolve();
    await deleteLayers(planLayers(getState()));
    await pending;
    expect(slot('n_section')).toEqual(['n_after']);
    expect(lastToast()?.text).toBe('Deleted Text and Split and their contents');
  });

  it('sends one deletion while Delete is pressed again before the first has landed', async () => {
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const first = startDelete('n_split');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await deleteSelection();
    release();
    await first.done;
    await pending;
    expect(sentSince(0)).toEqual(['node.remove n_split']);
  });
});

describe('Ungroup keeps what was placed in a placement', () => {
  const offers = (id: string) => wrapOffers(planOne(ref(id), getState()));

  it('is offered for a placement whose slots hold something, and a plain Stack, never a page’s section or an empty placement', async () => {
    expect(offers('n_split')).toEqual({ wrap: true, ungroup: true, placement: true });
    expect(offers('n_stack')).toEqual({ wrap: true, ungroup: true });
    expect(offers('n_section').ungroup).toBe(false);
    expect(offers('n_card').ungroup).toBe(false);
    await open(
      applyOperations(
        session.state,
        ['n_heading', 'n_card', 'n_stack'].map((nodeId): EditOperation => ({
          type: 'node.move',
          owner: page(),
          nodeId,
          parentId: 'n_section',
          slot: 'content',
          index: 0
        }))
      ).state
    );
    expect(offers('n_split').ungroup).toBe(false);
  });

  it('puts what the Split held in its place, selected together, in one step one Undo takes back', async () => {
    const before = structuredClone(session.state);
    const revision = session.revision;
    expect(await ungroup('n_split')).toBe(true);
    expect(sentSince(0)).toEqual(['node.removeKeepContent n_split']);
    expect(sent[0].expectedRevision).toBe(revision);
    expect(slot('n_section')).toEqual(['n_before', 'n_heading', 'n_card', 'n_stack', 'n_after']);
    expect(home().nodes).not.toHaveProperty('n_split');
    // The Card keeps its own style, and every kept node its ID and content; the library is as it was.
    for (const id of ['n_heading', 'n_card', 'n_stack', 'n_para']) expect(home().nodes[id], id).toEqual(home(before).nodes[id]);
    expect(session.state.components).toEqual(before.components);
    expect(session.historyInfo().undoLabel).toBe('Ungroup Split on Home');
    expect(getState().selection).toEqual(ref('n_heading'));
    expect(getState().layerSet?.ids).toEqual(['n_heading', 'n_card', 'n_stack']);
    const t = lastToast();
    expect(t?.text).toBe('Ungrouped Split and kept what was placed in it.');
    await click(t);
    expect(session.state).toEqual(before);
  });

  it('ungroups a plain Stack as before, said as itself', async () => {
    expect(await ungroup('n_stack')).toBe(true);
    expect(sent.map((b) => b.operations)).toEqual([[{ type: 'node.unwrap', owner: page(), nodeIds: ['n_stack'] }]]);
    expect(slot('n_split', 'right')).toEqual(['n_para']);
    expect(lastToast()?.text).toBe('Ungrouped Stack.');
  });

  it('refuses a page’s section by the project’s own reason, and an emptied placement, sending nothing that changes anything', async () => {
    const before = JSON.stringify(session.state);
    expect(await ungroup('n_section')).toBe(false);
    expect(JSON.stringify(session.state)).toBe(before);
    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringMatching(/^Sections at the top of a page can’t be ungrouped/) });
    await open(
      applyOperations(
        session.state,
        ['n_heading', 'n_card', 'n_stack'].map((nodeId): EditOperation => ({
          type: 'node.move',
          owner: page(),
          nodeId,
          parentId: 'n_section',
          slot: 'content',
          index: 0
        }))
      ).state
    );
    expect(await ungroup('n_split')).toBe(false);
    expect(sent).toEqual([]);
    expect(lastToast()).toMatchObject({
      kind: 'error',
      text: 'Split holds nothing of its own, so there is nothing to ungroup. Delete it instead.'
    });
  });

  it('takes placements one at a time when several are selected together', async () => {
    setState({ selection: ref('n_before'), layerSet: { owner: page(), ids: ['n_before', 'n_split'], anchor: 'n_before' } });
    expect(await ungroupLayers(planLayers(getState()), false)).toBe(false);
    expect(sent).toEqual([]);
    expect(lastToast()?.text).toBe('Components are ungrouped one at a time. Select one on its own, then ungroup it.');
  });

  it('is not offered where the slot holding the placement can’t take what it held', async () => {
    await open(fixture({ max: 2 }));
    expect(offers('n_split').ungroup).toBe(false);
  });
});

describe('a project that changes while deleting', () => {
  it('announces nothing and selects nothing for a change whose reply arrives after another project opened', async () => {
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const started = startDelete('n_split');
    // Sent, its reply still on the way.
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    opening = 'opening#2';
    setState({ snapshot: snapshotNow(), selection: null });
    release();
    await started.done;
    await pending;
    expect(getState().toasts).toEqual([]);
    expect(getState().selection).toBeNull();
  });

  it('deletes nothing that came to hold a placement before this window heard of it, and says to look again', async () => {
    // The project has put the Card in the empty Section (an Undo, say) before this window has heard of it.
    await session.apply(
      { operations: [{ type: 'node.move', owner: page(), nodeId: 'n_card', parentId: 'n_empty', slot: 'content', index: 0 }] },
      { label: 'Elsewhere', source: 'user' }
    );
    const after = JSON.stringify(session.state);
    const { done } = startDelete('n_empty');
    await done;
    await pending;
    // The first try was refused as planned on an older copy, and nothing was deleted.
    expect(sentSince(0)).toEqual(['node.remove n_empty']);
    expect(JSON.stringify(session.state)).toBe(after);
    expect(getState().toasts.map((x) => [x.kind, x.text])).toEqual([
      ['error', 'Section changed before it could be deleted. Check it, then delete it again.']
    ]);
  });

  it('deletes a leaf when this window’s copy is behind with an unrelated change, with no refusal shown', async () => {
    await session.apply(
      { operations: [{ type: 'node.setContent', owner: page(), nodeId: 'n_heading', field: 'text', value: 'Typed' }] },
      { label: 'Typed', source: 'user' }
    );
    const { done } = startDelete('n_after');
    await done;
    await pending;
    expect(sentSince(0)).toEqual(['node.remove n_after', 'node.remove n_after']);
    expect(home().nodes).not.toHaveProperty('n_after');
    expect(getState().toasts.map((t) => t.text)).toEqual(['Deleted Text']);
  });

  it('deletes nothing that changed before this window heard of it, and says to look again', async () => {
    // The AI rewrites the paragraph the author is deleting, before this window has heard of it.
    await session.apply(
      { operations: [{ type: 'node.setContent', owner: page(), nodeId: 'n_para', field: 'text', value: 'Rewritten' }] },
      { label: 'Elsewhere', source: 'user' }
    );
    const after = JSON.stringify(session.state);
    const { done } = startDelete('n_para');
    await done;
    await pending;
    expect(sentSince(0)).toEqual(['node.remove n_para']);
    expect(JSON.stringify(session.state)).toBe(after);
    expect(getState().toasts.map((x) => [x.kind, x.text])).toEqual([
      ['error', 'Text changed before it could be deleted. Check it, then delete it again.']
    ]);
  });

  it('keeps a save waiting while a deletion is planned again, until it lands', async () => {
    await session.apply(
      { operations: [{ type: 'node.setContent', owner: page(), nodeId: 'n_heading', field: 'text', value: 'Typed' }] },
      { label: 'Typed', source: 'user' }
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const snapshot = bridge.project.snapshot;
    // The project's own copy is slow to come: the deletion is between its two sends.
    bridge.project.snapshot = async () => (await gate, snapshotNow());
    try {
      const { done } = startDelete('n_after');
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      await pending;
      let settled = false;
      const saving = appliesLanded().then(() => (settled = true));
      await new Promise((r) => setTimeout(r, 20));
      expect(settled).toBe(false);
      release();
      await done;
      await saving;
      expect(home().nodes).not.toHaveProperty('n_after');
    } finally {
      bridge.project.snapshot = snapshot;
    }
  });

  it('deletes another layer picked and deleted while the first deletion is still saving', async () => {
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const first = startDelete('n_para');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const second = startDelete('n_after');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    release();
    await Promise.all([first.done, second.done]);
    await pending;
    // Both were planned on the same copy: the second, refused as behind, went again once the first had landed.
    expect(sentSince(0)).toEqual(['node.remove n_para', 'node.remove n_after', 'node.remove n_after']);
    expect(getState().toasts.map((x) => x.text)).toEqual(['Deleted Text', 'Deleted Text']);
    expect(home().nodes).not.toHaveProperty('n_para');
    expect(home().nodes).not.toHaveProperty('n_after');
  });

  it('sends nothing while the AI works', async () => {
    const before = JSON.stringify(session.state);
    setState({ snapshot: { ...getState().snapshot!, aiBusy: true } });
    const { done } = startDelete('n_split');
    expect(getConfirm()).toBeNull();
    await done;
    expect(sent).toEqual([]);
    expect(JSON.stringify(session.state)).toBe(before);
    expect(lastToast()?.text).toBe('The AI is making changes. To edit manually, stop it and undo them, or wait for it to finish.');
  });

  it('in a project open read-only, the deletion it sends is refused there', async () => {
    const before = JSON.stringify(session.state);
    const reason = 'This project is open in another window, so it is read-only here.';
    refusing = reason;
    setState({ snapshot: { ...getState().snapshot!, readOnly: { reason, canUnlock: true } } });
    const { done } = startDelete('n_split');
    expect(getConfirm()).toBeNull();
    await done;
    expect(sentSince(0)).toEqual(['node.remove n_split']);
    expect(JSON.stringify(session.state)).toBe(before);
    expect(lastToast()).toMatchObject({ kind: 'error', text: reason });
  });
});
