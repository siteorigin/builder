/**
 * A store's product or collection chosen in a run limited to one page (#3604): the run reads the connected store and
 * chooses for the section it placed there, with the page's own scope. A shop section it leaves showing nothing is sent
 * back once, and one it still leaves though it could choose leaves the request unfinished; one it had no way to choose
 * for is listed on its result. Neither is passed as checked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { createStarterState } from '@catalogue/starters';
import { installComponent } from '@engine/install';
import { Orchestrator } from '@agent/orchestrator';
import type { ShopifyToolHost } from '@agent/shopify-tools';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

/** Replays scripted turns, keeping every request it was sent. */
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

const STORE: ShopifyConnection = {
  connectionId: 'shop-foot1',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const FOOTWEAR = { id: 'gid://shopify/Collection/42', handle: 'footwear', title: 'Footwear' };

/** The store's side of the Shopify tools: one collection, Footwear. */
const shop = (): ShopifyToolHost => ({
  testDemo: async () => ({ ok: false, message: 'Not here.' }),
  catalogue: async (req) => ({ ok: true, connectionId: req.connectionId, items: req.kind === 'collection' ? [FOOTWEAR] : [], after: null }),
  lookup: async ({ kind, connectionId, id, handle }) =>
    kind === 'collection' && (id === FOOTWEAR.id || handle === FOOTWEAR.handle)
      ? { ok: true, binding: { kind, connectionId, id: FOOTWEAR.id, handle: FOOTWEAR.handle }, title: FOOTWEAR.title }
      : { ok: false, message: 'The store has none.' },
  endpointsPlan: async () => ({ ok: false, message: 'Not here.' }),
  installEndpoints: async () => ({ ok: false, message: 'Not here.' }),
  changes: () => []
});

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A business site selling from a live store, with Foundation's Product grid installed, and a run's turns scripted. */
/** `small`: a small model's window, whose run asks for the shop's tools itself (#3863). */
async function setup(turns: Turn[], opts: { connected?: boolean; small?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-agent-shop-page-'));
  dirs.push(dir);
  const initial = createStarterState('business', 'Harbour Lane', false);
  if (opts.connected !== false) initial.site.shopify = STORE;
  const grid = installComponent(initial, 'shop.product-grid');
  const session = await ProjectSession.create(dir, initial);
  sessions.push(session);
  const adapter = new FakeAdapter(turns, opts.small ? 64_000 : 100000);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => true,
    shopify: () => shop()
  });
  const about = Object.values(session.state.pages).find((p) => p.title === 'About')!;
  const home = session.state.site.homePageId;
  const startHome = structuredClone(session.state.pages[home]);
  // Sent with the About page open, limited to it.
  const ctx: ChatContext = { pageId: about.id, pageTitle: 'About', selection: null, selectionLabel: null, viewport: 1280, scope: 'page' };
  const run = async (text: string) => {
    const r = await orch.send(text, ctx);
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    return events.findLast((e) => e.kind === 'message' && e.message?.result)?.message?.result;
  };
  const owner = { kind: 'page' as const, id: about.id };
  /** The grid the run placed on About. */
  const placed = (s: ProjectState = session.state) =>
    Object.values(s.pages[about.id].nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === grid);
  const insert = () =>
    call('c1', 'apply_operations', {
      expectedRevision: session.revision,
      operations: [
        { type: 'node.insert', owner, parentId: null, index: 1, definitionId: grid, props: { heading: 'Shop our footwear', pageSize: 3 } }
      ]
    });
  return { session, adapter, run, owner, placed, insert, home, startHome };
}

const REQUEST =
  'Add a section after the first one that shows three products from the store’s Footwear collection, with the heading "Shop our footwear".';
const tools = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
const lastUser = (req: CanonicalModelRequest) => (req.items.findLast((i) => i.kind === 'user') as { text: string } | undefined)?.text ?? '';

describe('a store’s collection chosen in a run limited to one page (#3604)', () => {
  it('reads the store and chooses the collection for the grid it placed, sent back once when it finished with none', async () => {
    let offered: string[] = [];
    let nudge = '';
    const env = await setup([
      (req) => {
        offered = tools(req);
        return [env.insert()];
      },
      // It says it is done with the grid empty, as the issue reports.
      () => finish('Added the grid. Choose Footwear in the Inspector.'),
      (req) => {
        nudge = lastUser(req);
        return [call('c2', 'list_shopify_catalogue', { kind: 'collection', query: 'Footwear' })];
      },
      (req) => {
        // Chosen as the store's read named it.
        const read = JSON.parse(
          (req.items.findLast((i) => i.kind === 'tool_result' && i.name === 'list_shopify_catalogue') as { content: string }).content
        ) as { connectionId: string; untrustedCatalogue: Array<{ handle: string }> };
        return [
          call('c3', 'bind_shopify_collection', {
            owner: env.owner,
            nodeId: env.placed()!.id,
            prop: 'collection',
            connectionId: read.connectionId,
            handle: read.untrustedCatalogue[0].handle
          })
        ];
      },
      () => finish('Added the Footwear grid.')
    ]);
    const result = await env.run(REQUEST);
    // The store's reads and choosing from it, never connecting a store or installing its endpoints.
    expect(offered).toEqual(
      expect.arrayContaining([
        'list_shopify_catalogue',
        'inspect_unresolved_shopify_bindings',
        'bind_shopify_product',
        'bind_shopify_collection'
      ])
    );
    expect(offered).not.toContain('connect_shopify_demo');
    expect(offered).not.toContain('install_shopify_endpoints');
    expect(nudge).toContain(
      `- Product grid on About (owner {"kind":"page","id":"${env.owner.id}"}, nodeId "${env.placed()!.id}", prop "collection"): no collection is chosen.`
    );
    expect(env.placed()!.props.collection).toEqual({
      kind: 'collection',
      connectionId: STORE.connectionId,
      id: FOOTWEAR.id,
      handle: 'footwear'
    });
    expect(result?.status, JSON.stringify(result)).toBe('completed');
    expect(JSON.stringify(result?.checks)).not.toContain('shows visitors nothing');
    // The page's own change: Home is as it was.
    expect(env.session.state.pages[env.home]).toEqual(env.startHome);
  });

  it('sends a small model that finished with the grid empty back to ask for the shop’s tools and choose (#3863)', async () => {
    let offered: string[] = [];
    let nudge = '';
    const env = await setup(
      [
        (req) => {
          offered = tools(req);
          return [env.insert()];
        },
        () => finish('Added the grid.'),
        (req) => {
          nudge = lastUser(req);
          return [call('t1', 'request_tools', { groups: ['shop'] })];
        },
        () => [call('c2', 'list_shopify_catalogue', { kind: 'collection', query: 'Footwear' })],
        (req) => {
          const read = JSON.parse(
            (req.items.findLast((i) => i.kind === 'tool_result' && i.name === 'list_shopify_catalogue') as { content: string }).content
          ) as { connectionId: string; untrustedCatalogue: Array<{ handle: string }> };
          return [
            call('c3', 'bind_shopify_collection', {
              owner: env.owner,
              nodeId: env.placed()!.id,
              prop: 'collection',
              connectionId: read.connectionId,
              handle: read.untrustedCatalogue[0].handle
            })
          ];
        },
        () => finish('Added the Footwear grid.')
      ],
      { small: true }
    );
    const result = await env.run(REQUEST);
    // The store's tools are the model's to ask for, whatever the request's words.
    expect(offered).not.toContain('bind_shopify_collection');
    expect(nudge).toMatch(/^Call request_tools with groups \["shop"\] first/);
    expect(nudge).toContain('no collection is chosen');
    expect(env.placed()!.props.collection).toEqual({
      kind: 'collection',
      connectionId: STORE.connectionId,
      id: FOOTWEAR.id,
      handle: 'footwear'
    });
    expect(result?.status, JSON.stringify(result)).toBe('completed');
  });

  it('leaves a small model’s request unfinished when it never asked for the shop’s tools, its grid kept (#3863)', async () => {
    const env = await setup([() => [env.insert()], () => finish('Added the grid.'), () => finish('Choose Footwear in the Inspector.')], {
      small: true
    });
    const result = await env.run(REQUEST);
    expect(env.adapter.requests.filter((r) => lastUser(r).includes('These shop sections show visitors nothing'))).toHaveLength(1);
    expect(result?.status, JSON.stringify(result)).toBe('partial');
    expect(result?.incomplete).toBe(true);
  });

  it('leaves the request unfinished when it could choose the collection and still left none, its grid kept', async () => {
    const env = await setup([() => [env.insert()], () => finish('Added the grid.'), () => finish('Choose Footwear in the Inspector.')]);
    const result = await env.run(REQUEST);
    // Sent back once, never again.
    expect(env.adapter.requests.filter((r) => lastUser(r).includes('These shop sections show visitors nothing'))).toHaveLength(1);
    expect(env.placed()!.props.collection ?? null).toBeNull();
    expect(result?.status, JSON.stringify(result)).toBe('partial');
    // Continue is offered, the grid kept for it.
    expect(result?.incomplete).toBe(true);
    expect(result?.summary).toContain('Product grid on About shows visitors nothing: no collection is chosen.');
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: 'Product grid on About shows visitors nothing: no collection is chosen. Choose its collection in the Inspector.',
      remaining: true
    });
  });

  it('lists a grid it had no way to choose for on its result, never sending the run back', async () => {
    // No store connected: nothing to read or choose from, so the author is told, and the run is not.
    const env = await setup([() => [env.insert()], () => finish('Added the grid.')], { connected: false });
    const result = await env.run(REQUEST);
    expect(env.adapter.requests.some((r) => lastUser(r).includes('These shop sections show visitors nothing'))).toBe(false);
    expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('bind_shopify_collection');
    expect(result?.status, JSON.stringify(result)).toBe('completed');
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: 'Product grid on About shows visitors nothing: no collection is chosen. Connect a store in Site settings > Shopify, then choose its collection in the Inspector.'
    });
  });
});
