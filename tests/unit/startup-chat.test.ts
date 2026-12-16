/**
 * The startup chat (#5337, src/main/startup-chat.ts): Welcome's assistant, with no project open, runs a streaming,
 * tool-calling conversation over the startup design tools (#5335) and ends each answer with the designs it recommends,
 * each checked against those on offer. It goes to the model bundled with the app while that is ready, else to the model
 * Settings give the assistant, or to one chosen for the startup chat alone, never changing Settings. A stop, a reset, a
 * project opening or AI features turning off ends a run at once, and nothing of it is heard after. Every model here is
 * a fake: nothing is sent anywhere.
 */
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LearningRecorder } from '../../src/main/learning';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { exportTeacher } from '@agent/learning-export';
import { DEEPSEEK_FLASH_FIREWORKS } from '@shared/teacher-endpoints';
import type { StartupTeaching } from '../../src/main/startup-teacher';
import { getTheme } from '@catalogue/index';
import { designInventory } from '@catalogue/design-inventory';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { estimateRequestTokens, imageTokens } from '@agent/budget';
import {
  THEME_FINDER_PROMPT,
  STARTUP_DESIGN_TOOLS,
  STARTUP_SYSTEM_PROMPT,
  startupDesignToolDefinitions
} from '@agent/startup-design-tools';
import { toolError } from '@agent/result';
import { withoutDescriptions } from '@agent/wire-schema';
import type { RouteOptions } from '@agent/routing';
import type {
  AgentModelAdapter,
  CanonicalItem,
  CanonicalModelRequest,
  ModelCapabilities,
  ModelEvent,
  ToolCall,
  ToolImage
} from '@agent/types';
import { checkIpcArgs, IpcPayloadError } from '@shared/ipc-contract';
import type { BundledModelState } from '@shared/personalize';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { readStartupModelChoice, type StartupChatEvent } from '@shared/startup-chat';
import type { Recipient } from '@shared/turn-model';
import { createBundledModel, type BundledModelRuntime } from '../../src/main/bundled-model';
import { createStartupChat, MAX_MODEL_STEPS, MAX_TOOL_CALLS, type StartupChatTool } from '../../src/main/startup-chat';
import type { StartupModelDeps } from '../../src/main/startup-chat-model';
import { readPackFile } from '../../src/main/packs/files';
import { COVER_COPY_EDGE, COVER_COPY_MAX_BYTES } from '../../src/main/project/media-client';
import { renderCoverCopy } from '../../src/main/project/image-variants';
import { designCoverTool, VIEW_DESIGN_COVER } from '../../src/main/startup-cover-tool';
import { mainSource } from './helpers/main-source';

const foundation = getTheme('foundation');
/** No theme catalogue, so the designs on offer are the installed Foundation release's kits. */
const NO_CATALOGUE = {
  state: 'unavailable',
  reason: 'There is no theme catalog.',
  index: null,
  themes: [],
  revoked: [],
  featured: [],
  canCheck: true
} as unknown as ThemeCatalogueView;
const INVENTORY = designInventory(NO_CATALOGUE, [foundation]);

type Reply = ModelEvent[] | ((req: CanonicalModelRequest, signal: AbortSignal) => AsyncIterable<ModelEvent>);

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  signals: AbortSignal[] = [];
  constructor(
    private replies: Reply[],
    private caps: Partial<ModelCapabilities> = {}
  ) {}
  capabilities(): ModelCapabilities {
    return {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: false,
      contextWindowTokens: 32000,
      maxOutputTokens: 4096,
      ...this.caps
    };
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    this.signals.push(signal);
    const next = this.replies.shift() ?? said('Done.');
    if (typeof next === 'function') yield* next(req, signal);
    else for (const ev of next) yield ev;
  }
}

let callIds = 0;
const said = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
/** A reply that calls these tools, after `text`. */
function calls(text: string, ...wanted: [name: string, args: unknown][]): ModelEvent[] {
  const toolCalls: ToolCall[] = wanted.map(([name, args]) => ({ id: `call-${++callIds}`, name, arguments: JSON.stringify(args) }));
  return [
    ...(text ? [{ type: 'text' as const, delta: text }] : []),
    ...toolCalls.map((call) => ({ type: 'tool_call' as const, call })),
    { type: 'done', stopReason: 'tool_use', text, toolCalls }
  ];
}

const BUSINESS = { themeId: 'foundation', kitId: 'business', rationale: 'A clear business site with services and contact pages.' };
const STUDIO = { themeId: 'foundation', kitId: 'studio', rationale: 'A portfolio for the work itself.' };
// Fewer than three designs are recommended only with why (#5340): the fixtures here recommend one or two.
const FEWER = 'No more fit.';

/** A runtime the test drives, standing in for the process #128 starts. */
function fakeRuntime(adapter: AgentModelAdapter, state: BundledModelState) {
  const listeners = new Set<() => void>();
  const runtime: BundledModelRuntime & { set(s: BundledModelState): void } = {
    state: () => state,
    model: () => 'siteorigin-local',
    open: () => (state === 'ready' ? { adapter, model: 'siteorigin-local' } : null),
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    set(s) {
      state = s;
      for (const cb of listeners) cb();
    }
  };
  return runtime;
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

interface HarnessOptions {
  /** The bundled model's adapter and state; none attached when left out. */
  bundled?: { adapter: AgentModelAdapter; state: BundledModelState };
  /** The adapter the configured provider opens; none set up when left out. */
  configured?: AgentModelAdapter;
  routing?: 'automatic' | 'fixed';
  recipient?: Recipient | null;
  routes?: RouteOptions;
  offline?: boolean;
  aiOn?: () => boolean | Promise<boolean>;
  projectOpen?: () => boolean;
  teaching?: () => StartupTeaching | string | null;
  tools?: StartupChatTool[];
  open?: StartupModelDeps['open'];
  localServer?: StartupModelDeps['localServer'];
  /** The designs on offer; Foundation alone, installed, when left out. */
  inventory?: typeof INVENTORY;
}

function harness(o: HarnessOptions = {}) {
  const bundled = createBundledModel();
  const runtime = o.bundled ? fakeRuntime(o.bundled.adapter, o.bundled.state) : null;
  if (runtime) bundled.attach(runtime);
  const events: StartupChatEvent[] = [];
  const opened: Recipient[] = [];
  // Settings as the chat reads them: frozen, so a write would throw.
  const settings = Object.freeze({ routing: o.routing ?? 'fixed', provider: 'openai', model: 'gpt-6.2-sol' });
  let ids = 0;
  const chat = createStartupChat({
    bundled,
    aiOn: o.aiOn ?? (() => true),
    projectOpen: o.projectOpen ?? (() => false),
    teaching: o.teaching,
    routing: async () => settings.routing,
    defaultRecipient: async () => (o.recipient !== undefined ? o.recipient : { provider: 'openai', model: settings.model }),
    routes: async () => o.routes ?? { local: null, hosted: { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }, frontier: null },
    offline: () => o.offline ?? false,
    open:
      o.open ??
      (async (want) => {
        opened.push(want);
        if (!o.configured) return { error: 'Add your OpenAI API key in Settings to use the assistant.', repair: 'key' as const };
        return {
          adapter: o.configured,
          model: want.model ?? 'server-model',
          provider: want.provider,
          ...(want.localServer ? { localServer: want.localServer } : {})
        };
      }),
    ...(o.localServer ? { localServer: o.localServer } : {}),
    inventory: async () => o.inventory ?? INVENTORY,
    emit: (e) => events.push(e),
    tools: o.tools,
    newId: () => `run-${++ids}`
  });
  const ofRun = (runId: string) =>
    events.filter((e): e is Extract<StartupChatEvent, { runId: string }> => 'runId' in e && e.runId === runId);
  /** The run's last event, once it has ended. */
  const ended = (runId: string) =>
    vi.waitFor(() => {
      const last = ofRun(runId).find((e) => e.type === 'answer' || e.type === 'failed' || e.type === 'stopped');
      if (!last) throw new Error(`${runId} has not ended`);
      return last;
    });
  return { chat, events, runtime, bundled, opened, settings, ofRun, ended };
}

async function started(chat: ReturnType<typeof harness>['chat'], text: string, model?: unknown, shareHistory?: string) {
  const sent = await chat.send({
    text,
    ...(model !== undefined ? { model } : {}),
    ...(shareHistory !== undefined ? { shareHistory } : {})
  });
  if (!sent.ok) throw new Error(`Refused: ${sent.error.message}`);
  return sent.runId;
}

describe('a startup chat run', () => {
  it('uses the actual response allowance and keeps text-only requests inside the model window', async () => {
    const large = new FakeAdapter([said('Welcome.')], { contextWindowTokens: 1_048_576, maxOutputTokens: 131_072 });
    const h = harness({ configured: large });
    await h.ended(await started(h.chat, 'My studio'));
    expect(large.requests[0].maxOutputTokens).toBe(131_072);

    const small = new FakeAdapter([calls('', ['search_designs', { query: 'business' }]), said('A studio.')], {
      contextWindowTokens: 8192,
      maxOutputTokens: 32_768
    });
    const local = harness({ bundled: { adapter: small, state: 'ready' } });
    expect(await local.ended(await started(local.chat, 'My business'))).toMatchObject({ type: 'answer' });
    expect(small.requests).toHaveLength(2);
    for (const r of small.requests) {
      expect(r.maxOutputTokens).toBe(8192 - estimateRequestTokens(r.system, r.tools, r.items));
      expect(r.maxOutputTokens).toBeGreaterThan(4096);
    }
  });

  it('keeps the provider out of a request when the text alone would overflow', async () => {
    const adapter = new FakeAdapter([said('Too large.')], { contextWindowTokens: 512, maxOutputTokens: 4096 });
    const h = harness({ configured: adapter });
    expect(await h.ended(await started(h.chat, 'Studio'))).toMatchObject({ type: 'failed', error: { code: 'limit' } });
    expect(adapter.requests).toHaveLength(0);
    expect(h.chat.state().messages).toEqual([]);
  });

  it('makes room for the latest design details without splitting an earlier call from its result', async () => {
    let count = 0;
    const specs: StartupChatTool = {
      definition: { name: 'read_specs', description: 'Get details.', parameters: { type: 'object', properties: {} } },
      run: async () => ({ ok: true, content: { version: ++count, details: 'a'.repeat(9600) } })
    };
    const base = estimateRequestTokens(STARTUP_SYSTEM_PROMPT, [...startupDesignToolDefinitions(), specs.definition], []);
    const adapter = new FakeAdapter([calls('', ['read_specs', {}]), calls('', ['read_specs', {}]), said('Studio fits.')], {
      contextWindowTokens: base + 4000
    });
    const h = harness({ configured: adapter, tools: [specs] });
    expect(await h.ended(await started(h.chat, 'My studio'))).toMatchObject({ type: 'answer' });
    expect(adapter.requests).toHaveLength(3);
    const sent = adapter.requests[2];
    const [question, call, result] = sent.items;
    expect(sent.items).toHaveLength(3);
    expect(question).toEqual({ kind: 'user', text: 'My studio' });
    if (call.kind !== 'assistant' || result.kind !== 'tool_result') throw new Error('Missing the most recent design.');
    expect(call.toolCalls[0].id).toBe(result.callId);
    expect(JSON.parse(result.content)).toMatchObject({ version: 2 });
    expect(estimateRequestTokens(sent.system, sent.tools, sent.items) + sent.maxOutputTokens).toBe(base + 4000);
  });

  it('keeps checked recommendations if the latest details alone leave no room for a reply', async () => {
    const specs: StartupChatTool = {
      definition: { name: 'read_specs', description: 'Get details.', parameters: { type: 'object', properties: {} } },
      run: async () => ({ ok: true, content: { details: 'a'.repeat(30000) } })
    };
    const adapter = new FakeAdapter(
      [calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]), calls('', ['read_specs', {}]), said('Too large.')],
      { contextWindowTokens: 6000 }
    );
    const h = harness({ configured: adapter, tools: [specs] });
    expect(await h.ended(await started(h.chat, 'My business'))).toMatchObject({
      type: 'answer',
      message: { recommendations: [{ kitId: 'business' }] }
    });
    expect(adapter.requests).toHaveLength(2);
  });
  it('works out every search of a conversation in the Hot order at the time it began, until it starts again (#5675)', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const launch = Date.parse('2026-12-01T00:00:00Z');
    // Two themes alike but for their rating and launch: the newer, rated a little lower, is lifted for its first weeks.
    const [base] = INVENTORY.themes;
    const inventory = {
      ...INVENTORY,
      themes: [
        { ...base, id: 'old', name: 'Old', listed: 0, rating: 9, launched: launch - 400 * DAY },
        { ...base, id: 'new', name: 'New', listed: 1, rating: 8.75, launched: launch }
      ]
    };
    const search: [string, unknown] = ['search_designs', { query: 'business', limit: 1 }];
    const adapter = new FakeAdapter([calls('', search), said('One.'), calls('', search), said('Two.'), calls('', search), said('Three.')]);
    const h = harness({ configured: adapter, inventory });
    const firstOf = (request: number) => {
      const result = adapter.requests[request].items.filter((i) => i.kind === 'tool_result').at(-1);
      return JSON.parse(result?.kind === 'tool_result' ? result.content : '{}').designs[0].themeId;
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(launch + DAY);
      await h.ended(await started(h.chat, 'A business site'));
      expect(firstOf(1)).toBe('new');
      // Weeks later, the same conversation reads on in the order it began with.
      vi.setSystemTime(launch + 40 * DAY);
      await h.ended(await started(h.chat, 'Show me more'));
      expect(firstOf(3)).toBe('new');
      // Started again, it is worked out at the time it starts: the lift has gone.
      h.chat.reset();
      await h.ended(await started(h.chat, 'A business site'));
      expect(firstOf(5)).toBe('old');
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the time again for a run with nothing answered before it, so a failed first run pins no old time (#5675)', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const launch = Date.parse('2026-12-01T00:00:00Z');
    const [base] = INVENTORY.themes;
    const inventory = {
      ...INVENTORY,
      themes: [
        { ...base, id: 'old', name: 'Old', listed: 0, rating: 9, launched: launch - 400 * DAY },
        { ...base, id: 'new', name: 'New', listed: 1, rating: 8.75, launched: launch }
      ]
    };
    const search: [string, unknown] = ['search_designs', { query: 'business', limit: 1 }];
    const refused = [{ type: 'done', stopReason: 'refusal', text: '', toolCalls: [] }] as ModelEvent[];
    const adapter = new FakeAdapter([calls('', search), refused, calls('', search), said('One.')]);
    const h = harness({ configured: adapter, inventory });
    const firstOf = (request: number) => {
      const result = adapter.requests[request].items.filter((i) => i.kind === 'tool_result').at(-1);
      return JSON.parse(result?.kind === 'tool_result' ? result.content : '{}').designs[0].themeId;
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(launch + DAY);
      expect(await h.ended(await started(h.chat, 'A business site'))).toMatchObject({ type: 'failed' });
      expect(firstOf(1)).toBe('new');
      // Nothing was answered: weeks later the conversation starts at the time it is asked again, the lift gone.
      vi.setSystemTime(launch + 40 * DAY);
      expect(await h.ended(await started(h.chat, 'A business site'))).toMatchObject({ type: 'answer' });
      expect(firstOf(3)).toBe('old');
    } finally {
      vi.useRealTimers();
    }
  });

  it('streams text, tool steps and an answer with checked recommendations, with no project open', async () => {
    const adapter = new FakeAdapter([
      calls('Let me look.', ['search_designs', { query: 'business' }]),
      calls('', ['read_design', { themeId: 'foundation', kitId: 'business' }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Business fits a plumbing company: it has services and contact pages.')
    ]);
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A website for my plumbing company');
    const last = await h.ended(runId);

    const types = h.ofRun(runId).map((e) => e.type);
    expect(types[0]).toBe('started');
    expect(types[1]).toBe('model');
    expect(types.filter((t) => t === 'tool')).toHaveLength(6);
    expect(types.at(-1)).toBe('answer');
    // Every event after the one before, by one.
    const seqs = h.ofRun(runId).map((e) => e.sequence);
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i));
    // Each tool, running then done, in the order called.
    const steps = h.ofRun(runId).flatMap((e) => (e.type === 'tool' ? [`${e.step.name}:${e.step.status}`] : []));
    expect(steps).toEqual([
      'search_designs:running',
      'search_designs:done',
      'read_design:running',
      'read_design:done',
      'recommend_designs:running',
      'recommend_designs:done'
    ]);
    const text = h
      .ofRun(runId)
      .flatMap((e) => (e.type === 'text' ? [e.delta] : []))
      .join('');
    expect(text).toBe('Let me look.\n\nBusiness fits a plumbing company: it has services and contact pages.');

    expect(last.type).toBe('answer');
    const answer = last.type === 'answer' ? last.message : null;
    expect(answer?.text).toBe(text);
    expect(answer?.model).toMatchObject({ source: 'openai', id: 'gpt-6.2-sol' });
    expect(answer?.recommendations).toEqual([
      expect.objectContaining({ themeId: 'foundation', kitId: 'business', availability: 'installed', rationale: BUSINESS.rationale })
    ]);
    expect(answer?.recommendations[0].version).toBe(foundation.version);

    // The model was sent the startup instructions and tools, and each tool's result, with no project revision.
    expect(adapter.requests).toHaveLength(4);
    expect(adapter.requests[0].system).toBe(STARTUP_SYSTEM_PROMPT);
    expect(adapter.requests[0].tools.map((t) => t.name)).toEqual(STARTUP_DESIGN_TOOLS);
    const results = adapter.requests[3].items.filter((i) => i.kind === 'tool_result');
    expect(results.map((r) => r.kind === 'tool_result' && r.name)).toEqual(['search_designs', 'read_design', 'recommend_designs']);
    for (const r of results) {
      const parsed = JSON.parse(r.kind === 'tool_result' ? r.content : '{}');
      expect(parsed.ok).toBe(true);
      expect(parsed).not.toHaveProperty('revision');
    }

    // The exchange is kept, and the run is no longer under way.
    expect(h.chat.state()).toMatchObject({
      sequence: last.sequence,
      messages: [
        { role: 'user', text: 'A website for my plumbing company' },
        { role: 'assistant', text }
      ],
      active: null
    });
  });

  it('sends the answered exchanges again, with the designs each recommended by ID, so a follow-up can name one', async () => {
    const adapter = new FakeAdapter([
      calls('', ['recommend_designs', { designs: [BUSINESS, STUDIO], fewer: FEWER }]),
      said('Business or Studio.'),
      said('Studio, then.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A site for my design studio'));
    const second = await started(h.chat, 'The second one');
    const last = await h.ended(second);
    expect(last.type === 'answer' && last.message.recommendations).toEqual([]);

    const items = adapter.requests[2].items;
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'user']);
    expect(items[0]).toMatchObject({ kind: 'user', text: 'A site for my design studio' });
    const replayed = items[1].kind === 'assistant' ? items[1] : null;
    expect(replayed?.toolCalls).toEqual([]);
    expect(replayed?.text).toContain('Business or Studio.');
    expect(replayed?.text).toMatch(/1\. .*kitId "business".*2\. .*kitId "studio"/);
    expect(items[2]).toMatchObject({ kind: 'user', text: 'The second one' });
    expect(h.chat.state().messages).toHaveLength(4);
  });

  // #5341: the site brief goes with the designs of the recommendation that gave it, and with no others.
  it('answers with the brief its last recommendation gave, which a later one without a brief takes away', async () => {
    const brief = { purpose: 'A plumbing company in Durban', visitorGoal: 'Book a call-out' };
    const adapter = new FakeAdapter([
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER, brief }]),
      said('Business fits.'),
      calls('', ['recommend_designs', { designs: [BUSINESS, STUDIO], fewer: FEWER, brief: { ...brief, audience: 'Homeowners' } }]),
      calls('', ['recommend_designs', { designs: [STUDIO], fewer: FEWER }]),
      said('Studio, then.'),
      said('Nothing else fits.')
    ]);
    const h = harness({ configured: adapter });
    const first = await h.ended(await started(h.chat, 'A site for my plumbing company in Durban'));
    expect(first.type === 'answer' && first.message.brief).toEqual(brief);
    const second = await h.ended(await started(h.chat, 'Something else'));
    expect(second.type === 'answer' && second.message.recommendations.map((d) => d.kitId)).toEqual(['studio']);
    expect(second.type === 'answer' && second.message).not.toHaveProperty('brief');
    const third = await h.ended(await started(h.chat, 'Anything more?'));
    expect(third.type === 'answer' && third.message).not.toHaveProperty('brief');
    expect(h.chat.state().messages[1]).toMatchObject({ role: 'assistant', brief });
  });

  it('refuses an invented design to the model and never makes a card of it', async () => {
    const adapter = new FakeAdapter([
      calls('', ['recommend_designs', { designs: [{ themeId: 'foundation', kitId: 'bakery', rationale: 'Bread.' }] }]),
      said('Nothing fits exactly.')
    ]);
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A bakery');
    const last = await h.ended(runId);
    const steps = h.ofRun(runId).flatMap((e) => (e.type === 'tool' ? [e.step.status] : []));
    expect(steps).toEqual(['running', 'failed']);
    const result = adapter.requests[1].items.find((i) => i.kind === 'tool_result');
    expect(result).toMatchObject({ kind: 'tool_result', isError: true });
    expect(JSON.parse(result?.kind === 'tool_result' ? result.content : '{}')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' }
    });
    expect(last.type === 'answer' && last.message.recommendations).toEqual([]);
  });

  it('gives a tool’s picture to a model that can see, and never offers a seeing tool to one that can’t', async () => {
    const image: ToolImage = { mediaType: 'image/jpeg', data: 'AAAA', width: 4, height: 3, bytes: 3 };
    const cover: StartupChatTool = {
      definition: { name: 'inspect_cover', description: 'Look at a kit’s cover.', parameters: { type: 'object', properties: {} } },
      vision: true,
      run: async (_args, ctx) => {
        expect((await ctx.inventory()).themes[0].id).toBe('foundation');
        return { ok: true, content: { looked: true }, image };
      }
    };
    const seeing = new FakeAdapter([calls('', ['inspect_cover', {}]), said('It is light and airy.')], { vision: true });
    const h = harness({ bundled: { adapter: seeing, state: 'ready' }, tools: [cover] });
    await h.ended(await started(h.chat, 'Show me something light'));
    expect(seeing.requests[0].tools.map((t) => t.name)).toContain('inspect_cover');
    expect(seeing.requests[1].items.find((i) => i.kind === 'tool_result')).toMatchObject({ name: 'inspect_cover', image });

    // A text-only model is never offered it, and a call to it anyway is refused before it runs.
    const run = vi.fn(cover.run);
    const blind = new FakeAdapter([calls('', ['inspect_cover', {}]), said('Here is what I found.')]);
    const t = harness({ bundled: { adapter: blind, state: 'ready' }, tools: [{ ...cover, run }] });
    await t.ended(await started(t.chat, 'Show me something light'));
    expect(blind.requests[0].tools.map((x) => x.name)).not.toContain('inspect_cover');
    expect(run).not.toHaveBeenCalled();
    const refused = blind.requests[1].items.find((i) => i.kind === 'tool_result');
    expect(refused).toMatchObject({ isError: true });
    expect(refused).not.toHaveProperty('image');

    // A tool any model is offered gives its picture only to one that can see: a text-only model reads its text alone.
    const both = new FakeAdapter([calls('', ['inspect_cover', {}]), said('Here it is.')]);
    const u = harness({ bundled: { adapter: both, state: 'ready' }, tools: [{ ...cover, vision: undefined }] });
    await u.ended(await started(u.chat, 'Show me something light'));
    expect(both.requests[0].tools.map((x) => x.name)).toContain('inspect_cover');
    const text = both.requests[1].items.find((i) => i.kind === 'tool_result');
    expect(text).toMatchObject({ name: 'inspect_cover' });
    expect(text).not.toHaveProperty('isError');
    expect(text).not.toHaveProperty('image');
  });

  it('offers view_design_cover only to a model that can see, which gets the cover as a small JPEG on its next request', async () => {
    const designs = vi.fn(async () => ({ view: NO_CATALOGUE, installed: [foundation] }));
    const coverTool = () =>
      designCoverTool({
        designs,
        packFile: readPackFile,
        cataloguePicture: async () => ({ state: 'offline', reason: 'No connection.' }),
        cataloguePreviews: async () => ({ state: 'offline', reason: 'No connection.' }),
        coverCopy: async (bytes) => ({ ok: true, copy: await renderCoverCopy(bytes) })
      });

    // A text-only model is sent exactly what it was before: the same instructions and tools, nothing about covers.
    const blind = new FakeAdapter([said('Business suits a firm.')]);
    const t = harness({ bundled: { adapter: blind, state: 'ready' }, tools: [coverTool()] });
    await t.ended(await started(t.chat, 'A site for my accounting firm'));
    expect(blind.requests[0].tools).toEqual(startupDesignToolDefinitions());
    expect(blind.requests[0].system).toBe(STARTUP_SYSTEM_PROMPT);
    expect(designs).not.toHaveBeenCalled();

    // A model on the minimal profile (#5499) is sent the same tools, each in its own words, with no parameter
    // descriptions: everything a value is checked against stays.
    const lean = new FakeAdapter([said('Business suits a firm.')], { prompt: 'minimal', vision: true });
    const m = harness({ bundled: { adapter: lean, state: 'ready' }, tools: [coverTool()] });
    await m.ended(await started(m.chat, 'A site for my accounting firm'));
    const full = [...startupDesignToolDefinitions(), coverTool().definition];
    expect(lean.requests[0].tools).toEqual(full.map((t) => ({ ...t, parameters: withoutDescriptions(t.parameters) })));
    expect(JSON.stringify(full.map((t) => t.parameters))).toContain('"description"');
    expect(lean.requests[0].tools.map((t) => t.description)).toEqual(full.map((t) => t.description));

    const seeing = new FakeAdapter(
      [
        calls('', [VIEW_DESIGN_COVER, { themeId: 'foundation', kitId: 'business' }]),
        calls('', [VIEW_DESIGN_COVER, { themeId: 'foundation', kitId: 'business', page: 'pricing' }]),
        said('It looks calm and orderly.')
      ],
      { vision: true }
    );
    const h = harness({ bundled: { adapter: seeing, state: 'ready' }, tools: [coverTool()] });
    const runId = await started(h.chat, 'A site for my accounting firm');
    const last = await h.ended(runId);
    expect(seeing.requests[0].tools.map((x) => x.name)).toEqual([...STARTUP_DESIGN_TOOLS, VIEW_DESIGN_COVER]);
    expect(seeing.requests[0].system).toBe(STARTUP_SYSTEM_PROMPT);
    const looked = seeing.requests[1].items.find((i) => i.kind === 'tool_result');
    if (looked?.kind !== 'tool_result' || !looked.image) throw new Error('No picture was sent.');
    expect(looked).not.toHaveProperty('isError');
    expect(JSON.parse(looked.content)).toMatchObject({ ok: true, page: { key: 'home' }, viewport: 'desktop' });
    // The picture goes beside the words, never in them.
    expect(looked.content).not.toContain(looked.image.data.slice(0, 40));
    const jpeg = Buffer.from(looked.image.data, 'base64');
    const meta = await sharp(jpeg).metadata();
    expect(meta.format).toBe('jpeg');
    expect(looked.image).toMatchObject({ mediaType: 'image/jpeg', width: meta.width, height: meta.height, bytes: jpeg.length });
    expect(Math.max(looked.image.width, looked.image.height)).toBeLessThanOrEqual(COVER_COPY_EDGE);
    expect(jpeg.length).toBeLessThanOrEqual(COVER_COPY_MAX_BYTES);
    // A cover it can't have is a short error it answers past, with no picture.
    const missing = seeing.requests[2].items.filter((i) => i.kind === 'tool_result').at(-1);
    expect(missing).toMatchObject({ name: VIEW_DESIGN_COVER, isError: true });
    expect(missing).not.toHaveProperty('image');
    expect(JSON.parse(missing?.kind === 'tool_result' ? missing.content : '{}').error.message).toMatch(/has no page "pricing"/);
    expect(last).toMatchObject({ type: 'answer', message: { text: 'It looks calm and orderly.' } });
  });

  describe('pictures in a request', () => {
    /** Pictures of about 5,300 tokens each, each told apart by its data. */
    const picture = (n: number): ToolImage => ({ mediaType: 'image/jpeg', data: `PIC${n}`, width: 2000, height: 2000, bytes: 3 });
    const PICTURE = imageTokens({ width: 2000, height: 2000 });
    /** A seeing tool whose every call gives the next picture. */
    function looking() {
      let n = 0;
      const tool: StartupChatTool = {
        definition: { name: 'inspect_cover', description: 'Look at a kit’s cover.', parameters: { type: 'object', properties: {} } },
        vision: true,
        run: async () => ({ ok: true, content: { picture: { attached: true, width: 2000, height: 2000 } }, image: picture(++n) })
      };
      return tool;
    }
    /** What a request with no picture takes, besides each picture: the instructions, the tools and a few short items. */
    const BASE =
      estimateRequestTokens(STARTUP_SYSTEM_PROMPT, [...startupDesignToolDefinitions(), looking().definition], [], false, false) + 600;
    /** The window whose share (CONTEXT_SHARE, less the answer's 4,096 tokens) holds `n` pictures and not one more. */
    const windowFor = (n: number) => Math.ceil((BASE + n * PICTURE + PICTURE / 2 + 4096) / 0.75);
    /** The pictures each request carried, by their data. */
    const carried = (a: FakeAdapter) =>
      a.requests.map((r) => r.items.flatMap((i) => (i.kind === 'tool_result' && i.image ? [i.image.data] : [])));
    const why = (r: CanonicalModelRequest, n: number) => {
      const result = r.items.filter((i) => i.kind === 'tool_result')[n];
      return JSON.parse(result?.kind === 'tool_result' ? result.content : '{}').picture;
    };

    it('sends each again while the request fits its share of the window, then leaves out the oldest the model has seen', async () => {
      const replies = () => [
        calls('', ['inspect_cover', {}]),
        calls('', ['inspect_cover', {}]),
        calls('', ['inspect_cover', {}]),
        said('The third is calmest.')
      ];
      const small = new FakeAdapter(replies(), { vision: true, contextWindowTokens: windowFor(2) });
      const h = harness({ bundled: { adapter: small, state: 'ready' }, tools: [looking()] });
      await h.ended(await started(h.chat, 'Compare three'));
      expect(carried(small)).toEqual([[], ['PIC1'], ['PIC1', 'PIC2'], ['PIC2', 'PIC3']]);
      expect(why(small.requests[3], 0)).toEqual({ attached: false, why: expect.stringMatching(/context window: go by what you saw/) });

      const roomy = new FakeAdapter(replies(), { vision: true, contextWindowTokens: 200_000 });
      const r = harness({ bundled: { adapter: roomy, state: 'ready' }, tools: [looking()] });
      await r.ended(await started(r.chat, 'Compare three'));
      expect(carried(roomy)).toEqual([[], ['PIC1'], ['PIC1', 'PIC2'], ['PIC1', 'PIC2', 'PIC3']]);
    });

    it('never leaves out a picture the model hasn’t seen to keep to its share, only one that leaves no room to answer', async () => {
      // Two at once, in a window whose share holds one: both go, as neither has been seen.
      const both = new FakeAdapter([calls('', ['inspect_cover', {}], ['inspect_cover', {}]), said('Both are bright.')], {
        vision: true,
        contextWindowTokens: windowFor(1)
      });
      const h = harness({ bundled: { adapter: both, state: 'ready' }, tools: [looking()] });
      await h.ended(await started(h.chat, 'Compare two'));
      expect(carried(both)).toEqual([[], ['PIC1', 'PIC2']]);
      // In a window with less room beside them than the answer may take, it asks for no longer an answer than fits.
      const tight = new FakeAdapter([calls('', ['inspect_cover', {}], ['inspect_cover', {}]), said('Both are bright.')], {
        vision: true,
        contextWindowTokens: BASE + 2 * PICTURE + 2000
      });
      const g = harness({ bundled: { adapter: tight, state: 'ready' }, tools: [looking()] });
      await g.ended(await started(g.chat, 'Compare two'));
      expect(carried(tight)).toEqual([[], ['PIC1', 'PIC2']]);
      const sent = tight.requests[1];
      expect(sent.maxOutputTokens).toBe(
        BASE + 2 * PICTURE + 2000 - estimateRequestTokens(sent.system, sent.tools, sent.items, false, false)
      );
      expect(sent.maxOutputTokens).toBeLessThan(4096);
      expect(tight.requests[0].maxOutputTokens).toBe(4096);

      // A window a picture would leave too little room to answer in: it goes without it, its result saying so.
      const tiny = new FakeAdapter([calls('', ['inspect_cover', {}]), said('I could not see it.')], {
        vision: true,
        contextWindowTokens: BASE + PICTURE,
        maxOutputTokens: 1024
      });
      const t = harness({ bundled: { adapter: tiny, state: 'ready' }, tools: [looking()] });
      const last = await t.ended(await started(t.chat, 'Look at one'));
      expect(carried(tiny)).toEqual([[], []]);
      expect(why(tiny.requests[1], 0)).toEqual({ attached: false, why: expect.stringMatching(/doesn’t fit the model’s context window/) });
      expect(last).toMatchObject({ type: 'answer' });
    });

    it('asks the same step again without its pictures when the provider finds the request too long or won’t take one', async () => {
      const refusal = (message: string, extra: Partial<Extract<ModelEvent, { type: 'error' }>> = {}): ModelEvent[] => [
        { type: 'error', code: 'invalid_request', message, ...extra }
      ];
      const long = new FakeAdapter(
        [calls('', ['inspect_cover', {}]), refusal('This model’s maximum context length is 8192 tokens.'), said('Here is what I found.')],
        { vision: true }
      );
      const h = harness({ bundled: { adapter: long, state: 'ready' }, tools: [looking()] });
      const runId = await started(h.chat, 'Look at one');
      expect(await h.ended(runId)).toMatchObject({ type: 'answer', message: { text: 'Here is what I found.' } });
      expect(carried(long)).toEqual([[], ['PIC1'], []]);
      expect(why(long.requests[2], 0).why).toMatch(/doesn’t fit/);

      const blind = new FakeAdapter(
        [calls('', ['inspect_cover', {}]), refusal('The model can’t see pictures.', { noVision: true }), said('Going by its details.')],
        { vision: true }
      );
      const b = harness({ bundled: { adapter: blind, state: 'ready' }, tools: [looking()] });
      await b.ended(await started(b.chat, 'Look at one'));
      expect(carried(blind)).toEqual([[], ['PIC1'], []]);
      expect(why(blind.requests[2], 0).why).toMatch(/would not take the picture/);

      // Once there is no picture left to leave out, the refusal ends the run, as before.
      const still = new FakeAdapter(
        [calls('', ['inspect_cover', {}]), refusal('Too many tokens.', { context: {} }), refusal('Too many tokens.', { context: {} })],
        { vision: true }
      );
      const s = harness({ bundled: { adapter: still, state: 'ready' }, tools: [looking()] });
      const ended = await s.ended(await started(s.chat, 'Look at one'));
      expect(ended).toMatchObject({ type: 'failed', error: { code: 'model' } });
      expect(still.requests).toHaveLength(3);
    });
  });

  it('registers a scoped tool once, refusing a name already taken', () => {
    const h = harness();
    const tool: StartupChatTool = {
      definition: { name: 'inspect_cover', description: 'x', parameters: { type: 'object' } },
      run: () => toolError('INVALID_ARGUMENT', 'x')
    };
    const unregister = h.chat.register(tool);
    expect(() => h.chat.register(tool)).toThrow(/already/);
    expect(() => h.chat.register({ ...tool, definition: { ...tool.definition, name: 'search_designs' } })).toThrow(/already/);
    unregister();
    // Registered again, the same tool or another by its name: the first registration's way out no longer reaches it.
    for (const next of [tool, { ...tool }]) {
      const again = h.chat.register(next);
      unregister();
      expect(() => h.chat.register(tool)).toThrow(/already/);
      again();
    }
    expect(() => h.chat.register(tool)).not.toThrow();
  });

  it('leaves room for a comparison, a checked recommendation and its repair before the final answer', async () => {
    const adapter = new FakeAdapter([
      ...Array.from({ length: 5 }, () => calls('', ['search_designs', { query: 'business' }])),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER, brief: 'A site' }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER, brief: { purpose: 'A site' } }]),
      said('These would suit.')
    ]);
    const h = harness({ configured: adapter });
    const last = await h.ended(await started(h.chat, 'A small business'));
    expect(last).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
    expect(adapter.requests[5].system.slice(STARTUP_SYSTEM_PROMPT.length)).toContain('recommend_designs');
    expect(adapter.requests[6].tools.map((t) => t.name)).toContain('recommend_designs');
    expect(adapter.requests.at(-1)?.tools).toEqual([]);
  });
  it('reserves the final tool-enabled turn for cards even when multiple calls remain', async () => {
    const search: [string, unknown] = ['search_designs', { query: 'business' }];
    const adapter = new FakeAdapter([
      ...Array.from({ length: 4 }, () => calls('', search, search)),
      calls('', search),
      calls('', search),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    const answer = await h.ended(await started(h.chat, 'A business site'));
    expect(answer).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
    expect(adapter.requests[5].tools.map((t) => t.name)).toContain('read_design');
    const closing = adapter.requests[5].system.slice(STARTUP_SYSTEM_PROMPT.length);
    expect(closing).toContain('last turn to inspect designs');
    expect(closing).toContain('2 more calls before recommend_designs');
    expect(closing).toContain('remaining finalists together');
    expect(adapter.requests[4].system).not.toContain('last turn to inspect designs');
    expect(adapter.requests[6].system).not.toContain('last turn to inspect designs');
    expect(adapter.requests[6].tools.map((t) => t.name)).toEqual(['recommend_designs']);
    expect(adapter.requests[6].system.slice(STARTUP_SYSTEM_PROMPT.length)).not.toContain('more call');
    expect(adapter.requests[7].tools).toEqual([]);
  });

  it('reserves a recommendation call as the tool budget runs low after parallel searches', async () => {
    const search = () =>
      calls('', ['search_designs', {}], ['search_designs', {}], ['search_designs', {}], ['search_designs', {}], ['search_designs', {}]);
    const adapter = new FakeAdapter([
      search(),
      search(),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[2].system.slice(STARTUP_SYSTEM_PROMPT.length)).toContain('recommend_designs');
    expect(adapter.requests[2].stableSystem).toBe(STARTUP_SYSTEM_PROMPT.length);
  });

  it('budgets reads after the first few searches and leaves a call for the cards', async () => {
    const search: [string, unknown] = ['search_designs', { query: 'business' }];
    const adapter = new FakeAdapter([
      calls('', search, search, search),
      calls('', ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[1].system.slice(STARTUP_SYSTEM_PROMPT.length)).toContain('8 more calls');
    expect(adapter.requests[1].system).toContain('read_design');
    expect(adapter.requests[1].stableSystem).toBe(STARTUP_SYSTEM_PROMPT.length);
    expect(adapter.requests[1].tools.map((t) => t.name)).toContain('search_designs');
    expect(adapter.requests[3].system).toBe(STARTUP_SYSTEM_PROMPT);
  });

  it('counts the calls still available for details in the comparison, excluding the final card call', async () => {
    const search: [string, unknown] = ['search_designs', { query: 'business' }];
    const adapter = new FakeAdapter([
      calls('', ...Array.from({ length: MAX_TOOL_CALLS - 5 }, () => search)),
      calls('', ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[1].system.slice(STARTUP_SYSTEM_PROMPT.length)).toContain('4 more calls');
    expect(adapter.requests[2].system.slice(STARTUP_SYSTEM_PROMPT.length)).toContain('3 more calls');
    expect(adapter.requests[1].stableSystem).toBe(STARTUP_SYSTEM_PROMPT.length);
  });

  it.each([1, 3])('keeps the exact pre-card budget of %i when the comparison reminder appears', async (left) => {
    const search: [string, unknown] = ['search_designs', { query: 'business' }];
    const adapter = new FakeAdapter([
      calls('', search),
      calls('', search),
      calls('', ...Array.from({ length: MAX_TOOL_CALLS - left - 3 }, () => search)),
      calls('', ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A business site'));
    const request = adapter.requests[3];
    const reminder = request.system.slice(STARTUP_SYSTEM_PROMPT.length);
    expect(reminder).toContain('Finish the comparison');
    expect(reminder).toContain(`${left} more call${left === 1 ? '' : 's'} before recommend_designs`);
    expect(reminder).toContain('parallel');
    expect(reminder).toContain('read_design');
    expect(request.stableSystem).toBe(STARTUP_SYSTEM_PROMPT.length);
    expect(adapter.requests[4].tools.map((t) => t.name)).toEqual(['recommend_designs']);
    expect(adapter.requests[4].system).not.toContain('more call');
  });

  it('keeps the last slot for cards after parallel reads, without raising the tool budget', async () => {
    const read: [string, unknown] = ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }];
    const adapter = new FakeAdapter([
      calls('', ['search_designs', {}]),
      calls('', ...Array.from({ length: MAX_TOOL_CALLS - 1 }, () => read)),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    const last = await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[2].tools.map((t) => t.name)).toEqual(['recommend_designs']);
    expect(adapter.requests[2].system).toContain('Finish the comparison');
    expect(adapter.requests[3].tools).toEqual([]);
    const results = adapter.requests[3].items.filter((i) => i.kind === 'tool_result');
    expect(results.filter((r) => !r.isError)).toHaveLength(MAX_TOOL_CALLS);
    expect(results.filter((r) => r.isError)).toHaveLength(1);
    expect(last).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
  });
  it('still reserves a card call for a design search mixed with Studio Help', async () => {
    const help: StartupChatTool[] = ['search_builder_help', 'read_builder_help'].map((name) => ({
      definition: { name, description: 'Studio Help.', parameters: { type: 'object' } },
      run: () => ({ ok: true, content: { sections: [] } })
    }));
    const read: [string, unknown] = ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }];
    const adapter = new FakeAdapter([
      calls('', ['search_builder_help', {}], ['search_designs', {}]),
      calls('', ['read_builder_help', {}], ...Array.from({ length: MAX_TOOL_CALLS - 3 }, () => read)),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter, tools: help });
    const answer = await h.ended(await started(h.chat, 'Which site should I start with and how do I import posts?'));
    expect(adapter.requests[2].tools.map((t) => t.name)).toEqual(['recommend_designs']);
    expect(adapter.requests[3].tools).toEqual([]);
    const results = adapter.requests[3].items.filter((r) => r.kind === 'tool_result');
    expect(results.filter((r) => !r.isError)).toHaveLength(MAX_TOOL_CALLS);
    expect(results.filter((r) => r.isError).map((r) => r.name)).toEqual(['read_design']);
    expect(answer).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
  });

  it('protects the last call if a parallel reply starts with the first matching search', async () => {
    const search: [string, unknown] = ['search_designs', { query: 'business' }];
    const adapter = new FakeAdapter([
      calls('', ...Array.from({ length: MAX_TOOL_CALLS }, () => search)),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    const answer = await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[1].tools.map((t) => t.name)).toEqual(['recommend_designs']);
    expect(answer).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
  });

  it('leaves the last call available for Help without a design match', async () => {
    const help: StartupChatTool = {
      definition: { name: 'read_builder_help', description: 'Studio Help.', parameters: { type: 'object' } },
      run: () => ({ ok: true, content: { sections: [] } })
    };
    const read: [string, unknown] = ['read_builder_help', {}];
    const adapter = new FakeAdapter([
      calls('', ['search_designs', { query: 'qzxqzxqqzx' }], ...Array.from({ length: MAX_TOOL_CALLS - 2 }, () => read)),
      calls('', read),
      said('Here.')
    ]);
    const h = harness({ configured: adapter, tools: [help] });
    await h.ended(await started(h.chat, 'Find a qzxqzxqqzx design and tell me how to import posts.'));
    expect(adapter.requests[1].tools.map((t) => t.name)).toContain('read_builder_help');
    expect(adapter.requests[2].items.at(-1)).toMatchObject({ kind: 'tool_result', name: 'read_builder_help' });
    expect(adapter.requests[2].items.at(-1)).not.toHaveProperty('isError');
  });

  it('stops browsing when comparison evidence is in and the last few calls are needed for cards', async () => {
    const read: [string, unknown] = ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }];
    const adapter = new FakeAdapter([
      calls('', ['search_designs', {}]),
      calls('', ...Array.from({ length: MAX_TOOL_CALLS - 4 }, () => read)),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A business site'));
    expect(adapter.requests[2].tools.map((t) => t.name)).toEqual(['recommend_designs']);
  });

  it('is bounded: refused tool calls past the limit, a last request told to answer, then a limit failure', async () => {
    const search = () =>
      calls('', ['search_designs', { query: 'cafe' }], ['search_designs', { query: 'coffee' }], ['search_designs', { query: 'bar' }]);
    const adapter = new FakeAdapter(Array.from({ length: MAX_MODEL_STEPS + 2 }, search));
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A cafe');
    const last = await h.ended(runId);
    expect(last).toMatchObject({ type: 'failed', error: { code: 'limit' } });
    expect(adapter.requests).toHaveLength(MAX_MODEL_STEPS);
    expect(adapter.requests.at(-1)?.system).toContain('without calling a tool');
    expect(adapter.requests.at(-1)?.tools).toEqual([]);
    expect(adapter.requests.at(-1)?.stableTools).toBe(0);
    expect(adapter.requests[4].tools).toEqual([]);
    expect(adapter.requests[0].system).toBe(STARTUP_SYSTEM_PROMPT);
    // Every call past the limit is answered with a refusal the model can't retry.
    const results = adapter.requests.at(-1)!.items.flatMap((i) => (i.kind === 'tool_result' ? [JSON.parse(i.content)] : []));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_TOOL_CALLS);
    expect(results.filter((r) => !r.ok).every((r) => r.error.code === 'BUSY' && r.error.recoverable === false)).toBe(true);
    expect(h.chat.state().messages).toEqual([]);
  });

  it('fails a reply that ends without finishing, or is refused, and keeps nothing of it', async () => {
    for (const [reply, message] of [
      [[{ type: 'text', delta: 'Half' }] as ModelEvent[], /stopped before it finished/],
      [[{ type: 'done', stopReason: 'refusal', text: '', toolCalls: [] }] as ModelEvent[], /declined/],
      [[{ type: 'error', code: 'unknown', message: 'Server down', setup: 'server' }] as ModelEvent[], /Server down/]
    ] as const) {
      const h = harness({ configured: new FakeAdapter([[...reply]]) });
      const last = await h.ended(await started(h.chat, 'A shop'));
      expect(last).toMatchObject({ type: 'failed', error: { code: 'model', message: expect.stringMatching(message) } });
      expect(h.chat.state()).toMatchObject({ messages: [], active: null });
    }
    // Where the author fixes it: a server set up wrong in AI settings, a cloud key the provider refused with a new key.
    const setup = harness({ configured: new FakeAdapter([[{ type: 'error', code: 'unknown', message: 'x', setup: 'server' }]]) });
    expect(await setup.ended(await started(setup.chat, 'A shop'))).toMatchObject({ error: { repair: 'settings' } });
    const key = harness({ configured: new FakeAdapter([[{ type: 'error', code: 'auth', message: 'Bad key' }]]) });
    expect(await key.ended(await started(key.chat, 'A shop'))).toMatchObject({ error: { repair: 'key' } });
    const hosted = harness({
      routing: 'automatic',
      configured: new FakeAdapter([[{ type: 'error', code: 'auth', message: 'Signed out' }]])
    });
    expect(await hosted.ended(await started(hosted.chat, 'A shop'))).toMatchObject({ error: { repair: 'settings' } });
    const plain = harness({ configured: new FakeAdapter([[{ type: 'error', code: 'overloaded', message: 'Busy' }]]) });
    expect(await plain.ended(await started(plain.chat, 'A shop'))).not.toHaveProperty('error.repair');
  });

  it('fails an answer cut short, even after the text of an earlier step, and keeps nothing of it', async () => {
    const h = harness({
      configured: new FakeAdapter([
        calls('Let me look.', ['search_designs', { query: 'shop' }]),
        [{ type: 'done', stopReason: 'max_tokens', text: '', toolCalls: [] }]
      ])
    });
    const last = await h.ended(await started(h.chat, 'A shop'));
    expect(last).toMatchObject({ type: 'failed', error: { code: 'model', message: expect.stringMatching(/cut short/) } });
    expect(h.chat.state().messages).toEqual([]);
    // A final reply cut off mid-sentence is no answer either.
    const half = harness({
      configured: new FakeAdapter([[{ type: 'done', stopReason: 'max_tokens', text: 'Business fits because', toolCalls: [] }]])
    });
    expect(await half.ended(await started(half.chat, 'A shop'))).toMatchObject({ type: 'failed', error: { code: 'model' } });
    expect(half.chat.state().messages).toEqual([]);
  });

  it('answers with the designs already recommended when it runs out of steps, rather than losing them', async () => {
    const adapter = new FakeAdapter([
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      ...Array.from({ length: MAX_MODEL_STEPS }, () => calls('Still looking.', ['search_designs', { query: 'shop' }]))
    ]);
    const h = harness({ configured: adapter });
    const last = await h.ended(await started(h.chat, 'A shop'));
    expect(adapter.requests).toHaveLength(MAX_MODEL_STEPS);
    expect(last.type).toBe('answer');
    expect(last.type === 'answer' && last.message.recommendations.map((d) => d.kitId)).toEqual(['business']);
    expect(last.type === 'answer' && last.message.text).toContain('Still looking.');
    expect(last).toMatchObject({ incomplete: true });
    expect(h.chat.state().messages).toHaveLength(2);

    // A last reply that names one call ID twice is no answer, whatever was recommended before it.
    const twice: ToolCall[] = [
      { id: 'same', name: 'search_designs', arguments: '{}' },
      { id: 'same', name: 'search_designs', arguments: '{}' }
    ];
    const broken = new FakeAdapter([
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      ...Array.from({ length: MAX_MODEL_STEPS - 2 }, () => calls('', ['search_designs', { query: 'shop' }])),
      [{ type: 'done', stopReason: 'tool_use', text: 'Odd.', toolCalls: twice }]
    ]);
    const b = harness({ configured: broken });
    expect(await b.ended(await started(b.chat, 'A shop'))).toMatchObject({ type: 'failed', error: { code: 'model' } });
    expect(b.chat.state().messages).toEqual([]);
  });

  it('fails a reply that names one tool call ID twice, before running either', async () => {
    const twice: ToolCall[] = [
      { id: 'first', name: 'search_designs', arguments: '{}' },
      { id: 'same', name: 'search_designs', arguments: '{}' },
      { id: 'same', name: 'read_design', arguments: '{}' }
    ];
    const adapter = new FakeAdapter([[{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: twice }]]);
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A shop');
    expect(await h.ended(runId)).toMatchObject({ type: 'failed', error: { code: 'model' } });
    expect(h.ofRun(runId).some((e) => e.type === 'tool')).toBe(false);
    expect(adapter.requests).toHaveLength(1);
  });

  it('keeps a grammar-constrained model’s call status out of the answer, which is its finishing message alone', async () => {
    const adapter = new FakeAdapter(
      [
        [
          { type: 'text', delta: 'Searching designs' },
          {
            type: 'done',
            stopReason: 'tool_use',
            text: 'Searching designs',
            toolCalls: [{ id: 'c1', name: 'search_designs', arguments: '{}' }]
          }
        ],
        [
          { type: 'text', delta: 'Replying' },
          { type: 'done', stopReason: 'end', text: 'Business fits.', toolCalls: [] }
        ]
      ],
      { toolCalling: 'constrained-json' }
    );
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A shop');
    const last = await h.ended(runId);
    expect(last.type === 'answer' && last.message.text).toBe('Business fits.');
    expect(h.ofRun(runId).some((e) => e.type === 'text')).toBe(false);
  });

  it('checks each request’s tool calls are answered in order, by ID, before the next request', async () => {
    const adapter = new FakeAdapter([
      calls('', ['search_designs', { query: 'a' }], ['search_designs', { query: 'b' }]),
      calls('', ['read_design', { themeId: 'foundation', kitId: 'business' }]),
      said('Done.')
    ]);
    const h = harness({ configured: adapter });
    await h.ended(await started(h.chat, 'A shop'));
    const items = adapter.requests[2].items;
    const shape = items.map((i) =>
      i.kind === 'assistant' ? `a:${i.toolCalls.map((c) => c.id).join(',')}` : i.kind === 'tool_result' ? `r:${i.callId}` : i.kind
    );
    const ids = items.flatMap((i) => (i.kind === 'assistant' ? i.toolCalls.map((c) => c.id) : []));
    expect(shape).toEqual(['user', `a:${ids[0]},${ids[1]}`, `r:${ids[0]}`, `r:${ids[1]}`, `a:${ids[2]}`, `r:${ids[2]}`]);
  });

  it('leaves the oldest whole exchanges out when they would not fit the model’s window', async () => {
    const answerText = (n: string) => `${n} ${'word '.repeat(700)}`.trim();
    const user = (text: string): CanonicalItem => ({ kind: 'user', text });
    const tools = startupDesignToolDefinitions();
    const base = estimateRequestTokens(STARTUP_SYSTEM_PROMPT, tools, [user('four')]);
    const exchange =
      estimateRequestTokens(STARTUP_SYSTEM_PROMPT, tools, [
        user('one'),
        { kind: 'assistant', text: answerText('First'), toolCalls: [] },
        user('four')
      ]) - base;
    // Room for the instructions, the tools, the message and one and a half exchanges, beside the answer's allowance.
    const maxOutputTokens = 1024;
    const contextWindowTokens = Math.ceil((base + exchange * 1.5 + maxOutputTokens) / 0.75);
    const adapter = new FakeAdapter([said(answerText('First')), said(answerText('Second')), said(answerText('Third')), said('Fourth.')], {
      contextWindowTokens,
      maxOutputTokens
    });
    const h = harness({ configured: adapter });
    for (const text of ['one', 'two', 'three']) await h.ended(await started(h.chat, text));
    await h.ended(await started(h.chat, 'four'));
    // The newest whole exchange alone, then the message itself.
    expect(adapter.requests[3].items.map((i) => (i.kind === 'user' ? i.text : i.kind))).toEqual(['three', 'assistant', 'four']);
    // With room for every one, all three go.
    const roomy = new FakeAdapter([said('1'), said('2'), said('3'), said('4')]);
    const r = harness({ configured: roomy });
    for (const text of ['one', 'two', 'three', 'four']) await r.ended(await started(r.chat, text));
    expect(roomy.requests[3].items.map((i) => (i.kind === 'user' ? i.text : i.kind))).toEqual([
      'one',
      'assistant',
      'two',
      'assistant',
      'three',
      'assistant',
      'four'
    ]);
  });
});

describe('the model a startup chat run goes to', () => {
  it('is the bundled model while it is ready, and nothing set up in Settings is opened, however they route', async () => {
    for (const routing of ['fixed', 'automatic'] as const) {
      const bundled = new FakeAdapter([said('Hello from this computer.'), said('Again.')]);
      const configured = new FakeAdapter([said('Hello from OpenAI.')]);
      const h = harness({ bundled: { adapter: bundled, state: 'ready' }, configured, routing });
      const last = await h.ended(await started(h.chat, 'A blog'));
      expect(last.type === 'answer' && last.message.model).toMatchObject({
        source: 'bundled',
        id: 'siteorigin-local',
        vision: false,
        leavesComputer: false
      });
      // Chosen by name too.
      const named = await h.ended(await started(h.chat, 'A shop', 'bundled'));
      expect(named.type === 'answer' && named.message.model.source).toBe('bundled');
      expect(bundled.requests).toHaveLength(2);
      expect(configured.requests).toEqual([]);
      expect(h.opened).toEqual([]);
    }
  });

  it('is the model Settings give the assistant while the bundled model is warming up or missing', async () => {
    for (const state of ['warming', 'unavailable'] as const) {
      const bundled = new FakeAdapter([said('never')]);
      const configured = new FakeAdapter([said('Hello from OpenAI.')]);
      const h = harness({ bundled: { adapter: bundled, state }, configured });
      const last = await h.ended(await started(h.chat, 'A blog'));
      expect(last.type === 'answer' && last.message.model).toMatchObject({ source: 'openai', id: 'gpt-6.2-sol', leavesComputer: true });
      expect(bundled.requests).toEqual([]);
      expect(h.opened).toEqual([{ provider: 'openai', model: 'gpt-6.2-sol' }]);
    }
    // None attached at all, and Settings naming another provider and model.
    const h = harness({ configured: new FakeAdapter([said('Hi.')]), recipient: { provider: 'anthropic', model: 'claude-sonnet-5-5' } });
    const last = await h.ended(await started(h.chat, 'A blog'));
    expect(h.opened).toEqual([{ provider: 'anthropic', model: 'claude-sonnet-5-5' }]);
    expect(last.type === 'answer' && last.message.model).toMatchObject({ source: 'anthropic', id: 'claude-sonnet-5-5' });
  });

  it('exposes only themes and recent projects on hosted Welcome and blocks other registered tools', async () => {
    let accesses = 0;
    const tool: StartupChatTool = {
      definition: { name: 'find_projects', description: 'Projects', parameters: { type: 'object', properties: {} } },
      run: async () => {
        accesses++;
        return { ok: true, content: {} };
      }
    };
    const adapter = new FakeAdapter([calls('', ['find_projects', {}], ['other_tool', {}]), said('Test response')]);
    const other = vi.fn(tool.run);
    const h = harness({
      routing: 'automatic',
      configured: adapter,
      tools: [tool, { ...tool, definition: { ...tool.definition, name: 'other_tool' }, run: other }]
    });
    await h.ended(await started(h.chat, 'Test fixture'));
    expect(accesses).toBe(1);
    expect(other).not.toHaveBeenCalled();
    expect(adapter.requests.length).toBeGreaterThan(0);
    for (const request of adapter.requests) {
      expect(request.tools.map((t) => t.name)).toEqual([...STARTUP_DESIGN_TOOLS, 'find_projects']);
      expect(request.system.startsWith(THEME_FINDER_PROMPT)).toBe(true);
      expect(request.themeFinder).toBe(true);
      expect(request.system).toContain('find_projects');
      expect(request.system).not.toMatch(/search_builder_help|other_tool/);
      expect(request.stableSystem).toBe(THEME_FINDER_PROMPT.length);
    }
  });

  it('is the tier automatic routing gives a question, when Settings route automatically', async () => {
    const h = harness({ routing: 'automatic', configured: new FakeAdapter([said('Hi.')]) });
    const last = await h.ended(await started(h.chat, 'A blog'));
    expect(h.opened).toEqual([{ provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }]);
    expect(last.type === 'answer' && last.message.model).toMatchObject({ source: 'siteorigin', tier: 'hosted' });

    // Offline, only a model on this computer can take it; with none, nothing is opened.
    const local: Recipient = { provider: 'local', model: 'siteorigin-builder-2b', localServer: 'http://127.0.0.1:8080/v1' };
    const offline = harness({
      routing: 'automatic',
      configured: new FakeAdapter([said('Hi.')]),
      routes: { local, hosted: null, frontier: null, offline: true },
      offline: true
    });
    const went = await offline.ended(await started(offline.chat, 'A blog'));
    expect(offline.opened).toEqual([local]);
    expect(went.type === 'answer' && went.message.model).toMatchObject({ source: 'local', tier: 'local', leavesComputer: false });
    // Online with both, a question goes to the hosted tier first.
    const both = harness({
      routing: 'automatic',
      configured: new FakeAdapter([said('Hi.')]),
      routes: { local, hosted: { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }, frontier: null }
    });
    await both.ended(await started(both.chat, 'A blog'));
    expect(both.opened).toEqual([{ provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }]);
    const nowhere = harness({ routing: 'automatic', routes: { local: null, hosted: null, frontier: null, offline: true }, offline: true });
    expect(await nowhere.ended(await started(nowhere.chat, 'A blog'))).toMatchObject({
      type: 'failed',
      error: { code: 'unavailable', message: expect.stringMatching(/offline/) }
    });
    expect(nowhere.opened).toEqual([]);
  });

  it('never sends messages answered on this computer to a model elsewhere, unless the author agreed to that model', async () => {
    const bundled = new FakeAdapter([said('A studio kit suits it.')]);
    const configured = new FakeAdapter([said('The second one, then.'), said('Sure.')]);
    const o: Parameters<typeof harness>[0] = { bundled: { adapter: bundled, state: 'ready' }, configured };
    const h = harness(o);
    await h.ended(await started(h.chat, 'A photography portfolio'));
    // The bundled model stops, so the next message would go to the model Settings name, with the first exchange.
    h.runtime!.set('warming');
    const asked = await started(h.chat, 'Tell me more');
    expect(await h.ended(asked)).toMatchObject({
      type: 'failed',
      error: { code: 'share', message: expect.stringMatching(/stayed on this computer/) }
    });
    expect(h.ofRun(asked).find((e) => e.type === 'model')).toMatchObject({ model: { source: 'openai', leavesComputer: true } });
    expect(configured.requests).toEqual([]);
    expect(h.chat.state().messages).toHaveLength(2);

    // Agreement to another run's question, or to no question, is none.
    for (const share of ['made-up', '']) {
      expect(await h.ended(await started(h.chat, 'Tell me more', undefined, share))).toMatchObject({ error: { code: 'share' } });
    }
    // Agreed to the model named, after Settings name another (of the same provider, then of another): asked again,
    // and nothing goes to any of them.
    const named = await started(h.chat, 'Tell me more');
    await h.ended(named);
    o.recipient = { provider: 'openai', model: 'gpt-6.2-astra' };
    const sibling = await started(h.chat, 'Tell me more', undefined, named);
    expect(await h.ended(sibling)).toMatchObject({ type: 'failed', error: { code: 'share' } });
    o.recipient = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
    const moved = await started(h.chat, 'Tell me more', undefined, sibling);
    expect(await h.ended(moved)).toMatchObject({ type: 'failed', error: { code: 'share' } });
    expect(configured.requests).toEqual([]);

    // Agreed to the model it goes to, it goes, with the earlier exchange.
    const agreed = await h.ended(await started(h.chat, 'Tell me more', undefined, moved));
    expect(agreed.type === 'answer' && agreed.message.model).toMatchObject({ source: 'anthropic', leavesComputer: true });
    expect(configured.requests[0].items.map((i) => (i.kind === 'user' ? i.text : i.kind))).toEqual([
      'A photography portfolio',
      'assistant',
      'Tell me more'
    ]);
    // That model has had them now: the next message to it asks nothing.
    expect((await h.ended(await started(h.chat, 'And the colours?'))).type).toBe('answer');
    // Another model elsewhere has not, and the exchange answered here is still among those it would carry.
    o.recipient = { provider: 'openai', model: 'gpt-6.2-sol' };
    expect(await h.ended(await started(h.chat, 'And the fonts?'))).toMatchObject({ type: 'failed', error: { code: 'share' } });
  });

  it('asks for the whole conversation, sent or left out, and again for a message answered here since', async () => {
    const answerText = `A studio kit suits it. ${'word '.repeat(700)}`.trim();
    const user = (text: string): CanonicalItem => ({ kind: 'user', text });
    const tools = startupDesignToolDefinitions();
    const base = estimateRequestTokens(STARTUP_SYSTEM_PROMPT, tools, [user('Tell me more')]);
    const exchange =
      estimateRequestTokens(STARTUP_SYSTEM_PROMPT, tools, [
        user('A photography portfolio'),
        { kind: 'assistant', text: answerText, toolCalls: [] },
        user('Tell me more')
      ]) - base;
    const maxOutputTokens = 1024;
    // Too small a window for the exchange answered here: a request to it leaves that exchange out.
    const narrow = new FakeAdapter([said('Hosted, without it.')], {
      contextWindowTokens: Math.ceil((base + exchange * 0.5 + maxOutputTokens) / 0.75),
      maxOutputTokens
    });
    const other = new FakeAdapter([said('never')]);
    const o: Parameters<typeof harness>[0] = {
      bundled: { adapter: new FakeAdapter([said(answerText), said('Answered here.')]), state: 'ready' },
      open: async (want) => ({ adapter: want.provider === 'openai' ? narrow : other, model: want.model ?? 'm', provider: want.provider })
    };
    const h = harness(o);
    await h.ended(await started(h.chat, 'A photography portfolio'));
    h.runtime!.set('warming');
    // Asked, though this request would leave it out: a later one may not.
    const asked = await started(h.chat, 'Tell me more');
    expect(await h.ended(asked)).toMatchObject({ type: 'failed', error: { code: 'share' } });
    expect((await h.ended(await started(h.chat, 'Tell me more', undefined, asked))).type).toBe('answer');
    expect(narrow.requests[0].items.map((i) => (i.kind === 'user' ? i.text : i.kind))).toEqual(['Tell me more']);
    // Another model elsewhere hasn't been agreed to: asked, though only the hosted answer would fit its window.
    o.recipient = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
    expect(await h.ended(await started(h.chat, 'And more'))).toMatchObject({ type: 'failed', error: { code: 'share' } });
    // A message answered here since asks the model agreed to again.
    o.recipient = undefined;
    h.runtime!.set('ready');
    await h.ended(await started(h.chat, 'A private note'));
    h.runtime!.set('warming');
    expect(await h.ended(await started(h.chat, 'And more'))).toMatchObject({ type: 'failed', error: { code: 'share' } });
    expect(narrow.requests).toHaveLength(1);
    expect(other.requests).toEqual([]);
  });

  it('opens nothing for a local model meant for a server Settings no longer name', async () => {
    let settingsServer: string | null = 'http://10.0.0.6:8080/v1';
    const adapter = new FakeAdapter([said('Hi.')]);
    const opened: string[] = [];
    const h = harness({
      open: async (want) => {
        opened.push(settingsServer ?? '');
        return { adapter, model: want.model ?? 'qwen', provider: 'local', localServer: settingsServer ?? undefined };
      },
      localServer: async () => settingsServer
    });
    const choice = { provider: 'local', model: 'qwen', localServer: 'http://10.0.0.5:8080/v1' };
    expect(await h.ended(await started(h.chat, 'A blog', choice))).toMatchObject({ type: 'failed', error: { code: 'unavailable' } });
    expect(opened).toEqual([]);
    expect(adapter.requests).toEqual([]);
    // Once Settings name it, it is opened.
    settingsServer = 'http://10.0.0.5:8080/v1';
    expect((await h.ended(await started(h.chat, 'A blog', choice))).type).toBe('answer');
    expect(opened).toEqual(['http://10.0.0.5:8080/v1']);
  });

  it('names a server on another machine it would go to, and asks again for another one', async () => {
    const adapter = new FakeAdapter([said('Here.'), said('There.')]);
    const h = harness({
      bundled: { adapter, state: 'ready' },
      open: async (want) => ({ adapter, model: want.model ?? 'qwen', provider: want.provider, localServer: want.localServer ?? undefined })
    });
    await h.ended(await started(h.chat, 'A blog'));
    const first = { provider: 'local', model: 'qwen', localServer: 'http://10.0.0.5:8080/v1' };
    const asked = await started(h.chat, 'More', first);
    const refused = await h.ended(asked);
    expect(refused).toMatchObject({
      type: 'failed',
      error: {
        code: 'share',
        message:
          'Earlier messages in this chat stayed on this computer. If this one goes to qwen at http://10.0.0.5:8080/v1, they can go there too, with it or with a later message.'
      }
    });
    // An agreement to this server doesn't reach the same model on another one, nor the other way round.
    const other = { ...first, localServer: 'http://10.0.0.5:8080/team/v1' };
    const moved = await h.ended(await started(h.chat, 'More', other, asked));
    expect(moved).toMatchObject({ type: 'failed', error: { code: 'share', message: expect.stringContaining('/team/v1') } });
    expect(adapter.requests).toHaveLength(1);
    const back = await started(h.chat, 'More', first);
    await h.ended(back);
    expect((await h.ended(await started(h.chat, 'More', first, back))).type).toBe('answer');
    const second = await h.ended(await started(h.chat, 'More', other));
    expect(second).toMatchObject({ type: 'failed', error: { code: 'share' } });
  });

  it('takes an agreement only for the conversation it was given in', async () => {
    for (const reset of [false, true]) {
      const bundled = new FakeAdapter([said('First.'), said('Second.')]);
      const configured = new FakeAdapter([said('never')]);
      const h = harness({ bundled: { adapter: bundled, state: 'ready' }, configured });
      await h.ended(await started(h.chat, 'A blog'));
      h.runtime!.set('warming');
      const asked = await started(h.chat, 'More');
      await h.ended(asked);
      // Something else answered here since, after a reset or not: the old agreement doesn't carry it.
      if (reset) h.chat.reset();
      h.runtime!.set('ready');
      await h.ended(await started(h.chat, 'A private note'));
      h.runtime!.set('warming');
      expect(await h.ended(await started(h.chat, 'More', undefined, asked))).toMatchObject({
        type: 'failed',
        error: { code: 'share' }
      });
      expect(configured.requests).toEqual([]);
    }
  });

  it('asks nothing of a message that stays on this computer, or of one with nothing answered here before it', async () => {
    const server = 'http://127.0.0.1:8080/v1';
    const adapter = new FakeAdapter([said('Hi.'), said('Again.'), said('Hosted.')]);
    const h = harness({
      open: async (want) => ({
        adapter,
        model: want.model ?? 'qwen',
        provider: want.provider,
        ...(want.provider === 'local' ? { localServer: server } : {})
      })
    });
    const choice = { provider: 'local', model: 'qwen', localServer: server };
    await h.ended(await started(h.chat, 'A blog', choice));
    const next = await h.ended(await started(h.chat, 'A shop', choice));
    expect(next.type === 'answer' && next.message.model).toMatchObject({ source: 'local', leavesComputer: false });
    // A hosted model chosen next would take both exchanges elsewhere.
    const hosted = { provider: 'openai', model: 'gpt-6.2-sol' };
    expect(await h.ended(await started(h.chat, 'A cafe', hosted))).toMatchObject({ type: 'failed', error: { code: 'share' } });
    expect(adapter.requests).toHaveLength(2);
    // A reset forgets them: the same message then carries nothing, and goes.
    h.chat.reset();
    const went = await h.ended(await started(h.chat, 'A cafe', hosted));
    expect(went.type === 'answer' && went.message.model).toMatchObject({ source: 'openai', leavesComputer: true });
  });

  it('is never a model over the network while the computer is offline, chosen or from Settings', async () => {
    for (const model of [undefined, { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }]) {
      const configured = new FakeAdapter([said('never')]);
      const h = harness({ bundled: { adapter: new FakeAdapter([]), state: 'warming' }, configured, offline: true });
      const last = await h.ended(await started(h.chat, 'A blog', model));
      expect(last).toMatchObject({ type: 'failed', error: { code: 'unavailable', message: expect.stringMatching(/offline/) } });
      expect(h.opened).toEqual([]);
    }
    // The bundled model is on this computer: offline doesn't stop it.
    const bundled = new FakeAdapter([said('Hi.')]);
    const h = harness({ bundled: { adapter: bundled, state: 'ready' }, offline: true });
    expect((await h.ended(await started(h.chat, 'A blog'))).type).toBe('answer');
  });

  it('refuses a local server that now offers another model first than the one chosen', async () => {
    const configured = new FakeAdapter([said('never')]);
    const server = 'http://127.0.0.1:8080/v1';
    const h = harness({
      // Asked for the server's own model, it opens whichever the server offers first now.
      open: async (want) => ({
        adapter: configured,
        model: want.auto ? 'llama' : (want.model ?? 'llama'),
        provider: 'local',
        localServer: server
      })
    });
    const last = await h.ended(await started(h.chat, 'A blog', { provider: 'local', model: 'qwen', auto: true, localServer: server }));
    expect(last).toMatchObject({ type: 'failed', error: { code: 'unavailable' } });
    expect(configured.requests).toEqual([]);
    // Named without auto, the model the server opens must be that one too.
    const pinned = harness({ open: async () => ({ adapter: configured, model: 'llama', provider: 'local', localServer: server }) });
    expect(
      await pinned.ended(await started(pinned.chat, 'A blog', { provider: 'local', model: 'qwen', localServer: server }))
    ).toMatchObject({
      type: 'failed',
      error: { code: 'unavailable' }
    });
    // The server's own model, whichever it is, when none was named.
    const any = await h.ended(await started(h.chat, 'A blog', { provider: 'local', model: null, auto: true, localServer: server }));
    expect(any.type === 'answer' && any.message.model).toMatchObject({ source: 'local', id: 'llama', localServer: server });
  });

  it('is the model chosen for the startup chat, over a ready bundled model, and Settings never change', async () => {
    const bundled = new FakeAdapter([said('never')]);
    const configured = new FakeAdapter([said('Hello from Claude.')]);
    const h = harness({ bundled: { adapter: bundled, state: 'ready' }, configured });
    const before = { ...h.settings };
    const last = await h.ended(await started(h.chat, 'A blog', { provider: 'anthropic', model: 'claude-opus-5-5' }));
    expect(last.type === 'answer' && last.message.model).toMatchObject({ source: 'anthropic', id: 'claude-opus-5-5' });
    expect(h.opened).toEqual([{ provider: 'anthropic', model: 'claude-opus-5-5' }]);
    expect(bundled.requests).toEqual([]);
    expect(h.settings).toEqual(before);
    // The next message with no choice goes to the default again: the choice was that send's alone.
    const next = await h.ended(await started(h.chat, 'And a shop?'));
    expect(next.type === 'answer' && next.message.model.source).toBe('bundled');
  });

  it('refuses the bundled model chosen while it isn’t ready, and a request with no model set up, sending nothing', async () => {
    const bundled = new FakeAdapter([said('never')]);
    const configured = new FakeAdapter([said('never')]);
    const h = harness({ bundled: { adapter: bundled, state: 'warming' }, configured });
    const runId = await started(h.chat, 'A blog', 'bundled');
    expect(await h.ended(runId)).toMatchObject({ type: 'failed', error: { code: 'unavailable' } });
    expect(h.ofRun(runId).map((e) => e.type)).toEqual(['started', 'failed']);

    const none = harness({ recipient: null });
    const last = await none.ended(await started(none.chat, 'A blog'));
    expect(last).toMatchObject({ type: 'failed', error: { code: 'unavailable', repair: 'settings' } });
    const noKey = harness();
    expect(await noKey.ended(await started(noKey.chat, 'A blog'))).toMatchObject({
      type: 'failed',
      error: { code: 'unavailable', repair: 'key' }
    });
    expect(bundled.requests).toEqual([]);
    expect(configured.requests).toEqual([]);
    expect(h.chat.state().messages).toEqual([]);
  });

  it('refuses a local model chosen on a server Settings no longer name', async () => {
    const configured = new FakeAdapter([said('never')]);
    const h = harness({
      open: async () => ({ adapter: configured, model: 'qwen', provider: 'local', localServer: 'http://127.0.0.1:1234/v1' })
    });
    const last = await h.ended(
      await started(h.chat, 'A blog', { provider: 'local', model: 'qwen', localServer: 'http://127.0.0.1:8080/v1' })
    );
    expect(last).toMatchObject({ type: 'failed', error: { code: 'unavailable' } });
    expect(configured.requests).toEqual([]);
  });

  it('reads only a choice it can name', () => {
    expect(readStartupModelChoice('bundled')).toBe('bundled');
    expect(readStartupModelChoice('automatic')).toBe('automatic');
    // Routing is asked for by name, never by a routed recipient that names a provider it may not go to.
    expect(readStartupModelChoice({ provider: 'openai', model: 'gpt-6.2-sol', routed: true })).toBeNull();
    expect(readStartupModelChoice({ provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id })).toEqual({
      provider: 'siteorigin',
      model: SITEORIGIN_AI_MODEL.id
    });
    expect(readStartupModelChoice({ provider: 'siteorigin', model: 'made-up' })).toBeNull();
    // A field it doesn't know (a misspelt server) is never dropped quietly.
    expect(readStartupModelChoice({ provider: 'local', model: 'qwen', localserver: 'http://127.0.0.1:8080/v1' })).toBeNull();
    expect(readStartupModelChoice({ provider: 'local', model: 'qwen', localServer: 'http://127.0.0.1:8080/v1' })).toEqual({
      provider: 'local',
      model: 'qwen',
      localServer: 'http://127.0.0.1:8080/v1'
    });
    expect(readStartupModelChoice({ provider: 'local', model: 'qwen', localServer: '127.0.0.1:8080' })).toBeNull();
    expect(readStartupModelChoice({ provider: 'openai', model: 'gpt-6.2-sol' })).toEqual({ provider: 'openai', model: 'gpt-6.2-sol' });
    expect(readStartupModelChoice({ provider: 'openai', model: null })).toBeNull();
    expect(readStartupModelChoice({ provider: 'nope', model: 'x' })).toBeNull();
    expect(readStartupModelChoice('frontier')).toBeNull();
  });
});

describe('a startup chat request', () => {
  function recording(replies: Reply[], recorder?: LearningRecorder) {
    const adapter = new FakeAdapter(replies);
    const endpoint = { host: 'fireworks' as const, model: DEEPSEEK_FLASH_FIREWORKS };
    const lines: string[] = [];
    const h = harness({
      teaching: () => ({
        endpoint,
        recorder: recorder ?? {
          teacher: 'siteorigin',
          record: (conversationId, record) => lines.push(JSON.stringify({ ...record, conversationId }))
        }
      }),
      open: async (want) => ({ adapter, provider: 'local', model: endpoint.model, localServer: want.localServer!, teacher: endpoint })
    });
    return { ...h, adapter, lines };
  }

  it('never dispatches a teaching call to the personal list or records a fixture directory', async () => {
    for (const seeded of [false, true]) {
      const endpoint = { host: 'fireworks' as const, model: DEEPSEEK_FLASH_FIREWORKS };
      const personal = vi.fn(async () => ({ ok: true as const, content: {} }));
      const adapter = new FakeAdapter([calls('', ['find_projects', { query: 'Example', open: true }]), said('Test response')]);
      const lines: string[] = [];
      const h = harness({
        tools: [{ definition: { name: 'find_projects', description: 'Personal', parameters: {} }, run: personal }],
        teaching: () => ({
          endpoint,
          recorder: { teacher: 'siteorigin', record: (_, record) => lines.push(JSON.stringify(record)) },
          ...(seeded ? { projects: async () => [{ name: 'Example', dir: '/private/demo', openedAt: '2026-12-15T12:00:00.000Z' }] } : {})
        }),
        open: async (want) => ({ adapter, provider: 'local', model: endpoint.model, localServer: want.localServer!, teacher: endpoint })
      });
      const end = await h.ended(await started(h.chat, 'Test fixture'));
      expect(personal).not.toHaveBeenCalled();
      expect(end.type).toBe('answer');
      expect(end.type === 'answer' && end.open?.name).toEqual(seeded ? 'Example' : undefined);
      expect(lines.join('')).not.toContain('/private/demo');
      expect(JSON.stringify(adapter.requests)).not.toContain('/private/demo');
    }
  });
  it('round-trips a real labelled Welcome recording without prompting the teacher with the expected task', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'welcome-review-'));
    try {
      const situation = 'welcome-help';
      const recorder = new LearningRecorder({
        dir,
        automated: true,
        teacher: 'siteorigin',
        labels: { fixture: 'welcome', situation },
        app: { name: 'Studio', version: '0.1.0', commit: 'a1b2c3d4e5' },
        warn: () => {}
      });
      expect(recorder.teachesWelcome).toBe(true);
      const h = recording([said('Test response')], recorder);
      expect((await h.ended(await started(h.chat, 'Test fixture'))).type).toBe('answer');
      await recorder.flush();
      const file = readdirSync(dir).find((name) => name.endsWith('.jsonl'))!;
      const data = exportTeacher([{ file, jsonl: readFileSync(join(dir, file), 'utf8') }]);
      expect(data.routerExamples).toHaveLength(0);
      expect(data.examples).toHaveLength(1);
      expect(data.trajectories).toHaveLength(1);
      expect(h.adapter.requests).toHaveLength(1);
      expect(JSON.stringify(h.adapter.requests)).not.toContain(situation);
      for (const row of [data.examples[0], data.trajectories[0]]) {
        expect(row.meta).toMatchObject({ trainingTask: situation, toolMode: 'welcome' });
        expect(JSON.stringify(row.messages)).not.toContain(situation);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports a plain Welcome answer with task metadata outside all student and teacher messages', async () => {
    const h = recording([said('Test response')]);
    expect(await h.ended(await started(h.chat, 'Test fixture'))).toMatchObject({ type: 'answer', message: { recommendations: [] } });
    const records = h.lines.map((s) => JSON.parse(s));
    const user = records.find((v) => v.type === 'user');
    for (const label of [
      'welcome-off-topic',
      'welcome-editor',
      'welcome-help',
      'theme-clarify',
      'theme-mixed',
      'theme-discovery',
      'unlisted-training-category'
    ]) {
      const jsonl = records.map((v) => JSON.stringify(v === user ? { ...v, trainingTask: label } : v));
      const data = exportTeacher([{ file: 'welcome.jsonl', jsonl }]);
      expect(data.routerExamples).toHaveLength(0);
      expect(data.examples).toHaveLength(1);
      expect(data.trajectories).toHaveLength(1);
      for (const row of [data.examples[0], data.trajectories[0]]) {
        expect(row.meta.trainingTask).toBe(label === 'unlisted-training-category' ? undefined : label);
        expect(row.meta.toolMode).toBe('welcome');
        expect(JSON.stringify(row.messages)).not.toContain(label);
      }
      expect(data.trajectories[0].turns[0].lossWeight).toBe(1);
      expect(JSON.stringify(h.adapter.requests)).not.toContain(label);
    }
  });

  it('retries only the interrupted teacher turn and records a fresh request without replaying the search', async () => {
    const h = recording([
      calls('', ['search_designs', { query: 'business' }]),
      [{ type: 'error', code: 'network', message: 'Lost connection', retryAfterMs: 0 }],
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Here.')
    ]);
    expect(await h.ended(await started(h.chat, 'A business site'))).toMatchObject({
      type: 'answer',
      message: { recommendations: [{ kitId: 'business' }] }
    });
    expect(h.adapter.requests[1]).toEqual(h.adapter.requests[2]);
    const records = h.lines.map((v) => JSON.parse(v));
    for (const type of ['request', 'response']) {
      expect(records.filter((v) => v.type === type).map((v) => [v.requestIndex, v.step, v.attempt])).toEqual([
        [1, 0, 0],
        [2, 1, 0],
        [3, 1, 1],
        [4, 2, 0]
      ]);
    }
    expect(records.filter((v) => v.type === 'tool_result').map((v) => v.call.name)).toEqual(['search_designs', 'recommend_designs']);
    const data = exportTeacher([{ file: 'welcome.jsonl', jsonl: h.lines }]);
    expect(data.examples.map((e) => e.meta.requestIndex)).toEqual([1, 3, 4]);
    expect(data.examples[1].meta.repairReasons).toContain('retry');
    expect(data.trajectories).toHaveLength(1);
  });

  it('bounds teacher retries and never retries a rate limit, exhausted credit, or a partial answer', async () => {
    const unavailable: ModelEvent = { type: 'error', code: 'overloaded', message: 'Overloaded', retryAfterMs: 0 };
    for (const [events, expected] of [
      [[unavailable], 4],
      [[{ ...unavailable, code: 'network', stalled: true }], 2],
      [[{ ...unavailable, code: 'auth' }], 1],
      [[{ ...unavailable, code: 'rate_limit' }], 1],
      [[{ ...unavailable, code: 'quota_exhausted', billing: true }], 1],
      [[{ type: 'text', delta: 'Here' }, unavailable], 1]
    ] as [ModelEvent[], number][]) {
      const h = recording(Array.from({ length: 5 }, () => events));
      expect(await h.ended(await started(h.chat, 'A business site'))).toMatchObject({ type: 'failed' });
      expect(h.adapter.requests).toHaveLength(expected);
    }
  });

  it('can stop a Welcome teacher during the wait without sending or recording another request', async () => {
    const h = recording([[{ type: 'error', code: 'network', message: 'Lost connection', retryAfterMs: 5000 }], said('Too late.')]);
    const id = await started(h.chat, 'A business site');
    await vi.waitFor(() => expect(h.lines.map((v) => JSON.parse(v).type)).toContain('response'));
    expect(h.chat.stop(id)).toBe(true);
    expect(await h.ended(id)).toMatchObject({ type: 'stopped' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.adapter.requests).toHaveLength(1);
    expect(h.lines.map((v) => JSON.parse(v)).filter((v) => v.type === 'request')).toHaveLength(1);
    expect(JSON.parse(h.lines.at(-1)!)).toMatchObject({ type: 'outcome', status: 'cancelled' });
  });

  it('records the Welcome teacher with the hosted search results, grounded picks and no note in the student', async () => {
    const fallback = new FakeAdapter([]);
    const adapter = new FakeAdapter([
      calls('', ['search_designs', { query: 'business' }]),
      calls('', ['read_design', { themeId: BUSINESS.themeId, kitId: BUSINESS.kitId }]),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('Business has a services page.')
    ]);
    const lines: string[] = [];
    const endpoint = { host: 'fireworks' as const, model: DEEPSEEK_FLASH_FIREWORKS };
    const h = harness({
      bundled: { adapter: fallback, state: 'ready' },
      teaching: () => ({
        endpoint,
        recorder: {
          teacher: 'siteorigin',
          teacherNote: 'Private retry note',
          teacherRunbook: true,
          record: (conversationId, record) => lines.push(JSON.stringify({ ...record, conversationId }))
        }
      }),
      open: async (want) => ({ adapter, provider: 'local', model: endpoint.model, localServer: want.localServer!, teacher: endpoint })
    });
    const id = await started(h.chat, 'Find a website for a plumbing company', 'bundled');
    expect(await h.ended(id)).toMatchObject({ type: 'answer', message: { recommendations: [{ kitId: 'business' }] } });
    expect(fallback.requests).toHaveLength(0);
    expect(adapter.requests).toHaveLength(4);
    expect(adapter.requests[0].system).toContain('Private retry note');
    for (const request of adapter.requests) {
      expect(request.system).toContain('<teacher_runbook>');
      expect(request.system).toContain('hasShop indicates sample storefront data');
      expect(request.system.startsWith(THEME_FINDER_PROMPT)).toBe(true);
      expect(request.stableSystem).toBe(THEME_FINDER_PROMPT.length);
      expect(request.tools.map((tool) => tool.name)).toEqual([...STARTUP_DESIGN_TOOLS, 'find_projects']);
      expect(JSON.stringify(request.items)).not.toContain('<teacher_runbook>');
    }
    expect(adapter.requests[1].items).toContainEqual(
      expect.objectContaining({ kind: 'tool_result', name: 'search_designs', content: expect.stringContaining('business') })
    );
    const exported = exportTeacher([{ file: 'welcome.jsonl', jsonl: lines }]);
    expect(exported.report.findings).toEqual([]);
    expect(exported.examples).toHaveLength(4);
    expect(exported.trajectories[0].meta).toMatchObject({
      toolMode: 'welcome',
      teacherMode: 'fast',
      frontierAccess: false,
      frontierLevel: null
    });
    expect(exported.routerExamples).toHaveLength(0);
    expect(JSON.stringify(exported)).not.toContain('Private retry note');
    expect(JSON.stringify(exported)).not.toMatch(/<teacher_runbook>|hasShop indicates sample storefront data/);
    expect(exported.trajectories[0].messages[0].content).toBe(THEME_FINDER_PROMPT);
    expect(exported.trajectories[0].tools.map((t) => t.function.name).sort()).toEqual([...STARTUP_DESIGN_TOOLS, 'find_projects'].sort());
    const detail = adapter.requests[2].items.find((item) => item.kind === 'tool_result' && item.name === 'read_design');
    if (detail?.kind !== 'tool_result') throw new Error('Missing design read');
    const { kit, theme } = JSON.parse(detail.content).design;
    expect(kit.topLevelComponents.home).toContain('media.gallery');
    expect(theme.defaultStyle.swatches).toContain('brand #1f5a4c');
    expect(exported.trajectories[0].messages).toContainEqual(expect.objectContaining({ role: 'tool', content: detail.content }));
    expect(lines.map((l) => JSON.parse(l)).filter((a) => a.type === 'tool_result')).toHaveLength(3);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      type: 'outcome',
      status: 'no-changes',
      result: { recommendations: [{ themeId: 'foundation', kitId: 'business' }] }
    });
  });

  it('will not substitute an unmarked adapter for a Welcome teacher', async () => {
    const adapter = new FakeAdapter([said('Fallback')]);
    const h = harness({
      configured: adapter,
      teaching: () => ({
        endpoint: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS },
        recorder: { teacher: 'siteorigin', record: () => {} }
      })
    });
    expect(await h.ended(await started(h.chat, 'Find a design'))).toMatchObject({ type: 'failed', error: { code: 'unavailable' } });
    expect(adapter.requests).toHaveLength(0);
  });

  it('refuses a teacher launch before opening any model, including the bundled model', async () => {
    const model = new FakeAdapter([]);
    const h = harness({
      bundled: { adapter: model, state: 'ready' },
      configured: model,
      teaching: () => 'Only the editor records teacher runs.'
    });
    for (const choice of [undefined, 'bundled', { provider: 'local', model: 'test' }]) {
      expect(await h.chat.send({ text: 'A blog', model: choice })).toMatchObject({
        ok: false,
        error: { code: 'unavailable', message: 'Only the editor records teacher runs.' }
      });
    }
    expect(h.events).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(model.requests).toEqual([]);
  });

  it('is refused while AI features are off, a project is open, or a run is under way, sending nothing', async () => {
    const adapter = new FakeAdapter([]);
    const off = harness({ configured: adapter, aiOn: async () => false });
    expect(await off.chat.send({ text: 'A blog' })).toMatchObject({ ok: false, error: { code: 'ai-off' } });
    const open = harness({ configured: adapter, projectOpen: () => true });
    expect(await open.chat.send({ text: 'A blog' })).toMatchObject({ ok: false, error: { code: 'project-open' } });
    expect(off.events).toEqual([]);
    expect(open.events).toEqual([]);
    expect(adapter.requests).toEqual([]);
    // Nothing was opened either: no provider was asked anything.
    expect(off.opened).toEqual([]);
    expect(open.opened).toEqual([]);

    const gate = deferred();
    const slow = new FakeAdapter([
      async function* () {
        await gate.promise;
        yield* said('Hi.');
      }
    ]);
    const h = harness({ configured: slow });
    const first = await started(h.chat, 'A blog');
    expect(await h.chat.send({ text: 'A shop' })).toMatchObject({ ok: false, error: { code: 'busy' } });
    gate.resolve();
    expect((await h.ended(first)).type).toBe('answer');
  });

  it('is refused when its message is empty, too long, or names a model it can’t be', async () => {
    const h = harness({ configured: new FakeAdapter([]) });
    expect(await h.chat.send({ text: '   ' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await h.chat.send({ text: 'x'.repeat(4001) })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(h.events).toEqual([]);
    // Sent and kept as it reads, without the space around it.
    const trimmed = await h.chat.send({ text: '  A blog  ' });
    if (!trimmed.ok) throw new Error('refused');
    await h.ended(trimmed.runId);
    expect(h.chat.state().messages[0]).toMatchObject({ role: 'user', text: 'A blog' });
    const longest = await h.chat.send({ text: 'x'.repeat(4000) });
    expect(longest).toMatchObject({ ok: true });
    if (longest.ok) await h.ended(longest.runId);
    h.events.length = 0;
    expect(await h.chat.send({ text: 'A blog', model: { provider: 'openai', model: null } })).toMatchObject({
      ok: false,
      error: { code: 'invalid' }
    });
    expect(h.events).toEqual([]);
  });
});

describe('ending a startup chat run', () => {
  /** A model that says one thing, waits for `gate` (not the signal: it ignores Stop), then answers. */
  const stalling = (gate: Promise<void>) =>
    new FakeAdapter([
      async function* () {
        yield { type: 'text', delta: 'Thinking' } as ModelEvent;
        await gate;
        yield* calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]);
      },
      said('Business.')
    ]);

  it('Stop aborts the model’s signal, ends with one stopped event, and hears nothing of the run after', async () => {
    const gate = deferred();
    const adapter = stalling(gate.promise);
    const h = harness({ configured: adapter });
    const runId = await started(h.chat, 'A blog');
    await vi.waitFor(() => expect(h.ofRun(runId).some((e) => e.type === 'text')).toBe(true));
    expect(h.chat.state().active).toMatchObject({ runId, text: 'Thinking', model: { source: 'openai' } });
    expect(h.chat.stop('run-other')).toBe(false);
    expect(h.chat.stop(runId)).toBe(true);
    expect(adapter.signals[0].aborted).toBe(true);
    const count = h.events.length;
    expect(h.events.at(-1)).toMatchObject({ type: 'stopped', runId, reason: 'user' });
    gate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.events).toHaveLength(count);
    expect(adapter.requests).toHaveLength(1);
    expect(h.chat.state()).toMatchObject({ messages: [], active: null });
    expect(h.chat.stop(runId)).toBe(false);
  });

  it('Reset during a tool leaves nothing of that run in the next one’s events or the conversation', async () => {
    // Run A is waiting on a tool when the conversation is reset, and B starts at once; A's tool then returns, and
    // its model answers as if it had not been stopped.
    const toolGate = deferred<void>();
    let toolSignal: AbortSignal | null = null;
    const slowTool: StartupChatTool = {
      definition: { name: 'slow_look', description: 'Look slowly.', parameters: { type: 'object' } },
      run: async (_args, ctx) => {
        toolSignal = ctx.signal;
        await toolGate.promise;
        return { ok: true, content: { looked: true } };
      }
    };
    const adapter = new FakeAdapter([
      said('Earlier.'),
      calls('', ['recommend_designs', { designs: [STUDIO], fewer: FEWER }], ['slow_look', {}]),
      said('A: Studio.'),
      calls('', ['recommend_designs', { designs: [BUSINESS], fewer: FEWER }]),
      said('B: Business.')
    ]);
    const h = harness({ configured: adapter, tools: [slowTool] });
    // An exchange answered before, which the reset forgets too.
    await h.ended(await started(h.chat, 'Hello'));
    const before = h.chat.state();
    expect(before.messages).toHaveLength(2);
    const a = await started(h.chat, 'A portfolio');
    await vi.waitFor(() => expect(h.chat.state().active?.tools.some((t) => t.name === 'slow_look')).toBe(true));
    const read = h.chat.state();
    const reset = h.chat.reset();
    // A snapshot after every one read before it, so an editor holding an older one takes it.
    expect(reset.sequence).toBeGreaterThan(read.sequence);
    expect(reset).toMatchObject({ messages: [], active: null });
    expect(h.events.at(-1)).toMatchObject({ type: 'state', state: { messages: [], active: null } });
    expect(adapter.signals[1].aborted).toBe(true);
    expect((toolSignal as AbortSignal | null)?.aborted).toBe(true);
    const afterReset = h.ofRun(a).length;

    // Run B takes the next model replies: A's slot is free at once.
    adapter['replies'].splice(0, 1);
    const b = await started(h.chat, 'A business site');
    toolGate.resolve();
    const last = await h.ended(b);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.ofRun(a)).toHaveLength(afterReset);
    expect(h.ofRun(a).some((e) => e.type === 'answer' || e.type === 'stopped' || e.type === 'failed')).toBe(false);
    expect(last.type === 'answer' && last.message.recommendations.map((d) => d.kitId)).toEqual(['business']);
    expect(h.chat.state().messages.map((m) => m.text)).toEqual(['A business site', 'B: Business.']);
  });

  it('a reset or stop while the model is still being opened stops the opening, and the run never starts talking', async () => {
    for (const how of ['reset', 'stop'] as const) {
      const opening = deferred<void>();
      const signals: AbortSignal[] = [];
      const adapter = new FakeAdapter([said('never')]);
      const h = harness({
        open: async (want, signal) => {
          signals.push(signal);
          await opening.promise;
          return { adapter, model: want.model ?? 'm', provider: want.provider };
        }
      });
      const runId = await started(h.chat, 'A blog');
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      if (how === 'reset') h.chat.reset();
      else expect(h.chat.stop(runId)).toBe(true);
      expect(signals[0].aborted).toBe(true);
      opening.resolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(h.ofRun(runId).map((e) => e.type)).toEqual(how === 'reset' ? ['started'] : ['started', 'stopped']);
      expect(adapter.requests).toEqual([]);
    }
  });

  it('withdrawing a local server’s permission stops a run opening a local model, never one opening a cloud model', async () => {
    const opening = deferred<void>();
    const signals: AbortSignal[] = [];
    const adapter = new FakeAdapter([said('Hi.')]);
    const open: StartupModelDeps['open'] = async (want, signal) => {
      signals.push(signal);
      await opening.promise;
      return { adapter, model: want.model ?? 'm', provider: want.provider };
    };
    const cloud = harness({ open });
    const cloudRun = await started(cloud.chat, 'A blog', { provider: 'openai', model: 'gpt-6.2-sol' });
    const local = harness({ open });
    await started(local.chat, 'A blog', { provider: 'local', model: 'qwen', localServer: null });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(cloud.chat.stopLocal()).toBe(false);
    expect(local.chat.stopLocal()).toBe(true);
    expect(signals[1].aborted).toBe(true);
    expect(signals[0].aborted).toBe(false);
    opening.resolve();
    expect((await cloud.ended(cloudRun)).type).toBe('answer');
  });

  it('ends a run before its signal’s listeners hear of it, so a reset one of them makes comes after', async () => {
    const gate = deferred();
    const listening: StartupChatTool = {
      definition: { name: 'listen', description: 'Wait.', parameters: { type: 'object' } },
      run: async (_args, ctx) => {
        ctx.signal.addEventListener('abort', () => h.chat.reset());
        await gate.promise;
        return { ok: true, content: {} };
      }
    };
    const h = harness({ configured: new FakeAdapter([calls('', ['listen', {}])]), tools: [listening] });
    const runId = await started(h.chat, 'A blog');
    await vi.waitFor(() => expect(h.chat.state().active?.tools).toHaveLength(1));
    h.chat.stop(runId);
    const types = h.events.slice(-2).map((e) => e.type);
    expect(types).toEqual(['stopped', 'state']);
    const stopped = h.events.at(-2) as Extract<StartupChatEvent, { type: 'stopped' }>;
    const state = h.events.at(-1) as Extract<StartupChatEvent, { type: 'state' }>;
    expect(state.state.sequence).toBeGreaterThan(stopped.sequence);
    gate.resolve();
  });

  it('a project opening or AI features turning off ends the run, with why', async () => {
    for (const reason of ['project-open', 'ai-off'] as const) {
      const gate = deferred();
      const adapter = stalling(gate.promise);
      const h = harness({ configured: adapter });
      const runId = await started(h.chat, 'A blog');
      await vi.waitFor(() => expect(h.ofRun(runId).some((e) => e.type === 'text')).toBe(true));
      expect(h.chat.stop(undefined, reason)).toBe(true);
      expect(adapter.signals[0].aborted).toBe(true);
      expect(h.events.at(-1)).toMatchObject({ type: 'stopped', runId, reason });
      gate.resolve();
    }
  });

  it('a request stopped while AI features are being checked is refused, never started, saying why', async () => {
    for (const [reason, code] of [
      ['ai-off', 'ai-off'],
      ['project-open', 'project-open'],
      ['user', 'stopped']
    ] as const) {
      const check = deferred<boolean>();
      const h = harness({ configured: new FakeAdapter([said('never')]), aiOn: () => check.promise });
      const sent = h.chat.send({ text: 'A blog' });
      expect(h.chat.state().active).toBeNull();
      // A second message while the first is still being admitted is refused as busy.
      expect(await h.chat.send({ text: 'Another' })).toMatchObject({ ok: false, error: { code: 'busy' } });
      expect(h.chat.stop(undefined, reason)).toBe(true);
      check.resolve(true);
      expect(await sent).toMatchObject({ ok: false, error: { code } });
      expect(h.events).toEqual([]);
      expect(h.opened).toEqual([]);
      expect(await h.chat.send({ text: 'A blog' })).toMatchObject({ ok: true });
    }
  });

  it('stopLocal ends only a run that goes, or may go, to a local server', async () => {
    const gate = deferred();
    const h = harness({ configured: stalling(gate.promise) });
    const runId = await started(h.chat, 'A blog');
    await vi.waitFor(() => expect(h.ofRun(runId).some((e) => e.type === 'text')).toBe(true));
    expect(h.chat.stopLocal()).toBe(false);
    const local = harness({ configured: stalling(gate.promise) });
    const localRun = await started(local.chat, 'A blog', { provider: 'local', model: 'qwen', localServer: null });
    await vi.waitFor(() => expect(local.ofRun(localRun).some((e) => e.type === 'text')).toBe(true));
    expect(local.chat.stopLocal()).toBe(true);
    expect(local.events.at(-1)).toMatchObject({ type: 'stopped', reason: 'settings' });
    gate.resolve();
  });

  it('a run on the bundled model fails when that model stops or is replaced, and its late reply is never heard', async () => {
    const gate = deferred();
    const adapter = stalling(gate.promise);
    const h = harness({ bundled: { adapter, state: 'ready' } });
    const runId = await started(h.chat, 'A blog');
    await vi.waitFor(() => expect(h.ofRun(runId).some((e) => e.type === 'text')).toBe(true));
    h.runtime!.set('warming');
    expect(adapter.signals[0].aborted).toBe(true);
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', runId, error: { code: 'unavailable' } });
    const count = h.events.length;
    gate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.events).toHaveLength(count);
    expect(h.chat.state().messages).toEqual([]);

    // Replaced by another runtime that is ready at once: still not the model the run asked.
    const next = deferred();
    const first = stalling(next.promise);
    const r = harness({ bundled: { adapter: first, state: 'ready' } });
    const replaced = await started(r.chat, 'A blog');
    await vi.waitFor(() => expect(r.ofRun(replaced).some((e) => e.type === 'text')).toBe(true));
    r.bundled.attach(fakeRuntime(new FakeAdapter([said('Hi.')]), 'ready'));
    expect(first.signals[0].aborted).toBe(true);
    expect(r.events.at(-1)).toMatchObject({ type: 'failed', runId: replaced, error: { code: 'unavailable' } });
    next.resolve();
  });
});

describe('the startup chat’s IPC contract', () => {
  it('takes a message with an optional model choice, and refuses anything else before its handler runs', () => {
    expect(checkIpcArgs('ai:startupChatSend', [{ text: 'A blog' }])).toHaveLength(1);
    for (const model of [
      'bundled',
      'automatic',
      { provider: 'openai', model: 'gpt-6.2-sol' },
      { provider: 'local', model: null, auto: true }
    ])
      expect(checkIpcArgs('ai:startupChatSend', [{ text: 'A blog', model }])).toHaveLength(1);
    expect(checkIpcArgs('ai:startupChatSend', [{ text: 'A blog', shareHistory: 'run-1' }])).toEqual([
      { text: 'A blog', shareHistory: 'run-1' }
    ]);
    for (const model of [
      'automatic',
      { provider: 'openai', model: 'gpt-6.2-sol' },
      { provider: 'anthropic', model: 'claude-sonnet-5-5' },
      { provider: 'local', model: 'qwen', localServer: 'http://10.0.0.5:8080/v1' }
    ])
      expect(checkIpcArgs('ai:startupChatSend', [{ text: 'A blog', model, shareHistory: 'run-1' }])).toEqual([
        { text: 'A blog', model, shareHistory: 'run-1' }
      ]);
    for (const bad of [
      [],
      ['A blog'],
      [{ text: 42 }],
      [{ text: 'A blog', model: 'frontier' }],
      [{ text: 'A blog', model: { provider: 'x' } }],
      [{ text: 'A blog', shareHistory: true }],
      [{ text: 'A blog', shareHistory: null }],
      [{ text: 'A blog', shareHistory: 1 }]
    ])
      expect(() => checkIpcArgs('ai:startupChatSend', bad)).toThrow(IpcPayloadError);
    expect(checkIpcArgs('ai:startupChatStop', [])).toEqual([]);
    expect(checkIpcArgs('ai:startupChatStop', ['run-1'])).toEqual(['run-1']);
    expect(() => checkIpcArgs('ai:startupChatStop', [1])).toThrow(IpcPayloadError);
    expect(checkIpcArgs('ai:startupChatReset', [])).toEqual([]);
    expect(checkIpcArgs('ai:startupChatState', [])).toEqual([]);
  });

  it('lets the editor hear its events, and main answers each request and ends its run when a project opens or AI turns off', () => {
    const preload = readFileSync('src/preload/index.ts', 'utf8');
    expect(preload).toMatch(/ALLOWED_EVENTS = new Set\(\[[^\]]*'ai:startupChat'/);
    const main = mainSource();
    for (const channel of ['ai:startupChatSend', 'ai:startupChatStop', 'ai:startupChatReset', 'ai:startupChatState'])
      expect(main).toContain(`handle('${channel}'`);
    expect(main).toContain("controller.send('ai:startupChat', event)");
    // A local model is opened only on the server it names, checked on the reading of Settings it is opened from.
    expect(main).toContain('open: (want, signal) => orchestratorDeps.adapter(signal, want, true)');
    const local = main.slice(main.indexOf('const saved = await localEndpoint(s);'), main.indexOf('const opened = await openLocalAdapter('));
    expect(local).toMatch(
      /if \(pinned && want\?\.provider === 'local' && localServerKey\(saved\.baseURL\) !== \(want\.localServer \?\? null\)\)\s+return \{ error: STARTUP_MODEL_MOVED/
    );
    expect(main).toContain("startupChat.stop(undefined, 'project-open')");
    expect(main).toContain("startupChat.stop(undefined, 'ai-off')");
    // Nobody is left to stop a run once the editor crashes, navigates or closes, nor at a test's deadline.
    for (const event of ['render-process-gone', 'did-navigate']) {
      const handlers = main.split(`self.webContents.on('${event}'`).slice(1);
      expect(handlers.some((h) => h.slice(0, h.indexOf('\n  });')).includes('startupChat.stop()'))).toBe(true);
    }
    for (const hook of ["self.on('closed'", 'aiJournal?.onSpent(']) {
      const at = main.indexOf(hook);
      expect(at).toBeGreaterThan(-1);
      expect(main.slice(at, main.indexOf('\n  });', at))).toContain('startupChat.stop()');
    }
  });
});
