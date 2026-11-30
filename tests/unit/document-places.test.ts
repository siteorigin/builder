// Issue #2260: a document linked from collection entries is counted as linked, so Assets lists each of those places
// under "Linked from" too, and each entry's row opens that entry.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@engine/apply';
import type { AssetRecord, EntryDoc, ProjectState } from '@shared/types';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' }, addEventListener: () => undefined, removeEventListener: () => undefined });
const opened: unknown[][] = [];
vi.mock('../../src/renderer/src/lib/actions', async (original) => ({ ...(await original<object>()), openPost: async (...args: unknown[]) => (opened.push(args), true) }));

interface Place {
  icon: string;
  where: string;
  what?: string;
  count: number;
  go?: () => void;
  fixed?: true;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let placesOf: (state: ProjectState, assetId: string) => Place[];
beforeAll(async () => {
  ({ placesOf } = await load('../../src/renderer/src/panels/AssetsPanel'));
});

const pdf: AssetRecord = { id: 'a_menu', name: 'Menu', file: 'static/assets/menu-1a2b3c4d.pdf', mime: 'application/pdf', bytes: 10, hash: 'hash-menu', kind: 'document', createdAt: '2026-01-01T00:00:00.000Z' };
const link = { type: 'document' as const, target: pdf.id };
const linked = (words: string) => ({ text: words, link: { ...link } });

function journal() {
  const state = applyOperations(createStarterState('blank', 'Studio', false), [{ type: 'asset.add', asset: pdf }]).state;
  const entry = (id: string, title: string, rest: Partial<EntryDoc>): EntryDoc => ({ schemaVersion: 1, id, slug: id, title, publishedAt: '2026-01-01', draft: false, terms: {}, values: {}, body: [], ...rest });
  // Written straight into the state: the counting and the listing both read it as it is.
  state.collections = {
    posts: {
      settings: {
        schemaVersion: 1,
        id: 'posts',
        name: 'Journal',
        fields: { download: { type: 'link', label: 'Download', default: { ...link } } }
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
        ['post', 'Spring menu', 'In the text', 3, true]
      ].sort()
    );
    expect(places.reduce((n, p) => n + p.count, 0)).toBe(assetUsages(state)[pdf.id]);
  });

  it('opens the entry of the row chosen', () => {
    const places = placesOf(journal(), pdf.id);
    opened.length = 0;
    places.find((p) => p.where === 'Autumn menu')!.go!();
    places.find((p) => p.where === 'Spring menu')!.go!();
    expect(opened).toEqual([
      ['posts', 'en_field'],
      ['posts', 'en_text']
    ]);
  });

  // The panel offers "change it above" only when no row is without `go` or `fixed`.
  it('marks the places that open but can’t be changed: text holding a download, and a synced entry', () => {
    const fixed = (state: ProjectState) => Object.fromEntries(placesOf(state, pdf.id).filter((p) => p.go).map((p) => [p.where, !!p.fixed]));
    expect(fixed(journal())).toEqual({ 'Autumn menu': false, 'Spring menu': true });
    const synced = journal();
    synced.collections.posts.settings.sourceId = 'src_journal';
    expect(fixed(synced)).toEqual({ 'Autumn menu': true, 'Spring menu': true });
  });
});
