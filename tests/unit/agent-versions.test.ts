/** Client review editions, saved versions, claimed changes and read-only questions from Chat, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it } from 'vitest';
import { type ChatMessage, type Conversation, type VersionReview } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import {
  ASK_REPEAT_NUDGE,
  claimsEdit,
  snapshotReadKey,
  pointsThroughEditor,
  UNAPPLIED_EDIT,
  UNAPPLIED_EDIT_CHECK
} from '@agent/orchestrator';
import { restoreQuestion } from '@agent/version-tools';
import { toolsForRun } from '@agent/tools';
import {
  asksAboutImportingPosts,
  asksAboutVersions,
  asksForReviewEdition,
  asksToCaptureReviewEdition,
  asksToOpenInEditor,
  asksToRestoreVersion,
  asksToSaveVersion
} from '@agent/editor-nav';
import { answerOnly } from '../../src/renderer/src/lib/result';
import type { ReviewEditionManifest, ReviewEditionResult, ReviewWidth } from '@shared/review-edition';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { turnState } from '@shared/turns';
import { undoableId } from '../../src/renderer/src/lib/result';
import {
  pagePerformance,
  PERFORMANCE_BUDGETS,
  PERFORMANCE_VIEWPORT,
  type PageSample,
  type PerformanceReport,
  type PerformanceStatus
} from '@shared/performance';
import { setup, FakeAdapter, call, calls, finish, type Turn, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('listing and capturing client review editions from Chat (#1984)', () => {
  const lastResult = (adapter: FakeAdapter, i: number) => JSON.parse((adapter.requests[i].items.at(-1) as { content: string }).content);
  const offered = (adapter: FakeAdapter, i = 0) => adapter.requests[i].tools.map((t) => t.name);
  const edition = (routes: string[], widths: ReviewWidth[], missing = 0): ReviewEditionManifest => ({
    editionId: '2026-11-29T10-00-00Z-0a1b2c3d',
    createdAt: '2026-11-29T10:00:00.000Z',
    siteName: 'Test',
    revision: 1,
    basePath: '',
    routes: routes.map((route) => ({ route, title: route === '/' ? 'Home' : 'About' })),
    widths,
    captures: routes.flatMap((route) =>
      widths.map((w, i) =>
        i < missing
          ? { route, width: w.width, status: 'unavailable' as const, reason: 'fonts' as const, detail: 'A font did not load.' }
          : { route, width: w.width, status: 'captured' as const, file: 'x.png', height: 900, sha256: 'a'.repeat(64), copy: null }
      )
    ),
    siteDigest: 'b'.repeat(64),
    contentDigest: 'c'.repeat(64)
  });
  /** A main process that records each capture it is asked for, with the project as it stood then, and captures it. */
  const capturer = (session: () => ProjectSession, opts: { result?: (signal: AbortSignal) => Promise<ReviewEditionResult> } = {}) => {
    const asked: Array<{ runId: string; routes: string[]; widths: ReviewWidth[]; homeTitle: string; runOpen: boolean; history: number }> =
      [];
    const review = {
      reviewEditions: async () => [
        { ...edition(['/'], [{ label: 'Desktop', width: 1440 }]), round: 'Round 2', note: 'Private words for the client.' }
      ],
      captureReviewEdition: async (
        runId: string,
        request: { routes: string[]; widths: ReviewWidth[] },
        signal: AbortSignal
      ): Promise<ReviewEditionResult> => {
        const s = session();
        asked.push({
          runId,
          ...request,
          homeTitle: s.state.pages[s.state.site.homePageId].title,
          runOpen: !!s.activeRun,
          history: s.historyInfo().entries.length
        });
        return opts.result
          ? opts.result(signal)
          : {
              ok: true,
              edition: edition(request.routes, request.widths),
              path: '/p',
              message: `Captured ${request.routes.length * request.widths.length} pictures.`
            };
      }
    };
    return { asked, review };
  };
  const aboutRoute = (s: ProjectState) => Object.values(s.pages).find((p) => p.title === 'About')!.route;

  it('captures the edition once the request’s changes are kept, and offers it on the card (the issue’s request)', async () => {
    let session!: ProjectSession;
    let orchestrator!: Orchestrator;
    let busyWhileCapturing = false;
    let undoWhileCapturing: { ok: boolean } | null = null;
    const cap = capturer(() => session, {
      result: async () => {
        busyWhileCapturing = orchestrator.busy;
        // Its changes are kept, but the request still holds the project: its turn cannot be undone under the capture.
        undoWhileCapturing = await orchestrator.undoTurn(orchestrator.runId!);
        const routes = ['/', aboutRoute(session.state)];
        const widths = [
          { label: 'Desktop', width: 1440 },
          { label: 'Phone', width: 390 }
        ];
        return { ok: true, edition: edition(routes, widths), path: '/p', message: 'Captured 4 pictures.' };
      }
    });
    const {
      session: s,
      run,
      adapter,
      orch,
      events
    } = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/', aboutRoute(session.state)] })],
        () => [
          call('e1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }]
          })
        ],
        () => finish('Renamed Home. The client review edition will be captured once the changes are kept.')
      ],
      { review: cap.review }
    );
    session = s;
    orchestrator = orch;
    const { result, runId } = await run(
      'Rename Home to Welcome, then capture a client review edition of Home and About at desktop and mobile'
    );
    expect(offered(adapter)).toEqual(expect.arrayContaining(['list_review_editions', 'capture_review_edition']));
    expect(adapter.requests[0].system).toContain('call capture_review_edition once');
    // Queued, not captured, while the model still works.
    expect(lastResult(adapter, 1)).toMatchObject({
      ok: true,
      queued: { pages: ['Home (/)', `About (${aboutRoute(session.state)})`], widths: ['Desktop 1440px', 'Phone 390px'] }
    });
    expect(lastResult(adapter, 1).note).toMatch(/never say it was/);
    // Captured once, after the rename was kept as its History step, while the request still holds the app.
    expect(cap.asked).toEqual([
      {
        runId,
        routes: ['/', aboutRoute(session.state)],
        widths: [
          { label: 'Desktop', width: 1440 },
          { label: 'Phone', width: 390 }
        ],
        homeTitle: 'Welcome',
        runOpen: false,
        history: 1
      }
    ]);
    expect(busyWhileCapturing).toBe(true);
    expect(undoWhileCapturing).toMatchObject({ ok: false });
    expect(session.state.pages[session.state.site.homePageId].title).toBe('Welcome');
    // The editor heard the request was capturing, so its Stop says it stops only that.
    expect(events.some((e) => e.kind === 'status' && e.runId === runId && e.capturing === true)).toBe(true);
    expect(result).toMatchObject({
      status: 'completed',
      canUndo: true,
      reviewEdition: { editionId: '2026-11-29T10-00-00Z-0a1b2c3d', captured: 4, total: 4 }
    });
    expect(result?.checks).toContainEqual({
      status: 'pass',
      text: 'Captured a client review edition of Home, About at Desktop and Phone. Captured 4 pictures.'
    });
  });

  it('shows a capture-only request as a card with the edition, and names the pictures it could not take', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session, {
      result: async () => ({
        ok: true,
        edition: edition(
          ['/'],
          [
            { label: 'Desktop', width: 1440 },
            { label: 'Phone', width: 390 }
          ],
          1
        ),
        path: '/p',
        message: 'Captured 1 of 2 pictures; 1 could not be taken.'
      })
    });
    const { session: s, run } = await setup(
      [() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('It will be captured now.')],
      { review: cap.review }
    );
    session = s;
    const { result } = await run('Prepare client sign-off snapshots of the home page');
    expect(cap.asked).toHaveLength(1);
    expect(result).toMatchObject({ status: 'no-changes', changes: [], canUndo: false, reviewEdition: { captured: 1, total: 2 } });
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: 'Not pictured in the review edition: Home (/) at Desktop (1440 px): A font did not load.'
    });
    expect(answerOnly(result!, false)).toBe(false);
    // A sign-off snapshot is no saved version.
    expect(session.versionsInfo().list).toHaveLength(0);
  });

  it('lists the editions the project has, changing nothing', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const {
      session: s,
      run,
      adapter
    } = await setup([() => [call('l', 'list_review_editions', {})], () => finish('There is one edition.')], { review: cap.review });
    session = s;
    const { result } = await run('Which client review editions do I have?');
    expect(offered(adapter)).toContain('list_review_editions');
    expect(offered(adapter)).not.toContain('capture_review_edition');
    // The round is named; the note written to the reviewer is not put in front of the model.
    expect(JSON.stringify(lastResult(adapter, 1))).not.toContain('Private words');
    expect(lastResult(adapter, 1)).toMatchObject({
      ok: true,
      editions: [
        {
          editionId: '2026-11-29T10-00-00Z-0a1b2c3d',
          round: 'Round 2',
          pages: ['Home (/)'],
          widths: ['Desktop 1440px'],
          pictures: '1 of 1 taken'
        }
      ]
    });
    expect(cap.asked).toEqual([]);
    expect(result).toMatchObject({ status: 'no-changes' });
    expect(result?.reviewEdition).toBeUndefined();
    // Asking which there are never makes one, whatever the model calls.
    const listed = await setup([() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('Captured.')], {
      review: cap.review
    });
    session = listed.session;
    await listed.run('What review editions do I have?');
    expect(lastResult(listed.adapter, 1)).toMatchObject({ ok: false });
    expect(cap.asked).toEqual([]);
  });

  it('captures nothing for a request left partly for Developer mode, and says so (#2049)', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const { session: s, run } = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [
          call('e1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }]
          })
        ],
        () => finish('Renamed Home. The custom CSS needs Developer mode, which is off.')
      ],
      { review: cap.review, codeEnabled: false }
    );
    session = s;
    const { result } = await run('Rename Home to Welcome, add custom CSS, then capture a client review edition of Home');
    expect(cap.asked).toEqual([]);
    expect(result).toMatchObject({ status: 'partial', needs: 'developer-mode' });
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: expect.stringMatching(/^The client review edition was not captured: this request is not finished/)
    });
  });

  it('captures nothing after a change the request tried was refused, and says so', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const { session: s, run } = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [
          call('e1', 'apply_operations', {
            expectedRevision: 9999,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }]
          })
        ],
        () => finish('The rename failed.')
      ],
      { review: cap.review }
    );
    session = s;
    const { result } = await run('Rename Home to Welcome and capture a client review edition of it');
    expect(cap.asked).toEqual([]);
    expect(result?.reviewEdition).toBeUndefined();
    expect(result?.summary).toMatch(/The client review edition was not captured: a change this request tried was not made/);
  });

  it('stops the capture with the request, keeping the changes already kept', async () => {
    let session!: ProjectSession;
    let orchestrator!: Orchestrator;
    const cap = capturer(() => session, {
      result: (signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, stopped: true, message: 'The capture was stopped.' }), {
            once: true
          });
          void orchestrator.stopRun(orchestrator.runId!);
        })
    });
    const {
      session: s,
      run,
      orch
    } = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [
          call('e1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }]
          })
        ],
        () => finish('Done.')
      ],
      { review: cap.review }
    );
    session = s;
    orchestrator = orch;
    const { result } = await run('Rename Home to Welcome and capture a client review edition of it');
    expect(cap.asked).toHaveLength(1);
    expect(session.state.pages[session.state.site.homePageId].title).toBe('Welcome');
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    expect(result?.reviewEdition).toBeUndefined();
    expect(result?.checks).toContainEqual({ status: 'issue', text: 'The client review edition was stopped: nothing of it was kept.' });
    expect(result?.summary).toBe('Done. The client review edition was stopped: nothing of it was kept.');
  });

  it('captures nothing after a second change in one response is skipped, and still captures after a correction lands', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const rename = (title: string) => ({
      expectedRevision: session.revision,
      scope: { kind: 'site', targetIds: [] },
      operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title }]
    });
    const skipped = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [calls(['e1', 'apply_operations', rename('Welcome')], ['e2', 'apply_operations', rename('Hello')])],
        () => finish('Done.')
      ],
      { review: cap.review }
    );
    session = skipped.session;
    const first = await skipped.run('Rename Home to Welcome, then to Hello, and capture a client review edition of it');
    expect(cap.asked).toEqual([]);
    expect(first.result?.checks).toContainEqual({
      status: 'issue',
      text: 'The client review edition was not captured: a change this request tried was not made. Ask for it again once the pages are as the client should see them.'
    });
    const fixed = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [call('e1', 'apply_operations', { ...rename('Welcome'), expectedRevision: 9999 })],
        () => [call('e2', 'apply_operations', rename('Welcome'))],
        () => finish('Done.')
      ],
      { review: cap.review }
    );
    session = fixed.session;
    const second = await fixed.run('Rename Home to Welcome and capture a client review edition of it');
    expect(cap.asked.map((x) => x.homeTitle)).toEqual(['Welcome']);
    expect(second.result?.reviewEdition).toBeDefined();
  });

  it('undoes the changes of a request with an edition queued when Stop comes as they are being kept', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const {
      session: s,
      run,
      orch
    } = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [
          call('e1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }]
          })
        ],
        () => finish('Done.')
      ],
      { review: cap.review }
    );
    session = s;
    const keep = session.completeRun.bind(session);
    session.completeRun = (label, guest, stillWanted) => {
      orch.stop();
      return keep(label, guest, stillWanted);
    };
    const { result } = await run('Rename Home to Welcome and capture a client review edition of it');
    expect(session.state.pages[session.state.site.homePageId].title).not.toBe('Welcome');
    expect(result?.status).toBe('cancelled');
    expect(cap.asked).toEqual([]);
  });

  it('says a capture-only request that was stopped or refused was not captured', async () => {
    let session!: ProjectSession;
    const refused = capturer(() => session, { result: async () => ({ ok: false, message: 'Resolve file conflicts before exporting.' }) });
    const a = await setup([() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('Queued.')], {
      review: refused.review
    });
    session = a.session;
    const { result } = await a.run('Capture a client review edition of Home');
    expect(result).toMatchObject({
      status: 'failed',
      summary: 'The client review edition was not captured: Resolve file conflicts before exporting.'
    });
    expect(result?.reviewEdition).toBeUndefined();
    let orchestrator!: Orchestrator;
    const stopped = capturer(() => session, {
      result: (signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, stopped: true, message: 'The capture was stopped.' }), {
            once: true
          });
          void orchestrator.stopRun(orchestrator.runId!);
        })
    });
    const b = await setup([() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('It will be captured.')], {
      review: stopped.review
    });
    session = b.session;
    orchestrator = b.orch;
    const out = await b.run('Capture a client review edition of Home');
    expect(out.result).toMatchObject({ status: 'cancelled', summary: 'The client review edition was stopped: nothing of it was kept.' });
  });

  it('captures nothing when the request fails or is refused a second, different edition', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const failed = await setup(
      [
        () => [call('q', 'capture_review_edition', { routes: ['/'] })],
        () => [{ type: 'error', code: 'unknown', message: 'The provider failed.' }]
      ],
      { review: cap.review }
    );
    session = failed.session;
    const lost = (await failed.run('Capture a client review edition of Home')).result;
    expect(lost?.status).toBe('failed');
    expect(lost?.checks).toContainEqual({
      status: 'issue',
      text: 'The client review edition was not captured, because this request did not finish. Ask for it again.'
    });
    expect(cap.asked).toEqual([]);
    const twice = await setup(
      [
        () => [call('q1', 'capture_review_edition', { routes: ['/'] })],
        () => [call('q2', 'capture_review_edition', { routes: ['/'] })],
        () => [call('q3', 'capture_review_edition', { routes: [aboutRoute(session.state)] })],
        () => finish('Queued.')
      ],
      { review: cap.review }
    );
    session = twice.session;
    await twice.run('Capture a client review edition of Home');
    expect(lastResult(twice.adapter, 2)).toMatchObject({ ok: true });
    expect(lastResult(twice.adapter, 3)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/one edition per request/) }
    });
    expect(cap.asked.map((x) => x.routes)).toEqual([['/']]);
    // A page the website does not have is refused before anything is queued.
    const missing = await setup([() => [call('q', 'capture_review_edition', { routes: ['/nowhere/'] })], () => finish('No such page.')], {
      review: cap.review
    });
    session = missing.session;
    await missing.run('Capture a client review edition of the Nowhere page');
    expect(lastResult(missing.adapter, 1)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no page at \/nowhere\//) }
    });
    expect(cap.asked.map((x) => x.routes)).toEqual([['/']]);
  });

  it('never offers or runs the review tools for a question or an edit that does not ask for them', async () => {
    let session!: ProjectSession;
    const cap = capturer(() => session);
    const asked = await setup([() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('Switch to Edit.')], {
      review: cap.review
    });
    session = asked.session;
    await asked.run('Capture a client review edition of Home', { mode: 'ask' });
    expect(offered(asked.adapter)).not.toContain('capture_review_edition');
    expect(offered(asked.adapter)).not.toContain('list_review_editions');
    expect(lastResult(asked.adapter, 1)).toMatchObject({ ok: false });
    const edit = await setup([() => [call('q', 'capture_review_edition', { routes: ['/'] })], () => finish('Done.')], {
      review: cap.review
    });
    session = edit.session;
    await edit.run('Change the SEO title of the About page to Our story');
    expect(offered(edit.adapter)).not.toContain('capture_review_edition');
    expect(lastResult(edit.adapter, 1)).toMatchObject({ ok: false });
    expect(cap.asked).toEqual([]);
  });
});

describe('asksForReviewEdition (#1984)', () => {
  it.each([
    'Capture a client review edition of Home and Solar Calculator at desktop and mobile',
    'Prepare client sign-off snapshots of the home page',
    'Which review editions do I have?',
    'list the client review editions',
    'take screenshots of the pricing page for the client',
    'Take a client sign-off snapshot',
    'Take a client review snapshot called Launch',
    'Capture screenshots of the home page and about page for the client',
    'Save a client sign-off snapshot of Home',
    'Keep approval screenshots of the pricing page'
  ])('asks about review editions: %s', (text) => {
    expect(asksForReviewEdition(text)).toBe(true);
    expect(asksToSaveVersion(text)).toBe(false);
  });
  it.each([
    'Save a version called Launch',
    'Review the hero copy',
    'Add a client testimonials section',
    'Add a client reviews section to Home',
    'How do I capture a review edition?',
    'Where can I view a review edition?',
    'Before updating the client logo, save a snapshot of the site called Launch'
  ])('does not: %s', (text) => expect(asksForReviewEdition(text)).toBe(false));
  it('captures only when asked to make one, never for a list', () => {
    expect(asksToCaptureReviewEdition('Capture a client review edition of Home and Solar Calculator at desktop and mobile')).toBe(true);
    expect(asksToCaptureReviewEdition('Prepare client sign-off snapshots of the home page')).toBe(true);
    expect(asksToCaptureReviewEdition('Which review editions do I have?')).toBe(false);
    expect(asksToCaptureReviewEdition('list the client review editions')).toBe(false);
    expect(asksToCaptureReviewEdition('Capture screenshots of the home page and about page for the client')).toBe(true);
    expect(asksToCaptureReviewEdition('Save a client sign-off snapshot of Home')).toBe(true);
    expect(asksToCaptureReviewEdition('List the review editions, then take me to About')).toBe(false);
    expect(asksToCaptureReviewEdition('List the review editions. Do not create a new review edition')).toBe(false);
    expect(asksToCaptureReviewEdition('Take screenshots of Home, About and Contact for the client')).toBe(true);
    expect(asksToCaptureReviewEdition('Take screenshots of Home but not Contact for the client')).toBe(true);
    expect(asksToCaptureReviewEdition('List the new review editions')).toBe(false);
    expect(asksToSaveVersion('Save some snapshots, for the client')).toBe(false);
  });
  it('leaves a version asked for beside an edition to save_version, in either order', () => {
    expect(asksToSaveVersion('Save a version called Launch and capture a client review edition')).toBe(true);
    expect(asksToSaveVersion('Capture a client review edition, then save a version called Launch')).toBe(true);
    expect(asksToSaveVersion('Take a snapshot of the site, then capture client sign-off snapshots')).toBe(true);
    expect(asksToSaveVersion('Before updating the client logo, save a snapshot of the site called Launch')).toBe(true);
    expect(asksToSaveVersion('After we notify the client save a snapshot of the site called Launch')).toBe(true);
  });
});

describe('saved versions from Chat: after the changes, listed, compared and restored (#1947)', () => {
  const lastResult = (adapter: FakeAdapter, i: number) => JSON.parse((adapter.requests[i].items.at(-1) as { content: string }).content);
  const offered = (adapter: FakeAdapter, i = 0) => adapter.requests[i].tools.map((t) => t.name);
  const home = (session: ProjectSession) => session.state.pages[session.state.site.homePageId];
  const rename = (session: ProjectSession, title: string) =>
    call(`e_${title}`, 'apply_operations', {
      expectedRevision: session.revision,
      scope: { kind: 'site', targetIds: [] },
      operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title }]
    });
  const named = (session: ProjectSession, name: string) => session.versionsInfo().list.find((v) => v.name === name)!;
  /** Whether saved version `name` holds the site as it is now. */
  const matchesNow = async (session: ProjectSession, name: string) =>
    (await session.reviewVersion(named(session, name).id)).review!.unchanged;
  /** Wait for the run's question, and give it `answer`. */
  const answerWith = async (env: Awaited<ReturnType<typeof setup>>, runId: string, answer: string) => {
    const asked = () => env.events.find((e) => e.message?.questions?.length)?.message?.questions?.[0];
    for (let i = 0; i < 300 && !asked(); i++) await new Promise((res) => setTimeout(res, 10));
    const q = asked()!;
    expect(env.orch.answer(runId, q.id!, answer)).toBe(true);
    await env.idle();
    return q;
  };

  it("saves a version asked for after the changes as they leave the site, and one asked for first as it was (the issue's first request)", async () => {
    let session!: ProjectSession;
    const env = await setup([
      () => [call('v1', 'save_version', { name: 'Before security', when: 'now' })],
      () => [call('v2', 'save_version', { name: 'Security v2', when: 'after_changes' })],
      () => [rename(session, 'Security')],
      // The same version asked for again is saved once.
      () => [call('v3', 'save_version', { name: ' security V2 ', when: 'after_changes' })],
      () => finish('Renamed Home to Security; "Security v2" will be saved once the changes are kept.')
    ]);
    session = env.session;
    const { result } = await env.run(
      "Save a backup called Before security first, then rename Home to Security and save a version called Security v2 when you're done"
    );
    expect(offered(env.adapter)).toContain('save_version');
    expect(lastResult(env.adapter, 2)).toMatchObject({ ok: true, queued: { name: 'Security v2', when: 'after_changes' } });
    expect(lastResult(env.adapter, 2).note).toMatch(/never say it was saved/);
    expect(session.versionsInfo().list.map((v) => v.name)).toEqual(['Security v2', 'Before security']);
    // The version asked for after holds the validated change; the backup asked for first holds the site before it.
    expect(home(session).title).toBe('Security');
    expect(await matchesNow(session, 'Security v2')).toBe(true);
    expect((await session.reviewVersion(named(session, 'Before security').id)).review!.pages.changed).toEqual(['Home']);
    expect(result).toMatchObject({ status: 'completed', canUndo: true, versionsSaved: ['Before security', 'Security v2'] });
    expect(result?.checks).toContainEqual({ status: 'pass', text: 'Saved the version "Security v2" (History, Versions).' });
    // One AI step in History: the version is no change of its own, and Undo of the step leaves it.
    expect(session.historyInfo().entries.map((e) => e.label)).toEqual([expect.stringMatching(/^AI: /)]);
  });

  it('saves no version asked for after the changes when a change was refused, the request stopped short, or nothing changed', async () => {
    let session!: ProjectSession;
    const refused = await setup([
      () => [call('v', 'save_version', { name: 'Final', when: 'after_changes' })],
      () => [rename(session, 'Welcome')],
      () => [
        call('bad', 'apply_operations', {
          expectedRevision: session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'page.update', pageId: 'pg_missing', title: 'Nowhere' }]
        })
      ],
      () => finish('Done.')
    ]);
    session = refused.session;
    const r1 = await refused.run('Rename Home to Welcome and the Nowhere page to Nowhere, then save a version called Final');
    expect(session.versionsInfo().list).toEqual([]);
    expect(r1.result?.checks).toContainEqual({
      status: 'issue',
      text: 'The version "Final" was not saved: a change this request tried was not made. Ask for it again once the changes are made.'
    });
    expect(home(session).title).toBe('Welcome');

    const failed = await setup([
      () => [call('v', 'save_version', { name: 'Final', when: 'after_changes' })],
      () => [{ type: 'error', code: 'unknown', message: 'The provider failed.' }]
    ]);
    const r2 = await failed.run('Rename Home to Welcome, then save a version called Final');
    expect(r2.result?.status).toBe('failed');
    expect(failed.session.versionsInfo().list).toEqual([]);
    expect(r2.result?.checks).toContainEqual({
      status: 'issue',
      text: 'The version "Final" was not saved: this request did not finish. Ask for it again once the changes are made.'
    });

    const unchanged = await setup([
      () => [call('v', 'save_version', { name: 'Final', when: 'after_changes' })],
      () => finish('Home is already called Home.')
    ]);
    const r3 = await unchanged.run('Rename Home to Home, then save a version called Final');
    expect(unchanged.session.versionsInfo().list).toEqual([]);
    expect(r3.result?.checks).toContainEqual({
      status: 'issue',
      text: 'The version "Final" was not saved: this request made no changes. Ask for it again to save the site as it is.'
    });
  });

  it('saves the version in the same turn as the commit, so an author edit queued behind it is not in it', async () => {
    const { session } = await setup([]);
    await session.beginRun('r1');
    const homeId = session.state.site.homePageId;
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: homeId, title: 'By the AI' }] },
          { label: 'AI', source: 'ai', runId: 'r1', history: false }
        )
      ).ok
    ).toBe(true);
    const done = session.completeRunWithVersions('AI: rename', ['After AI']);
    // Sent while the commit is under way: it waits its turn behind the version.
    const author = session.apply(
      { operations: [{ type: 'page.update', pageId: homeId, title: 'By the author' }] },
      { label: 'Rename', source: 'user' }
    );
    const [r, edit] = await Promise.all([done, author]);
    expect(r).toMatchObject({ committed: true, versions: [{ name: 'After AI', ok: true }] });
    expect(edit.ok).toBe(true);
    expect(home(session).title).toBe('By the author');
    const review = (await session.reviewVersion(named(session, 'After AI').id)).review!;
    expect(review.pages.changed).toEqual(['By the AI']);
    expect(session.historyInfo().entries.map((e) => e.label)).toEqual(['AI: rename', 'Rename']);
    // A run that kept nothing saves nothing.
    await session.beginRun('r2');
    expect(await session.completeRunWithVersions('AI (no changes)', ['Nothing new'])).toEqual({ committed: false, versions: [] });
    expect(session.versionsInfo().list.map((v) => v.name)).toEqual(['After AI']);
    // Stopped once the changes are kept: they stay, and no version not yet saved is captured.
    await session.beginRun('r3');
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: homeId, title: 'Stopped after' }] },
          { label: 'AI', source: 'ai', runId: 'r3', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRunWithVersions('AI: again', ['One', 'Two'], undefined, () => true)).toEqual({
      committed: true,
      versions: [
        { name: 'One', ok: false, message: 'Canceled' },
        { name: 'Two', ok: false, message: 'Canceled' }
      ]
    });
    expect(home(session).title).toBe('Stopped after');
    expect(session.versionsInfo().list.map((v) => v.name)).toEqual(['After AI']);
  });

  it('restores nothing for a run stopped while the work it replaces is saved, and the run holds the project again', async () => {
    const { session } = await setup([]);
    expect(await session.saveVersion('Launch')).toMatchObject({ ok: true });
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Rebranded' }] },
          { label: 'Rename', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const review = (await session.reviewVersion(named(session, 'Launch').id)).review!;
    await session.beginRun('r1');
    // Not stopped as the restore begins, stopped by the time its backup is saved.
    let asked = 0;
    const r = await session.restoreVersionForRun(
      'r1',
      named(session, 'Launch').id,
      review.revision,
      { files: review.files, replaced: review.replaced, others: review.others },
      () => ++asked > 1
    );
    expect(r).toMatchObject({ ok: false, message: 'Canceled', backup: { name: 'Before restoring “Launch”' } });
    expect(home(session).title).toBe('Rebranded');
    expect(session.historyInfo().entries.map((e) => e.label)).toEqual(['Rename']);
    expect(session.activeRun?.id).toBe('r1');
    // Stopped later, once the way back is saved but before anything is written: still nothing restored.
    let later = 0;
    const r2 = await session.restoreVersionForRun(
      'r1',
      named(session, 'Launch').id,
      review.revision,
      { files: review.files, replaced: review.replaced, others: review.others },
      () => ++later > 2
    );
    expect(r2).toMatchObject({ ok: false, message: 'Canceled' });
    expect(later).toBe(3);
    expect(home(session).title).toBe('Rebranded');
    expect(session.historyInfo().entries.map((e) => e.label)).toEqual(['Rename']);
    expect(session.activeRun?.id).toBe('r1');
    // A run that has changed the site restores nothing, and a review from before a change is refused with the revision now.
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'By the AI' }] },
          { label: 'AI', source: 'ai', runId: 'r1', history: false }
        )
      ).ok
    ).toBe(true);
    expect(
      await session.restoreVersionForRun('r1', named(session, 'Launch').id, review.revision, {
        files: review.files,
        replaced: review.replaced,
        others: review.others
      })
    ).toMatchObject({ ok: false, message: expect.stringMatching(/already changed the site/) });
  });

  it('asks about a restore in words that say what Undo does, and names a change no line describes', () => {
    const v = { id: 'v1', name: 'Launch', time: '2026-11-21T10:34:00.000Z', auto: false, pages: 3, bytes: 0, missing: [] };
    const none = { back: [], gone: [], changed: [] };
    const base: VersionReview = {
      revision: 1,
      pages: none,
      entries: none,
      collections: none,
      sources: none,
      site: false,
      styles: false,
      components: 0,
      library: false,
      tasks: false,
      authors: false,
      other: true,
      documents: true,
      files: [],
      replaced: [],
      left: [],
      others: [],
      missing: [],
      unchanged: false,
      items: [],
      restorable: []
    };
    expect(restoreQuestion(v, { ...base, other: false, documents: false, files: ['static/logo.svg'] })).toMatch(
      /puts back 1 file the site uses\. .*It puts back files only, so Undo can’t take it back\.$/
    );
    expect(restoreQuestion(v, { ...base, other: false, styles: true, files: ['static/logo.svg'], replaced: ['static/logo.svg'] })).toMatch(
      /Undo takes back its changes to pages and settings, but not the files it replaces\.$/
    );
    expect(restoreQuestion(v, base)).toMatch(/Restoring it changes other project settings\./);
    // Named even beside the files a restore leaves alone, which say nothing of the settings it replaces.
    expect(restoreQuestion(v, { ...base, others: ['src/routes/extra/+page.svelte'] })).toMatch(
      /^Restore “Launch” .*\? Restoring it changes other project settings; doesn’t copy 1 other file/
    );
  });

  it("lists the saved versions and says what changed since one, in a question (the issue's second request)", async () => {
    const env = await setup([
      () => [call('l', 'list_versions', {})],
      () => [call('r', 'review_version', { version: 'before rebrand' })],
      () => finish('Since Before Rebrand, Home was renamed Rebranded.')
    ]);
    expect(await env.session.saveVersion('Before Rebrand')).toMatchObject({ ok: true });
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.update', pageId: env.session.state.site.homePageId, title: 'Rebranded' }] },
          { label: 'Rename', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const revision = env.session.revision;
    const { result } = await env.run('What changed since Before Rebrand?', { mode: 'ask' });
    expect(offered(env.adapter)).toEqual(expect.arrayContaining(['list_versions', 'review_version']));
    expect(offered(env.adapter)).not.toContain('restore_version');
    expect(env.adapter.requests[0].system).toContain('call list_versions');
    const v = named(env.session, 'Before Rebrand');
    expect(lastResult(env.adapter, 1)).toMatchObject({
      ok: true,
      total: 1,
      nextOffset: null,
      versions: [{ id: v.id, name: 'Before Rebrand', time: v.time, auto: false, pages: v.pages }]
    });
    expect(lastResult(env.adapter, 2)).toMatchObject({
      ok: true,
      version: { id: v.id },
      unchanged: false,
      summary: ['Changes 1 page: “Home”'],
      pages: { back: [], gone: [], changed: ['Home'] }
    });
    expect(result?.status).toBe('no-changes');
    expect(env.session.revision).toBe(revision);
  });

  it("asks before restoring a saved version, then restores it as History does, with its backup and Undo (the issue's third request)", async () => {
    let session!: ProjectSession;
    const env = await setup([
      () => [call('x', 'restore_version', { version: 'Before Rebrand' })],
      // Nothing more after the restore: it was the request's one change.
      () => [rename(session, 'Again')],
      () => finish('Restored Before Rebrand.')
    ]);
    session = env.session;
    expect(await session.saveVersion('Before Rebrand')).toMatchObject({ ok: true });
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Rebranded' }] },
          { label: 'Rename', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const r = await env.orch.send('Restore the Before Rebrand version', {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    const q = await answerWith(env, r.runId!, 'Restore');
    expect(offered(env.adapter)).toEqual(expect.arrayContaining(['restore_version', 'list_versions', 'review_version']));
    expect(q.text).toMatch(
      /^Restore “Before Rebrand” \(saved .+\)\? Restoring it changes 1 page: “Home”\. Your work as it is now is kept in Saved versions first\. Undo takes the restore back\.$/
    );
    expect(q.choices).toEqual(['Restore', 'Cancel']);
    expect(home(session).title).toBe('Home');
    expect(lastResult(env.adapter, 1)).toMatchObject({
      ok: true,
      restored: { name: 'Before Rebrand' },
      backup: { name: 'Before restoring “Before Rebrand”' },
      undo: true
    });
    expect(lastResult(env.adapter, 2)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/restored the version "Before Rebrand"/) }
    });
    // The same backup version and the same History step as History, Versions makes: the author's, which Undo takes back.
    expect(named(session, 'Before restoring “Before Rebrand”')).toMatchObject({ auto: true });
    expect((await session.reviewVersion(named(session, 'Before restoring “Before Rebrand”').id)).review!.pages.changed).toEqual([
      'Rebranded'
    ]);
    const step = session.historyInfo().entries.at(-1)!;
    expect(step).toMatchObject({ label: 'Restore “Before Rebrand”', source: 'user' });
    const result = env.events.filter((e) => e.kind === 'message' && e.message?.result).at(-1)!.message!.result!;
    expect(result).toMatchObject({ status: 'completed', changes: [{ label: 'Restored the version "Before Rebrand"' }], canUndo: false });
    expect(session.activeRun).toBeNull();
    expect((await session.undo()).ok).toBe(true);
    expect(home(session).title).toBe('Rebranded');
  });

  it('restores nothing when the author cancels, and never offers a restore to a question or a request limited to a page', async () => {
    const env = await setup([() => [call('x', 'restore_version', { version: 'Before Rebrand' })], () => finish('Left it as it is.')]);
    expect(await env.session.saveVersion('Before Rebrand')).toMatchObject({ ok: true });
    expect(
      (
        await env.session.apply(
          { operations: [{ type: 'page.update', pageId: env.session.state.site.homePageId, title: 'Rebranded' }] },
          { label: 'Rename', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const revision = env.session.revision;
    const r = await env.orch.send('Roll back to Before Rebrand', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    await answerWith(env, r.runId!, 'Cancel');
    expect(lastResult(env.adapter, 1)).toMatchObject({ ok: true, restored: false, answer: 'Cancel' });
    expect(env.session.revision).toBe(revision);
    expect(home(env.session).title).toBe('Rebranded');
    expect(env.session.versionsInfo().list.map((v) => v.name)).toEqual(['Before Rebrand']);

    const asked = await setup([() => [call('x', 'restore_version', { version: 'Before Rebrand' })], () => finish('Switch to Edit.')]);
    expect(await asked.session.saveVersion('Before Rebrand')).toMatchObject({ ok: true });
    await asked.run('Restore Before Rebrand', { mode: 'ask' });
    expect(offered(asked.adapter)).toEqual(expect.arrayContaining(['list_versions', 'review_version']));
    expect(offered(asked.adapter)).not.toContain('restore_version');
    expect(lastResult(asked.adapter, 1)).toMatchObject({ ok: false });
    expect(asked.session.historyInfo().entries).toEqual([]);

    const page = await setup([() => finish('Choose Whole site.')]);
    await page.run('Restore Before Rebrand', { scope: 'page' });
    expect(offered(page.adapter)).not.toContain('restore_version');
  });
});

describe('asksAboutVersions and asksToRestoreVersion (#1947)', () => {
  it.each([
    'List all saved versions',
    'What changed since Before Rebrand?',
    'How is the site different from the Launch snapshot?',
    'Restore Before Rebrand',
    'Roll back to the version from Monday',
    'Which backups do I have?'
  ])('hears "%s" as asking about saved versions', (text) => {
    expect(asksAboutVersions(text)).toBe(true);
  });
  it('hears a restore only when one is asked for, never a client review edition or a how-to', () => {
    expect(asksToRestoreVersion('Restore Before Rebrand', ['Before Rebrand'])).toBe(true);
    expect(asksToRestoreVersion('Please roll back to v2', ['v2'])).toBe(true);
    expect(asksToRestoreVersion('Roll back to the version from Monday')).toBe(true);
    expect(asksToRestoreVersion('Go back to the saved version Launch')).toBe(true);
    // Any saved version's name, however short, or its ID, and the same name in another Unicode spelling.
    expect(asksToRestoreVersion('Restore A', ['A'])).toBe(true);
    expect(asksToRestoreVersion('Restore v_0123abcd', ['v_0123abcd'])).toBe(true);
    expect(asksToRestoreVersion('Restore Cafe\u0301 menu', ['Caf\u00e9 menu'])).toBe(true);
    // Restoring something else is an edit: no saved version is named.
    expect(asksToRestoreVersion('Restore Before Rebrand')).toBe(false);
    expect(asksToRestoreVersion('Revert the button colour', ['Launch'])).toBe(false);
    expect(asksToRestoreVersion('Restore the original heading text', ['Before Rebrand'])).toBe(false);
    expect(asksToRestoreVersion('Restore the client review edition', ['Launch'])).toBe(false);
    expect(asksToRestoreVersion('What changed since Before Rebrand?')).toBe(false);
    expect(asksToRestoreVersion('How do I restore a saved version?')).toBe(false);
    expect(asksAboutVersions('Capture a client review edition of Home')).toBe(false);
    expect(asksAboutVersions('Make the hero bigger')).toBe(false);
  });
});

describe('asksToOpenInEditor and asksToSaveVersion (#1406)', () => {
  const state = createStarterState('business', 'Test', false);
  it.each([
    'Open the Bastide de Lourmarin property in the editor, or open Site Styles',
    'open site styles',
    'Take me to the SEO view',
    'Show me Project health',
    'open settings',
    'Open the Assets panel',
    'open the Content panel',
    'export my website',
    'Share this site',
    'Open the blog post about pricing',
    'Scroll to the testimonials',
    'Select the hero section',
    'go to Versions',
    'Show Site Styles',
    'Open Publish',
    'Go to Publish',
    'Select Testimonials',
    'Open en_bastide01',
    'Open the hero section',
    'Make the button blue, then scroll to the testimonials section',
    // The Project brief by its summary's name in Site settings (#2897).
    'Open the project summary',
    'Take me to the Project summary'
  ])('hears "%s" as opening something in the editor', (text) => {
    expect(asksToOpenInEditor(text, state)).toBe(true);
  });
  it.each([
    'Change the SEO title of the About page',
    'Add a Share button to the footer',
    'How do I export my website?',
    'Make the hero bigger',
    'Make the settings link open in a new tab',
    'Write a section about our history',
    'Make the footer link scroll to Pricing',
    'Make the button jump to the contact form',
    'Make the button jump to the contact section',
    'Display assets in a gallery',
    'Write a publish date for the post',
    'Add to my working notes that we open on Saturdays'
  ])('hears "%s" as no request to open anything', (text) => {
    expect(asksToOpenInEditor(text, state)).toBe(false);
  });
  it('hears an entry by its title, and a collection by what one entry is called', () => {
    const named = structuredClone(state);
    named.collections = {
      properties: {
        settings: { id: 'properties', name: 'Estates', singularName: 'Property' },
        entries: { en_b: { id: 'en_b', title: 'Bastide de Lourmarin', slug: 'bastide' } }
      }
    } as never;
    expect(asksToOpenInEditor('pull up Bastide de Lourmarin', named)).toBe(true);
    expect(asksToOpenInEditor('open the property', named)).toBe(true);
    expect(asksToOpenInEditor('pull up the weather', named)).toBe(false);
  });
  it('reads a damaged collection without failing the request', () => {
    const damaged = structuredClone(state);
    damaged.collections = {
      odd: { settings: { id: 'odd', name: 7, singularName: { x: 1 } }, entries: { en_x: { id: 'en_x', title: null } } }
    } as never;
    expect(() => asksToOpenInEditor('open Pricing', damaged)).not.toThrow();
    expect(asksToOpenInEditor('pull up Pricing', damaged)).toBe(false);
  });
  it.each([
    'Open the page outline so I can check our heading hierarchy',
    'Show me the headings on the About page',
    'Open Find and replace',
    'Open find and replace for "Acme Ltd"',
    'Open Redirects',
    'Open the Insert panel',
    'Open client review pages',
    'Open the code workspace',
    'Open the Hero component in Component Studio',
    'Open the blog post layout',
    'Open the Journal index layout',
    'Open Search & sharing for Pricing',
    'Open Page settings for About',
    'Open Insert'
  ])('hears "%s" as opening one of the surfaces #1937 added', (text) => {
    expect(asksToOpenInEditor(text, state)).toBe(true);
  });
  it.each([
    'Add a redirect from /old to /new',
    'Insert a hero section',
    'Find the phone number and replace it with 555 0100',
    'Change the layout of the hero',
    'Make the headings bigger',
    'Insert a testimonials block on the About page',
    'Change the page settings for About to hide it from search'
  ])('hears "%s" as an edit, not opening anything', (text) => {
    expect(asksToOpenInEditor(text, state)).toBe(false);
  });
  it.each([
    'Save a version snapshot called Before spring launch and export my website',
    'take a snapshot',
    'Create a checkpoint named v1',
    'save a version',
    'Save a version of the site called Launch',
    'Create a version of the website named Draft 2',
    'Create a version called Launch',
    'Make a backup of my website',
    'Create a named version called Launch'
  ])('hears "%s" as saving a version', (text) => {
    expect(asksToSaveVersion(text)).toBe(true);
  });
  it.each([
    'Make a version of the hero in blue',
    'How do I save a version?',
    'Save the changes to the About page',
    'open Versions',
    'Make a mobile version called Compact',
    'Make a backup of the hero'
  ])('hears "%s" as no request to save one', (text) => {
    expect(asksToSaveVersion(text)).toBe(false);
  });
});

describe('telling a path through the editor from any arrow (#1949)', () => {
  it.each([
    'Open Site styles → Site details → Images → Favicon.',
    'Contact → Contact details → Content → Contact methods → Hours → Value',
    'Select the page, then **Search & sharing** -> Sharing image.',
    'Go to About → Search & sharing → Sharing image'
  ])('hears "%s" as a path through the editor', (text) => {
    expect(pointsThroughEditor(text)).toBe(true);
  });
  it.each([
    'The toggle switches the prices from Monthly → Annual.',
    'The Pro plan went from $10 → $12 a month.',
    'Visitors go Home → Pricing → Book a call.',
    'The button reads “Content → Pricing” today.',
    'Its label is `Site styles → Colors`.',
    'No arrows here at all.'
  ])('hears "%s" as no path through the editor', (text) => {
    expect(pointsThroughEditor(text)).toBe(false);
  });
});

describe('an edit request whose reply claims a change it never made (#2762)', () => {
  it('flags a new placement claim in a local edit reply without flagging the existing layout or a question', () => {
    const claim = 'The FAQ now sits directly beneath “Walking to the ridge”. Its content is unchanged.';
    for (const wording of [
      'The footer menu’s “Projects” link now points to Work. Its label is unchanged.',
      'The button now opens Contact.',
      'The “Call” menu item now goes to the booking page.',
      'تم التأكد من التغيير: الزر يشير الآن إلى صفحة الحجز بدلًا من وجهته الحالية.',
      'رابط القائمة يفتح الآن صفحة الحجز.',
      'تم التغيير دون تعديل أي نص آخر في القسم: الرابط يفتح الآن صفحة الحجز، وهو ما كان موجودًا بالفعل.'
    ]) {
      expect(claimsEdit(wording, true)).toBe(true);
      expect(claimsEdit(wording, false)).toBe(false);
    }
    expect(claimsEdit('تم التغيير دون تعديل أي نص آخر في القسم. كان هذا الرابط موجودًا بالفعل.', true)).toBe(true);
    expect(claimsEdit('تم التغيير دون تعديل أي نص آخر في القسم. كان هذا الرابط موجودًا بالفعل.', false)).toBe(true);
    expect(claimsEdit(claim, true)).toBe(true);
    expect(claimsEdit('The footer is now above the map.', true)).toBe(true);
    expect(claimsEdit('The opening paragraph now comes after the heading.', true)).toBe(true);
    expect(claimsEdit(claim, false)).toBe(false);
    for (const text of [
      'Is the FAQ now above the second group?',
      'The link now goes to Work, as before.',
      'Does the button now open Contact?',
      'هل الزر يشير الآن إلى صفحة الحجز؟',
      'الزر يشير الآن إلى صفحة الحجز كما كان من قبل.',
      'إذا كان الزر يشير الآن إلى صفحة الحجز، فيمكنك تركه.',
      'الرابط لا يشير الآن إلى صفحة الحجز.',
      'المعرض يفتح الآن في الساعة التاسعة.',
      'هل تم التغيير دون تعديل العنوان؟',
      'تم التغيير في الطلب السابق دون تعديل العنوان.',
      'The button already linked there and still points to About.',
      'A link that now points to the old page could be broken.',
      'The gallery now opens at noon.',
      'The FAQ already sits directly beneath the map.',
      'The FAQ is now above the map, as before.',
      'It would now sit beneath the map.',
      'Use “The FAQ now sits beneath the map” as a title.',
      'Nothing changed. The FAQ now sits below the map, as it did before.',
      'The FAQ about visiting is now available.',
      'The FAQ was moved to the top last week.'
    ])
      expect(claimsEdit(text, true), text).toBe(false);
  });

  const CLAIM = 'I split the opening paragraph before “See the preparation guide.” The wording, links, quote, and list are unchanged.';
  const lastUserText = (req: CanonicalModelRequest) => (req.items.filter((i) => i.kind === 'user').at(-1) as { text: string }).text;

  it('sends the reply back once, and never shows the claim above "No changes made" when it is said again', async () => {
    const { session, run, adapter, orch, events } = await setup([() => finish(CLAIM), () => finish(CLAIM)]);
    const revision = session.revision;
    const { result } = await run(
      'Make the opening paragraph easier to scan by splitting it into two short paragraphs; do not change wording.',
      { scope: 'page' }
    );
    expect(adapter.requests).toHaveLength(2);
    // The claim streamed on the first pass is taken off the message before it is asked again, and never kept.
    expect(events.some((e) => e.kind === 'message' && e.message?.role === 'assistant' && e.message.text === '' && !e.message.result)).toBe(
      true
    );
    expect(orch.conversation!.messages.at(-1)).toMatchObject({ role: 'assistant', text: UNAPPLIED_EDIT });
    expect(lastUserText(adapter.requests[1])).toMatch(/nothing on the site changed in this request/);
    expect(result).toMatchObject({ status: 'no-changes', summary: UNAPPLIED_EDIT, changes: [], canUndo: false });
    expect(result?.summary).not.toContain('I split');
    expect(result?.checks).toContainEqual({ status: 'issue', text: UNAPPLIED_EDIT_CHECK });
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('keeps the change the model makes once it is sent back', async () => {
    const { session, run, adapter } = await setup([
      () => finish('Updated the home page title.'),
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('Renamed the home page to Start here.')
    ]);
    const { result } = await run('Rename the home page to Start here');
    expect(adapter.requests).toHaveLength(3);
    expect(result).toMatchObject({ status: 'completed', summary: 'Renamed the home page to Start here.', canUndo: true });
    expect(session.state.pages[session.state.site.homePageId].title).toBe('Start here');
  });

  it('takes an honest answer the second time as it is', async () => {
    const { run, adapter } = await setup([
      () => finish(CLAIM),
      () => finish('That paragraph is already split into two, so nothing needed changing.')
    ]);
    const { result } = await run('Split the opening paragraph into two.', { scope: 'page' });
    expect(adapter.requests).toHaveLength(2);
    expect(result).toMatchObject({
      status: 'no-changes',
      summary: 'That paragraph is already split into two, so nothing needed changing.'
    });
    expect(result?.checks ?? []).not.toContainEqual({ status: 'issue', text: UNAPPLIED_EDIT_CHECK });
  });

  it('does not send back a reply that claims no change', async () => {
    const { run, adapter } = await setup([() => finish('That paragraph is already split. Split the list too if you want it shorter.')]);
    const { result } = await run('Is the opening paragraph split?', { scope: 'page' });
    expect(adapter.requests).toHaveLength(1);
    expect(result).toMatchObject({
      status: 'no-changes',
      summary: 'That paragraph is already split. Split the list too if you want it shorter.'
    });
  });

  it.each(['Done.', ''])('flags a reply that says nothing more ("%s") once sent back', async (again) => {
    const { session, run, adapter } = await setup([() => finish(CLAIM), () => finish(again)]);
    const { result } = await run('Split the opening paragraph into two.', { scope: 'page' });
    expect(adapter.requests).toHaveLength(2);
    expect(result).toMatchObject({ status: 'no-changes', summary: UNAPPLIED_EDIT });
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('sends back a claim after a read or a change that found nothing to change', async () => {
    const { session, run, adapter } = await setup([
      () => [call('r0', 'read_page', { pageId: session.state.site.homePageId })],
      () => finish('Updated the home page title.'),
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start here' }]
        })
      ],
      () => finish('Renamed the home page to Start here.')
    ]);
    const { result } = await run('Rename the home page to Start here');
    expect(adapter.requests).toHaveLength(4);
    expect(lastUserText(adapter.requests[2])).toMatch(/nothing on the site changed/);
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
  });

  it('flags a claim after a refused change without sending it back', async () => {
    const { session, run, adapter } = await setup([
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'page.update', pageId: 'p_missing', title: 'Start here' }]
        })
      ],
      () => finish('I renamed the home page to Start here.')
    ]);
    const revision = session.revision;
    const { result } = await run('Rename the home page to Start here');
    expect(adapter.requests).toHaveLength(2);
    expect(result).toMatchObject({ status: 'no-changes', summary: UNAPPLIED_EDIT });
    expect(result?.checks).toContainEqual({ status: 'issue', text: UNAPPLIED_EDIT_CHECK });
    expect(session.revision).toBe(revision);
  });

  it.each([
    CLAIM,
    'Updated the heading.',
    "Heading changed to 'Rooms with character' and text color set to red.",
    "Headline rewritten to 'Warm, welcoming homes'.",
    'Text color set to red.',
    'Font size increased to 42px.',
    'Primary button label updated.',
    "Successfully changed the heading text to 'Homes with soul'.",
    "I've now shortened the hero copy.",
    'The heading has been updated to Calm rooms.',
    'Both paragraphs are now split.',
    'I split the opening paragraph, with no wording changes.',
    '- Removed the second button.',
    'The opening paragraph was split.',
    "I've rewritten the introduction.",
    'I built the pricing section.',
    'تم التعديل في صفحة الحجز.',
    'تم تحديث رابط الزر.',
    'تم تحديث الرابط لفتح صفحة الحجز بدلاً من الوجهة السابقة.',
    'تم التعديل في صفحة المتجر: الزر يفتح العربة بدلا من وجهته السابقة.',
    'لقد قمت بتغيير ترتيب الأقسام.',
    'He actualizado el título de la página.',
    'J’ai modifié le titre.',
    'Ich habe die Überschrift geändert.',
    'Ik heb de kop aangepast.',
    '已将联系按钮移至页面底部。',
    "I didn't touch the links, but I split the opening paragraph.",
    'I moved the button to the footer.',
    'I linked to the pricing page from the hero.',
    'I fixed the link so it would open in a new tab.',
    'I shortened the earlier version of the intro.',
    'I removed any empty sections.',
    'The buttons were hidden on phones.',
    'I trimmed the intro; the list stays as it was.',
    'I updated the heading, and I rewrote the intro in the previous request.',
    'I updated the heading for your review.',
    'I moved to a two-column layout.',
    'Fixed the link so it would open in a new tab.',
    'The list stays as it was; I trimmed the intro.'
  ])('hears "%s" as a claimed change', (text) => {
    expect(claimsEdit(text)).toBe(true);
  });
  it.each([
    'The About page is open.',
    'The heading already reads “Heading changed to Shorter”.',
    'هل تم التعديل؟',
    'تم التعديل سابقًا.',
    'تم التعديل في الطلب السابق بدلًا من اليوم.',
    'هل تم التعديل في القائمة بدلاً من الصفحة السابقة؟',
    'لم أعدل العنوان.',
    'يمكنك تعديل النص في المحرر.',
    'الزر يفتح صفحة التواصل بالفعل.',
    'لم يتغير شيء. تم التعديل في الطلب السابق.',
    '«تم التعديل» هو عنوان الصفحة.',
    'No he actualizado nada.',
    'He cambiado de página.',
    'Je n’ai rien modifié.',
    'Ich habe die Überschrift nicht geändert.',
    'Ik heb de kop niet aangepast.',
    '已将联系按钮移至页面底部吗？',
    'The heading changed in the previous request.',
    'The button set to primary would stand out more.',
    'A heading changed by the author stays in place.',
    'Has the heading changed?',
    'There is no Careers page.',
    'Split the opening paragraph before “See the preparation guide” to make it easier to scan.',
    'I can split the opening paragraph if you want.',
    'Nothing was changed.',
    "I haven't changed anything.",
    'The paragraph was already split.',
    'Should I split the opening paragraph?',
    'The button reads “I updated this”.',
    'I could not split it because the paragraph is one line.',
    'I moved to the About page.',
    'I made no changes. A working calculator needs Developer mode.',
    'I changed nothing on the page.',
    'Updated copy would read “Book a visit”.',
    'I updated this in the previous request.',
    'Should I have updated the heading?',
    'Which section was updated, and which one still needs work?',
    "I've rewritten the introduction below for you to review.",
    'I updated the heading earlier.',
    'I updated the heading last turn.',
    'I moved to the About page so you can see it.',
    'If the heading was updated, and the spacing was adjusted, the page should match the mockup.'
  ])('hears "%s" as no claimed change', (text) => {
    expect(claimsEdit(text)).toBe(false);
  });
});

describe('read-only questions (#203)', () => {
  const contactOf = (session: ProjectSession) => {
    const page = Object.values(session.state.pages).find((p) => p.title === 'Contact')!;
    const nodeId = page.rootIds.find(
      (id) => session.state.components[(page.nodes[id] as InstanceNode).definitionId]?.componentId === 'contact.details'
    )!;
    const hours = ((page.nodes[nodeId] as InstanceNode).props.items as ListItem[]).find((i) => i.label === 'Hours')!;
    return { page, nodeId, hours, owner: { kind: 'page' as const, id: page.id } };
  };
  /** Counts the calls that take, keep, release or write through the project's write lock. */
  const watchLock = (session: ProjectSession) => {
    const calls: string[] = [];
    for (const name of ['beginRun', 'completeRun', 'abortRun', 'apply'] as const) {
      const original = session[name].bind(session) as (...a: unknown[]) => unknown;
      (session as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
        calls.push(name);
        return original(...a);
      };
    }
    return calls;
  };

  it('answers with the Inspector path it located, offering only reads and never holding the project', async () => {
    let target!: ReturnType<typeof contactOf>;
    let editingMidRun: boolean | null = null;
    let orchRef: Orchestrator | null = null;
    let compiles = 0;
    const { session, run, adapter, events, orch } = await setup(
      [
        () => [call('q1', 'read_page', { pageId: target.page.id })],
        () => {
          editingMidRun = orchRef!.editing;
          return [
            call('q2', 'locate_field', {
              target: { kind: 'prop', owner: target.owner, nodeId: target.nodeId, prop: 'items', itemId: target.hours.id, field: 'value' }
            })
          ];
        },
        () =>
          finish(
            'The hours read “Monday to Friday, 9am – 5pm”. Change them at Contact → Contact details → Content → Contact methods → Hours → Value.'
          )
      ],
      {
        compileAll: async () => {
          compiles++;
          return [];
        }
      }
    );
    orchRef = orch;
    target = contactOf(session);
    const lock = watchLock(session);
    const { result } = await run('Tell me the studio hours and where I change them. Leave the site unchanged.', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'no-changes', ask: true, changes: [], canUndo: false });
    const path = ['Contact', 'Contact details', 'Content', 'Contact methods', 'Hours', 'Value'];
    expect(result?.locations).toEqual([
      {
        destination: { kind: 'prop', owner: target.owner, nodeId: target.nodeId, prop: 'items', itemId: target.hours.id, field: 'value' },
        path
      }
    ]);
    // The tool told the model the exact path and the value it found there.
    const located = adapter.requests[2].items.at(-1) as { content: string };
    expect(JSON.parse(located.content)).toMatchObject({ path: path.join(' → '), value: 'Monday to Friday, 9am – 5pm' });
    expect(adapter.requests[0].tools.map((t) => t.name)).toEqual([
      'read_project',
      'read_page',
      'inspect_element',
      'read_component',
      'search_components',
      'search_assets',
      'search_site_content',
      'audit_seo',
      'audit_performance',
      'validate_project',
      'inspect_layout',
      'locate_field',
      'request_clarification',
      'read_source',
      'request_tools'
    ]);
    expect(adapter.requests[0].system).toMatch(/read-only question/);
    expect(lock).toEqual([]);
    expect(compiles).toBe(0);
    expect(editingMidRun).toBe(false);
    expect(events.filter((e) => e.kind === 'status').map((e) => [e.status, e.mode])).toEqual([
      ['preparing', 'ask'],
      ['running', 'ask'],
      ['no-changes', 'ask']
    ]);
    expect(JSON.stringify(adapter.requests[0].items)).not.toContain('workedExamples');
    // The question it may ask cannot be one that widens what may change.
    const clarify = adapter.requests[0].tools.find((t) => t.name === 'request_clarification')!;
    expect(Object.keys((clarify.parameters as { properties: object }).properties)).not.toContain('widenScope');
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('is told what importing posts again does with what an earlier import brought, and only when asked about importing (#2796)', async () => {
    const questions = [
      'Explain whether importing another WordPress export updates existing content or creates new items in this build. Do not import or edit anything.',
      'Will a second Markdown import overwrite my edits?',
      'If I re-import my blog, do I get duplicates?',
      'If I import the same folder again, will it duplicate my entries?'
    ];
    // Each wording is read as a question about importing again; one of them stands for all in a run.
    for (const text of questions) expect(asksAboutImportingPosts(text), text).toBe(true);
    {
      const text = questions[0];
      const { run, adapter } = await setup([() => finish('Answered.')]);
      await run(text, { mode: 'ask' });
      const system = adapter.requests[0].system;
      expect(system, text).toMatch(/read-only question/);
      expect(system, text).toMatch(/Already here/);
      expect(system, text).toMatch(/Skip them \(the default\)/);
      expect(system, text).toMatch(/Update them from the export \(from the folder, for Markdown\)/);
      expect(system, text).toMatch(/Nothing is imported until the author confirms the review, and one Undo takes the whole import back/);
      // Each post that differs can be compared and kept as it is while the rest are updated (#5708), whole.
      expect(system, text).toMatch(/the author can keep any of those as it is and the rest are updated/);
      expect(system, text).toMatch(/to compare the version in the project with the source's, without saying which side changed/);
      expect(system, text).toMatch(/A post is updated or kept whole/);
      expect(system, text).toMatch(/never merges the author's edits with the source's/);
      expect(system, text).toMatch(
        /a WordPress post \(or page\) by its site and post ID, a Markdown post by its file's place in the same folder/
      );
      expect(system, text).toMatch(/sections the author added to a page stay/);
      expect(system, text).toMatch(/a copy of the folder in another place comes in as new/);
      expect(system, text).toMatch(/Asked how importing works, answer it: open the import only when the author asks to import/);
    }
    const { run, adapter } = await setup([() => finish('Monday to Friday.')]);
    await run('What are the studio hours?', { mode: 'ask' });
    expect(adapter.requests[0].system).not.toMatch(/Importing posts again/);
    for (const text of ['Import a font for the headings', 'Import this component package', 'Write a blog post about our new hours'])
      expect(asksAboutImportingPosts(text), text).toBe(false);
  });

  it('lets the author edit while it reads, and answers from the site as it was asked about', async () => {
    let target!: ReturnType<typeof contactOf>;
    let manual: Awaited<ReturnType<ProjectSession['apply']>> | null = null;
    const { session, run, adapter } = await setup([
      async () => {
        manual = await session.apply(
          {
            operations: [
              {
                type: 'instance.setProp',
                owner: target.owner,
                nodeId: target.nodeId,
                prop: 'items',
                itemId: target.hours.id,
                value: { value: 'Weekends only' }
              }
            ]
          },
          { label: 'Edit Value', source: 'user' }
        );
        return [
          call('q1', 'locate_field', {
            target: { kind: 'prop', owner: target.owner, nodeId: target.nodeId, prop: 'items', itemId: target.hours.id, field: 'value' }
          })
        ];
      },
      () => finish('Monday to Friday, 9am – 5pm.')
    ]);
    target = contactOf(session);
    const asked = session.revision;
    const { result } = await run('What are the hours?', { mode: 'ask' });
    expect(manual).toMatchObject({ ok: true });
    expect(result?.status).toBe('no-changes');
    expect(JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content)).toMatchObject({
      value: 'Monday to Friday, 9am – 5pm',
      revision: asked
    });
    expect(session.revision).toBe(asked + 1);
    // The author's edit is theirs: saved, and one step of their own history.
    expect(
      ((contactOf(session).page.nodes[target.nodeId] as InstanceNode).props.items as ListItem[]).find((i) => i.id === target.hours.id)
        ?.value
    ).toBe('Weekends only');
    expect(session.historyInfo().entries).toHaveLength(1);
  });

  it('refuses every way of changing the site, and a question cannot widen it', async () => {
    let target!: ReturnType<typeof contactOf>;
    let orchRef: Orchestrator | null = null;
    let asked: ChatMessage['questions'];
    const { session, run, adapter, events, orch } = await setup([
      () => [call('w1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', title: 'Sneaky' }] })],
      () => [call('w2', 'upsert_page_with_sections', { title: 'Sneaky', sections: [] })],
      () => [call('w3', 'update_selected_props', { props: { heading: 'Changed' } })],
      () => {
        setTimeout(() => {
          const q = [...events]
            .reverse()
            .find((e) => e.kind === 'message' && e.message?.questions?.length)
            ?.message?.questions?.at(-1);
          asked = structuredClone(
            [...events].reverse().find((e) => e.kind === 'message' && e.message?.questions?.length)?.message?.questions
          );
          orchRef!.answer(orchRef!.runId!, q!.id!, 'yes');
        }, 20);
        return [call('w4', 'request_clarification', { question: 'May I change the heading?', widenScope: true })];
      },
      () => finish('I cannot change the site from a question.')
    ]);
    orchRef = orch;
    target = contactOf(session);
    const lock = watchLock(session);
    const selection = { owner: target.owner, instancePath: [], nodeId: target.nodeId };
    const { result } = await run('Change the heading', { mode: 'ask', selection, selectionLabel: 'Contact details' });
    expect(result).toMatchObject({ status: 'no-changes', ask: true });
    const results = adapter.requests.slice(1, 4).map((r) => JSON.stringify(r.items.at(-1)));
    for (const r of results) expect(r).toContain('Unknown tool');
    expect(asked?.[0]).toMatchObject({ text: 'May I change the heading?', choices: [] });
    expect(asked?.[0].widen).toBeUndefined();
    expect(lock).toEqual([]);
    expect(Object.values(session.state.pages).some((p) => p.title === 'Sneaky')).toBe(false);
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('sends an answer that names an Inspector path it never located back once to locate it', async () => {
    let target!: ReturnType<typeof contactOf>;
    const { session, run, adapter } = await setup([
      () => finish('Change them at Contact details → Content → Hours → Value.'),
      () => [
        call('l1', 'locate_field', {
          target: { kind: 'prop', owner: target.owner, nodeId: target.nodeId, prop: 'items', itemId: target.hours.id, field: 'value' }
        })
      ],
      () => finish('Change them at Contact → Contact details → Content → Contact methods → Hours → Value.')
    ]);
    target = contactOf(session);
    const { result } = await run('Where do I change the hours?', { mode: 'ask' });
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('without having located the places it names');
    expect(result).toMatchObject({
      status: 'no-changes',
      summary: 'Change them at Contact → Contact details → Content → Contact methods → Hours → Value.'
    });
    expect(result?.locations).toHaveLength(1);
  });

  it('nudges only once, and calls an empty answer a failure rather than an answer', async () => {
    const once = await setup([() => finish('Try Content → Hours.'), () => finish('Try Content → Hours.')]);
    expect((await once.run('Where?', { mode: 'ask' })).result).toMatchObject({ status: 'no-changes', summary: 'Try Content → Hours.' });
    expect(once.adapter.requests).toHaveLength(2);
    const empty = await setup([() => finish('')]);
    expect((await empty.run('Anything?', { mode: 'ask' })).result).toMatchObject({ status: 'failed', ask: true });
  });

  it('links site settings and a page setting the answer points to, and never asks about them again (#1949)', async () => {
    let about!: { id: string };
    const answer =
      'Set the favicon at Site styles → Site details → Images → Favicon, the public website address at Site styles → Site details → Website → Public URL, and the About page’s link preview image at About → Search & sharing → Sharing image.';
    const { session, run, adapter, events } = await setup([
      () => finish('Set the favicon under Site styles → Site details, and the About preview image in the page’s Search & sharing.'),
      () => [call('l1', 'locate_field', { target: { kind: 'site', field: 'favicon' } })],
      () => [call('l2', 'locate_field', { target: { kind: 'site', field: 'baseUrl' } })],
      () => [call('l3', 'locate_field', { target: { kind: 'pageSeo', pageId: '/about/', field: 'socialImage' } })],
      () => finish(answer)
    ]);
    about = Object.values(session.state.pages).find((p) => p.title === 'About')!;
    const revision = session.revision;
    const { result } = await run('Where do I set the site favicon, the public website URL, and the About page’s link preview image?', {
      mode: 'ask'
    });
    expect(result).toMatchObject({ status: 'no-changes', summary: answer });
    expect(result?.locations).toEqual([
      { destination: { kind: 'site', field: 'favicon' }, path: ['Site settings', 'Site details', 'Images', 'Favicon'] },
      { destination: { kind: 'site', field: 'baseUrl' }, path: ['Site settings', 'Site details', 'Website', 'Public URL'] },
      { destination: { kind: 'pageSeo', pageId: about.id, field: 'socialImage' }, path: ['About', 'Search & sharing', 'Sharing image'] }
    ]);
    // The check asks the model to link what it said, keeping its guidance, and never to talk about its tools.
    const nudge = JSON.stringify(adapter.requests[1].items.at(-1));
    expect(nudge).toContain('Keep the guidance you gave');
    expect(nudge).toContain('never mention tools');
    expect(events.some((e) => e.kind === 'open-editor')).toBe(false);
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().entries).toHaveLength(0);
  });

  it('keeps the first answer when the check finds nothing to link (#1949)', async () => {
    const first = 'Open Site styles → Site details → Images → Favicon and choose a square image.';
    const { run, adapter } = await setup([
      () => finish(first),
      () => [call('l1', 'locate_field', { target: { kind: 'site', field: 'nothing' } })],
      () => finish('locate_field only works for content inside components, so I can’t verify the paths I gave earlier.')
    ]);
    const { result } = await run('Where do I set the favicon?', { mode: 'ask' });
    expect(adapter.requests).toHaveLength(3);
    expect(result).toMatchObject({ status: 'no-changes', summary: first });
    expect(result?.locations ?? []).toEqual([]);
  });

  it('keeps the first answer when the check is stopped, and when it links a place but answers nothing (#1949)', async () => {
    const first = 'Open Site styles → Site details → Images → Favicon.';
    let orchRef: Orchestrator | null = null;
    const stopped = await setup([
      () => finish(first),
      () => {
        setTimeout(() => orchRef!.stop(), 30);
        return [call('c1', 'request_clarification', { question: 'Which image?' })];
      }
    ]);
    orchRef = stopped.orch;
    // Stopped stays stopped, and says the answer it had.
    expect((await stopped.run('Where do I set the favicon?', { mode: 'ask' })).result).toMatchObject({
      status: 'cancelled',
      summary: first
    });
    // A failure the AI setup must fix keeps its way to Settings.
    const rejected = await setup([() => finish(first), () => [{ type: 'error', code: 'auth', message: 'Invalid API key' }]]);
    expect((await rejected.run('Where do I set the favicon?', { mode: 'ask' })).result).toMatchObject({ status: 'failed', repair: 'key' });
    const linked = await setup([
      () => finish(first),
      () => [call('l1', 'locate_field', { target: { kind: 'site', field: 'favicon' } })],
      () => finish('')
    ]);
    const { result } = await linked.run('Where do I set the favicon?', { mode: 'ask' });
    expect(result).toMatchObject({
      status: 'no-changes',
      summary: first,
      locations: [{ destination: { kind: 'site', field: 'favicon' } }]
    });
    // The answer the card keeps is the one the message says.
    const said = [...linked.events].reverse().find((e) => e.kind === 'message' && e.message?.role === 'assistant')?.message;
    expect(said?.text).toBe(first);
  });

  it('answers from what the author chose once the check asked them something (#1949)', async () => {
    let orchRef: Orchestrator | null = null;
    const { run, orch, events } = await setup([
      () => finish('On desktop, open Site styles → Site details → Images → Favicon.'),
      () => {
        setTimeout(() => {
          const q = [...events]
            .reverse()
            .find((e) => e.kind === 'message' && e.message?.questions?.length)
            ?.message?.questions?.at(-1);
          orchRef!.answer(orchRef!.runId!, q!.id!, 'Mobile');
        }, 20);
        return [call('c1', 'request_clarification', { question: 'Desktop or mobile?', choices: ['Desktop', 'Mobile'] })];
      },
      () => finish('On mobile, the favicon is set from a desktop: the editor runs on desktops only.')
    ]);
    orchRef = orch;
    const { result } = await run('Where do I set the favicon?', { mode: 'ask' });
    expect(result).toMatchObject({
      status: 'no-changes',
      summary: 'On mobile, the favicon is set from a desktop: the editor runs on desktops only.'
    });
  });

  it('takes an answer as it stands once it has looked a place up, found or not (#1949)', async () => {
    const answer = 'Open Site styles → Crawlers and choose who may read the site.';
    const { run, adapter } = await setup([
      () => [call('l1', 'locate_field', { target: { kind: 'pageSeo', pageId: 'pg_gone', field: 'title' } })],
      () => finish(answer)
    ]);
    const { result } = await run('Where do I block AI crawlers?', { mode: 'ask' });
    expect(adapter.requests).toHaveLength(2);
    expect(result).toMatchObject({ status: 'no-changes', summary: answer });
  });

  it.each(['The toggle switches the prices from Monthly → Annual.', 'The Pro plan went from $10 → $12 a month.'])(
    'keeps an answer whose arrows are not a path in the editor: "%s" (#1949)',
    async (answer) => {
      const { run, adapter } = await setup([() => finish(answer), () => finish('Sorry, I cannot verify that.')]);
      const { result } = await run('How does the pricing toggle work?', { mode: 'ask' });
      expect(result).toMatchObject({ status: 'no-changes', summary: answer });
      expect(adapter.requests).toHaveLength(1);
    }
  );

  it('can be stopped while it waits for an answer, still without touching the project', async () => {
    let orchRef: Orchestrator | null = null;
    const { session, run, orch, events } = await setup([
      () => {
        setTimeout(() => {
          const asked = [...events].reverse().find((e) => e.kind === 'status' && e.status === 'awaiting-input');
          expect(asked?.mode).toBe('ask');
          orchRef!.stop();
        }, 30);
        return [call('c1', 'request_clarification', { question: 'Which page?' })];
      }
    ]);
    orchRef = orch;
    const lock = watchLock(session);
    const { result } = await run('Where is the phone number?', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'cancelled', ask: true });
    expect(lock).toEqual([]);
  });

  it('leaves a running question alone when an earlier turn is undone meanwhile', async () => {
    let orchRef: Orchestrator | null = null;
    let editRun = '';
    let undone: { ok: boolean } | null = null;
    const { session, run, orch, events } = await setup([
      () => [call('e1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'site.update', name: 'Renamed' }] })],
      () => finish('Renamed the site.'),
      async () => {
        undone = await orchRef!.undoTurn(editRun);
        return finish('It is called Test.');
      }
    ]);
    orchRef = orch;
    editRun = (await run('Rename the site')).runId;
    const from = events.length;
    const { runId } = await run('What is the site called?', { mode: 'ask' });
    expect(undone).toEqual({ ok: true });
    expect(session.state.site.name).toBe('Test');
    // The undone turn keeps what it said and History says it is undone, so nothing is sent for it: every event while
    // the question runs is the question's.
    expect(events.slice(from).some((e) => e.kind === 'message' && e.message?.runId === editRun)).toBe(false);
    expect(orch.conversation?.messages.find((m) => m.role === 'assistant' && m.runId === editRun)?.result).toMatchObject({
      summary: 'Renamed the site.',
      canUndo: true
    });
    const statuses = events.slice(from).filter((e) => e.kind === 'status');
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((e) => e.runId === runId)).toBe(true);
  });

  it('keeps the turn as it was said when it is undone from chat and redone from the toolbar, also after reopening (issue 276)', async () => {
    const { session, run, orch, adapter } = await setup([
      () => [call('e1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'site.update', name: 'Renamed' }] })],
      () => finish('Renamed the site.'),
      () => finish('It is called Test.'),
      () => finish('It is called Renamed.')
    ]);
    const { runId } = await run('Rename the site');
    const turn = (c: Conversation | null) => c?.messages.find((m) => m.role === 'assistant' && m.runId === runId);
    /** What the model was told the assistant said in earlier turns, in its latest request. */
    const replayed = () =>
      adapter.requests
        .at(-1)!
        .items.flatMap((i) => (i.kind === 'assistant' ? [i.text] : []))
        .join('\n');

    expect(await orch.undoTurn(runId)).toEqual({ ok: true });
    expect(session.state.site.name).toBe('Test');
    expect(turnState(turn(orch.conversation)!, session.historyInfo())).toMatchObject({
      standing: 'undone',
      result: { summary: 'Renamed the site.', canUndo: true }
    });
    expect(undoableId(orch.conversation!.messages, session.historyInfo())).toBeUndefined();
    await run('What is the site called?', { mode: 'ask' });
    expect(replayed()).toContain('Renamed the site. These changes were undone afterwards.');

    // Redo from the toolbar puts the change back, and the turn with it: applied, and offered Undo turn again.
    expect((await session.redo()).ok).toBe(true);
    expect(session.state.site.name).toBe('Renamed');
    expect(turn(orch.conversation)?.result).toMatchObject({ summary: 'Renamed the site.', canUndo: true });
    expect(turnState(turn(orch.conversation)!, session.historyInfo())?.standing).toBe('applied');
    expect(undoableId(orch.conversation!.messages, session.historyInfo())).toBe(turn(orch.conversation)!.id);
    await run('And now?', { mode: 'ask' });
    expect(replayed()).toContain('Renamed the site.');
    expect(replayed()).not.toContain('undone');

    // Closed and opened again, the turn reads the same as the site.
    await session.close();
    const again = await ProjectSession.open(session.dir, 'test');
    const reopened = new Orchestrator({
      session: () => again,
      adapter: async () => ({ error: 'unused' }),
      emit: () => undefined,
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: () => undefined
    });
    const conv = (await reopened.loadConversations()).active;
    expect(again.state.site.name).toBe('Renamed');
    expect(turnState(turn(conv)!, again.historyInfo())).toMatchObject({
      standing: 'applied',
      result: { summary: 'Renamed the site.', canUndo: true }
    });
    expect(undoableId(conv.messages, again.historyInfo())).toBe(turn(conv)!.id);
    await again.close();
  });

  it('stops without undoing anything, since a question changed nothing', async () => {
    let orchRef: Orchestrator | null = null;
    const { session, run, orch } = await setup([
      async () => {
        orchRef!.stop();
        await new Promise((r) => setTimeout(r, 5));
        return [call('s1', 'read_project', {})];
      }
    ]);
    orchRef = orch;
    const lock = watchLock(session);
    const { result } = await run('What is on the Home page?', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'cancelled', ask: true });
    expect(lock).toEqual([]);
  });

  it('audits the site’s SEO in a question and in an edit, for the whole site and one page by its route (#593)', async () => {
    for (const mode of ['ask', 'edit'] as const) {
      const { session, run, adapter, events } = await setup([
        () => [call('a1', 'audit_seo', {})],
        () => [call('a2', 'audit_seo', { pageId: '/about/', pillar: 'content' })],
        () => finish('Here is what the audit found.')
      ]);
      const about = Object.values(session.state.pages).find((p) => p.route === '/about/')!;
      const asked = session.revision;
      const { result } = await run('How is my SEO?', mode === 'ask' ? { mode: 'ask' } : {});
      expect(result?.status, mode).toBe('no-changes');
      expect(
        adapter.requests[0].tools.map((t) => t.name),
        mode
      ).toContain('audit_seo');
      const site = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
      expect(site, mode).toMatchObject({
        revision: asked,
        scope: {},
        total: expect.any(Number),
        counts: expect.any(Object),
        links: { pages: session.state.site.pageOrder.length }
      });
      const page = JSON.parse((adapter.requests[2].items.at(-1) as { content: string }).content);
      expect(page, mode).toMatchObject({ scope: { pageId: about.id, pillar: 'content' }, links: { pageId: about.id } });
      for (const f of page.findings) expect(f.pillar).toBe('content');
      const activities =
        [...events].reverse().find((e) => e.kind === 'message' && e.message?.activities?.length)?.message?.activities ?? [];
      expect(
        activities.map((a) => a.label),
        mode
      ).toEqual(expect.arrayContaining(['Checking site SEO', `Checking SEO for ${about.title}`]));
      expect(session.revision, mode).toBe(asked);
    }
  });

  it('validates the project and measures a page in the live preview in a question, changing nothing (#1409)', async () => {
    const measured: Array<[string, number]> = [];
    let compiles = 0;
    let sessionRef: ProjectSession | null = null;
    const broken = { severity: 'error' as const, code: 'COMPILE_ERROR', message: 'Hero.svelte does not build.' };
    const { session, run, adapter } = await setup(
      [
        () => [call('v1', 'validate_project', { profile: 'component' })],
        () => [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })],
        () => finish('The home page is wider than a phone screen.')
      ],
      {
        compileAll: async () => {
          compiles++;
          return [broken];
        },
        inspectLayout: async (pageId, width) => {
          measured.push([pageId, width]);
          return {
            viewportWidth: 390,
            documentWidth: 520,
            issues: [{ kind: 'horizontal-overflow', message: 'The page is wider than the screen.' }],
            previewRevision: sessionRef!.revision
          };
        }
      }
    );
    sessionRef = session;
    const lock = watchLock(session);
    const asked = session.revision;
    const { result } = await run('Check my site for problems and mobile overflow', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'no-changes', ask: true, changes: [], canUndo: false });
    expect(adapter.requests[0].system).toMatch(/validate_project lists problems in the site's pages and settings/);
    // The build's errors reach the question, as an edit's validation reports them.
    const validated = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(validated).toMatchObject({ ok: true, revision: asked, profile: 'component' });
    expect(JSON.stringify(validated)).toContain('Hero.svelte does not build.');
    expect(compiles).toBe(1);
    const inspected = JSON.parse((adapter.requests[2].items.at(-1) as { content: string }).content);
    expect(inspected).toMatchObject({
      ok: true,
      revision: asked,
      viewport: 'phone',
      report: { issues: [{ kind: 'horizontal-overflow' }] }
    });
    expect(measured).toEqual([[session.state.site.homePageId, 390]]);
    // The card lists the layout check it ran, as an edit's does.
    expect(result?.checks).toEqual(
      expect.arrayContaining([
        {
          status: 'issue',
          text: 'Content is wider than the screen at phone width on Home.',
          pageId: session.state.site.homePageId,
          viewport: 'phone'
        }
      ])
    );
    expect(lock).toEqual([]);
    expect(session.revision).toBe(asked);
  });

  it('offers whole-page checks in focused Ask and a paginated launch review on capable native models (#1409)', () => {
    const state = createStarterState('business', 'Test', false);
    for (const [capabilities, focused] of [
      [{ toolCalling: 'native' as const, contextWindowTokens: 400_000 }, false],
      [{ toolCalling: 'native' as const, contextWindowTokens: 32_000 }, true],
      [{ toolCalling: 'native' as const, contextWindowTokens: 20_480 }, true],
      [{ toolCalling: 'native' as const, contextWindowTokens: 20_479 }, true],
      [{ toolCalling: 'constrained-json' as const, contextWindowTokens: 32_768 }, true],
      [{ toolCalling: 'constrained-json' as const, contextWindowTokens: 200_000 }, true]
    ] as const) {
      const label = `${capabilities.toolCalling} ${capabilities.contextWindowTokens}`;
      const ask = toolsForRun({ state, selection: null, capabilities, codeEnabled: false, definitionOps: false, ask: true });
      expect(ask.focused, label).toBe(focused);
      const tool = (name: string) => ask.tools.find((t) => t.name === name)!;
      const props = (name: string) => Object.keys((tool(name).parameters as { properties: Record<string, unknown> }).properties).sort();
      const profiles = (tool('validate_project').parameters as { properties: { profile: { enum: string[] } } }).properties.profile.enum;
      if (focused) {
        expect(props('inspect_layout'), label).toEqual(['pageId', 'scheme', 'viewport']);
        // Whichever a model reads, signature brief or native description, it never says to pass refs.
        for (const text of [tool('inspect_layout').brief, tool('inspect_layout').description]) expect(text, label).not.toMatch(/refs/);
        if (capabilities.toolCalling === 'native' && capabilities.contextWindowTokens >= 20_480) {
          expect(props('validate_project'), label).toEqual(['list', 'offset', 'profile']);
          expect(profiles, label).toEqual(['schema', 'component', 'project']);
          expect(tool('validate_project').brief, label).toContain('nextOffset');
        } else {
          expect(props('validate_project'), label).toEqual(['profile']);
          expect(profiles, label).toEqual(['schema', 'component']);
        }
      } else {
        expect(props('inspect_layout'), label).toEqual(['pageId', 'refs', 'scheme', 'viewport']);
        expect([...profiles].sort(), label).toEqual(['component', 'preview', 'project', 'schema']);
      }
    }
  });

  it('never passes off a check of a site the author changed since the question, or of a preview behind it, as one of the site asked about (#1409)', async () => {
    let sessionRef: ProjectSession | null = null;
    let asked = 0;
    let edited = false;
    const before = { severity: 'warning' as const, code: 'BEFORE_EDIT', message: 'There before the question.' };
    const after = { severity: 'warning' as const, code: 'AFTER_EDIT', message: 'Only after the author edited.' };
    const { session, run, adapter } = await setup(
      [
        () => [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })],
        () => [call('l2', 'inspect_layout', { pageId: '/', viewport: 'tablet' })],
        () => [calls(['v1', 'validate_project', { profile: 'component' }], ['v2', 'validate_project', {}])],
        () => finish('Checked what I could.')
      ],
      {
        inspectLayout: async (_pageId, width) => {
          if (width === 390) return { viewportWidth: 390, documentWidth: 390, issues: [], previewRevision: asked + 7 };
          // The author renames the site while the page is measured; the preview had served the site asked about.
          expect(
            (
              await sessionRef!.apply(
                { operations: [{ type: 'site.update', name: 'Renamed' }], expectedRevision: sessionRef!.revision },
                { label: 'Rename', source: 'user' }
              )
            ).ok
          ).toBe(true);
          edited = true;
          return { viewportWidth: width, documentWidth: width, issues: [], previewRevision: asked };
        }
      }
    );
    sessionRef = session;
    asked = session.revision;
    session.diagnostics = () => [edited ? after : before];
    const { result } = await run('Does the home page fit a phone and a tablet?', { mode: 'ask' });
    expect(result).toMatchObject({ status: 'no-changes', ask: true });
    const sent = (id: string) =>
      JSON.parse((adapter.requests.at(-1)!.items.find((i) => i.kind === 'tool_result' && i.callId === id) as { content: string }).content);
    // A preview serving another revision is no measurement of the site asked about.
    expect(sent('l1')).toMatchObject({ ok: false, revision: asked, error: { code: 'VALIDATION_FAILED' } });
    // Once the author has changed the site, even mid-measurement, a live check no longer speaks for the site asked about.
    for (const id of ['l2', 'v1'])
      expect(sent(id), id).toMatchObject({ ok: false, revision: asked, error: { code: 'STALE_REVISION', recoverable: false } });
    // Checking the documents alone still reads the site asked about, with the problems it had then.
    const schema = sent('v2');
    expect(schema).toMatchObject({ ok: true, revision: asked, profile: 'schema' });
    expect(JSON.stringify(schema)).toContain('BEFORE_EDIT');
    expect(JSON.stringify(schema)).not.toContain('AFTER_EDIT');
    // Neither measurement is a pass on the card.
    expect(result?.checks?.some((c) => c.status === 'pass')).toBe(false);
    expect(result?.checks).toEqual([
      {
        status: 'unverified',
        text: "Couldn't check the layout at phone width on Home, before later changes.",
        pageId: session.state.site.homePageId,
        viewport: 'phone'
      },
      {
        status: 'unverified',
        text: "Couldn't check the layout at tablet width on Home, before later changes.",
        pageId: session.state.site.homePageId,
        viewport: 'tablet'
      }
    ]);
  });

  it('says a check passed before the author changed the site, never as one of the site now (#1409)', async () => {
    let sessionRef: ProjectSession | null = null;
    const { session, run } = await setup(
      [
        () => [call('l1', 'inspect_layout', { pageId: '/', viewport: 'phone' })],
        async () => {
          expect(
            (
              await sessionRef!.apply(
                { operations: [{ type: 'site.update', name: 'Renamed' }], expectedRevision: sessionRef!.revision },
                { label: 'Rename', source: 'user' }
              )
            ).ok
          ).toBe(true);
          return finish('It fits a phone.');
        }
      ],
      { inspectLayout: async () => ({ viewportWidth: 390, documentWidth: 390, issues: [], previewRevision: sessionRef!.revision }) }
    );
    sessionRef = session;
    const { result } = await run('Does the home page fit a phone?', { mode: 'ask' });
    expect(result?.checks).toEqual([
      {
        status: 'unverified',
        text: 'Fits the screen at phone width on Home, before later changes.',
        pageId: session.state.site.homePageId,
        viewport: 'phone'
      }
    ]);
  });

  it('reads what the last export measured of the site and of one page, in a question and an edit, and says when nothing is measured (#1488)', async () => {
    for (const mode of ['ask', 'edit'] as const) {
      let status: PerformanceStatus | null = null;
      let measure = () => {};
      // Measured once the first call has said there is nothing yet, as an export the author ran meanwhile would be.
      const turns: Turn[] = [
        () => [call('p0', 'audit_performance', {})],
        () => (measure(), [call('p1', 'audit_performance', {})]),
        () => [call('p2', 'audit_performance', { route: '/about/' })],
        () => finish('Here is what was measured.')
      ];
      const { session, run, adapter, events } = await setup(turns, { performance: () => status });
      const about = Object.values(session.state.pages).find((p) => p.route === '/about/')!;
      const sample: PageSample = {
        complete: true,
        resources: [
          { url: '/about/', kind: 'html', bytes: 2048, preloaded: false, own: true },
          { url: '/assets/hero.jpg', kind: 'images', bytes: 300_000, preloaded: false, own: true }
        ],
        images: [],
        lcp: { kind: 'image', url: '/assets/hero.jpg', from: 'browser' }
      };
      const asked = session.revision;
      const report: PerformanceReport = {
        measuredAt: '2026-11-28T10:00:00.000Z',
        revision: asked,
        viewport: PERFORMANCE_VIEWPORT,
        budgets: { ...PERFORMANCE_BUDGETS },
        pages: [pagePerformance('/about/', about.title, sample)],
        cache: { host: 'cloudflare', file: null, path: '/_app/immutable/x.js', value: null, status: 'none' },
        findings: []
      };
      measure = () => void (status = { report, stale: true });
      const { result } = await run('Why is my site slow?', mode === 'ask' ? { mode: 'ask' } : {});
      expect(result?.status, mode).toBe('no-changes');
      expect(
        adapter.requests[0].tools.map((t) => t.name),
        mode
      ).toContain('audit_performance');
      const none = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
      expect(none, mode).toMatchObject({ status: 'not_measured' });
      const site = JSON.parse((adapter.requests[2].items.at(-1) as { content: string }).content);
      expect(site, mode).toMatchObject({
        revision: asked,
        measuredRevision: asked,
        stale: true,
        scope: 'site',
        pages: 1,
        rows: [{ route: '/about/', hero: { url: '/assets/hero.jpg', preloaded: false } }]
      });
      const page = JSON.parse((adapter.requests[3].items.at(-1) as { content: string }).content);
      expect(page.scope, mode).toEqual({ route: '/about/' });
      expect(
        page.findings.map((f: { code: string }) => f.code),
        mode
      ).toContain('PERF_HERO_NOT_PRELOADED');
      const activities =
        [...events].reverse().find((e) => e.kind === 'message' && e.message?.activities?.length)?.message?.activities ?? [];
      expect(
        activities.map((a) => a.label),
        mode
      ).toEqual(expect.arrayContaining(['Reading site performance', `Reading the performance of ${about.title}`]));
      expect(session.revision, mode).toBe(asked);
    }
  });

  it('stops a question repeating the same check of an unchanged site long before its budget (#2858)', async () => {
    let compiles = 0;
    // A small model that never stops checking: the same call, response after response.
    const { run, adapter, session } = await setup(
      Array.from({ length: 40 }, (_, i): Turn => () => [call(`v${i}`, 'validate_project', { profile: 'component' })]),
      { compileAll: async () => (compiles++, []) }
    );
    const asked = session.revision;
    const { result } = await run('Does my site have any problems?', { mode: 'ask' });
    // Checked once; told twice that it has the result, then told to answer; asking again ends the question.
    expect(adapter.requests).toHaveLength(4);
    expect(compiles).toBe(1);
    expect(JSON.stringify(adapter.requests[2].items.at(-1))).toMatch(/Not run again: you already made this exact call/);
    expect(adapter.requests[3].items.at(-1)).toEqual({ kind: 'user', text: ASK_REPEAT_NUDGE });
    expect(result).toMatchObject({ status: 'failed', summary: 'Stopped after repeating the same step before answering.' });
    expect(session.revision).toBe(asked);
  });

  it('answers once told to, after repeating a failing lookup (#2858)', async () => {
    const lookup = (id: string) => (): ModelEvent[] => [call(id, 'locate_field', { target: { kind: 'site', field: 'nothing' } })];
    const { run, adapter } = await setup([lookup('l1'), lookup('l2'), lookup('l3'), () => finish('Open Site styles to set the favicon.')]);
    const { result } = await run('Where do I set the favicon?', { mode: 'ask' });
    expect(adapter.requests).toHaveLength(4);
    // The lookup itself failed once, with its own error; the repeats are each told it already has that.
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).not.toMatch(/Not run again/);
    expect((adapter.requests[1].items.at(-1) as { isError?: boolean }).isError).toBe(true);
    expect(JSON.stringify(adapter.requests[2].items.at(-1))).toMatch(/Not run again/);
    expect(adapter.requests[3].items.at(-1)).toEqual({ kind: 'user', text: ASK_REPEAT_NUDGE });
    expect(result).toMatchObject({ status: 'no-changes', summary: 'Open Site styles to set the favicon.' });
  });

  it('runs identical reads in one response once, and reads again once the author changes the site (#2858)', async () => {
    let compiles = 0;
    let target!: ReturnType<typeof contactOf>;
    const { run, adapter, session } = await setup(
      [
        () => [
          calls(
            ['p1', 'validate_project', { profile: 'component' }],
            ['p2', 'validate_project', { profile: 'component' }],
            ['r1', 'read_project', {}],
            ['r2', 'read_project', {}]
          )
        ],
        async () => {
          await session.apply(
            {
              operations: [
                {
                  type: 'instance.setProp',
                  owner: target.owner,
                  nodeId: target.nodeId,
                  prop: 'items',
                  itemId: target.hours.id,
                  value: { value: 'Weekends only' }
                }
              ]
            },
            { label: 'Edit Value', source: 'user' }
          );
          return [call('p3', 'validate_project', { profile: 'component' })];
        },
        () => finish('No problems.')
      ],
      { compileAll: async () => (compiles++, []) }
    );
    target = contactOf(session);
    const { result } = await run('Does my site have any problems?', { mode: 'ask' });
    expect(result?.status).toBe('no-changes');
    const first = adapter.requests[1].items.slice(-4) as Array<{ callId: string; content: string }>;
    expect(first.map((r) => r.callId)).toEqual(['p1', 'p2', 'r1', 'r2']);
    expect(first.map((r) => /Not run again/.test(r.content))).toEqual([false, true, false, true]);
    // After the author's edit the check is a new one: run, and told the site changed since the question.
    expect(compiles).toBe(2);
    expect(JSON.stringify(adapter.requests[2].items.at(-1))).toMatch(/STALE_REVISION/);
  });

  it('once told to answer, still runs a new read sent twice in one response (#2858)', async () => {
    const check = (id: string) => (): ModelEvent[] => [call(id, 'validate_project', {})];
    const { run, adapter } = await setup([
      check('v1'),
      check('v2'),
      check('v3'),
      () => [calls(['r1', 'read_project', {}], ['r2', 'read_project', {}])],
      () => finish('No problems.')
    ]);
    const { result } = await run('Does my site have any problems?', { mode: 'ask' });
    expect(adapter.requests).toHaveLength(5);
    expect(adapter.requests[3].items.at(-1)).toEqual({ kind: 'user', text: ASK_REPEAT_NUDGE });
    const reads = adapter.requests[4].items.slice(-2) as Array<{ callId: string; content: string }>;
    expect(reads.map((r) => [r.callId, /Not run again/.test(r.content)])).toEqual([
      ['r1', false],
      ['r2', true]
    ]);
    expect(result).toMatchObject({ status: 'no-changes', summary: 'No problems.' });
  });

  it('keys a repeated read by its arguments in any order, and leaves reads that can change at the same revision alone (#2858)', () => {
    expect(snapshotReadKey('read_page', '{"pageId":"a","nodeId":"b"}', 3, 3)).toBe(
      snapshotReadKey('read_page', '{"nodeId":"b","pageId":"a"}', 3, 3)
    );
    expect(snapshotReadKey('read_page', '{"pageId":"a"}', 3, 3)).not.toBe(snapshotReadKey('read_page', '{"pageId":"b"}', 3, 3));
    expect(snapshotReadKey('read_page', '{"pageId":"a"}', 3, 3)).not.toBe(snapshotReadKey('read_page', '{"pageId":"a"}', 4, 4));
    // A read shows the site as asked about, whatever the author saves meanwhile; a component validation builds the site as it is.
    expect(snapshotReadKey('read_page', '{"pageId":"a"}', 3, 3)).toBe(snapshotReadKey('read_page', '{"pageId":"a"}', 3, 5));
    expect(snapshotReadKey('validate_project', '{}', 3, 3)).toBe(snapshotReadKey('validate_project', '{}', 3, 5));
    expect(snapshotReadKey('validate_project', '{"profile":"component"}', 3, 3)).not.toBe(
      snapshotReadKey('validate_project', '{"profile":"component"}', 3, 5)
    );
    expect(snapshotReadKey('validate_project', '{"profile":"schema"}', 1, 1)).not.toBeNull();
    for (const name of [
      'read_project',
      'read_layout',
      'read_component',
      'read_source',
      'inspect_element',
      'search_components',
      'search_assets',
      'search_site_content',
      'list_collection_entries',
      'read_collection_entry',
      'read_attached_file',
      'audit_seo',
      'locate_field'
    ])
      expect(snapshotReadKey(name, '{}', 1, 1), name).not.toBeNull();
    for (const [name, args] of [
      ['validate_project', '{"profile":"preview"}'],
      ['validate_project', '{"profile":"project"}'],
      ['inspect_layout', '{}'],
      ['audit_performance', '{}'],
      ['request_clarification', '{}'],
      ['apply_operations', '{}'],
      ['read_page', '{not json']
    ])
      expect(snapshotReadKey(name, args, 1, 1), name).toBeNull();
    // Arguments nested too deep to key are left to the tool, never an error of the run.
    expect(snapshotReadKey('read_page', `{"nodeId":${'['.repeat(20000)}${']'.repeat(20000)}}`, 1, 1)).toBeNull();
  });

  it('counts each repeat of an earlier read, so one response repeating it twice is told to answer (#2858)', async () => {
    const { run, adapter } = await setup([
      () => [call('a1', 'read_project', {})],
      () => [calls(['a2', 'read_project', {}], ['a3', 'read_project', {}])],
      () => finish('Here it is.')
    ]);
    const { result } = await run('What is on my site?', { mode: 'ask' });
    expect(adapter.requests[2].items.at(-1)).toEqual({ kind: 'user', text: ASK_REPEAT_NUDGE });
    expect(result).toMatchObject({ status: 'no-changes', summary: 'Here it is.' });
  });

  it('runs a fresh read sent twice in one response without counting it as a loop (#2858)', async () => {
    const pair = (a: string, b: string, args: unknown) => (): ModelEvent[] => [calls([a, 'read_project', args], [b, 'read_project', args])];
    const { run, adapter } = await setup([pair('a1', 'a2', {}), pair('b1', 'b2', { include: ['tokens'] }), () => finish('Here it is.')]);
    const { result } = await run('What is on my site?', { mode: 'ask' });
    expect(adapter.requests).toHaveLength(3);
    expect(adapter.requests.flatMap((r) => r.items).some((i) => i.kind === 'user' && i.text === ASK_REPEAT_NUDGE)).toBe(false);
    expect(result).toMatchObject({ status: 'no-changes', summary: 'Here it is.' });
  });

  it('reads again once the context budget has cut the first result, and answers from the site as asked after an editor save (#2858)', async () => {
    let target!: ReturnType<typeof contactOf>;
    const read = (id: string) => ({ id, name: 'read_project', arguments: '{}' });
    const { run, adapter, session } = await setup([
      () => [call('r1', 'read_project', {})],
      async (req) => {
        // As the context budget does: the first result, cut down in place.
        const first = req.items.find((i) => i.kind === 'tool_result' && i.callId === 'r1') as { content: string };
        first.content = JSON.stringify({ ok: true, revision: 0, superseded: 'read again' });
        return [{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [read('r2')] }];
      },
      async () => {
        await session.apply(
          {
            operations: [
              {
                type: 'instance.setProp',
                owner: target.owner,
                nodeId: target.nodeId,
                prop: 'items',
                itemId: target.hours.id,
                value: { value: 'Weekends only' }
              }
            ]
          },
          { label: 'Edit Value', source: 'user' }
        );
        return [{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [read('r3')] }];
      },
      () => finish('Here it is.')
    ]);
    target = contactOf(session);
    const { result } = await run('What is on my site?', { mode: 'ask' });
    const r2 = adapter.requests[2].items.at(-1) as { content: string; isError?: boolean };
    expect(r2.isError).toBeFalsy();
    expect(r2.content).not.toMatch(/Not run again/);
    // The author's save changes nothing the question reads: it is still the same read.
    const r3 = adapter.requests[3].items.at(-1) as { callId: string; content: string; isError?: boolean };
    expect(r3).toMatchObject({ callId: 'r3', isError: true });
    expect(JSON.parse(r3.content)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', recoverable: true, message: expect.stringMatching(/^Not run again/) }
    });
    expect(r3.content).not.toMatch(/Already read/);
    expect(result).toMatchObject({ status: 'no-changes', summary: 'Here it is.' });
  });
});
