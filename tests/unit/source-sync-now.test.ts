/**
 * The one sync of an external source under way (#3064), whoever asked for it: the note, the collection's menu, or the
 * Sync now on the toast a saved source leaves. It holds the store's `sourceSyncing` until it ends, runs one at a time
 * in a project, says what it changed only in the project it was asked in, and the toast's action syncs only the
 * settings saved.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Result =
  | {
      ok: true;
      revision: number;
      created: number;
      updated: number;
      unchanged: number;
      unpublished: number;
      removed: number;
      kept: number;
      images: number;
      cooldownUntil?: number;
    }
  | { ok: false; message: string; code?: string; cooldownUntil?: number };
type Source = {
  schemaVersion: number;
  id: string;
  name: string;
  adapter: string;
  collectionId: string;
  config: Record<string, unknown>;
  mapping?: Record<string, unknown>;
};
type Slot = { opening: string; collectionId: string; sourceId: string } | null;
type Action = { label: string; opening?: string; run: () => void };

const calls: Array<{ sourceId: string; opening: string }> = [];
const settles: Array<(r: Result) => void> = [];

vi.stubGlobal('window', {
  builder: {
    platform: 'darwin',
    on: () => () => undefined,
    project: {
      saveLocalState: async () => undefined,
      syncSource: (sourceId: string, opening: string) =>
        new Promise<Result>((resolve) => {
          calls.push({ sourceId, opening });
          settles.push(resolve);
        })
    }
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
let store: {
  getState: () => {
    sourceSyncing: Slot;
    toasts: Array<{ text: string; kind?: string }>;
    sourceSyncCooldowns: Record<string, { opening: string; until: number }>;
  };
  setState: (s: object) => void;
};
let sync: {
  syncSourceNow: (collectionId: string, sourceId: string, name: string) => Promise<void>;
  syncSavedAction: (saved: Source, opening: string) => Action;
};
beforeAll(async () => {
  store = await load('../../src/renderer/src/store');
  sync = await load('../../src/renderer/src/lib/source-sync');
});

const SOURCE: Source = {
  schemaVersion: 1,
  id: 'team-api',
  name: 'Team API',
  adapter: 'rest',
  collectionId: 'team',
  config: { url: 'https://api.example/team' },
  mapping: { title: 'name' }
};
const ok: Result = { ok: true, revision: 3, created: 2, updated: 0, unchanged: 1, unpublished: 3, removed: 0, kept: 0, images: 0 };

const open = (workspaceKey: string, sources: Source[] = [SOURCE], readOnly = false) =>
  store.setState({
    snapshot: { workspaceKey, revision: 2, readOnly, state: { sources: Object.fromEntries(sources.map((s) => [s.id, s])) } }
  });
const said = () => store.getState().toasts.map((t) => t.text);

beforeEach(() => {
  calls.length = 0;
  settles.length = 0;
  store.setState({ toasts: [], sourceSyncing: null, sourceSyncCooldowns: {} });
  open('a');
});

describe('syncing a source now', () => {
  it('takes down the failure toast of an earlier sync once the source syncs again (#3149)', async () => {
    const first = sync.syncSourceNow('team', 'team-api', 'Team API');
    settles[0]({ ok: false, message: 'HTTP 503' });
    await first;
    expect(said()).toEqual(['HTTP 503']);
    const again = sync.syncSourceNow('team', 'team-api', 'Team API');
    expect(said()).toEqual([]);
    settles[1](ok);
    await again;
    expect(said()).toHaveLength(1);
    expect(said()).not.toContain('HTTP 503');
  });

  it('holds the sync until it ends, runs one at a time in a project, and says what it changed', async () => {
    const run = sync.syncSourceNow('team', 'team-api', 'Team API');
    expect(store.getState().sourceSyncing).toEqual({ opening: 'a', collectionId: 'team', sourceId: 'team-api' });
    // Another asked for meanwhile, of this source or another, from anywhere, is not started.
    await sync.syncSourceNow('team', 'team-api', 'Team API');
    await sync.syncSourceNow('events', 'events-api', 'Events API');
    expect(calls).toEqual([{ sourceId: 'team-api', opening: 'a' }]);
    settles[0](ok);
    await run;
    expect(store.getState().sourceSyncing).toBeNull();
    expect(said()).toEqual(['Synced “Team API”: 2 added, 3 made drafts; 1 unchanged.']);
  });

  it('says nothing into a project opened since, holds that project back from nothing, and clears no sync not its own', async () => {
    const run = sync.syncSourceNow('team', 'team-api', 'Team API');
    open('b');
    // The other project's sync, still ending, is no reason to refuse this one's.
    const later = sync.syncSourceNow('team', 'team-api', 'Team API');
    expect(calls).toEqual([
      { sourceId: 'team-api', opening: 'a' },
      { sourceId: 'team-api', opening: 'b' }
    ]);
    settles[0](ok);
    await run;
    expect(store.getState().sourceSyncing).toEqual({ opening: 'b', collectionId: 'team', sourceId: 'team-api' });
    expect(said()).toEqual([]);
    settles[1]({ ok: false, message: 'The source could not be reached.' });
    await later;
    expect(store.getState().sourceSyncing).toBeNull();
    expect(said()).toEqual(['The source could not be reached.']);
  });
});

describe('a sync asked again within its cooldown (#4558)', () => {
  it('keeps when the source may sync again, and says so instead of asking it until then', async () => {
    const until = Date.now() + 30_000;
    const run = sync.syncSourceNow('team', 'team-api', 'Team API');
    settles[0]({ ...ok, cooldownUntil: until });
    await run;
    expect(store.getState().sourceSyncCooldowns).toEqual({ 'team-api': { opening: 'a', until } });
    await sync.syncSourceNow('team', 'team-api', 'Team API');
    expect(calls).toHaveLength(1);
    expect(said()[1]).toMatch(/^“Team API” was synced moments ago\. Sync it again in (2\d|30) seconds\.$/);
    // Another source, or this one in another project, is not held back.
    void sync.syncSourceNow('events', 'events-api', 'Events API');
    expect(calls).toHaveLength(2);
  });

  it('takes the main process’s cooldown refusal as a notice, never as a failure', async () => {
    const first = sync.syncSourceNow('team', 'team-api', 'Team API');
    settles[0]({ ok: false, message: 'HTTP 503', cooldownUntil: Date.now() - 1 });
    await first;
    const again = sync.syncSourceNow('team', 'team-api', 'Team API');
    const until = Date.now() + 10_000;
    settles[1]({
      ok: false,
      code: 'cooldown',
      message: '“Team API” was synced moments ago. Sync it again in 10 seconds.',
      cooldownUntil: until
    });
    await again;
    expect(store.getState().toasts.map((t) => [t.text, t.kind])).toEqual([
      ['“Team API” was synced moments ago. Sync it again in 10 seconds.', 'info']
    ]);
    expect(store.getState().sourceSyncCooldowns['team-api']).toEqual({ opening: 'a', until });
  });
});

describe('the Sync now a saved source’s toast offers', () => {
  it('syncs the source saved into its collection, in the project it was saved in', async () => {
    const action = sync.syncSavedAction(SOURCE, 'a');
    expect(action).toMatchObject({ label: 'Sync now', opening: 'a' });
    action.run();
    expect(calls).toEqual([{ sourceId: 'team-api', opening: 'a' }]);
    expect(store.getState().sourceSyncing).toEqual({ opening: 'a', collectionId: 'team', sourceId: 'team-api' });
    settles[0](ok);
    await vi.waitFor(() => expect(store.getState().sourceSyncing).toBeNull());
  });

  it('syncs nothing once the source is gone or changed, the project is read-only, or another project is open', () => {
    const action = sync.syncSavedAction(SOURCE, 'a');
    open('a', []);
    action.run();
    // The same address, read another way: not the settings saved.
    open('a', [{ ...SOURCE, mapping: { title: 'title' } }]);
    action.run();
    open('a', [SOURCE], true);
    action.run();
    open('b');
    action.run();
    expect(calls).toEqual([]);
    expect(store.getState().sourceSyncing).toBeNull();
  });

  it('says why it waits while another collection syncs', () => {
    void sync.syncSourceNow('events', 'events-api', 'Events API');
    sync.syncSavedAction(SOURCE, 'a').run();
    expect(calls).toEqual([{ sourceId: 'events-api', opening: 'a' }]);
    expect(said()).toEqual(['Another collection is syncing: sync “Team API” from its note once that is done.']);
  });
});
