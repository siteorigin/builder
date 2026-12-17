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
import type { InstanceNode, ProjectState } from '@shared/types';
import { propertiesHash } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import type { RouteOptions } from '@agent/routing';
import { readCodeReply } from '@agent/code-reply';
import { askCodeWriter, codeWriterName, codeWriterOutside, runWriteComponentCode } from '@agent/code-writer';
import { sourceHash } from '@pipeline/apply';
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
  /** Developer mode as Settings say it, read each time the app asks. */
  codeEnabled?: boolean | (() => boolean);
  learning?: LearningRecorder;
  prepare?: (s: ProjectSession) => Promise<unknown>;
  /** Called as the frontier model's client opens, with what routing offers: Settings changed meanwhile. */
  onOpen?: (offer: RouteOptions) => void;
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
    toolSelection: 'progressive',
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
      if (want.provider === 'openai') {
        opts.onOpen?.(offer);
        return { adapter: top, model: 'gpt-6.2-sol', provider: 'openai' };
      }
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
    codeEnabled: async () => (typeof opts.codeEnabled === 'function' ? opts.codeEnabled() : (opts.codeEnabled ?? true)),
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
const requestSource = (): ModelEvent[] => call('source', 'request_tools', { groups: ['component_source'] });
const codeOf = (s: ProjectState, name: string) => Object.values(s.components).find((d) => d.name === name);
const compileErrors = async (session: ProjectSession) =>
  (await compileProject(session.state, session.websiteFiles())).filter((d) => d.severity === 'error').map((d) => d.message);

describe('a hosted run handing code to the frontier model (#4923)', () => {
  it('returns the bad stylesheet line without saving, then accepts and compiles the corrected component', async () => {
    let revision = -1;
    const env = await setup(
      ({ session }) => [
        () => widen(),
        () => {
          revision = session.revision;
          return call('bad', 'write_component_code', { task: 'Make a countdown.', name: 'Countdown', expectedRevision: revision });
        },
        (req) => {
          expect(resultOf(req, 'bad')).toMatchObject({
            ok: false,
            error: { code: 'VALIDATION_FAILED', recoverable: true, message: expect.stringMatching(/line 13: .*CSS.*colon/i) }
          });
          expect(session.revision).toBe(revision);
          expect(codeOf(session.state, 'Countdown')).toBeUndefined();
          return call('fixed', 'write_component_code', {
            task: 'Make a countdown. Fix the missing colon after color on line 13.',
            name: 'Countdown',
            expectedRevision: revision
          });
        },
        (req) => {
          expect(resultOf(req, 'fixed')).toMatchObject({ ok: true, compileErrors: [] });
          return finish('Added the countdown.');
        }
      ],
      () => [() => reply(COUNTDOWN.replace('color:', 'color'), COUNTDOWN_PROPS), () => reply(COUNTDOWN, COUNTDOWN_PROPS)]
    );
    await env.run('Add a custom Svelte countdown to the home page');
    expect(env.top.requests).toHaveLength(2);
    expect(codeOf(env.session.state, 'Countdown')?.source).toBe(COUNTDOWN);
    expect(await compileErrors(env.session)).toEqual([]);
  });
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
          // Creating a component has no reason to send an existing component's source.
          const params = paramsOf(req, 'write_component_code');
          expect(params).not.toBeNull();
          expect(Object.keys(params!.properties)).toEqual(expect.arrayContaining(['task', 'expectedRevision', 'name']));
          expect(Object.keys(params!.properties)).not.toContain('definitionId');
          expect(names(req)).not.toContain('read_source');
          expect(names(req)).not.toContain('apply_source_patch');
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
        requestSource,
        (req) => {
          expect(names(req)).toContain('write_component_code');
          expect(Object.keys(paramsOf(req, 'write_component_code')!.properties)).toEqual(
            expect.arrayContaining(['task', 'expectedRevision', 'name', 'definitionId'])
          );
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

  it('lands nothing when the project moved while the code was written', async () => {
    let id = '';
    let stale: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        requestSource,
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
    expect((stale.error as { message: string }).message).toContain(
      `The code ${WRITER} wrote was not saved. Read what you need again, then call again with the current revision.`
    );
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

  it('never sends existing source for a creation-only offer, even when the model supplies a real component ID', async () => {
    let id = '';
    let denied: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        (req) => {
          const writer = req.tools.find((t) => t.name === 'write_component_code');
          expect(writer).toBeDefined();
          expect(JSON.stringify(writer)).not.toMatch(/definitionId|renames|apply_source_patch/);
          return call('wrong', 'write_component_code', { task: 'Rewrite it.', definitionId: id, expectedRevision: session.revision });
        },
        (req) => {
          denied = resultOf(req, 'wrong');
          return finish('Nothing changed.');
        }
      ],
      () => [],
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
    await env.run('Add a new custom Svelte countdown to the home page');
    expect(denied).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(env.top.requests).toHaveLength(0);
    expect(env.opened.some((w) => w?.provider === 'openai')).toBe(false);
    expect(codeOf(env.session.state, 'Ticker')).toMatchObject({ source: TICKER });
  });

  it('sends nothing for a component the call may not rewrite, or a kind of call the run was not offered', async () => {
    let managed: Record<string, unknown> = {};
    let unoffered: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        (req) => {
          expect(names(req)).not.toContain('write_component_code');
          return requestSource();
        },
        (req) => {
          // The source group may rewrite an existing component only.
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

  it('renames a property in a rewrite, and every placement keeps its value under the new name', async () => {
    const TITLED = TICKER.replaceAll('headline', 'title');
    const titled = { title: { type: 'string', label: 'Title', default: 'News' } };
    let id = '';
    let written: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        requestSource,
        () =>
          call('c1', 'write_component_code', {
            task: 'Call the headline a title.',
            definitionId: id,
            renames: [{ from: 'headline', to: 'title' }],
            expectedRevision: session.revision
          }),
        (req) => {
          written = resultOf(req, 'c1');
          return finish('Renamed.');
        }
      ],
      () => [() => reply(TITLED, titled)],
      {
        prepare: async (session) => {
          const made = await session.apply(
            { operations: [{ type: 'component.createCode', name: 'Ticker', source: TICKER, properties: TICKER_PROPS }] },
            { label: 'Add Ticker', source: 'user' }
          );
          expect(made.ok, made.error?.message).toBe(true);
          id = codeOf(session.state, 'Ticker')!.id;
          const placed = await session.apply(
            {
              operations: [
                {
                  type: 'node.insert',
                  owner: { kind: 'page', id: session.state.site.homePageId },
                  definitionId: id,
                  props: { headline: 'Breaking' }
                }
              ]
            },
            { label: 'Place Ticker', source: 'user' }
          );
          expect(placed.ok, placed.error?.message).toBe(true);
        }
      }
    );
    await env.run('Rename the Svelte ticker’s headline property to title');
    const sent = (env.top.requests[0].items[0] as { text: string }).text;
    expect(sent).toContain(
      'Rename these properties, keeping what each does, and send the whole new property schema: "headline" to "title".'
    );
    expect(written, JSON.stringify(written)).toMatchObject({ ok: true, definitionId: id, propertiesChanged: true });
    expect(Object.keys(env.session.state.components[id].properties ?? {})).toEqual(['title']);
    const home = env.session.state.pages[env.session.state.site.homePageId];
    const node = Object.values(home.nodes).find((n) => n.kind === 'instance' && n.definitionId === id) as InstanceNode;
    expect(node.props).toMatchObject({ title: 'Breaking' });
    expect(node.props).not.toHaveProperty('headline');
  });

  it('sends nothing once Developer mode is turned off during the run', async () => {
    let developer = true;
    let refused: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => {
          // The author turns Developer mode off while the run asks to change the whole site.
          developer = false;
          return widen();
        },
        (req) => {
          expect(names(req)).toContain('write_component_code');
          return call('c1', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision });
        },
        (req) => {
          refused = resultOf(req, 'c1');
          return finish('Developer mode is off.');
        }
      ],
      () => [() => reply(COUNTDOWN, COUNTDOWN_PROPS)],
      { codeEnabled: () => developer }
    );
    await env.run('Add a custom Svelte countdown to the home page');
    expect(refused).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', recoverable: false } });
    expect((refused.error as { message: string }).message).toContain('Developer mode is off, so nothing was sent.');
    expect(env.top.requests).toHaveLength(0);
    expect(env.opened.some((w) => w?.provider === 'openai')).toBe(false);
    expect(codeOf(env.session.state, 'Countdown')).toBeUndefined();
  });

  /** Developer mode as Settings say it, for the tests that turn it off while a call is under way. */
  let developer = true;
  const changes: Array<[string, (offer: RouteOptions) => void]> = [
    [
      'the frontier model withdrawn',
      (offer) => {
        offer.frontier = null;
      }
    ],
    [
      'Developer mode turned off',
      () => {
        developer = false;
      }
    ],
    [
      'another frontier model chosen',
      (offer) => {
        offer.frontier = { provider: 'openai', model: 'gpt-6.2-astra' };
      }
    ]
  ];
  it.each(changes)('sends nothing with %s in Settings while its client opens', async (_what, change) => {
    developer = true;
    let refused: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        () => widen(),
        () => call('c1', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision }),
        (req) => {
          refused = resultOf(req, 'c1');
          return finish('Nothing was sent.');
        }
      ],
      () => [() => reply(COUNTDOWN, COUNTDOWN_PROPS)],
      { codeEnabled: () => developer, onOpen: change }
    );
    await env.run('Add a custom Svelte countdown to the home page');
    // Asked once more, just before sending: the client opened, and nothing went to it.
    expect(env.opened.filter((w) => w?.provider === 'openai')).toHaveLength(1);
    expect(env.top.requests).toHaveLength(0);
    expect(refused).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', recoverable: false } });
    expect((refused.error as { message: string }).message).toMatch(
      /so nothing was sent\. Write the code yourself with the code tools you have\.$/
    );
    expect(codeOf(env.session.state, 'Countdown')).toBeUndefined();
  });

  it.each([
    { name: 'no frontier model routing may use', options: { frontier: null }, scope: 'site' as const },
    { name: 'Developer mode off', codeEnabled: false, widened: true },
    { name: 'a chat sent to one model', recipient: HOSTED, scope: 'site' as const },
    { name: 'a live-session guest’s run', guest: true, scope: 'site' as const }
  ])('never offers or sends code to the frontier model with $name', async (c) => {
    let refused: Record<string, unknown> = {};
    let direct: Record<string, unknown> = {};
    const env = await setup(
      ({ session }) => [
        ...(c.widened ? [() => widen()] : []),
        () => {
          // A call of it anyway is refused before anything is sent.
          return call('c1', 'write_component_code', { task: 'A countdown.', name: 'Countdown', expectedRevision: session.revision });
        },
        (req) => {
          refused = resultOf(req, 'c1');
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
    // Never offered, nor named in the instructions, at any step: the widening one included.
    for (const req of env.small.requests) {
      expect(names(req)).not.toContain('write_component_code');
      expect(req.system).not.toContain('write_component_code');
    }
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
      toolSelection: 'progressive' as const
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
    const create = offered({ state: s, svelteRequest: true });
    const props = Object.keys((create!.parameters as { properties: object }).properties);
    expect(props).toEqual(expect.arrayContaining(['task', 'expectedRevision', 'name', 'description']));
    expect(props).not.toContain('definitionId');
    expect(props).not.toContain('renames');
    const site = offered({ state: s, svelteRequest: true, openGroup: (g) => g === 'component_source' });
    expect(site).toBeDefined();
    expect(Object.keys((site!.parameters as { properties: object }).properties)).toEqual(
      expect.arrayContaining(['task', 'expectedRevision', 'name', 'definitionId', 'description'])
    );
    // Without component.createCode offered, only a rewrite.
    expect(offered({ state: s })).toBeUndefined();
    const rewrite = offered({ state: s, openGroup: (g) => g === 'component_source' });
    expect(JSON.stringify(rewrite)).not.toMatch(/new component|new Svelte|write a new/i);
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
    // Offered only a new component: no definitionId, and no renames, which go with one.
    const create = { parameters: { properties: { task: {}, expectedRevision: {}, name: {}, description: {} } } };
    expect(codeWriterOutside(create, JSON.stringify({ task: 'x', definitionId: 'c_ticker', expectedRevision: 0 }))).toMatch(
      /not definitionId/
    );
    expect(codeWriterOutside(create, JSON.stringify({ task: 'x', name: 'New', renames: [], expectedRevision: 0 }))).toMatch(/or renames/);
    expect(codeWriterOutside(create, JSON.stringify({ task: 'x', name: 'New', expectedRevision: 0 }))).toBeNull();
  });

  it('reads the code and the property schema from a reply, and refuses one without code or with a broken schema', () => {
    expect(readCodeReply('Done.\n```svelte\n<p>Hi</p>\n```\n```json\n{ "a": { "type": "string" } }\n```')).toEqual({
      source: '<p>Hi</p>\n',
      properties: { a: { type: 'string' } },
      note: 'Done.'
    });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    expect(readCodeReply('No code.')).toEqual({ error: 'It returned no component code.' });
    expect(readCodeReply('```svelte\n<p>Hello</p>\n```\n```css\np { color:red }\n```')).toMatchObject({
      error: expect.stringMatching(/block/)
    });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n```json\n{ nope\n```')).toEqual({ error: 'Its property schema was not valid JSON.' });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n```json\n[1]\n```')).toEqual({ error: 'Its property schema was not a JSON object.' });
    // The schema first, an html or unlabelled fence, Windows line endings.
    expect(readCodeReply('Here.\n```json\n{ "a": { "type": "string" } }\n```\n\n```svelte\n<p>Hi</p>\n```')).toEqual({
      source: '<p>Hi</p>\n',
      properties: { a: { type: 'string' } },
      note: 'Here.'
    });
    expect(readCodeReply('```html\n<p>Hi</p>\n```')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    expect(readCodeReply('```\n<p>Hi</p>\n```')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    expect(readCodeReply('Done.\r\n```svelte\r\n<p>Hi</p>\r\n```\r\n')).toEqual({ source: '<p>Hi</p>\n', note: 'Done.' });
    // Backticks inside a line of code never end the block.
    const literal = '<script>\n  const fence = `a ``` b`;\n</script>\n\n<p>{fence}</p>\n';
    expect(readCodeReply(`\`\`\`svelte\n${literal}\`\`\``)).toEqual({ source: literal, note: '' });
    // A svelte block wins over an unlabelled one; two of either, or two schemas, are refused rather than guessed at.
    expect(readCodeReply('```\nnpm i\n```\n```svelte\n<p>Hi</p>\n```')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    expect(readCodeReply('```svelte\n<p>A</p>\n```\n```svelte\n<p>B</p>\n```')).toEqual({
      error: 'It returned more than one block of code, not one component.'
    });
    expect(readCodeReply('```svelte\n<p>A</p>\n```\n```json\n{}\n```\n```json\n{}\n```')).toEqual({
      error: 'It returned more than one property schema.'
    });
    // A block left open, the schema's included, is refused rather than taken as left out.
    expect(readCodeReply('```svelte\n<p>Hi</p>\n')).toEqual({ error: 'It left a code block unfinished.' });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n```json\n{ "a": {} }\n')).toEqual({ error: 'It left a code block unfinished.' });
    // A longer fence closes only with one as long, and may hold a shorter one.
    expect(readCodeReply('```svelte\n<p>Hi</p>\n```\n````json\n{ "a": { "type": "string" } }\n````')).toEqual({
      source: '<p>Hi</p>\n',
      properties: { a: { type: 'string' } },
      note: ''
    });
    expect(readCodeReply('````svelte\n<pre>\n```\n</pre>\n````')).toEqual({ source: '<pre>\n```\n</pre>\n', note: '' });
    expect(readCodeReply('```svelte\n<p>Hi</p>\n````')).toEqual({ source: '<p>Hi</p>\n', note: '' });
    // A whole reply wrapped in one outer fence is read inside it.
    expect(readCodeReply('Here.\n````\n```svelte\n<p>Hi</p>\n```\n```json\n{ "a": {} }\n```\n````')).toEqual({
      source: '<p>Hi</p>\n',
      properties: { a: {} },
      note: 'Here.'
    });
    expect(readCodeReply('````markdown\n```svelte\n<p>A</p>\n```\n```svelte\n<p>B</p>\n```\n````')).toEqual({
      error: 'It returned more than one block of code, not one component.'
    });
    expect(readCodeReply('```\n<p>A</p>\n```\n```html\n<p>B</p>\n```')).toEqual({
      error: 'It returned more than one block of code, not one component.'
    });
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
    const idle = new FakeAdapter([]);
    expect(await askCodeWriter(idle, 'm', 'system', items, stopped.signal)).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(idle.requests).toHaveLength(0);
    // A window the provider does not report still leaves the reply its own room: a component too long to write back in
    // one reply, or a reply cap below the floor, is never sent.
    const unknown = new FakeAdapter([], { contextWindowTokens: 400000, maxOutputTokens: 32000 });
    expect(await askCodeWriter(unknown, 'm', 'system', items, new AbortController().signal, 'x'.repeat(70000))).toMatchObject({
      ok: false,
      reason: 'too_long'
    });
    const capped = new FakeAdapter([], { maxOutputTokens: 512 });
    expect(await askCodeWriter(capped, 'm', 'system', items, new AbortController().signal)).toMatchObject({
      ok: false,
      reason: 'too_long'
    });
    expect(unknown.requests.length + capped.requests.length).toBe(0);
    // The reply's budget: the cap, or what a known window leaves after the request.
    const wide = new FakeAdapter([() => reply('<p>Hi</p>\n')], { contextWindowTokens: 400000, contextWindowKnown: true });
    expect(await askCodeWriter(wide, 'm', 'system', items, new AbortController().signal)).toMatchObject({ ok: true });
    expect(wide.requests[0].maxOutputTokens).toBe(16000);
    const tight = new FakeAdapter([() => reply('<p>Hi</p>\n')], { contextWindowTokens: 6000, contextWindowKnown: true });
    expect(await askCodeWriter(tight, 'm', 'system', items, new AbortController().signal)).toMatchObject({ ok: true });
    expect(tight.requests[0].maxOutputTokens).toBeGreaterThan(1024);
    expect(tight.requests[0].maxOutputTokens).toBeLessThan(6000);
  });
});

describe('write_component_code before and after the frontier model (#4923)', () => {
  type Host = Parameters<typeof runWriteComponentCode>[1];
  type Land = Parameters<typeof runWriteComponentCode>[3];
  const project = () => {
    const s = createStarterState('business', 'Test', false);
    const def = (id: string, kind: 'code' | 'managed', owner: 'project' | 'theme') =>
      ({ id, name: id, kind, owner, source: TICKER, properties: TICKER_PROPS }) as unknown as ProjectState['components'][string];
    s.components.c_ticker = def('c_ticker', 'code', 'project');
    s.components.c_theme = def('c_theme', 'code', 'theme');
    s.components.c_card = def('c_card', 'managed', 'project');
    return s;
  };
  const fixture = (answer: Awaited<ReturnType<NonNullable<Host['writeComponentCode']>>>, over: Partial<Host> = {}) => {
    const state = project();
    const asked: unknown[] = [];
    const landed: Array<[string, Record<string, unknown>]> = [];
    const host: Host = {
      state: () => state,
      revision: () => 3,
      compileAll: async () => [
        { severity: 'error', message: 'Unexpected token' },
        { severity: 'warning', message: 'Unused style' }
      ],
      writeComponentCode: async (request) => {
        asked.push(request);
        return answer;
      },
      ...over
    };
    let result: Awaited<ReturnType<Land>> = {
      ok: true,
      mutated: true,
      content: { ok: true, revision: 4, results: [{ definitionId: 'c_new' }] }
    };
    const land: Land = async (tool, args) => {
      landed.push([tool, args]);
      return result;
    };
    const fails = (error: { code: string; message: string; recoverable: boolean }) => {
      result = { ok: false, content: { revision: 3, error } } as Awaited<ReturnType<Land>>;
    };
    return { host, land, asked, landed, fails };
  };
  const wrote = { ok: true as const, source: TICKER, note: '', by: WRITER };
  const go = (f: ReturnType<typeof fixture>, args: Record<string, unknown>) =>
    runWriteComponentCode({ task: 'Do it.', expectedRevision: 3, ...args } as never, f.host, 'c1', f.land);
  const errorOf = (out: Awaited<ReturnType<typeof go>>) =>
    (out.content as { error: { code: string; message: string; recoverable: boolean } }).error;

  it.each([
    ['a run that may not hand code on', { definitionId: 'c_ticker' }, 'SCOPE_MISMATCH', { writeComponentCode: undefined }],
    ['a blank task', { task: '   ', name: 'New' }, 'INVALID_ARGUMENT', {}],
    ['neither name nor definitionId', {}, 'INVALID_ARGUMENT', {}],
    ['both name and definitionId', { name: 'New', definitionId: 'c_ticker' }, 'INVALID_ARGUMENT', {}],
    ['a description for a rewrite', { definitionId: 'c_ticker', description: 'x' }, 'INVALID_ARGUMENT', {}],
    ['renames for a new component', { name: 'New', renames: [{ from: 'a', to: 'b' }] }, 'INVALID_ARGUMENT', {}],
    ['empty renames for a new component', { name: 'New', renames: [] }, 'INVALID_ARGUMENT', {}],
    ['a blank name', { name: '   ' }, 'INVALID_ARGUMENT', {}],
    ['a revision the project has moved past', { definitionId: 'c_ticker', expectedRevision: 2 }, 'STALE_REVISION', {}],
    ['a component the project lacks', { definitionId: 'c_missing' }, 'PATH_DENIED', {}],
    ['a theme’s code component', { definitionId: 'c_theme' }, 'PATH_DENIED', {}],
    ['a managed component', { definitionId: 'c_card' }, 'PATH_DENIED', {}],
    ['a change beyond what the run may make', { name: 'New' }, 'SCOPE_MISMATCH', { outsideReach: () => 'Only Home may change.' }]
  ] as const)('sends nothing for %s', async (_what, args, code, over) => {
    const f = fixture(wrote, over as Partial<Host>);
    const out = await go(f, args);
    expect(out.ok).toBe(false);
    expect(errorOf(out).code).toBe(code);
    expect(f.asked).toHaveLength(0);
    expect(f.landed).toHaveLength(0);
  });

  it('lands a rewrite with no schema as source alone, at the revision and source it sent', async () => {
    const f = fixture({ ...wrote, source: TICKER.replace('<p', '<p role="status"') });
    const out = await go(f, { definitionId: 'c_ticker' });
    expect(f.asked).toEqual([{ items: expect.any(Array), rewritten: TICKER }]);
    expect(f.landed).toEqual([
      [
        'apply_source_patch',
        {
          definitionId: 'c_ticker',
          expectedRevision: 3,
          expectedHash: sourceHash(TICKER),
          scope: { kind: 'component', targetIds: ['c_ticker'] },
          source: TICKER.replace('<p', '<p role="status"')
        }
      ]
    ]);
    expect(out.content).toMatchObject({ ok: true, definitionId: 'c_ticker', writtenBy: WRITER });
    expect(out.content).not.toHaveProperty('propertiesChanged');
  });

  it('tells the hosted model to write the code itself when the writer cannot take the request again', async () => {
    const f = fixture({ ok: false, reason: 'too_long', message: 'Too long.', by: WRITER } as never);
    expect(errorOf(await go(f, { definitionId: 'c_ticker' }))).toEqual({
      code: 'VALIDATION_FAILED',
      message: `${WRITER} could not write the code: Too long. Write the code yourself with the code tools you have.`,
      recoverable: false,
      details: { writtenBy: WRITER }
    });
    const g = fixture({ ok: false, reason: 'unusable', message: 'It returned no component code.', by: WRITER } as never);
    expect(errorOf(await go(g, { definitionId: 'c_ticker' }))).toMatchObject({ recoverable: true });
    expect(errorOf(await go(g, { definitionId: 'c_ticker' })).message).toMatch(/or call again with a clearer task\.$/);
    const h = fixture({ ok: false, reason: 'failed', message: 'It did not finish its reply.', by: WRITER } as never);
    expect(errorOf(await go(h, { definitionId: 'c_ticker' }))).toMatchObject({ recoverable: true });
    expect(errorOf(await go(h, { definitionId: 'c_ticker' })).message).toMatch(/or call again with a clearer task\.$/);
    expect(f.landed.length + g.landed.length + h.landed.length).toBe(0);
  });

  it('lands nothing for renames a reply sent no schema for', async () => {
    const f = fixture(wrote);
    const out = await go(f, { definitionId: 'c_ticker', renames: [{ from: 'headline', to: 'title' }] });
    expect(errorOf(out)).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
    expect(f.asked).toHaveLength(1);
    expect(f.landed).toHaveLength(0);
  });

  it('reports a new component with the project’s compile errors, and a landing refused with what to do next', async () => {
    const made = fixture(wrote);
    const out = await go(made, { name: 'Ticker 2' });
    expect(made.landed[0][0]).toBe('apply_operations');
    expect(out.content).toMatchObject({ ok: true, definitionId: 'c_new', compileErrors: ['Unexpected token'], writtenBy: WRITER });
    const refused = fixture(wrote);
    refused.fails({ code: 'VALIDATION_FAILED', message: 'Bad code.', recoverable: true });
    expect(errorOf(await go(refused, { name: 'Ticker 2' })).message).toBe(
      `Bad code. The code ${WRITER} wrote was not saved. Call again with the problem named in task, or write it yourself.`
    );
    const final = fixture(wrote);
    final.fails({ code: 'PATH_DENIED', message: 'Not here.', recoverable: false });
    expect(errorOf(await go(final, { name: 'Ticker 2' }))).toEqual({
      code: 'PATH_DENIED',
      message: `Not here. The code ${WRITER} wrote was not saved.`,
      recoverable: false
    });
  });
});
