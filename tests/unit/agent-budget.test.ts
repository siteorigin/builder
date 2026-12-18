/** Run budgets and limits, tool definitions and operation reach, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it, vi } from 'vitest';
import { expectWithinMs } from './helpers/calibrated-ms';
import { SAYS_DEVELOPER_MODE } from '@pipeline/developer-mode';
import { createStarterState } from '@catalogue/starters';
import type { CanonicalModelRequest, ModelEvent, ToolDefinition } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { compileProject } from '../../src/main/compile';
import { LIMITS, plainFailure, repeatedFailureSummary } from '@agent/orchestrator';
import { toolDefinitions } from '@agent/tools';
import { checkAuthority, OP_REACH, type Authority } from '@agent/scope';
import { OPERATION_SCHEMAS, type EditOperation, type OperationType } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { subtreeIds } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { managedStarter } from './fixtures/agent-designs';
import { setup, call, calls, finish, type Turn, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('run budget, parallel calls and validation', () => {
  const create = (title: string, rev: number) => ({ expectedRevision: rev, operations: [{ type: 'page.create', title }] });
  /** A window the turn budget runs out well inside: a whole-site request's tools alone are about 87,000 tokens. */
  const ROOMY = { contextWindowTokens: 128_000 };
  const readTurns = (n: number): Turn[] =>
    Array.from({ length: n }, (_, i) => () => [call(`r${i}`, 'read_project', i % 2 ? { sections: ['tokens'] } : {})]);

  it('runs parallel read calls but only one mutation per model turn', async () => {
    let homeId = '';
    let teamAfterFirstTurn: boolean | null = null;
    const { session, run, adapter } = await setup([
      // m2 carries the revision m1 produces, so it would succeed if it were (wrongly) executed.
      () => [
        calls(
          ['r1', 'read_project', {}],
          ['r2', 'read_page', { pageId: homeId }],
          ['m1', 'apply_operations', create('About us', 0)],
          ['m2', 'apply_operations', create('Team', 1)]
        )
      ],
      () => {
        teamAfterFirstTurn = Object.values(session.state.pages).some((p) => p.title === 'Team');
        // Deferred again, then sent alone: a deferral is never counted as a failure.
        return [calls(['m3', 'apply_operations', create('Team', 1)], ['m4', 'apply_operations', create('Team', 1)])];
      },
      () => [call('m5', 'apply_operations', create('Team', 2))],
      () => finish('Added two pages.')
    ]);
    homeId = session.state.site.homePageId;
    const { result } = await run('Add blank About us and Team pages');
    expect(result?.status).toBe('completed');
    expect(teamAfterFirstTurn).toBe(false);
    const titles = Object.values(session.state.pages).map((p) => p.title);
    expect(titles.filter((t) => t === 'About us')).toHaveLength(1);
    expect(titles.filter((t) => t === 'Team')).toHaveLength(2);
    const results = adapter.requests[1].items.filter((i) => i.kind === 'tool_result') as Array<{
      callId: string;
      content: string;
      isError?: boolean;
    }>;
    expect(results.map((r) => r.callId)).toEqual(['r1', 'r2', 'm1', 'm2']);
    expect(results.slice(0, 3).every((r) => !r.isError)).toBe(true);
    expect(results[3].isError).toBe(true);
    expect(results[3].content).toContain('ONE_CHANGE_PER_TURN');
    // A step is not a turn of the conversation: the model is told to carry on, not to wait for the user.
    expect(JSON.parse(results[3].content).error.message).toMatch(/next step.*needs no reply|needs no reply.*next step/);
    expect(result?.summary).toBe('Added two pages.');
  });

  it('keeps valid work as an undoable group when the turn budget runs out', async () => {
    const { session, run } = await setup([() => [call('p1', 'apply_operations', create('Pricing', 0))], ...readTurns(LIMITS.modelTurns)], {
      capabilities: ROOMY
    });
    const before = session.historyInfo().entries.length;
    const { runId, result } = await run('Build a big site');
    expect(result?.status).toBe('partial');
    expect(result?.incomplete).toBe(true);
    expect(result?.error).toBe('turn limit');
    expect(result?.summary).toMatch(/continue/i);
    expect(result?.canUndo).toBe(true);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(true);
    expect(session.historyInfo().entries.length).toBe(before + 1);
    expect(session.historyInfo().entries.at(-1)?.label).toBe('AI (partial): Build a big site');
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(false);
  });

  it('reverts at the budget when the work so far does not build', async () => {
    const { session, run } = await setup([() => [call('p1', 'apply_operations', create('Pricing', 0))], ...readTurns(LIMITS.modelTurns)], {
      capabilities: ROOMY,
      compileAll: async (s) =>
        Object.values(s.state.pages).some((p) => p.title === 'Pricing')
          ? [{ severity: 'error', code: 'COMPILE', message: 'Pricing page: broken' }]
          : []
    });
    const { result } = await run('Build a big site');
    expect(result?.status).toBe('failed');
    expect(result?.error).toBe('turn limit');
    expect(result?.summary).toMatch(/changes so far had errors/);
    expect(result?.incomplete).toBeFalsy();
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(false);
  });

  it('uses the adapter output budget and retries a cut-off turn with a request for smaller steps', async () => {
    // A window with room for the whole output budget beside the general tools, whatever they add.
    const { session, run, adapter } = await setup(
      [
        () => [{ type: 'done', stopReason: 'max_tokens', text: '', toolCalls: [] }],
        () => [call('p1', 'apply_operations', create('Gallery', 0))],
        () => finish('Added a gallery page.')
      ],
      { capabilities: { contextWindowTokens: 200_000 } }
    );
    const { result } = await run('Add a blank gallery page');
    expect(result?.status).toBe('completed');
    expect(Object.values(session.state.pages).some((p) => p.title === 'Gallery')).toBe(true);
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toMatch(/smaller/);
    // The cut-off turn is not replayed.
    expect(adapter.requests[1].items.filter((i) => i.kind === 'assistant')).toHaveLength(0);
    expect(adapter.requests[0].maxOutputTokens).toBe(32000);
  });

  it('gives up after repeated cut-off turns, but a normal turn resets the count', async () => {
    const cut = (): ModelEvent[] => [{ type: 'done', stopReason: 'max_tokens', text: '', toolCalls: [] }];
    const ok = await setup([cut, cut, () => [call('r1', 'read_project', {})], cut, cut, () => finish('Nothing to change.')]);
    expect((await ok.run('Look around')).result?.status).toBe('no-changes');
    const bad = await setup([cut, cut, cut, () => finish('Unreachable.')]);
    const { result } = await bad.run('Look around');
    expect(result?.status).toBe('failed');
    expect(result?.error).toBe('truncated');
    expect(bad.adapter.requests).toHaveLength(3);
  });

  it('keeps valid work when the tool-call budget runs out mid-turn', async () => {
    const reads = Array.from({ length: LIMITS.toolCalls + 5 }, (_, i): [string, string, unknown] => [`r${i}`, 'read_project', {}]);
    const { session, run } = await setup([() => [call('p1', 'apply_operations', create('Pricing', 0))], () => [calls(...reads)]]);
    const before = session.historyInfo().entries.length;
    const { runId, result } = await run('Build a big site');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, error: 'tool limit', canUndo: true });
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: `Stopped at the limit of ${LIMITS.toolCalls} tool calls before the request was finished.`,
      remaining: true,
      stop: true
    });
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(true);
    expect(session.historyInfo().entries.length).toBe(before + 1);
    expect(session.historyInfo().entries.at(-1)?.label).toBe('AI (partial): Build a big site');
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Pricing')).toBe(false);
  });

  it('stops promptly when stopped during a rate-limit backoff', async () => {
    const env = await setup([
      () => [{ type: 'error', code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs: 15000 }],
      () => finish('Done.')
    ]);
    const { run, orch } = env;
    const { events } = env;
    const started = Date.now();
    const pending = run('Do something');
    // Stop once the backoff has started.
    for (let i = 0; i < 200 && !events.some((e) => e.message?.activities?.some((a) => a.tool === 'provider')); i++)
      await new Promise((r) => setTimeout(r, 10));
    orch.stop();
    const { result } = await pending;
    expect(result?.status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('says the connection came back once a provider retry is answered, not the error beside a check (#6941)', async () => {
    const lost = () => [
      { type: 'error', code: 'network', message: 'Could not reach the provider. Check your network connection.', retryAfterMs: 0 }
    ];
    const { run, events } = await setup([lost, lost, () => finish('Done.')] as Turn[]);
    const { result } = await run('Say hello');
    expect(result?.status).not.toBe('failed');
    const last = [...events].reverse().find((e) => e.message?.activities?.length)?.message;
    // One step for both retries, and none left with the error beside a check.
    expect(last?.activities?.filter((a) => a.tool === 'provider')).toEqual([
      expect.objectContaining({ status: 'done', label: 'The connection to the provider came back.' })
    ]);
  });

  it('marks a provider retry that was never answered as failed, not done', async () => {
    const busy = () => [{ type: 'error', code: 'overloaded', message: 'The provider is overloaded.', retryAfterMs: 0 }];
    const { run, events } = await setup(Array.from({ length: LIMITS.providerRetries + 1 }, () => busy) as Turn[]);
    const { result } = await run('Say hello');
    expect(result?.status).toBe('failed');
    const last = [...events].reverse().find((e) => e.message?.activities?.length)?.message;
    // It says what went wrong, no longer that it is retrying.
    expect(last?.activities?.filter((a) => a.tool === 'provider')).toEqual([
      expect.objectContaining({ status: 'error', label: 'The provider is overloaded.' })
    ]);
  });

  it('keeps a provider retry in progress until the retried request is answered', async () => {
    let whileAsked: unknown;
    const env = await setup([
      () => [{ type: 'error', code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs: 0 }],
      () => {
        const shown = [...env.events].reverse().find((e) => e.message?.activities?.some((a) => a.tool === 'provider'));
        whileAsked = structuredClone(shown?.message?.activities?.find((a) => a.tool === 'provider'));
        return finish('Done.');
      }
    ]);
    await env.run('Do something');
    expect(whileAsked).toMatchObject({ status: 'running', label: expect.stringMatching(/rate limiting requests\. Retrying/) });
  });

  it('keeps one provider step when a retried reply breaks off part way and is asked again', async () => {
    const lost = { type: 'error', code: 'network', message: 'Could not reach the provider.', retryAfterMs: 0 } as const;
    const { run, events } = await setup([() => [lost], () => [{ type: 'text', delta: 'Half' }, lost], () => finish('Done.')]);
    const { result } = await run('Say hello');
    expect(result?.status).not.toBe('failed');
    const last = [...events].reverse().find((e) => e.message?.activities?.length)?.message;
    expect(last?.activities?.filter((a) => a.tool === 'provider')).toEqual([
      expect.objectContaining({ status: 'done', label: 'The connection to the provider came back.' })
    ]);
  });

  /**
   * The real component compiler, plus one project rule the engine does not enforce on its own (a page must
   * have content), so a run can leave the project valid-but-failing and the repair loop has work to do.
   */
  const checkProject = async (s: ProjectSession) => [
    ...(await compileProject(s.state)),
    ...Object.values(s.state.pages)
      .filter((p) => p.rootIds.length === 0)
      .map((p) => ({ severity: 'error' as const, code: 'EMPTY_PAGE', message: `${p.title} has no sections.` }))
  ];
  const pricingPage = (s: ProjectSession) => Object.values(s.state.pages).find((p) => p.title === 'Pricing');

  it('repairs a change that fails validation before finishing (Validating → Repairing)', async () => {
    let session: ProjectSession;
    const env = await setup(
      [
        () => [call('c1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', title: 'Pricing' }] })],
        () => finish('Added a pricing page.'),
        () => [
          call('c2', 'apply_operations', {
            expectedRevision: 1,
            operations: [{ type: 'node.insert', owner: { kind: 'page', id: pricingPage(session)!.id }, componentId: 'pricing.plans' }]
          })
        ],
        () => finish('Added a pricing page with plans.')
      ],
      { compileAll: checkProject }
    );
    session = env.session;
    const { result } = await env.run('Add a pricing page');
    expect(result?.status).toBe('completed');
    expect(result?.summary).toBe('Added a pricing page with plans.');
    expect(pricingPage(session)!.rootIds).toHaveLength(1);
    const repairPrompt = env.adapter.requests[2].items.at(-1) as { kind: string; text: string };
    expect(repairPrompt.kind).toBe('user');
    expect(repairPrompt.text).toMatch(/Validation found new errors[\s\S]*Pricing has no sections/);
    expect(env.events.some((e) => e.kind === 'status' && e.status === 'repairing')).toBe(true);
    expect(result?.validation.join(' ')).toMatch(/build without errors/);
    expect(result?.canUndo).toBe(true);
  });

  it('makes a linked page a draft as asked, with no repair of the links to it: only the website export stops on them (#1633)', async () => {
    let session: ProjectSession;
    const about = () => Object.values(session.state.pages).find((p) => p.title === 'About')!;
    const env = await setup([
      () => [
        call('c1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.update', pageId: about().id, draft: true }] })
      ],
      () => finish('About is a draft now.')
    ]);
    session = env.session;
    expect(session.diagnostics().filter((d) => d.code === 'LINK_TO_DRAFT')).toEqual([]);
    const { result } = await env.run('Keep the About page as a draft for now');
    expect(result?.status).toBe('completed');
    // The site's links to it are listed in Project health, and the run left them and the draft as asked.
    expect(session.diagnostics().filter((d) => d.code === 'LINK_TO_DRAFT').length).toBeGreaterThan(0);
    expect(about().draft).toBe(true);
    expect(env.adapter.requests).toHaveLength(2);
    expect(env.events.some((e) => e.kind === 'status' && e.status === 'repairing')).toBe(false);
  });

  it('treats an error with the same message as one already there, but somewhere else, as new (#132)', async () => {
    const message = 'A link points to a page that does not exist.';
    const at = (nodeId: string) => ({
      severity: 'error' as const,
      code: 'LINK_MISSING',
      message,
      owner: { kind: 'page', id: 'pg_home' },
      nodeId
    });
    const about = (s: ProjectSession) => Object.values(s.state.pages).find((p) => p.route === '/about/')!;
    let session: ProjectSession;
    let repaired = '';
    const env = await setup(
      [
        () => [
          call('c1', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'page.update', pageId: about(session).id, title: 'About the studio' }]
          })
        ],
        () => finish('Retitled it.'),
        (req) => {
          repaired = (req.items.at(-1) as { text: string }).text;
          return [
            call('c2', 'apply_operations', {
              expectedRevision: 1,
              operations: [{ type: 'page.update', pageId: about(session).id, title: 'Our studio' }]
            })
          ];
        },
        () => finish('Retitled it and fixed the new link.')
      ],
      {
        // The project already has the error on n_old; the first title adds the same one on n_new, the second fixes it.
        compileAll: async (s) => [at('n_old'), ...(about(s).title === 'About the studio' ? [at('n_new')] : [])]
      }
    );
    session = env.session;
    const { result } = await env.run('Retitle the about page');
    expect(env.events.some((e) => e.kind === 'status' && e.status === 'repairing')).toBe(true);
    // Only the new one is sent back, with where it is.
    expect(repaired).toMatch(/Validation found new errors/);
    expect(repaired).toContain('node n_new');
    expect(repaired).not.toContain('n_old');
    expect(result?.status).toBe('completed');
    expect(result?.summary).toBe('Retitled it and fixed the new link.');
    expect(result?.validation).toContain('1 pre-existing issue remain.');
  });

  it('treats an error that went from one place and came back at another, same count and message, as new (#132)', async () => {
    const message = 'A link points to a page that does not exist.';
    const at = (nodeId: string) => ({
      severity: 'error' as const,
      code: 'LINK_MISSING',
      message,
      owner: { kind: 'page', id: 'pg_home' },
      nodeId
    });
    const about = (s: ProjectSession) => Object.values(s.state.pages).find((p) => p.route === '/about/')!;
    let session: ProjectSession;
    const env = await setup(
      [
        () => [
          call('c1', 'apply_operations', {
            expectedRevision: 0,
            operations: [{ type: 'page.update', pageId: about(session).id, title: 'About the studio' }]
          })
        ],
        () => finish('Done.'),
        () => finish('Done again.'),
        () => finish('Really done.')
      ],
      { compileAll: async (s) => [at(about(s).title === 'About the studio' ? 'n_new' : 'n_old')] }
    );
    session = env.session;
    const { result } = await env.run('Retitle the about page');
    expect(result?.status).toBe('failed');
    expect(about(session).title).not.toBe('About the studio');
  });

  it('treats a compile error that moved along the same line as new, even with the same message (#132)', async () => {
    const error = (column: number) => ({
      severity: 'error' as const,
      code: 'COMPILE',
      message: 'Card (line 1): Attributes need to be unique',
      site: `src/lib/components/custom/Card.svelte:1:${column}`
    });
    const env = await setup(
      [
        () => [call('c1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', title: 'Pricing' }] })],
        () => finish('Done.'),
        () => finish('Done again.'),
        () => finish('Really done.')
      ],
      { compileAll: async (s) => [error(Object.values(s.state.pages).some((p) => p.title === 'Pricing') ? 21 : 7)] }
    );
    const { result } = await env.run('Add a pricing page');
    // The run never fixed what it moved, so it is rolled back rather than finished with it.
    expect(result?.status).toBe('failed');
    expect(Object.values(env.session.state.pages).some((p) => p.title === 'Pricing')).toBe(false);
  });

  it('reverts when repairs run out (Validating → Repairing → failed)', async () => {
    const { session, run } = await setup(
      [
        () => [call('c1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', title: 'Pricing' }] })],
        () => finish('Done.'),
        () => finish('Done again.'),
        () => finish('Really done.')
      ],
      { compileAll: checkProject }
    );
    const { result } = await run('Add a pricing page');
    expect(result?.status).toBe('failed');
    expect(result?.summary).toMatch(/could not be repaired/);
    expect(pricingPage(session)).toBeUndefined();
  });

  it('reports overflow found by inspect_layout and never claims a check that could not run', async () => {
    let homeId = '';
    let n = 0;
    const env = await setup(
      [
        () => [call('p1', 'apply_operations', create('Wide', 0))],
        () => [
          calls(
            ['i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' }],
            ['i2', 'inspect_layout', { pageId: homeId, viewport: 'tablet' }]
          )
        ],
        () => finish('Added the page.')
      ],
      {
        inspectLayout: async () =>
          ++n === 1
            ? { viewportWidth: 390, issues: [{ kind: 'text-overflow', message: 'Text is wider than its box.' }] }
            : { error: 'The preview is not running.' }
      }
    );
    homeId = env.session.state.site.homePageId;
    const { result } = await env.run('Add a blank wide page');
    expect(result?.status).toBe('completed');
    const v = result!.validation.join(' | ');
    expect(v).toMatch(/overflow.*phone/i);
    expect(v).toMatch(/Couldn.t check the layout at tablet/);
    expect(v).not.toMatch(/Fits the screen/);
    const second = env.adapter.requests[2].items.filter((i) => i.kind === 'tool_result') as Array<{ callId: string; isError?: boolean }>;
    expect(second.find((r) => r.callId === 'i2')?.isError).toBe(true);
  });

  it('measures a page at Wide desktop when the model asks for it by name (#4730)', async () => {
    let homeId = '';
    const asked: number[] = [];
    const env = await setup(
      [
        () => [call('p1', 'apply_operations', create('Wide', 0))],
        () => [call('i1', 'inspect_layout', { pageId: homeId, viewport: 'wide' })],
        () => finish('Added the page.')
      ],
      { inspectLayout: async (_p, width) => (asked.push(width), { viewportWidth: width, documentWidth: width, issues: [] }) }
    );
    homeId = env.session.state.site.homePageId;
    const { result } = await env.run('Add a blank wide page');
    expect(result?.status).toBe('completed');
    expect(asked[0]).toBe(1920);
    const answer = env.adapter.requests[2].items.find((i) => i.kind === 'tool_result' && i.callId === 'i1') as
      { isError?: boolean; content: string } | undefined;
    expect(answer?.isError).toBeFalsy();
    expect(JSON.parse(answer!.content)).toMatchObject({ viewport: 'wide', width: 1920 });
    expect(result!.validation.join(' | ')).toContain('at wide desktop width');
  });

  it('hands the model readability findings it can act on, within the result size, and cards the latest check (#361)', async () => {
    let homeId = '';
    const owner = () => ({ kind: 'page', id: homeId });
    const checks = (failed: number, unverified = 0) => ({
      contrast: { checked: 120, failed, unverified },
      overlaps: { checked: 40, failed: 0, unverified: 0 },
      clippedText: { checked: 2, failed: 0, unverified: 0 },
      tapTargets: { checked: 9, failed: 0, unverified: 0 }
    });
    // A long page: far more findings than a result holds, each with a long preview.
    const failing = () => ({
      viewportWidth: 390,
      documentWidth: 390,
      checks: checks(60, 3),
      issues: [
        ...Array.from({ length: 60 }, (_, i) => ({
          kind: 'low-contrast',
          ref: { owner: owner(), nodeId: `n${i}`, partId: 'heading' },
          text: 'x'.repeat(80),
          ratio: 2.1,
          required: 4.5,
          foreground: '#aaaaaa',
          background: '#ffffff',
          message: `Text contrast is 2.10:1 (#aaaaaa on #ffffff); text this size needs at least 4.5:1. ${'y'.repeat(300)}`
        })),
        {
          kind: 'contrast-unverified',
          ref: { owner: owner(), nodeId: 'hero', partId: 'heading', match: 'nearest-part' },
          reason: 'image',
          message: 'Contrast could not be measured.'
        }
      ]
    });
    let n = 0;
    const env = await setup(
      [
        () => [call('p1', 'apply_operations', create('Wide', 0))],
        () => [call('i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' })],
        () => [call('i2', 'inspect_layout', { pageId: homeId, viewport: 'phone' })],
        () => finish('Fixed the contrast.')
      ],
      { inspectLayout: async () => (++n === 1 ? failing() : { viewportWidth: 390, documentWidth: 390, checks: checks(0), issues: [] }) }
    );
    homeId = env.session.state.site.homePageId;
    const { result } = await env.run('Add a blank page, then check the home page on a phone');
    expect(result?.status).toBe('completed');
    const first = env.adapter.requests[2].items.find((i) => i.kind === 'tool_result' && i.callId === 'i1') as { content: string };
    expect(first.content.length).toBeLessThanOrEqual(24000);
    const body = JSON.parse(first.content);
    // Cut to fit, but never a truncated blob: the counts stand, every kind keeps a finding, and each names its element.
    expect(body.truncated).toBeUndefined();
    expect(body.report.checks.contrast).toEqual({ checked: 120, failed: 60, unverified: 3 });
    expect(body.report.omittedIssues).toBeGreaterThan(0);
    expect(body.report.issues.find((i: { kind: string }) => i.kind === 'contrast-unverified').ref).toEqual({
      owner: owner(),
      nodeId: 'hero',
      partId: 'heading',
      match: 'nearest-part'
    });
    expect(body.report.issues[0].ref).toEqual({ owner: owner(), nodeId: 'n0', partId: 'heading' });
    // The card shows the latest check of the page at that width: the clean one.
    expect(result!.validation).toContain('No problems with text contrast, overlaps, cut-off text and tap targets at phone width on Home.');
    expect(result!.validation.join(' | ')).not.toMatch(/low contrast/);
  });

  it('reports element overflow, clean pages and an inspection that threw', async () => {
    let homeId = '';
    const reports: Array<() => Promise<unknown>> = [
      async () => ({ issues: [{ kind: 'element-overflow', message: 'Extends beyond the viewport.' }] }),
      async () => ({ issues: [{ kind: 'missing-alt', message: 'No alt.' }] }),
      async () => {
        throw new Error('The preview did not respond in time.');
      },
      async () => {
        throw new Error('The preview did not respond in time.');
      }
    ];
    const env = await setup(
      [
        () => [call('p1', 'apply_operations', create('Wide', 0))],
        () => [
          calls(
            ['i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' }],
            ['i2', 'inspect_layout', { pageId: homeId, viewport: 'desktop' }],
            ['i3', 'inspect_layout', { pageId: homeId, viewport: 'tablet' }]
          )
        ],
        // The same failing check again does not end the run or throw the work away.
        () => [call('i4', 'inspect_layout', { pageId: homeId, viewport: 'tablet' })],
        () => finish('Added the page.')
      ],
      { inspectLayout: () => reports.shift()!() }
    );
    homeId = env.session.state.site.homePageId;
    const { result } = await env.run('Add a blank wide page');
    expect(result?.status).toBe('completed');
    const v = result!.validation;
    expect(v).toContain('Content is wider than the screen at phone width on Home.');
    expect(v).toContain('Fits the screen at desktop width on Home.');
    expect(v).toContain("Couldn't check the layout at tablet width on Home.");
    // The tablet check ran twice and failed twice: it is one line, and a check that could not run is not a pass.
    expect(v.filter((x) => /tablet/.test(x))).toHaveLength(1);
    expect(result!.checks?.find((c) => /tablet/.test(c.text))?.status).toBe('unverified');
    expect(Object.values(env.session.state.pages).some((p) => p.title === 'Wide')).toBe(true);
  });

  it('describes an image added with its photo and alt text in one request, and reports each check once with its latest result', async () => {
    let homeId = '';
    let imageId = '';
    const rev = () => env.session.revision;
    const owner = () => ({ kind: 'page', id: homeId });
    const images = (failed: number) => ({
      total: 1,
      loaded: 1 - failed,
      failed,
      unverified: 0,
      failedFiles: failed ? ['office-1a2b3c4d.jpg'] : []
    });
    let inspections = 0;
    const env = await setup(
      [
        () => [
          call('a1', 'apply_operations', {
            expectedRevision: rev(),
            operations: [{ type: 'node.insert', owner: owner(), primitive: 'image', index: 1 }]
          })
        ],
        () => {
          imageId = Object.values(env.session.state.pages[homeId].nodes).find((n) => n.kind === 'image')!.id;
          return [
            call('a2', 'apply_operations', {
              expectedRevision: rev(),
              operations: [
                {
                  type: 'node.setContent',
                  owner: owner(),
                  nodeId: imageId,
                  field: 'image',
                  value: { assetId: 'as_office', alt: 'Our office' }
                }
              ]
            })
          ];
        },
        () => [
          calls(
            ['i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' }],
            ['i2', 'inspect_layout', { pageId: homeId, viewport: 'desktop' }]
          )
        ],
        // The same page again, by its route: the earlier phone result is replaced, not repeated.
        () => [call('i3', 'inspect_layout', { pageId: '/', viewport: 'phone' })],
        () => finish('Added the office photo below the heading.')
      ],
      // The first phone check catches the image before the preview has it; the second finds it loaded.
      { inspectLayout: async (_p, width) => ({ issues: [], images: images(width === 390 && ++inspections === 1 ? 1 : 0) }) }
    );
    homeId = env.session.state.site.homePageId;
    const asset = {
      id: 'as_office',
      name: 'Office photo',
      file: 'static/assets/office-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 1000,
      width: 1600,
      height: 900,
      hash: 'h',
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00Z'
    };
    expect((await env.session.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import', source: 'user' })).ok).toBe(true);
    const { result } = await env.run('Insert the office photo below the heading');
    expect(result?.status).toBe('completed');
    expect(result!.changes.map((c) => c.label)).toEqual([
      'Added image to Home',
      'Set the image (“Office photo”) and alt text of Image on Home'
    ]);
    for (const c of result!.changes) {
      expect(c).toMatchObject({ pageId: homeId, nodeId: imageId });
      expect(c.label).not.toMatch(/node\.|instance\./);
    }
    expect(result!.changes.flatMap((c) => c.operations)).toEqual(['node.insert', 'node.setContent']);
    // Every check is said once, with its final state, and the stored lines are the same checks.
    expect(result!.checks).toEqual([
      { status: 'pass', text: 'Fits the screen at phone width on Home.', pageId: homeId, viewport: 'phone' },
      { status: 'pass', text: 'The image loads at phone width on Home.', pageId: homeId, viewport: 'phone' },
      { status: 'pass', text: 'Fits the screen at desktop width on Home.', pageId: homeId, viewport: 'desktop' },
      { status: 'pass', text: 'The image loads at desktop width on Home.', pageId: homeId, viewport: 'desktop' },
      { status: 'pass', text: 'Project structure, links and references are valid.' },
      { status: 'pass', text: 'All components build without errors.' }
    ]);
    expect(result!.validation).toEqual(result!.checks!.map((c) => c.text));
  });

  it('stops vouching for a check once a later edit changes its page', async () => {
    let homeId = '';
    let aboutId = '';
    const env = await setup(
      [
        () => [
          calls(
            ['i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' }],
            ['i2', 'inspect_layout', { pageId: aboutId, viewport: 'phone' }]
          )
        ],
        // Home changes after its check; About does not.
        () => [
          call('p1', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [
              {
                type: 'instance.setProp',
                owner: { kind: 'page', id: homeId },
                nodeId: env.session.state.pages[homeId].rootIds[0],
                prop: 'heading',
                value: 'A longer welcome'
              }
            ]
          })
        ],
        () => finish('Changed the hero heading.')
      ],
      { inspectLayout: async () => ({ issues: [] }) }
    );
    homeId = env.session.state.site.homePageId;
    aboutId = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!.id;
    const { result } = await env.run('Change the hero heading');
    expect(result?.status).toBe('completed');
    expect(result!.checks?.slice(0, 2)).toEqual([
      {
        status: 'unverified',
        text: 'Fits the screen at phone width on Home, before later changes.',
        pageId: homeId,
        viewport: 'phone'
      },
      { status: 'pass', text: 'Fits the screen at phone width on About.', pageId: aboutId, viewport: 'phone' }
    ]);
  });

  it('reports a missing image as a problem with the site, even when the layout fits', async () => {
    let homeId = '';
    const env = await setup(
      [
        () => [call('p1', 'apply_operations', create('Gallery', 0))],
        () => [call('i1', 'inspect_layout', { pageId: homeId, viewport: 'phone' })],
        () => finish('Added the gallery.')
      ],
      // Home's image is missing; the new Gallery page, which the app checks itself, has none.
      {
        inspectLayout: async (pageId) =>
          pageId === homeId
            ? {
                issues: [{ kind: 'broken-image', message: 'Image /assets/gone.jpg failed to load.' }],
                images: { total: 2, loaded: 1, failed: 1, unverified: 0, failedFiles: ['gone.jpg'] }
              }
            : { issues: [] }
      }
    );
    homeId = env.session.state.site.homePageId;
    const { result } = await env.run('Add a gallery page');
    const galleryId = Object.values(env.session.state.pages).find((p) => p.title === 'Gallery')!.id;
    // Named by page: the run changed another page (Gallery) than the one it checked.
    expect(result!.checks).toEqual([
      { status: 'pass', text: 'Fits the screen at phone width on Home.', pageId: homeId, viewport: 'phone' },
      {
        status: 'issue',
        text: 'An image failed to load at phone width on Home (gone.jpg).',
        pageId: homeId,
        viewport: 'phone'
      },
      { status: 'pass', text: 'Fits the screen at desktop width on Gallery.', pageId: galleryId, viewport: 'desktop' },
      { status: 'pass', text: 'Project structure, links and references are valid.' },
      { status: 'pass', text: 'All components build without errors.' },
      { status: 'issue', text: 'Gallery still has no sections.', remaining: true }
    ]);
  });
});

describe('tool definitions', () => {
  type Variant = { properties: { type: { const: string } } };
  const applySchema = (defs: ReturnType<typeof toolDefinitions>) => {
    const apply = defs.find((d) => d.name === 'apply_operations')!.parameters as {
      properties: { operations: { items: { oneOf?: Variant[]; anyOf?: Variant[] } } };
      required: string[];
    };
    const variants = apply.properties.operations.items.oneOf ?? apply.properties.operations.items.anyOf ?? [];
    return { types: variants.map((v) => v.properties.type.const), required: apply.required };
  };

  it('offers no asset.add, makes scope optional, and hides code operations without Developer mode', () => {
    const withCode = applySchema(toolDefinitions({ codeEnabled: true }));
    expect(withCode.types).toContain('page.create');
    expect(withCode.types).toContain('component.createCode');
    expect(withCode.types).not.toContain('asset.add');
    expect(withCode.types).not.toContain('asset.relink');
    expect(withCode.types).not.toContain('node.paste');
    // A component package is read and checked by the editor's import, never sent as an operation (#371).
    expect(withCode.types).not.toContain('component.import');
    // A component's placement role and property order are a run's to change on its design (#1980).
    expect(withCode.types).toContain('component.setInsertAs');
    expect(withCode.types).toContain('component.orderProperties');
    expect(withCode.required).not.toContain('scope');
    const noCode = applySchema(toolDefinitions({ codeEnabled: false }));
    for (const t of [
      'component.createCode',
      'component.updateSource',
      'component.convertToCode',
      'node.paste',
      'asset.relink',
      'component.import'
    ])
      expect(noCode.types).not.toContain(t);
    expect(noCode.types).toContain('page.create');
    const names = (codeEnabled: boolean) => toolDefinitions({ codeEnabled }).map((d) => d.name);
    expect(names(false)).not.toContain('apply_source_patch');
    expect(names(false)).not.toContain('read_source');
    expect(names(true)).toContain('apply_source_patch');
    expect(names(true)).toContain('read_source');
  });

  it('offers a run only the tools its Developer mode allows', async () => {
    const env = await setup([() => [call('s1', 'read_source', { definitionId: 'x' })], () => finish('Could not read it.')], {
      codeEnabled: false
    });
    await env.run('Show me the source');
    expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('read_source');
    expect(JSON.stringify(env.adapter.requests[1].items.at(-1))).toContain('Unknown tool');
  });

  describe("a theme code section's design reference without Developer mode (#3447)", () => {
    const marker = 'PROJECT_ONLY_MARKER_3447';
    /** A project's own code component, made from Foundation's grid, whose source carries a marker no read may show. */
    const prepare = (s: ProjectState) => {
      // The header styled where it is placed: its overrides come with its design.
      const header = Object.values(s.site.shell.header.nodes).find(
        (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.shell.header'
      )!;
      header.overrides = { ...header.overrides, root: { base: { background: { token: 'color.accent' } } } };
      const grid = s.components['foundation.features.grid'];
      s.components['proj.grid-abcde'] = {
        ...structuredClone(grid),
        id: 'proj.grid-abcde',
        componentId: 'project.grid',
        name: 'Our grid',
        owner: 'project',
        source: grid.source!.replace('features__inner', `${marker} features__inner`)
      };
    };
    const results = (req: CanonicalModelRequest) =>
      (req.items.filter((i) => i.kind === 'tool_result') as Array<{ content: string; isError?: boolean }>).slice(-3);
    for (const [label, capabilities] of [
      // Room for the three reads after a whole-site request's tools (about 87,000 tokens, #4525).
      ['a full model', { contextWindowTokens: 128_000 }],
      ['a small model', { contextWindowTokens: 32_000 }],
      ['a small constrained model', { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 }]
    ] as const) {
      for (const mode of ['edit', 'ask'] as const) {
        it(`reaches ${label} ${mode === 'ask' ? 'asking a question' : 'editing the site'}: Features grid and Header within budget, with a placement, and never a project's code`, async () => {
          let offered: ToolDefinition | undefined;
          let names: string[] = [];
          let read: Array<{ content: string; isError?: boolean }> = [];
          let header: InstanceNode | undefined;
          const env = await setup(
            [
              (req) => {
                offered = req.tools.find((t) => t.name === 'read_component');
                names = req.tools.map((t) => t.name);
                header = Object.values(env.session.state.site.shell.header.nodes).find(
                  (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.shell.header'
                )!;
                return [
                  calls(
                    ['r1', 'read_component', { componentId: 'features.grid', structure: true }],
                    ['r2', 'read_component', { componentId: 'shell.header', structure: true, placement: header.id }],
                    ['r3', 'read_component', { definitionId: 'proj.grid-abcde', structure: true }]
                  )
                ];
              },
              (req) => {
                read = results(req);
                return [call('s1', 'read_source', { definitionId: 'proj.grid-abcde' })];
              },
              () => finish('A table like the Features section: bordered panel, hairline rules.')
            ],
            { codeEnabled: false, capabilities, prepare }
          );
          const before = env.session.revision;
          await env.run('Make a comparison table like the Features section', { mode });
          // Offered with structure, a section to read on in and a placement; read_source is not.
          expect(Object.keys((offered!.parameters as { properties: Record<string, unknown> }).properties)).toEqual(
            expect.arrayContaining(['structure', 'section', 'offset', 'placement'])
          );
          expect(names).not.toContain('read_source');
          // The run's own tool set: a question's changes nothing, and a small model's site edit is the focused one.
          if (mode === 'ask') expect(names).not.toContain('apply_operations');
          else expect(names.includes('upsert_managed_component')).toBe(label === 'a full model');
          expect(read.map((r) => !!r.isError)).toEqual([false, false, false]);
          const [grid, head, own] = read.map((r) => JSON.parse(r.content));
          for (const r of read) expect(r.content.length).toBeLessThan(label === 'a full model' ? 24000 : 14000);
          for (const r of [grid, head]) expect(r.truncated).toBeUndefined();
          expect(grid.structure.markup.text).toContain('features__inner');
          expect(grid.structure.css.text).toContain('.features {');
          expect(grid.structure.tokens.text).toContain('--so-color-background: #fbfaf7');
          expect(head.structure.markup.text).toContain('<header');
          expect(head.structure.css.text).toContain('.so-header');
          expect(head.structure.css.next).toBeGreaterThan(0);
          // A small window takes smaller parts, the markup's included.
          expect(head.structure.markup.next === null).toBe(label === 'a full model');
          expect(head.structure.placement).toMatchObject({
            nodeId: header!.id,
            owner: { kind: 'shell', id: 'header' },
            styleOverrides: { root: { base: { background: { token: 'color.accent' } } } }
          });
          // A project's own code: its contract, and no source.
          expect(own.structure.note).toContain('Developer mode');
          expect(JSON.stringify(read)).not.toContain(marker);
          const refused = env.adapter.requests[2].items.at(-1);
          expect(JSON.stringify(refused)).toContain('Unknown tool');
          expect(JSON.stringify(env.adapter.requests[2].items)).not.toContain(marker);
          expect(env.session.revision).toBe(before);
        });
      }
    }
  });

  it('redirects invented page roots to real section IDs, including field reads', async () => {
    const env = await setup([
      () => {
        const owner = { kind: 'page', id: env.session.state.site.homePageId };
        return [
          calls(
            ['a', 'read_page', { pageId: owner.id, nodeId: 'body' }],
            ['b', 'inspect_element', { owner, nodeId: 'page' }],
            ['c', 'inspect_element', { owner, nodeId: 'root', prop: 'heading' }]
          )
        ];
      },
      () => finish('Read it.')
    ]);
    await env.run('Check the page background');
    const first = env.session.state.pages[env.session.state.site.homePageId].rootIds[0];
    const results = env.adapter.requests[1].items.filter((i) => i.kind === 'tool_result');
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.isError).toBe(true);
      const { error } = JSON.parse(result.content);
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toMatch(/no editable page or body node/i);
      expect(error.message).toContain(first);
      expect(error.message).toContain('read_page');
    }
  });

  it('finds a page by its route as well as its ID', async () => {
    const env = await setup([
      () => [
        calls(['a', 'read_page', { pageId: '/about/' }], ['b', 'read_page', { pageId: 'about' }], ['c', 'read_page', { pageId: '/nope/' }])
      ],
      () => finish('Read it.')
    ]);
    await env.run('Read the about page');
    const results = env.adapter.requests[1].items.filter((i) => i.kind === 'tool_result') as Array<{ content: string; isError?: boolean }>;
    expect(results.map((r) => !!r.isError)).toEqual([false, false, true]);
    expect(JSON.parse(results[0].content).title).toBe('About');
  });

  it('resolves routes for inspect_layout and never treats inherited keys or blanks as pages', async () => {
    const inspected: string[] = [];
    const env = await setup(
      [
        () => [
          calls(
            ['a', 'inspect_layout', { pageId: '/about/', viewport: 'phone' }],
            ['b', 'read_page', { pageId: 'constructor' }],
            ['c', 'read_page', { pageId: '  ' }],
            ['d', 'inspect_layout', { pageId: 'constructor', viewport: 'phone' }]
          )
        ],
        () => finish('Checked.')
      ],
      { inspectLayout: async (pageId) => (inspected.push(pageId), { issues: [] }) }
    );
    const about = Object.values(env.session.state.pages).find((p) => p.route === '/about/')!;
    const { result } = await env.run('Check the about page');
    expect(result?.status).toBe('no-changes');
    expect(inspected).toEqual([about.id]);
    const results = env.adapter.requests[1].items.filter((i) => i.kind === 'tool_result') as Array<{ isError?: boolean }>;
    expect(results.map((r) => !!r.isError)).toEqual([false, true, true, true]);
  });

  it('offers Settings when the answer says the request needs Developer mode while it is off (#1329)', async () => {
    const blocked = 'A working calculator needs Developer mode, which is off. You can turn it on in Settings > General.';
    const off = await setup([() => finish(blocked)], { codeEnabled: false });
    const before = JSON.stringify(off.session.state);
    const { result } = await off.run('Add an interactive mortgage calculator');
    expect(result).toMatchObject({ status: 'no-changes', needs: 'developer-mode' });
    // The setting is only offered: the run changed nothing, Developer mode included.
    expect(JSON.stringify(off.session.state)).toBe(before);
    // A question answered the same way offers it too.
    const asked = await setup([() => finish(blocked)], { codeEnabled: false });
    expect((await asked.run('Can you build a calculator?', { mode: 'ask' })).result).toMatchObject({
      status: 'no-changes',
      needs: 'developer-mode'
    });
    // With Developer mode on there is nothing to turn on, and an answer that only mentions it asks for nothing.
    const on = await setup([() => finish(blocked)], { codeEnabled: true });
    expect((await on.run('Add an interactive mortgage calculator')).result?.needs).toBeUndefined();
    const fine = await setup([() => finish('I built the tabs with Developer mode off, from managed parts.')], { codeEnabled: false });
    expect((await fine.run('Add tabs')).result?.needs).toBeUndefined();
    // The run is told where the user turns it on, and that it cannot.
    expect(JSON.stringify(off.adapter.requests[0])).toContain('Settings > General (you cannot)');
  });

  it('reports a turn that made some changes but left code for Developer mode Partly done, never Completed (#2049)', async () => {
    const said = 'Renamed the home page. The head code and custom CSS need Developer mode, which is off, so I left them out.';
    const rename = (env: { session: { state: { site: { homePageId: string } } } }) => () => [
      call('r1', 'apply_operations', {
        expectedRevision: 0,
        scope: { kind: 'site', targetIds: [] },
        operations: [{ type: 'page.update', pageId: env.session.state.site.homePageId, title: 'Start here' }]
      })
    ];
    const off: { env?: Awaited<ReturnType<typeof setup>> } = {};
    off.env = await setup(
      [
        () => rename(off.env!)(),
        () => [
          call('c1', 'apply_operations', {
            expectedRevision: 1,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'site.update', headCode: '<meta name="x" content="y">', globalCss: 'body { color: red; }' }]
          })
        ],
        () => finish(said)
      ],
      { codeEnabled: false }
    );
    const site = { ...off.env.session.state.site };
    const { result } = await off.env.run('Rename the home page to Start here, and add head code and custom CSS');
    // The code change was refused; the rename was kept.
    expect(JSON.parse((off.env.adapter.requests[2].items.at(-1) as { content: string }).content).error?.message).toMatch(/Developer mode/);
    expect(off.env.session.state.site.headCode).toBe(site.headCode);
    expect(off.env.session.state.site.globalCss).toBe(site.globalCss);
    expect(result).toMatchObject({ status: 'partial', needs: 'developer-mode', canUndo: true });
    expect(off.env.session.state.pages[off.env.session.state.site.homePageId].title).toBe('Start here');
    // Nothing left to carry on with: what is left needs the setting, not another pass.
    expect(result?.incomplete).toBeUndefined();
    // With Developer mode on, the same words ask for nothing, and the turn is what it did.
    const on: { env?: Awaited<ReturnType<typeof setup>> } = {};
    on.env = await setup([() => rename(on.env!)(), () => finish(said)], { codeEnabled: true });
    expect((await on.env.run('Rename the home page to Start here')).result).toMatchObject({ status: 'completed' });
  });

  it('reads whether an answer says the request needs Developer mode, not that it only mentions it (#1329)', () => {
    for (const said of [
      'A calculator needs Developer mode.',
      'Developer mode is required for this change.',
      'This requires **Developer mode**.',
      'Custom code requires Developer mode, which is off.',
      'No changes were made. Developer mode is required for custom code.',
      'No custom code or plugins are installed; Developer mode is required.',
      'Visitor browsing needs no code, though custom full-body search requires Developer mode.'
    ])
      expect(SAYS_DEVELOPER_MODE.test(said), said).toBe(true);
    for (const said of [
      'They do not require Developer mode.',
      'It doesn’t need Developer mode.',
      "Developer mode isn't required.",
      'No Developer mode is required.',
      'No **Developer mode** is required.',
      'Neither custom code nor Developer mode is required.',
      'Neither custom code nor **Developer mode** is needed.',
      'No custom code or Developer mode is required.',
      'No custom code or **Developer mode** needed.',
      'Without custom code or Developer mode required.',
      'I built the tabs with Developer mode off.'
    ])
      expect(SAYS_DEVELOPER_MODE.test(said), said).toBe(false);
  });

  it('reads a negation that names Developer mode in a list as saying it is not needed (#2856)', () => {
    for (const said of [
      'No code or Developer mode is needed.',
      'No custom code or Developer mode is required.',
      'Neither code nor Developer mode is needed.',
      'Neither custom code nor **Developer mode** is required.',
      'No code, plugins or Developer mode is needed.',
      'It works without needing Developer mode.',
      'Enter the events once in a collection. No code or Developer mode is needed.',
      '**No** custom code or Developer mode is required.',
      'No code **or** Developer mode is needed.',
      'No custom\ncode or Developer mode is required.'
    ])
      expect(SAYS_DEVELOPER_MODE.test(said), said).toBe(false);
    for (const said of [
      'This needs Developer mode.',
      'Developer mode is required for custom code.',
      'No problem: Developer mode is required for that.',
      'No, Developer mode is needed for a calculator.',
      'No code is needed for the list. The calculator or Developer mode is needed.',
      'There’s no built-in calculator, so a plugin or Developer mode is required.',
      'Neither starter supports live updates, so a plugin or Developer mode is required.',
      'There is no calculator, but a widget or Developer mode is needed.'
    ])
      expect(SAYS_DEVELOPER_MODE.test(said), said).toBe(true);
  });

  it('reads a long answer in linear time (#2856)', () => {
    const said = `Use ${' '.repeat(80_000)}a widget or Developer mode is required.`;
    expectWithinMs(200, () => {
      expect(SAYS_DEVELOPER_MODE.test(said)).toBe(true);
    });
  });

  it('offers Settings when a question on the way said the request needs Developer mode, however the run then ends (#1329)', async () => {
    const env = await setup(
      [
        () => [
          call('q1', 'request_clarification', {
            question: 'A working calculator needs Developer mode, which is off. Build a static version instead?',
            choices: ['Static version', 'Leave it']
          })
        ],
        () => finish('Left the page as it was.')
      ],
      { codeEnabled: false }
    );
    const r = await env.orch.send('Add an interactive calculator', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    env.orch.answer(r.runId!, env.events.find((e) => e.message?.questions)!.message!.questions![0].id!, 'Leave it');
    await env.idle();
    expect([...env.events].reverse().find((e) => e.message?.result)?.message?.result).toMatchObject({
      status: 'no-changes',
      needs: 'developer-mode'
    });
  });

  it('offers nothing once the user took the version without code that a question offered, and it was built (#1329)', async () => {
    const env = await setup(
      [
        () => [
          call('q1', 'request_clarification', {
            question: 'A working calculator needs Developer mode, which is off. Build a static version instead?',
            choices: ['Static version', 'Leave it']
          })
        ],
        () => {
          const home = env.session.state.pages[env.session.state.site.homePageId];
          const hero = Object.values(home.nodes).find(
            (n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string'
          )!;
          return [
            call('w1', 'apply_operations', {
              expectedRevision: env.session.revision,
              operations: [
                {
                  type: 'instance.setProp',
                  owner: { kind: 'page', id: home.id },
                  nodeId: hero.id,
                  prop: 'heading',
                  value: 'Mortgage costs at a glance'
                }
              ]
            })
          ];
        },
        () => finish('Added a static version of the calculator.')
      ],
      { codeEnabled: false }
    );
    const r = await env.orch.send('Add an interactive calculator', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    env.orch.answer(r.runId!, env.events.find((e) => e.message?.questions)!.message!.questions![0].id!, 'Static version');
    await env.idle();
    const result = [...env.events].reverse().find((e) => e.message?.result)?.message?.result;
    expect(result?.status).toBe('completed');
    expect(result?.needs).toBeUndefined();
  });

  it('offers contract operations to a run selected inside a definition, even without Developer mode', async () => {
    const env = await setup([() => finish('Nothing to do.')], { codeEnabled: false, managed: ['hero.split'] });
    const homeId = env.session.state.site.homePageId;
    await env.session.apply(
      {
        operations: [
          {
            type: 'component.makeUnique',
            owner: { kind: 'page', id: homeId },
            nodeId: env.session.state.pages[homeId].rootIds[0],
            name: 'My hero'
          }
        ]
      },
      { label: 'Make unique', source: 'user' }
    );
    const def = Object.values(env.session.state.components).find((d) => d.name === 'My hero')!;
    const r = await env.orch.send('Make this editable', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: def.tree!.rootIds[0] },
      selectionLabel: 'Hero',
      viewport: 1280
    });
    expect(r.ok).toBe(true);
    await env.idle();
    expect(JSON.stringify(env.adapter.requests[0].tools.find((t) => t.name === 'apply_operations'))).toContain('node.setBinding');
  });

  it('never removes the shared header, even with it selected', async () => {
    let rootId = '';
    const env = await setup([
      () => [
        call('x', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'node.remove', owner: { kind: 'shell', id: 'header' }, nodeId: rootId }]
        })
      ],
      () => finish('Left it alone.')
    ]);
    rootId = env.session.state.site.shell.header.rootIds[0];
    const homeId = env.session.state.site.homePageId;
    await env.orch.send('Remove this', {
      pageId: homeId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: rootId },
      selectionLabel: 'Header',
      viewport: 1280
    });
    await env.idle();
    expect(env.session.state.site.shell.header.rootIds).toEqual([rootId]);
    expect(JSON.stringify(env.adapter.requests[1].items.at(-1))).toContain('cannot be removed');
  });
});

describe('operation reach', () => {
  const homeOf = (s: ProjectState) => s.pages[s.site.homePageId];
  const selectionOn = (s: ProjectState, nodeId = homeOf(s).rootIds[0]): Authority => ({
    kind: 'selection',
    owner: { kind: 'page', id: s.site.homePageId },
    nodeId,
    label: 'the section'
  });

  /** A project-owned copy of the hero, selected on one leaf node inside its definition. */
  function inDefinition() {
    const base = managedStarter();
    const { state } = applyOperations(base, [
      { type: 'component.makeUnique', owner: { kind: 'page', id: base.site.homePageId }, nodeId: homeOf(base).rootIds[0], name: 'My hero' }
    ]);
    const def = Object.values(state.components).find((d) => d.name === 'My hero')!;
    const root = def.tree!.rootIds[0];
    const ids = subtreeIds(def.tree!, root);
    const leaf = ids[ids.length - 1];
    const authority: Authority = { kind: 'selection', owner: { kind: 'component', id: def.id }, nodeId: leaf, label: 'the heading' };
    return { state, def, root, leaf, authority };
  }

  it('classifies every operation type', () => {
    const types = Object.keys(OPERATION_SCHEMAS);
    expect(types.filter((t) => !['node', 'insert', 'copy', 'definition', 'wider'].includes(OP_REACH[t as OperationType]))).toEqual([]);
    expect(Object.keys(OP_REACH).sort()).toEqual([...types].sort());
  });

  it('refuses every wider operation inside a selection', () => {
    const state = createStarterState('business', 'Test', false);
    const wider = (Object.keys(OP_REACH) as OperationType[]).filter((t) => OP_REACH[t] === 'wider');
    expect(wider).toEqual(
      expect.arrayContaining([
        'token.create',
        'token.remove',
        'component.remove',
        'component.removePropSchema',
        'page.remove',
        'asset.remove'
      ])
    );
    for (const type of wider) expect(checkAuthority(state, [{ type } as EditOperation], selectionOn(state))).toMatch(/changes more than/);
    expect(checkAuthority(state, [{ type: 'token.create', group: 'color', label: 'Sea', value: '#00f' }], { kind: 'site' })).toBeNull();
  });

  it('allows a copy into the selection from anywhere, but not out of it', () => {
    const state = createStarterState('business', 'Test', false);
    const home = homeOf(state);
    const about = Object.values(state.pages).find((p) => p.id !== home.id)!;
    const section =
      home.rootIds.find((id) => {
        const n = home.nodes[id];
        return n.kind === 'instance' && !!n.slots;
      }) ?? home.rootIds[0];
    const authority = selectionOn(state, section);
    const copy = (toOwner: { kind: 'page'; id: string }, parentId: string | null) => ({
      type: 'node.copy' as const,
      owner: { kind: 'page' as const, id: about.id },
      nodeId: about.rootIds[0],
      toOwner,
      parentId
    });
    expect(checkAuthority(state, [copy({ kind: 'page', id: home.id }, section)], authority)).toBeNull();
    expect(checkAuthority(state, [copy({ kind: 'page', id: home.id }, null)], authority)).toMatch(/node\.copy adds content outside/);
    // Each destination guard on its own: a sibling on the same page, and the selected ID under another owner.
    const sibling = home.rootIds.find((id) => id !== section)!;
    expect(checkAuthority(state, [copy({ kind: 'page', id: home.id }, sibling)], authority)).toMatch(/node\.copy adds content outside/);
    expect(checkAuthority(state, [copy({ kind: 'page', id: about.id }, section)], authority)).toMatch(/node\.copy adds content outside/);
  });

  it('lets a selection inside a definition bind its element and add to the contract, nothing more', () => {
    const { state, def, root, leaf, authority } = inDefinition();
    const owner = authority.kind === 'selection' ? authority.owner : (null as never);
    const prop = Object.keys(def.properties)[0];
    const allow = (op: unknown) => expect(checkAuthority(state, [op as EditOperation], authority)).toBeNull();
    const deny = (op: unknown) => expect(checkAuthority(state, [op as EditOperation], authority)).toMatch(/outside|changes more than/);
    allow({ type: 'node.setBinding', owner, nodeId: leaf, field: 'text', binding: { $prop: 'tagline' } });
    deny({ type: 'node.setBinding', owner, nodeId: root, field: 'text', binding: { $prop: 'tagline' } });
    allow({
      type: 'component.setPropSchema',
      definitionId: def.id,
      prop: 'tagline',
      schema: { type: 'string', label: 'Tagline', default: '' }
    });
    deny({ type: 'component.setPropSchema', definitionId: def.id, prop, schema: { type: 'string', label: 'Changed', default: '' } });
    deny({
      type: 'component.setPropSchema',
      definitionId: 'foundation.hero.split',
      prop: 'tagline',
      schema: { type: 'string', label: 'Tagline', default: '' }
    });
    allow({ type: 'component.setPart', definitionId: def.id, partId: 'newPart', nodeId: leaf, label: 'New part' });
    deny({ type: 'component.setPart', definitionId: def.id, partId: 'newPart', nodeId: root, label: 'New part' });
    const hasVariants = Object.keys(def.variantAxes ?? {}).length > 0;
    expect(hasVariants).toBe(true);
    allow({ type: 'component.setVariant', definitionId: def.id, axis: 'tone', variant: 'quiet', label: 'Quiet' });
    deny({ type: 'component.setVariant', definitionId: def.id, axis: 'tone', variant: 'quiet', label: 'Quiet', makeDefault: true });
    // Moving an axis to another prop changes what every placement passes.
    deny({ type: 'component.setVariant', definitionId: def.id, axis: 'tone', variant: 'quiet', label: 'Quiet', prop: 'mood' });
    // A new axis gives every placement a new choice.
    deny({ type: 'component.setVariant', definitionId: def.id, axis: 'density', variant: 'quiet', label: 'Quiet' });
    // The first variant of a component adds a choice to every placement.
    const noVariants = structuredClone(state);
    noVariants.components[def.id].variantAxes = {};
    expect(
      checkAuthority(noVariants, [{ type: 'component.setVariant', definitionId: def.id, variant: 'quiet', label: 'Quiet' }], authority)
    ).toMatch(/changes more than/);
    allow({ type: 'component.setSlot', definitionId: def.id, slot: 'extra', label: 'Extra' });
    deny({ type: 'component.removePropSchema', definitionId: def.id, prop });
    // The same contract edit from a selection on a page is out of bounds.
    const page = selectionOn(state);
    expect(checkAuthority(state, [{ type: 'component.setSlot', definitionId: def.id, slot: 'extra', label: 'Extra' }], page)).toMatch(
      /changes more than/
    );
  });

  it('offers component contract operations only to runs that can use them', () => {
    const offered = (opts: { codeEnabled: boolean; definitionOps?: boolean }) => {
      const apply = toolDefinitions(opts).find((d) => d.name === 'apply_operations')!.parameters as {
        properties: {
          operations: {
            items: {
              oneOf?: Array<{ properties: { type: { const: string } } }>;
              anyOf?: Array<{ properties: { type: { const: string } } }>;
            };
          };
        };
      };
      return (apply.properties.operations.items.oneOf ?? apply.properties.operations.items.anyOf ?? []).map((v) => v.properties.type.const);
    };
    expect(offered({ codeEnabled: false })).not.toContain('node.setBinding');
    expect(offered({ codeEnabled: false })).not.toContain('component.setPropSchema');
    expect(offered({ codeEnabled: false, definitionOps: true })).toContain('node.setBinding');
    expect(offered({ codeEnabled: true })).toContain('component.setPropSchema');
  });
});

describe('a run stopped at its time limit (#741)', () => {
  const restyle = (session: ProjectSession) => {
    const pageId = session.state.site.homePageId;
    return call('s1', 'apply_operations', {
      expectedRevision: session.revision,
      operations: [
        {
          type: 'node.setStyle',
          owner: { kind: 'page', id: pageId },
          nodeId: session.state.pages[pageId].rootIds[0],
          scope: 'base',
          property: 'paddingBlock',
          value: { token: 'space.lg' }
        }
      ]
    });
  };
  const clean = (width: number) => ({ viewportWidth: width, documentWidth: width, issues: [] });
  const wide = (width: number) => ({
    viewportWidth: width,
    documentWidth: width + 130,
    issues: [{ kind: 'horizontal-overflow', message: `The page is ${width + 130}px wide.` }]
  });
  /** The clock moves on by `skip` ms whenever a turn asks it to, so the run's time runs out without waiting for it. */
  const clock = () => {
    const real = Date.now.bind(Date);
    let skip = 0;
    let expiredAt = Infinity;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + skip);
    return {
      expire: () => {
        skip += LIMITS.activeMs + 1000;
        expiredAt = Date.now();
      },
      expiredAt: () => expiredAt,
      restore: () => spy.mockRestore()
    };
  };
  /** A change, then a turn that outlives the time limit and asks for one more read. */
  const turns = (session: () => ProjectSession, expire: () => void): Turn[] => [
    () => [restyle(session())],
    () => {
      expire();
      return [call('r1', 'read_project', {})];
    }
  ];

  it('checks the changes in the preview after the limit, keeps them as one undoable step and ends partial', async () => {
    const time = clock();
    try {
      const inspected: Array<[string, number, number]> = [];
      let afterLimit = 0;
      const env = await setup(
        turns(() => env.session, time.expire),
        {
          inspectLayout: async (pageId, width) => {
            inspected.push([pageId, width, env.session.revision]);
            if (env.session.revision >= 1 && Date.now() >= time.expiredAt()) afterLimit++;
            return clean(width);
          }
        }
      );
      const homeId = env.session.state.site.homePageId;
      const before = JSON.stringify(env.session.state.pages[homeId]);
      const entries = env.session.historyInfo().entries.length;
      const { runId, result } = await env.run('Give the hero more room');
      expect(result).toMatchObject({ status: 'partial', incomplete: true, error: 'time limit', canUndo: true });
      expect(result?.summary).toMatch(/10-minute time limit/);
      expect(result?.checks).toContainEqual({
        status: 'issue',
        text: 'Stopped at the 10-minute time limit before the request was finished.',
        remaining: true,
        stop: true
      });
      // The changed page was measured as the run left it, after its time had run out.
      expect(inspected).toContainEqual([homeId, 1280, 1]);
      expect(afterLimit).toBe(1);
      expect(result?.checks).toContainEqual({
        status: 'pass',
        text: 'Fits the screen at desktop width on Home.',
        pageId: homeId,
        viewport: 'desktop'
      });
      expect(env.events.filter((e) => e.kind === 'status' && e.runId === runId).at(-1)?.status).toBe('partial');
      // Kept as one step under the partial label, and the project as it was before the request is one undo away.
      expect(JSON.stringify(env.session.state.pages[homeId])).not.toBe(before);
      expect(env.session.historyInfo().entries).toHaveLength(entries + 1);
      expect(env.session.historyInfo().entries.at(-1)?.label).toBe('AI (partial): Give the hero more room');
      expect((await env.session.undoGroup(runId)).ok).toBe(true);
      expect(JSON.stringify(env.session.state.pages[homeId])).toBe(before);
    } finally {
      time.restore();
    }
  });

  it('reverts and fails, with no repair, when the preview shows the changes broke a page', async () => {
    const time = clock();
    try {
      const inspected: Array<[string, number, number]> = [];
      const env = await setup(
        turns(() => env.session, time.expire),
        {
          inspectLayout: async (pageId, width) => (
            inspected.push([pageId, width, env.session.revision]),
            env.session.revision >= 1 ? wide(width) : clean(width)
          )
        }
      );
      const homeId = env.session.state.site.homePageId;
      const before = JSON.stringify(env.session.state.pages[homeId]);
      const entries = env.session.historyInfo().entries.length;
      const { result } = await env.run('Give the hero more room');
      expect(result).toMatchObject({ status: 'failed', error: 'time limit', canUndo: false });
      expect(result?.incomplete).toBeUndefined();
      expect(result?.summary).toMatch(/^Stopped after the 10-minute time limit, and the changes so far caused problems in the preview\./);
      expect(result?.summary).toMatch(/restored to how it was before this request/);
      expect(result?.checks?.some((c) => c.status === 'issue' && /desktop width on Home/.test(c.text))).toBe(true);
      expect(inspected).toContainEqual([homeId, 1280, 1]);
      // The budget is spent: nothing goes back to the model.
      expect(env.adapter.requests).toHaveLength(2);
      expect(JSON.stringify(env.session.state.pages[homeId])).toBe(before);
      expect(env.session.historyInfo().entries).toHaveLength(entries);
    } finally {
      time.restore();
    }
  });

  it('is stopped, not kept, when the user stops it while the preview check after the limit is still running', async () => {
    const time = clock();
    try {
      let started = false;
      const env = await setup(
        turns(() => env.session, time.expire),
        {
          inspectLayout: (_pageId, width) => {
            if (env.session.revision < 1) return Promise.resolve(clean(width));
            started = true;
            return new Promise(() => undefined);
          }
        }
      );
      const homeId = env.session.state.site.homePageId;
      const before = JSON.stringify(env.session.state.pages[homeId]);
      const pending = env.run('Give the hero more room');
      while (!started) await new Promise((r) => setTimeout(r, 5));
      env.orch.stop();
      const { result } = await pending;
      expect(result?.status).toBe('cancelled');
      expect(JSON.stringify(env.session.state.pages[homeId])).toBe(before);
    } finally {
      time.restore();
    }
  });
});

describe('repeatedFailureSummary', () => {
  it('never points to step details when the step has none', () => {
    expect(repeatedFailureSummary(undefined)).not.toMatch(/details are in the steps/);
  });
  it('points to the steps when a step says more', () => {
    expect(repeatedFailureSummary(plainFailure('STALE_REVISION'))).toMatch(/details are in the steps/);
    expect(repeatedFailureSummary('That icon does not exist.')).toMatch(/details are in the steps/);
  });
});
