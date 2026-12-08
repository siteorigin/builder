/**
 * Frontier code writing (#4923): a hosted run in a chat that routes automatically, with Developer mode on and a frontier
 * model routing may use, hands one component's code to that model (write_component_code), which writes it in one
 * request with no tools; the code lands through the code tools' own handlers, checked and compiled, and learning mode
 * records the frontier model's request as a call of its own beside the hosted request that asked for it. Without a
 * frontier model, with Developer mode off, in a chat sent to one model or a live-session guest's run, the tool is never
 * offered, and a call of it sends nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { propertiesHash } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import type { RouteOptions } from '@agent/routing';
import { askCodeWriter, codeWriterName, codeWriterOutside, readCodeReply } from '@agent/code-writer';
import { toolsForRun } from '@agent/tools';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { Recipient } from '@shared/turn-model';
import { ProjectSession } from '../../src/main/project/session';
import { LearningRecorder } from '../../src/main/learning';
import { compileProject } from '../../src/main/compile';

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ModelCapabilities> = {}
  ) {}
  capabilities(): ModelCapabilities {
    return {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000,
      ...this.caps
    };
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of await turn(req)) {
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
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const names = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
const resultOf = (req: CanonicalModelRequest, callId: string) =>
  JSON.parse(
    req.items.find((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result' && i.callId === callId)!.content
  );
const paramsOf = (req: CanonicalModelRequest, name: string) =>
  (req.tools.find((t) => t.name === name)?.parameters as { properties: Record<string, { enum?: unknown[] }>; required?: string[] }) ?? null;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const HOSTED: Recipient = { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id };
const FRONTIER: Recipient = { provider: 'openai', model: 'gpt-6.2-sol' };
const ROUTED: Recipient = { ...HOSTED, routed: true };
const WRITER = codeWriterName(FRONTIER);

const COUNTDOWN = `<script>
  let { label = 'Opening soon', days = 3 } = $props();
  let left = $state(days);
  $effect(() => {
    left = days;
  });
</script>

<p class="countdown" aria-live="polite">{label}: {left} days</p>

<style>
  .countdown {
    color: var(--so-color-brand);
    padding: var(--so-space-md);
  }
</style>
`;
const COUNTDOWN_PROPS = {
  label: { type: 'string', label: 'Label', default: 'Opening soon' },
  days: { type: 'number', label: 'Days', default: 3 }
};
/** The frontier model's reply: a sentence, the component and its property schema. */
const reply = (source: string, properties?: Record<string, unknown>): ModelEvent[] =>
  finish(
    `Here is the component.\n\`\`\`svelte\n${source}\`\`\`${properties ? `\n\`\`\`json\n${JSON.stringify(properties, null, 2)}\n\`\`\`` : ''}`
  );

const TICKER = `<script>
  let { headline = 'News' } = $props();
</script>

<p class="ticker">{headline}</p>
`;
const TICKER_PROPS = { headline: { type: 'string', label: 'Headline', default: 'News' } };

interface Options {
  options?: Partial<RouteOptions>;
  codeEnabled?: boolean;
  learning?: LearningRecorder;
  prepare?: (s: ProjectSession) => Promise<unknown>;
}

async function setup(
  hosted: (env: { session: ProjectSession }) => Turn[],
  frontier: (env: { session: ProjectSession }) => Turn[],
  opts: Options = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-code-writer-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  await opts.prepare?.(session);
  const offer: RouteOptions = { local: null, hosted: HOSTED, frontier: FRONTIER, ...opts.options };
  const env = { session };
  // The free tier as its adapter says it: the short system message, a known window, no pictures.
  const small = new FakeAdapter(hosted(env), {
    prompt: 'minimal',
    toolSelection: 'intelligent',
    contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
    maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
    contextWindowKnown: true
  });
  const top = new FakeAdapter(frontier(env), { contextWindowTokens: 400000, contextWindowKnown: true });
  const opened: Array<Recipient | null | undefined> = [];
  const events: AiEvent[] = [];
  let busy = false;
  const orch: Orchestrator = new Orchestrator({
    session: () => session,
    adapter: async (_signal, want) => {
      opened.push(want);
      if (!want || want.provider === 'siteorigin') return { adapter: small, model: SITEORIGIN_AI_MODEL.id, provider: 'siteorigin' };
      if (want.provider === 'openai') return { adapter: top, model: 'gpt-6.2-sol', provider: 'openai' };
      return { error: 'not offered' };
    },
    routes: async () => ({ ...offer }),
    emit: (e) => {
      events.push(e);
      // The author lets the run widen: whatever it asks, the first choice.
      const waiting = e.kind === 'message' ? e.message?.questions?.at(-1) : undefined;
      if (waiting?.id && waiting.answered === undefined)
        queueMicrotask(() => orch.answer(e.runId, waiting.id!, waiting.choices?.[0] ?? 'Yes'));
    },
    // The real compile, so a change's compileErrors and the project's last check are the app's own.
    compileAll: () => compileProject(session.state, session.websiteFiles()),
    inspectLayout: async () => ({ issues: [] }),
    inspectComponent: async () => [],
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => opts.codeEnabled ?? true,
    ...(opts.learning ? { learning: () => opts.learning! } : {})
  });
  const run = async (text: string, extra: Partial<ChatContext> = {}, recipient: Recipient | null = ROUTED, delegation?: RunDelegation) => {
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      scope: 'page',
      ...extra
    };
    const r = await orch.send(text, ctx, undefined, recipient ?? undefined, delegation);
    expect(r.ok, r.message).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    return { runId: r.runId!, result: msg?.result, msg };
  };
  return { session, small, top, opened, orch, run, events };
}

const widen = (): ModelEvent[] =>
  call('w1', 'request_clarification', { question: 'A new component reaches beyond this page. Allow it?', widenScope: true });
const codeOf = (s: ProjectState, name: string) => Object.values(s.components).find((d) => d.name === name);
const compileErrors = async (session: ProjectSession) =>
  (await compileProject(session.state, session.websiteFiles())).filter((d) => d.severity === 'error').map((d) => d.message);

describe('a hosted run handing code to the frontier model (#4923)', () => {
  it('writes a new code component with the frontier model, lands it checked and compiling, and records both calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-code-writer-learn-'));
    dirs.push(dir);
    const learning = new LearningRecorder({ dir, labels: {}, app: { name: 'Test', version: '0', commit: null }, warn: () => undefined });
    const TASK = 'A countdown to the shop opening: a label and a number of days, both set on each placement, in the brand color.';
    let written: Record<string, unknown> = {};
    let placed: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        (req) => {
          // A page run changes no component: nothing is handed on from it.
          expect(names(req)).not.toContain('write_component_code');
          expect(req.system).not.toContain('write_component_code');
          return widen();
        },
        (req) => {
          // Widened to the site: it may write a new component, or rewrite one, through the frontier model it is told of.
          const params = paramsOf(req, 'write_component_code');
          expect(params).not.toBeNull();
          expect(Object.keys(params!.properties)).toEqual(expect.arrayContaining(['task', 'expectedRevision', 'name', 'definitionId']));
          expect(req.system).toContain(`write_component_code hands one code component to ${WRITER}, a frontier model over the internet`);
          return call('c1', 'write_component_code', { task: TASK, name: 'Countdown', expectedRevision: session.revision });
        },
        (req) => {
          written = resultOf(req, 'c1');
          return call('p1', 'upsert_page_with_sections', { slug: '/', sections: [{ componentId: written.definitionId }] });
        },
        (req) => {
          placed = resultOf(req, 'p1');
          return finish(`Added the countdown to Home. ${WRITER} wrote its code.`);
        }
      ],
      () => [() => reply(COUNTDOWN, COUNTDOWN_PROPS)],
      { learning }
    );
    const { runId, result } = await env.run('Add a custom Svelte countdown to the home page');
    expect(result?.status, JSON.stringify(result)).toBe('completed');
    // One request to the frontier model, with no tools, the task and the component it is for.
    expect(env.top.requests).toHaveLength(1);
    const asked = env.top.requests[0];
    expect(asked.tools).toEqual([]);
    expect(asked.once).toBe(true);
    expect(asked.model).toBe('gpt-6.2-sol');
    expect(asked.system).toContain('Svelte 5 runes mode');
    expect(asked.system).toContain('Property schema:');
    expect(asked.items).toHaveLength(1);
    const sent = (asked.items[0] as { text: string }).text;
    expect(sent).toContain(TASK);
    expect(sent).toContain('Write a new component named "Countdown"');
    // Opened only for that call, as routing offers it.
    expect(env.opened.filter((w) => w?.provider === 'openai')).toEqual([FRONTIER]);
    // Its code is the project's, as the hosted model's own would be: checked, saved and compiling.
    expect(written).toMatchObject({ ok: true, writtenBy: WRITER, compileErrors: [] });
    const def = codeOf(env.session.state, 'Countdown')!;
    expect(written.definitionId).toBe(def.id);
    expect(def).toMatchObject({ kind: 'code', owner: 'project', source: COUNTDOWN });
    expect(def.properties).toMatchObject(COUNTDOWN_PROPS);
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    const home = env.session.state.pages[env.session.state.site.homePageId];
    expect(Object.values(home.nodes).some((n) => n.kind === 'instance' && n.definitionId === def.id)).toBe(true);
    expect(await compileErrors(env.session)).toEqual([]);

    // Learning mode: the frontier model's request is a call of its own, in the same run, beside the hosted request whose
    // tool call asked for it, numbered among the run's requests.
    await learning.flush();
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    const records = readFileSync(join(dir, files[0]), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r.runId === runId);
    const requests = records.filter((r) => r.type === 'request');
    expect(requests.map((r) => [r.call, r.provider, r.requestIndex])).toEqual([
      ['turn', 'siteorigin', 1],
      ['turn', 'siteorigin', 2],
      ['frontier_code', 'openai', 3],
      ['turn', 'siteorigin', 4],
      ['turn', 'siteorigin', 5]
    ]);
    const delegated = requests[2];
    expect(delegated).toMatchObject({ model: 'gpt-6.2-sol', parentRequestIndex: 2, toolCallId: 'c1', attempt: 0 });
    expect((delegated.request as CanonicalModelRequest).tools).toEqual([]);
    const response = records.find((r) => r.type === 'response' && r.call === 'frontier_code');
    expect(response).toMatchObject({ provider: 'openai', requestIndex: 3, toolCallId: 'c1', reply: { stopReason: 'end' } });
    // Its effect is the hosted call's result, recorded after the frontier model answered.
    const tool = records.findIndex((r) => r.type === 'tool_result' && (r.call as { id: string }).id === 'c1');
    expect(tool).toBeGreaterThan(records.indexOf(response!));
    expect(records[tool]).toMatchObject({ ok: true, mutated: true });
  });

  it('rewrites a project code component with a new property, sending its source and properties', async () => {
    const SCROLLING = `<script>
  let { headline = 'News', speed = 20 } = $props();
</script>

<p class="ticker" style="--speed: {speed}s">{headline}</p>

<style>
  @media screen and (prefers-reduced-motion: no-preference) {
    .ticker {
      animation: slide var(--speed) linear infinite;
    }
  }
  @keyframes slide {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(-12px);
    }
  }
</style>
`;
    const scrolling = { ...TICKER_PROPS, speed: { type: 'number', label: 'Seconds per loop', default: 20 } };
    let id = '';
    let written: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        (req) => {
          expect(names(req)).toContain('write_component_code');
          return call('c1', 'write_component_code', {
            task: 'Make the items scroll sideways, at a speed authors set in seconds per loop.',
            definitionId: id,
            expectedRevision: session.revision
          });
        },
        (req) => {
          written = resultOf(req, 'c1');
          return finish('The ticker scrolls now.');
        }
      ],
      () => [() => reply(SCROLLING, scrolling)],
      {
        prepare: async (session) => {
          const r = await session.apply(
            { operations: [{ type: 'component.createCode', name: 'Ticker', source: TICKER, properties: TICKER_PROPS }] },
            { label: 'Add Ticker', source: 'user' }
          );
          expect(r.ok, r.error?.message).toBe(true);
          id = codeOf(session.state, 'Ticker')!.id;
        }
      }
    );
    const { result } = await env.run('Make the Svelte ticker scroll its items');
    expect(result?.status, JSON.stringify(result)).toBe('completed');
    const sent = (env.top.requests[0].items[0] as { text: string }).text;
    expect(sent).toContain('Rewrite the component "Ticker"');
    expect(sent).toContain(TICKER);
    expect(sent).toContain('"label": "Headline"');
    expect(written).toMatchObject({ ok: true, definitionId: id, writtenBy: WRITER, propertiesChanged: true, compileErrors: [] });
    const def = env.session.state.components[id];
    expect(def.source).toBe(SCROLLING);
    expect(def.properties).toMatchObject(scrolling);
    expect(await compileErrors(env.session)).toEqual([]);
  });

  it('keeps the properties a rewrite leaves out, and lands nothing when the project moved while it was written', async () => {
    let id = '';
    let stale: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        () =>
          call('c1', 'write_component_code', {
            task: 'Add a heading above the headline.',
            definitionId: id,
            expectedRevision: session.revision
          }),
        (req) => {
          stale = resultOf(req, 'c1');
          return finish('The project changed meanwhile.');
        }
      ],
      ({ session }) => [
        async () => {
          // Another change of the run lands while the frontier model writes (as an image import or a source sync would).
          const home = session.state.pages[session.state.site.homePageId];
          const r = await session.apply(
            { operations: [{ type: 'page.update', pageId: home.id, title: 'Home, changed' }] },
            { label: 'Meanwhile', source: 'ai', runId: session.activeRun!.id, history: false }
          );
          expect(r.ok, r.error?.message).toBe(true);
          return reply(TICKER.replace('<p', '<h2>News</h2>\n<p'));
        }
      ],
      {
        prepare: async (session) => {
          const r = await session.apply(
            { operations: [{ type: 'component.createCode', name: 'Ticker', source: TICKER, properties: TICKER_PROPS }] },
            { label: 'Add Ticker', source: 'user' }
          );
          expect(r.ok, r.error?.message).toBe(true);
          id = codeOf(session.state, 'Ticker')!.id;
        }
      }
    );
    await env.run('Give the Svelte ticker a heading');
    expect(env.top.requests).toHaveLength(1);
    // Written against the revision the call read: the code is not saved over a project that moved meanwhile.
    expect(stale).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect((stale.error as { message: string }).message).toContain(`The code ${WRITER} wrote was not saved`);
    expect(env.session.state.components[id].source).toBe(TICKER);
    expect(propertiesHash(env.session.state.components[id].properties)).toBe(propertiesHash(TICKER_PROPS));
  });

  it('hands a reply with no code back to the hosted model to carry on, and saves nothing', async () => {
    let failed: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        () => call('c1', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision }),
        (req) => {
          failed = resultOf(req, 'c1');
          return finish('The frontier model wrote no code.');
        }
      ],
      () => [() => finish('I would rather not.')]
    );
    await env.run('Add a custom Svelte countdown to the home page');
    expect(failed).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', recoverable: true } });
    expect((failed.error as { message: string }).message).toContain(`${WRITER} could not write the code: It returned no component code.`);
    expect(codeOf(env.session.state, 'Countdown')).toBeUndefined();
  });

  it('sends nothing for a component the call may not rewrite, or a kind of call the run was not offered', async () => {
    let managed: Record<string, unknown> = {};
    let unoffered: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        (req) => {
          // Not asked for Svelte or a component: the run may rewrite code it has, and writes no new component.
          expect(Object.keys(paramsOf(req, 'write_component_code')!.properties)).not.toContain('name');
          // A component that is no project code component of the site is refused before anything is sent.
          return call('c1', 'write_component_code', { task: 'Rewrite it.', definitionId: 'c_missing', expectedRevision: session.revision });
        },
        (req) => {
          managed = resultOf(req, 'c1');
          return call('c2', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision });
        },
        (req) => {
          unoffered = resultOf(req, 'c2');
          return finish('Nothing changed.');
        }
      ],
      () => []
    );
    await env.run('Tidy up the home page');
    expect(managed).toMatchObject({ ok: false, error: { code: 'PATH_DENIED' } });
    expect(unoffered).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(env.top.requests).toHaveLength(0);
    expect(env.opened.some((w) => w?.provider === 'openai')).toBe(false);
  });

  it.each([
    { name: 'no frontier model routing may use', options: { frontier: null }, scope: 'site' as const },
    { name: 'Developer mode off', codeEnabled: false, widened: true },
    { name: 'a chat sent to one model', recipient: HOSTED, scope: 'site' as const },
    { name: 'a live-session guest’s run', guest: true, scope: 'site' as const }
  ])('never offers or sends code to the frontier model with $name', async (c) => {
    let refused: Record<string, unknown> = {};
    let direct: Record<string, unknown> = {};
    const seen: string[][] = [];
    const env = await setup(
      ({ session }) => [
        ...(c.widened ? [() => widen()] : []),
        (req) => {
          seen.push(names(req));
          expect(req.system).not.toContain('write_component_code');
          // A call of it anyway is refused before anything is sent.
          return call('c1', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision });
        },
        (req) => {
          refused = resultOf(req, 'c1');
          seen.push(names(req));
          // Code the hosted model may write itself it still writes, with its own tools.
          return names(req).includes('apply_operations') && c.codeEnabled !== false && !c.guest
            ? call('c2', 'apply_operations', {
                expectedRevision: session.revision,
                operations: [{ type: 'component.createCode', name: 'Countdown', source: COUNTDOWN, properties: COUNTDOWN_PROPS }]
              })
            : finish('Code needs Developer mode and a frontier model.');
        },
        (req) => {
          direct = resultOf(req, 'c2');
          return finish('Added the countdown.');
        }
      ],
      () => [() => reply(COUNTDOWN, COUNTDOWN_PROPS)],
      { ...(c.options ? { options: c.options } : {}), ...(c.codeEnabled === false ? { codeEnabled: false } : {}) }
    );
    const guest: RunDelegation | undefined = c.guest
      ? { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null }
      : undefined;
    // A guest's request names no model (it goes to the host's, here the free tier), and an edit says it is one.
    await env.run(
      'Add a custom Svelte countdown to the home page',
      { ...(c.scope ? { scope: c.scope } : {}), ...(guest ? { mode: 'edit' as const } : {}) },
      guest ? null : (c.recipient ?? ROUTED),
      guest
    );
    expect(env.small.requests.length).toBeGreaterThan(0);
    for (const tools of seen) expect(tools).not.toContain('write_component_code');
    expect(refused).toMatchObject({ ok: false });
    expect(env.top.requests).toHaveLength(0);
    expect(env.opened.some((w) => w?.provider === 'openai')).toBe(false);
    // Without the frontier model, the hosted run writes the component itself.
    if (c.name === 'no frontier model routing may use') {
      expect(direct).toMatchObject({ ok: true });
      expect(codeOf(env.session.state, 'Countdown')).toMatchObject({ kind: 'code', source: COUNTDOWN });
    }
  });
});

describe('write_component_code as it is offered and read (#4923)', () => {
  const state = () => createStarterState('business', 'Test', false);
  const base = {
    capabilities: {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
      maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
      prompt: 'minimal' as const,
      toolSelection: 'intelligent' as const
    },
    codeEnabled: true,
    codeWriter: WRITER
  };
  type RunOpts = Parameters<typeof toolsForRun>[0];
  const offered = (opts: Partial<RunOpts>) => {
    const s = opts.state ?? state();
    return toolsForRun({ ...base, state: s, selection: null, ...opts } as RunOpts).tools.find((t) => t.name === 'write_component_code');
  };

  it('is offered beside the code tools of a run that may change the whole site, and never to a page, a question or a guest', () => {
    const s = state();
    const site = offered({ state: s, svelteRequest: true });
    expect(site).toBeDefined();
    expect(Object.keys((site!.parameters as { properties: object }).properties)).toEqual(
      expect.arrayContaining(['task', 'expectedRevision', 'name', 'definitionId', 'description'])
    );
    // Without component.createCode offered, only a rewrite.
    const rewrite = offered({ state: s });
    expect(Object.keys((rewrite!.parameters as { properties: object }).properties)).not.toContain('name');
    expect((rewrite!.parameters as { required: string[] }).required).toContain('definitionId');
    const home = s.site.homePageId;
    expect(offered({ state: s, svelteRequest: true, page: { route: s.pages[home].route } })).toBeUndefined();
    expect(offered({ state: s, ask: true })).toBeUndefined();
    expect(offered({ state: s, svelteRequest: true, delegated: true })).toBeUndefined();
    expect(offered({ state: s, svelteRequest: true, codeEnabled: false })).toBeUndefined();
    expect(offered({ state: s, svelteRequest: true, codeWriter: undefined })).toBeUndefined();
  });

  it('is pinned to the one component a code design run edits', () => {
    const s = state();
    s.components.c_ticker = {
      id: 'c_ticker',
      name: 'Ticker',
      kind: 'code',
      owner: 'project',
      source: TICKER,
      sourcePath: 'src/lib/components/Ticker.svelte',
      properties: TICKER_PROPS
    } as unknown as ProjectState['components'][string];
    const tool = offered({ state: s, definitionTarget: { definitionId: 'c_ticker' } });
    const params = tool!.parameters as { properties: Record<string, { enum?: unknown[] }>; required: string[] };
    expect(params.properties.definitionId.enum).toEqual(['c_ticker']);
    expect(params.properties).not.toHaveProperty('name');
    expect(codeWriterOutside(tool, JSON.stringify({ task: 'x', definitionId: 'c_other', expectedRevision: 0 }))).toMatch(
      /rewrites only c_ticker/
    );
    expect(codeWriterOutside(tool, JSON.stringify({ task: 'x', name: 'New', expectedRevision: 0 }))).toMatch(/not name/);
    expect(codeWriterOutside(tool, JSON.stringify({ task: 'x', definitionId: 'c_ticker', expectedRevision: 0 }))).toBeNull();
  });

  it('reads the code and the property schema from a reply, and refuses one without code or with a broken schema', () => {
    expect(readCodeReply('Done.\n```svelte\n<p>Hi</p>\n```\n```json\n{ "a": { "type": "string" } }\n```')).toEqual({
      source: '<p>Hi</p>\n',
      properties: { a: { type: 'string' } },
      note: 'Done.'
    });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    expect(readCodeReply('No code.')).toEqual({ error: 'It returned no component code.' });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n```json\n{ nope\n```')).toEqual({ error: 'Its property schema was not valid JSON.' });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n```json\n[1]\n```')).toEqual({ error: 'Its property schema was not a JSON object.' });
  });

  it('never sends a request that cannot fit, and takes only a finished reply', async () => {
    const items: CanonicalItem[] = [{ kind: 'user', text: 'Task:\nA countdown.' }];
    const small = new FakeAdapter([], { contextWindowTokens: 2000, contextWindowKnown: true });
    const big = 'x'.repeat(20000);
    expect(await askCodeWriter(small, 'm', 'system', items, new AbortController().signal, big)).toMatchObject({
      ok: false,
      reason: 'too_long'
    });
    expect(small.requests).toHaveLength(0);
    const cut = new FakeAdapter([() => [{ type: 'done', stopReason: 'max_tokens', text: '```svelte\n<p>Hi</p>\n```', toolCalls: [] }]]);
    expect(await askCodeWriter(cut, 'm', 'system', items, new AbortController().signal)).toMatchObject({ ok: false, reason: 'failed' });
    const stopped = new AbortController();
    stopped.abort();
    expect(await askCodeWriter(cut, 'm', 'system', items, stopped.signal)).toMatchObject({ ok: false, reason: 'cancelled' });
  });
});
