/**
 * A picture chosen in an image field keeps the description written for the one it replaced, and the Inspector asks
 * whether it still fits (#6482). The question is kept with the project's workspace by field, picture and words, so an
 * unanswered one is asked again after the project reopens or the app restarts, until the words are checked or changed.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { LocalWorkspaceState, ProjectSnapshot } from '@shared/api';
import type { AssetRecord, ImageValue, ProjectState } from '@shared/types';
import { CARRIED_ALT_LIMIT, isCarried, readCarriedAlts, withCarried, type CarriedAlt } from '../../src/renderer/src/lib/carried-alts';

interface AppModule {
  openSnapshot(snap: ProjectSnapshot): void;
}
interface StoreModule {
  getState(): { carriedAlts: CarriedAlt[] };
  markCarriedAlt(field: string, value: ImageValue, on: boolean, workspaceKey: string | undefined): void;
}
const APP_PATH = '../../src/renderer/src/App';
const STORE_PATH = '../../src/renderer/src/store';
let app: AppModule;
let store: StoreModule;
const saveLocalState = vi.fn(async (_state: LocalWorkspaceState, _key: string) => undefined);

const FIELD = 'page:home:n_hero:image';
const OLD_WORDS = 'A laminated bun torn open between slices of sourdough';

function project(): ProjectState {
  const state = createStarterState('business', 'Carried', false);
  for (const id of ['bun', 'landscape'])
    state.assets.assets[id] = {
      id,
      name: id,
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: new Date(Date.UTC(2026, 0, 1)).toISOString()
    } as AssetRecord;
  return state;
}

const open = (workspaceKey: string, localState: LocalWorkspaceState, extra: Partial<ProjectSnapshot> = {}) =>
  app.openSnapshot({
    state: project(),
    workspaceKey,
    revision: 1,
    localState,
    runtime: { status: 'stopped' },
    ...extra
  } as unknown as ProjectSnapshot);

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    builder: {
      platform: 'test',
      ai: {
        conversations: async () => ({ active: null, list: [] }),
        readConversation: async () => null,
        openConversation: () => undefined,
        newConversation: async () => null
      },
      project: { saveLocalState }
    },
    addEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined })
  };
  store = (await import(/* @vite-ignore */ STORE_PATH)) as StoreModule;
  app = (await import(/* @vite-ignore */ APP_PATH)) as AppModule;
});

describe('an unchecked kept description outlives the opening (#6482)', () => {
  it('is saved with the workspace when marked, and asked again when the project opens anew', () => {
    open('w1', {});
    saveLocalState.mockClear();
    store.markCarriedAlt(FIELD, { assetId: 'landscape', alt: OLD_WORDS }, true, 'w1');
    const saved = saveLocalState.mock.calls.at(-1);
    expect(saved).toEqual([{ carriedAlts: [{ field: FIELD, assetId: 'landscape', alt: OLD_WORDS }] }, 'w1']);
    // Quit and reopen: a new opening, with only what was saved.
    open('w2', {});
    expect(store.getState().carriedAlts).toEqual([]);
    open('w3', saved![0]);
    expect(isCarried(store.getState().carriedAlts, FIELD, { assetId: 'landscape', alt: OLD_WORDS })).toBe(true);
    // Undone, the restored picture asks nothing; another field with the same picture and words asks nothing either.
    expect(isCarried(store.getState().carriedAlts, FIELD, { assetId: 'bun', alt: OLD_WORDS })).toBe(false);
    expect(isCarried(store.getState().carriedAlts, 'page:home:n_other:image', { assetId: 'landscape', alt: OLD_WORDS })).toBe(false);
  });

  it('is let go when checked, and the next opening asks nothing', () => {
    open('w4', { carriedAlts: [{ field: FIELD, assetId: 'landscape', alt: OLD_WORDS }] });
    saveLocalState.mockClear();
    store.markCarriedAlt(FIELD, { assetId: 'landscape', alt: OLD_WORDS }, false, 'w4');
    expect(saveLocalState.mock.calls.at(-1)).toEqual([{ carriedAlts: [] }, 'w4']);
    open('w5', saveLocalState.mock.calls.at(-1)![0]);
    expect(store.getState().carriedAlts).toEqual([]);
  });

  it('never marks another opening, and never saves a guest’s or a read-only opening’s marks', () => {
    open('w6', {});
    saveLocalState.mockClear();
    // An import begun in the last opening that finishes in this one.
    store.markCarriedAlt(FIELD, { assetId: 'landscape', alt: OLD_WORDS }, true, 'w5');
    expect(store.getState().carriedAlts).toEqual([]);
    open('remote:abc', {});
    store.markCarriedAlt(FIELD, { assetId: 'landscape', alt: OLD_WORDS }, true, 'remote:abc');
    expect(store.getState().carriedAlts).toHaveLength(1);
    open('w7', {}, { readOnly: { themeMissing: 'x' } } as unknown as Partial<ProjectSnapshot>);
    store.markCarriedAlt(FIELD, { assetId: 'landscape', alt: OLD_WORDS }, true, 'w7');
    expect(store.getState().carriedAlts).toHaveLength(1);
    expect(saveLocalState).not.toHaveBeenCalled();
  });
});

describe('carried-alts', () => {
  const landscape: ImageValue = { assetId: 'landscape', alt: OLD_WORDS };

  it('keeps an earlier replacement’s mark in the same field, for an Undo back to it', () => {
    let list = withCarried([], FIELD, { assetId: 'bun', alt: OLD_WORDS }, true);
    list = withCarried(list, FIELD, landscape, true);
    expect(isCarried(list, FIELD, { assetId: 'bun', alt: OLD_WORDS })).toBe(true);
    // Checking the later picture leaves the earlier one's question.
    list = withCarried(list, FIELD, landscape, false);
    expect(isCarried(list, FIELD, landscape)).toBe(false);
    expect(isCarried(list, FIELD, { assetId: 'bun', alt: OLD_WORDS })).toBe(true);
  });

  it('stops matching once the words change, and holds no picture with none', () => {
    const list = withCarried([], FIELD, landscape, true);
    expect(isCarried(list, FIELD, { ...landscape, alt: 'A green valley' })).toBe(false);
    expect(withCarried(list, FIELD, { assetId: null, alt: OLD_WORDS }, true)).toEqual(list);
    expect(isCarried(list, FIELD, null)).toBe(false);
  });

  it('keeps the newest marks, up to its limit', () => {
    let list: CarriedAlt[] = [];
    for (let i = 0; i <= CARRIED_ALT_LIMIT; i++) list = withCarried(list, `f${i}`, landscape, true);
    expect(list).toHaveLength(CARRIED_ALT_LIMIT);
    expect(list[0].field).toBe('f1');
    expect(list.at(-1)!.field).toBe(`f${CARRIED_ALT_LIMIT}`);
  });

  it('reads only well-formed marks of pictures Assets still has, at a field', () => {
    const saved = [
      { field: FIELD, assetId: 'landscape', alt: OLD_WORDS },
      { field: FIELD, assetId: 'gone', alt: OLD_WORDS },
      { field: '', assetId: 'landscape', alt: OLD_WORDS },
      { field: FIELD, assetId: 'bun', alt: 3 },
      'junk',
      null
    ];
    expect(readCarriedAlts(project(), saved)).toEqual([{ field: FIELD, assetId: 'landscape', alt: OLD_WORDS }]);
    expect(readCarriedAlts(project(), { not: 'a list' })).toEqual([]);
  });
});
