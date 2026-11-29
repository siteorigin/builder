/**
 * Several layers selected together in Layers as what an AI request is about (#2064): the composer names them and sends
 * every one, the run is told about each, and it may change each of them (and what is inside it) without asking to
 * change the page or the whole site, and nothing beside them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { checkAuthority, requestAuthority, requestedAuthority, selectionGroupProblem, type Authority } from '@agent/scope';
import { ProjectSession } from '../../src/main/project/session';
import { chatContextFor, composerScope, requestTarget, retryView } from '../../src/renderer/src/lib/chatTarget';
import { continueContext } from '../../src/renderer/src/lib/result';
import { checkRpcRequest } from '@shared/live/capabilities';

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
  capabilities() {
    return { toolCalling: 'native' as const, streaming: true, strictSchemas: false, parallelToolCalls: true, contextWindowTokens: 100000, maxOutputTokens: 32000 } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of await turn(req)) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent => ({ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] });
const finish = (text: string): ModelEvent[] => [{ type: 'text', delta: text }, { type: 'done', stopReason: 'end', text, toolCalls: [] }];

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup(turns: Turn[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-group-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b)
  });
  const run = async (text: string, ctx: ChatContext) => {
    const r = await orch.send(text, ctx);
    expect(r).toMatchObject({ ok: true });
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  return { session, adapter, orch, run };
}

/** Three sections of the home page, side by side: A and C are selected together, C the one picked last; B is not. */
function sections(state: ProjectState) {
  const home = state.pages[state.site.homePageId];
  const [a, b, c] = home.rootIds;
  const ref = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: home.id }, instancePath: [], nodeId });
  return { home, a, b, c, ref };
}

/** A request limited to C, with A selected together with it. */
function groupCtx(state: ProjectState, extra: Partial<ChatContext> = {}): ChatContext {
  const { home, a, c, ref } = sections(state);
  return { pageId: home.id, pageTitle: home.title, selection: ref(c), selectionLabel: 'Gallery and Testimonials', additionalSelections: [ref(a)], scope: 'selection', viewport: 1280, ...extra };
}

const rename = (state: ProjectState, nodeId: string, name: string): EditOperation => ({ type: 'node.rename', owner: { kind: 'page', id: state.site.homePageId }, nodeId, name });
const nameOf = (state: ProjectState, nodeId: string) => (state.pages[state.site.homePageId].nodes[nodeId] as { name?: string }).name;
const editorContext = (req: CanonicalModelRequest) => {
  const user = req.items.find((i) => i.kind === 'user') as { text: string };
  return JSON.parse(user.text.slice(user.text.indexOf('<editor_context>') + '<editor_context>'.length, user.text.indexOf('</editor_context>')));
};

describe('a run about layers selected together (#2064)', () => {
  it('is told about each of them and changes each without asking, and nothing beside them', async () => {
    let seen: CanonicalModelRequest | null = null;
    let refusal = '';
    const env = await setup([
      (req) => {
        seen = req;
        const { a, c } = sections(env.session.state);
        return [call('c1', 'apply_operations', { expectedRevision: env.session.revision, operations: [rename(env.session.state, a, 'First picked'), rename(env.session.state, c, 'Last picked')] })];
      },
      () => {
        const { b } = sections(env.session.state);
        return [call('c2', 'apply_operations', { expectedRevision: env.session.revision, operations: [rename(env.session.state, b, 'Not picked')] })];
      },
      (req) => {
        refusal = (req.items.at(-1) as { content: string }).content;
        return finish('Renamed both.');
      }
    ]);
    const { a, b, c } = sections(env.session.state);
    const before = nameOf(env.session.state, b);
    await env.run('Rename these', groupCtx(env.session.state));
    const context = editorContext(seen!);
    expect(context.selection.nodeId).toBe(c);
    expect(context.selectedTogether).toHaveLength(1);
    expect(context.selectedTogether[0].nodeId).toBe(a);
    expect(context.allowedScope).toContain(`nodes ${c}, ${a}`);
    // The one-element tools would reach only C: the operations name each layer by its ID.
    const tools = seen!.tools.map((t) => t.name);
    expect(tools).toContain('apply_operations');
    expect(tools).not.toContain('update_selected_props');
    expect(nameOf(env.session.state, a)).toBe('First picked');
    expect(nameOf(env.session.state, c)).toBe('Last picked');
    expect(nameOf(env.session.state, b)).toBe(before);
    expect(refusal).toMatch(/outside|more than/);
  });

  it('describes each of them to a question too, which changes nothing', async () => {
    let seen: CanonicalModelRequest | null = null;
    const env = await setup([
      (req) => {
        seen = req;
        return finish('They are a gallery and testimonials.');
      }
    ]);
    const { a } = sections(env.session.state);
    await env.run('What are these?', groupCtx(env.session.state, { scope: undefined, mode: 'ask' }));
    const context = editorContext(seen!);
    expect(context.selectedTogether.map((s: { nodeId: string }) => s.nodeId)).toEqual([a]);
    expect(context.allowedScope).toBe('nothing: this is a read-only question');
    expect(seen!.tools.map((t) => t.name)).not.toContain('apply_operations');
  });

  it('is refused when one of them has gone or moved, or the request could not have been sent with them', async () => {
    const env = await setup([]);
    const state = env.session.state;
    const { home, b, ref } = sections(state);
    const gone = 'Some of the selected layers are no longer where they were. Choose what to change, then send again.';
    const unreadable = 'Your message could not be read. Try sending it again.';
    expect(await env.orch.send('Hi', groupCtx(state, { additionalSelections: [ref('n_gone')] }))).toEqual({ ok: false, message: gone });
    expect(home.rootIds.length).toBeGreaterThan(2);
    // A page or site request sends none; a part, a repeat of the selection or another page's layer is never one of them.
    expect(await env.orch.send('Hi', groupCtx(state, { scope: 'page', selection: null, selectionLabel: null }))).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', groupCtx(state, { additionalSelections: [{ ...ref(b), instancePath: [b], nodeId: 'n_part' }] }))).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', groupCtx(state, { additionalSelections: [groupCtx(state).selection!] }))).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', groupCtx(state, { additionalSelections: [{ ...ref(b), owner: { kind: 'page', id: 'pg_other' } }] }))).toEqual({ ok: false, message: unreadable });
    expect(await env.orch.send('Hi', groupCtx(state, { additionalSelections: [] }))).toEqual({ ok: false, message: unreadable });
  });
});

describe('the authority of layers selected together (#2064)', () => {
  const state = createStarterState('business', 'Test', false);
  const { home, a, b, c, ref } = sections(state);
  const owner = { kind: 'page' as const, id: home.id };
  const run = requestAuthority(groupCtx(state), state);
  /** The project with a box of its own among the home page's sections, holding one layer: a list beside the page's. */
  const boxed = () => {
    const s = structuredClone(state);
    const page = s.pages[s.site.homePageId];
    page.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: ['n_kid'] } as never;
    page.nodes.n_kid = { id: 'n_kid', kind: 'element', tag: 'div', children: [] } as never;
    page.rootIds.push('n_box');
    return s;
  };

  it('reaches every one of them', () => {
    expect(run).toMatchObject({ kind: 'selection', nodeId: c, others: [a] });
    expect(checkAuthority(state, [rename(state, a, 'A'), rename(state, c, 'C')], run)).toBeNull();
    expect(checkAuthority(state, [rename(state, b, 'B')], run)).toMatch(/outside/);
  });

  it('never moves, duplicates or wraps one of them, as it never does the selected element', () => {
    expect(checkAuthority(state, [{ type: 'node.duplicate', owner, nodeId: a }], run)).toMatch(/outside/);
    expect(checkAuthority(state, [{ type: 'node.move', owner, nodeId: a, parentId: null, index: 0 }], run)).not.toBeNull();
    expect(checkAuthority(state, [{ type: 'node.wrap', owner, nodeIds: [a, c], kind: 'stack' } as unknown as EditOperation], run)).not.toBeNull();
  });

  it('lets a call name some of them, and keeps it to those', () => {
    const one = requestedAuthority(state, { kind: 'selection', targetIds: [a] }, run);
    expect(one).toMatchObject({ authority: { kind: 'selection', nodeId: a } });
    const narrowed = (one as { authority: Authority }).authority;
    expect(narrowed).not.toHaveProperty('others');
    expect(checkAuthority(state, [rename(state, c, 'C')], narrowed)).toMatch(/outside/);
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [c, a] }, run)).toMatchObject({ authority: { kind: 'selection', nodeId: c, others: [a] } });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [a, b] }, run)).toMatchObject({ code: 'INVALID_ARGUMENT' });
    // Inside one of them, but not beside them.
    const box = boxed();
    const withBox = requestAuthority({ ...groupCtx(box), additionalSelections: [ref('n_box')] }, box);
    expect(requestedAuthority(box, { kind: 'selection', targetIds: ['n_kid'] }, withBox)).toMatchObject({ authority: { kind: 'selection', nodeId: 'n_kid' } });
    expect(checkAuthority(box, [{ type: 'node.rename', owner, nodeId: 'n_kid', name: 'Kid' }], withBox)).toBeNull();
    expect(requestedAuthority(box, { kind: 'selection', targetIds: ['n_kid'] }, run)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    // A single selection still names its element exactly as before.
    const single = requestAuthority({ ...groupCtx(state), additionalSelections: undefined }, state);
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [c] }, single)).toEqual({ authority: single });
  });

  it('says why layers sent as selected together are not', () => {
    expect(selectionGroupProblem(state, ref(c), undefined)).toBeNull();
    expect(selectionGroupProblem(state, ref(c), [ref(a)])).toBeNull();
    expect(selectionGroupProblem(state, ref(c), [ref('n_gone')])).toBe('gone');
    // A layer of another list is not beside the selection.
    expect(selectionGroupProblem(boxed(), ref(c), [ref('n_kid')])).toBe('gone');
    expect(selectionGroupProblem(boxed(), ref(c), [ref('n_box')])).toBeNull();
    expect(selectionGroupProblem(state, null, [ref(a)])).toBe('unreadable');
    expect(selectionGroupProblem(state, ref(c), [ref(a), ref(a)])).toBe('unreadable');
    expect(selectionGroupProblem(state, { ...ref(c), partId: 'title' }, [ref(a)])).toBe('unreadable');
  });
});

describe('the composer and the requests it sends about layers selected together (#2064)', () => {
  const state = createStarterState('business', 'Test', false);
  const { home, a, b, c, ref } = sections(state);
  const view = { pageId: home.id, selection: ref(c), definitionMode: null, group: { ids: [a, c], label: 'Gallery and Testimonials' } };

  it('names them and sends every one with a request about the selection', () => {
    const scope = composerScope(state, view);
    expect(scope.selectionLabel).toBe('Gallery and Testimonials');
    expect(scope.additionalSelections).toEqual([ref(a)]);
    const ctx = chatContextFor(state, scope, { enabled: { page: true, scope: 'selection' }, viewport: 1280 });
    expect(ctx).toMatchObject({ selection: ref(c), selectionLabel: 'Gallery and Testimonials', additionalSelections: [ref(a)], scope: 'selection' });
    const asked = chatContextFor(state, scope, { enabled: { page: true, scope: 'selection' }, viewport: 1280, ask: true });
    expect(asked.additionalSelections).toEqual([ref(a)]);
    // The page or the whole site, chosen instead, sends none of them.
    expect(chatContextFor(state, scope, { enabled: { page: true, scope: 'page' }, viewport: 1280 })).not.toHaveProperty('additionalSelections');
    // One element alone is as it was.
    expect(composerScope(state, { ...view, group: null })).not.toHaveProperty('additionalSelections');
    // Layers no longer there are never offered.
    expect(composerScope(state, { ...view, group: { ids: ['n_gone', c], label: '2 sections' } })).not.toHaveProperty('additionalSelections');
  });

  it('tells two groups that share their selection apart', () => {
    const one = { context: groupCtx(state) } as Pick<ChatMessage, 'context'>;
    const other = { context: groupCtx(state, { additionalSelections: [ref(b)] }) } as Pick<ChatMessage, 'context'>;
    expect(requestTarget(one)).not.toBe(requestTarget(other));
  });

  it('puts them back selected together for Edit and try again, and says when one has gone', () => {
    const back = retryView(state, groupCtx(state), { pageId: home.id, definitionMode: null });
    expect(back).toMatchObject({ selection: ref(c), layerSet: { owner: { kind: 'page', id: home.id }, ids: [a, c], anchor: c }, missing: null });
    const lost = retryView(state, groupCtx(state, { additionalSelections: [ref('n_gone')] }), { pageId: home.id, definitionMode: null });
    expect(lost).toMatchObject({ selection: ref(c), missing: 'One of the selected layers' });
    expect(lost.layerSet).toBeUndefined();
  });

  it('carries on only while every one of them is there', () => {
    const user = (context: ChatContext) => ({ id: 'm1', role: 'user', text: 'Rename these', context, createdAt: 0 }) as unknown as ChatMessage;
    expect(continueContext(user(groupCtx(state)), state, 1280)).toMatchObject({ ctx: { additionalSelections: [ref(a)] } });
    expect(continueContext(user(groupCtx(state, { additionalSelections: [ref('n_gone')] })), state, 1280)).toMatchObject({ error: expect.stringContaining('One of the selected layers is no longer in the site') });
  });
});

describe('a collaborator’s request about layers selected together (#2064)', () => {
  const page = { scope: 'selection' as const, pageId: 'pg_home', viewport: 1280 };
  const ref = (nodeId: string, pageId = 'pg_home') => ({ owner: { kind: 'page' as const, id: pageId }, instancePath: [], nodeId });

  it('reaches the host with every one of them', () => {
    const ctx = { ...page, selection: ref('n_c'), selectionLabel: '2 sections', additionalSelections: [ref('n_a')] };
    expect(checkRpcRequest('collaborator', 'ai.send', ['Rename these', ctx])).toEqual({ ok: true, value: { method: 'ai.send', args: ['Rename these', ctx] } });
  });

  it('is refused with a part, another page’s layer, or nothing selected', () => {
    expect(checkRpcRequest('collaborator', 'ai.send', ['Hi', { ...page, selection: ref('n_c'), additionalSelections: [{ ...ref('n_a'), instancePath: ['n_a'] }] }])).toMatchObject({ ok: false });
    expect(checkRpcRequest('collaborator', 'ai.send', ['Hi', { ...page, selection: ref('n_c'), additionalSelections: [ref('n_a', 'pg_about')] }])).toMatchObject({ ok: false });
    expect(checkRpcRequest('collaborator', 'ai.send', ['Hi', { ...page, scope: 'page', selection: null, additionalSelections: [ref('n_a')] }])).toMatchObject({ ok: false });
  });
});
