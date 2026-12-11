/**
 * The prompt bench's first-turn budget (scripts/perf/prompt-budget.ts, #3867): what a run's first turn sends a cloud
 * model, a model fine-tuned for Builder on the minimal prompt, and a general local model on constrained JSON, measured
 * through the real orchestrator and local adapter against a scripted server. No live model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { LocalAdapter } from '@agent/local';
import { DEFAULT_LOCAL_PROFILE } from '@agent/models';
import { estimateRequestTokens, estimateTokens } from '@agent/budget';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { capturingFirstTurn, finalChatReply, firstTurnBudget, type FirstTurn } from '../../scripts/perf/prompt-budget';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tool = (name: string, description = 'Does a thing.') => ({
  name,
  description,
  parameters: { type: 'object', properties: { pageId: { type: 'string', description: 'The page.' } }, required: ['pageId'] }
});
const request = (over: Partial<CanonicalModelRequest> = {}): CanonicalModelRequest => ({
  model: 'm',
  system: 'You edit websites.',
  items: [{ kind: 'user', text: 'Change the heading.' }],
  tools: [tool('read_page'), tool('apply_operations')],
  maxOutputTokens: 1024,
  ...over
});
const caps = (over: Partial<ModelCapabilities> = {}): ModelCapabilities => ({
  toolCalling: 'native',
  streaming: true,
  strictSchemas: false,
  parallelToolCalls: true,
  contextWindowTokens: 12_288,
  maxOutputTokens: 1024,
  ...over
});
const values = (m: ReturnType<typeof firstTurnBudget>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.value]));

describe('first-turn budget', () => {
  it('splits the model input into the system prompt and the selected tools, and counts the body as sent', () => {
    const req = request({ system: '設計'.repeat(10) + 'You edit websites.' });
    const body = JSON.stringify({ model: 'm', messages: [{ role: 'system', content: req.system }], tools: req.tools });
    const m = firstTurnBudget({ request: req, capabilities: caps({ contextWindowTokens: 8192 }), body });
    // Wide characters count a token each, as the app counts them when it fits a run into a window.
    expect(m.systemTokens).toEqual({ unit: 'count', value: 20 + estimateTokens('You edit websites.') });
    expect(m.selectedTools).toEqual({ unit: 'count', value: 2 });
    expect(m.toolTokens.value).toBe(estimateRequestTokens('', req.tools, [], false));
    expect(m.firstTurnTokens.value).toBe(estimateRequestTokens(req.system, req.tools, req.items, false));
    expect(m.firstTurnTokens.value).toBe(m.systemTokens.value + m.toolTokens.value + estimateTokens('Change the heading.'));
    expect(m.windowTokens.value).toBe(8192);
    expect(m.firstTurnWireBytes).toEqual({ unit: 'bytes', value: Buffer.byteLength(body) });
    expect(m.firstTurnWireTokens.value).toBe(estimateTokens(body));
    expect(m.responseFormatBytes).toBeUndefined();
  });

  it('reads a constrained model its tools as signatures, and puts the grammar in the wire size only', () => {
    const req = request();
    const native = firstTurnBudget({ request: req, capabilities: caps(), body: '{}' });
    const constrained = (grammar: unknown) =>
      firstTurnBudget({
        request: req,
        capabilities: caps({ toolCalling: 'constrained-json' }),
        body: JSON.stringify({ messages: [], response_format: grammar })
      });
    const small = constrained({ type: 'json_schema', json_schema: { schema: { type: 'object' } } });
    const large = constrained({ type: 'json_schema', json_schema: { schema: { type: 'object', description: 'x'.repeat(4000) } } });
    expect(small.toolTokens.value).toBe(estimateRequestTokens('', req.tools, [], true));
    expect(small.toolTokens.value).not.toBe(native.toolTokens.value);
    expect(small.firstTurnTokens.value).toBe(estimateRequestTokens(req.system, req.tools, req.items, true));
    // A larger grammar moves what goes over the wire, never what the model reads.
    expect(large.firstTurnTokens.value).toBe(small.firstTurnTokens.value);
    expect(large.firstTurnWireBytes.value - small.firstTurnWireBytes.value).toBe(
      large.responseFormatBytes.value - small.responseFormatBytes.value
    );
    expect(large.responseFormatBytes.value).toBeGreaterThan(4000);
  });

  it('counts a cloud model its tools as the adapter shares their schemas', () => {
    const repeated = {
      type: 'object',
      properties: {
        a: { type: 'object', properties: { x: { type: 'string', description: 'y'.repeat(400) } } },
        b: { type: 'object', properties: { x: { type: 'string', description: 'y'.repeat(400) } } }
      }
    };
    const req = request({ tools: [{ name: 't', description: 'd', parameters: repeated }] });
    const plain = firstTurnBudget({ request: req, capabilities: caps(), body: '{}' });
    const shared = firstTurnBudget({ request: req, capabilities: caps({ sharedSchemas: true }), body: '{}' });
    expect(shared.toolTokens.value).toBe(estimateRequestTokens('', req.tools, [], false, true));
    expect(shared.toolTokens.value).toBeLessThan(plain.toolTokens.value);
    expect(shared.firstTurnTokens.value).toBe(estimateRequestTokens(req.system, req.tools, req.items, false, true));
    expect(plain.firstTurnTokens.value - shared.firstTurnTokens.value).toBe(plain.toolTokens.value - shared.toolTokens.value);
  });

  it('keeps the first turn a run hands its adapter, whatever follows', async () => {
    const seen: CanonicalModelRequest[] = [];
    const inner: AgentModelAdapter = {
      capabilities: () => caps({ contextWindowTokens: 4096 }),
      async *streamTurn(req): AsyncIterable<ModelEvent> {
        seen.push(req);
        yield { type: 'done', stopReason: 'end', text: '', toolCalls: [] } satisfies ModelEvent;
      },
      contextHelp: (tokens) => `Load ${tokens}.`
    };
    let first: { request: CanonicalModelRequest; capabilities: ModelCapabilities } | null = null;
    let calls = 0;
    const adapter = capturingFirstTurn(inner, (r, c) => {
      calls++;
      first = { request: r, capabilities: c };
    });
    const one = request({ system: 'First.' });
    for await (const _ of adapter.streamTurn(one, new AbortController().signal));
    one.system = 'Changed after it was sent.';
    for await (const _ of adapter.streamTurn(request({ system: 'Second.' }), new AbortController().signal));
    expect(calls).toBe(1);
    expect(first!.request.system).toBe('First.');
    expect(first!.capabilities.contextWindowTokens).toBe(4096);
    expect(seen.map((r) => r.system)).toEqual(['Changed after it was sent.', 'Second.']);
    expect(adapter.contextHelp?.(8192)).toBe('Load 8192.');
  });
});

describe('first-turn budget through the local adapter', () => {
  /** A run's first turn on the business starter's Home, on this endpoint and prompt profile, ended by the scripted reply. */
  async function firstTurn(
    toolMode: 'native' | 'constrained-json',
    prompt: 'full' | 'minimal',
    scope: ChatContext['scope'],
    contextWindow = 12_288
  ): Promise<{ turn: FirstTurn; posts: number }> {
    const dir = mkdtempSync(join(tmpdir(), 'so-perf-budget-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const bodies: string[] = [];
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return finalChatReply('It reads well.', toolMode === 'constrained-json');
    }) as typeof globalThis.fetch;
    const local = new LocalAdapter(
      { baseURL: 'http://127.0.0.1:8080/v1', model: 'bench', toolMode, contextWindow },
      { fetch, profile: { ...DEFAULT_LOCAL_PROFILE, prompt } }
    );
    let first: Omit<FirstTurn, 'body'> | null = null;
    const adapter = capturingFirstTurn(local, (request, capabilities) => (first = { request, capabilities }));
    let busy = false;
    let status: string | undefined;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'bench', provider: 'local' }),
      emit: (e: AiEvent) => {
        if (e.message?.result) status = e.message.result.status;
      },
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b),
      codeEnabled: async () => false
    });
    const home = session.state.site.homePageId;
    const r = await orch.send('What would you change on this page?', {
      pageId: home,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      ...(scope ? { scope } : {})
    });
    expect(r.ok).toBe(true);
    await expect.poll(() => orch.busy || busy, { timeout: 15_000, interval: 5 }).toBe(false);
    await session.close();
    expect(status).toBe('no-changes');
    expect(first).not.toBeNull();
    // The scripted answer ends the run in one request: the body measured is the one request sent.
    expect(bodies).toHaveLength(1);
    return { turn: { ...first!, body: bodies[0] }, posts: bodies.length };
  }

  it('measures the minimal profile well under the full one, each inside its window, the grammar only on constrained JSON', async () => {
    const lean = await firstTurn('constrained-json', 'minimal', 'page');
    const full = await firstTurn('constrained-json', 'full', 'page');
    const native = await firstTurn('native', 'minimal', 'page');
    const [l, f, n] = [lean, full, native].map((t) => values(firstTurnBudget(t.turn)));
    expect(lean.turn.capabilities.prompt).toBe('minimal');
    expect(full.turn.capabilities.prompt).toBeUndefined();
    expect(l.systemTokens).toBeLessThan(f.systemTokens / 2);
    expect(l.firstTurnTokens).toBeLessThan(f.firstTurnTokens);
    for (const m of [l, f, n]) {
      expect(m.selectedTools).toBeGreaterThan(0);
      expect(m.windowTokens).toBe(12_288);
      // The run left room for its reply, as #3862 promises a 12,288-token window.
      expect(m.firstTurnTokens + 1024).toBeLessThanOrEqual(12_288);
    }
    expect(l.responseFormatBytes).toBeGreaterThan(0);
    expect(f.responseFormatBytes).toBeGreaterThan(0);
    expect(n.responseFormatBytes).toBeUndefined();
    // Native calls send the tools' schemas, here the page tool's compact form; constrained JSON sends signatures.
    expect(JSON.parse(native.turn.body).tools.length).toBe(n.selectedTools);
    expect(JSON.parse(lean.turn.body).tools).toBeUndefined();
    // The body measured is the one first sent, the same request the orchestrator handed over.
    expect(JSON.parse(lean.turn.body).messages[0].content).toContain(lean.turn.request.system);
  });

  it('fits a tuned native model’s whole-site request in 16K with the compact page tool (#5494)', async () => {
    const site = await firstTurn('native', 'minimal', 'site', 16_384);
    const m = values(firstTurnBudget(site.turn));
    expect(m.windowTokens).toBe(16_384);
    expect(m.firstTurnTokens + 1024).toBeLessThanOrEqual(16_384);
    const sent = JSON.parse(site.turn.body).tools as Array<{
      function: { name: string; parameters: { properties: { sections: { items: object }; translationOf?: object } } };
    }>;
    const upsert = sent.find((t) => t.function.name === 'upsert_page_with_sections')!;
    expect(upsert.function.parameters.properties.sections.items).not.toHaveProperty('oneOf');
    // The whole-site tool, which may link a translation; a page run's builds only its own page.
    expect(upsert.function.parameters.properties.translationOf).toBeDefined();
  });
});
