/**
 * Content mode in the AI assistant (#2407): a client's request on a project whose design is protected can change its
 * copy, pictures, search details and posts, and never its brand, theme, styles, sections or code, whatever scope the
 * run has or the request asks for. The design tools are never offered, a call of one is refused by name, and every
 * operation is checked before the run's scope.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { SCHEMA_VERSION, type AssetRecord, type InstanceNode, type ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent, ToolDefinition } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

/** Replays scripted turns, keeping every request it was sent. */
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
    for (const ev of turn(req)) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const calls = (...list: Array<[string, string, unknown]>): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
});
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

/** A picture in the library, to swap into a section. */
const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A business site handed to a client in Content mode, with Developer mode on, and a run's turns scripted. */
async function setup(turns: Turn[], opts: { full?: boolean; capabilities?: Partial<ReturnType<AgentModelAdapter['capabilities']>> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-agent-content-'));
  dirs.push(dir);
  // A blog to write posts in, and a picture to swap in, set up before the project was handed over.
  const starter = createStarterState('business', 'Handoff', false);
  starter.assets.assets[PHOTO.id] = PHOTO;
  const initial = applyOperations(starter, [{ type: 'collection.create', collectionId: 'posts' }]).state;
  if (!opts.full) initial.manifest = { ...initial.manifest, editingMode: 'content' };
  // The owner's brief asks for nothing, but a client's request asks for a redesign: Content mode outranks both.
  initial.brief = { schemaVersion: SCHEMA_VERSION, ...initial.brief, notes: 'Client: Ana. Keep the tone warm.' };
  const session = await ProjectSession.create(dir, initial);
  sessions.push(session);
  const adapter = new FakeAdapter(turns, opts.capabilities);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => true
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'site'
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...ctx, ...extra });
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  return { session, adapter, run, events };
}

/** The Home page's placement of `definitionId`. */
function placed(s: ProjectState, definitionId: string) {
  const home = s.pages[s.site.homePageId];
  const node = Object.values(home.nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === definitionId);
  if (!node) throw new Error(`No ${definitionId} on Home`);
  return { owner: { kind: 'page' as const, id: home.id }, nodeId: node.id };
}

/** The first placement on Home with a picture of its own, and that property's name. */
function pictured(s: ProjectState) {
  const home = s.pages[s.site.homePageId];
  for (const id of Object.keys(home.nodes)) {
    const node = home.nodes[id];
    if (node.kind !== 'instance') continue;
    const prop = Object.entries(s.components[node.definitionId]?.properties ?? {}).find(([, p]) => p.type === 'image')?.[0];
    if (prop) return { owner: { kind: 'page' as const, id: home.id }, nodeId: id, prop };
  }
  throw new Error('No picture on Home');
}

/** The operation types an offered apply_operations accepts. */
function offeredOperations(tools: ToolDefinition[]): string[] {
  const apply = tools.find((t) => t.name === 'apply_operations');
  if (!apply) return [];
  const json = JSON.stringify(apply.parameters);
  return [...new Set([...json.matchAll(/"type":\{"type":"string","const":"([a-z]+\.[A-Za-z]+)"\}/g)].map((m) => m[1]))].sort();
}

/** What a tool result told the model, by its call ID, from the request after it. */
function resultOf(req: CanonicalModelRequest, callId: string): { text: string; isError: boolean } {
  const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === callId) as { content: unknown; isError: boolean } | undefined;
  if (!item) throw new Error(`No result for ${callId}`);
  return { text: typeof item.content === 'string' ? item.content : JSON.stringify(item.content), isError: item.isError };
}

// A placement's property going back to its design's default is checked as setting that default (#2831).
const CONTENT_OPERATIONS = ['asset.update', 'instance.resetProp', 'instance.setProp', 'node.setContent', 'page.update'];
const DESIGN_TOOLS = [
  'update_site_brand',
  'update_theme_component',
  'upsert_page_with_sections',
  'upsert_managed_component',
  'update_site_seo',
  'define_collection',
  'connect_collection_list',
  'apply_source_patch',
  'create_endpoint',
  'update_endpoint',
  'delete_endpoint',
  'declare_endpoint_variables',
  'test_endpoint'
];

describe('a whole-site AI request in Content mode', () => {
  it('is offered no design tool, only content operations, and told the design is protected', async () => {
    const { adapter, run } = await setup([() => finish('The design is protected.')]);
    await run('Redesign the site with a dark theme and new brand colors, and add an API endpoint for leads');
    const req = adapter.requests[0];
    const names = req.tools.map((t) => t.name);
    for (const name of DESIGN_TOOLS) expect(names).not.toContain(name);
    // Copy, pictures, search details and posts stay in reach.
    expect(names).toEqual(expect.arrayContaining(['apply_operations', 'update_page_seo', 'upsert_collection_entry', 'search_assets']));
    expect(offeredOperations(req.tools)).toEqual(CONTENT_OPERATIONS);
    // The rule outranks the request, its scope and the brief, and says how the owner turns it off.
    expect(req.system).toMatch(/Content mode is on: the site’s owner has protected its design/);
    expect(req.system).toMatch(/whatever the request, its scope or the project brief says/);
    expect(req.system).toMatch(/offer a content-only alternative/);
    expect(req.system).toMatch(/unlock design editing in the editor/);
    expect(req.system.indexOf('Content mode is on')).toBeLessThan(req.system.indexOf('Client: Ana'));
  });

  it('keeps every tool and operation of a project in full editing', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('b1', 'update_site_brand', { brandColor: '#112233' })], () => finish('Ok.')],
      { full: true }
    );
    const tokens = structuredClone(session.state.tokens);
    await run('Redesign the site with new brand colors');
    // The same brand change Content mode refuses lands.
    expect(resultOf(adapter.requests[1], 'b1').isError).toBe(false);
    expect(session.state.tokens).not.toEqual(tokens);
    const req = adapter.requests[0];
    expect(req.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['update_site_brand', 'upsert_page_with_sections']));
    expect(offeredOperations(req.tools)).toEqual(expect.arrayContaining(['theme.apply', 'token.set', 'node.remove']));
    expect(req.system).not.toMatch(/Content mode is on/);
  });

  it('gives a small model the content operations its withheld page tool would otherwise have made', async () => {
    const { adapter, run } = await setup([() => finish('Ok.')], { capabilities: { contextWindowTokens: 16000 } });
    await run('Rewrite the call to action');
    const req = adapter.requests[0];
    expect(req.tools.map((t) => t.name)).not.toContain('upsert_page_with_sections');
    expect(req.tools.map((t) => t.name)).not.toContain('update_site_brand');
    expect(offeredOperations(req.tools)).toEqual(CONTENT_OPERATIONS);
  });

  it('refuses update_site_brand, theme.apply, theme.refresh, token.set and a section’s removal, changing nothing', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    const attempts: Array<[string, string, () => unknown]> = [
      ['c1', 'update_site_brand', () => ({ brandColor: '#112233' })],
      [
        'c2',
        'apply_operations',
        () => ({ expectedRevision: 0, operations: [{ type: 'theme.apply', themeId: 'foundation', preset: 'dark' }] })
      ],
      ['c3', 'apply_operations', () => ({ expectedRevision: 0, operations: [{ type: 'theme.refresh' }] })],
      [
        'c4',
        'apply_operations',
        () => ({ expectedRevision: 0, operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#112233' }] })
      ],
      ['c5', 'apply_operations', () => ({ expectedRevision: 0, operations: [{ type: 'node.remove', ...cta }] })],
      ['c6', 'create_endpoint', () => ({ route: '/api/lead', language: 'ts' })]
    ];
    const turns: Turn[] = attempts.map(([id, name, args]) => () => [call(id, name, args())]);
    const { session, adapter, run } = await setup([...turns, () => finish('The design is protected in Content mode.')]);
    cta = placed(session.state, 'foundation.cta.banner');
    const before = structuredClone(session.state);
    const revision = session.revision;
    await run('Switch to a dark theme, change the brand color and remove the call to action');
    for (const [i, [id]] of attempts.entries()) {
      const r = resultOf(adapter.requests[i + 1], id);
      expect(r.isError, id).toBe(true);
      expect(r.text, id).toMatch(/SCOPE_MISMATCH/);
      expect(r.text, id).toMatch(/Content mode/);
    }
    // Nothing in any of them is content, so the model is told not to try again; a tool is named in its refusal.
    for (const [i, [id]] of attempts.entries()) expect(resultOf(adapter.requests[i + 1], id).text, id).toMatch(/"recoverable":false/);
    expect(resultOf(adapter.requests[1], 'c1').text).toMatch(/update_site_brand changes or runs the site’s design/);
    // theme.refresh names Content mode, not the update tool it is withheld from.
    expect(resultOf(adapter.requests[3], 'c3').text).not.toMatch(/update_theme_component/);
    expect(session.revision).toBe(revision);
    expect(session.state.tokens).toEqual(before.tokens);
    expect(session.state.site.themeId).toBe(before.site.themeId);
    expect(session.state.pages[cta.owner.id].nodes[cta.nodeId]).toBeDefined();
    expect(session.historyInfo().undoLabel).toBeFalsy();
  });

  it('refuses a batch that mixes copy with a design change whole, and says to send the copy alone', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    const { session, adapter, run } = await setup([
      () => [
        call('m1', 'apply_operations', {
          expectedRevision: 0,
          operations: [
            { type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit' },
            { type: 'node.setStyle', ...cta, scope: 'base', property: 'paddingBlock', value: '96px' }
          ]
        })
      ],
      () => finish('Done.')
    ]);
    cta = placed(session.state, 'foundation.cta.banner');
    const heading = (session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode).props.heading;
    await run('Change the heading and add more padding');
    const r = resultOf(adapter.requests[1], 'm1');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/send the content changes on their own/);
    expect(r.text).toMatch(/"recoverable":true/);
    expect((session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode).props.heading).toBe(heading);
  });

  it('keeps the copy already changed, owes no refused page, and stops with why when the same design change is asked for again', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    const darker = { expectedRevision: 1, operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#112233' }] };
    const { session, adapter, run, events } = await setup([
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit' }]
        })
      ],
      () => [call('r2', 'apply_operations', darker)],
      () => [
        call('r3', 'apply_operations', { expectedRevision: 1, operations: [{ type: 'page.create', title: 'Pricing', route: '/pricing/' }] })
      ],
      () => [call('r4', 'apply_operations', darker)],
      () => finish('Never asked for.')
    ]);
    cta = placed(session.state, 'foundation.cta.banner');
    await run('Change the heading, make the brand color darker and add a pricing page');
    expect(resultOf(adapter.requests[1], 'r1').isError).toBe(false);
    for (const [i, id] of ['r2', 'r3'].entries()) expect(resultOf(adapter.requests[i + 2], id).text).toMatch(/Content mode/);
    // The second ask for the same refused change ends the run: its copy kept and checked, never rolled back as a
    // failing step, the refused page never owed, and the author told why.
    expect(adapter.requests).toHaveLength(4);
    expect((session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode).props.heading).toBe('Book a visit');
    expect(Object.values(session.state.pages).some((p) => p.route === '/pricing/')).toBe(false);
    expect(session.historyInfo().undoLabel).toBeTruthy();
    const result = JSON.stringify([...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result);
    expect(result).toMatch(/design is protected in Content mode/);
    expect(result).toMatch(/unlock design editing/);
    expect(result).not.toMatch(/Stopped because the same step failed/);
    expect(result).not.toMatch(/Pricing/);
  });

  it('owes no page skipped beside a change in the same response', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    const { session, adapter, run } = await setup([
      () => [
        calls(
          [
            'p1',
            'apply_operations',
            { expectedRevision: 0, operations: [{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit' }] }
          ],
          ['p2', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', title: 'Pricing', route: '/pricing/' }] }]
        )
      ],
      () => finish('Changed the heading. A new page is a design change, which Content mode protects.')
    ]);
    cta = placed(session.state, 'foundation.cta.banner');
    await run('Change the heading and add a pricing page');
    expect(resultOf(adapter.requests[1], 'p2').text).toMatch(/ONE_CHANGE_PER_TURN/);
    // The run ends on the model's answer: it is never sent back to build the page Content mode refuses.
    expect(adapter.requests).toHaveLength(2);
    expect((session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode).props.heading).toBe('Book a visit');
  });

  it('refuses a selected placement’s design property through the selection tool, before its scope', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    let prop = '';
    const { session, adapter, run } = await setup([
      () => [
        call('s1', 'update_selected_props', {
          props: { [prop]: session.state.components['foundation.cta.banner'].properties[prop].default }
        })
      ],
      () => finish('That is part of the design.')
    ]);
    cta = placed(session.state, 'foundation.cta.banner');
    // A setting of the section that is not its words, pictures or links.
    prop = Object.entries(session.state.components['foundation.cta.banner'].properties).find(
      ([, p]) => !['string', 'richtext', 'image', 'link', 'list', 'object'].includes(p.type)
    )![0];
    const revision = session.revision;
    await run('Change how this section looks', {
      selection: { ...cta, instancePath: [] },
      selectionLabel: 'Call to action',
      scope: undefined
    });
    const names = adapter.requests[0].tools.map((t) => t.name);
    expect(names).toContain('update_selected_props');
    expect(names).not.toContain('style_selected_element');
    expect(names).not.toContain('edit_selected_list');
    expect(offeredOperations(adapter.requests[0].tools)).toEqual(CONTENT_OPERATIONS);
    const r = resultOf(adapter.requests[1], 's1');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Content mode/);
    expect(session.revision).toBe(revision);
  });

  it('makes copy, button label, image, alt text, page SEO and post edits as one undoable step', async () => {
    let cta = { owner: { kind: 'page' as const, id: '' }, nodeId: '' };
    let home = '';
    let picture = { owner: { kind: 'page' as const, id: '' }, nodeId: '', prop: '' };
    const { session, adapter, run } = await setup([
      () => [
        call('e1', 'apply_operations', {
          expectedRevision: 0,
          operations: [
            { type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit' },
            { type: 'instance.setProp', ...cta, prop: 'primaryLabel', value: 'Call us' },
            {
              type: 'instance.setProp',
              owner: picture.owner,
              nodeId: picture.nodeId,
              prop: picture.prop,
              value: { assetId: PHOTO.id, alt: 'The studio kiln, glowing at dusk' }
            },
            { type: 'page.update', pageId: home, seoTitle: 'Handoff · Home', description: 'Our studio, open late on Fridays.' }
          ]
        })
      ],
      () => [call('e2', 'update_page_seo', { pageId: home, description: 'Our studio in town, open late on Fridays.' })],
      () => [call('e3', 'upsert_collection_entry', { collectionId: 'posts', title: 'Spring hours', body: ['We are open late.'] })],
      () => finish('Updated the copy, search details and a new post.')
    ]);
    cta = placed(session.state, 'foundation.cta.banner');
    home = session.state.site.homePageId;
    picture = pictured(session.state);
    await run('Rewrite the call to action, improve the home page search details and draft a post about spring hours');
    for (const [i, id] of ['e1', 'e2', 'e3'].entries()) {
      const r = resultOf(adapter.requests[i + 1], id);
      expect(r.isError, `${id}: ${r.text}`).toBe(false);
    }
    const node = session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode;
    expect(node.props.heading).toBe('Book a visit');
    expect(node.props.primaryLabel).toBe('Call us');
    expect((session.state.pages[home].nodes[picture.nodeId] as InstanceNode).props[picture.prop]).toMatchObject({
      assetId: PHOTO.id,
      alt: 'The studio kiln, glowing at dusk'
    });
    expect(session.state.pages[home].seo.title).toBe('Handoff · Home');
    expect(session.state.pages[home].seo.description).toBe('Our studio in town, open late on Fridays.');
    expect(
      Object.values(session.state.collections.posts.entries ?? {}).some((e) => (e as { title?: string }).title === 'Spring hours')
    ).toBe(true);
    // One step of the AI's, undone whole, which Content mode allows because every change in it was content.
    expect(session.historyInfo().undoLabel).toBeTruthy();
    expect((await session.undo()).ok).toBe(true);
    expect((session.state.pages[cta.owner.id].nodes[cta.nodeId] as InstanceNode).props.heading).not.toBe('Book a visit');
  });
});

describe('an AI run’s endpoint files in Content mode', () => {
  it('are never written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-run-files-content-'));
    dirs.push(dir);
    const initial = createStarterState('business', 'Handoff', false);
    initial.manifest = { ...initial.manifest, editingMode: 'content' };
    const s = await ProjectSession.create(dir, initial);
    sessions.push(s);
    await s.beginRun('run_lead');
    const r = await s.writeRunFiles('run_lead', [
      { path: 'src/routes/api/lead/+server.ts', expected: null, next: 'export const POST = () => new Response("ok");' }
    ]);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/Content mode/);
    expect(existsSync(join(dir, 'src/routes/api/lead/+server.ts'))).toBe(false);
  });

  it('are written in full editing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-run-files-full-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('business', 'Handoff', false));
    sessions.push(s);
    await s.beginRun('run_lead');
    expect(
      (
        await s.writeRunFiles('run_lead', [
          { path: 'src/routes/api/lead/+server.ts', expected: null, next: 'export const POST = () => new Response("ok");' }
        ])
      ).ok
    ).toBe(true);
  });
});
