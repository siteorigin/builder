/**
 * Pages carry no publication date (#2320): dated content is a collection's posts. A page operation that still carries
 * the article fields is refused whole, never applied with them dropped, and a computed list fills itself only from a
 * collection's entries.
 */
import { describe, expect, it } from 'vitest';
import type { ListProp } from '@shared/types';
import { EditOperationSchema, validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { normalizePropSchema } from '@engine/schema';
import { contractConflicts } from '@engine/theme-updates';
import { validateState } from '@engine/validate';
import { addEntryList } from './fixtures/entry-list-design';

const RETIRED: Array<[string, unknown]> = [
  ['articleDate', '2027-03-02'],
  ['byline', 'Market team'],
  ['excerpt', 'Twenty new stallholders.'],
  ['newsHidden', true],
  ['newsHidden', false],
  ['article', false]
];

describe('page operations', () => {
  const s = createStarterState('business', 'Riverside Market', false);
  const ops = (key: string, value: unknown) => [
    { type: 'page.create', title: 'Spring makers announced', [key]: value },
    { type: 'page.update', pageId: s.site.homePageId, title: 'Welcome', [key]: value }
  ];

  for (const [key, value] of RETIRED)
    it(`refuses ${key}: ${JSON.stringify(value)} on a new page and an update, naming it`, () => {
      for (const op of ops(key, value)) {
        const r = validateOperation(op);
        expect(r.ok).toBe(false);
        expect(!r.ok && r.message).toContain(key);
        // The assistant's own parser reads the same schemas.
        expect(EditOperationSchema.safeParse(op).success).toBe(false);
      }
    });

  it('still takes the same operations without them', () => {
    for (const op of ops('draft', true)) expect(validateOperation(op).ok).toBe(true);
  });

  it('makes a duplicate a draft on request, and otherwise keeps the original publication', () => {
    const home = s.site.homePageId;
    const copied = applyOperations(s, [{ type: 'page.duplicate', pageId: home, draft: true }]);
    expect(copied.state.pages[copied.results[0].pageId as string].draft).toBe(true);
    const kept = applyOperations(s, [{ type: 'page.duplicate', pageId: home }]);
    expect(kept.state.pages[kept.results[0].pageId as string].draft).toBeUndefined();
  });
});

describe('computed lists', () => {
  const fields = { pageLink: { type: 'link', label: 'Link' }, title: { type: 'string', label: 'Title' }, date: { type: 'string', label: 'Date' } };
  const s = createStarterState('business', 'Riverside Market', false);

  it('fill themselves from a collection’s entries alone', () => {
    const schema = normalizePropSchema({ type: 'list', label: 'News', fields, feed: 'entries', default: [{ title: 'x' }] }, s, 'news') as ListProp;
    expect(schema).toMatchObject({ feed: 'entries', default: [] });
    for (const feed of ['articles', 'currentPage', 'everything'])
      expect(() => normalizePropSchema({ type: 'list', label: 'News', fields, feed }, s, 'news')).toThrow(new RegExp(`feed must be "entries", not "${feed}"`));
    expect(() => normalizePropSchema({ type: 'list', label: 'News', fields: { ...fields, date: { type: 'number', label: 'Date' } }, feed: 'entries' }, s, 'news')).toThrow(/must be a string field/);
    expect(() => normalizePropSchema({ type: 'list', label: 'News', fields, feed: 'entries', min: 1 }, s, 'news')).toThrow(/minimum/);
    expect(() => normalizePropSchema({ type: 'list', label: 'News', fields: { note: { type: 'string', label: 'Note' } }, feed: 'entries' }, s, 'news')).toThrow(/at least one field it fills/);
  });

  it('report a hand-edited definition whose list reads a feed this version does not have', () => {
    const state = structuredClone(s);
    const id = addEntryList(state);
    expect(validateState(state).filter((d) => d.code === 'FEED_INVALID')).toEqual([]);
    (state.components[id].properties.items as ListProp).feed = 'articles' as never;
    expect(validateState(state).filter((d) => d.code === 'FEED_INVALID')).toEqual([expect.objectContaining({ owner: { kind: 'component', id }, message: expect.stringMatching(/feed must be "entries"/) })]);
  });

  it('treat a list becoming (or ceasing to be) computed as a different contract', () => {
    const state = structuredClone(s);
    const def = state.components[addEntryList(state)];
    const next = structuredClone(def);
    delete (next.properties.items as ListProp).feed;
    expect(contractConflicts(state, def, next).join(' ')).toMatch(/filled from a collection's entries in one version and not the other/);
    expect(contractConflicts(state, next, def).join(' ')).toMatch(/filled from a collection's entries in one version and not the other/);
    expect(contractConflicts(state, def, structuredClone(def))).toEqual([]);
  });
});
