/**
 * A live-session collaborator's request to the host's AI (#769), below the relay: the host's assistant runs it as a
 * delegated run (agent/orchestrator.ts RunDelegation) against a real project session, with a scripted model, and the
 * request's progress is made safe to share before it goes back to the guest (shared/live/ai.ts). A delegated run is
 * held to what the collaborator could do by hand, hears none of the host's own conversation or brief, and lands as a
 * History step naming the guest.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { guestRunLabel, Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import type { InstanceNode } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { liveAiTurn, readAiAccess, readAiTurnEvent, LIVE_AI_REPLY_MAX, LIVE_AI_SETUP_PROBLEM } from '@shared/live/ai';
import { hostPathTail } from '@shared/live/snapshot';
import type { SourceToolHost } from '@agent/source-tools';

type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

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
const lastResult = (req: CanonicalModelRequest) =>
  JSON.parse((req.items.at(-1) as { content: string }).content) as { ok?: boolean; error?: { code: string; message: string } };

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup(turns: Turn[], sources?: () => SourceToolHost, extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-live-ai-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  // The author's own brief, which guests are never given (shared/live/snapshot.ts).
  // And their to-do list (#1928): the host's own requests read its open tasks, a guest's never.
  session.state = {
    ...session.state,
    brief: { schemaVersion: 1, description: 'BRIEF-DESCRIPTION', notes: 'BRIEF-NOTES' },
    tasks: { schemaVersion: 1, items: [{ id: 'task_secret1', title: 'TASK-SECRET-TITLE', done: false, note: 'TASK-SECRET-NOTE' }] }
  };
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
    // The host has Developer mode on: a guest's request still never gets code.
    codeEnabled: async () => true,
    ...(sources ? { sources } : {}),
    ...extra
  });
  const home = session.state.pages[session.state.site.homePageId];
  const ctx: ChatContext = {
    pageId: home.id,
    pageTitle: home.title,
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    mode: 'edit',
    scope: 'page'
  };
  const settled = async () => {
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  const delegation = (over: Partial<RunDelegation> = {}): RunDelegation & { accepted: string[] } => {
    const accepted: string[] = [];
    return { guestName: 'Ann', grantId: 'grant-1', accept: (runId) => (accepted.push(runId), null), check: () => null, ...over, accepted };
  };
  const hero = () =>
    Object.values(session.state.pages[session.state.site.homePageId].nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string'
    )!;
  return { session, adapter, orch, events, ctx, settled, delegation, home, hero };
}

describe('a collaborator’s request to the host’s AI', () => {
  it('edits the page as the guest asked, and lands as one History step naming the guest', async () => {
    const env = await setup([
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'page', targetIds: [env.home.id] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: env.home.id },
              nodeId: env.hero().id,
              prop: 'heading',
              value: 'Bigger and better'
            }
          ]
        })
      ],
      (req) => {
        expect(lastResult(req).ok).toBe(true);
        return finish('Changed the heading.');
      }
    ]);
    const d = env.delegation();
    const sent = await env.orch.send('Change the heading', env.ctx, undefined, undefined, d);
    expect(sent).toMatchObject({ ok: true });
    expect(d.accepted).toEqual([sent.runId]);
    await env.settled();
    expect(env.hero().props.heading).toBe('Bigger and better');
    const entry = env.session.historyInfo().entries.at(-1)!;
    expect(entry).toMatchObject({ source: 'ai', guestName: 'Ann', runId: sent.runId });
    expect(entry.label).toMatch(/^AI for Ann: /);
    // Both of its messages say whose turn it is, in the host's conversation.
    expect(env.orch.conversation!.messages.slice(-2).map((m) => m.guest)).toEqual([
      { name: 'Ann', id: 'grant-1' },
      { name: 'Ann', id: 'grant-1' }
    ]);
    // The host can take it back as any AI step.
    expect(await env.orch.undoTurn(sent.runId!)).toEqual({ ok: true });
    expect(env.hero().props.heading).not.toBe('Bigger and better');
  });

  it('never offers the host Developer mode for a guest’s request that says it needs it, nor tells the guest where it is (#1329)', async () => {
    const env = await setup([() => finish('A working calculator needs Developer mode.')]);
    await env.orch.send('Add a calculator', env.ctx, undefined, undefined, env.delegation());
    await env.settled();
    expect(env.orch.conversation!.messages.at(-1)!.result).toMatchObject({ status: 'no-changes' });
    expect(env.orch.conversation!.messages.at(-1)!.result!.needs).toBeUndefined();
    // Turning it on would not help a guest, whose request never gets code: the run is not told where it is.
    expect(JSON.stringify(env.adapter.requests[0])).not.toContain('Settings > General');
  });

  it('never lists or captures the host’s client review editions for a guest, even when asked for both (#1984)', async () => {
    const captured: string[] = [];
    let listed = 0;
    const env = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [call('l', 'list_review_editions', {})],
        () => finish('Only the host can.')
      ],
      undefined,
      {
        reviewEditions: async () => (listed++, []),
        captureReviewEdition: async (runId) => (captured.push(runId), { ok: false, message: 'not here' })
      }
    );
    await env.orch.send(
      'List the client review editions, then capture a client review edition of Home',
      env.ctx,
      undefined,
      undefined,
      env.delegation()
    );
    await env.settled();
    const tools = env.adapter.requests[0].tools.map((t) => t.name);
    expect(tools).not.toContain('capture_review_edition');
    expect(tools).not.toContain('list_review_editions');
    expect(lastResult(env.adapter.requests[1]).ok).toBe(false);
    expect(lastResult(env.adapter.requests[2]).ok).toBe(false);
    expect(captured).toEqual([]);
    expect(listed).toBe(0);
    expect(env.orch.conversation!.messages.at(-1)!.result!.reviewEdition).toBeUndefined();
  });

  it('never lists, compares or restores the host’s saved versions for a guest, in a question or an edit (#1947)', async () => {
    for (const mode of ['ask', 'edit'] as const) {
      const env = await setup([
        () => [call('l', 'list_versions', {})],
        () => [call('r', 'review_version', { version: 'Launch' })],
        () => [call('x', 'restore_version', { version: 'Launch' })],
        () => finish('Only the host can.')
      ]);
      expect(await env.session.saveVersion('Launch')).toMatchObject({ ok: true });
      const revision = env.session.revision;
      const sent = await env.orch.send(
        'List all saved versions, tell me what changed since Launch, then restore Launch',
        { ...env.ctx, ...(mode === 'ask' ? { mode: 'ask' as const, scope: undefined } : {}) },
        undefined,
        undefined,
        env.delegation()
      );
      expect(sent.ok, JSON.stringify(sent)).toBe(true);
      await env.settled();
      const tools = env.adapter.requests[0].tools.map((t) => t.name);
      for (const name of ['list_versions', 'review_version', 'restore_version']) expect(tools, `${mode}: ${name}`).not.toContain(name);
      for (const i of [1, 2, 3]) expect(lastResult(env.adapter.requests[i]).ok, `${mode}: call ${i}`).toBe(false);
      // Nothing of the host's versions reached the model, and nothing was restored or asked.
      expect(JSON.stringify(env.adapter.requests)).not.toContain(env.session.versionsInfo().list[0].id);
      expect(env.session.revision).toBe(revision);
      expect(env.orch.conversation!.messages.at(-1)!.questions ?? []).toEqual([]);
    }
  });

  it('never offers code, the project brief, the external sources or the host’s own conversation, whatever the host’s Developer mode', async () => {
    let reached = 0;
    const env = await setup([() => finish('Noted.'), () => finish('Done.')], () => (reached++, {}) as SourceToolHost);
    // The host's own request first, in the same conversation.
    const own = await env.orch.send('HOST-SECRET-REQUEST', { ...env.ctx, scope: undefined });
    expect(own.ok).toBe(true);
    await env.settled();
    const hostRequest = JSON.stringify(env.adapter.requests[0]);
    expect(hostRequest).toContain('BRIEF-NOTES');
    expect(hostRequest).toContain('TASK-SECRET-TITLE');
    expect(reached).toBe(1);
    // Even asked in so many words, a guest's request is never offered the to-do list's tool.
    const sent = await env.orch.send(
      'Tidy the page and add a task to the to-do list to check it',
      env.ctx,
      undefined,
      undefined,
      env.delegation()
    );
    expect(sent.ok).toBe(true);
    await env.settled();
    const guestRequest = env.adapter.requests[1];
    const text = JSON.stringify(guestRequest);
    expect(text).toContain('Tidy the page');
    expect(text).not.toContain('HOST-SECRET-REQUEST');
    expect(text).not.toContain('TASK-SECRET');
    expect(text).not.toContain('task_secret1');
    expect(text).not.toContain('BRIEF-NOTES');
    expect(text).not.toContain('BRIEF-DESCRIPTION');
    expect(reached).toBe(1);
    const tools = guestRequest.tools.map((t) => t.name);
    expect(tools).not.toContain('read_source');
    expect(tools).not.toContain('update_project_tasks');
    expect(tools).not.toContain('apply_source_patch');
    // A later request of the same guest hears its own earlier turn, and still nothing of the host's.
    const again = await setup([() => finish('One.'), () => finish('Two.'), () => finish('Three.')]);
    await again.orch.send('GUEST-FIRST', again.ctx, undefined, undefined, again.delegation());
    await again.settled();
    await again.orch.send('HOST-BETWEEN', { ...again.ctx, scope: undefined });
    await again.settled();
    await again.orch.send('GUEST-SECOND', again.ctx, undefined, undefined, again.delegation());
    await again.settled();
    const second = JSON.stringify(again.adapter.requests[2]);
    expect(second).toContain('GUEST-FIRST');
    expect(second).not.toContain('HOST-BETWEEN');
    // Nor is a guest's request ever replayed to the author's own run, as if the author had asked it.
    expect(JSON.stringify(again.adapter.requests[1])).not.toContain('GUEST-FIRST');
    // Another admission of the guest (a new grant) hears neither.
    await again.orch.send('OTHER-ADMISSION', again.ctx, undefined, undefined, again.delegation({ grantId: 'grant-2' }));
    await again.settled();
    expect(JSON.stringify(again.adapter.requests[3])).not.toContain('GUEST-FIRST');
  });

  it('refuses any batch a collaborator could not make by hand, and anything once its access has gone', async () => {
    let allowed = true;
    const env = await setup([
      // A page setting only the host decides: whether search engines index it.
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'page', targetIds: [env.home.id] },
          operations: [{ type: 'page.update', pageId: env.home.id, noindex: true }]
        })
      ],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
        expect(lastResult(req).error!.message).toContain('guest');
        allowed = false;
        return [
          call('c2', 'apply_operations', {
            expectedRevision: env.session.revision,
            scope: { kind: 'page', targetIds: [env.home.id] },
            operations: [
              {
                type: 'instance.setProp',
                owner: { kind: 'page', id: env.home.id },
                nodeId: env.hero().id,
                prop: 'heading',
                value: 'Too late'
              }
            ]
          })
        ];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
        return finish('Could not.');
      }
    ]);
    const before = env.session.state;
    await env.orch.send(
      'Hide the page from search and rename it',
      env.ctx,
      undefined,
      undefined,
      env.delegation({ check: () => (allowed ? null : 'The host changed your access to its AI.') })
    );
    await env.settled();
    expect(env.adapter.requests).toHaveLength(3);
    expect(env.session.state.pages[env.home.id].seo.noindex).toBe(before.pages[env.home.id].seo.noindex);
    expect(env.hero().props.heading).toBe((before.pages[env.home.id].nodes[env.hero().id] as InstanceNode).props.heading);
  });

  it('refuses a guest’s AI write to a published entry as it is saved, and lets the same tool write a draft (#4323)', async () => {
    const answers: ReturnType<typeof lastResult>[] = [];
    const env = await setup([
      () => [call('c1', 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_live01', title: 'Spring is here' })],
      (req) => {
        answers.push(lastResult(req));
        return [call('c2', 'upsert_collection_entry', { collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans, revised' })];
      },
      (req) => {
        answers.push(lastResult(req));
        return finish('Retitled the draft.');
      }
    ]);
    const made = await env.session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts' },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_live01', title: 'Spring opening', body: 'We open in spring.' },
          { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', draft: false, publishedAt: '2026-03-01' },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans' }
        ]
      } as never,
      { label: 'Posts', source: 'user' }
    );
    expect(made.ok).toBe(true);
    const live = env.session.state.collections.posts.entries.en_live01;
    const revision = env.session.revision;
    await env.orch.send('Retitle both posts', { ...env.ctx, scope: 'site' }, undefined, undefined, env.delegation());
    await env.settled();
    expect(answers[0]).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringContaining('Only the host can change a published entry.') }
    });
    expect(answers[1]).toMatchObject({ ok: true });
    expect(env.adapter.requests).toHaveLength(3);
    const entries = env.session.state.collections.posts.entries;
    expect(entries.en_live01).toEqual(live);
    expect(entries.en_draft1.title).toBe('Summer plans, revised');
    expect(env.session.revision).toBe(revision + 1);
  });

  it('adds nothing to the conversation and asks no model when the host refuses it at the last moment', async () => {
    const env = await setup([() => finish('Should not run.')]);
    await env.orch.loadConversations();
    const before = env.orch.conversation!.messages.length;
    const refused = await env.orch.send(
      'Change the heading',
      env.ctx,
      undefined,
      undefined,
      env.delegation({ accept: () => 'The host changed your access to its AI.' })
    );
    expect(refused).toEqual({ ok: false, message: 'The host changed your access to its AI.' });
    expect(env.orch.conversation!.messages).toHaveLength(before);
    expect(env.adapter.requests).toEqual([]);
    expect(env.orch.busy).toBe(false);
  });

  it('takes a question about the page, reading the project as guests are given it, and an edit of the whole site (#1806)', async () => {
    const env = await setup([() => finish('The services sit side by side.'), () => finish('Nothing to change.')]);
    const d = env.delegation();
    const asked = await env.orch.send(
      'Why are the services cramped?',
      { ...env.ctx, mode: 'ask', scope: undefined },
      undefined,
      undefined,
      d
    );
    expect(asked).toMatchObject({ ok: true });
    await env.settled();
    // A guest's question hears nothing of the author's brief, as its edits do not.
    expect(JSON.stringify(env.adapter.requests[0])).not.toContain('BRIEF-DESCRIPTION');
    expect(JSON.stringify(env.adapter.requests[0])).not.toContain('TASK-SECRET');
    const site = await env.orch.send('Warm up every button', { ...env.ctx, scope: 'site' }, undefined, undefined, d);
    expect(site).toMatchObject({ ok: true });
    await env.settled();
    expect(d.accepted).toEqual([asked.runId, site.runId]);
  });

  it('never reads or changes the host’s to-do list, in an edit or a question, even when the guest calls its tools (#1928)', async () => {
    const seen: Array<{ ok?: boolean; error?: { code: string; message: string } }> = [];
    const env = await setup([
      // The host's own read, as a control: it returns the private note.
      () => [call('h1', 'read_project', { sections: ['tasks'] })],
      (req) => (seen.push(lastResult(req)), finish('Read it.')),
      // A guest's edit, then a guest's question, each trying the list's tools anyway.
      () => [call('g1', 'read_project', { sections: ['tasks'] })],
      (req) => (seen.push(lastResult(req)), [call('g2', 'update_project_tasks', { changes: [{ action: 'add', title: 'Guest task' }] })]),
      (req) => (seen.push(lastResult(req)), finish('Done.')),
      () => [call('g3', 'read_project', { sections: ['tasks'] })],
      (req) => (seen.push(lastResult(req)), finish('Answered.'))
    ]);
    expect((await env.orch.send('Read my to-do list', { ...env.ctx, scope: 'site' })).ok).toBe(true);
    await env.settled();
    expect(JSON.stringify(seen[0])).toContain('TASK-SECRET-NOTE');
    const d = env.delegation();
    expect((await env.orch.send('Add a task to the to-do list to check the page', env.ctx, undefined, undefined, d)).ok).toBe(true);
    await env.settled();
    expect(
      (await env.orch.send('What is on the to-do list?', { ...env.ctx, mode: 'ask', scope: undefined }, undefined, undefined, d)).ok
    ).toBe(true);
    await env.settled();
    const [, guestRead, guestWrite, guestAsk] = seen;
    expect(guestRead).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(guestWrite.ok).toBe(false);
    expect(guestAsk).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    for (const req of env.adapter.requests.slice(2)) expect(JSON.stringify(req)).not.toContain('TASK-SECRET');
    expect(env.session.state.tasks!.items.map((t) => t.title)).toEqual(['TASK-SECRET-TITLE']);
  });

  it('refuses a request that is neither an edit with a scope nor a question without one, or names a model', async () => {
    const env = await setup([]);
    const d = env.delegation();
    for (const [ctx, recipient] of [
      [{ ...env.ctx, mode: 'ask' as const }, undefined],
      [{ ...env.ctx, scope: undefined }, undefined],
      [{ ...env.ctx, assetIds: ['a1'] }, undefined],
      [{ ...env.ctx, task: 'component' as const }, undefined],
      [env.ctx, { provider: 'openai', model: 'gpt-x' }]
    ] as const) {
      expect(await env.orch.send('Hi', ctx as ChatContext, undefined, recipient, d)).toMatchObject({ ok: false });
    }
    expect(d.accepted).toEqual([]);
    expect(env.adapter.requests).toEqual([]);
  });

  it('names the guest on the run’s History label', () => {
    expect(guestRunLabel('AI: Changed the heading.', 'Ann')).toBe('AI for Ann: Changed the heading.');
    expect(guestRunLabel('AI (partial): Make pages', 'Ann')).toBe('AI for Ann (partial): Make pages');
    expect(guestRunLabel('AIM: test', 'Ann')).toBe('AIM: test');
  });

  it('keeps nothing of a run its guest lost access to as it finished, and can still roll it back', async () => {
    const env = await setup([]);
    expect(await env.session.beginRun('run_late')).toBeNull();
    const title = env.session.state.pages[env.home.id].title;
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.update', pageId: env.home.id, title: 'Late' }] },
          { label: 'AI', source: 'ai', runId: 'run_late', history: false }
        )
      ).ok
    ).toBe(true);
    const steps = env.session.historyInfo().entries.length;
    await expect(env.session.completeRun('AI for Ann: Late', { name: 'Ann', grant: 'grant-ann' }, () => false)).rejects.toThrow('Canceled');
    expect(env.session.historyInfo().entries).toHaveLength(steps);
    expect(await env.session.abortRun()).toMatchObject({ restored: true });
    expect(env.session.state.pages[env.home.id].title).toBe(title);
    // Lost at the very moment it is decided (its journal ready to take its place): the same.
    expect(await env.session.beginRun('run_later')).toBeNull();
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.update', pageId: env.home.id, title: 'Later' }] },
          { label: 'AI', source: 'ai', runId: 'run_later', history: false }
        )
      ).ok
    ).toBe(true);
    let asked = 0;
    await expect(env.session.completeRun('AI for Ann: Later', { name: 'Ann', grant: 'grant-ann' }, () => ++asked === 1)).rejects.toThrow(
      'Canceled'
    );
    expect(asked).toBe(2);
    expect(env.session.historyInfo().entries).toHaveLength(steps);
    expect(await env.session.abortRun()).toMatchObject({ restored: true });
    expect(env.session.state.pages[env.home.id].title).toBe(title);
  });
});

describe('a host path part way written', () => {
  it('is held back from text that streams, in any case and with either slash', () => {
    const paths = ['/Users/host/site', 'C:\\Users\\Host'];
    expect(hostPathTail('Saved in /Users/ho', paths)).toBe('/Users/ho'.length);
    expect(hostPathTail('Saved in /USERS/HOST/SI', paths)).toBe('/USERS/HOST/SI'.length);
    expect(hostPathTail('Saved in C:/Users/H', paths)).toBe('C:/Users/H'.length);
    expect(hostPathTail('Saved in ', paths)).toBe(0);
    expect(hostPathTail('Saved in /', paths, 4)).toBe(0);
  });
});

describe('a collaborator’s turn as it is sent', () => {
  const scrub = (t: string) => t.replaceAll('/Users/host', '…');
  const assistant: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    runId: 'run-1',
    time: '',
    text: 'Reading /Users/host/site',
    model: { provider: 'openai', model: 'gpt-secret' } as never,
    activities: [{ id: 'x', label: 'Checked /Users/host/site/pages', status: 'done', tool: 'validate_project', detail: 'raw diagnostics' }],
    questions: [{ id: 'q1', text: 'Which one?', choices: ['A', 'B'] }]
  };

  it('never sends a guest to a Steps list they do not have', () => {
    const failed = liveAiTurn(
      'x',
      {
        ...assistant,
        result: {
          status: 'failed',
          summary: 'Stopped because the same step failed twice. The details are in the steps.',
          changes: [],
          validation: [],
          canUndo: false,
          usage: { inputTokens: 1, outputTokens: 1 }
        }
      },
      null,
      scrub
    );
    expect(failed.result?.summary).toBe('Stopped because the same step failed twice.');
  });

  it('carries the request, the reply and its steps in plain words, and nothing technical or of the host’s computer', () => {
    const turn = liveAiTurn('Make it bigger', assistant, 'awaiting-input', scrub);
    expect(turn).toEqual({
      runId: 'run-1',
      request: 'Make it bigger',
      reply: 'Reading …/site',
      status: 'awaiting-input',
      activities: [{ label: 'Checked …/site/pages', status: 'done' }],
      question: { id: 'q1', text: 'Which one?', choices: ['A', 'B'] },
      result: null
    });
    // Stopped, what it finished being kept (#6943): said while it goes on, read back as sent, and gone once it ends.
    const keeping = liveAiTurn('Make it bigger', assistant, 'validating', scrub, 'edit', undefined, true);
    expect(keeping).toMatchObject({ status: 'validating', keeping: true });
    expect(readAiTurnEvent({ kind: 'turn', turn: keeping })).toEqual({ kind: 'turn', turn: keeping });
    expect(readAiTurnEvent({ kind: 'turn', turn: { ...keeping, keeping: 'yes' } })).toBeNull();
    const kept = liveAiTurn(
      'Make it bigger',
      {
        ...assistant,
        result: {
          status: 'partial',
          summary:
            'This request was stopped before it finished. The changes so far are checked and kept, and you can undo them in one step. Reply "continue" to carry on.',
          changes: [{ label: 'Heading' }],
          validation: [],
          canUndo: true,
          incomplete: true
        }
      },
      'validating',
      scrub,
      'edit',
      undefined,
      true
    );
    expect(kept).not.toHaveProperty('keeping');
    // The host is the one who undoes it.
    expect(kept.result).toMatchObject({
      status: 'partial',
      incomplete: true,
      summary:
        'This request was stopped before it finished. The changes so far are checked and kept, and the host can undo them in one step. Reply "continue" to carry on.'
    });
    const ended = liveAiTurn(
      'Make it bigger',
      {
        ...assistant,
        result: {
          status: 'completed',
          summary: 'Done in /Users/host/site',
          changes: [{ label: 'Heading', operations: ['instance.setProp'] }],
          validation: ['raw'],
          canUndo: true,
          usage: { inputTokens: 5, outputTokens: 5 }
        }
      },
      null,
      scrub
    );
    expect(ended.question).toBeNull();
    expect(ended.result).toEqual({ status: 'completed', summary: 'Done in …/site', changes: [{ label: 'Heading' }] });
    const text = JSON.stringify(ended);
    for (const hidden of ['gpt-secret', 'validate_project', 'raw diagnostics', 'instance.setProp', 'inputTokens', '/Users/host'])
      expect(text).not.toContain(hidden);
    // A question says nothing of the host's computer either.
    expect(
      liveAiTurn(
        'x',
        { ...assistant, questions: [{ id: 'q1', text: 'Use /Users/host/site/logo.png?', choices: ['Yes, /Users/host/a', 'No'] }] },
        'awaiting-input',
        scrub
      ).question
    ).toEqual({ id: 'q1', text: 'Use …/site/logo.png?', choices: ['Yes, …/a', 'No'] });
    // A request the host's AI setup stopped says only that: never the provider, its address, or the error.
    const setup = liveAiTurn(
      'x',
      {
        ...assistant,
        result: {
          status: 'failed',
          summary: 'No OpenAI API key is set. Add one in Settings.',
          changes: [],
          validation: [],
          canUndo: false,
          error: 'sk-… missing',
          repair: 'key'
        }
      },
      null,
      scrub
    );
    expect(setup.result).toEqual({ status: 'failed', summary: LIVE_AI_SETUP_PROBLEM, changes: [], setupFailure: true });
    expect(readAiTurnEvent({ kind: 'turn', turn: setup })).toEqual({ kind: 'turn', turn: setup });
    // No provider chosen at all is the host's setup too.
    expect(
      liveAiTurn(
        'x',
        {
          ...assistant,
          result: {
            status: 'failed',
            summary: 'Choose an AI provider in Settings to use the assistant.',
            changes: [],
            validation: [],
            canUndo: false,
            repair: 'settings'
          }
        },
        null,
        scrub
      ).result
    ).toMatchObject({ summary: LIVE_AI_SETUP_PROBLEM, setupFailure: true });
    const local = liveAiTurn(
      'x',
      {
        ...assistant,
        activities: [{ id: 'r', label: 'Checked http://localhost:1234/v1 and http://192.168.1.20:8080/v1', status: 'running' }]
      },
      'running',
      scrub
    );
    expect(local.activities[0].label).toBe('Checked … and …');
    // The provider's own words, in a retry or a failure, never reach the guest.
    const retry = liveAiTurn(
      'x',
      {
        ...assistant,
        activities: [{ id: 'r', label: 'gpt-secret is overloaded at api.example Retrying…', status: 'running', tool: 'provider' }]
      },
      'running',
      scrub
    );
    expect(retry.activities[0].label).not.toContain('gpt-secret');
    const failed = liveAiTurn(
      'x',
      {
        ...assistant,
        result: {
          status: 'failed',
          summary: 'The AI request failed: model gpt-secret not found on the server',
          changes: [],
          validation: [],
          canUndo: false
        }
      },
      null,
      scrub
    );
    expect(failed.result!.summary).not.toContain('gpt-secret');
    // A request that failed for any reason but the host's setup is never offered back as one.
    expect(failed.result).not.toHaveProperty('setupFailure');
    expect(
      liveAiTurn(
        'x',
        { ...assistant, activities: [{ id: 'r', label: 'Linked https://example.org/menu', status: 'done' }] },
        'running',
        scrub
      ).activities[0].label
    ).toBe('Linked https://example.org/menu');
    // A summary that only repeats the reply is sent once.
    const same = 'Made it bigger. '.repeat(400);
    expect(
      liveAiTurn(
        'x',
        { ...assistant, text: same, result: { status: 'completed', summary: same, changes: [], validation: [], canUndo: true } },
        null,
        scrub
      ).result!.summary
    ).toBe('');
    expect(liveAiTurn('x', { ...assistant, text: 'y'.repeat(LIVE_AI_REPLY_MAX + 50) }, null, scrub).reply).toHaveLength(LIVE_AI_REPLY_MAX);
  });

  it('is read back by the guest only when every part of it is what a turn holds', () => {
    const turn = liveAiTurn('Make it bigger', assistant, 'running', scrub);
    expect(readAiTurnEvent({ kind: 'turn', turn })).toEqual({ kind: 'turn', turn });
    expect(readAiTurnEvent({ kind: 'text', runId: 'run-1', at: 3, text: 'more' })).toEqual({
      kind: 'text',
      runId: 'run-1',
      at: 3,
      text: 'more'
    });
    expect(readAiTurnEvent({ kind: 'turn', turn: { ...turn, workingMs: 95_000 } })).toEqual({
      kind: 'turn',
      turn: { ...turn, workingMs: 95_000 }
    });
    for (const workingMs of [-1, 1.5, '3000', null])
      expect(readAiTurnEvent({ kind: 'turn', turn: { ...turn, workingMs } }), String(workingMs)).toBeNull();
    const ended = (result: Record<string, unknown>) => ({
      kind: 'turn',
      turn: { ...turn, status: 'failed', result: { status: 'failed', summary: '', changes: [], ...result } }
    });
    for (const bad of [
      null,
      {},
      { kind: 'turn' },
      { kind: 'turn', turn: { ...turn, status: 'exploded' } },
      ended({ setupFailure: 'yes' }),
      ended({ setupFailure: false }),
      ended({ status: 'completed', setupFailure: true }),
      ended({ status: 'partial', setupFailure: true }),
      ended({ status: 'cancelled', setupFailure: true }),
      ended({ changes: [{ label: 'Heading' }], setupFailure: true }),
      { kind: 'turn', turn: { ...turn, activities: [{ label: 1 }] } },
      { kind: 'text', runId: '', at: 0, text: '' },
      { kind: 'text', runId: 'r', at: -1, text: '' }
    ])
      expect(readAiTurnEvent(bad), JSON.stringify(bad)).toBeNull();
    // A change is its words with where it is, never the bare words of before.
    expect(readAiTurnEvent(ended({ status: 'completed', changes: ['Heading'] }))).toBeNull();
    expect(readAiAccess({ allowed: true, turnsLeft: 3 })).toEqual({ allowed: true, turnsLeft: 3 });
    expect(readAiAccess({ allowed: true, turnsLeft: null })).toEqual({ allowed: true, turnsLeft: null });
    for (const bad of [null, { allowed: 'yes' }, { allowed: true, turnsLeft: -1 }, { allowed: true, turnsLeft: 1.5 }])
      expect(readAiAccess(bad)).toBeNull();
  });
});

describe('where a collaborator’s turn points (#2029)', () => {
  const scrub = (t: string) => t.replaceAll('/Users/host', '…');
  const base: ChatMessage = { id: 'a1', role: 'assistant', runId: 'run-1', time: '', text: 'Done' };
  const ended = (result: Partial<NonNullable<ChatMessage['result']>>) =>
    liveAiTurn(
      'x',
      { ...base, result: { status: 'completed', summary: 'Done', changes: [], validation: [], canUndo: true, ...result } },
      null,
      scrub
    );

  it('sends each change with its page or shared part, and the host’s other places as words alone', () => {
    const turn = ended({
      changes: [
        {
          label: 'Changed Heading on Home',
          pageId: 'home',
          nodeId: 'n1',
          owner: { kind: 'page', id: 'home' },
          operations: ['instance.setProp']
        },
        { label: 'Set the title of About', pageId: 'about' },
        { label: 'Changed Logo on the shared header', owner: { kind: 'shell', id: 'header' }, nodeId: 'logo' },
        { label: 'Changed the entry layout', owner: { kind: 'template', id: 'blog' }, collectionId: 'blog', nodeId: 'n2' },
        { label: 'Changed Card', owner: { kind: 'component', id: 'card' }, definitionId: 'card' },
        { label: 'Changed a post', collectionId: 'blog', entryId: 'e1' },
        { label: 'Wrote /Users/host/notes', pageId: '/Users/host/page' },
        { label: 'Odd', pageId: 'home', owner: { kind: 'shell', id: 'footer' }, nodeId: 'n3' },
        { label: 'Local', pageId: 'http://192.168.1.2/p' },
        { label: 'Long', pageId: 'x'.repeat(129) }
      ]
    });
    expect(turn.result!.changes).toEqual([
      { label: 'Changed Heading on Home', pageId: 'home', nodeId: 'n1' },
      { label: 'Set the title of About', pageId: 'about' },
      { label: 'Changed Logo on the shared header', nodeId: 'logo', shell: 'header' },
      { label: 'Changed the entry layout' },
      { label: 'Changed Card' },
      { label: 'Changed a post' },
      // An ID the host's scrub would change goes nowhere rather than somewhere else.
      { label: 'Wrote …/notes' },
      { label: 'Odd' },
      // Nor one naming an address on the host's network, nor one that would have to be cut.
      { label: 'Local' },
      { label: 'Long' }
    ]);
    expect(JSON.stringify(turn)).not.toContain('instance.setProp');
    expect(readAiTurnEvent({ kind: 'turn', turn })).toEqual({ kind: 'turn', turn });
  });

  it('sends the fields an answer located that a guest can open, and never an entry’s, a layout’s or a component’s', () => {
    const turn = ended({
      status: 'no-changes',
      ask: true,
      locations: [
        {
          destination: { kind: 'prop', owner: { kind: 'page', id: 'home' }, nodeId: 'n1', prop: 'items', itemId: 'i1', field: 'title' },
          path: ['Home', 'Features', 'Content', 'Items', 'First', 'Title']
        },
        {
          destination: { kind: 'prop', owner: { kind: 'shell', id: 'footer' }, nodeId: 'f1', prop: 'text' },
          path: ['Shared footer', 'Copyright in /Users/host']
        },
        { destination: { kind: 'pageSeo', pageId: 'home', field: 'title' }, path: ['Home', 'Search & sharing', 'Title'] },
        { destination: { kind: 'site', field: 'name' }, path: ['Site details', 'Name'] },
        { destination: { kind: 'colors', scheme: 'dark', token: 'primary' }, path: ['Colors', 'Primary'] },
        { destination: { kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' }, path: ['Blog', 'Post', 'Title'] },
        {
          destination: { kind: 'prop', owner: { kind: 'template', id: 'blog' }, nodeId: 'n2', prop: 'text' },
          path: ['Blog layout', 'Text']
        },
        { destination: { kind: 'prop', owner: { kind: 'component', id: 'card' }, nodeId: 'n3', prop: 'text' }, path: ['Card', 'Text'] },
        {
          destination: { kind: 'prop', owner: { kind: 'page', id: 'home' }, nodeId: '/Users/host/n', prop: 'text' },
          path: ['Home', 'Text']
        }
      ]
    });
    expect(turn.result!.locations).toEqual([
      {
        destination: { kind: 'prop', owner: { kind: 'page', id: 'home' }, nodeId: 'n1', prop: 'items', itemId: 'i1', field: 'title' },
        path: ['Home', 'Features', 'Content', 'Items', 'First', 'Title']
      },
      {
        destination: { kind: 'prop', owner: { kind: 'shell', id: 'footer' }, nodeId: 'f1', prop: 'text' },
        path: ['Shared footer', 'Copyright in …']
      },
      { destination: { kind: 'pageSeo', pageId: 'home', field: 'title' }, path: ['Home', 'Search & sharing', 'Title'] },
      { destination: { kind: 'site', field: 'name' }, path: ['Site details', 'Name'] },
      { destination: { kind: 'colors', scheme: 'dark', token: 'primary' }, path: ['Colors', 'Primary'] }
    ]);
    expect(readAiTurnEvent({ kind: 'turn', turn })).toEqual({ kind: 'turn', turn });
    // Nothing the guest could open: no list at all.
    expect(
      ended({ locations: [{ destination: { kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' }, path: ['Title'] }] })
        .result
    ).not.toHaveProperty('locations');
  });

  it('offers a question’s library images by ID and name, never a document', () => {
    const asking: ChatMessage = {
      ...base,
      questions: [
        {
          id: 'q1',
          text: 'Which photo?',
          choices: [],
          images: [
            { assetId: 'img-1', name: 'Hero' },
            { assetId: 'img-2', name: 'Hero' },
            { assetId: 'doc-1', name: 'Menu', kind: 'document', format: 'PDF' }
          ]
        }
      ]
    };
    const turn = liveAiTurn('x', asking, 'awaiting-input', scrub);
    expect(turn.question).toEqual({
      id: 'q1',
      text: 'Which photo?',
      choices: [],
      images: [
        { assetId: 'img-1', name: 'Hero' },
        { assetId: 'img-2', name: 'Hero' }
      ]
    });
    expect(readAiTurnEvent({ kind: 'turn', turn })).toEqual({ kind: 'turn', turn });
    expect(
      liveAiTurn('x', { ...base, questions: [{ id: 'q1', text: 'Which?', choices: ['A'] }] }, 'awaiting-input', scrub).question
    ).not.toHaveProperty('images');
  });

  it('shows a guest the line under each described choice, scrubbed, and nothing when no choice has one (#2537)', () => {
    const asking: ChatMessage = {
      ...base,
      questions: [
        {
          id: 'q1',
          text: 'How?',
          choices: ['A Collection', 'Pages'],
          choiceDescriptions: ['Entries in /Users/host/site/collections', null]
        }
      ]
    };
    const turn = liveAiTurn('x', asking, 'awaiting-input', scrub);
    expect(turn.question).toEqual({
      id: 'q1',
      text: 'How?',
      choices: ['A Collection', 'Pages'],
      choiceDescriptions: ['Entries in …/site/collections', null]
    });
    expect(readAiTurnEvent({ kind: 'turn', turn })).toEqual({ kind: 'turn', turn });
    expect(
      liveAiTurn('x', { ...base, questions: [{ id: 'q1', text: 'Which?', choices: ['A'] }] }, 'awaiting-input', scrub).question
    ).not.toHaveProperty('choiceDescriptions');
  });

  it('is refused by the guest when a change, a location or an image is not one a turn holds', () => {
    const turn = ended({ changes: [{ label: 'Heading', pageId: 'home' }] });
    const withResult = (result: Record<string, unknown>) => ({ kind: 'turn', turn: { ...turn, result: { ...turn.result, ...result } } });
    const withQuestion = (question: Record<string, unknown>) => ({
      kind: 'turn',
      turn: { ...turn, result: null, status: 'awaiting-input', question: { id: 'q1', text: 'Which?', choices: [], ...question } }
    });
    const prop = { kind: 'prop', owner: { kind: 'page', id: 'home' }, nodeId: 'n1', prop: 'title' };
    const long = 'x'.repeat(129);
    for (const bad of [
      withResult({ changes: [{ label: 'Heading', pageId: 'home', shell: 'header' }] }),
      withResult({ changes: [{ label: 'Heading', shell: 'header' }] }),
      withResult({ changes: [{ label: 'Heading', shell: 'sidebar', nodeId: 'n1' }] }),
      withResult({ changes: [{ label: 'Heading', nodeId: 'n1' }] }),
      withResult({ changes: [{ label: 'Heading', pageId: long }] }),
      withResult({ changes: [{ label: 'Heading', pageId: 'home', operations: ['x'] }] }),
      withResult({ changes: [{ label: 'Heading', collectionId: 'blog' }] }),
      withResult({ locations: [] }),
      withResult({ locations: [{ destination: prop, path: [] }] }),
      withResult({ locations: [{ destination: { ...prop, owner: { kind: 'component', id: 'card' } }, path: ['Card'] }] }),
      withResult({ locations: [{ destination: { ...prop, owner: { kind: 'shell', id: 'sidebar' } }, path: ['Side'] }] }),
      withResult({ locations: [{ destination: { ...prop, owner: { kind: 'page', id: 'home', extra: 1 } }, path: ['Title'] }] }),
      withResult({ locations: [{ destination: { ...prop, itemId: 'i1' }, path: ['Title'] }] }),
      withResult({ locations: [{ destination: { ...prop, nodeId: long }, path: ['Title'] }] }),
      withResult({ locations: [{ destination: { ...prop, value: 'secret' }, path: ['Title'] }] }),
      withResult({ locations: [{ destination: { kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' }, path: ['Title'] }] }),
      withResult({ locations: Array.from({ length: 9 }, () => ({ destination: prop, path: ['Title'] })) }),
      withResult({ locations: [{ destination: prop, path: Array.from({ length: 11 }, () => 'a') }] }),
      withQuestion({ images: [] }),
      withQuestion({ images: [{ assetId: '', name: 'Hero' }] }),
      withQuestion({ images: [{ assetId: 'img-1' }] }),
      withQuestion({ images: Array.from({ length: 5 }, (_, i) => ({ assetId: `img-${i}`, name: 'Hero' })) }),
      // Lines under choices line up with them, and say something.
      withQuestion({ choices: ['A', 'B'], choiceDescriptions: ['One'] }),
      withQuestion({ choices: ['A'], choiceDescriptions: [null] }),
      withQuestion({ choices: ['A'], choiceDescriptions: [''] }),
      withQuestion({ choices: ['A'], choiceDescriptions: [3] }),
      withQuestion({ choices: ['A'], choiceDescriptions: 'One' }),
      withQuestion({ choices: ['A'], choiceDescriptions: 'O' }),
      withQuestion({ choices: ['A', 'B'], choiceDescriptions: ['One', ''] })
    ])
      expect(readAiTurnEvent(bad), JSON.stringify(bad)).toBeNull();
  });
});
