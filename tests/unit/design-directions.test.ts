/**
 * Design direction cards (#5179): the tool a reply proposes two or three distinct looks with, offered only when the
 * author asks for directions to choose between and never to a guest, a variation or a small model; the cards the reply
 * keeps, read back from a stored conversation, through a reload and a fork; and the brief each branch is sent.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage, Conversation } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { executeTool, toolsForRun } from '@agent/tools';
import { asksForDirections } from '@agent/directions';
import { directionAsk, directionContext, directionsIntro, draftTool } from '@agent/variations';
import { activityLabel } from '@agent/activity-label';
import { ProjectSession } from '../../src/main/project/session';
import { makeDirections, MAX_DIRECTIONS, readDirection, storedDirections, swatchLabel } from '@shared/design-directions';
import { forkOf } from '@shared/conversation-fork';
import { readLineage, summarize } from '@shared/conversations';
import { answerOnly } from '../../src/renderer/src/lib/result';
import { directionBranches, directionKey } from '../../src/renderer/src/lib/design-directions';
import { askedSelection, firstSelection, type FamilyMember } from '../../src/renderer/src/lib/design-variations';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private window = 100000
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: this.window,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] } as ModelEvent]) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content) as Record<string, unknown>;

const PROPOSED = [
  {
    title: 'Quiet Modernism',
    rationale: 'Calm space lets the studio’s photography lead.',
    palette: [{ color: '#F4F1EC', name: 'Paper' }, { color: '#1F2A33', name: 'Ink' }, { color: '#C8A96A' }],
    headingFont: 'Inter',
    bodyFont: 'Source Serif 4',
    emphasis: 'A full-width project gallery straight after the hero.'
  },
  {
    title: 'Warm Craft',
    rationale: 'Earthy colours and a serif voice for a hands-on practice.',
    palette: [
      { color: '#B5653A', name: 'Clay' },
      { color: '#F2E6D8', name: 'Linen' }
    ],
    headingFont: 'Fraunces',
    bodyFont: 'Work Sans',
    emphasis: 'Story-led about section first, then process steps.'
  }
];

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup(turns: Turn[], window?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'so-directions-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns, window);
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
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...ctx, ...extra });
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    const { active } = await orch.loadConversations();
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    return { message: msg, result: msg.result!, conversationId: active.id };
  };
  return { dir, session, adapter, orch, run };
}

describe('a design direction card', () => {
  it('is made from what the AI proposed: each its own ID, every colour as six lowercase hex digits', () => {
    const made = makeDirections(PROPOSED);
    expect('list' in made).toBe(true);
    const list = (made as { list: ReturnType<typeof storedDirections> }).list;
    expect(list.map((d) => d.title)).toEqual(['Quiet Modernism', 'Warm Craft']);
    expect(new Set(list.map((d) => d.id)).size).toBe(2);
    for (const d of list) expect(d.id).toMatch(/^dd_[a-z0-9]{10}$/);
    expect(list[0].palette).toEqual([{ color: '#f4f1ec', name: 'Paper' }, { color: '#1f2a33', name: 'Ink' }, { color: '#c8a96a' }]);
    // Every field as it was proposed, trimmed to what a card keeps.
    expect(list[1]).toEqual({
      id: expect.stringMatching(/^dd_/),
      title: 'Warm Craft',
      rationale: PROPOSED[1].rationale,
      palette: [
        { color: '#b5653a', name: 'Clay' },
        { color: '#f2e6d8', name: 'Linen' }
      ],
      headingFont: 'Fraunces',
      bodyFont: 'Work Sans',
      emphasis: PROPOSED[1].emphasis
    });
    expect(swatchLabel(list[0].palette[0])).toBe('Paper, #f4f1ec');
    expect(swatchLabel(list[0].palette[2])).toBe('#c8a96a');
  });

  it('refuses one direction or four, two with the same name, and a colour that is not six hex digits', () => {
    expect(makeDirections([PROPOSED[0]])).toEqual({ error: expect.stringMatching(/^Propose 2 or 3 directions/) });
    expect(makeDirections([...PROPOSED, ...PROPOSED].map((p, i) => ({ ...p, title: `T${i}` })))).toEqual({
      error: expect.stringMatching(/^Propose 2 or 3 directions/)
    });
    expect(makeDirections([PROPOSED[0], { ...PROPOSED[1], title: 'quiet  modernism' }])).toEqual({
      error: 'Direction 2 has the same title as another. Give each direction its own name.'
    });
    expect(makeDirections([PROPOSED[0], { ...PROPOSED[1], palette: [{ color: '#abc' }, { color: '#112233' }] }])).toEqual({
      error: expect.stringMatching(/^Direction 2 could not be read: .*six-digit hex values like #1f3a5c/)
    });
    // One colour it can't read among ones it can: refused, never shown without it.
    expect(
      makeDirections([PROPOSED[0], { ...PROPOSED[1], palette: [{ color: '#112233' }, { color: '#445566' }, { color: 'blue' }] }])
    ).toEqual({ error: expect.stringMatching(/^Direction 2 could not be read/) });
  });

  it('reads back only cards it can show: never a damaged one, a repeated one, or more than three', () => {
    const [a, b] = (makeDirections(PROPOSED) as { list: ReturnType<typeof storedDirections> }).list;
    const c = { ...b, id: 'dd_third00', title: 'Third' };
    const d = { ...b, id: 'dd_fourth0', title: 'Fourth' };
    expect(storedDirections([a, b, c, d]).map((x) => x.title)).toEqual(['Quiet Modernism', 'Warm Craft', 'Third']);
    expect(MAX_DIRECTIONS).toBe(3);
    expect(storedDirections([a, { ...a, title: 'Again' }, { ...b, id: 'dd_other00', title: 'QUIET MODERNISM' }])).toEqual([a]);
    expect(storedDirections('nope')).toEqual([]);
    expect(storedDirections(undefined)).toEqual([]);
    expect(readDirection({ ...a, id: 'not-an-id' })).toBeNull();
    expect(readDirection({ ...a, palette: [{ color: '#ffffff' }] })).toBeNull();
    expect(readDirection({ ...a, palette: [{ color: 'red' }, { color: '#000000' }, { color: '#ffffff' }] })?.palette).toHaveLength(2);
    // Six colours at most: a seventh is not shown.
    const seven = Array.from({ length: 7 }, (_, i) => ({ color: `#00000${i}` }));
    expect(readDirection({ ...a, palette: seven })?.palette).toEqual(seven.slice(0, 6));
    expect(readDirection({ ...a, emphasis: '' })).toBeNull();
    expect(readDirection({ ...a, headingFont: 'x'.repeat(200) })).toBeNull();
  });

  it('is asked for when the author wants distinct looks to choose between, and not otherwise', () => {
    for (const t of [
      'Give me three distinct visual directions for this architecture studio',
      'Some design ideas for the homepage?',
      'Show me a few different looks I could try',
      'What could the site look like if it were more playful?',
      'Can you suggest style options for the bakery?',
      'Make a moodboard for a calmer brand',
      'Could you put together a mood board?',
      'Give me three homepage redesign options',
      'Ideas for the site’s look and feel',
      'Two contrasting aesthetics for the portfolio'
    ])
      expect(asksForDirections(t), t).toBe(true);
    for (const t of [
      'Make the hero heading bigger',
      'Give me ideas for blog posts',
      'What are the menu options?',
      'Add a contact page with directions to the studio',
      'Change the button style',
      'Redesign the footer'
    ])
      expect(asksForDirections(t), t).toBe(false);
  });

  it('is offered by the tools for a request that asks for directions, never to a guest, a task, a focused model or a variation', () => {
    const caps = {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
    const state = createStarterState('business', 'Test', false);
    const names = (o: Partial<Parameters<typeof toolsForRun>[0]>) =>
      toolsForRun({ state, selection: null, capabilities: caps, codeEnabled: false, definitionOps: false, ...o }).tools.map((t) => t.name);
    expect(names({ ask: true, directionsRequest: true })).toContain('propose_design_directions');
    expect(names({ directionsRequest: true })).toContain('propose_design_directions');
    expect(names({ ask: true })).not.toContain('propose_design_directions');
    expect(names({})).not.toContain('propose_design_directions');
    expect(names({ directionsRequest: true, focused: true })).not.toContain('propose_design_directions');
    expect(names({ directionsRequest: true, task: 'component' })).not.toContain('propose_design_directions');
    expect(names({ directionsRequest: true, delegated: true })).not.toContain('propose_design_directions');
    // A variation tries one direction; it proposes none of its own.
    expect(draftTool('propose_design_directions')).toBe(false);
    expect(activityLabel({ name: 'propose_design_directions', arguments: JSON.stringify({ directions: PROPOSED }) }, { state })).toBe(
      'Proposing 2 design directions'
    );
  });
});

describe('design directions on a reply (#5179)', () => {
  it('a question proposes them: kept on its reply, through a reload and a fork, with nothing changed on the site', async () => {
    const env = await setup([
      () => call('p1', 'propose_design_directions', { directions: PROPOSED }),
      () => finish('Two directions to try.')
    ]);
    const revision = env.session.revision;
    const { message, result, conversationId } = await env.run('Give me two distinct visual directions for this studio', { mode: 'ask' });
    expect(env.adapter.requests[0].tools.map((t) => t.name)).toContain('propose_design_directions');
    expect(lastResult(env.adapter.requests[1])).toMatchObject({ ok: true, shown: ['Quiet Modernism', 'Warm Craft'] });
    expect(result).toMatchObject({ status: 'no-changes', ask: true, summary: 'Two directions to try.' });
    expect(result.directions?.map((d) => d.title)).toEqual(['Quiet Modernism', 'Warm Craft']);
    // Read as an answer, with its cards on it.
    expect(answerOnly(result, false)).toBe(true);
    expect(env.session.revision).toBe(revision);
    // Kept with the conversation, read back as they were.
    const stored = JSON.parse(
      readFileSync(join(env.dir, '.siteorigin', 'sessions', 'chat', `${conversationId}.json`), 'utf8')
    ) as Conversation;
    expect(storedDirections(stored.messages.at(-1)?.result?.directions)).toEqual(result.directions);
    expect((await env.orch.readConversation(conversationId)).conversation.messages.at(-1)?.result?.directions).toEqual(result.directions);
    // A fork copies the reply, its cards and their IDs with it.
    const fork = await env.orch.forkConversation(conversationId, { throughMessageId: message.id });
    expect(fork.messages.at(-1)?.result?.directions).toEqual(result.directions);
  });

  it('cards that came with no words of their own are introduced, so the answer is never empty', async () => {
    const env = await setup([() => call('p1', 'propose_design_directions', { directions: PROPOSED }), () => finish('')]);
    const { result } = await env.run('Some design ideas for the homepage?', { mode: 'ask' });
    expect(result.status).toBe('no-changes');
    expect(result.summary).toBe(directionsIntro(2));
    expect(result.directions).toHaveLength(2);
  });

  it('an edit proposes them beside its answer; a proposal refused and never made again leaves no cards', async () => {
    const env = await setup([
      () => call('p1', 'propose_design_directions', { directions: PROPOSED }),
      () => finish('Here are two looks to try before changing anything.')
    ]);
    const { result } = await env.run('Show me a few different looks I could try for the site', { scope: 'site', mode: 'edit' });
    expect(result.directions?.map((d) => d.title)).toEqual(['Quiet Modernism', 'Warm Craft']);

    const bad = await setup([
      () => call('p1', 'propose_design_directions', { directions: [PROPOSED[0], { ...PROPOSED[1], title: 'Quiet Modernism' }] }),
      () => finish('Quiet Modernism suits it, or Warm Craft.')
    ]);
    const refused = await bad.run('Give me two visual directions', { mode: 'ask' });
    expect(lastResult(bad.adapter.requests[1])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(refused.result.directions).toBeUndefined();
  });

  it('is not offered to an ordinary request, or to a small model, and a call that was never offered makes no cards', async () => {
    const env = await setup([() => call('p1', 'propose_design_directions', { directions: PROPOSED }), () => finish('Mon to Fri.')]);
    const { result } = await env.run('What are the studio hours?', { mode: 'ask' });
    expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('propose_design_directions');
    expect(result.directions).toBeUndefined();

    const small = await setup([() => finish('Quiet, or warm.')], 8000);
    await small.run('Give me three visual directions for this studio', { mode: 'ask' });
    expect(small.adapter.requests[0].tools.map((t) => t.name)).not.toContain('propose_design_directions');
  });

  it('is not offered in a conversation whose cards could never be branched: one with no design of its own beside another’s', async () => {
    const env = await setup([() => finish('Quiet, or warm.'), () => finish('Quiet, or warm.')]);
    const open = (await env.orch.loadConversations()).active.id;
    // The open conversation holds the site; one that neither holds it nor has a branch has no design to branch from.
    expect(env.session.directionsReady(open)).toBe(true);
    expect(env.session.directionsReady('c_nobody0')).toBe(false);
    await env.run('Give me three visual directions for this studio', { mode: 'ask' });
    expect(env.adapter.requests[0].tools.map((t) => t.name)).toContain('propose_design_directions');
    // Asked while it is read beside another conversation's request: not offered.
    env.session.directionsReady = () => false;
    await env.run('Give me three visual directions for this studio', { mode: 'ask' });
    expect(env.adapter.requests[1].tools.map((t) => t.name)).not.toContain('propose_design_directions');
  });

  it('the tool itself makes the cards and changes nothing', async () => {
    const env = await setup([]);
    const host = { state: () => env.session.state, revision: () => env.session.revision } as unknown as Parameters<typeof executeTool>[2];
    const r = await executeTool('propose_design_directions', JSON.stringify({ directions: PROPOSED }), host, 'call_1');
    expect(r.ok).toBe(true);
    expect(r.directions?.map((d) => d.title)).toEqual(['Quiet Modernism', 'Warm Craft']);
    expect(r.mutated).toBeFalsy();
  });
});

describe('a design direction’s branch', () => {
  const [card] = (makeDirections(PROPOSED) as { list: ReturnType<typeof storedDirections> }).list;

  it('is asked for the direction in full, as a whole-site edit of the page the directions were asked about', () => {
    expect(directionAsk(card)).toBe(
      [
        'Design direction “Quiet Modernism”: give this variation’s design this direction.',
        'Calm space lets the studio’s photography lead.',
        'Colors: Paper (#f4f1ec), Ink (#1f2a33), #c8a96a.',
        'Fonts: Inter for headings and Source Serif 4 for body text, or the closest the site can use.',
        'Layout and sections: A full-width project gallery straight after the hero.',
        'Change only this variation’s design; the other directions are tried in conversations of their own.'
      ].join('\n')
    );
    const state = createStarterState('business', 'Test', false);
    const about = Object.keys(state.pages).find((id) => id !== state.site.homePageId)!;
    expect(
      directionContext(
        {
          pageId: about,
          pageTitle: 'x',
          selection: { owner: { kind: 'page', id: about }, nodeId: 'n' } as never,
          selectionLabel: 'Hero',
          viewport: 390,
          mode: 'ask'
        },
        state
      )
    ).toEqual({
      pageId: about,
      pageTitle: state.pages[about].title,
      selection: null,
      selectionLabel: null,
      viewport: 390,
      mode: 'edit',
      scope: 'site'
    });
    expect(
      directionContext({ pageId: about, pageTitle: 'x', selection: null, selectionLabel: null, viewport: Infinity }, state).viewport
    ).toBe(1280);
    // A page the site no longer has: the home page.
    expect(
      directionContext({ pageId: 'p_gone', pageTitle: 'Gone', selection: null, selectionLabel: null, viewport: 0 }, state)
    ).toMatchObject({
      pageId: state.site.homePageId,
      viewport: 1280,
      scope: 'site'
    });
  });

  it('names its card in its lineage, through a reload, and a fork of it names none', () => {
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Studio',
      createdAt: '2026-12-01T00:00:00.000Z',
      messages: [
        { id: 'm_u', role: 'user', text: 'Directions?', time: '2026-12-01T00:00:00.000Z' },
        {
          id: 'm_a',
          role: 'assistant',
          text: 'Two.',
          time: '2026-12-01T00:00:01.000Z',
          runId: 'run_1',
          result: { status: 'no-changes', summary: 'Two.', changes: [], validation: [], canUndo: false, directions: [card] }
        }
      ]
    };
    const branch = forkOf(parent, { id: 'c_branch', createdAt: '2026-12-02T00:00:00.000Z', title: card.title, directionId: card.id });
    expect(branch.lineage).toMatchObject({ parentId: 'c_parent', throughMessageId: 'm_a', directionId: card.id });
    const named = { rootId: 'c_parent', parentId: 'c_parent', throughMessageId: 'm_a', directionId: card.id };
    expect(readLineage(JSON.parse(JSON.stringify(branch.lineage)))).toMatchObject(named);
    expect(summarize(branch).lineage).toMatchObject(named);
    expect(readLineage({ ...branch.lineage, directionId: '../x' })).not.toHaveProperty('directionId');
    const again = forkOf(branch, { id: 'c_again', createdAt: '2026-12-03T00:00:00.000Z' });
    expect(again.lineage).not.toHaveProperty('directionId');
    expect(again.messages.at(-1)?.result?.directions).toEqual([card]);
  });

  it('is found by the chat from the conversation list: the first made for each card of this conversation’s replies', () => {
    const time = '2026-12-01T00:00:00.000Z';
    const shown = {
      id: 'c_parent',
      messages: [
        { id: 'm_u', role: 'user', text: 'Directions?', time },
        { id: 'm_a', role: 'assistant', text: 'Two.', time },
        { id: 'm_u2', role: 'user', text: 'More directions?', time },
        { id: 'm_b', role: 'assistant', text: 'Two more.', time }
      ] satisfies ChatMessage[]
    };
    const at = (id: string, createdAt: string, parentId: string, through: string, directionId?: string, prompts?: string[]) => ({
      id,
      createdAt,
      ...(prompts ? { prompts } : {}),
      lineage: { parentId, throughMessageId: through, ...(directionId ? { directionId } : {}) }
    });
    const sent = (...more: string[]) => ['Directions?', ...more];
    const list = [
      at('c_late', '2026-12-03T00:00:00.000Z', 'c_parent', 'm_a', 'dd_one0000', sent('Design direction')),
      at('c_early', '2026-12-02T00:00:00.000Z', 'c_parent', 'm_a', 'dd_one0000', sent('Design direction')),
      at('c_plain', '2026-12-02T00:00:00.000Z', 'c_parent', 'm_a'),
      at('c_elsewhere', '2026-12-02T00:00:00.000Z', 'c_other', 'm_a', 'dd_two0000'),
      // The same card on another reply is another card's branch.
      at('c_later_reply', '2026-12-02T00:00:00.000Z', 'c_parent', 'm_b', 'dd_one0000', [...sent('More directions?'), 'Design direction']),
      // Made but never sent its direction: it asks nothing its reply hadn't, so its card offers Try this direction again.
      at('c_unsent', '2026-12-02T00:00:00.000Z', 'c_parent', 'm_a', 'dd_two0000', sent())
    ];
    const found = directionBranches(shown, list);
    expect([...found].sort()).toEqual(
      [
        [directionKey('m_a', 'dd_one0000'), 'c_early'],
        [directionKey('m_b', 'dd_one0000'), 'c_later_reply']
      ].sort()
    );
    expect(directionKey('m_a', 'dd_one0000')).not.toBe(directionKey('m_b', 'dd_one0000'));
    expect(directionBranches(null, list).size).toBe(0);
  });

  it('Compare all directions shows the conversation and every branch asked for, in the family’s order', () => {
    const m = (id: string, createdAt: string): FamilyMember => ({
      id,
      title: id,
      createdAt,
      ...(id === 'c_root' ? {} : { lineage: { rootId: 'c_root', parentId: 'c_root' } })
    });
    const family = [
      m('c_root', '2026-12-01'),
      m('c_old', '2026-12-02'),
      m('c_a', '2026-12-03'),
      m('c_b', '2026-12-04'),
      m('c_c', '2026-12-05')
    ];
    expect(askedSelection(['c_root', 'c_c', 'c_a', 'c_b'], family, 'c_root')).toEqual(['c_root', 'c_a', 'c_b', 'c_c']);
    // Four boards at most: the first four asked for, in the family's order.
    const five = [...family, m('c_d', '2026-12-06')];
    expect(askedSelection(['c_d', 'c_c', 'c_root', 'c_b', 'c_a'], five, 'c_root')).toEqual(['c_root', 'c_b', 'c_c', 'c_d']);
    // Gone from the family, or too few to compare: the stage's own first choice.
    expect(askedSelection(['c_root', 'c_gone'], family, 'c_root')).toEqual(firstSelection(family, 'c_root'));
  });
});
