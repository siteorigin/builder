/**
 * The one sync of an external source under way (#3064), whoever asked for it: the note, the collection's menu, or the
 * Sync now on the toast a saved source leaves. It holds the store's `sourceSyncing` until it ends, runs one at a time,
 * says what it changed only in the project it was asked in, and the toast's action syncs only the settings saved.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceSyncResult } from '@shared/api';
import type { SourceDoc } from '@shared/types';

const calls: Array<{ sourceId: string; opening: string }> = [];
let settle: ((r: SourceSyncResult) => void) | null = null;

vi.stubGlobal('window', {
  builder: {
    platform: 'darwin',
    on: () => () => undefined,
    project: {
      saveLocalState: async () => undefined,
      syncSource: (sourceId: string, opening: string) =>
        new Promise<SourceSyncResult>((resolve) => {
          calls.push({ sourceId, opening });
          settle = resolve;
        })
    }
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});

type Store = typeof import('../../src/renderer/src/store');
type Sync = typeof import('../../src/renderer/src/lib/source-sync');
let store: Store;
let sync: Sync;
beforeAll(async () => {
  store = await import('../../src/renderer/src/store');
  sync = await import('../../src/renderer/src/lib/source-sync');
});

const SOURCE: SourceDoc = { schemaVersion: 1, id: 'team', name: 'Team API', adapter: 'rest', collectionId: 'team', config: { url: 'https://api.example/team' } } as unknown as SourceDoc;
const ok: SourceSyncResult = { ok: true, revision: 3, created: 2, updated: 0, unchanged: 1, unpublished: 1, removed: 0, kept: 0, images: 0 };

const open = (workspaceKey: string, source: SourceDoc | null = SOURCE) =>
  store.setState({ snapshot: { workspaceKey, revision: 2, state: { sources: source ? { [source.id]: source } : {} } } as never });
const said = () => store.getState().toasts.map((t) => t.text);

beforeEach(() => {
  calls.length = 0;
  settle = null;
  store.setState({ toasts: [], sourceSyncing: null });
  open('a');
});

describe('syncing a source now', () => {
  it('holds the sync until it ends, runs one at a time, and says what it changed', async () => {
    const run = sync.syncSourceNow('team', 'team', 'Team API');
    expect(store.getState().sourceSyncing).toEqual({ opening: 'a', collectionId: 'team', sourceId: 'team' });
    // Another asked for meanwhile, from anywhere, is not started.
    await sync.syncSourceNow('team', 'team', 'Team API');
    expect(calls).toEqual([{ sourceId: 'team', opening: 'a' }]);
    settle!(ok);
    await run;
    expect(store.getState().sourceSyncing).toBeNull();
    expect(said()).toEqual(['Synced “Team API”: 2 added, 1 made a draft; 1 unchanged.']);
  });

  it('says nothing into a project opened since, and clears no sync that is not its own', async () => {
    const run = sync.syncSourceNow('team', 'team', 'Team API');
    open('b');
    const later = { opening: 'b', collectionId: 'team', sourceId: 'team' };
    store.setState({ sourceSyncing: later });
    settle!(ok);
    await run;
    expect(store.getState().sourceSyncing).toBe(later);
    expect(said()).toEqual([]);
  });
});

describe('the Sync now a saved source’s toast offers', () => {
  it('syncs the source saved, in the project it was saved in', async () => {
    const action = sync.syncSavedAction(SOURCE, 'a')!;
    expect(action).toMatchObject({ label: 'Sync now', opening: 'a' });
    action.run();
    expect(calls).toEqual([{ sourceId: 'team', opening: 'a' }]);
    settle!(ok);
    await vi.waitFor(() => expect(store.getState().sourceSyncing).toBeNull());
  });

  it('syncs nothing once the source is gone, changed, or another project is open', () => {
    const action = sync.syncSavedAction(SOURCE, 'a')!;
    open('a', null);
    action.run();
    open('a', { ...SOURCE, config: { url: 'https://api.example/people' } } as SourceDoc);
    action.run();
    open('b');
    action.run();
    expect(calls).toEqual([]);
    expect(store.getState().sourceSyncing).toBeNull();
  });
});
