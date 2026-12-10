/**
 * Publish changes (#2650): the toolbar's one-click publish to the project's host runs the Publish dialog's own checks,
 * opens the dialog at anything in its way instead of publishing, and otherwise publishes to the bound site through the
 * one publish run the dialog shares, which it can call off.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { HostingBinding, HostingPublishRequest, HostingPublishResult } from '@shared/hosting';
import type { ProjectState } from '@shared/types';

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
const emit = (channel: string, payload: unknown) => listeners.get(channel)?.forEach((cb) => cb(payload));
const BINDING: HostingBinding = {
  id: 'hb_0123456789abcdef01234567',
  connectionId: 'hc_0123456789abcdef01234567',
  provider: 'netlify',
  accountId: 'acc-1',
  kind: 'site',
  siteId: 'site-1',
  siteName: 'bookshop',
  mode: 'static',
  receipt: null
} as unknown as HostingBinding;
/** The author's own web server (#2659): no account at the host, a Node.js app for a site with a server (#3339). */
const WEB_SERVER_CONNECTION = {
  provider: 'web-server',
  available: true,
  connected: true,
  accounts: [],
  capabilities: {
    targets: { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }
  }
};
const CONNECTION = {
  provider: 'netlify',
  available: true,
  connected: true,
  accounts: [{ id: 'hc_0123456789abcdef01234567', name: 'Client Co', method: 'token' }],
  capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } }
};

/** What the main process answers, set by each test; publishes are held until the test settles them. */
const host = {
  binding: BINDING as HostingBinding | null,
  /** The accounts connected to the host (#2653), in place of CONNECTION's one. */
  accounts: null as null | Array<{ id: string; name: string; method: string }>,
  routes: [] as string[],
  /** The project's own server hook, when it has one (#2798). */
  hook: undefined as string | undefined,
  holdEndpoints: false,
  holdBinding: false,
  releaseBinding: null as null | (() => void),
  /** A full site's variables on the host (#2526). */
  env: { ok: true, variables: [] } as unknown,
  /** A static website's public variables on this computer (#3041), and the openings they were asked for. */
  publicEnv: { ok: true, variables: [] } as unknown,
  publicEnvReads: [] as string[],
  releaseEndpoints: null as null | (() => void),
  publishes: [] as HostingPublishRequest[],
  /** Web server apps restarted and checked again (#3340), held as publishes are. */
  restarts: [] as unknown[],
  settle: null as null | ((r: HostingPublishResult) => void),
  cancels: [] as string[],
  /** What the host says of the target's address (#2641), and the targets it was asked about. */
  production: { ok: true, url: 'https://bookshop.netlify.app/' } as unknown,
  productionReads: [] as string[]
};

vi.stubGlobal('window', {
  builder: {
    platform: 'darwin',
    on: (channel: string, cb: Listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(cb);
      return () => listeners.get(channel)!.delete(cb);
    },
    project: {
      saveLocalState: async () => undefined,
      hostingStatus: async () => ({
        ok: true,
        connections: [
          { ...CONNECTION, ...(host.accounts ? { accounts: host.accounts, connected: host.accounts.length > 0 } : {}) },
          WEB_SERVER_CONNECTION
        ]
      }),
      hostingBinding: () =>
        new Promise((resolve) => {
          const answer = () => resolve({ ok: true, binding: host.binding });
          if (host.holdBinding) host.releaseBinding = answer;
          else answer();
        }),
      hostingEnv: async () => host.env,
      publicEnv: async (opening: string) => (
        host.publicEnvReads.push(opening),
        host.publicEnv instanceof Error ? Promise.reject(host.publicEnv) : host.publicEnv
      ),
      hostingProductionUrl: async (bindingId: string) => (host.productionReads.push(bindingId), host.production),
      staticExportEndpoints: () =>
        new Promise((resolve) => {
          const answer = () => resolve({ ok: true, routes: host.routes, complete: true, ...(host.hook ? { hook: host.hook } : {}) });
          if (host.holdEndpoints) host.releaseEndpoints = answer;
          else answer();
        }),
      hostingPublish: (request: HostingPublishRequest) =>
        new Promise((resolve) => {
          host.publishes.push(request);
          host.settle = resolve;
        }),
      hostingRestartApp: (request: unknown) =>
        new Promise((resolve) => {
          host.restarts.push(request);
          host.settle = resolve;
        }),
      hostingCancel: async (id: string) => {
        host.cancels.push(id);
        return 'cancelled';
      }
    }
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
// Nothing is being typed, unless a test says a change couldn't be saved: the edits are settled at once.
const unsaved = { problems: [] as string[] };
vi.mock('../../src/renderer/src/lib/leave', async (original) => ({
  ...(await original<object>()),
  settleEdits: async () => ({ problems: unsaved.problems, finish: () => undefined })
}));

/* eslint-disable @typescript-eslint/no-explicit-any -- the renderer is loaded untyped, as other node tests load it, so its DOM types stay out of this project. */
type Outcome = { kind: string; code?: string; message?: string; details?: string; [k: string]: unknown };
type RunView = {
  id: string;
  opening: string;
  source: string;
  busy: boolean;
  host: string;
  provider: string | null;
  stopping: boolean;
  progress: { stage: string; done?: number } | null;
  outcome: Outcome | null;
};
type Editor = {
  modal: unknown;
  publishOpen: false | 'focus' | 'quiet';
  hostingRun: RunView | null;
  snapshot: any;
  keptSamples: string[];
  keptPublicUrl: { url: string; live: string } | null;
};
type Stop = { at: string; kind: 'blocker' | 'review' };
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
let store: { getState: () => Editor & Record<string, unknown>; setState: (p: Partial<Editor> | Record<string, unknown>) => void };
let run: {
  startHostingRun: (o: Record<string, unknown>) => Promise<{ kind: string }>;
  hostingRunBusy: () => boolean;
  cancelHostingRun: () => void;
  releaseDialogRun: () => void;
  keepOutcome: (o: string, x: unknown, provider?: string) => void;
  keptOutcome: (o: string) => unknown;
  keptRefusal: (o: string) => unknown;
  heldGone: (bindingId: string | undefined) => Record<string, unknown> | null;
  settleHeldGone: (report: unknown, deleted: boolean, bindingId: string) => boolean;
  releaseHeldGone: (bindingId: string) => boolean;
};
let changes: {
  publishChanges: () => void;
  publishesInOneClick: (s: unknown) => boolean;
  openPublishDialog: (f?: string) => void;
  sayWebsiteChange: (text: string, opening: string) => void;
  updateLiveSite: (bindingId: string, opening: string) => void;
  liveUpdateTarget: (s: unknown) => { bindingId: string } | null;
  boundSite: (s: unknown) => string | null;
};
let readiness: {
  publishStops: (f: Record<string, unknown>) => Stop[];
  publishStopsNow: (s: unknown, host?: string) => Stop[];
  websiteReadiness: (s: ProjectState, today: string) => { held: string | null; samples: Array<{ value: string }>; [k: string]: unknown };
  contentFacts: (r: unknown, kept: string[]) => { samples: number; [k: string]: unknown };
  failedSourceSyncs: (s: ProjectState, status: unknown) => Array<Record<string, unknown>>;
  heldBackOf: (s: unknown) => boolean;
  firstBlocker: (stops: Stop[]) => Stop | undefined;
  worthChecking: (stops: Stop[]) => Stop[];
};
let clean: ProjectState;

beforeAll(async () => {
  store = await load('../../src/renderer/src/store');
  run = await load('../../src/renderer/src/lib/hosting-run');
  changes = await load('../../src/renderer/src/lib/publish-changes');
  readiness = await load('../../src/renderer/src/lib/publish-readiness');
  clean = createStarterState('blank', 'Bookshop', false);
  // Its Public URL is the site's address, as the dialog sets it on the first publish (#2641).
  clean.site.baseUrl = 'https://bookshop.netlify.app';
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await tick();
  expect(check()).toBe(true);
};

/** The editor with `state` open, its host bound as the toolbar says (#2649). */
const open = (state: ProjectState = clean, extra: Record<string, unknown> = {}) =>
  store.setState({
    modal: null,
    publishOpen: false,
    hostingRun: null,
    keptSamples: [],
    keptPublicUrl: null,
    runStatus: null,
    runtime: { state: 'ready' },
    snapshot: {
      state,
      revision: 1,
      workspaceKey: 'w1',
      conflicts: [],
      diagnostics: [],
      publishStatus: {
        state: 'changes',
        by: 'host',
        host: 'Netlify',
        site: 'bookshop.netlify.app',
        address: 'https://bookshop.netlify.app/',
        hostTarget: { bindingId: BINDING.id, host: 'Netlify', site: 'bookshop.netlify.app', provider: 'netlify', state: 'changes' }
      },
      ...extra
    }
  } as never);

beforeEach(async () => {
  // A run a test left under way ends before the next.
  host.holdEndpoints = host.holdBinding = false;
  host.releaseEndpoints?.();
  host.releaseBinding?.();
  host.settle?.({ ok: false, code: 'failed', message: 'done', warnings: [] });
  await until(() => !run.hostingRunBusy());
  unsaved.problems = [];
  Object.assign(host, {
    binding: BINDING,
    accounts: null,
    env: { ok: true, variables: [] },
    publicEnv: { ok: true, variables: [] },
    publicEnvReads: [],
    holdBinding: false,
    releaseBinding: null,
    routes: [],
    hook: undefined,
    holdEndpoints: false,
    releaseEndpoints: null,
    publishes: [],
    restarts: [],
    settle: null,
    cancels: [],
    production: { ok: true, url: 'https://bookshop.netlify.app/' },
    productionReads: []
  });
});

describe('the checks Publish changes and the dialog share', () => {
  it('lists what stops a publish before what to review, in the dialog’s order', () => {
    const none = {
      readOnly: false,
      aiBusy: false,
      heldBack: false,
      toolsSettingUp: false,
      draftsStopWebsite: false,
      forms: 0,
      search: false,
      samples: 0,
      notices: 0,
      sourceSyncs: 0
    };
    expect(readiness.publishStops(none)).toEqual([]);
    expect(readiness.publishStops({ ...none, samples: 2, draftsStopWebsite: true, aiBusy: true }).map((s) => [s.at, s.kind])).toEqual([
      ['ai', 'blocker'],
      ['draft-links', 'blocker'],
      ['samples', 'review']
    ]);
    // Read-only says it for itself: the AI's note is not added to it.
    expect(readiness.publishStops({ ...none, readOnly: true, aiBusy: true }).map((s) => s.at)).toEqual(['read-only']);
    expect(readiness.publishStops({ ...none, forms: 1, search: true, notices: 1, sourceSyncs: 1 }).map((s) => s.at)).toEqual([
      'forms',
      'search',
      'notices',
      'source-sync'
    ]);
  });

  it('leaves sample details kept on purpose out, and counts a file changed outside the app or a missing code file', () => {
    const business = createStarterState('business', 'Studio', false);
    const r = { ...readiness.websiteReadiness(business, '2026-12-01'), sourceSyncs: [] };
    expect(r.samples.length).toBeGreaterThan(0);
    expect(readiness.contentFacts(r, []).samples).toBe(r.samples.length);
    expect(
      readiness.contentFacts(
        r,
        r.samples.map((g) => g.value)
      ).samples
    ).toBe(0);
    expect(readiness.heldBackOf({ conflicts: [], diagnostics: [] })).toBe(false);
    expect(readiness.heldBackOf({ conflicts: [{ path: 'x' }], diagnostics: [] } as never)).toBe(true);
    expect(readiness.heldBackOf({ conflicts: [], diagnostics: [{ code: 'CODE_SOURCE_MISSING' }] } as never)).toBe(true);
  });

  it('stops at a collection whose source’s last sync failed, to review only, until a sync succeeds again (#2812)', async () => {
    const { applyOperations } = await load('../../src/pipeline/apply');
    const made: ProjectState = applyOperations(clean, [
      { type: 'collection.create', collectionId: 'catalog', name: 'Catalog' },
      {
        type: 'collection.create',
        collectionId: 'team',
        name: 'Team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: false,
        pages: { detail: false, archive: false }
      },
      { type: 'collection.create', collectionId: 'archive', name: 'Archive' },
      { type: 'collection.create', collectionId: 'events', name: 'Events' }
    ]).state;
    const attach = (id: string, sourceId: string) => ({
      ...made.collections[id],
      settings: { ...made.collections[id].settings, sourceId }
    });
    const source = (id: string, name: string, collectionId: string) => ({
      schemaVersion: 1,
      id,
      name,
      adapter: 'rest',
      collectionId,
      config: { url: 'https://example.com/items' }
    });
    const s: ProjectState = {
      ...made,
      // Archive is attached to a source gone from the project; Events syncs fine.
      collections: {
        ...made.collections,
        catalog: attach('catalog', 'stock'),
        archive: attach('archive', 'removed'),
        events: attach('events', 'feed')
      },
      sources: {
        // Team's source is saved but its first sync never landed; listed first, it still comes after Catalog by name.
        crew: source('crew', 'Crew API', 'team'),
        stock: source('stock', 'Stock API', 'catalog'),
        // Saved for Catalog too, but Catalog is attached to Stock API: what it brings is none of Catalog's.
        spare: source('spare', 'Spare API', 'catalog'),
        // Saved for Archive, which is attached to another source: nothing of it is published either.
        pending: source('pending', 'Pending API', 'archive'),
        feed: source('feed', 'Feed API', 'events'),
        gone: source('gone', 'Gone API', 'nothing')
      }
    } as unknown as ProjectState;
    const OK = '2026-11-28T09:30:00.000Z';
    const FAILED = '2026-11-29T14:05:00.000Z';
    const failure = (code: string) => ({ at: FAILED, code });
    const failed = {
      crew: { lastFailure: failure('auth') },
      stock: { lastSuccessAt: OK, lastFailure: failure('network') },
      spare: { lastFailure: failure('network') },
      pending: { lastFailure: failure('network') },
      feed: { lastSuccessAt: OK },
      gone: { lastFailure: failure('network') }
    };
    expect(readiness.failedSourceSyncs(s, failed)).toEqual([
      {
        sourceId: 'stock',
        sourceName: 'Stock API',
        collectionId: 'catalog',
        collectionName: 'Catalog',
        failedAt: FAILED,
        code: 'network',
        lastSuccessAt: OK,
        attached: true
      },
      {
        sourceId: 'crew',
        sourceName: 'Crew API',
        collectionId: 'team',
        collectionName: 'Team',
        failedAt: FAILED,
        code: 'auth',
        attached: false
      }
    ]);
    open(s, { sourceSyncStatus: failed });
    // A review, never a blocker: the last entries that came through can still be published.
    expect(readiness.publishStopsNow(store.getState(), 'netlify')).toEqual([{ at: 'source-sync', kind: 'review' }]);
    // A sync that succeeds since clears its failure (controller.ts), and the stop with it.
    const recovered = {
      ...failed,
      stock: { lastSuccessAt: '2026-11-30T08:00:00.000Z' },
      crew: { lastSuccessAt: '2026-11-30T08:00:00.000Z' }
    };
    expect(readiness.failedSourceSyncs(s, recovered)).toEqual([]);
    open(s, { sourceSyncStatus: recovered });
    expect(readiness.publishStopsNow(store.getState(), 'netlify')).toEqual([]);
    // No statuses read yet (none kept on this computer): nothing is said.
    expect(readiness.failedSourceSyncs(s, undefined)).toEqual([]);
    // Coming soon publishes the holding page alone: Publish changes doesn't stop for the collection's entries.
    open({ ...s, site: { ...s.site, visibility: 'coming-soon' } } as ProjectState, { sourceSyncStatus: failed });
    expect(readiness.publishStopsNow(store.getState(), 'netlify')).toEqual([]);
  });

  it('counts a form whose service can’t work on the host it publishes to, as Publish to web names it (#2657)', async () => {
    const { installComponent, makeInstance } = await load('../../src/engine/install');
    const { applyOperations } = await load('../../src/pipeline/apply');
    const s: ProjectState = applyOperations(clean, [
      { type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', route: '/lookbook/' }
    ]).state;
    const node = makeInstance(s.components[installComponent(s, 'contact.form')], { provider: 'netlify', formName: 'enquiries' });
    s.pages.pg_lookbook.nodes[node.id] = node;
    s.pages.pg_lookbook.rootIds.push(node.id);
    open(s);
    const on = (host?: string) => readiness.publishStopsNow(store.getState(), host).map((x: Stop) => x.at);
    expect(on('netlify')).toEqual([]);
    expect(on('cloudflare')).toEqual(['forms']);
    // Not known yet (the toolbar's first check, before the target is read): nothing of the host is said.
    expect(on()).toEqual([]);
  });

  it('finds nothing in the way of a blank site', () => {
    open();
    expect(readiness.publishStopsNow(store.getState())).toEqual([]);
  });
});

describe('Publish changes', () => {
  it('publishes to the bound site in one click, says its stages, and shows the live address', async () => {
    open();
    changes.publishChanges();
    expect(store.getState().publishOpen).toBe('focus');
    expect(store.getState().hostingRun).toMatchObject({ source: 'toolbar', busy: true, host: 'Netlify' });
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0]).toMatchObject({
      bindingId: BINDING.id,
      mode: 'static',
      published: expect.arrayContaining([clean.site.homePageId])
    });
    // A second click, or the shortcut again, shows the same publish and starts none.
    changes.publishChanges();
    await tick();
    expect(host.publishes).toHaveLength(1);
    emit('hosting:progress', { id: host.publishes[0].id, stage: 'upload', done: 2, total: 5 });
    expect(store.getState().hostingRun?.progress).toMatchObject({ stage: 'upload', done: 2 });
    // Another publish's stages say nothing here.
    emit('hosting:progress', { id: 'someone-else', stage: 'build' });
    expect(store.getState().hostingRun?.progress?.stage).toBe('upload');
    const receipt = { url: 'https://bookshop.netlify.app/', deployId: 'dep-1', revision: 'r1', publishedAt: '2026-12-01T10:00:00.000Z' };
    host.settle!({ ok: true, receipt, warnings: [], notes: [], firstPublish: false } as never);
    await until(() => !store.getState().hostingRun?.busy);
    // Named with the account it publishes with (#2653).
    expect(store.getState().hostingRun?.outcome).toMatchObject({
      kind: 'live',
      receipt,
      host: 'Netlify (Client Co)',
      siteName: 'bookshop'
    });
    expect(store.getState().modal).toBeNull();
  });

  it('asks an open dialog to read its variables again, and only an open one (#4729)', () => {
    open();
    const asked = () => store.getState().publishAskedAgain as number;
    const was = asked();
    changes.openPublishDialog();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    expect(asked()).toBe(was);
    // Already open: it goes to what was asked for, keeping the rest, and its variables are read again.
    store.setState({ modal: { kind: 'export', tab: 'files' } });
    changes.openPublishDialog('env');
    expect(store.getState().modal).toEqual({ kind: 'export', tab: 'files', focus: 'env' });
    expect(asked()).toBe(was + 1);
    // Another dialog in front: nothing opens, and nothing is asked of a Publish dialog that isn't there.
    store.setState({ modal: { kind: 'settings', tab: 'general' } });
    changes.openPublishDialog('env');
    expect(store.getState().modal).toEqual({ kind: 'settings', tab: 'general' });
    expect(asked()).toBe(was + 1);
  });

  it('opens the dialog, as before, without a host to publish to', async () => {
    open(clean, { publishStatus: null });
    expect(changes.publishesInOneClick(store.getState())).toBe(false);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    // A Git repository is published from the dialog.
    open(clean, {
      publishStatus: {
        state: 'live',
        by: 'git',
        host: 'Git',
        site: 'github.com/a/b',
        address: 'https://github.com/a/b.git',
        branch: 'main'
      }
    });
    expect(changes.publishesInOneClick(store.getState())).toBe(false);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    await tick();
    expect(host.publishes).toHaveLength(0);
  });

  it('opens the dialog, publishing nothing, while a forked conversation’s design is on the canvas (#5406)', async () => {
    const lineage = {
      rootId: 'c_root',
      parentId: 'c_root',
      parentTitle: 'Homepage',
      throughMessageId: 'm1',
      turnNumber: 1,
      ancestorIds: []
    };
    // The branch's conversation is the one open in the chat: named before the list is read.
    open(clean, { designOwner: 'c_fork' });
    store.setState({
      conversation: { id: 'c_fork', title: 'Coastal', createdAt: '', messages: [], lineage },
      canvasConversations: null
    } as never);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    expect(store.getState().hostingRun).toBeNull();
    // Another conversation is open in the chat, the site still the branch's (an Undo of a switch): known from the list.
    open(clean, { designOwner: 'c_fork' });
    store.setState({
      conversation: { id: 'c_root', title: 'Homepage', createdAt: '', messages: [] },
      canvasConversations: {
        opening: 'w1',
        list: [
          { id: 'c_root', title: 'Homepage' },
          { id: 'c_fork', title: 'Coastal', lineage }
        ]
      }
    } as never);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    await tick();
    expect(host.publishes).toHaveLength(0);
    // A conversation whose lineage isn't known yet (the list still on its way) is never taken for the main design.
    open(clean, { designOwner: 'c_fork' });
    store.setState({ conversation: { id: 'c_root', title: 'Homepage', createdAt: '', messages: [] }, canvasConversations: null } as never);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export' });
    await tick();
    expect(host.publishes).toHaveLength(0);
    // The main design on the canvas publishes in one click, as before.
    open(clean, { designOwner: 'c_root' });
    changes.publishChanges();
    expect(store.getState().modal).toBeNull();
    await until(() => host.publishes.length === 1);
    store.setState({ conversation: null, canvasConversations: null } as never);
  });

  it('opens the dialog, publishing nothing, when another conversation’s design takes the canvas while the checks run (#5406)', async () => {
    host.holdEndpoints = true;
    open(clean, { designOwner: 'c_root' });
    store.setState({ conversation: { id: 'c_root', title: 'Homepage', createdAt: '', messages: [] }, canvasConversations: null } as never);
    changes.publishChanges();
    await until(() => !!host.releaseEndpoints);
    // An Undo of a switch hands the site back to a branch meanwhile.
    store.setState({ snapshot: { ...store.getState().snapshot, designOwner: 'c_fork' } } as never);
    host.releaseEndpoints!();
    await until(() => (store.getState().modal as { kind?: string } | null)?.kind === 'export');
    // At its notice, never at Publish, so the design it now holds is read before anything is pressed.
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'design-branch' });
    expect(host.publishes).toHaveLength(0);
    store.setState({ conversation: null, canvasConversations: null } as never);
  });

  it('publishes past what is only worth checking, and opens the dialog at a blocker instead (#2898)', async () => {
    // The business starter's forms and sample details are worth checking, nothing stops it.
    const business = { ...createStarterState('business', 'Studio', false) };
    business.site = { ...business.site, baseUrl: 'https://bookshop.netlify.app' };
    open(business);
    const stops = readiness.publishStopsNow(store.getState());
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.every((stop) => stop.kind === 'review')).toBe(true);
    changes.publishChanges();
    expect(store.getState().modal).toBeNull();
    expect(store.getState().publishOpen).toBe('focus');
    await until(() => host.publishes.length === 1);
    expect(store.getState().modal).toBeNull();
    host.settle!({
      ok: true,
      receipt: { url: 'https://bookshop.netlify.app/', deployId: 'dep-1', revision: 'r1', publishedAt: '2026-12-01T10:00:00.000Z' },
      warnings: [],
      notes: [],
      firstPublish: false
    } as never);
    await until(() => !store.getState().hostingRun?.busy);
    expect(store.getState().hostingRun?.outcome?.kind).toBe('live');
    // A blocker comes first, before anything is saved or read: the AI at work.
    open(business, { aiBusy: true });
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'ai' });
    expect(store.getState().hostingRun).toBeNull();
    await tick();
    expect(host.publishes).toHaveLength(1);
  });

  it('keeps only blockers apart, as the dialog does, and every kind worth checking in its order', () => {
    const all = {
      readOnly: false,
      aiBusy: true,
      heldBack: true,
      toolsSettingUp: true,
      draftsStopWebsite: true,
      forms: 2,
      search: true,
      samples: 1,
      notices: 3,
      sourceSyncs: 1
    };
    const stops = readiness.publishStops(all);
    expect(readiness.firstBlocker(stops)).toEqual({ at: 'ai', kind: 'blocker' });
    // The first, not the last: each blocker in turn once those before it are gone.
    expect(readiness.firstBlocker(readiness.publishStops({ ...all, aiBusy: false }))?.at).toBe('conflict');
    expect(readiness.firstBlocker(readiness.publishStops({ ...all, aiBusy: false, heldBack: false }))?.at).toBe('tools');
    expect(readiness.firstBlocker(readiness.publishStops({ ...all, aiBusy: false, heldBack: false, toolsSettingUp: false }))?.at).toBe(
      'draft-links'
    );
    expect(readiness.firstBlocker(readiness.worthChecking(stops))).toBeUndefined();
    expect(readiness.worthChecking(stops).map((stop) => stop.at)).toEqual(['forms', 'search', 'samples', 'notices', 'source-sync']);
  });

  it.each([
    ['a file changed outside the app', { conflicts: [{ path: 'siteorigin/site.json' }] }, 'conflict'],
    ['the website tools being set up', { runtime: { state: 'preparing' } }, 'tools']
  ])('opens the dialog at %s instead of publishing, though only things worth checking come after it', async (_, extra, at) => {
    const business = createStarterState('business', 'Studio', false);
    business.site = { ...business.site, baseUrl: clean.site.baseUrl };
    const { runtime, ...snapshot } = extra as Record<string, unknown>;
    open(business, snapshot);
    if (runtime) store.setState({ runtime } as never);
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export', focus: at });
    await tick();
    expect(host.publishes).toHaveLength(0);
  });

  it('stops at an endpoint a static site’s build would stop at, found once the edits are saved', async () => {
    open();
    host.routes = ['/api/contact'];
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'endpoints' });
    expect(store.getState().hostingRun).toBeNull();
    expect(store.getState().publishOpen).toBe(false);
    expect(host.publishes).toHaveLength(0);
  });

  it('opens the dialog when the site’s server code changed the way it publishes since it was set, and publishes as it is set otherwise (#2798)', async () => {
    const settings = store.getState().settings;
    try {
      // A server hook of the author's own, on a site set to publish as a static site: it now publishes with a server.
      store.setState({ settings: { ...(settings ?? {}), developerMode: false } as never });
      host.hook = 'src/hooks.server.ts';
      open();
      changes.publishChanges();
      await until(() => store.getState().modal !== null);
      expect(store.getState().modal).toEqual({ kind: 'export', focus: 'endpoints' });
      expect(host.publishes).toHaveLength(0);
      // Its last server code gone from a site set to publish with a server: it now publishes as a static site.
      host.hook = undefined;
      host.binding = { ...BINDING, mode: 'full' } as HostingBinding;
      open({ ...clean, site: { ...clean.site, deployTarget: 'node' } });
      changes.publishChanges();
      await until(() => store.getState().modal !== null);
      expect(store.getState().modal).toEqual({ kind: 'export', focus: 'endpoints' });
      expect(host.publishes).toHaveLength(0);
      // In Developer mode the developer's own choice holds: a site with a server, though it has no server code.
      store.setState({ settings: { ...(settings ?? {}), developerMode: true } as never });
      open({ ...clean, site: { ...clean.site, deployTarget: 'node' } });
      changes.publishChanges();
      await until(() => host.publishes.length === 1);
      expect(host.publishes[0]).toMatchObject({ mode: 'full', bindingId: BINDING.id });
      host.settle!({ ok: false, code: 'cancelled', message: 'Publishing was canceled.', warnings: [] });
      await until(() => !run.hostingRunBusy());
      // And a static site a developer chose for a site with a server hook of its own.
      host.hook = 'src/hooks.server.ts';
      host.binding = BINDING;
      open({ ...clean, site: { ...clean.site, deployTarget: 'static' } });
      changes.publishChanges();
      await until(() => host.publishes.length === 2);
      expect(host.publishes[1]).toMatchObject({ mode: 'static', bindingId: BINDING.id });
    } finally {
      store.setState({ settings });
    }
  });

  it('never publishes a Password protected site to Netlify in one click: its protection is confirmed in the dialog (#2620)', async () => {
    open({ ...clean, site: { ...clean.site, visibility: 'password' as const } });
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'host-password' });
    expect(host.publishes).toHaveLength(0);
  });

  it('reviews a full site’s variables in the dialog first when the host lacks one, or can’t say (#2526)', async () => {
    const full = { ...clean, site: { ...clean.site, deployTarget: 'node' as const } };
    host.binding = { ...BINDING, mode: 'full' } as HostingBinding;
    host.routes = ['/api/contact'];
    host.env = {
      ok: true,
      variables: [
        { name: 'SET_KEY', host: true, local: false },
        { name: 'API_KEY', host: false, local: true }
      ]
    };
    open(full);
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'env' });
    host.env = { ok: false, code: 'failed', message: 'Netlify did not answer.' };
    open(full);
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'env' });
    expect(host.publishes).toHaveLength(0);
    // Every variable set there: it publishes.
    host.env = { ok: true, variables: [{ name: 'API_KEY', host: true, local: false }] };
    open(full);
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0]).toMatchObject({ mode: 'full', bindingId: BINDING.id });
  });

  it('reviews a static website’s public variables in the dialog first when this computer gives one no value, or can’t say (#3041)', async () => {
    host.publicEnv = {
      ok: true,
      variables: [
        { name: 'PUBLIC_MAP_KEY', local: true },
        { name: 'PUBLIC_FEED_URL', local: false }
      ]
    };
    open(clean);
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'env' });
    // Read for the project it publishes, once the edits were saved.
    expect(host.publicEnvReads).toEqual([store.getState().snapshot.workspaceKey]);
    host.publicEnv = { ok: false, message: '.env is too large to read here.' };
    open(clean);
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'env' });
    // Nor when the read itself fails.
    host.publicEnv = new Error('The app is closing.');
    open(clean);
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'env' });
    expect(host.publishes).toHaveLength(0);
    // Every one set on this computer: it publishes, and the host's variables are never asked for a static website.
    host.publicEnv = { ok: true, variables: [{ name: 'PUBLIC_MAP_KEY', local: true }] };
    host.env = { ok: true, variables: [{ name: 'API_KEY', host: false, local: false }] };
    open(clean);
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0]).toMatchObject({ mode: 'static', bindingId: BINDING.id });
  });

  it('checks the site in the dialog when the binding is not the one the toolbar names, or can’t be published to', async () => {
    open();
    host.binding = { ...BINDING, id: 'hb_ffffffffffffffffffffffff' } as HostingBinding;
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'target' });
    open();
    host.binding = { ...BINDING, mode: 'full' } as HostingBinding;
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'target' });
    expect(host.publishes).toHaveLength(0);
  });

  it('checks the site in the dialog, publishing nothing, while its Node.js app waits for the Setup Node.js App step or its server runs none (#3343)', async () => {
    const settings = store.getState().settings;
    const server = {
      protocol: 'sftp',
      host: 'ftp.example.com',
      port: 22,
      username: 'books',
      folder: 'apps/books',
      publicUrl: 'https://books.example',
      auth: 'password',
      trustedFingerprint: null
    };
    const app = (a: object) =>
      ({
        ...BINDING,
        provider: 'web-server',
        accountId: 'sftp://books@ftp.example.com:22',
        kind: 'app',
        siteId: 'apps/books',
        siteName: 'books.example',
        mode: 'full',
        server,
        app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: null, nodeUnavailable: null, ...a }
      }) as unknown as HostingBinding;
    const node = { ...clean, site: { ...clean.site, deployTarget: 'node' as const } };
    try {
      // A site with a server, as the developer chose it.
      store.setState({ settings: { ...(settings ?? {}), developerMode: true } as never });
      for (const waits of [
        { manualSetup: { confirmed: false } },
        { manualSetup: { confirmed: true }, nodeUnavailable: 'no-selector' },
        { nodeUnavailable: 'old-node' }
      ]) {
        open(node);
        host.binding = app(waits);
        changes.publishChanges();
        await until(() => store.getState().modal !== null);
        expect(store.getState().modal, JSON.stringify(waits)).toEqual({ kind: 'export', focus: 'target' });
      }
      expect(host.publishes).toHaveLength(0);
      // Set up, as the author said, or found to run where Builder can tell: published in one click.
      for (const [i, ready] of [{ manualSetup: { confirmed: true } }, { manualSetup: null }].entries()) {
        open(node);
        host.binding = app(ready);
        changes.publishChanges();
        await until(() => host.publishes.length === i + 1);
        expect(host.publishes[i], JSON.stringify(ready)).toMatchObject({ mode: 'full', bindingId: BINDING.id });
        host.settle!({ ok: false, code: 'cancelled', message: 'Publishing was canceled.', warnings: [] });
        await until(() => !run.hostingRunBusy());
      }
    } finally {
      store.setState({ settings });
    }
  });

  it('opens the dialog, publishing nothing, at a target a publish found its host no longer has, until a list finds it (#3073)', async () => {
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    host.settle!({
      ok: false,
      code: 'not-found',
      message: 'Netlify no longer has bookshop, or the saved token can’t reach it, so nothing was built.',
      warnings: []
    });
    await until(() => !run.hostingRunBusy());
    const stopped = store.getState().hostingRun!.outcome!;
    expect(run.heldGone(BINDING.id)).toEqual({
      bindingId: BINDING.id,
      mode: 'static',
      provider: 'netlify',
      report: stopped.report,
      deleted: false
    });
    open();
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'target' });
    expect(host.publishes).toHaveLength(1);
    // A list read for another target says nothing of it.
    expect(run.settleHeldGone(stopped.report, false, 'hb_ffffffffffffffffffffffff')).toBe(false);
    expect(run.heldGone(BINDING.id)).not.toBeNull();
    // Deleted: still held, and said so.
    expect(run.settleHeldGone(stopped.report, true, BINDING.id)).toBe(true);
    expect(run.heldGone(BINDING.id)).toMatchObject({ deleted: true });
    // Chosen again (made again under the same name, say): published to in one click.
    expect(run.releaseHeldGone(BINDING.id)).toBe(true);
    expect(run.heldGone(BINDING.id)).toBeNull();
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 2);
    host.settle!({ ok: false, code: 'not-found', message: 'Netlify no longer has bookshop.', warnings: [] });
    await until(() => !run.hostingRunBusy());
    // A list read since still has it: published to again in one click.
    const again = store.getState().hostingRun!.outcome!;
    expect(run.settleHeldGone(again.report, false, BINDING.id)).toBe(true);
    expect(run.heldGone(BINDING.id)).toBeNull();
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 3);
  });

  it('names the account and the site it publishes to (#2653)', async () => {
    // The account the site publishes with is neither the first connected nor the latest.
    host.accounts = [
      { id: 'hc_0e0e0e0e0e0e0e0e0e0e0e0e', name: 'Another client', method: 'token' },
      { id: BINDING.connectionId, name: 'Client Co', method: 'token' },
      { id: 'hc_0f0f0f0f0f0f0f0f0f0f0f0f', name: 'My own', method: 'token' }
    ];
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(store.getState().hostingRun).toMatchObject({ busy: true, host: 'Netlify (Client Co)', site: 'bookshop' });
    host.settle!({
      ok: true,
      receipt: { url: 'https://bookshop.netlify.app/', deployId: 'dep-1', revision: 1, publishedAt: '2026-12-01T10:00:00.000Z' },
      warnings: [],
      notes: [],
      firstPublish: false
    } as never);
    await until(() => !store.getState().hostingRun?.busy);
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'live', host: 'Netlify (Client Co)', siteName: 'bookshop' });
  });

  it('asks for a connected account in the dialog, publishing nothing, once the account the site publishes with is disconnected (#2653)', async () => {
    // Another account of the same host is still connected: it is never published with in this one's place.
    host.accounts = [{ id: 'hc_0f0f0f0f0f0f0f0f0f0f0f0f', name: 'My own', method: 'token' }];
    open();
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'target' });
    // None connected at all: the same.
    host.accounts = [];
    open();
    changes.publishChanges();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'target' });
    expect(host.publishes).toHaveLength(0);
  });

  it('is called off before the main process is asked, and then never asks it', async () => {
    open();
    host.holdEndpoints = true;
    changes.publishChanges();
    await until(() => host.releaseEndpoints !== null);
    run.cancelHostingRun();
    expect(store.getState().hostingRun?.stopping).toBe(true);
    host.releaseEndpoints!();
    await until(() => !run.hostingRunBusy());
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(host.publishes).toHaveLength(0);
    expect(host.cancels).toHaveLength(0);
  });

  it('is called off by its ID once asked, and says a failure with its message', async () => {
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    // The dialog going lets go of its own publish only: this one keeps going.
    run.releaseDialogRun();
    expect(run.hostingRunBusy()).toBe(true);
    run.cancelHostingRun();
    await until(() => host.cancels.length === 1);
    expect(host.cancels).toEqual([host.publishes[0].id]);
    host.settle!({ ok: false, code: 'cancelled', message: 'Publishing was canceled.', warnings: [] });
    await until(() => !run.hostingRunBusy());
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'cancelled', message: 'Publishing was canceled.' });

    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 2);
    host.settle!({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [], details: 'HTTP 500' });
    await until(() => !run.hostingRunBusy());
    expect(store.getState().hostingRun?.outcome).toMatchObject({
      kind: 'failed',
      code: 'failed',
      message: 'Netlify refused the upload.',
      details: 'HTTP 500'
    });
    // Open details: the dialog opens at that failure, kept for it.
    const outcome = store.getState().hostingRun!.outcome!;
    run.keepOutcome('w1', outcome);
    changes.openPublishDialog('outcome');
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'outcome' });
    expect(run.keptOutcome('w1')).toBe(outcome);
    expect(run.keptOutcome('w2')).toBeNull();
    // A refused token is kept with the host and the way it was refused for, for the dialog to show it so.
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 3);
    host.settle!({ ok: false, code: 'auth-rejected', message: 'Netlify refused the token.', warnings: [] });
    await until(() => !run.hostingRunBusy());
    const refused = store.getState().hostingRun!.outcome!;
    expect(refused).toMatchObject({ kind: 'failed', code: 'auth-rejected', mode: 'static' });
    run.keepOutcome('w1', refused, 'netlify');
    expect(run.keptRefusal('w1')).toEqual({ provider: 'netlify', mode: 'static', report: refused.report });
    run.keepOutcome('w1', outcome, 'netlify');
    expect(run.keptRefusal('w1')).toBeNull();
  });

  it('publishes to the host the project is bound to though a Git repository was published to last', async () => {
    open(clean, {
      publishStatus: {
        state: 'live',
        by: 'git',
        host: 'Git',
        site: 'github.com/a/b',
        address: 'https://github.com/a/b.git',
        branch: 'main',
        hostTarget: { bindingId: BINDING.id, host: 'Netlify', site: 'bookshop.netlify.app', provider: 'netlify', state: 'changes' }
      }
    });
    expect(changes.publishesInOneClick(store.getState())).toBe(true);
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0].bindingId).toBe(BINDING.id);
  });

  it('builds only the revision its checks ran on, checked last once every read has landed', async () => {
    open();
    host.holdEndpoints = true;
    changes.publishChanges();
    await until(() => host.releaseEndpoints !== null);
    // A change saved while the endpoints were read, with things worth checking in it (#2898): the checks run on it, it
    // goes out, and it is the revision asked for.
    const business = createStarterState('business', 'Studio', false);
    business.site = { ...business.site, baseUrl: clean.site.baseUrl };
    store.setState({ snapshot: { ...store.getState().snapshot!, state: business, revision: 2 } });
    expect(readiness.publishStopsNow(store.getState()).map((stop) => stop.kind)).toContain('review');
    host.releaseEndpoints!();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0].checked).toBe(2);
    expect(store.getState().modal).toBeNull();
    host.settle!({ ok: false, code: 'failed', message: 'done', warnings: [] });
    await until(() => !run.hostingRunBusy());
    // A blocker that came while they were read (the AI set to work) stops it there: nothing is sent.
    open();
    host.releaseEndpoints = null;
    changes.publishChanges();
    await until(() => host.releaseEndpoints !== null);
    store.setState({ snapshot: { ...store.getState().snapshot!, state: business, revision: 3, aiBusy: true } });
    host.releaseEndpoints!();
    await until(() => store.getState().modal !== null);
    expect(store.getState().modal).toMatchObject({ kind: 'export', focus: 'ai' });
    expect(host.publishes).toHaveLength(1);
    host.holdEndpoints = false;
    open();
    store.setState({ snapshot: { ...store.getState().snapshot!, revision: 7 } });
    changes.publishChanges();
    await until(() => host.publishes.length === 2);
    expect(host.publishes[1].checked).toBe(7);
  });

  it('opens the dialog at the Public URL when there is none, or it isn’t the site’s address, and never changes it (#2641)', async () => {
    const withUrl = (baseUrl?: string) => ({ ...clean, site: { ...clean.site, baseUrl } });
    const stopsAt = async (state: ProjectState, extra: Record<string, unknown> = {}) => {
      open(state, extra);
      changes.publishChanges();
      await until(() => store.getState().modal !== null);
      expect(store.getState().modal).toEqual({ kind: 'export', focus: 'public-url' });
      expect(store.getState().hostingRun).toBeNull();
      expect(store.getState().snapshot.state.site.baseUrl).toBe(state.site.baseUrl);
    };
    // None, or a placeholder: the dialog sets it to the site's address and says so, or asks for it.
    await stopsAt(withUrl(undefined));
    await stopsAt(withUrl('https://example.com'));
    // Nothing to read for one that isn't set.
    expect(host.productionReads).toEqual([]);
    // Another address than the one the site is served at, not kept on purpose: said in the dialog first.
    await stopsAt(withUrl('https://old.bookshop.org'));
    expect(host.productionReads).toEqual([BINDING.id]);
    expect(host.publishes).toHaveLength(0);
    // Kept on purpose for this address: it publishes, with that Public URL.
    open(withUrl('https://old.bookshop.org'), {});
    store.setState({ keptPublicUrl: { url: 'https://old.bookshop.org', live: 'https://bookshop.netlify.app' } });
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0].publicUrl).toBe('https://old.bookshop.org');
    host.settle!({ ok: false, code: 'failed', message: 'done', warnings: [] });
    await until(() => !run.hostingRunBusy());
    // The host couldn't say: a Public URL already set goes as it is, as it does from the dialog.
    host.production = { ok: false, code: 'failed', message: 'The host took too long.' };
    open(withUrl('https://old.bookshop.org'));
    changes.publishChanges();
    await until(() => host.publishes.length === 2);
    expect(host.publishes[1].publicUrl).toBe('https://old.bookshop.org');
    expect(store.getState().modal).toBeNull();
  });

  it('builds with the Public URL its checks saw (#2641)', async () => {
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0].publicUrl).toBe('https://bookshop.netlify.app');
  });

  it('says it was called off when Cancel publish came while the target was read, whatever the read found', async () => {
    open();
    host.holdBinding = true;
    host.binding = null;
    changes.publishChanges();
    await until(() => host.releaseBinding !== null);
    run.cancelHostingRun();
    host.releaseBinding!();
    await until(() => !run.hostingRunBusy());
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(store.getState().modal).toBeNull();
  });

  it('shows a change that couldn’t be saved, even when the popover was put away', async () => {
    open();
    unsaved.problems = ['The page title is too long.'];
    changes.publishChanges();
    store.setState({ publishOpen: false });
    await until(() => !run.hostingRunBusy());
    await until(() => store.getState().publishOpen === 'quiet');
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'failed', code: 'not-started' });
    expect(host.publishes).toHaveLength(0);
  });

  it('opens a read-only project’s dialog at why, and does nothing over another dialog', () => {
    // As main sends a read-only project: no publishing status.
    open(clean, { readOnly: { reason: 'Another window has this project open.', canUnlock: false }, publishStatus: undefined });
    changes.publishChanges();
    expect(store.getState().modal).toEqual({ kind: 'export', focus: 'read-only' });
    for (const modal of [{ kind: 'settings' }, { kind: 'health' }, { kind: 'export', tab: 'files' }]) {
      open();
      store.setState({ modal });
      changes.publishChanges();
      expect(store.getState().modal).toEqual(modal);
    }
    expect(store.getState().hostingRun).toBeNull();
  });

  it('lets go of a publish still being checked for a project closed since, so the next project’s publishes', async () => {
    open();
    host.holdBinding = true;
    changes.publishChanges();
    await until(() => host.releaseBinding !== null);
    const stale = host.releaseBinding!;
    host.holdBinding = false;
    open(clean, { workspaceKey: 'w2' });
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    stale();
    await tick();
    expect(host.publishes).toHaveLength(1);
    expect(store.getState().hostingRun?.opening).toBe('w2');
  });

  it('reviews nothing of the whole site’s pages while Coming soon is on, but still its contact details', () => {
    const business = createStarterState('business', 'Studio', false);
    for (const visibility of ['coming-soon', 'maintenance']) {
      const r = readiness.websiteReadiness({ ...business, site: { ...business.site, visibility } } as ProjectState, '2026-12-01');
      expect(r.held).toBe(visibility);
      const facts = readiness.contentFacts(
        {
          ...r,
          formNotes: [{ message: 'x' }],
          searchNote: { message: 'y' },
          noticeNotes: [{ message: 'z' }],
          sourceSyncs: [{ collectionId: 'catalog' }]
        },
        []
      );
      expect(facts).toMatchObject({ forms: 0, search: false, notices: 0, sourceSyncs: 0, draftsStopWebsite: false });
      expect(facts.samples).toBe(r.samples.length);
    }
    // Public: every item counts.
    const r = readiness.websiteReadiness(business, '2026-12-01');
    expect(
      readiness.contentFacts(
        { ...r, formNotes: [{ message: 'x' }], sourceSyncs: [{ collectionId: 'catalog' }, { collectionId: 'team' }] },
        []
      )
    ).toMatchObject({ forms: 1, sourceSyncs: 2 });
  });

  it('says nothing of a publish for a project closed while it ran', async () => {
    open();
    changes.publishChanges();
    await until(() => host.publishes.length === 1);
    store.setState({ snapshot: { ...store.getState().snapshot!, workspaceKey: 'w2' } });
    host.settle!({ ok: false, code: 'closed', message: 'The project was closed before it was published.', warnings: [] });
    await until(() => !run.hostingRunBusy());
    expect(store.getState().hostingRun).toBeNull();
    expect(store.getState().publishOpen).toBe('focus');
  });
});

describe('Update live site from Content (#3068)', () => {
  type Toasted = { id: number; text: string; kind: string; action?: { label: string; run: () => void; opening?: string } };
  const toasts = () => store.getState().toasts as unknown as Toasted[];
  const offer = () => toasts().find((t) => t.action?.label === 'Publish changes');
  const status = (bindingId = BINDING.id) => ({
    state: 'changes',
    by: 'host',
    host: 'Netlify',
    site: 'bookshop.netlify.app',
    address: 'https://bookshop.netlify.app/',
    hostTarget: { bindingId, host: 'Netlify', site: 'bookshop.netlify.app', provider: 'netlify', state: 'changes' }
  });
  const fresh = (extra: Record<string, unknown> = {}) => {
    open(clean, extra);
    store.setState({ toasts: [], remote: { phase: 'idle', ended: null } });
  };

  it('names the bound site, and nothing without a host, in a read-only opening or for a live session’s guest', () => {
    fresh();
    expect(changes.boundSite(store.getState())).toBe('bookshop.netlify.app');
    expect(changes.liveUpdateTarget(store.getState())?.bindingId).toBe(BINDING.id);
    fresh({ publishStatus: { state: 'live', by: 'git', host: 'GitHub', site: 'me/site', address: 'https://github.com/me/site' } });
    expect(changes.boundSite(store.getState())).toBeNull();
    expect(changes.liveUpdateTarget(store.getState())).toBeNull();
    fresh({ readOnly: { reason: 'Another window has this project open.', canUnlock: false } });
    expect(changes.liveUpdateTarget(store.getState())).toBeNull();
    fresh({ workspaceKey: 'remote:j1' });
    store.setState({ remote: { phase: 'admitted', joinId: 'j1', role: 'collaborator' } });
    expect(changes.liveUpdateTarget(store.getState())).toBeNull();
  });

  it('offers Publish changes with a change to the website, publishing nothing until it is clicked, then publishes once', async () => {
    fresh();
    changes.sayWebsiteChange('Published: it is on the website once bookshop.netlify.app is updated.', 'w1');
    const t = offer();
    expect(t).toMatchObject({ text: 'Published: it is on the website once bookshop.netlify.app is updated.', action: { opening: 'w1' } });
    await tick();
    expect(host.publishes).toHaveLength(0);
    expect(store.getState().hostingRun).toBeNull();
    // It stays until it is used: no timer takes it down before it can be clicked.
    await new Promise((r) => setTimeout(r, 4100));
    expect(offer()?.id).toBe(t!.id);
    t!.action!.run();
    expect(store.getState().publishOpen).toBe('focus');
    await until(() => host.publishes.length === 1);
    expect(host.publishes[0]).toMatchObject({ bindingId: BINDING.id });
    // A later notice clicked while it runs: the publish under way started before that change and doesn't carry it, so
    // it says so, starts none, and the offer stays up for once it finishes.
    store.setState({ publishOpen: false });
    changes.sayWebsiteChange('Moved to drafts: it comes off the website once bookshop.netlify.app is updated.', 'w1');
    const later = offer()!;
    later.action!.run();
    expect(store.getState().publishOpen).toBe(false);
    expect(toasts().map((x) => x.text)).toContain(
      'A publish already under way doesn’t include this change. Publish again once it finishes.'
    );
    await tick();
    expect(host.publishes).toHaveLength(1);
    expect(offer()?.id).toBe(later.id);
  }, 10_000);

  it('keeps one offer at a time, and says a change plainly with no host to update', () => {
    fresh();
    changes.sayWebsiteChange('Published: one.', 'w1');
    changes.sayWebsiteChange('Published: two.', 'w1');
    expect(
      toasts()
        .filter((t) => t.action?.label === 'Publish changes')
        .map((t) => t.text)
    ).toEqual(['Published: two.']);
    fresh({ publishStatus: null });
    changes.sayWebsiteChange('Published: it is on the website from the next export.', 'w1');
    expect(toasts()).toEqual([expect.objectContaining({ text: 'Published: it is on the website from the next export.', kind: 'success' })]);
    expect(toasts()[0].action).toBeUndefined();
    fresh({ readOnly: { reason: 'Another window has this project open.', canUnlock: false } });
    changes.sayWebsiteChange('Published.', 'w1');
    expect(offer()).toBeUndefined();
  });

  it('says nothing in another project than the one the change was made in', () => {
    fresh();
    changes.sayWebsiteChange('Published.', 'w0');
    expect(toasts()).toEqual([]);
  });

  it('takes the offer down once the site is published, but not for the status from before the change', () => {
    const at = (state: string) =>
      store.setState({
        snapshot: { ...store.getState().snapshot, publishStatus: { ...status(), hostTarget: { ...status().hostTarget, state } } }
      });
    fresh();
    at('live');
    changes.sayWebsiteChange('Published.', 'w1');
    // Up to date when offered: main has not yet said the change is waiting.
    at('live');
    expect(offer()).toBeDefined();
    at('changes');
    expect(offer()).toBeDefined();
    at('live');
    expect(offer()).toBeUndefined();
  });

  it('takes the offer down, publishing nothing, once the project is bound elsewhere, read-only or another is open', async () => {
    for (const change of [
      { publishStatus: status('hb_another000000000000000000') },
      { readOnly: { reason: 'Another window has this project open.', canUnlock: false } },
      { workspaceKey: 'w2' }
    ]) {
      fresh();
      changes.sayWebsiteChange('Published.', 'w1');
      const t = offer()!;
      store.setState({ snapshot: { ...store.getState().snapshot, ...change } });
      expect(offer()).toBeUndefined();
      // Clicked all the same (a notice kept on screen a moment longer): it publishes nowhere.
      t.action!.run();
      await tick();
      expect(store.getState().hostingRun).toBeNull();
      expect(host.publishes).toHaveLength(0);
    }
    // Only to the site it was offered for.
    fresh({ publishStatus: status('hb_another000000000000000000') });
    changes.updateLiveSite(BINDING.id, 'w1');
    fresh();
    changes.updateLiveSite(BINDING.id, 'w2');
    expect(store.getState().hostingRun).toBeNull();
  });
});

describe('the toolbar’s main button (#2898)', () => {
  const target = (state: 'live' | 'changes' | 'never') => ({
    bindingId: BINDING.id,
    host: 'Netlify',
    site: 'bookshop.netlify.app',
    provider: 'netlify',
    state
  });
  let label: (status: unknown, running: boolean) => string;
  let worthText: (n: number) => string;
  let ago: (iso: string, now: Date) => string | null;
  beforeAll(async () => {
    ({
      publishButtonLabel: label,
      worthCheckingText: worthText,
      publishedAgo: ago
    } = await load('../../src/renderer/src/lib/publish-state'));
  });

  it('says a publish just made was a moment ago, then the time today, then the day, and nothing of a time it can’t read', () => {
    const now = new Date(2026, 11, 1, 15, 30);
    const at = (...parts: [number, number, number, number, number, number?]) => new Date(...parts).toISOString();
    expect(ago(at(2026, 11, 1, 15, 29, 1), now)).toBe('a moment ago');
    // A clock a little behind the host's: still a moment ago.
    expect(ago(at(2026, 11, 1, 15, 30, 59), now)).toBe('a moment ago');
    const time = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    expect(ago(at(2026, 11, 1, 15, 29, 0), now)).toBe(`today at ${time(new Date(2026, 11, 1, 15, 29))}`);
    expect(ago(at(2026, 11, 1, 9, 5), now)).toBe(`today at ${time(new Date(2026, 11, 1, 9, 5))}`);
    // The day in the computer's own order: "Nov 28" in one locale, "28 Nov" in another.
    const day = new Date(2026, 10, 28).toLocaleDateString([], { month: 'short', day: 'numeric' });
    expect(ago(at(2026, 10, 28, 9, 5), now)).toBe(`on ${day} at ${time(new Date(2026, 10, 28, 9, 5))}`);
    expect(ago('not a time', now)).toBeNull();
  });

  it('counts what is worth checking by kind, in the singular for one', () => {
    expect(worthText(1)).toBe('1 thing worth checking');
    expect(worthText(3)).toBe('3 things worth checking');
  });

  it.each([
    ['no host', null, false, 'Publish'],
    ['a Git repository alone', { state: 'live', by: 'git' }, false, 'Publish'],
    ['no host, a publish running', null, true, 'Publishing…'],
    ['a host with changes', { state: 'changes', by: 'host', hostTarget: target('changes') }, false, 'Publish changes'],
    ['a host never published to', { state: 'never', by: 'host', hostTarget: target('never') }, false, 'Publish'],
    // Nothing to send: no button, the state beside it is the control.
    ['a host with nothing to send', { state: 'live', by: 'host', hostTarget: target('live') }, false, null],
    // The host's own state, whatever a Git repository published to since says (both ways).
    ['a host with changes, Git live since', { state: 'live', by: 'git', hostTarget: target('changes') }, false, 'Publish changes'],
    ['a host up to date, Git published since with changes', { state: 'changes', by: 'git', hostTarget: target('live') }, false, null],
    ['a host up to date, a publish running', { state: 'live', by: 'host', hostTarget: target('live') }, true, 'Publishing…'],
    ['a host with changes, a publish running', { state: 'changes', by: 'host', hostTarget: target('changes') }, true, 'Publishing…']
  ])('says what it does next for %s', (_, status, running, expected) => {
    expect(label(status, running)).toBe(expected);
  });
});

describe('Restart app and check again (#3340)', () => {
  const APP: HostingBinding = {
    ...BINDING,
    provider: 'web-server',
    kind: 'app',
    siteId: 'apps/books',
    siteName: 'apps/books',
    mode: 'full'
  } as HostingBinding;
  const receipt = {
    url: 'https://books.example/',
    deployId: 'ws_0123456789abcdef',
    revision: 4,
    publishedAt: '2026-12-04T10:00:00.000Z',
    kind: 'app',
    mode: 'full',
    forms: {}
  };
  const restart = () =>
    run.startHostingRun({
      source: 'dialog',
      opening: 'w1',
      mode: 'full',
      host: 'Your web server',
      target: async () => APP,
      ready: async () => true,
      published: () => undefined,
      restart: true
    });

  it('restarts the app the last publish went to in place of publishing, and shows what its check found as a publish’s outcome', async () => {
    // The site was set to go out the other way since: the app on the server is restarted all the same.
    open();
    const ended = restart();
    await until(() => host.restarts.length === 1);
    expect(host.restarts[0]).toEqual({ bindingId: APP.id, id: store.getState().hostingRun!.id });
    expect(host.publishes).toEqual([]);
    // Said as a restart from the start: nothing of the website is prepared.
    expect(store.getState().hostingRun).toMatchObject({ busy: true, progress: { stage: 'restart' } });
    const still =
      'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.';
    const failed = {
      ...receipt,
      smoke: {
        status: 'failed',
        checks: [{ kind: 'release', result: 'failed', path: '/', answer: 'the previous version' }],
        asks: { mount: '', page: '/' }
      }
    };
    host.settle!({
      ok: false,
      code: 'smoke-failed',
      message: still,
      receipt: failed,
      receiptSaved: true,
      firstPublish: false,
      formTests: [],
      warnings: [],
      notes: []
    } as never);
    expect(await ended).toMatchObject({ kind: 'done' });
    expect(store.getState().hostingRun?.outcome).toMatchObject({
      kind: 'live',
      unverified: still,
      receipt: failed,
      bindingId: APP.id,
      firstPublish: false
    });

    // Again, once it restarts: live, as a publish that passed its check.
    open();
    const again = restart();
    await until(() => host.restarts.length === 2);
    const passed = { ...receipt, smoke: { status: 'passed', checks: [{ kind: 'release', result: 'passed', path: '/' }] } };
    host.settle!({ ok: true, receipt: passed, receiptSaved: true, firstPublish: false, formTests: [], warnings: [], notes: [] } as never);
    await again;
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'live', receipt: passed });
    expect(store.getState().hostingRun?.outcome).not.toHaveProperty('unverified');
  });

  it('restarts though a change can’t be saved, as it sends nothing of the project', async () => {
    open();
    unsaved.problems = ['The heading couldn’t be saved.'];
    const ended = restart();
    await until(() => host.restarts.length === 1);
    host.settle!({
      ok: true,
      receipt: { ...receipt, smoke: { status: 'passed', checks: [] } },
      receiptSaved: true,
      firstPublish: false,
      formTests: [],
      warnings: [],
      notes: []
    } as never);
    expect(await ended).toMatchObject({ kind: 'done' });
  });

  it('asks about a changed server identity as a restart, which is what goes on once it is trusted', async () => {
    open();
    const ended = restart();
    await until(() => host.restarts.length === 1);
    host.settle!({
      ok: false,
      code: 'untrusted-server',
      message: 'The server’s identity has changed.',
      identity: { kind: 'host-key', fingerprint: 'SHA256:abc', changed: true },
      warnings: []
    } as never);
    await ended;
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'trust', restart: {}, bindingId: APP.id });
    // A first publish's steps go along with it, to show once the app answers.
    const first = run.startHostingRun({
      source: 'dialog',
      opening: 'w1',
      mode: 'full',
      host: 'Your web server',
      target: async () => APP,
      ready: async () => true,
      published: () => undefined,
      restart: true,
      firstPublish: { formTests: [{ page: '/join/', form: 'signup' }] }
    });
    await until(() => host.restarts.length === 2);
    host.settle!({
      ok: false,
      code: 'untrusted-server',
      message: 'The server’s identity has changed.',
      identity: { kind: 'host-key', fingerprint: 'SHA256:abc', changed: true },
      warnings: []
    } as never);
    await first;
    expect(store.getState().hostingRun?.outcome).toMatchObject({
      kind: 'trust',
      restart: { firstPublish: { formTests: [{ page: '/join/', form: 'signup' }] } }
    });
  });

  it('shows the first publish’s steps and its forms to test once the app answers as it', async () => {
    open();
    const ended = run.startHostingRun({
      source: 'dialog',
      opening: 'w1',
      mode: 'full',
      host: 'Your web server',
      target: async () => APP,
      ready: async () => true,
      published: () => undefined,
      restart: true,
      firstPublish: { formTests: [{ page: '/contact/', form: 'contact' }] }
    });
    await until(() => host.restarts.length === 1);
    host.settle!({
      ok: true,
      receipt: { ...receipt, smoke: { status: 'passed', checks: [] } },
      receiptSaved: true,
      firstPublish: false,
      formTests: [],
      warnings: [],
      notes: []
    } as never);
    await ended;
    expect(store.getState().hostingRun?.outcome).toMatchObject({
      kind: 'live',
      firstPublish: true,
      formTests: [{ page: '/contact/', form: 'contact' }]
    });
  });

  it('is called off by its ID until the app is asked to restart, as a publish is', async () => {
    open();
    const ended = restart();
    await until(() => host.restarts.length === 1);
    run.cancelHostingRun();
    await until(() => host.cancels.length === 1);
    expect(host.cancels).toEqual([(host.restarts[0] as { id: string }).id]);
    host.settle!({ ok: false, code: 'cancelled', message: 'Publishing was canceled.', warnings: [] });
    await ended;
    expect(store.getState().hostingRun?.outcome).toMatchObject({ kind: 'cancelled' });
  });
});
