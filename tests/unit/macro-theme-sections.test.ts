/**
 * The assistant's page tool places a chosen installed theme's sections (#3801): a section or block that names a theme
 * with packId gets that theme's design, installed on first use through node.insert's packId (#3796), with that
 * design's options, properties and slots enforced; a bare componentId still means the site theme's. Two themes may
 * each ship a design under one componentId, so a call updates only the placement of the theme it names.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { listThemes, registerPacks } from '@catalogue/index';
import { P } from '@catalogue/dsl';
import { Orchestrator } from '@agent/orchestrator';
import { toolsForRun } from '@agent/tools';
import { upsertToolSchema } from '@agent/macros';
import { hasOpenSchema } from '@agent/propschema';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { restorePacks } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';

const ALT = 'foundation-alt';

/** The development fixture as a theme of its own design: its split hero has an option and a property the site theme's lacks, and it ships no centered hero. */
function altDesign(c: ComponentDefinition): ComponentDefinition {
  if (c.componentId !== 'hero.split') return c;
  const tone = c.variantAxes!.tone!;
  return {
    ...c,
    name: 'Alt split hero',
    properties: { ...c.properties, badge: P.str('Badge', '') },
    variantAxes: { ...c.variantAxes, tone: { ...tone, options: { ...tone.options, glow: { label: 'Glow' } } } }
  };
}
beforeAll(() => registerPacks(listThemes().map((p) => (p.id === ALT ? { ...p, components: p.components.filter((c) => c.componentId !== 'hero.centered').map(altDesign) } : p))));
afterAll(() => restorePacks());

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
  capabilities(): ModelCapabilities {
    return { toolCalling: 'native', streaming: true, strictSchemas: false, parallelToolCalls: true, contextWindowTokens: 200000, maxOutputTokens: 32000 };
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    yield* turn(req);
  }
}

const upsert = (id: string, args: unknown): ModelEvent[] => [{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name: 'upsert_page_with_sections', arguments: JSON.stringify(args) }] }];
const finish = (): ModelEvent[] => [{ type: 'done', stopReason: 'end', text: 'Finished.', toolCalls: [] }];
/** The result of the tool call the request before `req` made. */
const resultIn = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** One run of the assistant on a Foundation site, the model's turns scripted. */
async function runWith(turns: Turn[], prepare?: (s: ProjectState) => void, session?: ProjectSession) {
  if (!session) {
    const dir = mkdtempSync(join(tmpdir(), 'so-theme-macro-'));
    dirs.push(dir);
    const initial = createStarterState('business', 'Test Studio', false, 'foundation');
    prepare?.(initial);
    session = await ProjectSession.create(dir, initial);
  }
  const s = session;
  const adapter = new FakeAdapter(turns);
  const events: AiEvent[] = [];
  const orch = new Orchestrator({
    session: () => s,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined
  });
  const ctx: ChatContext = { pageId: s.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
  const r = await orch.send('Build the page.', ctx);
  expect(r.ok).toBe(true);
  while (orch.busy) await new Promise((res) => setTimeout(res, 5));
  return { session: s, adapter };
}

const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!;
const sectionsOf = (s: ProjectState, route: string) => {
  const p = pageAt(s, route);
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode);
};

describe('page macros placing a chosen theme’s sections', () => {
  it('builds one page from both themes’ hero.split, installing the other theme’s on first use, and updates each in place', async () => {
    const { session, adapter } = await runWith([
      () =>
        upsert('m1', {
          slug: 'mixed',
          sections: [
            { componentId: 'hero.split', packId: ALT, variant: 'glow', props: { heading: 'Alt hero', badge: 'New' } },
            { componentId: 'hero.split', props: { heading: 'Site hero' } }
          ]
        }),
      () => upsert('m2', { slug: 'mixed', sections: [{ componentId: 'hero.split', packId: ALT, props: { heading: 'Alt again' } }] }),
      () => upsert('m3', { slug: 'mixed', sections: [{ componentId: 'hero.split', props: { heading: 'Site again' } }] }),
      () => finish()
    ]);
    const first = resultIn(adapter.requests[1]);
    expect(first.ok).toBe(true);
    expect(first.sections.map((x: { componentId: string; packId?: string }) => [x.componentId, x.packId])).toEqual([
      ['hero.split', ALT],
      ['hero.split', undefined]
    ]);
    // The page as the first call left it, from the result: later calls change only the headings.
    const s = session.state;
    const [alt, own] = sectionsOf(s, '/mixed/');
    expect([alt.id, own.id]).toEqual(first.sections.map((x: { nodeId: string }) => x.nodeId));
    expect([alt.definitionId, own.definitionId]).toEqual([`${ALT}.hero.split`, 'foundation.hero.split']);
    expect(s.components[`${ALT}.hero.split`]).toMatchObject({ componentId: 'hero.split', owner: 'theme', provenance: { pack: ALT } });
    expect(s.themeLock.components[`${ALT}.hero.split`]).toMatchObject({ componentId: 'hero.split' });
    expect(alt.variants?.tone).toBe('glow');
    expect(alt.props.badge).toBe('New');
    // Each later call names one theme's hero and updates only that one, where it is.
    expect(resultIn(adapter.requests[2]).sections[0]).toMatchObject({ nodeId: alt.id, componentId: 'hero.split', packId: ALT });
    expect(resultIn(adapter.requests[3]).sections[0]).toMatchObject({ nodeId: own.id, componentId: 'hero.split' });
    const after = sectionsOf(session.state, '/mixed/');
    expect(after.map((n) => [n.id, n.definitionId, n.props.heading])).toEqual([
      [alt.id, `${ALT}.hero.split`, 'Alt again'],
      [own.id, 'foundation.hero.split', 'Site again']
    ]);
  });

  it('never takes one theme’s placement for the other’s: a page holding only one of them gets the other added', async () => {
    const { session, adapter } = await runWith([
      () => upsert('o1', { slug: 'only-alt', sections: [{ componentId: 'hero.split', packId: ALT, props: { heading: 'Alt hero' } }] }),
      () => upsert('o2', { slug: 'only-alt', sections: [{ componentId: 'hero.split', props: { heading: 'Site hero' } }] }),
      () => upsert('o3', { slug: 'only-site', sections: [{ componentId: 'hero.split', props: { heading: 'Site hero' } }] }),
      () => upsert('o4', { slug: 'only-site', sections: [{ componentId: 'hero.split', packId: ALT, props: { heading: 'Alt hero' } }] }),
      () => finish()
    ]);
    for (const i of [1, 2, 3, 4]) expect(resultIn(adapter.requests[i]).ok).toBe(true);
    const s = session.state;
    expect(sectionsOf(s, '/only-alt/').map((n) => [n.definitionId, n.props.heading])).toEqual([
      [`${ALT}.hero.split`, 'Alt hero'],
      ['foundation.hero.split', 'Site hero']
    ]);
    expect(sectionsOf(s, '/only-site/').map((n) => [n.definitionId, n.props.heading])).toEqual([
      ['foundation.hero.split', 'Site hero'],
      [`${ALT}.hero.split`, 'Alt hero']
    ]);
  });

  it('holds a section to the named theme’s design: its options and properties, and nothing at all when one is wrong', async () => {
    const { session, adapter } = await runWith([
      // The other theme's option and property, sent to the site theme's design.
      () => upsert('e1', { slug: 'strict', sections: [{ componentId: 'hero.split', variant: 'glow', props: { heading: 'Hi', badge: 'New' } }] }),
      // A theme that isn't installed, and one that ships no such section.
      () => upsert('e2', { slug: 'strict', sections: [{ componentId: 'hero.split', packId: 'no-such-theme' }, { componentId: 'hero.centered', packId: ALT }, { componentId: 'block.feature', packId: ALT }] }),
      () => finish()
    ]);
    const wrong = resultIn(adapter.requests[1]);
    expect(wrong.ok).toBe(false);
    const first = JSON.stringify(wrong);
    expect(first).toContain('glow');
    expect(first).toContain('badge');
    const missing = resultIn(adapter.requests[2]);
    expect(missing.ok).toBe(false);
    const text = JSON.stringify(missing);
    expect(text).toContain('sections[0].packId');
    expect(text).toContain('the theme \\"no-such-theme\\" is not installed');
    expect(text).toContain('sections[1].componentId');
    expect(text).toContain('has no section \\"hero.centered\\"');
    // A block named among the sections is shown where it goes, with its theme.
    expect(text).toContain('sections[2].componentId');
    expect(text).toContain(`\\"componentId\\": \\"block.feature\\", \\"packId\\": \\"${ALT}\\"`);
    const s = session.state;
    expect(Object.values(s.pages).some((p) => p.route === '/strict/')).toBe(false);
    expect(Object.keys(s.components).some((id) => id.startsWith(`${ALT}.`))).toBe(false);
  });

  it('places the named theme’s blocks in a section’s slots, beside the site theme’s, and updates each by its theme', async () => {
    const card = (title: string) => ({ props: { title, description: `${title} text.` } });
    const { session, adapter } = await runWith([
      () =>
        upsert('b1', {
          slug: 'cards',
          sections: [
            {
              componentId: 'layout.section',
              packId: ALT,
              slots: { content: [{ componentId: 'block.feature', packId: ALT, ...card('Alt card') }, { componentId: 'block.feature', ...card('Site card') }] }
            }
          ]
        }),
      () =>
        upsert('b2', {
          slug: 'cards',
          sections: [{ componentId: 'layout.section', packId: ALT, slots: { content: [{ componentId: 'block.feature', ...card('Site card, again') }, { componentId: 'block.feature', packId: ALT, ...card('Alt card, again') }] } }]
        }),
      () => finish()
    ]);
    const placed = resultIn(adapter.requests[1]);
    expect(placed.ok).toBe(true);
    expect(placed.sections[0]).toMatchObject({ componentId: 'layout.section', packId: ALT });
    expect(placed.sections[0].slots.content.map((b: { componentId: string; packId?: string }) => [b.componentId, b.packId])).toEqual([
      ['block.feature', ALT],
      ['block.feature', undefined]
    ]);
    const [altCard, siteCard] = placed.sections[0].slots.content.map((b: { nodeId: string }) => b.nodeId);
    expect(resultIn(adapter.requests[2]).ok).toBe(true);
    const s = session.state;
    const page = pageAt(s, '/cards/');
    const [section] = sectionsOf(s, '/cards/');
    expect(section.definitionId).toBe(`${ALT}.layout.section`);
    // Swapped in place: each card kept its node and its theme's design.
    expect(section.slots!.content).toEqual([siteCard, altCard]);
    const cards = section.slots!.content.map((id) => page.nodes[id] as InstanceNode);
    expect(cards.map((n) => [n.definitionId, n.props.title])).toEqual([
      ['foundation.block.feature', 'Site card, again'],
      [`${ALT}.block.feature`, 'Alt card, again']
    ]);
  });
});

describe('the page tool’s schema for other themes', () => {
  it('offers a large model one branch naming any other installed theme, and keeps a small model’s closed', () => {
    const state = createStarterState('business', 'Test Studio', false, 'foundation');
    const branches = (upsertToolSchema(state).properties as { sections: { items: { oneOf: Array<{ properties: Record<string, { enum?: string[] }>; required: string[] }> } } }).sections.items.oneOf;
    const other = branches.filter((b) => b.required.includes('packId'));
    expect(other).toHaveLength(1);
    expect(other[0].properties.packId.enum).toEqual(listThemes().map((t) => t.id).filter((id) => id !== 'foundation'));
    // Every other branch is the site theme's or the project's, typed and without a theme.
    expect(branches.filter((b) => !b.required.includes('packId')).every((b) => b.properties.componentId.enum?.length === 1 && !('packId' in b.properties))).toBe(true);
    const small = toolsForRun({ state, selection: null, capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 8000 }, codeEnabled: false, definitionOps: false });
    const focused = small.tools.find((t) => t.name === 'upsert_page_with_sections')!.parameters;
    expect(hasOpenSchema(focused)).toBe(false);
    expect(JSON.stringify(focused)).not.toContain('"packId"');
  });
});
