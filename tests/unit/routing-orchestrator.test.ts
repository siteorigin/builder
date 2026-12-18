/**
 * Automatic routing through the real orchestrator and session (#3866): a routed request goes to the tier routing chose,
 * with that tier's prompt; a lower tier's failing attempt is rolled back before the frontier model is sent anything,
 * and the frontier model takes the same request, with the full prompt, as one turn and one History step. A chat that
 * names its own model, or a Settings choice of no frontier model, never escalates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage } from '@shared/api';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { LIMITS, Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import type { RouteOptions } from '@agent/routing';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { Recipient } from '@shared/turn-model';
import { ProjectSession } from '../../src/main/project/session';
import { LearningRecorder } from '../../src/main/learning';
import type { ChatRecorder } from '@agent/learning';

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

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const HOSTED: Recipient = { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id };
const FRONTIER: Recipient = { provider: 'openai', model: 'gpt-6.2-sol' };
/** What the composer sends for a chat that routes automatically. */
const ROUTED: Recipient = { ...HOSTED, routed: true };

/** The home page's hero, and an edit of its heading. */
const hero = (s: ProjectState) =>
  Object.values(s.pages[s.site.homePageId].nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string'
  )!;
const setHeading = (s: ProjectState, value: unknown) => ({
  type: 'instance.setProp' as const,
  owner: { kind: 'page' as const, id: s.site.homePageId },
  nodeId: hero(s).id,
  prop: 'heading',
  value
});

async function setup(
  lower: (env: { session: ProjectSession; offer: RouteOptions }) => Turn[],
  frontier: (env: { session: ProjectSession }) => Turn[],
  opts: {
    options?: Partial<RouteOptions>;
    frontierFails?: boolean;
    routesFail?: boolean;
    onOpen?: (want: Recipient | null | undefined, offer: RouteOptions) => void;
    onRoutes?: (call: number, orch: Orchestrator) => void;
    learning?: ChatRecorder;
    offline?: () => boolean;
  } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-routing-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  /** The tiers the main process offers, as Settings say now: a test may change them while a request runs. */
  const offer: RouteOptions = { local: null, hosted: HOSTED, frontier: FRONTIER, ...opts.options };
  const env = { session, offer };
  // The free tier is fine-tuned: the short system message and brief tool descriptions. The frontier model is general.
  const hosted = new FakeAdapter(lower(env), { prompt: 'minimal', toolSelection: 'progressive', contextWindowTokens: 65536 });
  const top = new FakeAdapter(frontier(env));
  const opened: Array<Recipient | null | undefined> = [];
  /** What the session held when the frontier model was first asked: the rollback must come before it. */
  let headingAtFrontier: unknown;
  let historyAtFrontier = -1;
  const firstFrontier = top.streamTurn.bind(top);
  top.streamTurn = (req, signal) => {
    if (historyAtFrontier < 0) {
      headingAtFrontier = hero(session.state).props.heading;
      historyAtFrontier = session.historyInfo().entries.length;
    }
    return firstFrontier(req, signal);
  };
  const events: AiEvent[] = [];
  let markIdle!: () => void;
  const settled = new Promise<void>((resolve) => {
    markIdle = resolve;
  });
  let routeCalls = 0;
  const orch: Orchestrator = new Orchestrator({
    session: () => session,
    adapter: async (_signal, want) => {
      opened.push(want);
      opts.onOpen?.(want, offer);
      if (!want || want.provider === 'siteorigin') return { adapter: hosted, model: SITEORIGIN_AI_MODEL.id, provider: 'siteorigin' };
      if (want.provider === 'openai')
        return opts.frontierFails
          ? { error: 'Add your OpenAI API key in Settings to use the assistant.', repair: 'key' }
          : { adapter: top, model: 'gpt-6.2-sol', provider: 'openai' };
      return { error: 'not offered' };
    },
    routes: async () => {
      opts.onRoutes?.(++routeCalls, orch);
      if (opts.routesFail) throw new Error('The settings file could not be read.');
      return { ...offer };
    },
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (busy) => {
      if (!busy) markIdle();
    },
    codeEnabled: async () => true,
    ...(opts.offline ? { offline: opts.offline } : {}),
    ...(opts.learning ? { learning: () => opts.learning! } : {})
  });
  const run = async (text: string, extra: Partial<ChatContext> = {}, recipient: Recipient = ROUTED) => {
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      scope: 'page',
      ...extra
    };
    const r = await orch.send(text, ctx, undefined, recipient);
    expect(r.ok).toBe(true);
    await settled;
    expect(orch.busy).toBe(false);
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    return { runId: r.runId!, msg, result: msg?.result, turn: msg?.model };
  };
  const original = hero(session.state).props.heading;
  return {
    session,
    hosted,
    top,
    opened,
    orch,
    run,
    settled,
    events,
    original,
    atFrontier: () => ({ heading: headingAtFrontier, history: historyAtFrontier })
  };
}

/** A lower-tier attempt that lands an edit, then sends the same broken change twice, which ends a run. */
const landsThenFails = ({ session }: { session: ProjectSession }): Turn[] => {
  const broken = () =>
    call('c2', 'apply_operations', { expectedRevision: session.revision, operations: [setHeading(session.state, { not: 'text' })] });
  return [
    () =>
      call('c1', 'apply_operations', {
        expectedRevision: session.revision,
        operations: [setHeading(session.state, 'From the small model')]
      }),
    broken,
    broken
  ];
};

describe('automatic routing through the orchestrator (#3866)', () => {
  it('keeps a lower tier’s work when Stop and keep comes while the frontier model is got ready (#6943)', async () => {
    const env: Awaited<ReturnType<typeof setup>> = await setup(landsThenFails, () => [() => finish('Never asked.')], {
      onOpen: (want) => {
        if (want?.provider === 'openai') void env.orch.stopRun(env.events.find((e) => e.kind === 'status')!.runId, 'keep');
      }
    });
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(env.opened).toEqual([HOSTED, FRONTIER]);
    expect(env.top.requests).toEqual([]);
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(hero(env.session.state).props.heading).toBe('From the small model');
    expect(turn?.escalatedFrom).toBeUndefined();
  });

  it('keeps it too when Stop and keep comes before the hand-off has begun to undo it (#6943)', async () => {
    const env = await setup(landsThenFails, () => [() => finish('Never asked.')]);
    const abort = env.session.abortRun.bind(env.session);
    let asked = 0;
    env.session.abortRun = (...args: Parameters<typeof abort>) => {
      // It waits its turn among the project's changes as the author presses.
      asked++;
      const r = abort(...args);
      void env.orch.stopRun(env.events.find((e) => e.kind === 'status')!.runId, 'keep');
      return r;
    };
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(asked).toBe(1);
    expect(env.top.requests).toEqual([]);
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(hero(env.session.state).props.heading).toBe('From the small model');
    expect(turn?.escalatedFrom).toBeUndefined();
  });

  it('rolls a lower tier’s failing attempt back, then runs the same request on the frontier model as one turn', async () => {
    const env = await setup(landsThenFails, ({ session }) => [
      // The frontier model numbers its call as the smaller one did: it must still be applied, not answered from the
      // session's record of the change that was rolled back.
      () =>
        call('c1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [setHeading(session.state, 'From the frontier')]
        }),
      () => finish('Rewrote the heading.')
    ]);
    const before = env.session.historyInfo().entries.length;
    const { result, turn, msg, runId } = await env.run('Rewrite the hero heading');

    // The lower tier went first, then the frontier model, opened before anything was undone.
    expect(env.opened).toEqual([HOSTED, FRONTIER]);
    // Its edit was undone before the frontier model was asked anything, and left no History step.
    expect(env.atFrontier()).toEqual({ heading: env.original, history: before });
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    expect(hero(env.session.state).props.heading).toBe('From the frontier');
    // One step for the turn, and Undo takes the project back to where it was before the request.
    expect(env.session.historyInfo().entries.length).toBe(before + 1);
    expect(turn).toMatchObject({
      provider: 'openai',
      id: 'gpt-6.2-sol',
      tier: 'frontier',
      escalatedFrom: { provider: 'siteorigin', tier: 'hosted', reason: 'validation' }
    });
    expect(turn?.unanswered).toBeUndefined();
    expect(msg.activities?.[0]?.label).toMatch(
      /^.+ \(SiteOrigin AI\) could not finish: its changes failed their checks\. Its changes were undone, and the request went to GPT-6\.2 Sol \(OpenAI\)\.$/
    );
    expect((await env.orch.undoTurn(runId)).ok).toBe(true);
    expect(hero(env.session.state).props.heading).toBe(env.original);
    // The frontier model is told, in the app's words, what stopped the smaller one; the smaller one was told nothing.
    const said = (req: CanonicalModelRequest) =>
      req.items
        .filter((i) => i.kind === 'user')
        .map((i) => (i as { text: string }).text)
        .join('\n');
    expect(said(env.top.requests[0])).toMatch(
      /A smaller model tried this request first and could not finish: its changes failed their checks\. Its changes were undone, so the project is as it was before the request\. What failed \(it may name things only those changes had\): \S/
    );
    expect(said(env.hosted.requests[0])).not.toMatch(/smaller model/);
  });

  it('switches from the lean fine-tuned prompt to the full frontier prompt, with the same conversation', async () => {
    const env = await setup(landsThenFails, () => [() => finish('Nothing needed changing.')]);
    await env.run('Rewrite the hero heading');
    const lean = env.hosted.requests[0];
    const full = env.top.requests[0];
    // The fine-tuned tier's system message is the short one, the frontier model's the whole prompt.
    expect(full.system.length).toBeGreaterThan(lean.system.length * 2);
    // The same tools by name: brief for the fine-tuned model, the whole descriptions for the frontier one.
    const shared = lean.tools.map((t) => t.name).filter((n) => full.tools.some((t) => t.name === n));
    const described = (req: CanonicalModelRequest) =>
      shared.reduce((n, name) => n + req.tools.find((t) => t.name === name)!.description.length, 0);
    expect(shared.length).toBeGreaterThan(0);
    expect(described(full)).toBeGreaterThan(described(lean));
    // The frontier model gets the author's request, and nothing of the smaller model's calls or results.
    const userText = (req: CanonicalModelRequest) => req.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);
    expect(userText(full).some((t) => t.includes('Rewrite the hero heading'))).toBe(true);
    expect(full.items.some((i) => i.kind === 'tool_result' || (i.kind === 'assistant' && i.toolCalls.length))).toBe(false);
  });

  it('sends whole-site work to the frontier model first, and keeps a bounded edit on the free tier', async () => {
    const site = await setup(
      () => [],
      () => [() => finish('Done.')]
    );
    expect((await site.run('Tidy up every page', { scope: 'site' })).turn).toMatchObject({ provider: 'openai', tier: 'frontier' });
    expect(site.opened).toEqual([FRONTIER]);
    const page = await setup(
      () => [() => finish('Done.')],
      () => []
    );
    const { turn } = await page.run('Tidy up this page');
    expect(turn).toMatchObject({ provider: 'siteorigin', tier: 'hosted' });
    expect(turn?.escalatedFrom).toBeUndefined();
    expect(page.opened).toEqual([HOSTED]);
    // Routing reads what the editor sent, never the words: whole-site work in another language goes to the frontier too.
    const other = await setup(
      () => [],
      () => [() => finish('Hecho.')]
    );
    expect((await other.run('Ordena todas las páginas del sitio', { scope: 'site' })).turn).toMatchObject({ tier: 'frontier' });
  });

  it('keeps a lower tier’s failure as it was when no frontier model is chosen for routing', async () => {
    const env = await setup(landsThenFails, () => [], { options: { frontier: null } });
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(env.opened).toEqual([HOSTED]);
    expect(result).toMatchObject({ status: 'failed' });
    expect(result?.summary).toMatch(/The project was restored to how it was before this request\./);
    expect(turn).toMatchObject({ provider: 'siteorigin', tier: 'hosted' });
    expect(env.top.requests).toHaveLength(0);
  });

  it('never calls a frontier model Settings stopped offering while the lower tier worked', async () => {
    // The author sets Frontier model to None while the free tier is still at work.
    const env = await setup(
      ({ session, offer }) => {
        const turns = landsThenFails({ session });
        const first = turns[0];
        turns[0] = (req) => ((offer.frontier = null), first(req));
        return turns;
      },
      () => []
    );
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(env.opened).toEqual([HOSTED]);
    expect(env.top.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed' });
    expect(turn).toMatchObject({ provider: 'siteorigin', tier: 'hosted' });
  });

  it('never calls a frontier model whose model Settings changed while the lower tier worked', async () => {
    const env = await setup(
      ({ session, offer }) => {
        const turns = landsThenFails({ session });
        const first = turns[0];
        turns[0] = (req) => ((offer.frontier = { provider: 'openai', model: 'gpt-6.2-astra' }), first(req));
        return turns;
      },
      () => []
    );
    await env.run('Rewrite the hero heading');
    expect(env.opened).toEqual([HOSTED]);
    expect(env.top.requests).toHaveLength(0);
  });

  it('never sends whole-site work to a frontier model turned off after it was routed there', async () => {
    // The author sets Frontier model to None as the frontier model is being opened.
    const env = await setup(
      () => [],
      () => [() => finish('Done.')],
      { onOpen: (want, offer) => want?.provider === 'openai' && (offer.frontier = null) }
    );
    const { result } = await env.run('Tidy up every page', { scope: 'site' });
    expect(env.top.requests).toHaveLength(0);
    expect(result).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/^Automatic routing no longer offers GPT-6\.2 Sol \(OpenAI\), so the request was not sent to it\./)
    });
    // The project is given back.
    expect(await env.session.beginRun('run_after')).toBeNull();
    await env.session.abortRun();
  });

  it('never sends the frontier model a request stopped while the frontier was checked again', async () => {
    // Whole-site work goes straight to the frontier: the second look at the tiers is the one as its request goes out.
    const env = await setup(
      () => [],
      () => [() => finish('Done.')],
      { onRoutes: (call, orch) => call === 2 && orch.stop() }
    );
    const { result } = await env.run('Tidy up every page', { scope: 'site' });
    expect(env.top.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'cancelled', summary: 'Stopped.' });
    expect(await env.session.beginRun('run_after')).toBeNull();
    await env.session.abortRun();
  });

  it('sends a routed request to the free tier the composer showed when the tiers cannot be read', async () => {
    const env = await setup(
      () => [() => finish('Done.')],
      () => [],
      { routesFail: true }
    );
    const { turn } = await env.run('Rewrite the hero heading');
    // Never to whatever model Settings name for chats that do not route.
    expect(env.opened).toEqual([HOSTED]);
    expect(turn).toMatchObject({ provider: 'siteorigin' });
  });

  it('sends nothing, and never to the free tier, while offline with no model on this computer (#5178)', async () => {
    const env = await setup(
      () => [() => finish('Done.')],
      () => [],
      { options: { local: null, hosted: null, frontier: null, offline: true } }
    );
    const r = await env.orch.send(
      'Combine the two designs',
      {
        pageId: env.session.state.site.homePageId,
        pageTitle: 'Home',
        selection: null,
        selectionLabel: null,
        viewport: 1280,
        scope: 'page'
      },
      undefined,
      ROUTED
    );
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('offline') });
    expect(env.opened).toEqual([]);
    expect(env.hosted.requests).toHaveLength(0);
    expect(env.orch.busy).toBe(false);
    // Nothing of it was kept in the conversation: it is sent again whole.
    expect(env.orch.conversation?.messages ?? []).toEqual([]);
  });

  it('asks no model over the network once the computer goes offline mid-request, and refuses a message steered then (#5178)', async () => {
    let offline = false;
    const held: { orch?: Orchestrator; steered?: unknown } = {};
    const env = await setup(
      ({ session, offer }) => [
        () => {
          // The connection drops while the free tier answers its first step: main stops offering the cloud tiers.
          offline = true;
          Object.assign(offer, { hosted: null, frontier: null, offline: true });
          held.steered = held.orch!.steer(held.orch!.runId!, 'Make it shorter');
          return call('c1', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [setHeading(session.state, 'Written before the drop')]
          });
        },
        () => finish('Done.')
      ],
      () => [() => finish('Done.')],
      { offline: () => offline }
    );
    held.orch = env.orch;
    const { result, msg } = await env.run('Rewrite the hero heading');
    expect(held.steered).toMatchObject({ ok: false, message: expect.stringContaining('offline') });
    // Its next step, and any retry, never went: neither to the free tier nor on to the frontier model.
    expect(env.hosted.requests).toHaveLength(1);
    expect(env.top.requests).toHaveLength(0);
    expect(result?.status).toBe('failed');
    expect(JSON.stringify({ result, text: msg.text })).toContain('offline');
  });

  it('never asks a model over the network again for a retry once the computer is offline (#5178)', async () => {
    let offline = false;
    const env = await setup(
      () => [
        () => {
          // The connection drops: the free tier's reply never comes, and the retry would go out offline.
          offline = true;
          return [{ type: 'error', code: 'network', message: 'The connection was reset.' }];
        },
        () => finish('Done.')
      ],
      () => [() => finish('Done.')],
      { offline: () => offline, options: { frontier: null } }
    );
    const { result } = await env.run('Rewrite the hero heading');
    expect(env.hosted.requests).toHaveLength(1);
    expect(result?.status).toBe('failed');
    expect(JSON.stringify(result)).toContain('offline');
  });

  it('says a frontier request whose tier went with the connection is offline, to send again as it was (#5178)', async () => {
    let offline = false;
    const held: { offer?: RouteOptions } = {};
    const env = await setup(
      ({ offer }) => ((held.offer = offer), []),
      () => [() => finish('Done.')],
      {
        // The connection drops once the request is admitted, before the frontier model is asked: main offers the
        // cloud tiers no more.
        onRoutes: (n) => {
          if (n < 2) return;
          offline = true;
          Object.assign(held.offer!, { hosted: null, frontier: null, offline: true });
        },
        offline: () => offline
      }
    );
    const { result } = await env.run('Redesign the whole site', { scope: 'site' });
    expect(env.top.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', resend: true });
    expect(result?.summary).toContain('offline');
  });

  it('never admits a request bound to a model over the network while offline, routed or chosen (#5178)', async () => {
    const env = await setup(
      () => [() => finish('Done.')],
      () => [],
      { offline: () => true }
    );
    const ctx = {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      scope: 'page' as const
    };
    // A chat that names its own model over the network.
    expect(await env.orch.send('Rewrite the hero heading', ctx, undefined, HOSTED)).toMatchObject({
      ok: false,
      message: expect.stringContaining('offline')
    });
    expect(env.opened).toEqual([]);
    expect(env.orch.conversation?.messages ?? []).toEqual([]);
    // A model on a server of the author's own may still answer: it is sent, wherever that server is.
    const lan = { provider: 'local' as const, model: 'builder-2b', localServer: 'http://10.0.0.5:8080/v1' };
    expect(await env.orch.send('Rewrite the hero heading', ctx, undefined, lan)).toMatchObject({ ok: true });
    await env.settled;
  });

  it('hands on a lower tier whose replies the app cannot use, however it is corrected', async () => {
    const unusable = (): ModelEvent[] => [
      {
        type: 'error',
        code: 'invalid_request',
        message: 'The local model did not return a usable action (no JSON). Try again, or choose another model.',
        malformed: true
      }
    ];
    const env = await setup(
      () => [unusable],
      () => [() => finish('Done.')]
    );
    const { turn } = await env.run('Rewrite the hero heading');
    expect(turn).toMatchObject({ tier: 'frontier', escalatedFrom: { tier: 'hosted', reason: 'malformed' } });
  });

  it('gives the project back when the frontier attempt ends before its work', async () => {
    // The frontier adapter answers for another model than routing named, so the handed-off attempt sends nothing.
    const env = await setup(landsThenFails, () => [], { options: { frontier: { provider: 'openai', model: 'gpt-other' } } });
    const { result } = await env.run('Rewrite the hero heading');
    expect(result).toMatchObject({ status: 'failed', summary: expect.stringMatching(/^Nothing was sent\./) });
    expect(env.top.requests).toHaveLength(0);
    expect(hero(env.session.state).props.heading).toBe(env.original);
    // The checkpoint the rollback took for it is released: the next request can take the project.
    expect(await env.session.beginRun('run_after')).toBeNull();
    await env.session.abortRun();
  });

  it('never routes or escalates a chat that names its own model', async () => {
    const env = await setup(landsThenFails, () => []);
    const { result, turn } = await env.run('Rewrite the hero heading', {}, HOSTED);
    expect(env.opened).toEqual([HOSTED]);
    expect(result).toMatchObject({ status: 'failed' });
    expect(turn?.tier).toBeUndefined();
    expect(env.top.requests).toHaveLength(0);
  });

  it('ends on the lower tier, its work undone as before, when the frontier model cannot be opened', async () => {
    const env = await setup(landsThenFails, () => [], { frontierFails: true });
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(env.opened).toEqual([HOSTED, FRONTIER]);
    expect(result).toMatchObject({ status: 'failed' });
    expect(hero(env.session.state).props.heading).toBe(env.original);
    expect(turn).toMatchObject({ provider: 'siteorigin', tier: 'hosted' });
  });

  it('hands a lower tier that runs out of steps on, rather than keeping part of its work', async () => {
    // Every step a valid edit, past the step limit: unrouted, the work so far would be kept as a partial result.
    const many = ({ session }: { session: ProjectSession }): Turn[] =>
      Array.from(
        { length: LIMITS.modelTurns + 1 },
        (_, i) => () =>
          call(`c${i}`, 'apply_operations', { expectedRevision: session.revision, operations: [setHeading(session.state, `Step ${i}`)] })
      );
    const env = await setup(many, () => [() => finish('Nothing else to do.')]);
    const before = env.session.historyInfo().entries.length;
    const { result, turn } = await env.run('Rewrite the hero heading');
    expect(env.hosted.requests).toHaveLength(LIMITS.modelTurns);
    expect(env.atFrontier()).toEqual({ heading: env.original, history: before });
    expect(turn).toMatchObject({ tier: 'frontier', escalatedFrom: { tier: 'hosted', reason: 'stalled' } });
    expect(result?.status).toBe('no-changes');
    expect(hero(env.session.state).props.heading).toBe(env.original);
  }, 60_000);

  it('hands a teacher run on to the frontier model as an ordinary attempt, never a teacher of the tier that failed (#4919)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-routing-teacher-'));
    dirs.push(dir);
    const learning = new LearningRecorder({
      dir,
      labels: {},
      app: { name: 'Test', version: '0', commit: null },
      warn: () => undefined,
      teacher: 'siteorigin'
    });
    const busy = (): ModelEvent[] => [{ type: 'error', code: 'quota_exhausted', message: 'Your free SiteOrigin AI allowance is used up.' }];
    const env = await setup(
      () => [busy],
      () => [() => finish('Done.')],
      { learning }
    );
    const { turn } = await env.run('Rewrite the hero heading');
    expect(turn).toMatchObject({ tier: 'frontier', escalatedFrom: { tier: 'hosted', reason: 'unavailable' } });
    await learning.flush();
    const requests = readdirSync(dir)
      .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean))
      .map((l) => JSON.parse(l))
      .filter((r) => r.type === 'request');
    expect(requests.map((r) => r.provider)).toEqual(['siteorigin', 'openai']);
    // Its request is the frontier model's own: the whole prompt, the earlier attempt named, and no student beside it.
    for (const r of requests) {
      expect(r).not.toHaveProperty('teacher');
      expect(r).not.toHaveProperty('student');
    }
    expect(env.top.requests[0].system).not.toMatch(/^You are SiteOrigin Studio's assistant\. The user's message ends/);
    expect(JSON.stringify(env.top.requests[0].items)).toContain('earlierAttempt');
  });

  it('hands on a free tier whose service cannot take the request, after its own retries', async () => {
    const busy = (): ModelEvent[] => [{ type: 'error', code: 'quota_exhausted', message: 'Your free SiteOrigin AI allowance is used up.' }];
    const env = await setup(
      () => [busy],
      () => [() => finish('Done.')]
    );
    const { turn, result } = await env.run('Rewrite the hero heading');
    expect(turn).toMatchObject({ tier: 'frontier', escalatedFrom: { tier: 'hosted', reason: 'unavailable' } });
    expect(result?.status).toBe('no-changes');
  });

  it('never hands on a request whose model asked the author something', async () => {
    const env = await setup(
      ({ session }) => [
        () => call('q1', 'request_clarification', { question: 'Which heading?', choices: ['One', 'Two'] }),
        ...landsThenFails({ session }).slice(1)
      ],
      () => []
    );
    const ctx: ChatContext = {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      scope: 'page'
    };
    expect((await env.orch.send('Rewrite the hero heading', ctx, undefined, ROUTED)).ok).toBe(true);
    await expect
      .poll(() => env.events.some((e) => e.kind === 'message' && !!e.message?.questions?.length), { timeout: 10_000, interval: 5 })
      .toBe(true);
    const asked = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.questions?.length)!.message!;
    expect(env.orch.answer(env.orch.runId!, asked.questions![0].id!, 'One')).toBe(true);
    await env.settled;
    expect(env.orch.busy).toBe(false);
    expect(env.opened).toEqual([HOSTED]);
    expect(env.top.requests).toHaveLength(0);
  });
});

describe('the checkpoint a handoff takes (#3866)', () => {
  it('is taken in the same step as the rollback, so nothing else takes the project between two attempts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-routing-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const original = hero(s.state).props.heading;
    expect(await s.beginRun('run_1')).toBeNull();
    await s.apply(
      { operations: [setHeading(s.state, 'From the small model')] },
      { label: 'AI', source: 'ai', runId: 'run_1', history: false }
    );
    expect(await s.abortRun('run_1')).toEqual({ restored: true, restarted: true });
    expect(hero(s.state).props.heading).toBe(original);
    // The project is held for the next attempt: no other request starts.
    expect(await s.beginRun('run_2')).toBe('Another AI request is already running.');
    // Given back, it is free again, and nothing more was undone.
    expect(await s.abortRun()).toEqual({ restored: true });
    expect(await s.beginRun('run_2')).toBeNull();
    expect(await s.abortRun()).toEqual({ restored: true });
  });
});
