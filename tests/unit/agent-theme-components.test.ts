/**
 * The assistant finds, reads and places another installed theme's component (#3800): search_components lists every
 * installed theme's components, each of another theme's with its packId, so two themes' same-ID components are told
 * apart; read_component reads one before the project has it; node.insert with packId places it; and a bare component
 * ID still means the site theme's.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { executeTool, findsOtherThemes, FOCUSED_PAGE_OPERATIONS, toolDefinitions, type ToolHost } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';
import { restorePacks } from './fixtures/packs';

const OTHER = 'foundation-alt';
const OTHER_NAME = 'Kowhai';

/** The packs as loaded, before any test changes them. */
let loaded: ThemePack[] = [];
/** The development fixture as an installed theme of its own (or still a fixture): its pricing goes by another name. */
const twoThemes = (devOnly = false) =>
  registerPacks(
    loaded.map((p) =>
      p.id === OTHER
        ? {
            ...p,
            name: OTHER_NAME,
            devOnly,
            components: p.components.map((c) => (c.componentId === 'pricing.plans' ? { ...c, name: 'Kowhai pricing' } : c))
          }
        : p
    )
  );
beforeAll(() => {
  loaded = listThemes();
  twoThemes();
});
afterAll(() => restorePacks());

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

/** Replays scripted turns, as agent.test.ts's adapter does. */
class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000,
      ...this.caps
    } as ReturnType<AgentModelAdapter['capabilities']>;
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

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
/** The result of the last tool call the request carries. */
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const blank = () => createStarterState('blank', 'Kowhai Studio', false, 'foundation');

async function setup(turns: Turn[], caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-agent-themes-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, blank());
  const adapter = new FakeAdapter(turns, caps);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => false
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string) => {
    const r = await orch.send(text, ctx);
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  return { session, adapter, run };
}

/** A host over a project in memory, as a run's tools see it. */
function host(start: ProjectState, findsOtherThemes?: boolean): ToolHost {
  let state = start;
  let revision = 1;
  return {
    state: () => state,
    revision: () => revision,
    diagnostics: () => [],
    apply: async (ops: EditOperation[]) => {
      state = applyOperations(state, ops).state;
      return { ok: true, revision: ++revision };
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    ...(findsOtherThemes === undefined ? {} : { findsOtherThemes: () => findsOtherThemes })
  };
}
const tool = async (h: ToolHost, name: string, args: unknown) =>
  (await executeTool(name, JSON.stringify(args), h, `call_${name}`)) as { ok: boolean; content: Record<string, any> };
type Hit = { componentId?: string; packId?: string; theme?: string; name: string };
const pricing = (results: Hit[]) =>
  results.filter((r) => r.componentId === 'pricing.plans').map((r) => ({ packId: r.packId, theme: r.theme, name: r.name }));

describe('another installed theme’s components, from Chat', () => {
  it('finds both themes’ pricing, reads the other theme’s before the project has it, and places each by its theme', async () => {
    let searched: Hit[] = [];
    let read: Record<string, any> = {};
    let installedWhenRead = true;
    let before: { state: ProjectState; revision: number } | undefined;
    let unchanged = false;
    let applied: Record<string, any> = {};
    const env = await setup([
      () => call('s', 'search_components', { query: 'pricing' }),
      (req) => {
        searched = lastResult(req).results;
        const hit = searched.find((r) => r.packId === OTHER && r.componentId === 'pricing.plans')!;
        before = { state: structuredClone(env.session.state), revision: env.session.revision };
        return call('r', 'read_component', { componentId: hit.componentId, packId: hit.packId });
      },
      (req) => {
        read = lastResult(req);
        installedWhenRead = Object.hasOwn(env.session.state.components, `${OTHER}.pricing.plans`);
        // Reading changed nothing: the placement is made at the revision the read saw.
        unchanged = env.session.revision === before!.revision && JSON.stringify(env.session.state) === JSON.stringify(before!.state);
        const owner = { kind: 'page', id: env.session.state.site.homePageId };
        return call('a', 'apply_operations', {
          expectedRevision: before!.revision,
          operations: [
            { type: 'node.insert', owner, parentId: null, ...read.placeWith },
            { type: 'node.insert', owner, parentId: null, componentId: 'pricing.plans' }
          ]
        });
      },
      (req) => {
        applied = lastResult(req);
        return finish('Added both pricing sections.');
      }
    ]);
    await env.run('Add the pricing section from the Kowhai theme, and our own pricing under it');

    // Both themes' pricing.plans, told apart by the theme; the site theme's, as a bare ID, comes first.
    expect(pricing(searched)).toEqual([
      { packId: undefined, theme: undefined, name: 'Pricing' },
      { packId: OTHER, theme: OTHER_NAME, name: 'Kowhai pricing' }
    ]);
    expect(searched.findIndex((r) => r.componentId === 'pricing.plans' && !r.packId)).toBeLessThan(
      searched.findIndex((r) => r.packId === OTHER && r.componentId === 'pricing.plans')
    );

    // Read from that theme before the project had it, naming how to place it.
    expect(installedWhenRead).toBe(false);
    expect(unchanged).toBe(true);
    expect(read).toMatchObject({
      packId: OTHER,
      theme: OTHER_NAME,
      placeWith: { componentId: 'pricing.plans', packId: OTHER },
      definitionId: `${OTHER}.pricing.plans`,
      name: 'Kowhai pricing'
    });
    // The site theme's worked examples place a bare ID: never offered for another theme's design.
    expect(read.workedExamples).toBeUndefined();

    expect(applied.ok).toBe(true);
    const home = env.session.state.pages[env.session.state.site.homePageId];
    const placed = home.rootIds.slice(-2).map((id) => (home.nodes[id] as InstanceNode).definitionId);
    expect(placed).toEqual([`${OTHER}.pricing.plans`, 'foundation.pricing.plans']);
    expect(env.session.state.site.themeId).toBe('foundation');
  });

  it('lists only the site theme’s for a small model’s run, which cannot place another theme’s', async () => {
    let searched: Hit[] = [];
    const env = await setup(
      [
        () => call('s', 'search_components', { query: 'pricing' }),
        (req) => {
          searched = lastResult(req).results;
          return finish('Found it.');
        }
      ],
      { contextWindowTokens: 60_000 }
    );
    await env.run('Find a pricing section');
    expect(pricing(searched)).toEqual([{ packId: undefined, theme: undefined, name: 'Pricing' }]);
    expect(searched.some((r) => r.packId)).toBe(false);
  });
});

describe('which runs find another theme’s components', () => {
  const full = toolDefinitions({ codeEnabled: false, definitionOps: false });
  const pageOnly = toolDefinitions({ codeEnabled: false, definitionOps: false, operations: FOCUSED_PAGE_OPERATIONS });

  it('is a question, or a run that can place one, and never a live session guest’s', () => {
    expect(findsOtherThemes(full, { ask: false, delegated: false })).toBe(true);
    // A small model's page run builds with its page tool, which places the site theme's alone.
    expect(findsOtherThemes(pageOnly, { ask: false, delegated: false })).toBe(false);
    expect(findsOtherThemes([], { ask: true, delegated: false })).toBe(true);
    // A guest may not place another theme's component, whatever the run offers.
    expect(findsOtherThemes(full, { ask: false, delegated: true })).toBe(false);
    expect(findsOtherThemes(full, { ask: true, delegated: true })).toBe(false);
  });
});

describe('search_components and read_component across themes', () => {
  it('finds another theme’s component by its theme’s name', async () => {
    const results: Hit[] = (await tool(host(blank()), 'search_components', { query: 'kowhai pricing', limit: 1 })).content.results;
    expect(results.map((r) => [r.componentId, r.packId])).toEqual([['pricing.plans', OTHER]]);
    // The theme's name alone lists its components, whatever their own words say.
    const named: Hit[] = (await tool(host(blank()), 'search_components', { query: 'Kowhai', limit: 5 })).content.results;
    expect(named).toHaveLength(5);
    expect(named.every((r) => r.packId === OTHER && r.theme === OTHER_NAME)).toBe(true);
    expect(named.some((r) => r.componentId !== 'pricing.plans')).toBe(true);
  });

  it('reads and places by another theme when it is the site’s, with the default theme named', async () => {
    const s = createStarterState('blank', 'Kowhai Studio', false, OTHER);
    expect(s.site.themeId).toBe(OTHER);
    const h = host(s);
    const results: Hit[] = (await tool(h, 'search_components', { query: 'pricing' })).content.results;
    expect(pricing(results)).toEqual([
      { packId: undefined, theme: undefined, name: 'Kowhai pricing' },
      { packId: 'foundation', theme: 'Foundation', name: 'Pricing' }
    ]);
    const bare = await tool(h, 'read_component', { componentId: 'pricing.plans' });
    expect(bare.content).toMatchObject({ definitionId: `${OTHER}.pricing.plans`, name: 'Kowhai pricing' });
    expect(bare.content.packId).toBeUndefined();
    const other = await tool(h, 'read_component', { componentId: 'pricing.plans', packId: 'foundation' });
    expect(other.content).toMatchObject({ packId: 'foundation', definitionId: 'foundation.pricing.plans', name: 'Pricing' });
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const r = applyOperations(s, [
      { type: 'node.insert', owner, parentId: null, componentId: 'pricing.plans' },
      { type: 'node.insert', owner, parentId: null, ...other.content.placeWith }
    ]);
    expect(r.results.map((x) => (r.state.pages[s.site.homePageId].nodes[x.nodeId as string] as InstanceNode).definitionId)).toEqual([
      `${OTHER}.pricing.plans`,
      'foundation.pricing.plans'
    ]);
  });

  it('leaves a development fixture out, and another theme out where the run cannot place it', async () => {
    expect(pricing((await tool(host(blank()), 'search_components', { query: 'pricing' })).content.results).map((r) => r.packId)).toEqual([
      undefined,
      OTHER
    ]);
    expect(
      pricing((await tool(host(blank(), false), 'search_components', { query: 'pricing' })).content.results).map((r) => r.packId)
    ).toEqual([undefined]);
    twoThemes(true);
    try {
      expect(pricing((await tool(host(blank()), 'search_components', { query: 'pricing' })).content.results).map((r) => r.packId)).toEqual([
        undefined
      ]);
    } finally {
      twoThemes();
    }
  });

  it('reads another theme’s component only where the run finds them, or once the project has it', async () => {
    const refused = await tool(host(blank(), false), 'read_component', { componentId: 'pricing.plans', packId: OTHER });
    expect(refused.ok).toBe(false);
    expect(refused.content.error.message).toMatch(/not offered to this request/);
    const s = blank();
    const st = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, parentId: null, componentId: 'pricing.plans', packId: OTHER }
    ]).state;
    const kept = await tool(host(st, false), 'read_component', { componentId: 'pricing.plans', packId: OTHER });
    expect(kept.content).toMatchObject({ packId: OTHER, definitionId: `${OTHER}.pricing.plans` });
  });

  it('reads a bare ID, or the site theme named outright, as the site theme’s', async () => {
    const h = host(blank());
    for (const args of [{ componentId: 'pricing.plans' }, { componentId: 'pricing.plans', packId: 'foundation' }]) {
      const r = await tool(h, 'read_component', args);
      expect(r.ok).toBe(true);
      expect(r.content).toMatchObject({ definitionId: 'foundation.pricing.plans', name: 'Pricing' });
      expect(r.content.packId).toBeUndefined();
      expect(r.content.placeWith).toBeUndefined();
      // The site theme's own worked examples come with it.
      expect(r.content.workedExamples?.length).toBeGreaterThan(0);
    }
  });

  it('reads the project’s copy once it has one, still naming its theme', async () => {
    const s = blank();
    const st = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, parentId: null, componentId: 'pricing.plans', packId: OTHER }
    ]).state;
    st.components[`${OTHER}.pricing.plans`].description = 'As this project keeps it';
    const r = await tool(host(st), 'read_component', { componentId: 'pricing.plans', packId: OTHER });
    expect(r.content).toMatchObject({ packId: OTHER, definitionId: `${OTHER}.pricing.plans`, description: 'As this project keeps it' });
    // Its design, a part at a time, names the theme with every part.
    const design = await tool(host(st), 'read_component', { componentId: 'pricing.plans', packId: OTHER, structure: true });
    expect(design.ok).toBe(true);
    expect(design.content.packId).toBe(OTHER);
    const css = await tool(host(st), 'read_component', { componentId: 'pricing.plans', packId: OTHER, structure: true, section: 'css' });
    expect(css.ok).toBe(true);
    expect(css.content).toMatchObject({
      packId: OTHER,
      placeWith: { componentId: 'pricing.plans', packId: OTHER },
      definitionId: `${OTHER}.pricing.plans`
    });
    // Read by its definitionId, as the page names it: still that theme's, without the site theme's examples.
    const byId = await tool(host(st), 'read_component', { definitionId: `${OTHER}.pricing.plans` });
    expect(byId.content).toMatchObject({ packId: OTHER, theme: OTHER_NAME, placeWith: { componentId: 'pricing.plans', packId: OTHER } });
    expect(byId.content.workedExamples).toBeUndefined();
    // A componentId sent beside it names nothing of what was read.
    const mixed = await tool(host(st), 'read_component', { definitionId: `${OTHER}.pricing.plans`, componentId: 'team.grid' });
    expect(mixed.content.placeWith).toEqual({ componentId: 'pricing.plans', packId: OTHER });
    // With its theme no longer installed, the copy the project keeps still never takes the site theme's examples.
    registerPacks(loaded.filter((p) => p.id !== OTHER));
    try {
      const kept = await tool(host(st), 'read_component', { definitionId: `${OTHER}.pricing.plans` });
      expect(kept.ok).toBe(true);
      expect(kept.content.workedExamples).toBeUndefined();
      expect(kept.content.packId).toBeUndefined();
    } finally {
      twoThemes();
    }
  });

  it('refuses a theme that is not installed, a component the theme lacks, and packId without a componentId', async () => {
    const h = host(blank());
    const refusal = async (args: unknown) => {
      const r = await tool(h, 'read_component', args);
      expect(r.ok).toBe(false);
      return String(r.content.error.message);
    };
    expect(await refusal({ componentId: 'pricing.plans', packId: 'nowhere' })).toMatch(/"nowhere" is not installed/);
    registerPacks(
      listThemes().map((p) => (p.id === OTHER ? { ...p, components: p.components.filter((c) => c.componentId !== 'pricing.plans') } : p))
    );
    try {
      // The site theme has it; the named theme does not, and it is never read in its place.
      expect(await refusal({ componentId: 'pricing.plans', packId: OTHER })).toMatch(/Kowhai has no component "pricing.plans"/);
    } finally {
      twoThemes();
    }
    expect(await refusal({ packId: OTHER })).toMatch(/packId names the theme of a componentId/);
    expect(await refusal({ definitionId: 'foundation.pricing.plans', packId: OTHER })).toMatch(/packId names the theme of a componentId/);
    expect(await refusal({ componentId: 'pricing.plans', definitionId: 'foundation.pricing.plans', packId: OTHER })).toMatch(
      /packId names the theme of a componentId/
    );
    // The shared header and footer are no component to place.
    expect(await refusal({ componentId: 'shell.header', packId: OTHER })).toMatch(/Kowhai has no component "shell.header"/);
  });
});
