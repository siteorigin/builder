/**
 * Stop and keep (#6943): the author stops a running edit and keeps what it finished. The kept work is checked as the work
 * of a run stopped at a limit is, and the turn ends partial; Stop and undo still rolls everything back, until the end.
 */
import { describe, expect, it } from 'vitest';
import type { AiEvent } from '@shared/api';
import type { ModelEvent } from '@agent/types';
import { STOPPED_ANSWER } from '@agent/orchestrator-prompts';
import type { ChatRecord } from '@agent/learning';
import type { ProjectSession } from '../../src/main/project/session';
import { type SetupOptions, type Turn, call, calls, finish, pageAtRoute, setup as open, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const clean = (width: number) => ({ viewportWidth: width, documentWidth: width, issues: [] });
const wide = (width: number) => ({
  viewportWidth: width,
  documentWidth: width + 130,
  issues: [{ kind: 'horizontal-overflow', message: `The page is ${width + 130}px wide.` }]
});
const home = (s: ProjectSession) => s.state.pages[s.state.site.homePageId];
const gap = (id: string, session: ProjectSession, token = 'space.lg', nodeIndex = 0): ModelEvent =>
  call(id, 'apply_operations', {
    expectedRevision: session.revision,
    operations: [
      {
        type: 'node.setStyle',
        owner: { kind: 'page', id: home(session).id },
        nodeId: home(session).rootIds[nodeIndex],
        scope: 'base',
        property: 'paddingBlock',
        value: { token }
      }
    ]
  });
const until = async (done: () => unknown) => {
  for (let i = 0; !done(); i++) {
    if (i > 2000) throw new Error('never came');
    await new Promise((r) => setTimeout(r, 2));
  }
};

/** The harness's own setup, with the request under way stopped either way by its ID. */
async function setup(turns: (env: Env) => Turn[], opts: SetupOptions = {}) {
  const env = {} as Env;
  const made = await open(turns(env), { inspectLayout: async (_p, width) => clean(width), ...opts });
  Object.assign(env, made, {
    runId: () => made.events.find((e) => e.kind === 'status')!.runId,
    keep: () => made.orch.stopRun(env.runId(), 'keep'),
    undo: () => made.orch.stopRun(env.runId()),
    statuses: () => made.events.filter((e) => e.kind === 'status')
  });
  return env;
}
type Env = Awaited<ReturnType<typeof open>> & {
  runId(): string;
  keep(): ReturnType<Awaited<ReturnType<typeof open>>['orch']['stopRun']>;
  undo(): ReturnType<Awaited<ReturnType<typeof open>>['orch']['stopRun']>;
  statuses(): AiEvent[];
};
/** A turn that never answers, until it is stopped: `asked` is called once the model has the request. */
const silent = (asked: () => void): Turn => {
  return () => {
    asked();
    return new Promise<ModelEvent[]>((r) => setTimeout(() => r(finish('Too late.')), 20));
  };
};

describe('Stop and keep (#6943)', () => {
  it('ends partial while the model answers, with its changes checked and kept as one undoable step', async () => {
    const inspected: Array<[string, number]> = [];
    let stopping: Promise<unknown> | undefined;
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => void (stopping = e.keep()))], {
      inspectLayout: async (pageId, width) => (inspected.push([pageId, env0().session.revision]), clean(width))
    });
    function env0() {
      return env;
    }
    const before = JSON.stringify(home(env.session));
    const entries = env.session.historyInfo().entries.length;
    const { runId, result } = await env.run('Give the hero more room');
    expect(await stopping).toEqual({ stopped: true, status: 'partial' });
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(result?.error).toBeUndefined();
    expect(result?.summary).toBe(
      'This request was stopped before it finished. The changes so far are checked and kept, and you can undo them in one step. Reply "continue" to carry on.'
    );
    expect(result?.changes).toHaveLength(1);
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: 'Stopped before the request was finished, as asked.',
      remaining: true,
      stop: true
    });
    // Measured as the run left it, and nothing more was asked of the model.
    expect(inspected).toContainEqual([home(env.session).id, 1]);
    expect(env.adapter.requests).toHaveLength(2);
    // Never said to be undone, and told to the editor until it ends.
    const statuses = env.statuses();
    expect(statuses.some((s) => s.status === 'stopping')).toBe(false);
    expect(statuses.filter((s) => s.keeping).map((s) => s.status)).toEqual(['running', 'validating']);
    expect(statuses.at(-1)).toMatchObject({ status: 'partial' });
    expect(statuses.at(-1)).not.toHaveProperty('keeping');
    expect(JSON.stringify(home(env.session))).not.toBe(before);
    expect(env.session.historyInfo().entries).toHaveLength(entries + 1);
    expect(env.session.historyInfo().entries.at(-1)?.label).toBe('AI (partial): Give the hero more room');
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(JSON.stringify(home(env.session))).toBe(before);
  });

  it('carries the request on with Continue', async () => {
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      silent(() => void e.keep()),
      () => [gap('s2', e.session, 'space.xl')],
      () => finish('More room now.')
    ]);
    expect((await env.run('Give the hero more room')).result).toMatchObject({ status: 'partial', incomplete: true });
    const { result } = await env.run('Continue');
    expect(result).toMatchObject({ status: 'completed', summary: 'More room now.' });
    expect(env.session.historyInfo().entries).toHaveLength(2);
  });

  it('undoes the changes, and says why, when they broke a page in the preview', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => void e.keep())], {
      inspectLayout: async (_p, width) => (sessionOf(env).revision >= 1 ? wide(width) : clean(width))
    });
    const before = JSON.stringify(home(env.session));
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'failed', canUndo: false });
    expect(result?.incomplete).toBeUndefined();
    expect(result?.summary).toMatch(/^This request was stopped, and the changes so far caused problems in the preview\./);
    expect(result?.summary).toMatch(/restored to how it was before this request/);
    expect(result?.checks?.some((c) => c.status === 'issue' && /desktop width on Home/.test(c.text))).toBe(true);
    expect(env.adapter.requests).toHaveLength(2);
    expect(JSON.stringify(home(env.session))).toBe(before);
    expect(env.session.historyInfo().entries).toHaveLength(0);
  });

  it('undoes the changes, and names each error, when they do not build', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => void e.keep())], {
      compileAll: async (session) =>
        session.revision >= 1
          ? [{ severity: 'error', code: 'COMPILE', message: 'Hero does not build.', owner: { kind: 'component', id: 'c' } }]
          : []
    });
    const before = JSON.stringify(home(env.session));
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'failed', canUndo: false });
    expect(result?.summary).toMatch(/^This request was stopped, and the changes so far had errors\. The project was restored/);
    expect(result?.checks).toContainEqual({ status: 'issue', text: 'Hero does not build.' });
    expect(JSON.stringify(home(env.session))).toBe(before);
  });

  it('is undone all the same when Stop and undo follows, while the changes are checked', async () => {
    let checking = false;
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => void e.keep())], {
      inspectLayout: (_p, width) => {
        if (sessionOf(env).revision < 1) return Promise.resolve(clean(width));
        checking = true;
        return new Promise(() => undefined);
      }
    });
    const before = JSON.stringify(home(env.session));
    const pending = env.run('Give the hero more room');
    await until(() => checking);
    expect(await env.undo()).toEqual({ stopped: true, status: 'cancelled' });
    const { result } = await pending;
    expect(result).toMatchObject({ status: 'cancelled', canUndo: false });
    expect(env.statuses().findLast((s) => s.status === 'stopping')).not.toHaveProperty('keeping');
    expect(JSON.stringify(home(env.session))).toBe(before);
    expect(env.session.historyInfo().entries).toHaveLength(0);
  });

  it('is undone when Stop and undo comes as its changes are being kept', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => void e.keep())]);
    const before = JSON.stringify(home(env.session));
    const commit = env.session.completeRun.bind(env.session);
    env.session.completeRun = (...args: Parameters<typeof commit>) => {
      const kept = commit(...args);
      void env.undo();
      return kept;
    };
    const { result } = await env.run('Give the hero more room');
    expect(result?.status).toBe('cancelled');
    expect(JSON.stringify(home(env.session))).toBe(before);
    expect(env.session.historyInfo().entries).toHaveLength(0);
  });

  it('ends as any stopped request when nothing has changed yet, never saying it is undoing', async () => {
    const env = await setup((e) => [() => [call('r1', 'read_project', {})], silent(() => void e.keep())]);
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'cancelled', summary: 'Stopped.', canUndo: false });
    expect(env.statuses().some((s) => s.status === 'stopping')).toBe(false);
    expect(env.session.historyInfo().entries).toHaveLength(0);
    // The project is free again.
    expect((await env.session.apply({ operations: [{ type: 'page.create', title: 'Mine' }] }, { label: 'Mine', source: 'user' })).ok).toBe(
      true
    );
  });

  it('keeps what landed and makes none of the calls after it', async () => {
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => [
        calls(
          ['p1', 'apply_operations', { expectedRevision: 1, operations: [{ type: 'page.create', title: 'Prices', route: '/prices/' }] }],
          ['p2', 'apply_operations', { expectedRevision: 2, operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }]
        )
      ]
    ]);
    const apply = env.session.apply.bind(env.session);
    env.session.apply = async (...args: Parameters<typeof apply>) => {
      // Asked for while the page is being saved: that change lands, and is recorded.
      if (args[0].operations.some((o) => o.type === 'page.create')) void env.keep();
      return apply(...args);
    };
    const { result } = await env.run('Add a Prices page and a Team page');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(pageAtRoute(env.session.state, '/prices/')).toBeDefined();
    expect(pageAtRoute(env.session.state, '/team/')).toBeUndefined();
    expect(result?.changes.map((c) => c.label).join('\n')).toMatch(/Prices/);
    expect(env.adapter.requests).toHaveLength(2);
  });

  it('never lands a change still being prepared, and keeps the ones before it', async () => {
    let measuring = 0;
    const env = await setup(
      (e) => [
        () => [gap('s1', e.session)],
        () => [
          call('p1', 'apply_operations', { expectedRevision: 1, operations: [{ type: 'page.update', pageId: about(e), title: 'New' }] })
        ]
      ],
      {
        inspectLayout: async (pageId, width) => {
          // The second change's page is measured before the change is made: the stop comes then.
          if (pageId !== home(sessionOf(env)).id && !measuring++) void env.keep();
          return clean(width);
        }
      }
    );
    function about(e: Env) {
      return Object.values(e.session.state.pages).find((p) => p.id !== home(e.session).id)!.id;
    }
    const title = env.session.state.pages[about(env)].title;
    const { result } = await env.run('More room, and rename the other page');
    expect(measuring).toBeGreaterThan(0);
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(result?.changes).toHaveLength(1);
    expect(env.session.state.pages[about(env)].title).toBe(title);
  });

  it('never rolls the work back for a change that fails as it is stopped, however often it failed before', async () => {
    const bad = { expectedRevision: 1, operations: [{ type: 'page.update', pageId: 'nope', title: 'X' }] };
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => [call('f1', 'apply_operations', bad)],
      () => [call('f2', 'apply_operations', bad)]
    ]);
    let applied = 0;
    const apply = env.session.apply.bind(env.session);
    env.session.apply = async (...args: Parameters<typeof apply>) => {
      if (++applied === 3) void env.keep();
      return apply(...args);
    };
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(env.session.historyInfo().entries).toHaveLength(1);
  });

  it('settles a waiting question, and keeps the changes made before it', async () => {
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => [call('q1', 'request_clarification', { question: 'Which tone?', choices: ['Warm', 'Cool'] })]
    ]);
    const pending = env.run('Give the hero more room');
    await until(() => env.statuses().at(-1)?.status === 'awaiting-input');
    expect(await env.keep()).toEqual({ stopped: true, status: 'partial' });
    const { result } = await pending;
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(env.adapter.requests).toHaveLength(2);
    expect(
      env
        .statuses()
        .filter((s) => s.keeping)
        .map((s) => s.status)
    ).toEqual(['running', 'validating']);
  });

  it('never takes the stop as the author’s consent, or as a wider scope', async () => {
    const answers: string[] = [];
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => [call('q1', 'request_clarification', { question: 'May I change the whole site?', choices: [], widenScope: true })]
    ]);
    const pending = env.run('Give the hero more room', { scope: 'page' });
    await until(() => env.statuses().at(-1)?.status === 'awaiting-input');
    const run = (env.orch as unknown as { runs: Map<string, { pendingQuestion: { resolve(a: string): void } }> }).runs.get(env.runId())!;
    const resolve = run.pendingQuestion.resolve;
    run.pendingQuestion.resolve = (a) => (answers.push(a), resolve(a));
    await env.keep();
    const { result } = await pending;
    expect(answers).toEqual([STOPPED_ANSWER]);
    expect(result?.status).toBe('partial');
    const asked = env.events.findLast((e) => e.kind === 'message')?.message?.questions?.[0];
    expect(asked).toBeDefined();
    expect(asked?.answered).toBeUndefined();
  });

  it('finishes as it would have when the model had said its last word, and the checks find nothing to fix', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], () => finish('The hero has more room.')], {
      compileAll: async (session) => {
        if (session.revision >= 1) void env.keep();
        return [];
      }
    });
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'completed', summary: 'The hero has more room.', canUndo: true });
    expect(result?.incomplete).toBeUndefined();
  });

  it('asks the model for no repair once stopped, and undoes what it would have had to fix', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], () => finish('The hero has more room.'), () => finish('Never asked.')], {
      compileAll: async (session) => {
        if (session.revision < 1) return [];
        void env.keep();
        return [{ severity: 'error', code: 'COMPILE', message: 'Hero does not build.', owner: { kind: 'component', id: 'c' } }];
      }
    });
    const { result } = await env.run('Give the hero more room');
    expect(env.adapter.requests).toHaveLength(2);
    expect(result).toMatchObject({ status: 'failed', canUndo: false });
    expect(result?.summary).toMatch(/^This request was stopped, and the changes so far had errors\./);
    expect(env.session.historyInfo().entries).toHaveLength(0);
  });

  it('keeps the changes when it comes during a wait to ask the provider again', async () => {
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => {
        setTimeout(() => void e.keep(), 5);
        return [{ type: 'error', code: 'rate_limit', message: 'Slow down.', retryAfterMs: 60_000 }];
      }
    ]);
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(env.adapter.requests).toHaveLength(2);
  });

  it('keeps the changes when the provider fails as it comes', async () => {
    const env = await setup((e) => [
      () => [gap('s1', e.session)],
      () => {
        void e.keep();
        return [{ type: 'error', code: 'auth', message: 'Bad key.' }];
      }
    ]);
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(result?.repair).toBeUndefined();
  });

  it('stops a question as ever', async () => {
    const env = await setup((e) => [silent(() => void e.keep())]);
    const { result } = await env.run('What is on this page?', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'cancelled' });
  });

  it('says once that it was stopped, and to keep its changes, in a recording', async () => {
    const records: ChatRecord[] = [];
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => (void e.keep(), void e.keep()))], {
      learning: () => ({ record: (_c, r) => void records.push(r) })
    });
    await env.run('Give the hero more room');
    expect(records.filter((r) => r.type === 'stop')).toEqual([expect.objectContaining({ type: 'stop', keep: true })]);
  });

  it('ignores Stop and keep once the request is being undone', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], silent(() => (void e.undo(), void e.keep()))]);
    const before = JSON.stringify(home(env.session));
    const { result } = await env.run('Give the hero more room');
    expect(result?.status).toBe('cancelled');
    expect(env.statuses().some((s) => s.keeping)).toBe(false);
    expect(JSON.stringify(home(env.session))).toBe(before);
  });
});

/** The session of an environment its own options read: they are called once it is made. */
function sessionOf(env: { session: ProjectSession }): ProjectSession {
  return env.session;
}
