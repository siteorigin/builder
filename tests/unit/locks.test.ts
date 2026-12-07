import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementNode, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { AiEvent, ChatContext } from '@shared/api';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { lockedChange } from '@engine/locks';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { compactNode, describeSelection, pageGlance } from '@agent/context';
import { toolsForRun } from '@agent/tools';
import { Orchestrator } from '@agent/orchestrator';
import { ProjectSession } from '../../src/main/project/session';

const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const lock = (s: ProjectState, nodeId: string, locked = true, o = owner(s)) => run(s, { type: 'node.setLocked', owner: o, nodeId, locked });

/**
 * Home of a blank site with two sections: a layout section holding a stack (with a paragraph in it) and a heading
 * beside it, then a hero placement.
 */
function built() {
  let s = createStarterState('blank', 'Locks', false);
  const o = owner(s);
  s = applyOperations(s, [
    { type: 'node.insert', owner: o, newNodeId: 'n_section', componentId: 'layout.section' },
    { type: 'node.insert', owner: o, newNodeId: 'n_stack', parentId: 'n_section', slot: 'content', primitive: 'stack' },
    { type: 'node.insert', owner: o, newNodeId: 'n_para', parentId: 'n_stack', primitive: 'paragraph', text: 'Legal words' },
    { type: 'node.insert', owner: o, newNodeId: 'n_head', parentId: 'n_section', slot: 'content', primitive: 'heading', text: 'Beside it' },
    { type: 'node.insert', owner: o, newNodeId: 'n_other', componentId: 'layout.section' }
  ]).state;
  return s;
}

describe('locking a section or element (#2404)', () => {
  it('stores the lock in the document, and an unlock takes it away', () => {
    const s = lock(built(), 'n_stack');
    expect(home(s).nodes.n_stack.locked).toBe(true);
    const open = lock(s, 'n_stack', false);
    expect(Object.hasOwn(home(open).nodes.n_stack, 'locked')).toBe(false);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('locks only what a page or the shared header or footer holds', () => {
    const s = built();
    const defId = Object.values(s.components).find((d) => d.kind === 'managed' && d.tree)?.id;
    if (defId)
      expect(() =>
        run(s, {
          type: 'node.setLocked',
          owner: { kind: 'component', id: defId },
          nodeId: s.components[defId].tree!.rootIds[0],
          locked: true
        })
      ).toThrow(/page or the shared header or footer/);
    const header = s.site.shell.header.rootIds[0];
    expect(
      run(s, { type: 'node.setLocked', owner: { kind: 'shell', id: 'header' }, nodeId: header, locked: true }).site.shell.header.nodes[
        header
      ].locked
    ).toBe(true);
  });

  it('refuses every change to a locked node, and to anything inside it, naming the lock', () => {
    const s = lock(built(), 'n_stack');
    const o = owner(s);
    const refused: EditOperation[] = [
      { type: 'node.rename', owner: o, nodeId: 'n_stack', name: 'Mine' },
      { type: 'node.setStyle', owner: o, nodeId: 'n_stack', scope: 'base', property: 'gap', value: { token: 'space.lg' } },
      { type: 'node.resetStyles', owner: o, nodeId: 'n_stack' },
      { type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Changed' },
      { type: 'node.remove', owner: o, nodeId: 'n_stack' },
      { type: 'node.remove', owner: o, nodeId: 'n_para' },
      { type: 'node.removeKeepContent', owner: o, nodeId: 'n_stack' },
      { type: 'node.move', owner: o, nodeId: 'n_stack', parentId: 'n_section', slot: 'content', index: 1 },
      { type: 'node.move', owner: o, nodeId: 'n_head', parentId: 'n_stack', index: 0 },
      { type: 'node.insert', owner: o, parentId: 'n_stack', primitive: 'paragraph', text: 'More' },
      { type: 'node.wrap', owner: o, nodeIds: ['n_stack'], primitive: 'row' },
      { type: 'node.unwrap', owner: o, nodeIds: ['n_stack'] },
      { type: 'node.duplicate', owner: o, nodeId: 'n_para' },
      { type: 'node.copy', owner: o, nodeId: 'n_head', toOwner: o, parentId: 'n_stack' }
    ];
    for (const op of refused) expect(() => run(s, op), op.type).toThrow(/locked/);
    expect(() => run(s, refused[0])).toThrow('“Stack” is locked. Unlock it to change it.');
    expect(() => run(s, refused[3])).toThrow('is inside “Stack”, which is locked. Unlock “Stack” to change it.');
  });

  it('refuses taking apart what holds a locked node, but not changes beside it', () => {
    const s = lock(built(), 'n_para');
    const o = owner(s);
    expect(() => run(s, { type: 'node.remove', owner: o, nodeId: 'n_section' })).toThrow(
      '“Section” holds “Text”, which is locked. Unlock “Text” first.'
    );
    expect(() => run(s, { type: 'node.move', owner: o, nodeId: 'n_section', parentId: null, index: 1 })).toThrow(/holds “Text”/);
    expect(() => run(s, { type: 'page.remove', pageId: o.id })).toThrow(/locked. Unlock it before deleting the page/);
    // The node it sits in is not locked: its own values, and what goes beside the locked node, still change.
    const changed = run(
      s,
      { type: 'node.setStyle', owner: o, nodeId: 'n_stack', scope: 'base', property: 'gap', value: { token: 'space.lg' } },
      { type: 'node.insert', owner: o, newNodeId: 'n_more', parentId: 'n_stack', primitive: 'paragraph', text: 'More' },
      { type: 'node.move', owner: o, nodeId: 'n_other', parentId: null, index: 0 }
    );
    expect((home(changed).nodes.n_stack as ElementNode).children).toEqual(['n_para', 'n_more']);
    expect(home(changed).rootIds).toEqual(['n_other', 'n_section']);
    expect(home(changed).nodes.n_para).toEqual(home(s).nodes.n_para);
  });

  it('copies a locked node unlocked, beside it or elsewhere', () => {
    const s = lock(built(), 'n_section');
    const o = owner(s);
    const r = applyOperations(s, [{ type: 'node.duplicate', owner: o, nodeId: 'n_section' }]);
    const copy = home(r.state).nodes[r.results[0].nodeId as string];
    expect(copy.locked).toBeUndefined();
    expect(home(r.state).nodes.n_section.locked).toBe(true);
    const page = applyOperations(s, [{ type: 'page.duplicate', pageId: o.id }]);
    const dup = page.state.pages[page.results[0].pageId as string];
    expect(Object.values(dup.nodes).some((n) => n.locked)).toBe(false);
  });

  it('leaves the whole batch unapplied when one operation reaches a lock', () => {
    const s = lock(built(), 'n_stack');
    const o = owner(s);
    expect(() =>
      run(
        s,
        { type: 'node.setContent', owner: o, nodeId: 'n_head', field: 'text', value: 'First' },
        { type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Second' }
      )
    ).toThrow(/^Operation 2 \(node.setContent\): .*locked/);
    expect(home(s).nodes.n_head).toMatchObject({ text: 'Beside it' });
  });

  it('takes changes again once unlocked, in the same batch or after, and refuses those a batch makes after locking', () => {
    const open = built();
    const s = lock(open, 'n_stack');
    const o = owner(s);
    const edit: EditOperation = { type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Reworded' };
    const unlocked = run(s, { type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: false }, edit);
    expect(home(unlocked).nodes.n_para).toMatchObject({ text: 'Reworded' });
    expect(home(run(lock(s, 'n_stack', false), edit)).nodes.n_para).toMatchObject({ text: 'Reworded' });
    expect(() => run(open, { type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: true }, edit)).toThrow(
      /inside “Stack”, which is locked/
    );
  });

  it('refuses edits of a locked placement, its lists included', () => {
    const s = createStarterState('business', 'Locks', false);
    const o = owner(s);
    const hero = home(s)
      .rootIds.map((id) => home(s).nodes[id])
      .find((n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string')!;
    const locked = lock(s, hero.id);
    expect(() => run(locked, { type: 'instance.setProp', owner: o, nodeId: hero.id, prop: 'heading', value: 'New' })).toThrow(/is locked/);
    const list = Object.entries(hero.props).find(
      ([, v]) => Array.isArray(v) && v.length && typeof (v[0] as { id?: unknown }).id === 'string'
    );
    if (list)
      expect(() =>
        run(locked, {
          type: 'instance.listRemove',
          owner: o,
          nodeId: hero.id,
          prop: list[0],
          itemId: (list[1] as Array<{ id: string }>)[0].id
        })
      ).toThrow(/is locked/);
    expect(() => run(locked, { type: 'component.detachInstance', owner: o, nodeId: hero.id })).toThrow(/is locked/);
  });

  it('reports a lock that is not true, or one on a component design', () => {
    const s = built();
    (home(s).nodes.n_stack as { locked?: unknown }).locked = false;
    expect(validateState(s).find((d) => d.code === 'NODE_LOCK_INVALID')?.message).toMatch(/where a lock is true or left out/);
    const t = built();
    const def = Object.values(t.components).find((d) => d.kind === 'managed' && d.tree && d.tree.rootIds.length);
    if (def) {
      def.tree!.nodes[def.tree!.rootIds[0]].locked = true;
      expect(validateState(t).some((d) => d.code === 'NODE_LOCK_INVALID')).toBe(true);
    }
  });

  it('renders a locked node exactly as an unlocked one', () => {
    const s = built();
    const locked = lock(lock(s, 'n_stack'), 'n_other');
    const a = generateProject(s);
    const b = generateProject(locked);
    expect([...b.keys()]).toEqual([...a.keys()]);
    for (const [path, content] of a) expect(b.get(path), path).toBe(content);
  });

  it('finds a whole-project change that alters, moves, locks or unlocks locked content', () => {
    const s = lock(built(), 'n_stack');
    const o = owner(s);
    expect(lockedChange(s, run(s, { type: 'node.setContent', owner: o, nodeId: 'n_head', field: 'text', value: 'Other' }))).toBeNull();
    expect(lockedChange(s, lock(s, 'n_stack', false))).toMatchObject({ nodeId: 'n_stack', name: 'Stack' });
    expect(lockedChange(built(), s)).toMatchObject({ nodeId: 'n_stack' });
    const edited = structuredClone(s);
    (home(edited).nodes.n_para as { text: string }).text = 'Changed by hand';
    expect(lockedChange(s, edited)).toMatchObject({ nodeId: 'n_stack' });
  });
});

describe('what a lock keeps from changes made elsewhere (#2404)', () => {
  it('refuses an edit elsewhere that would change locked content as a consequence, and lets site-wide changes reach it', () => {
    const s = createStarterState('business', 'Locks', false);
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const locked = lock(s, s.site.shell.header.rootIds[0], true, header);
    // A locked menu takes no new page's link, as a full one takes none: the page is made, the header left as it was.
    const made = applyOperations(locked, [{ type: 'page.create', title: 'Prices', addToNavigation: true }]);
    expect(made.results[0].addedToNavigation).toBe(false);
    expect(made.state.site.shell.header).toEqual(locked.site.shell.header);
    expect(applyOperations(s, [{ type: 'page.create', title: 'Prices', addToNavigation: true }]).results[0].addedToNavigation).toBe(true);
    // A menu that follows the pages would reorder the locked header's links: reordering the pages is refused.
    const follows = run(locked, { type: 'site.update', headerMenuOrder: 'follow' });
    const order = [...follows.site.pageOrder].reverse();
    expect(() => run(follows, { type: 'page.reorder', pageIds: order })).toThrow(/would change “.*”, which is locked. Unlock it first./);
    expect(() =>
      run(lock(follows, follows.site.shell.header.rootIds[0], false, header), { type: 'page.reorder', pageIds: order })
    ).not.toThrow();
    // Site styles are the whole site's: they still change.
    expect(() => run(locked, { type: 'token.set', tokenId: 'color.brand', value: '#123456' })).not.toThrow();
    // So is a component's own design, edited everywhere, though a locked placement shows it.
    const def = Object.values(s.components).find((d) => d.owner === 'project' && d.kind === 'managed' && d.tree?.rootIds.length);
    if (def)
      expect(() =>
        run(locked, { type: 'node.rename', owner: { kind: 'component', id: def.id }, nodeId: def.tree!.rootIds[0], name: 'Renamed' })
      ).not.toThrow();
  });

  it('leaves a locked menu that was already out of Pages order as it is, and takes the page edit (#2615)', () => {
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const made = run(createStarterState('business', 'Locks', false), { type: 'site.update', headerMenuOrder: 'follow' });
    const headerId = made.site.shell.header.rootIds[0];
    const s = lock(made, headerId, true, header);
    // A hand edit of the stored document: the first two page links trade places.
    const links = (st: ProjectState) =>
      (st.site.shell.header.nodes[headerId] as InstanceNode).props.links as Array<{ link: { type: string; target?: string } }>;
    const at = links(s).flatMap((l, i) => (l.link.type === 'page' ? [i] : []));
    [links(s)[at[0]], links(s)[at[1]]] = [links(s)[at[1]], links(s)[at[0]]];
    const stored = structuredClone(s.site.shell.header);

    const renamed = run(s, { type: 'page.update', pageId: s.site.homePageId, title: 'Start' });
    expect(renamed.pages[s.site.homePageId].title).toBe('Start');
    expect(renamed.site.shell.header).toEqual(stored);
    const added = run(s, { type: 'page.create', title: 'Prices' }, { type: 'page.update', pageId: s.site.homePageId, title: 'Start' });
    expect(added.site.shell.header).toEqual(stored);
    // A Pages order that asks something else of the menu is still a change of what the lock protects.
    expect(() => run(s, { type: 'page.reorder', pageIds: [...s.site.pageOrder].reverse() })).toThrow(/which is locked/);
    // A language's own copy of it shows what it was copied from.
    const localized = run(
      s,
      { type: 'page.update', pageId: s.site.homePageId, language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    );
    const copy = localized.site.shell.header.rootIds.find((id) => id !== headerId)!;
    const targetsOf = (st: ProjectState, id: string) =>
      ((st.site.shell.header.nodes[id] as InstanceNode).props.links as ReturnType<typeof links>).map((l) => l.link.target);
    expect(targetsOf(localized, copy)).toEqual(targetsOf(s, headerId));
    // A list still its definition's stays so, out of order as it is.
    const inherited = structuredClone(s);
    const node = inherited.site.shell.header.nodes[headerId] as InstanceNode;
    (inherited.components[node.definitionId].properties.links as { default: unknown }).default = node.props.links;
    delete node.props.links;
    expect(run(inherited, { type: 'page.update', pageId: s.site.homePageId, title: 'Start' }).site.shell.header).toEqual(
      inherited.site.shell.header
    );
    // Unlocked, it is put back in Pages order, as before.
    expect(links(lock(s, headerId, false, header))).not.toEqual(links(s));
  });

  it('finds a locked node moved with what holds it, and reads the same content in any key order as the same', () => {
    const s = lock(built(), 'n_para');
    const moved = structuredClone(s);
    const p = home(moved);
    // The stack (holding the locked paragraph) moved into the other section, by hand: the paragraph's parent is the same.
    (p.nodes.n_section as InstanceNode).slots!.content = ['n_head'];
    (p.nodes.n_other as InstanceNode).slots = { content: ['n_stack'] };
    expect(lockedChange(s, moved)).toMatchObject({ nodeId: 'n_para' });
    // Two locked sections trading places is a change of both.
    const both = lock(lock(built(), 'n_section'), 'n_other');
    const swapped = structuredClone(both);
    home(swapped).rootIds.reverse();
    expect(lockedChange(both, swapped)).toMatchObject({ nodeId: 'n_section' });
    const reordered = structuredClone(s);
    const para = home(reordered).nodes.n_para as unknown as Record<string, unknown>;
    home(reordered).nodes.n_para = Object.fromEntries(Object.entries(para).reverse()) as never;
    expect(lockedChange(s, reordered)).toBeNull();
  });
});

describe('what the assistant reads of a lock (#2404)', () => {
  it('marks locked nodes, sections holding them, and a selection inside one', () => {
    const s = lock(built(), 'n_para');
    const p = home(s);
    expect(compactNode(s, p, 'n_para').locked).toBe(true);
    expect(compactNode(s, p, 'n_stack').locked).toBeUndefined();
    const glance = pageGlance(s, p.id, 100_000) as { sections: Array<Record<string, unknown>> };
    expect(glance.sections[0]).toMatchObject({ id: 'n_section', holdsLocked: true });
    expect(glance.sections[1].holdsLocked).toBeUndefined();
    const inside = lock(s, 'n_para', false);
    const stack = lock(inside, 'n_stack');
    expect(describeSelection(stack, { owner: owner(s), instancePath: [], nodeId: 'n_para' })).toMatchObject({
      insideLocked: { nodeId: 'n_stack', name: 'Stack' }
    });
    expect(describeSelection(stack, { owner: owner(s), instancePath: [], nodeId: 'n_stack' })?.insideLocked).toBeUndefined();
    expect(describeSelection(stack, { owner: owner(s), instancePath: [], nodeId: 'n_stack' })).toMatchObject({ node: { locked: true } });
  });

  it('never offers the assistant the lock itself', () => {
    const state = lock(built(), 'n_stack');
    const base = {
      state,
      capabilities: { toolCalling: 'native' as const, contextWindowTokens: 200_000 },
      codeEnabled: true,
      definitionOps: true
    };
    for (const selection of [null, { owner: owner(state), nodeId: 'n_stack' } as never]) {
      const run = toolsForRun({ ...base, selection });
      expect(run.tools.length).toBeGreaterThan(0);
      expect(JSON.stringify(run.tools)).not.toContain('node.setLocked');
    }
  });
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function session(start: ProjectState) {
  const dir = mkdtempSync(join(tmpdir(), 'so-locks-'));
  dirs.push(dir);
  return ProjectSession.create(dir, start);
}

describe('a lock in the project session (#2404)', () => {
  it('is the author’s alone to set: a run is refused', async () => {
    const s = await session(built());
    const o = owner(s.state);
    const byRun = await s.apply(
      { operations: [{ type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: true }] },
      { label: 'Lock', source: 'ai' }
    );
    expect(byRun).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: 'Only the author can lock or unlock a section, in the editor.' }
    });
    expect(
      (
        await s.apply(
          { operations: [{ type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: true }] },
          { label: 'Lock', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const edit = await s.apply(
      { operations: [{ type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'AI words' }] },
      { label: 'Edit', source: 'ai' }
    );
    expect(edit.ok).toBe(false);
    expect(edit.error?.message).toMatch(/inside “Stack”, which is locked/);
    expect(home(s.state).nodes.n_para).toMatchObject({ text: 'Legal words' });
  });

  it('refuses a run’s restore of a saved version that would change locked content', async () => {
    const s = await session(built());
    const o = owner(s.state);
    expect(await s.saveVersion('Draft')).toMatchObject({ ok: true });
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Final words' },
              { type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: true }
            ]
          },
          { label: 'Finish', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const id = s.versionsInfo().list.find((v) => v.name === 'Draft')!.id;
    const review = (await s.reviewVersion(id)).review!;
    await s.beginRun('run_restore');
    const r = await s.restoreVersionForRun('run_restore', id, review.revision, {
      files: review.files,
      replaced: review.replaced,
      others: review.others
    });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('would change “Stack”, which the author locked') });
    expect(home(s.state).nodes.n_para).toMatchObject({ text: 'Final words' });
    await s.abortRun();
  });

  it('refuses a run’s Undo that would change locked content, and leaves the author’s own', async () => {
    const s = await session(built());
    const o = owner(s.state);
    expect(
      (
        await s.apply(
          { operations: [{ type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Final words' }] },
          { label: 'Edit', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(
      (
        await s.apply(
          { operations: [{ type: 'node.setLocked', owner: o, nodeId: 'n_stack', locked: true }] },
          { label: 'Lock', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(await s.beginRun('run_undo')).toBeNull();
    const r = await s.stepHistoryForRun('run_undo', 'undo', 1);
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringContaining('would change “Stack”, which the author locked') }
    });
    expect(home(s.state).nodes.n_stack.locked).toBe(true);
    await s.abortRun();
    expect((await s.undo()).ok).toBe(true);
    expect(home(s.state).nodes.n_stack.locked).toBeUndefined();
  });
});

type Turn = (req: CanonicalModelRequest) => ModelEvent[];
class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of turn(req)) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

async function assistant(start: ProjectState, turns: Turn[]) {
  const s = await session(start);
  const adapter = new FakeAdapter(turns);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => s,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b)
  });
  const ctx: ChatContext = { pageId: s.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
  const send = async (text: string) => {
    const r = await orch.send(text, ctx);
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  return { s, adapter, send };
}

describe('the assistant and a lock (#2404)', () => {
  it('is told about locked content, and is refused a change to it, which it can then explain', async () => {
    const start = lock(built(), 'n_stack');
    const o = owner(start);
    let refusal: { ok?: boolean; error?: { message?: string } } = {};
    const env = await assistant(start, [
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: env.s.revision,
          operations: [{ type: 'node.setContent', owner: o, nodeId: 'n_para', field: 'text', value: 'Rewritten' }]
        })
      ],
      (req) => {
        refusal = lastResult(req);
        return finish('That text is locked: unlock it in the editor and ask again.');
      }
    ]);
    await env.send('Rewrite the legal words');
    expect(refusal.ok).toBe(false);
    expect(JSON.stringify(refusal)).toMatch(/inside “Stack”, which is locked/);
    expect(home(env.s.state).nodes.n_para).toMatchObject({ text: 'Legal words' });
    const first = env.adapter.requests[0];
    expect(first.system).toContain('Locked content: a section or element marked locked: true is locked by its author');
    expect((first.items[0] as { text: string }).text).toContain('"holdsLocked": true');
  });

  it('is told nothing of locks while the project has none', async () => {
    const env = await assistant(built(), [() => finish('Nothing to do.')]);
    await env.send('Hello');
    expect(env.adapter.requests[0].system).not.toContain('Locked content:');
  });

  it('builds a page without a link in a locked menu, and says why', async () => {
    const s = createStarterState('business', 'Locks', false);
    const locked = lock(s, s.site.shell.header.rootIds[0], true, { kind: 'shell', id: 'header' });
    let result: Record<string, unknown> = {};
    const env = await assistant(locked, [
      () => [
        call('c1', 'upsert_page_with_sections', {
          slug: '/prices/',
          title: 'Prices',
          addToHeaderNav: true,
          sections: [{ componentId: 'layout.section' }]
        })
      ],
      (req) => {
        result = lastResult(req);
        return finish('Built Prices; the header is locked, so it has no link yet.');
      }
    ]);
    await env.send('Add a Prices page to the menu');
    expect(result).toMatchObject({ ok: true, created: true, navigation: { header: 'locked' } });
    expect(JSON.stringify(result.warnings)).toMatch(/header is locked by the author/);
    expect(env.s.state.site.shell.header).toEqual(locked.site.shell.header);
  });

  it('says a locked menu is locked, not full, when it has no room either (#2615)', async () => {
    const s = createStarterState('business', 'Locks', false);
    const headerId = s.site.shell.header.rootIds[0];
    const node = s.site.shell.header.nodes[headerId] as InstanceNode;
    // As many links as the menu takes: another page's link would not fit even unlocked.
    const schema = s.components[node.definitionId].properties.links as { max?: number; maxTopLevel?: number };
    const room = schema.maxTopLevel ?? schema.max!;
    node.props.links = Array.from({ length: room }, (_, i) => ({
      id: `i_full${i}`,
      label: `Link ${i}`,
      link: { type: 'url', target: 'https://example.com' }
    })) as never;
    const locked = lock(lock(s, headerId, true, { kind: 'shell', id: 'header' }), s.site.shell.footer.rootIds[0], true, {
      kind: 'shell',
      id: 'footer'
    });
    let result: Record<string, unknown> = {};
    const env = await assistant(locked, [
      () => [
        call('c1', 'upsert_page_with_sections', {
          slug: '/prices/',
          title: 'Prices',
          addToHeaderNav: true,
          addToFooterNav: true,
          sections: [{ componentId: 'layout.section' }]
        })
      ],
      (req) => {
        result = lastResult(req);
        return finish('Built Prices; the header is locked.');
      }
    ]);
    await env.send('Add a Prices page to the menu');
    expect(result).toMatchObject({ ok: true, created: true, navigation: { header: 'locked', footer: 'locked' } });
    expect(env.s.state.site.shell.header).toEqual(locked.site.shell.header);
    expect(env.s.state.site.shell.footer).toEqual(locked.site.shell.footer);
  });

  it('builds a page around its locked sections, keeping and naming them', async () => {
    const s = createStarterState('business', 'Locks', false);
    const p = home(s);
    const hero = p.rootIds
      .map((id) => p.nodes[id])
      .find((n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string')!;
    const heroComponent = s.components[hero.definitionId].componentId!;
    const locked = lock(s, hero.id);
    let result: Record<string, unknown> = {};
    const env = await assistant(locked, [
      () => [
        call('c1', 'upsert_page_with_sections', {
          slug: '/',
          removeOtherSections: true,
          sections: [{ componentId: heroComponent, props: { heading: 'A new heading' } }, { componentId: 'layout.section' }]
        })
      ],
      (req) => {
        result = lastResult(req);
        return finish('Rebuilt the page; the hero is locked, so it stays as it was.');
      }
    ]);
    await env.send('Rebuild the home page');
    expect(result.ok).toBe(true);
    const after = home(env.s.state);
    expect(after.nodes[hero.id]).toEqual(home(locked).nodes[hero.id]);
    expect(after.rootIds).toContain(hero.id);
    expect(result.lockedSections).toEqual([{ nodeId: hero.id, name: expect.any(String) }]);
  });
});
