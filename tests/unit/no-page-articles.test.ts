/**
 * Pages carry no publication date (#2320): dated content is a collection's posts. A page operation that still carries
 * the article fields is refused whole, never applied with them dropped, and a computed list fills itself only from a
 * collection's entries.
 */
import { describe, expect, it } from 'vitest';
import type { ListProp } from '@shared/types';
import { EditOperationSchema, validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizePropSchema } from '@engine/schema';
import { contractConflicts } from '@engine/theme-updates';
import { validateState } from '@pipeline/validate';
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
    const made = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_published', title: 'Opening hours', route: '/opening-hours/' },
      { type: 'page.create', pageId: 'pg_drafted', title: 'Winter plans', route: '/winter-plans/', draft: true }
    ]).state;
    const r = applyOperations(made, [
      { type: 'page.duplicate', pageId: 'pg_published', draft: true },
      { type: 'page.duplicate', pageId: 'pg_published' },
      { type: 'page.duplicate', pageId: 'pg_drafted' }
    ]);
    const copy = (i: number) => r.state.pages[r.results[i].pageId as string];
    expect([copy(0).draft, !!copy(1).draft, copy(2).draft]).toEqual([true, false, true]);
    expect([!!r.state.pages.pg_published.draft, r.state.pages.pg_drafted.draft]).toEqual([false, true]);
  });
});

describe('computed lists', () => {
  const fields = {
    pageLink: { type: 'link', label: 'Link' },
    title: { type: 'string', label: 'Title' },
    date: { type: 'string', label: 'Date' }
  };
  const s = createStarterState('business', 'Riverside Market', false);

  it('fill themselves from a collection’s entries alone', () => {
    const schema = normalizePropSchema(
      { type: 'list', label: 'News', fields, feed: 'entries', default: [{ title: 'x' }] },
      s,
      'news'
    ) as ListProp;
    expect(schema).toMatchObject({ feed: 'entries', default: [] });
    for (const feed of ['articles', 'currentPage', 'everything'])
      expect(() => normalizePropSchema({ type: 'list', label: 'News', fields, feed }, s, 'news')).toThrow(
        new RegExp(`feed must be "entries", not "${feed}"`)
      );
    expect(() =>
      normalizePropSchema(
        { type: 'list', label: 'News', fields: { ...fields, date: { type: 'number', label: 'Date' } }, feed: 'entries' },
        s,
        'news'
      )
    ).toThrow(/must be a string field/);
    expect(() =>
      normalizePropSchema(
        { type: 'list', label: 'News', fields: { ...fields, title: { type: 'number', label: 'Title' } }, feed: 'entries' },
        s,
        'news'
      )
    ).toThrow(/must be a string field/);
    expect(() => normalizePropSchema({ type: 'list', label: 'News', fields, feed: 'entries', min: 1 }, s, 'news')).toThrow(/minimum/);
    expect(() =>
      normalizePropSchema({ type: 'list', label: 'News', fields: { note: { type: 'string', label: 'Note' } }, feed: 'entries' }, s, 'news')
    ).toThrow(/at least one field it fills/);
  });

  it('report a hand-edited definition whose list reads a feed this version does not have', () => {
    const state = structuredClone(s);
    const id = addEntryList(state);
    expect(validateState(state).filter((d) => d.code === 'FEED_INVALID')).toEqual([]);
    const invalid = (change: (list: ListProp) => void) => {
      const st = structuredClone(state);
      change(st.components[id].properties.items as ListProp);
      return validateState(st).filter((d) => d.code === 'FEED_INVALID');
    };
    for (const feed of ['articles', 'currentPage', 0])
      expect(
        invalid((list) => (list.feed = feed as never)),
        String(feed)
      ).toEqual([expect.objectContaining({ owner: { kind: 'component', id }, message: expect.stringMatching(/feed must be "entries"/) })]);
    // Its limit too: a whole number, or none.
    expect(invalid((list) => (list.max = 'twelve' as never))).toEqual([expect.objectContaining({ owner: { kind: 'component', id } })]);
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
