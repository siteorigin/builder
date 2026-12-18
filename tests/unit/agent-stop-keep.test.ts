/**
 * Stop and keep (#6943): the author stops a running edit and keeps what it finished. The kept work is checked as the work
 * of a run stopped at a limit is, and the turn ends partial; Stop and undo still rolls everything back, until the end.
 */
import { promises as fs } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AiEvent } from '@shared/api';
import type { AgentLibrary } from '@agent/orchestrator';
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
/** The files requests made that are kept with the project's conversations. */
const madeFiles = async (session: ProjectSession) =>
  (await fs.readdir(session.local(), { recursive: true })).filter((f) => /[\\/]files[\\/]gf.*\.md$/.test(f));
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
    // Its working time is said until it is stopped, and not while what it did is checked and kept (#6942).
    expect(statuses.find((s) => s.status === 'running')).toHaveProperty('workingSince');
    expect(statuses.filter((s) => s.keeping && s.workingSince !== undefined)).toEqual([]);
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

  it('ends partial when the model had said its last word too, never claiming what was still to be checked', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], () => finish('The hero has more room.')], {
      compileAll: async (session) => {
        if (session.revision >= 1) void env.keep();
        return [];
      }
    });
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(result?.summary).toMatch(/^This request was stopped before it finished\. The changes so far are checked and kept/);
    expect(env.adapter.requests).toHaveLength(2);
  });

  it('measures again, in time of its own, a page its final check ran out of time for as it was stopped', async () => {
    const measured = new Set<string>();
    const env = await setup((e) => [() => [gap('s1', e.session)], () => finish('The hero has more room.')], {
      inspectLayout: async (pageId, width) => {
        if (sessionOf(env).revision < 1) return clean(width);
        // The request's own time is up for the first look at each page; the one after it finds what the change broke.
        const first = !measured.has(`${pageId} ${width}`);
        measured.add(`${pageId} ${width}`);
        if (!first) return wide(width);
        void env.keep();
        throw new Error('The request reached its time limit.');
      }
    });
    const before = JSON.stringify(home(env.session));
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'failed', canUndo: false });
    expect(result?.summary).toMatch(/^This request was stopped, and the changes so far caused problems in the preview\./);
    expect(JSON.stringify(home(env.session))).toBe(before);
  });

  it('keeps the changes without the version and the review edition still to be made after them, and says so', async () => {
    const captured: string[] = [];
    const env = await setup(
      (e) => [
        () => [call('v', 'save_version', { name: 'Launch', when: 'after_changes' })],
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [gap('s1', e.session)],
        () => finish('The hero has more room.')
      ],
      {
        compileAll: async (session) => {
          if (session.revision >= 1) void env.keep();
          return [];
        },
        review: {
          reviewEditions: async () => [],
          captureReviewEdition: async (runId) => (captured.push(runId), { ok: false, message: 'Never asked.' })
        }
      }
    );
    const { result } = await env.run(
      'Give the hero more room, save a version called Launch when you are done, then capture a client review edition of Home'
    );
    const sent = env.adapter.requests[2].items.filter((i) => i.kind === 'tool_result').map((i) => JSON.parse(i.content));
    expect(sent.map((r) => r.ok)).toEqual([true, true]);
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(env.session.versionsInfo().list).toEqual([]);
    expect(result?.versionsSaved).toBeUndefined();
    expect(captured).toEqual([]);
    expect(result?.checks?.map((c) => c.text).join('\n')).toMatch(/“?"?Launch"?”? was not saved/);
    expect(result?.checks?.map((c) => c.text).join('\n')).toMatch(/The client review edition was not captured/);
  });

  it('inserts no saved component whose page was still being measured', async () => {
    const inserted: string[] = [];
    const library: AgentLibrary = {
      list: async () => [
        {
          id: 'saved_est',
          digest: 'b'.repeat(24),
          name: 'Estimator',
          role: 'section',
          kind: 'managed',
          code: false,
          savedAt: '2026-11-01T00:00:00.000Z',
          from: 'Sunny Roofs'
        }
      ],
      save: async () => ({ ok: false, message: 'Never asked.' }),
      insert: async (_run, id, _digest, _place, revision) => {
        inserted.push(id);
        return { ok: true, name: 'Estimator', definitionId: 'def_x', nodeId: 'n_x', revision };
      }
    };
    let measuring = 0;
    const env = await setup(
      (e) => [
        () => [gap('s1', e.session)],
        () => [
          call('i', 'insert_saved_component', {
            savedId: 'saved_est',
            digest: 'b'.repeat(24),
            expectedRevision: e.session.revision,
            pageId: '/about/'
          })
        ]
      ],
      {
        library,
        inspectLayout: async (pageId, width) => {
          if (pageId !== home(sessionOf(env)).id && !measuring++) void env.keep();
          return clean(width);
        }
      }
    );
    const { result } = await env.run('More room for the hero, then insert the Estimator from my library on the About page');
    expect(measuring).toBeGreaterThan(0);
    expect(inserted).toEqual([]);
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(result?.changes).toHaveLength(1);
  });

  it('calls off a lookup that changes nothing at once, however slow it is', async () => {
    const env = await setup((e) => [() => [gap('s1', e.session)], () => [call('b1', 'update_site_brand', { headingFont: 'Montserrat' })]], {
      fontLibrary: () => ({
        add: async () => ({ ok: false, message: 'Never asked.' }),
        // Answers only once it is called off.
        fontsource: (signal) =>
          new Promise((r) => {
            signal.addEventListener('abort', () => r({ ok: false, message: 'Canceled' }), { once: true });
            void env.keep();
          })
      })
    });
    const { result } = await env.run('Give the hero more room and use Montserrat for the headings');
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(result?.changes).toHaveLength(1);
  });

  it('lists what a change that failed part way had landed, which is kept with the rest', async () => {
    const listing = (id: string, family: string) => ({
      id,
      family,
      category: 'sans-serif',
      subsets: ['latin'],
      italic: false,
      weights: [400, 700],
      variable: false
    });
    const env = await setup(() => [() => [call('b1', 'update_site_brand', { headingFont: 'Montserrat', bodyFont: 'Poppins' })]], {
      fontLibrary: (session) => ({
        fontsource: async () => ({ ok: true, families: [listing('montserrat', 'Montserrat'), listing('poppins', 'Poppins')] }),
        add: async (runId, ref) => {
          if (ref.id === 'poppins') {
            void env.keep();
            return { ok: false, message: 'Poppins could not be downloaded.' };
          }
          // A change of the run's, standing in for the font's files.
          const ops = [{ type: 'page.create' as const, title: 'Montserrat', route: '/montserrat/' }];
          await session.apply({ operations: ops }, { label: 'Add font', source: 'ai', runId, history: false });
          return { ok: true, family: 'Montserrat', stack: "'Montserrat', sans-serif", ops };
        }
      })
    });
    const { result } = await env.run('Use Montserrat for the headings and Poppins for the text');
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(pageAtRoute(env.session.state, '/montserrat/')).toBeDefined();
    expect(result?.changes.map((c) => c.label).join('\n')).toMatch(/Montserrat/);
  });

  it('keeps a file it made when nothing else changed, unless Stop and undo follows before it has ended', async () => {
    const file = () => call('d1', 'create_download', { filename: 'checklist', format: 'md', content: '# Launch\n' });
    const kept = await setup((e) => [() => [file()], silent(() => void e.keep())]);
    const ended = await kept.run('Give me a launch checklist I can download');
    expect(ended.result).toMatchObject({ status: 'no-changes', files: [expect.objectContaining({ name: 'checklist.md' })] });
    // Unfinished, so it can be carried on.
    expect(ended.result).toMatchObject({
      incomplete: true,
      summary: 'This request was stopped before it finished. Reply "continue" to carry on.'
    });
    expect(await madeFiles(kept.session)).toHaveLength(1);
    expect(ended.result?.checks).toContainEqual(expect.objectContaining({ text: 'Stopped before the request was finished, as asked.' }));

    const env = await setup((e) => [() => [file()], silent(() => void e.keep())]);
    const abort = env.session.abortRun.bind(env.session);
    env.session.abortRun = async (...args: Parameters<typeof abort>) => {
      void env.undo();
      return abort(...args);
    };
    const { result } = await env.run('Give me a launch checklist I can download');
    expect(result).toMatchObject({ status: 'cancelled', summary: 'Stopped.' });
    expect(result?.files).toBeUndefined();
  });

  it('takes back the file too when Stop and undo comes as it is being written', async () => {
    const env = await setup((e) => [
      () => [call('d1', 'create_download', { filename: 'checklist', format: 'md', content: '# Launch\n' })],
      silent(() => void e.keep())
    ]);
    const queued = env.orch as unknown as { queueFileChange(change: () => Promise<unknown>): Promise<unknown> };
    const queue = queued.queueFileChange.bind(env.orch);
    const abort = env.session.abortRun.bind(env.session);
    env.session.abortRun = async (...args: Parameters<typeof abort>) => {
      const r = await abort(...args);
      // Its turn among the conversation's file changes comes once the project is let go of.
      queued.queueFileChange = (change) =>
        queue(async () => {
          queued.queueFileChange = queue;
          void env.undo();
          return change();
        });
      return r;
    };
    const { result } = await env.run('Give me a launch checklist I can download');
    expect(result).toMatchObject({ status: 'cancelled', summary: 'Stopped.' });
    expect(result?.files).toBeUndefined();
    expect(result?.checks).toBeUndefined();
    expect(result?.incomplete).toBeUndefined();
    // Nor is it left in the project's chat history.
    expect(await madeFiles(env.session)).toEqual([]);
  });

  it('ends partial when it comes as the checked changes are being kept, without the version to save after them', async () => {
    const env = await setup((e) => [
      () => [call('v', 'save_version', { name: 'Launch', when: 'after_changes' })],
      () => [gap('s1', e.session)],
      () => finish('The hero has more room, and Launch is saved.')
    ]);
    const complete = env.session.completeRunWithVersions!.bind(env.session);
    env.session.completeRunWithVersions = (...args: Parameters<typeof complete>) => {
      void env.keep();
      return complete(...args);
    };
    const { result } = await env.run('Give the hero more room, then save a version called Launch when you are done');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(result?.summary).toMatch(/^This request was stopped before it finished\. The changes so far are checked and kept/);
    expect(result?.changes).toHaveLength(1);
    expect(env.session.versionsInfo().list).toEqual([]);
    expect(result?.checks?.map((c) => c.text)).toContainEqual(expect.stringMatching(/"Launch" was not saved: the request was stopped/));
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
    const asked = Date.now();
    const { result } = await env.run('Give the hero more room');
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(env.adapter.requests).toHaveLength(2);
    // At once, not once the wait is over.
    expect(Date.now() - asked).toBeLessThan(10_000);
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
