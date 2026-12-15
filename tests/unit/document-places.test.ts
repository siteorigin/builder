// Issue #2260: a document linked from collection entries is counted as linked, so Assets lists each of those places
// under "Linked from" too, and each entry's row opens that entry.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import type { AssetRecord, EntryDoc, ProjectState } from '@shared/types';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
const opened: unknown[][] = [];
vi.mock('../../src/renderer/src/lib/actions', async (original) => ({
  ...(await original<object>()),
  openPost: async (...args: unknown[]) => (opened.push(args), true)
}));

interface Place {
  icon: string;
  where: string;
  what?: string;
  count: number;
  go?: () => void;
  fixed?: true;
  synced?: true;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let placesOf: (state: ProjectState, assetId: string) => Place[];
let linkChanges: (places: Place[]) => { editable: boolean; synced: boolean };
beforeAll(async () => {
  ({ placesOf, linkChanges } = await load('../../src/renderer/src/panels/AssetsPanel'));
});

const pdf: AssetRecord = {
  id: 'a_menu',
  name: 'Menu',
  file: 'static/assets/menu-1a2b3c4d.pdf',
  mime: 'application/pdf',
  bytes: 10,
  hash: 'hash-menu',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};
const link = { type: 'document' as const, target: pdf.id };
const linked = (words: string) => ({ text: words, link: { ...link } });

function journal() {
  const state = applyOperations(createStarterState('blank', 'Studio', false), [{ type: 'asset.add', asset: pdf }]).state;
  const entry = (id: string, title: string, rest: Partial<EntryDoc>): EntryDoc => ({
    schemaVersion: 1,
    id,
    slug: id,
    title,
    publishedAt: '2026-01-01',
    draft: false,
    terms: {},
    values: {},
    body: [],
    ...rest
  });
  // Written straight into the state: the counting and the listing both read it as it is.
  state.collections = {
    posts: {
      settings: {
        schemaVersion: 1,
        id: 'posts',
        name: 'Journal',
        fields: {
          download: { type: 'link', label: 'Download', default: { ...link } },
          note: { type: 'richtext', label: 'Note', default: [] }
        }
      },
      entries: {
        en_text: entry('en_text', 'Spring menu', {
          values: { download: { type: 'url', target: 'https://example.com' } },
          body: [
            { type: 'p', spans: [linked('the menu'), { text: ' and ' }, linked('again')] },
            { type: 'ul', items: [[linked('in a list')]] }
          ]
        }),
        en_field: entry('en_field', 'Autumn menu', { draft: true, values: { download: { ...link } } })
      }
    },
    team: {
      settings: { schemaVersion: 1, id: 'team', name: 'Team', fields: { note: { type: 'richtext', label: 'Note', default: [] } } },
      entries: { en_chef: entry('en_chef', 'Chef', { values: { note: [{ type: 'p', spans: [linked('my menu')] }] } }) }
    }
  } as unknown as ProjectState['collections'];
  return state;
}

describe('where a document is linked from', () => {
  it('lists collection entries’ fields and text, and the field’s default, matching the count', () => {
    const state = journal();
    const places = placesOf(state, pdf.id);
    expect(places.map((p) => [p.icon, p.where, p.what, p.count, !!p.go]).sort()).toEqual(
      [
        ['post', 'Journal default', 'Download: starting link for new entries', 1, false],
        ['post', 'Autumn menu', 'Download', 1, true],
        ['post', 'Spring menu', 'In the text', 3, true],
        ['post', 'Chef', 'Note', 1, true]
      ].sort()
    );
    expect(places.reduce((n, p) => n + p.count, 0)).toBe(assetUsages(state)[pdf.id]);
  });

  it('lists a redirect to it, which can be opened, matching the count (#6465)', () => {
    const state = applyOperations(createStarterState('blank', 'Studio', false), [
      { type: 'asset.add', asset: pdf },
      { type: 'redirect.add', from: '/old-menu.pdf', assetId: pdf.id }
    ]).state;
    const places = placesOf(state, pdf.id);
    expect(places.map((p) => [p.icon, p.where, p.what, p.count, !!p.go])).toEqual([['site', 'Redirect', 'From /old-menu.pdf', 1, true]]);
    expect(assetUsages(state)[pdf.id]).toBe(1);
  });

  it('opens the entry of the row chosen', () => {
    const places = placesOf(journal(), pdf.id);
    opened.length = 0;
    places.find((p) => p.where === 'Autumn menu')!.go!();
    places.find((p) => p.where === 'Spring menu')!.go!();
    places.find((p) => p.where === 'Chef')!.go!();
    expect(opened).toEqual([
      ['posts', 'en_field'],
      ['posts', 'en_text'],
      ['team', 'en_chef']
    ]);
  });

  it('offers "change it above" only when every place can be changed from its row', () => {
    const places = placesOf(journal(), pdf.id);
    const only = (...where: string[]) => linkChanges(places.filter((p) => where.includes(p.where)));
    expect(only('Autumn menu', 'Chef')).toEqual({ editable: true, synced: false });
    // The writer can't edit text holding a download; a field's default has no editor; nothing listed is nothing to change.
    expect(only('Autumn menu', 'Spring menu')).toEqual({ editable: false, synced: false });
    expect(only('Autumn menu', 'Journal default')).toEqual({ editable: false, synced: false });
    expect(only()).toEqual({ editable: false, synced: false });
  });

  it('knows a synced entry keeps the links from being changed or moved', () => {
    const state = journal();
    const next: AssetRecord = { ...pdf, id: 'a_next', file: 'static/assets/menu-5e6f7a8b.pdf', hash: 'hash-next' };
    state.assets.assets[next.id] = next;
    state.collections.posts.settings.sourceId = 'src_journal';
    const places = placesOf(state, pdf.id);
    expect(
      places
        .filter((p) => p.synced)
        .map((p) => p.where)
        .sort()
    ).toEqual(['Autumn menu', 'Spring menu']);
    expect(linkChanges(places)).toEqual({ editable: false, synced: true });
    expect(() => applyOperations(state, [{ type: 'asset.replace', assetId: pdf.id, withAssetId: next.id }])).toThrow(
      /synced from an external source/
    );
  });

  it('moves the links the rows list, in defaults, fields and text', () => {
    const state = journal();
    state.assets.assets.a_next = { ...pdf, id: 'a_next', file: 'static/assets/menu-5e6f7a8b.pdf', hash: 'hash-next' };
    const moved = applyOperations(state, [{ type: 'asset.replace', assetId: pdf.id, withAssetId: 'a_next' }]).state;
    expect(placesOf(moved, pdf.id)).toEqual([]);
    expect(placesOf(moved, 'a_next').reduce((n, p) => n + p.count, 0)).toBe(assetUsages(state)[pdf.id]);
    expect(assetUsages(moved).a_next).toBe(assetUsages(state)[pdf.id]);
  });
});
