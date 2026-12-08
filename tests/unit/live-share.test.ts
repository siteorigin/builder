import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LiveHostState, LiveJoinRequest, LiveRun, LiveStartResult, ProjectSnapshot, ProviderStatus } from '@shared/api';
import type { Participant, Presence } from '@shared/live/messages';
import {
  CURSOR_CHAT_LINGER_MS,
  CURSOR_CHAT_REFRESH_MS,
  CURSOR_INTERVAL_MS,
  MAX_CURSOR_CHAT_CHARS,
  MAX_CURSORS_SHOWN
} from '@shared/live/limits';
import { refKey } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryRoute } from '@shared/collections';
import {
  admittedGuests,
  distinctNames,
  hostAiProblem,
  OFFERED_ROLES,
  ROLE_LABELS,
  ROLES_HINT,
  waitingGuests
} from '../../src/renderer/src/lib/live-session';

/**
 * The editor's side of hosting a live session (#764): following the main process's session for the opening it belongs
 * to, copying the invite link only for a start that is still current, telling screen readers who waits, offering the
 * waiting room's answers, and keeping guests told where the host is. The preload bridge is a stand-in the test drives.
 */

interface StoreModule {
  getState(): {
    live: LiveHostState;
    liveNotice: { id: number; text: string };
    toasts: Array<{ text: string; kind: string }>;
    snapshot: ProjectSnapshot | null;
    shareOpen: boolean;
    shareStartFailure: string | null;
  };
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
}
interface LiveHostModule {
  followLive(): Array<() => void>;
  syncPresence(): () => void;
  startLive(duration: string): Promise<boolean>;
  cancelStart(run: LiveRun): Promise<boolean>;
  applyLiveState(state: LiveHostState): void;
  PRESENCE_DELAY_MS: number;
}
interface JoinModule {
  JoinRequestList(props: { live: LiveHostState }): unknown;
}

const STORE_PATH = '../../src/renderer/src/store';
const LIVE_PATH = '../../src/renderer/src/lib/live-host';
const JOIN_PATH = '../../src/renderer/src/components/JoinRequests';
const SHARE_PATH = '../../src/renderer/src/panels/SharePopover';

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
const emit = (channel: string, payload: unknown) => handlers.get(channel)?.forEach((h) => h(payload));
const calls = {
  presence: [] as Array<{ run: LiveRun; presence: Presence }>,
  cursors: [] as unknown[],
  copied: [] as string[],
  started: [] as unknown[]
};
let answerState: (() => Promise<LiveHostState>) | null = null;
let answerStart: (() => Promise<LiveStartResult>) | null = null;

let store: StoreModule;
let live: LiveHostModule;
let join: JoinModule;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: {
      platform: 'test',
      on: (channel: string, cb: Handler) => {
        const set = handlers.get(channel) ?? new Set();
        set.add(cb);
        handlers.set(channel, set);
        return () => set.delete(cb);
      },
      live: {
        state: () => (answerState ? answerState() : Promise.resolve({ phase: 'idle', lastError: null })),
        start: (opts: unknown) => {
          calls.started.push(opts);
          return answerStart!();
        },
        stop: async () => ({ ok: true }),
        presence: async (run: LiveRun, presence: Presence) => {
          calls.presence.push({ run, presence });
          return { ok: true };
        },
        cursor: async (_run: LiveRun, cursor: unknown) => {
          calls.cursors.push(cursor);
          return true;
        },
        admit: async () => ({ ok: true }),
        decline: async () => ({ ok: true })
      }
    }
  };
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void calls.copied.push(text) }
  });
  store = (await import(/* @vite-ignore */ STORE_PATH)) as StoreModule;
  live = (await import(/* @vite-ignore */ LIVE_PATH)) as LiveHostModule;
  join = (await import(/* @vite-ignore */ JOIN_PATH)) as unknown as JoinModule;
});

const offs: Array<() => void> = [];
afterEach(() => {
  offs.splice(0).forEach((off) => off());
  vi.useRealTimers();
  handlers.clear();
  calls.presence.length = 0;
  calls.cursors.length = 0;
  calls.copied.length = 0;
  calls.started.length = 0;
  answerState = answerStart = null;
  store.setState({
    live: { phase: 'idle', lastError: null },
    liveClock: null,
    toasts: [],
    snapshot: null,
    shareOpen: false,
    shareStartFailure: null,
    pageId: null,
    templateMode: null,
    definitionMode: null,
    leftTab: 'pages',
    postView: 'write',
    mode: 'edit',
    post: null,
    postPreviewAt: null
  });
});

const state = createStarterState('business', 'Acme', false);
const homeId = state.site.homePageId;
const aboutId = state.site.pageOrder.find((id) => state.pages[id].title === 'About')!;
const snap = (workspaceKey: string) => ({ workspaceKey, state, revision: 1, conflicts: [], history: {} }) as unknown as ProjectSnapshot;

function active(workspaceKey = '/sites/acme#1', runId = 'run-1', participants: Array<Record<string, unknown>> = []): LiveHostState {
  const now = Date.now();
  return {
    phase: 'active',
    workspaceKey,
    runId,
    roomId: 'abcdefghijkmnpqrstuvwxyz',
    inviteUrl: 'http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz',
    projectName: 'Acme',
    duration: '2h',
    startedAt: now,
    expiresAt: now + 7_200_000,
    relayClockOffsetMs: 0,
    locked: false,
    participants,
    previewReady: true,
    lastError: null
  } as LiveHostState;
}
const request = (displayName: string, guestId: string, runId = 'run-1'): LiveJoinRequest => ({
  workspaceKey: '/sites/acme#1',
  runId,
  roomId: 'abcdefghijkmnpqrstuvwxyz',
  guestId,
  displayName
});
const pending = (displayName: string, guestId: string) => ({ guestId, displayName, status: 'pending' });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('following the session', () => {
  it('drops an answer to “what is running” that an event has overtaken', async () => {
    let answer!: (s: LiveHostState) => void;
    answerState = () => new Promise((r) => (answer = r));
    store.setState({ snapshot: snap('/sites/acme#1') });
    offs.push(...live.followLive());
    emit('live:state', active());
    // The question was asked before the session started; its answer is older than the event.
    answer({ phase: 'idle', lastError: null });
    await flush();
    expect(store.getState().live.phase).toBe('active');
  });

  it('takes the answer when nothing has arrived since, for an editor opened while a session runs', async () => {
    answerState = async () => active();
    store.setState({ snapshot: snap('/sites/acme#1') });
    offs.push(...live.followLive());
    await flush();
    expect(store.getState().live.phase).toBe('active');
  });

  it('says once that a session ended on its own, and nothing when the host ended it', () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    live.applyLiveState(active());
    live.applyLiveState({ phase: 'idle', lastError: 'The live session reached its end.' });
    live.applyLiveState({ phase: 'idle', lastError: 'The live session reached its end.' });
    expect(store.getState().toasts.map((t) => t.text)).toEqual(['The live session reached its end.']);
    live.applyLiveState(active());
    live.applyLiveState({ phase: 'idle', lastError: null });
    expect(store.getState().toasts).toHaveLength(1);
  });

  it('leaves a start that failed to the start to say, and another project’s session ending unsaid', () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    live.applyLiveState({ phase: 'starting', workspaceKey: '/sites/acme#1', runId: 'run-1' });
    live.applyLiveState({ phase: 'idle', lastError: 'The live session relay could not be reached.' });
    expect(store.getState().toasts).toEqual([]);
    // A session that ran its course while another project took its place.
    live.applyLiveState({ ...active(), phase: 'reconnecting' } as LiveHostState);
    store.setState({ snapshot: snap('/sites/other#2') });
    live.applyLiveState({ phase: 'idle', lastError: 'The live session reached its end.' });
    expect(store.getState().toasts).toEqual([]);
    // From reconnecting, in its own opening, it is said.
    store.setState({ snapshot: snap('/sites/acme#1') });
    live.applyLiveState({ ...active(), phase: 'reconnecting' } as LiveHostState);
    live.applyLiveState({ phase: 'idle', lastError: 'The live session lost its connection to the relay and could not get it back.' });
    expect(store.getState().toasts.map((t) => t.text)).toEqual([
      'The live session lost its connection to the relay and could not get it back.'
    ]);
  });

  it('tells screen readers who is waiting, together when they asked at once, and only while they still wait', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1') });
    offs.push(...live.followLive());
    emit('live:state', active('/sites/acme#1', 'run-1', [pending('Ann', 'g1'), pending('Bo', 'g2'), pending('Cy', 'g3')]));
    emit('live:request', request('Ann', 'g1'));
    emit('live:request', request('Bo', 'g2'));
    // Another session's request is never this one's.
    emit('live:request', request('Zed', 'g9', 'run-0'));
    await vi.advanceTimersByTimeAsync(200);
    expect(store.getState().liveNotice.text).toBe('Ann and Bo want to join the live session');
    // Cy asks, and is let in before the notice is due: nobody is told about it.
    emit('live:request', request('Cy', 'g3'));
    emit('live:state', active('/sites/acme#1', 'run-1', [pending('Ann', 'g1'), pending('Bo', 'g2')]));
    const before = store.getState().liveNotice;
    await vi.advanceTimersByTimeAsync(200);
    expect(store.getState().liveNotice).toEqual(before);
  });

  it('names each guest still waiting by who it is, not by name', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1') });
    offs.push(...live.followLive());
    emit('live:state', active('/sites/acme#1', 'run-1', [pending('Sam', 'g1'), pending('Sam', 'g2')]));
    emit('live:request', request('Sam', 'g1'));
    emit('live:request', request('Sam', 'g2'));
    // A request from an earlier session, by the name of a guest waiting now, is not this one's.
    emit('live:request', { ...request('Sam', 'g1'), runId: 'run-0' });
    // One Sam leaves before the notice is due.
    emit('live:state', active('/sites/acme#1', 'run-1', [pending('Sam', 'g2')]));
    await vi.advanceTimersByTimeAsync(200);
    expect(store.getState().liveNotice.text).toBe('Sam wants to join the live session');
  });

  it('tells screen readers apart two guests asking under one name (#1796)', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1') });
    offs.push(...live.followLive());
    emit('live:state', active('/sites/acme#1', 'run-1', [pending('Sam', 'g1'), pending('Sam', 'g2')]));
    emit('live:request', request('Sam', 'g1'));
    emit('live:request', request('Sam', 'g2'));
    await vi.advanceTimersByTimeAsync(200);
    expect(store.getState().liveNotice.text).toBe('Sam and Sam (2) want to join the live session');
  });
});

describe('starting', () => {
  it('copies the invite link once the session has started', async () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    answerStart = async () => ({ ok: true, inviteUrl: 'http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', state: active() });
    expect(await live.startLive('30m')).toBe(true);
    expect(calls.started).toEqual([{ opening: '/sites/acme#1', duration: '30m' }]);
    expect(calls.copied).toEqual(['http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz']);
    expect(store.getState().toasts.at(-1)).toMatchObject({ text: 'Live session started. Invite link copied.' });
  });

  it('copies nothing for a start answered after the project switched', async () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    let answer!: (r: LiveStartResult) => void;
    answerStart = () => new Promise((r) => (answer = r));
    const started = live.startLive('2h');
    store.setState({ snapshot: snap('/sites/other#2') });
    answer({ ok: true, inviteUrl: 'http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', state: active() });
    expect(await started).toBe(false);
    expect(calls.copied).toEqual([]);
  });

  it('says why a start failed in Share while it is open, and clears it as the next start begins (#4207)', async () => {
    store.setState({ snapshot: snap('/sites/acme#1'), shareOpen: true });
    answerStart = async () => ({ ok: false, message: 'The live session relay at http://x could not be reached.' });
    expect(await live.startLive('30m')).toBe(false);
    expect(store.getState().shareStartFailure).toBe('The live session relay at http://x could not be reached.');
    expect(store.getState().toasts).toEqual([]);
    let answer!: (r: LiveStartResult) => void;
    answerStart = () => new Promise((r) => (answer = r));
    const again = live.startLive('30m');
    expect(store.getState().shareStartFailure).toBeNull();
    answer({ ok: false, message: 'The relay could not read a message from SiteOrigin Builder.' });
    expect(await again).toBe(false);
    expect(store.getState().shareStartFailure).toBe('The relay could not read a message from SiteOrigin Builder.');
    answerStart = () => Promise.reject(new Error('IPC gone'));
    expect(await live.startLive('30m')).toBe(false);
    expect(store.getState().shareStartFailure).toBe('The live session could not start: IPC gone');
    expect(store.getState().toasts).toEqual([]);
  });

  it('says nothing of a start a later one has overtaken', async () => {
    store.setState({ snapshot: snap('/sites/acme#1'), shareOpen: true });
    const answers: Array<(r: LiveStartResult) => void> = [];
    answerStart = () => new Promise((r) => answers.push(r));
    const first = live.startLive('30m');
    const second = live.startLive('2h');
    answers[0]({ ok: false, message: 'The live session was stopped before it started.' });
    expect(await first).toBe(false);
    expect(store.getState().shareStartFailure).toBeNull();
    answers[1]({ ok: false, message: 'The relay could not read a message from SiteOrigin Builder.' });
    expect(await second).toBe(false);
    expect(store.getState().shareStartFailure).toBe('The relay could not read a message from SiteOrigin Builder.');
    expect(store.getState().toasts).toEqual([]);
  });

  it('says why a start failed as a toast once Share has closed', async () => {
    store.setState({ snapshot: snap('/sites/acme#1'), shareOpen: true });
    let answer!: (r: LiveStartResult) => void;
    answerStart = () => new Promise((r) => (answer = r));
    const started = live.startLive('30m');
    store.setState({ shareOpen: false });
    answer({ ok: false, message: 'The live session relay at http://x could not be reached.' });
    expect(await started).toBe(false);
    expect(store.getState().toasts).toEqual([
      expect.objectContaining({ kind: 'error', text: 'The live session relay at http://x could not be reached.' })
    ]);
    expect(store.getState().shareStartFailure).toBeNull();
    store.setState({ shareOpen: true, toasts: [] });
    let fail!: (e: Error) => void;
    answerStart = () => new Promise((_, reject) => (fail = reject));
    const rejected = live.startLive('30m');
    store.setState({ shareOpen: false });
    fail(new Error('IPC gone'));
    expect(await rejected).toBe(false);
    expect(store.getState().toasts).toEqual([
      expect.objectContaining({ kind: 'error', text: 'The live session could not start: IPC gone' })
    ]);
    expect(store.getState().shareStartFailure).toBeNull();
  });

  it('says nothing of a start that failed after its project closed', async () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    let answer!: (r: LiveStartResult) => void;
    answerStart = () => new Promise((r) => (answer = r));
    const started = live.startLive('2h');
    store.setState({ snapshot: snap('/sites/other#2') });
    answer({ ok: false, message: 'The live session was stopped before it started.' });
    expect(await started).toBe(false);
    expect(store.getState().toasts).toEqual([]);
  });

  it('says nothing of a start the host called off', async () => {
    store.setState({ snapshot: snap('/sites/acme#1') });
    let answer!: (r: LiveStartResult) => void;
    answerStart = () => new Promise((r) => (answer = r));
    const started = live.startLive('2h');
    await live.cancelStart({ workspaceKey: '/sites/acme#1', runId: 'run-1' });
    answer({ ok: false, message: 'The live session was stopped before it started.' });
    expect(await started).toBe(false);
    expect(store.getState().toasts).toEqual([]);
  });
});

describe('where the host is', () => {
  it('tells guests the page and width once a session starts, and once after a burst of changes', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1'), pageId: homeId, viewport: 1280 });
    offs.push(live.syncPresence());
    store.setState({ live: { phase: 'starting', workspaceKey: '/sites/acme#1', runId: 'run-1' } });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence).toEqual([
      {
        run: { workspaceKey: '/sites/acme#1', runId: 'run-1' },
        presence: { pageId: homeId, viewportWidth: 1280, selection: null, previewPath: '/' }
      }
    ]);
    // A width dragged over a moment, then another page: guests hear where the host ended up, once.
    for (const width of [1000, 900, 834]) {
      store.setState({ viewport: width });
      await vi.advanceTimersByTimeAsync(30);
    }
    store.setState({ pageId: aboutId });
    expect(calls.presence).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.slice(1).map((c) => c.presence)).toEqual([
      { pageId: aboutId, viewportWidth: 834, selection: null, previewPath: state.pages[aboutId].route }
    ]);
    // Nothing new: nothing sent.
    store.setState({ live: active() });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence).toHaveLength(2);
  });

  it('sends nothing once the project has switched, even for a change still waiting to go out', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1'), pageId: homeId, viewport: 1280, live: active() });
    offs.push(live.syncPresence());
    // A width alone is news.
    store.setState({ viewport: 834 });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.map((c) => c.presence.viewportWidth)).toEqual([834]);
    calls.presence.length = 0;
    store.setState({ viewport: 390 });
    // The project closes before the change goes out: the session was that opening's.
    store.setState({ snapshot: snap('/sites/other#2') });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence).toEqual([]);
  });

  it('sends no page while a component is edited everywhere', async () => {
    vi.useFakeTimers();
    store.setState({ snapshot: snap('/sites/acme#1'), pageId: homeId, viewport: 1280, live: active() });
    offs.push(live.syncPresence());
    store.setState({ definitionMode: { definitionId: 'x', show: 'everywhere' }, viewport: 834 });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.map((c) => c.presence)).toEqual([{ pageId: null, viewportWidth: 834, selection: null, previewPath: null }]);
  });

  it('follows a post previewed on the canvas, and where its visitor goes on to', async () => {
    vi.useFakeTimers();
    const posts = applyOperations(createStarterState('business', 'Acme', false), [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_spring',
        title: 'Spring open studio',
        publishedAt: '2027-03-02',
        draft: false
      }
    ]).state;
    const c = posts.collections.posts;
    const entryId = 'en_spring';
    const about = posts.site.pageOrder.find((id) => posts.pages[id].title === 'About')!;
    const route = entryRoute(c, c.entries[entryId])!;
    expect(route).toMatch(/^\//);
    store.setState({ snapshot: { ...snap('/sites/acme#1'), state: posts }, pageId: posts.site.homePageId, viewport: 1280, live: active() });
    offs.push(live.syncPresence());
    store.setState({ leftTab: 'posts', postView: 'preview', mode: 'preview', post: { collectionId: c.settings.id, entryId } });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.at(-1)?.presence).toEqual({ pageId: null, viewportWidth: 1280, selection: null, previewPath: route });
    // The visitor follows a link to a page of the site.
    store.setState({ postPreviewAt: posts.pages[about].route });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.at(-1)?.presence).toMatchObject({ pageId: about, previewPath: posts.pages[about].route });
    // Under the writer the canvas shows nothing of the site.
    store.setState({ postView: 'write', mode: 'edit', postPreviewAt: null });
    await vi.advanceTimersByTimeAsync(live.PRESENCE_DELAY_MS + 10);
    expect(calls.presence.at(-1)?.presence).toEqual({ pageId: null, viewportWidth: 1280, selection: null, previewPath: null });
  });
});

describe('the roles a guest is given', () => {
  it('offers Copy editor between Viewer and Collaborator, saying what a copy editor can and cannot change (#1318)', () => {
    expect(OFFERED_ROLES.map((r) => ROLE_LABELS[r])).toEqual(['Viewer', 'Copy editor', 'Collaborator']);
    expect(ROLES_HINT).toMatch(/Copy editors change the words and pictures.*but not the layout, styles or where links go/);
  });
});

describe('the waiting room', () => {
  it('offers one waiting guest Admit, as a viewer, and Decline, by name', () => {
    const html = renderToStaticMarkup(
      createElement(join.JoinRequestList as never, {
        live: active('/sites/acme#1', 'run-1', [
          pending('Ann', 'g1'),
          { guestId: 'g2', displayName: 'Quill', status: 'admitted', role: 'viewer', guestExpiresAt: null, colorSlot: 0, connected: true }
        ])
      })
    );
    expect(html).toContain('aria-label="Join requests"');
    expect(html).toContain('<strong>Ann</strong> wants to join');
    expect(html).not.toContain('Quill');
    expect(html).toContain('aria-label="Answer Ann"');
    for (const label of ['Admit as viewer', 'Decline']) expect(html).toContain(`>${label}</button>`);
    expect(html.match(/btn-primary/g)).toHaveLength(1);
  });

  it('gathers several waiting guests into one notice, answered in Share', () => {
    const waiting = ['Ann', 'Mo', 'Bea', 'Cy'].map((name, i) => pending(name, `g${i}`));
    const html = renderToStaticMarkup(createElement(join.JoinRequestList as never, { live: active('/sites/acme#1', 'run-1', waiting) }));
    expect(html.match(/class="toast live-request"/g)).toHaveLength(1);
    expect(html).toContain('<strong>4 people</strong> want to join');
    expect(html).toContain('Ann, Mo and 2 more');
    expect(html).toContain('>Review in Share</button>');
    expect(html).not.toContain('Admit as viewer');
  });

  it('stays hidden until someone new asks, then counts everyone still waiting', () => {
    const live = active('/sites/acme#1', 'run-1', [pending('Ann', 'g1'), pending('Mo', 'g3')]);
    // Hiding declines no one: with nobody new, there is no notice.
    expect(renderToStaticMarkup(createElement(join.JoinRequestList as never, { live, hidden: new Set(['g1', 'g3']) }))).toBe('');
    const html = renderToStaticMarkup(
      createElement(join.JoinRequestList as never, { live, hidden: new Set(['g1']), onHide: () => undefined })
    );
    expect(html).toContain('<strong>2 people</strong> want to join');
    expect(html).toContain('Ann and Mo');
    expect(html).toContain('aria-label="Hide these requests"');
  });

  it('stays while the session reconnects, saying when it can be answered instead of offering answers', () => {
    const reconnecting = { ...active('/sites/acme#1', 'run-1', [pending('Ann', 'g1')]), phase: 'reconnecting' } as LiveHostState;
    const html = renderToStaticMarkup(createElement(join.JoinRequestList as never, { live: reconnecting }));
    expect(html).toContain('<strong>Ann</strong> wants to join');
    expect(html).toContain('Answer once the session reconnects.');
    expect(html).not.toContain('Admit as viewer');
    expect(html).not.toContain('Answer once this dialog is closed.');
    // Several waiting: Review in Share still works while it reconnects, but the answers in Share wait for the session,
    // so the notice says that rather than the dialog line (#3071).
    const group = {
      ...active('/sites/acme#1', 'run-1', [pending('Ann', 'g1'), pending('Mo', 'g3')]),
      phase: 'reconnecting'
    } as LiveHostState;
    const many = renderToStaticMarkup(createElement(join.JoinRequestList as never, { live: group }));
    expect(many).toContain('Review in Share');
    expect(many).toContain('Answer once the session reconnects.');
    expect(many).not.toContain('Answer once this dialog is closed.');
    expect(many).not.toContain('Admit as viewer');
  });

  it('numbers guests who share a name, in the order they arrived, across those waiting and those in the session (#1796)', () => {
    const admitted = (displayName: string, guestId: string) => ({
      guestId,
      displayName,
      status: 'admitted',
      role: 'collaborator',
      guestExpiresAt: null,
      colorSlot: 0,
      connected: true
    });
    const live = active('/sites/acme#1', 'run-1', [
      admitted('Clara Copy', 'g1'),
      pending('Ann', 'g2'),
      admitted('clara copy', 'g3'),
      pending('Clara Copy (2)', 'g4'),
      pending('Clara Copy', 'g5')
    ]);
    // The first keeps the name; a number someone already goes by is skipped.
    expect([...distinctNames((live as unknown as { participants: Participant[] }).participants)]).toEqual([
      ['g1', 'Clara Copy'],
      ['g2', 'Ann'],
      ['g3', 'clara copy (3)'],
      ['g4', 'Clara Copy (2)'],
      ['g5', 'Clara Copy (4)']
    ]);
    expect(waitingGuests(live).map((g) => g.displayName)).toEqual(['Ann', 'Clara Copy (2)', 'Clara Copy (4)']);
    expect(admittedGuests(live).map((g) => g.displayName)).toEqual(['Clara Copy', 'clara copy (3)']);
    // Nothing else about a guest changes, and a unique name is left as it came.
    expect(admittedGuests(live)[1]).toEqual({ ...admitted('clara copy', 'g3'), displayName: 'clara copy (3)' });
    expect(waitingGuests(live)[0]).toBe((live as { participants: unknown[] }).participants[1]);
    // A request just declined, still shown in Share, keeps its name: the one waiting after it is numbered apart.
    const after = active('/sites/acme#1', 'run-1', [pending('Clara Copy', 'g5')]);
    expect(waitingGuests(after).map((g) => g.displayName)).toEqual(['Clara Copy']);
    expect(waitingGuests(after, ['clara copy']).map((g) => g.displayName)).toEqual(['Clara Copy (2)']);
    expect(waitingGuests(after, ['Clara Copy', 'Clara Copy (2)']).map((g) => g.displayName)).toEqual(['Clara Copy (3)']);
  });

  it('tells two waiting guests with the same name apart (#1796)', () => {
    const two = renderToStaticMarkup(
      createElement(join.JoinRequestList as never, {
        live: active('/sites/acme#1', 'run-1', [pending('Clara Copy', 'g1'), pending('Clara Copy', 'g2')])
      })
    );
    expect(two).toContain('Clara Copy and Clara Copy (2)');
    // One left waiting, after the other was let in under the same name: its answers name it apart from the one in the session.
    const one = renderToStaticMarkup(
      createElement(join.JoinRequestList as never, {
        live: active('/sites/acme#1', 'run-1', [
          {
            guestId: 'g1',
            displayName: 'Clara Copy',
            status: 'admitted',
            role: 'viewer',
            guestExpiresAt: null,
            colorSlot: 0,
            connected: true
          },
          pending('Clara Copy', 'g2')
        ])
      })
    );
    expect(one).toContain('<strong>Clara Copy (2)</strong> wants to join');
    expect(one).toContain('aria-label="Answer Clara Copy (2)"');
  });

  it('shows nothing when nobody waits', () => {
    expect(
      renderToStaticMarkup(
        createElement(join.JoinRequestList as never, {
          live: active('/sites/acme#1', 'run-1', [
            { guestId: 'g2', displayName: 'Quill', status: 'admitted', role: 'viewer', guestExpiresAt: null, colorSlot: 0, connected: true }
          ])
        })
      )
    ).toBe('');
  });
});

describe('the others on the canvas (#768)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let marks: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let canvas: any;
  const MARKS_PATH = '../../src/renderer/src/lib/live-marks';
  const CANVAS_MARKS_PATH = '../../src/renderer/src/panels/CanvasMarks';
  beforeAll(async () => {
    marks = await import(/* @vite-ignore */ MARKS_PATH);
    canvas = await import(/* @vite-ignore */ CANVAS_MARKS_PATH);
  });
  const WS = '/sites/acme#1';
  const admittedGuest = (guestId: string, displayName: string, role: 'viewer' | 'collaborator', colorSlot: number, connected = true) => ({
    guestId,
    displayName,
    status: 'admitted',
    role,
    guestExpiresAt: null,
    colorSlot,
    connected
  });
  const ann = admittedGuest('g1', 'Ann', 'collaborator', 0);
  const bea = admittedGuest('g2', 'Bea', 'viewer', 1);
  const cid = admittedGuest('g3', 'Cid', 'collaborator', 2, false);
  const heading = (pageId: string) => ({
    owner: { kind: 'page' as const, id: pageId },
    instancePath: [],
    nodeId: state.pages[pageId].rootIds[0]
  });
  const second = (pageId: string) => ({
    owner: { kind: 'page' as const, id: pageId },
    instancePath: [],
    nodeId: state.pages[pageId].rootIds[1]
  });
  const header = { owner: { kind: 'shell' as const, id: 'header' }, instancePath: [], nodeId: state.site.shell.header.rootIds[0] };
  const aboutPath = state.pages[aboutId].route;
  const on = (pageId: string, selection: unknown = null): Presence => ({
    pageId,
    viewportWidth: 1280,
    selection: selection as Presence['selection'],
    previewPath: state.pages[pageId].route
  });
  const presence = (over: Record<string, unknown> = {}) => ({
    workspaceKey: WS,
    runId: 'run-1',
    guests: {},
    spotlights: {},
    activity: {},
    ...over
  });
  const pointAt = (previewPath: string, target: unknown = null, seq = 1) => ({ seq, spotlight: { previewPath, target, x: 0.5, y: 0.25 } });
  const hosting = (
    livePresence: unknown,
    participants: Array<Record<string, unknown>> = [ann, bea, cid],
    liveState: LiveHostState = active(WS, 'run-1', participants)
  ) => ({ live: liveState, livePresence, snapshot: snap(WS), remote: { phase: 'idle', ended: null }, remotePresence: null });
  const here = (pageId: string) => ({ pageId, previewPath: state.pages[pageId].route });

  it('keeps where the collaborators are for the session shown, and forgets it with that session', () => {
    store.setState({ snapshot: snap(WS) });
    offs.push(...live.followLive());
    emit('live:state', active());
    emit('live:presence', presence({ guests: { g1: on(homeId) } }));
    expect((store.getState() as unknown as { livePresence: unknown }).livePresence).toEqual(presence({ guests: { g1: on(homeId) } }));
    // Another session's says nothing here.
    emit('live:presence', presence({ runId: 'run-0', guests: {} }));
    expect((store.getState() as unknown as { livePresence: { runId: string } }).livePresence.runId).toBe('run-1');
    emit('live:state', active(WS, 'run-2'));
    expect((store.getState() as unknown as { livePresence: unknown }).livePresence).toBeNull();
  });

  it('shows connected collaborators where they are, viewers only by their spotlights, and nobody while reconnecting', () => {
    const at = presence({
      guests: { g1: on(homeId, heading(homeId)), g2: on(homeId), g3: on(homeId) },
      spotlights: { g2: pointAt('/') },
      activity: { g3: { seq: 1, target: null } }
    });
    expect(
      marks
        .livePeers(hosting(at))
        .map((p: { key: string; color: number; presence: unknown; spotlight: unknown }) => [p.key, p.color, !!p.presence, !!p.spotlight])
    ).toEqual([
      ['g1', 0, true, false],
      ['g2', 1, false, true]
    ]);
    expect(marks.livePeers(hosting(at, [ann], { ...active(WS, 'run-1', [ann]), phase: 'reconnecting' } as LiveHostState))).toEqual([]);
    expect(marks.livePeers(hosting({ ...at, runId: 'run-0' }))).toEqual([]);
    expect(marks.livePeers({ ...hosting(at), snapshot: snap('/sites/other#1') })).toEqual([]);
  });

  it('outlines a collaborator’s selection on the page shown, or its header, and nothing gone or elsewhere', () => {
    const peers = (sel: unknown, pageId = homeId) => marks.livePeers(hosting(presence({ guests: { g1: on(pageId, sel) } })));
    const one = marks.canvasMarks(state, here(homeId), peers(heading(homeId)));
    expect(one.marks).toEqual([
      expect.objectContaining({ kind: 'selection', peer: 'g1', who: 'Ann', color: 0, ref: heading(homeId), editing: false })
    ]);
    expect(one.away).toEqual([]);
    // The canvas on another page shows nothing of hers.
    expect(marks.canvasMarks(state, here(aboutId), peers(heading(homeId))).marks).toEqual([]);
    // The shared header shows while she is on the page shown, not while she is on another.
    expect(marks.canvasMarks(state, here(homeId), peers(header)).marks.map((m: { ref: unknown }) => m.ref)).toEqual([header]);
    expect(marks.canvasMarks(state, here(homeId), peers(header, aboutId)).marks).toEqual([]);
    // Something no longer in the project, or named by an inherited key, is outlined nowhere.
    expect(marks.canvasMarks(state, here(homeId), peers({ ...heading(homeId), nodeId: 'n_gone' })).marks).toEqual([]);
    expect(
      marks.canvasMarks(
        state,
        { pageId: 'toString', previewPath: '/' },
        marks.livePeers(
          hosting(
            presence({
              guests: {
                g1: {
                  ...on(homeId),
                  pageId: 'toString',
                  selection: { owner: { kind: 'page', id: 'toString' }, instancePath: [], nodeId: 'constructor' }
                }
              }
            })
          )
        )
      ).marks
    ).toEqual([]);
  });

  it('says a collaborator is editing what it selected, and outlines an edit of something else on its own', () => {
    const peersWith = (target: unknown) =>
      marks.livePeers(hosting(presence({ guests: { g1: on(homeId, heading(homeId)) }, activity: { g1: { seq: 7, target } } })));
    expect(marks.canvasMarks(state, here(homeId), peersWith(heading(homeId))).marks).toEqual([
      expect.objectContaining({ kind: 'selection', editing: true })
    ]);
    const apart = marks.canvasMarks(state, here(homeId), peersWith(second(homeId))).marks;
    expect(apart.map((m: { kind: string; editing: boolean }) => [m.kind, m.editing])).toEqual([
      ['selection', false],
      ['edit', true]
    ]);
    expect(apart[1].key).toBe('edit:g1:7');
    // An edit of several elements at once says so on the collaborator's selection; one of another page shows here on nothing.
    expect(marks.canvasMarks(state, here(homeId), peersWith(null)).marks).toEqual([
      expect.objectContaining({ kind: 'selection', editing: true, seq: 7 })
    ]);
    expect(marks.canvasMarks(state, here(homeId), peersWith(heading(aboutId))).marks).toEqual([
      expect.objectContaining({ kind: 'selection', editing: false, seq: 0 })
    ]);
    // An edit with no selection of theirs here still outlines what it changed.
    const editOnly = marks.livePeers(
      hosting(presence({ guests: { g1: on(aboutId) }, activity: { g1: { seq: 8, target: second(homeId) } } }))
    );
    expect(marks.canvasMarks(state, here(homeId), editOnly).marks).toEqual([
      expect.objectContaining({ kind: 'edit', ref: second(homeId), seq: 8 })
    ]);
  });

  it('rings a spotlight on the place shown, and offers the page of one pointed at elsewhere', () => {
    const peersWith = (spot: unknown) => marks.livePeers(hosting(presence({ spotlights: { g2: spot } })));
    const at = marks.canvasMarks(state, here(homeId), peersWith(pointAt('/', heading(homeId), 4)));
    expect(at.marks).toEqual([
      expect.objectContaining({
        key: 'spot:g2:4',
        kind: 'spotlight',
        who: 'Bea',
        color: 1,
        ref: heading(homeId),
        point: { x: 0.5, y: 0.25 }
      })
    ]);
    // An element the host's project does not have rings the point instead.
    expect(
      marks.canvasMarks(state, here(homeId), peersWith(pointAt('/', { ...heading(homeId), nodeId: 'n_gone' }))).marks[0]
    ).toMatchObject({ ref: null, point: { x: 0.5, y: 0.25 } });
    const elsewhere = marks.canvasMarks(state, here(homeId), peersWith(pointAt(aboutPath)));
    expect(elsewhere.marks).toEqual([]);
    expect(elsewhere.away).toEqual([expect.objectContaining({ who: 'Bea', pageId: aboutId, place: 'About' })]);
    expect(marks.canvasMarks(state, here(homeId), peersWith(pointAt('/no-such-page/'))).away).toEqual([
      expect.objectContaining({ pageId: null, place: '/no-such-page/' })
    ]);
    // A query (a search, a link's tracking) is the same page.
    expect(marks.canvasMarks(state, here(homeId), peersWith(pointAt('/?q=blue'))).marks).toHaveLength(1);
    expect(marks.canvasMarks(state, { pageId: homeId, previewPath: '/?utm=x' }, peersWith(pointAt('/'))).marks).toHaveLength(1);
    expect(marks.canvasMarks(state, here(homeId), peersWith(pointAt(`${aboutPath}?utm_source=invite`))).away).toEqual([
      expect.objectContaining({ pageId: aboutId, place: 'About' })
    ]);
  });

  it('shows a remote shell the host and the other connected collaborators, never itself, and nobody while it reconnects', () => {
    const remote = {
      phase: 'admitted',
      joinId: 'join-1',
      guestId: 'g1',
      role: 'collaborator',
      hostConnected: true,
      reconnecting: false,
      participants: [ann, admittedGuest('g4', 'Dee', 'collaborator', 3), bea, cid]
    };
    const shell = (
      over: Record<string, unknown> = {},
      remotePresence: unknown = {
        joinId: 'join-1',
        host: on(homeId, header),
        guests: { g4: on(homeId, heading(homeId)), g1: on(homeId) },
        activity: { g4: { seq: 2, target: null } }
      }
    ) => ({
      live: { phase: 'idle', lastError: null },
      livePresence: null,
      remote: { ...remote, ...over },
      remotePresence,
      snapshot: snap('remote:join-1')
    });
    const peers = marks.livePeers(shell());
    expect(peers.map((p: { key: string; who: string; color: unknown }) => [p.key, p.who, p.color])).toEqual([
      ['host', 'Host', 'host'],
      ['g4', 'Dee', 3]
    ]);
    expect(marks.canvasMarks(state, here(homeId), peers).marks.map((m: { peer: string; editing: boolean }) => [m.peer, m.editing])).toEqual(
      [
        ['host', false],
        ['g4', true]
      ]
    );
    expect(marks.livePeers(shell({ reconnecting: true }))).toEqual([]);
    expect(marks.livePeers(shell({ hostConnected: false })).map((p: { key: string }) => p.key)).toEqual(['g4']);
    expect(
      marks
        .livePeers(shell({}, { joinId: 'join-0', host: on(homeId), guests: {}, activity: {} }))
        .map((p: { presence: unknown }) => p.presence)
    ).toEqual([null, null]);
  });

  it('draws each mark in its color with its name, and names a spotlight past the edge at that edge', () => {
    const peers = marks.livePeers(
      hosting(presence({ guests: { g1: on(homeId, heading(homeId)) }, spotlights: { g2: pointAt('/', null, 9) } }))
    );
    const { marks: shown } = marks.canvasMarks(state, here(homeId), peers);
    const toBox = (r: { x: number; y: number; width: number; height: number }) => ({
      left: r.x,
      top: r.y,
      width: r.width,
      height: r.height
    });
    const html = renderToStaticMarkup(
      createElement(canvas.PeerMarks, {
        marks: shown,
        boxes: { [shown[0].key]: { x: 10, y: 100, width: 200, height: 40 }, [shown[1].key]: { x: 50, y: 900, width: 0, height: 0 } },
        toBox,
        width: 800,
        height: 600
      })
    );
    expect(html).toContain('class="ov-peer selection"');
    expect(html).toContain('--peer:var(--peer-0)');
    expect(html).toContain('>Ann</span>');
    expect(html).toContain('class="ov-spot-dot"');
    expect(html).toMatch(/ov-peer-tags edge bottom[^>]*>.*↓ .*Bea/);
    // Two names past the same edge share its row, so neither hides the other.
    const two = [shown[1], { ...shown[1], key: 'spot:g3:1', peer: 'g3', who: 'Cid', color: 2 }];
    const edgeHtml = renderToStaticMarkup(
      createElement(canvas.PeerMarks, {
        marks: two,
        boxes: { [two[0].key]: { x: 50, y: 900, width: 0, height: 0 }, 'spot:g3:1': { x: 400, y: 2000, width: 0, height: 0 } },
        toBox,
        width: 800,
        height: 600
      })
    );
    expect(edgeHtml.match(/ov-peer-tags edge bottom/g)).toHaveLength(1);
    expect(edgeHtml).toMatch(/↓ .*Bea.*↓ .*Cid/);
    // A mark the page has not measured is not drawn.
    expect(
      renderToStaticMarkup(createElement(canvas.PeerMarks, { marks: shown, boxes: {}, toBox, width: 800, height: 600 }))
    ).not.toContain('ov-peer ');
    const away = [
      { key: 'away:g2:5', peer: 'g2', who: 'Bea', color: 1, seq: 5, pageId: aboutId, place: 'About' },
      { key: 'away:g3:3', peer: 'g3', who: 'Cid', color: 2, seq: 3, pageId: null, place: '/x/' }
    ];
    const prompt = renderToStaticMarkup(createElement(canvas.SpotlightPrompts, { away }));
    expect(prompt).toContain('<strong>Bea</strong> pointed at About');
    expect(prompt.match(/Go to page/g)).toHaveLength(1);
    // A screen reader hears the newest spotlight, wherever it is.
    expect(canvas.marksAnnouncement([{ ...shown[1], seq: 4 }], away)).toBe('Bea pointed at About');
    expect(canvas.marksAnnouncement([{ ...shown[1], seq: 9 }], away)).toBe(shown[1].label);
  });

  it('tracks what the canvas shows from the editor’s own state', () => {
    store.setState({
      snapshot: snap(WS),
      live: active(WS, 'run-1', [ann]),
      livePresence: presence({ guests: { g1: on(homeId, heading(homeId)) } }),
      pageId: homeId
    });
    const now = canvas.marksNow(store.getState());
    expect(now.marks.map((m: { key: string }) => m.key)).toEqual([`sel:g1:${JSON.stringify(heading(homeId))}`]);
    expect(canvas.trackedMarks(state, now.marks)).toEqual([
      {
        key: now.marks[0].key,
        desc: expect.objectContaining({ ctx: expect.stringMatching(new RegExp(`^page:${homeId}(\\||$)`)) }),
        point: null
      }
    ]);
    // Under a workspace that covers the canvas (SEO), a spotlight on the page beneath is somewhere to go to.
    store.setState({ livePresence: presence({ spotlights: { g1: pointAt('/') } }), leftTab: 'seo' });
    const covered = canvas.marksNow(store.getState());
    expect(covered.marks).toEqual([]);
    expect(covered.away).toEqual([expect.objectContaining({ who: 'Ann', pageId: homeId })]);
    store.setState({ livePresence: null, leftTab: 'pages' });
  });

  describe('pointers (#4645)', () => {
    const cursorOn = (previewPath: string, ref: unknown = null, x = 0.25, y = 0.75) => ({
      previewPath,
      page: { x: 0.5, y: 0.125 },
      target: ref ? { ref, x, y } : null
    });

    it('carries the pointer of each connected collaborator, and the host’s to a remote shell, never a viewer’s', () => {
      const peers = marks.livePeers(hosting(presence({ cursors: { g1: cursorOn('/'), g2: cursorOn('/'), g3: cursorOn('/') } })));
      expect(peers.map((p: { key: string; cursor: unknown }) => [p.key, !!p.cursor])).toEqual([
        ['g1', true],
        ['g2', false]
      ]);
      const shell = marks.livePeers({
        live: { phase: 'idle', lastError: null },
        livePresence: null,
        remote: {
          phase: 'admitted',
          joinId: 'join-1',
          guestId: 'g1',
          role: 'viewer',
          hostConnected: true,
          reconnecting: false,
          participants: [ann, admittedGuest('g4', 'Dee', 'collaborator', 3)]
        },
        remotePresence: {
          joinId: 'join-1',
          host: null,
          guests: {},
          activity: {},
          hostCursor: cursorOn('/'),
          cursors: { g4: cursorOn('/') }
        },
        snapshot: snap('remote:join-1')
      });
      expect(shell.map((p: { key: string; cursor: unknown }) => [p.key, !!p.cursor])).toEqual([
        ['host', true],
        ['g4', true]
      ]);
    });

    it('shows a pointer on the place it is on, anchored to its element where this project has it there', () => {
      const peersWith = (cursor: unknown) => marks.livePeers(hosting(presence({ cursors: { g1: cursor } })));
      expect(marks.canvasCursors(state, here(homeId), peersWith(cursorOn('/', heading(homeId))))).toEqual([
        {
          key: `cur:g1:${refKey(heading(homeId))}`,
          peer: 'g1',
          who: 'Ann',
          color: 0,
          ref: heading(homeId),
          at: { x: 0.25, y: 0.75 },
          page: { x: 0.5, y: 0.125 }
        }
      ]);
      // The header shows on every page; a search's query is the same page.
      expect(marks.canvasCursors(state, here(homeId), peersWith(cursorOn('/?q=blue', header)))[0]).toMatchObject({ ref: header });
      // An element this project lacks (or one on another page) is placed by the page's point, under a key of its own.
      for (const ref of [{ ...heading(homeId), nodeId: 'n_gone' }, heading(aboutId)])
        expect(marks.canvasCursors(state, here(homeId), peersWith(cursorOn('/', ref)))[0]).toMatchObject({
          key: 'cur:g1:',
          ref: null,
          at: null,
          page: { x: 0.5, y: 0.125 }
        });
      // On another page, or with the canvas on no place at all: not shown.
      expect(marks.canvasCursors(state, here(homeId), peersWith(cursorOn(aboutPath)))).toEqual([]);
      expect(marks.canvasCursors(state, { pageId: null, previewPath: null }, peersWith(cursorOn('/')))).toEqual([]);
    });

    it('shows at most a handful at once', () => {
      const many = Array.from({ length: 12 }, (_, i) => ({ key: `g${i}`, who: `G${i}`, color: i, cursor: cursorOn('/') }));
      expect(marks.canvasCursors(state, here(homeId), many)).toHaveLength(MAX_CURSORS_SHOWN);
    });

    it('places a pointer at the same share of its element’s box at any width, and at the page’s point where it shows nowhere', () => {
      const mark = { at: { x: 0.25, y: 0.5 } };
      // The same heading laid out at desktop and at phone width.
      expect(marks.cursorPoint(mark, { x: 100, y: 200, width: 800, height: 80 })).toEqual({ x: 300, y: 240 });
      expect(marks.cursorPoint(mark, { x: 16, y: 420, width: 358, height: 160 })).toEqual({ x: 105.5, y: 500 });
      // The page measured the point instead (a box of no size): taken as it is.
      expect(marks.cursorPoint(mark, { x: 40, y: 900, width: 0, height: 0 })).toEqual({ x: 40, y: 900 });
      expect(marks.cursorPoint({ at: null }, { x: 40, y: 900, width: 0, height: 0 })).toEqual({ x: 40, y: 900 });
    });

    it('draws each pointer in its color with its name kept inside what shows, and none on another page', () => {
      store.setState({
        snapshot: snap(WS),
        pageId: homeId,
        live: active(WS, 'run-1', [ann, admittedGuest('g4', 'Dee', 'collaborator', 3)]),
        livePresence: presence({ cursors: { g1: cursorOn('/', heading(homeId)), g4: cursorOn('/') } })
      } as never);
      const cursors = canvas.cursorsNow(store.getState()) as Array<{ key: string; peer: string }>;
      expect(cursors.map((c) => c.peer)).toEqual(['g1', 'g4']);
      const [a, d] = cursors;
      const toBox = (r: { x: number; y: number; width: number; height: number }) => ({
        left: r.x,
        top: r.y,
        width: r.width,
        height: r.height
      });
      const draw = (boxes: Record<string, unknown>) =>
        renderToStaticMarkup(createElement(canvas.PeerCursors, { cursors, boxes, toBox, width: 300, height: 400 }));
      // Ann's on the heading's box, near the right edge: her name ends left of her pointer. Dee's point is below what
      // shows: no arrow, and the name held at the foot.
      const html = draw({ [a.key]: { x: 200, y: 100, width: 100, height: 40 }, [d.key]: { x: 20, y: 900, width: 0, height: 0 } });
      expect(html).toContain('data-peer="g1"');
      expect(html).toContain('left:224px;top:129px');
      expect(html).toMatch(/right:[0-9.]+px;top:146px;max-width:160px">Ann</);
      expect(html.match(/<svg/g)).toHaveLength(1);
      expect(html).toContain('top:376px;max-width:160px">Dee</');
      // Too little room on either side for the whole name: on the roomier side, no wider than the room there.
      expect(draw({ [a.key]: { x: 105, y: 100, width: 100, height: 40 } })).toContain('left:142px;top:146px;max-width:154px">Ann</');
      // Nothing measured yet for either: nothing drawn.
      expect(draw({})).toBe('');
      // The canvas on another page: none of them.
      store.setState({ pageId: aboutId } as never);
      expect(canvas.cursorsNow(store.getState())).toEqual([]);
      store.setState({ livePresence: null } as never);
    });

    it('sends the host’s own pointer, takes it off when the canvas leaves its place, and never sends a move made before it left', async () => {
      const SENDER_PATH = '../../src/renderer/src/lib/live-cursor';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sender: any = await import(/* @vite-ignore */ SENDER_PATH);
      store.setState({ snapshot: snap(WS), pageId: homeId, live: active(WS, 'run-1', [ann]) } as never);
      offs.push(sender.followCursorPlace());
      const here = cursorOn('/', heading(homeId));
      expect(sender.cursorPlace(store.getState() as never)).toBe('/');
      // Nothing shown yet: a pointer leaving is not news.
      sender.shareCursor(null);
      expect(calls.cursors).toEqual([]);
      sender.shareCursor(here, Date.now());
      expect(calls.cursors).toEqual([here]);
      // The editor sees the pointer on its own window: it left the page. A move the page reports late, made before
      // then, is dropped; one made after (the pointer back on the page) is sent.
      const left = Date.now();
      sender.cursorLeft(left);
      expect(calls.cursors).toEqual([here, null]);
      sender.shareCursor(here, left - 10);
      expect(calls.cursors).toEqual([here, null]);
      sender.shareCursor(here, left + 10);
      expect(calls.cursors).toEqual([here, null, here]);
      // The canvas goes to another page: taken off at once, without the pointer moving.
      store.setState({ pageId: aboutId } as never);
      expect(calls.cursors).toEqual([here, null, here, null]);
      store.setState({ pageId: homeId } as never);
      expect(calls.cursors).toHaveLength(4);
      // With no session to show it in, nothing is sent.
      store.setState({ live: { phase: 'idle', lastError: null } } as never);
      sender.shareCursor(here, Date.now() + 1000);
      expect(calls.cursors).toHaveLength(4);
    });
  });

  describe('cursor chat (#4646)', () => {
    const SENDER_PATH = '../../src/renderer/src/lib/live-cursor';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let sender: any;
    beforeAll(async () => {
      sender = await import(/* @vite-ignore */ SENDER_PATH);
    });
    const cursorOn = (previewPath: string, ref: unknown = null, x = 0.25, y = 0.75) => ({
      previewPath,
      page: { x: 0.5, y: 0.125 },
      target: ref ? { ref, x, y } : null
    });
    const said = (cursor: object, text: string, typing: boolean, id: unknown = expect.any(Number)) => ({
      ...cursor,
      chat: { text, typing, id }
    });
    /** The host in a session on the home page, its pointer on the heading there. */
    function hostOnHome() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
      store.setState({ snapshot: snap(WS), pageId: homeId, mode: 'edit', live: active(WS, 'run-1', [ann]) } as never);
      offs.push(sender.followCursorPlace());
      const here = cursorOn('/', heading(homeId));
      sender.shareCursor(here, Date.now() + 60_000, { x: 40, y: 60 });
      calls.cursors.length = 0;
      return here;
    }

    it('opens beside the pointer, sends what is typed at the pointer’s pace, and holds it where `/` was pressed', () => {
      const here = hostOnHome();
      expect(sender.openCursorChat()).toBe(true);
      expect(sender.cursorChat()).toMatchObject({ phase: 'typing', text: '', anchor: here, client: { x: 40, y: 60 } });
      // Each frame names the remark it belongs to.
      expect(calls.cursors).toEqual([said(here, '', true, sender.cursorChat().seq)]);
      // The pointer moves on (to the remark's field, say): the others still see it where the remark was opened.
      const there = cursorOn('/', heading(homeId), 0.9, 0.1);
      sender.shareCursor(there, Date.now() + 60_000, { x: 200, y: 60 });
      expect(calls.cursors).toHaveLength(1);
      // Keystrokes come faster than the pointer's pace: the latest goes once its turn comes, cleaned.
      sender.typeCursorChat('B');
      sender.typeCursorChat('Bi');
      sender.typeCursorChat('Big\nger\u202E');
      expect(calls.cursors).toHaveLength(1);
      expect(sender.cursorChat().text).toBe('Bigger');
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      expect(calls.cursors).toEqual([said(here, '', true), said(here, 'Bigger', true)]);
      // Cut at the contract's length.
      sender.typeCursorChat('x'.repeat(200));
      expect(sender.cursorChat().text).toHaveLength(MAX_CURSOR_CHAT_CHARS);
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      sender.typeCursorChat('Bigger heading here? ');
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      // Said again while it is open, so the others hold it.
      const before = calls.cursors.length;
      vi.advanceTimersByTime(CURSOR_CHAT_REFRESH_MS);
      expect(calls.cursors.length).toBe(before + 1);
      expect(calls.cursors.at(-1)).toEqual(said(here, 'Bigger heading here? ', true));
      // Enter: sent as it reads, shown for a moment, then the pointer goes on from where it is now.
      sender.sendCursorChat();
      expect(calls.cursors.at(-1)).toEqual(said(here, 'Bigger heading here?', false));
      expect(sender.cursorChat()).toMatchObject({ phase: 'sent', text: 'Bigger heading here?' });
      // Neither typing nor its refresh go on once it is sent.
      const once = calls.cursors.length;
      sender.typeCursorChat('more');
      vi.advanceTimersByTime(CURSOR_CHAT_LINGER_MS - 1);
      expect(calls.cursors).toHaveLength(once);
      vi.advanceTimersByTime(1);
      expect(sender.cursorChat()).toBeNull();
      expect(calls.cursors.at(-1)).toEqual(there);
      // Nothing more is sent by itself.
      const sent = calls.cursors.length;
      vi.advanceTimersByTime(CURSOR_CHAT_REFRESH_MS * 3);
      expect(calls.cursors).toHaveLength(sent);
    });

    it('ends at Escape, on Enter with nothing typed, and opens anew during the last one’s moment', () => {
      const here = hostOnHome();
      const timers = vi.getTimerCount();
      sender.openCursorChat();
      sender.typeCursorChat('Never mind');
      sender.closeCursorChat();
      expect(sender.cursorChat()).toBeNull();
      // Nothing of it left to run.
      expect(vi.getTimerCount()).toBe(timers);
      // The keystroke waiting for its turn is never sent after it: the pointer is shown without it.
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS * 2);
      expect(calls.cursors.at(-1)).toEqual(here);
      expect(calls.cursors.some((c) => (c as { chat?: { text: string } } | null)?.chat?.text === 'Never mind')).toBe(false);
      sender.openCursorChat();
      sender.typeCursorChat('   ');
      sender.sendCursorChat();
      expect(sender.cursorChat()).toBeNull();
      expect(calls.cursors.at(-1)).toEqual(here);
      // Sent, then `/` again while it shows: a new remark, which the last one's time running out never ends.
      sender.openCursorChat();
      sender.typeCursorChat('One');
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      sender.sendCursorChat();
      const first = sender.cursorChat().seq;
      expect(calls.cursors.at(-1)).toEqual(said(here, 'One', false, first));
      vi.advanceTimersByTime(1000);
      expect(sender.openCursorChat()).toBe(true);
      expect(sender.cursorChat()).toMatchObject({ phase: 'typing', text: '' });
      expect(sender.cursorChat().seq).toBeGreaterThan(first);
      // The same words again are another remark, named apart from the first.
      sender.typeCursorChat('One');
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      expect(calls.cursors.at(-1)).toEqual(said(here, 'One', true, sender.cursorChat().seq));
      vi.advanceTimersByTime(CURSOR_CHAT_LINGER_MS);
      expect(sender.cursorChat()).toMatchObject({ phase: 'typing' });
      sender.closeCursorChat();
    });

    it('stays where it was opened when the pointer leaves the canvas, and takes the pointer off with it when it ends', () => {
      const here = hostOnHome();
      // Off the editor's window (it saw the pointer leave the canvas).
      sender.openCursorChat();
      sender.cursorLeft(Date.now());
      expect(calls.cursors).toEqual([said(here, '', true)]);
      expect(sender.cursorChat()).not.toBeNull();
      sender.closeCursorChat();
      expect(calls.cursors.at(-1)).toBeNull();
      // With the pointer off the canvas, `/` opens nothing.
      expect(sender.openCursorChat()).toBe(false);
      // Off the page (the page said so).
      sender.shareCursor(here, Date.now() + 60_000, { x: 40, y: 60 });
      sender.openCursorChat();
      sender.cursorOffPage();
      expect(sender.cursorChat()).not.toBeNull();
      sender.closeCursorChat();
      expect(calls.cursors.at(-1)).toBeNull();
    });

    it('ends when the canvas goes to another page, leaves Edit, or the session ends, and never opens outside one', () => {
      hostOnHome();
      sender.openCursorChat();
      store.setState({ pageId: aboutId } as never);
      expect(sender.cursorChat()).toBeNull();
      expect(calls.cursors.at(-1)).toBeNull();
      store.setState({ pageId: homeId } as never);
      sender.shareCursor(cursorOn('/'), Date.now() + 60_000, { x: 1, y: 1 });
      sender.openCursorChat();
      const open = calls.cursors.length;
      store.setState({ mode: 'preview' } as never);
      expect(sender.cursorChat()).toBeNull();
      // The others are told it ended.
      expect(calls.cursors.length).toBeGreaterThan(open);
      expect(calls.cursors.at(-1)).not.toHaveProperty('chat');
      expect(sender.openCursorChat()).toBe(false);
      store.setState({ mode: 'edit' } as never);
      expect(sender.openCursorChat()).toBe(true);
      const sent = calls.cursors.length;
      store.setState({ live: { phase: 'idle', lastError: null } } as never);
      expect(sender.cursorChat()).toBeNull();
      // Nobody to take it off for.
      expect(calls.cursors).toHaveLength(sent);
      expect(sender.openCursorChat()).toBe(false);
    });

    it('opens from the page only when the real key press and the page’s word both come, in either order', () => {
      hostOnHome();
      sender.slashOnPage('page');
      expect(sender.cursorChat()).toBeNull();
      vi.advanceTimersByTime(600);
      sender.slashOnPage('key');
      expect(sender.cursorChat()).toBeNull();
      sender.slashOnPage('page');
      expect(sender.cursorChat()).not.toBeNull();
      sender.closeCursorChat();
      sender.slashOnPage('key');
      sender.slashOnPage('key');
      expect(sender.cursorChat()).toBeNull();
      // A page's script saying it twice opens nothing either: each half is used once.
      vi.advanceTimersByTime(600);
      sender.slashOnPage('page');
      sender.slashOnPage('page');
      expect(sender.cursorChat()).toBeNull();
      sender.slashOnPage('key');
      expect(sender.cursorChat()).not.toBeNull();
      sender.closeCursorChat();
      // Halves of one press come a moment apart.
      vi.advanceTimersByTime(600);
      sender.slashOnPage('page');
      vi.advanceTimersByTime(400);
      sender.slashOnPage('key');
      expect(sender.cursorChat()).not.toBeNull();
      sender.closeCursorChat();
      // A press the editor could not take then (a menu open over the canvas, say) uses up the page's half: a later
      // press, with no word from the page, opens nothing.
      vi.advanceTimersByTime(600);
      sender.slashOnPage('page');
      sender.slashOnPage('key', false);
      expect(sender.cursorChat()).toBeNull();
      sender.slashOnPage('key');
      expect(sender.cursorChat()).toBeNull();
    });

    it('shows another’s remark beside their pointer, those saying something first, and says each sent one once', () => {
      const typing = said(cursorOn('/', heading(homeId)), 'Bigger hea', true);
      const peers = Array.from({ length: MAX_CURSORS_SHOWN + 2 }, (_, i) => ({
        key: `g${i}`,
        who: `G${i}`,
        color: i,
        cursor: i === MAX_CURSORS_SHOWN + 1 ? typing : cursorOn('/')
      }));
      const shown = marks.canvasCursors(state, here(homeId), peers);
      expect(shown).toHaveLength(MAX_CURSORS_SHOWN);
      expect(shown[0]).toMatchObject({ peer: `g${MAX_CURSORS_SHOWN + 1}`, chat: { text: 'Bigger hea', typing: true } });
      expect(shown[1]).not.toHaveProperty('chat');
      // On another page, neither the pointer nor its remark.
      expect(marks.canvasCursors(state, here(aboutId), [{ ...peers[0], cursor: typing }])).toEqual([]);
      const toBox = (r: { x: number; y: number; width: number; height: number }) => ({
        left: r.x,
        top: r.y,
        width: r.width,
        height: r.height
      });
      const draw = (cursors: unknown[], boxes: Record<string, unknown>) =>
        renderToStaticMarkup(createElement(canvas.PeerCursors, { cursors, boxes, toBox, width: 600, height: 400 }));
      const mark = shown[0];
      const html = draw([mark], { [mark.key]: { x: 100, y: 100, width: 100, height: 40 } });
      expect(html).toContain('data-testid="peer-cursor-chat"');
      expect(html).toContain('<span class="ov-cursor-text">Bigger hea</span><span class="ov-cursor-dots">');
      // Sent: no dots. Near the foot of what shows: over the name instead of under it.
      const sent = { ...mark, chat: { text: 'Bigger heading?', typing: false, id: 1 } };
      const foot = draw([sent], { [mark.key]: { x: 100, y: 340, width: 100, height: 40 } });
      expect(foot).not.toContain('ov-cursor-dots');
      expect(foot).toMatch(/class="ov-cursor-chat" data-testid="peer-cursor-chat" dir="auto" style="left:[0-9.]+px;bottom:/);
      // Said once each: a remark heard again is not news; another in the same words is.
      let heard = new Map<string, string>();
      const say = (cursors: unknown[]) => {
        const fresh = canvas.freshRemark(heard, cursors as never);
        heard = fresh.heard;
        return fresh.said;
      };
      expect(say([mark])).toBeNull();
      expect(say([sent])).toBe('G9 says: Bigger heading?');
      expect(say([sent])).toBeNull();
      expect(say([{ ...sent, chat: { ...sent.chat, id: 2 } }])).toBe('G9 says: Bigger heading?');
      expect(say([{ ...sent, chat: { ...sent.chat, id: 2 } }])).toBeNull();
    });

    it('draws this app’s own remark as a field of the contract’s length where `/` was pressed', () => {
      hostOnHome();
      sender.openCursorChat();
      const toBox = (r: { x: number; y: number; width: number; height: number }) => ({
        left: r.x,
        top: r.y,
        width: r.width,
        height: r.height
      });
      const draw = (boxes: Record<string, unknown>) =>
        renderToStaticMarkup(createElement(canvas.OwnCursorChat, { boxes, toBox, width: 600, height: 400 }));
      // Not measured yet: where the pointer was in the frame's window.
      expect(draw({})).toContain('left:50px;top:74px');
      const key = canvas.ownChatKey(sender.cursorChat());
      expect(canvas.trackedOwnChat(state, sender.cursorChat())).toEqual([
        { key, desc: expect.objectContaining({ ctx: expect.any(String) }), point: { x: 0.5, y: 0.125 } }
      ]);
      // Measured: on the heading's box, at the spot's share of it.
      const html = draw({ [key]: { x: 100, y: 100, width: 200, height: 40 } });
      expect(html).toContain('left:160px;top:144px');
      expect(html).toContain(`maxLength="${MAX_CURSOR_CHAT_CHARS}"`);
      expect(html).toContain('aria-label="Say something beside your pointer"');
      sender.typeCursorChat('Here');
      vi.advanceTimersByTime(CURSOR_INTERVAL_MS);
      sender.sendCursorChat();
      expect(draw({ [key]: { x: 100, y: 100, width: 200, height: 40 } })).toContain(
        '<span class="ov-own-chat-sent" dir="auto">Here</span>'
      );
      // A long one near the foot of what shows grows upward; near the right edge, it sits to the spot's left.
      sender.typeCursorChat('x');
      const corner = draw({ [key]: { x: 560, y: 380, width: 40, height: 20 } });
      expect(corner).toMatch(/style="right:[0-9.]+px;bottom:[0-9.]+px/);
      // On a short canvas, a spot a little above the foot has more room over it than under it for a long remark.
      const short = renderToStaticMarkup(
        createElement(canvas.OwnCursorChat, { boxes: { [key]: { x: 100, y: 210, width: 40, height: 20 } }, toBox, width: 600, height: 320 })
      );
      expect(short).toMatch(/style="left:[0-9.]+px;bottom:[0-9.]+px/);
      // High on it, under the spot.
      expect(draw({ [key]: { x: 100, y: 20, width: 40, height: 20 } })).toMatch(/style="left:[0-9.]+px;top:[0-9.]+px/);
      sender.closeCursorChat();
      expect(draw({})).toBe('');
    });
  });
});

describe('the host’s AI for a collaborator (#1805)', () => {
  const openai = (configured: boolean): ProviderStatus => ({
    id: 'openai',
    label: 'OpenAI',
    configured,
    source: configured ? 'stored' : null,
    storage: 'local-file',
    models: []
  });
  const local = (ok: boolean, stage?: string) =>
    ({
      id: 'local',
      label: 'Local',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [],
      check: { ok, at: 1, ...(stage ? { stage } : {}) }
    }) as never;
  const chosen = (provider: string) => ({ ai: { provider } }) as never;

  it('says why this computer’s AI can’t take a collaborator’s requests, as Chat would', () => {
    // Still loading: nothing is said yet.
    expect(hostAiProblem([], chosen('openai'))).toBeNull();
    expect(hostAiProblem([openai(true)], null)).toBeNull();
    expect(hostAiProblem([openai(true)], chosen('openai'))).toBeNull();
    expect(hostAiProblem([openai(false)], chosen('openai'))).toContain('Connect an AI provider');
    // AI features off here (#3385): no request of a collaborator's is taken, whatever is set up.
    expect(hostAiProblem([openai(true)], { ai: { provider: 'openai', enabled: false } } as never)).toBe(
      'AI features are off in App settings, so collaborators can’t use AI.'
    );
    // A local server that failed its last check, however it failed (its model list, or a request's first word).
    expect(hostAiProblem([openai(true), local(false)], chosen('local'))).toContain('local AI server');
    expect(hostAiProblem([openai(true), local(false, 'chat')], chosen('local'))).toContain('local AI server');
    expect(hostAiProblem([local(true)], chosen('local'))).toBeNull();
  });

  it('can’t be turned on while no AI provider is set up here, and points to Settings; one already on can still be turned off', async () => {
    const { GuestAi } = (await import(/* @vite-ignore */ SHARE_PATH)) as { GuestAi: (props: Record<string, unknown>) => unknown };
    const view = { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe };
    const guest = {
      guestId: 'g1',
      displayName: 'Ann',
      status: 'admitted',
      role: 'collaborator',
      guestExpiresAt: null,
      colorSlot: 0,
      connected: true
    };
    const render = (allowed: boolean) =>
      renderToStaticMarkup(
        createElement(
          store.StoreViewContext.Provider,
          { value: view },
          createElement(GuestAi as never, {
            run: { workspaceKey: '/sites/acme#1', runId: 'run-1' },
            live: { ...active(), ai: { g1: { allowed, turnLimit: 3, turnsUsed: 0 } } },
            guest,
            disabled: false,
            go: async () => undefined
          })
        )
      );
    const switchOf = (html: string) => html.match(/<[a-z]+[^>]*role="switch"[^>]*>/)![0];
    store.setState({ providers: [openai(false)], settings: chosen('openai') });
    const off = render(false);
    expect(switchOf(off)).toContain('disabled=""');
    expect(off).toContain('Connect an AI provider in App settings');
    expect(off).toContain('>Open AI settings</button>');
    // The limit can still be chosen.
    expect(off).toMatch(/<select[^>]*aria-label="AI requests for Ann"(?![^>]*disabled)/);
    // Already on (the key was taken away since): it says so, and can be turned off.
    const on = render(true);
    expect(switchOf(on)).not.toContain('disabled=""');
    expect(on).toContain('Connect an AI provider in App settings');
    // A local server that failed its last check can't take it either.
    store.setState({ providers: [local(false)], settings: chosen('local') });
    const local_ = render(false);
    expect(switchOf(local_)).toContain('disabled=""');
    expect(local_).toContain('local AI server');
    store.setState({ settings: chosen('openai') });
    // Set up: nothing to say, and it can be turned on.
    store.setState({ providers: [openai(true)] });
    const ready = render(false);
    expect(switchOf(ready)).not.toContain('disabled=""');
    expect(ready).not.toContain('Open AI settings');
    store.setState({ providers: [], settings: null });
  });
});
