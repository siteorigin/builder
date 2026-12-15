/**
 * Steering a running request (#4540): a message the author sends into it is heard at the model's next step, with the
 * work already done kept, is never taken once the run has started to end, and is replayed in its place afterwards.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { LIMITS } from '@agent/orchestrator-shared';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import type { InstanceNode, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { summarizeEarlier, summaryText } from '@shared/earlier-summary';
import { createWebPageHost } from '../../src/main/web-page/host';
import { inProcessParser } from './web-page-parser';

/** A step's reply: its events, and anything to do between two of them (Stop pressed while it streams). */
type Turn = (req: CanonicalModelRequest) => Array<ModelEvent | (() => void)> | Promise<Array<ModelEvent | (() => void)>>;

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of await turn(req)) {
      if (typeof ev === 'function') {
        ev();
        continue;
      }
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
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

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const hero = (s: ProjectState) => {
  const home = s.pages[s.site.homePageId];
  return Object.values(home.nodes).find((n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string')!;
};
const heading = (s: ProjectState) => hero(s).props.heading;

async function setup(turns: Turn[], deps: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-steer-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    ...deps
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'page'
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...ctx, ...extra });
    expect(r.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    const turn = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    return { runId: r.runId!, turn };
  };
  /** The heading edit the first step makes, against the project as it is then. */
  const editHeading = (value: string, id = 'c1') =>
    call(id, 'apply_operations', {
      expectedRevision: session.revision,
      scope: { kind: 'selection', targetIds: [hero(session.state).id] },
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: session.state.site.homePageId },
          nodeId: hero(session.state).id,
          prop: 'heading',
          value
        }
      ]
    });
  return { session, adapter, orch, run, events, editHeading };
}

/** The user items a request carries after its own request message. */
const userTexts = (req: CanonicalModelRequest | undefined) =>
  (req?.items ?? []).filter((i): i is Extract<typeof i, { kind: 'user' }> => i.kind === 'user').map((i) => i.text);

describe('steering a running request (#4540)', () => {
  it('hears a message sent while the final reply streams, keeping the work already done', async () => {
    let orch: Orchestrator | null = null;
    let first: ReturnType<Orchestrator['steer']> | null = null;
    let second: ReturnType<Orchestrator['steer']> | null = null;
    const env = await setup([
      () => [env.editHeading('Fresh bread daily')],
      () => {
        // Two messages, sent while the model writes what would have been its last reply.
        first = orch!.steer(orch!.runId!, 'Also mention the café');
        second = orch!.steer(orch!.runId!, 'Keep it short');
        return finish('Updated the heading.');
      },
      () => {
        expect(heading(env.session.state)).toBe('Fresh bread daily');
        return [env.editHeading(`${String(heading(env.session.state))} at the café`, 'c2')];
      },
      () => finish('Added the café.')
    ]);
    orch = env.orch;
    const { turn } = await env.run('Change the hero heading');
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    // Both reached one further step, in order, after the reply that would have ended the run.
    const heard = env.adapter.requests[2];
    expect(heard.items.at(-3)).toMatchObject({ kind: 'assistant', text: 'Updated the heading.' });
    const added = userTexts(heard).slice(-2);
    expect(added[0]).toContain('The user added this while you worked on their request.');
    expect(added[0]).toContain('Also mention the café');
    expect(added[1]).toContain('Keep it short');
    // One run, one undoable change, with both edits.
    expect(turn.result).toMatchObject({ status: 'completed', canUndo: true });
    expect(heading(env.session.state)).toBe('Fresh bread daily at the café');
    expect(turn.steers?.map((s) => [s.text, s.heard, s.asked])).toEqual([
      ['Also mention the café', true, 0],
      ['Keep it short', true, 0]
    ]);
    // Ended: nothing more is taken.
    expect(env.orch.steer(turn.runId!, 'One more thing')).toEqual({ ok: false, message: expect.stringContaining('finishing') });
  });

  it('hears a message sent while a tool runs at the next step, once, and names the items it mentions', async () => {
    let orch: Orchestrator | null = null;
    let sent: ReturnType<Orchestrator['steer']> | null = null;
    const env = await setup([() => [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })], () => finish('Measured it.')], {
      // Sent while the step's call is being carried out: the measurement waits for it.
      inspectLayout: async () => {
        sent = orch!.steer(orch!.runId!, `Look at @[Home](page:${env.session.state.site.homePageId}) too`);
        return { issues: [], previewRevision: env.session.revision };
      }
    });
    orch = env.orch;
    const { turn } = await env.run('Does the home page fit a phone?', { mode: 'ask', scope: undefined });
    expect(sent).toEqual({ ok: true });
    expect(userTexts(env.adapter.requests[0]).join('\n')).not.toContain('Look at');
    const said = userTexts(env.adapter.requests[1]).filter((t) => t.includes('Look at'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`Look at @[Home](page:${env.session.state.site.homePageId}) too`);
    expect(said[0]).toMatch(/exact item, as the project has it now: \[\{"kind":"page"/);
    expect(turn.steers?.map((s) => [s.heard, s.asked])).toEqual([[true, 0]]);
    expect(turn.result?.status).toBe('no-changes');
  });

  it('leaves a message unheard when no request with it reaches the model, as at the step limit', async () => {
    let orch: Orchestrator | null = null;
    const env = await setup([
      () => [env.editHeading('Fresh bread daily')],
      () => {
        orch!.steer(orch!.runId!, 'Also mention the café');
        return finish('Updated the heading.');
      }
    ]);
    orch = env.orch;
    const turns = LIMITS.modelTurns;
    LIMITS.modelTurns = 2;
    try {
      const { turn } = await env.run('Change the hero heading');
      // The step that would have heard it is past the limit: it was never sent, so it is not said to be heard.
      expect(env.adapter.requests).toHaveLength(2);
      for (const req of env.adapter.requests) expect(userTexts(req).join('\n')).not.toContain('Also mention the café');
      expect(turn.steers?.map((s) => [s.text, s.heard])).toEqual([['Also mention the café', undefined]]);
      expect(turn.result?.error).toBe('turn limit');
      expect(heading(env.session.state)).toBe('Fresh bread daily');
    } finally {
      LIMITS.modelTurns = turns;
    }
  });

  it('takes no message from the moment a refused reply ends, as no step would hear it (#5713)', async () => {
    const held: { orch?: Orchestrator; steered?: ReturnType<Orchestrator['steer']> } = {};
    const adapter = new FakeAdapter([]);
    adapter.streamTurn = () => {
      let given = false;
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => {
            if (!given) {
              given = true;
              return Promise.resolve({ done: false, value: { type: 'done', stopReason: 'refusal', text: '', toolCalls: [] } });
            }
            // The stream ends, and the author's message arrives right behind its end.
            return new Promise((end) =>
              setTimeout(() => {
                end({ done: true, value: undefined });
                queueMicrotask(() => (held.steered = held.orch!.steer(held.orch!.runId!, 'Make it shorter')));
              })
            );
          }
        })
      } as AsyncIterable<ModelEvent>;
    };
    const env = await setup([], { adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }) });
    held.orch = env.orch;
    const { turn } = await env.run('Rewrite the hero heading');
    expect(turn.result).toMatchObject({ status: 'failed', summary: expect.stringContaining('The model declined this request.') });
    expect(held.steered).toEqual({ ok: false, message: 'The request is finishing, so your message can’t be added to it.' });
    expect(turn.steers).toBeUndefined();
  });

  it('takes a message sent as a reply is sent back, and hears it at the very next step (#5713)', async () => {
    const held: { orch?: Orchestrator; sent: number; steered?: ReturnType<Orchestrator['steer']> } = { sent: 0 };
    const env = await setup([() => finish('I changed the heading to Summer sale.'), () => finish('Nothing was changed.')], {
      emit: (e) => {
        // The run says it is running again as the reply that changed nothing is sent back.
        if (e.kind === 'status' && e.status === 'running' && ++held.sent === 2)
          queueMicrotask(() => (held.steered = held.orch!.steer(held.orch!.runId!, 'Make it shorter')));
      }
    });
    held.orch = env.orch;
    await env.run('Change the heading to Summer sale');
    expect(held.steered).toEqual({ ok: true });
    expect(env.adapter.requests).toHaveLength(2);
    expect(userTexts(env.adapter.requests[1]).some((t) => t.includes('Make it shorter'))).toBe(true);
  });

  it('keeps the answer the model gives after a message, not the one it was asked to link before it (#1949)', async () => {
    let orch: Orchestrator | null = null;
    const env = await setup([
      () => finish('Open Site styles → Site details → Images → Favicon.'),
      () => {
        // Sent while the model is asked to find the labels it named.
        orch!.steer(orch!.runId!, 'Never mind where it is, just say what a favicon is');
        return finish('Open Site styles → Site details → Images → Favicon.');
      },
      () => finish('A favicon is the small picture a browser shows beside the page title.')
    ]);
    orch = env.orch;
    const { turn } = await env.run('How do I change the favicon?', { mode: 'ask', scope: undefined });
    expect(env.adapter.requests).toHaveLength(3);
    expect(turn.text).toBe('A favicon is the small picture a browser shows beside the page title.');
  });

  it('counts a message heard once the model has started answering it, even if Stop comes before it finishes', async () => {
    let orch: Orchestrator | null = null;
    const env = await setup([
      () => {
        orch!.steer(orch!.runId!, 'Also mention the café');
        return [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })];
      },
      () => [{ type: 'text', delta: 'Adding the café' }, () => orch!.stop(), ...finish('Never finished.')]
    ]);
    orch = env.orch;
    const { turn } = await env.run('Does the home page fit a phone?', { mode: 'ask', scope: undefined });
    expect(userTexts(env.adapter.requests[1]).join('\n')).toContain('Also mention the café');
    expect(turn.result?.status).toBe('cancelled');
    expect(turn.steers?.map((s) => [s.text, s.heard])).toEqual([['Also mention the café', true]]);
  });

  it('lets the model read a web page the author names in a message sent into the run (#3270)', async () => {
    let orch: Orchestrator | null = null;
    const env = await setup(
      [
        () => {
          orch!.steer(orch!.runId!, 'Compare it with https://example.com/about');
          return [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })];
        },
        () => finish('Compared.')
      ],
      { webPages: (signal) => createWebPageHost(signal, { parser: inProcessParser }) }
    );
    orch = env.orch;
    await env.run('Does the home page fit a phone?', { mode: 'ask', scope: undefined });
    const tools = (i: number) => env.adapter.requests[i].tools.map((t) => t.name);
    expect(tools(0)).not.toContain('fetch_web_page');
    expect(tools(1)).toContain('fetch_web_page');
    // A later request in the conversation may still read it, as one an earlier request named.
    await env.run('Which is shorter?', { mode: 'ask', scope: undefined });
    expect(env.adapter.requests).toHaveLength(3);
    expect(tools(2)).toContain('fetch_web_page');
  });

  it('is refused while a question waits, and once the run is stopped, leaving a message never heard as it was', async () => {
    let orch: Orchestrator | null = null;
    let waiting: ReturnType<Orchestrator['steer']> | null = null;
    let late: ReturnType<Orchestrator['steer']> | null = null;
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which heading?', choices: ['Hero', 'Footer'] })],
      () =>
        new Promise<ModelEvent[]>((resolve) => {
          // Taken while the step runs, then the run is stopped before any step hears it.
          expect(orch!.steer(orch!.runId!, 'Use title case')).toEqual({ ok: true });
          orch!.stop();
          late = orch!.steer(orch!.runId!, 'And bold it');
          resolve(finish('Never seen.'));
        })
    ]);
    orch = env.orch;
    const sent = env.orch.send('Change a heading', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      scope: 'page'
    });
    expect((await sent).ok).toBe(true);
    // The question waits: the composer answers it, and nothing is steered in meanwhile.
    while (!env.events.some((e) => e.kind === 'status' && e.status === 'awaiting-input')) await new Promise((r) => setTimeout(r, 5));
    waiting = env.orch.steer(env.orch.runId!, 'Not that one');
    const q = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.questions?.length)?.message?.questions?.[0];
    expect(env.orch.answer(env.orch.runId!, q!.id!, 'Hero')).toBe(true);
    while (env.orch.busy) await new Promise((r) => setTimeout(r, 10));
    expect(waiting).toEqual({ ok: false, message: 'Answer the AI’s question first.' });
    expect(late).toMatchObject({ ok: false });
    const turn = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message as ChatMessage;
    expect(turn.result?.status).toBe('cancelled');
    expect(turn.steers?.map((s) => [s.text, s.heard ?? false])).toEqual([['Use title case', false]]);
  });

  it('replays what the author added in its place in the next request, and in the earlier conversation’s summary', async () => {
    let orch: Orchestrator | null = null;
    const env = await setup([
      () => [call('q1', 'request_clarification', { question: 'Which tone?', choices: ['Warm', 'Formal'] })],
      () => {
        orch!.steer(orch!.runId!, 'Make it about bread');
        return finish('Done, warmly.');
      },
      () => finish('About bread, warmly.'),
      // The next request.
      () => finish('Sure.')
    ]);
    orch = env.orch;
    const answering = setInterval(() => {
      const q = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.questions?.length)?.message?.questions?.[0];
      if (q && q.answered === undefined && env.orch.runId) env.orch.answer(env.orch.runId, q.id!, 'Warm');
    }, 5);
    const { turn } = await env.run('Write a tagline', { mode: 'ask', scope: undefined });
    clearInterval(answering);
    expect(turn.steers?.[0]).toMatchObject({ text: 'Make it about bread', heard: true, asked: 1 });
    await env.run('Thanks', { mode: 'ask', scope: undefined });
    const replayed = env.adapter.requests.at(-1)!.items.map((i) => `${i.kind}: ${'text' in i ? i.text : ''}`);
    const at = (prefix: string) => replayed.findIndex((t) => t.startsWith(prefix));
    // Asked, answered, then added, then the turn's reply, before the new request.
    expect(at('assistant: Which tone?')).toBeGreaterThan(at('user: Write a tagline'));
    expect(at('user: Warm')).toBe(at('assistant: Which tone?') + 1);
    expect(at('user: While you worked on that request, I added: Make it about bread')).toBe(at('user: Warm') + 1);
    expect(at('assistant: About bread, warmly.')).toBeGreaterThan(at('user: While you worked on that request, I added'));
    // Summarised, it still says what was added.
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', text: 'Write a tagline', time: '' },
      turn,
      { id: 'u2', role: 'user', text: 'Thanks', time: '' },
      { id: 'a2', role: 'assistant', text: 'Sure.', time: '' }
    ];
    expect(summaryText(summarizeEarlier(messages, 2)!)).toContain('While it worked, the author added: "Make it about bread".');
  });

  it('refuses another run, a blank message, and a request that has already ended', async () => {
    const env = await setup([() => finish('Hello.')]);
    expect(env.orch.steer('run_none', 'Hi')).toMatchObject({ ok: false });
    const { runId } = await env.run('Say hello', { mode: 'ask', scope: undefined });
    expect(env.orch.steer(runId, 'Hi')).toMatchObject({ ok: false });
    expect(env.orch.steer(runId, '   ')).toEqual({ ok: false, message: 'Write a message first.' });
  });
});
