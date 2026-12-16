/**
 * The Table view of a collection's entries (#5202, lib/entry-table): its columns, what each cell says, how a column
 * sorts the rows, who may change which cell, and the `entry.update` a typed value makes, which the project accepts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { formatScheduledTime } from '@shared/dates';
import { applyOperations } from '@pipeline/apply';
import { entryListView } from '../../src/renderer/src/lib/entry-list';
import { entryTableTakesSidebar } from '../../src/renderer/src/lib/workspace';
import {
  cellEditable,
  cellPlan,
  cellStored,
  cellText,
  entryColumns,
  nextSort,
  rememberEntryView,
  rememberedEntryView,
  sortEntryRows,
  statusChoices,
  tableAccess,
  type EntryColumn
} from '../../src/renderer/src/lib/entry-table';

const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

function site() {
  const s = createStarterState('business', 'Riverside Studio', false);
  return run(s, [
    {
      type: 'collection.create',
      collectionId: 'menu',
      name: 'Menu',
      kind: 'structured',
      fields: {
        dish: { type: 'string', label: 'Dish', default: '', maxLength: 40 },
        notes: { type: 'string', label: 'Notes', default: '', multiline: true },
        price: { type: 'number', label: 'Price', default: 0, min: 0, max: 100 },
        vegan: { type: 'boolean', label: 'Vegan', default: false },
        course: {
          type: 'enum',
          label: 'Course',
          default: 'main',
          options: [
            { value: 'starter', label: 'Starter' },
            { value: 'main', label: 'Main' },
            { value: 'dessert', label: 'Dessert' }
          ]
        },
        served: { type: 'date', label: 'Served from', default: '' },
        sitting: { type: 'date', label: 'Sitting', default: '', time: true },
        code: { type: 'string', label: 'Code', default: 'X', required: true },
        photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
      }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'menu',
      entryId: 'en_soup',
      title: 'Soup',
      draft: false,
      values: { price: 8, vegan: true, course: 'starter', served: '2026-05-01' }
    },
    {
      type: 'entry.create',
      collectionId: 'menu',
      entryId: 'en_steak',
      title: 'Steak',
      draft: false,
      values: { price: 32, course: 'main', served: '2026-03-01' }
    },
    {
      type: 'entry.create',
      collectionId: 'menu',
      entryId: 'en_tart',
      title: 'Tart',
      draft: true,
      values: { price: 12, course: 'dessert' }
    },
    { type: 'entry.create', collectionId: 'menu', entryId: 'en_bread', title: 'Bread', draft: false, values: {} }
  ]);
}

const col = (s: ProjectState, key: string) => entryColumns(s.collections.menu).find((c) => c.key === key)!;
const sorted = (s: ProjectState, column: string, dir: 'asc' | 'desc') =>
  sortEntryRows(s, s.collections.menu, entryListView(s.collections.menu, '', 'all', s.collections).rows, entryColumns(s.collections.menu), {
    column,
    dir
  }).map((r) => r.id);

/** The order the list itself has two entries in, which a tie keeps. */
const byList = (s: ProjectState) => {
  const at = entryListView(s.collections.menu, '', 'all', s.collections).rows.map((r) => r.id);
  return (a: string, b: string) => at.indexOf(a) - at.indexOf(b);
};

describe('the collection table view', () => {
  it('has a column for the title, status, date and each field, with the scalar ones changed in place', () => {
    const s = site();
    const cols = entryColumns(s.collections.menu);
    expect(cols.map((c) => [c.key, c.label, c.editor])).toEqual([
      ['title', 'Title', 'text'],
      ['status', 'Status', 'status'],
      ['date', 'Updated', 'date'],
      ['field.dish', 'Dish', 'text'],
      ['field.notes', 'Notes', 'multiline'],
      ['field.price', 'Price', 'number'],
      ['field.vegan', 'Vegan', 'boolean'],
      ['field.course', 'Course', 'select'],
      ['field.served', 'Served from', 'date'],
      ['field.sitting', 'Sitting', 'datetime'],
      ['field.code', 'Code', 'text'],
      ['field.photo', 'Photo', null]
    ]);
    expect(col(s, 'field.course').options?.map((o) => o.label)).toEqual(['Starter', 'Main', 'Dessert']);
    // An article collection's date is its publication.
    const posts = run(s, [{ type: 'collection.create', collectionId: 'posts' }]).collections.posts;
    expect(entryColumns(posts).find((c) => c.key === 'date')?.label).toBe('Publication date');
  });

  it('shows an article’s byline, categories and tags, read here and sorted by their text (#5308)', () => {
    const s = run(site(), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Homes', termId: 'homes' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Advice', termId: 'zz-advice' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Calm', termId: 'calm' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Light', termId: 'light' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_one',
        title: 'One',
        authors: [{ credit: 'Zoe Hart' }],
        terms: { categories: ['zz-advice'], tags: ['light', 'calm'] }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_two',
        title: 'Two',
        authors: [{ credit: 'Ada Lee' }],
        terms: { categories: ['homes'] }
      },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_three', title: 'Three', authors: null }
    ] as EditOperation[]);
    const posts = s.collections.posts;
    const cols = entryColumns(posts);
    expect(cols.map((c) => [c.key, c.label, c.editor])).toEqual([
      ['title', 'Title', 'text'],
      ['status', 'Status', 'status'],
      ['date', 'Publication date', 'date'],
      ['author', 'Author', null],
      ['terms.categories', 'Categories', null],
      ['terms.tags', 'Tags', null]
    ]);
    const at = (key: string) => cols.find((c) => c.key === key)!;
    const text = (id: string, key: string) => cellText(s, posts, posts.entries[id], at(key));
    expect(text('en_one', 'author')).toBe('Zoe Hart');
    expect(text('en_one', 'terms.categories')).toBe('Advice');
    expect(text('en_one', 'terms.tags')).toBe('Light, Calm');
    expect(text('en_three', 'author')).toBe('');
    expect(text('en_three', 'terms.tags')).toBe('');
    // Changed in the entry's editor, never in place, whoever looks.
    expect(cellEditable('host', at('author'), posts.entries.en_one)).toBe(false);
    expect(cellEditable('host', at('terms.tags'), posts.entries.en_one)).toBe(false);
    expect(cellPlan(s, 'posts', 'en_one', 'author', 'Someone').ok).toBe(false);
    const rows = entryListView(posts, '', 'all', s.collections).rows;
    const order = (column: string, dir: 'asc' | 'desc') => sortEntryRows(s, posts, rows, cols, { column, dir }).map((r) => r.id);
    // By the byline's text, an entry crediting no one last either way.
    expect(order('author', 'asc')).toEqual(['en_two', 'en_one', 'en_three']);
    expect(order('author', 'desc')).toEqual(['en_one', 'en_two', 'en_three']);
    // By the labels, not the terms' IDs ("zz-advice" after "homes").
    expect(order('terms.categories', 'asc')).toEqual(['en_one', 'en_two', 'en_three']);
    expect(order('terms.categories', 'desc')).toEqual(['en_two', 'en_one', 'en_three']);
    // A record has no byline column, credited or not, so its columns never come and go with a credit; the menu has no
    // groupings until it is given one, which then shows under its name.
    const credited = run(s, [
      { type: 'entry.update', collectionId: 'menu', entryId: 'en_soup', authors: [{ credit: 'Chef' }] } as EditOperation
    ]);
    expect(entryColumns(credited.collections.menu).some((c) => c.kind === 'author' || c.kind === 'terms')).toBe(false);
    const grouped = run(credited, [
      { type: 'collection.createTerm', collectionId: 'menu', taxonomyId: 'categories', label: 'Hot', termId: 'hot' },
      { type: 'entry.update', collectionId: 'menu', entryId: 'en_soup', terms: { categories: ['hot'] } }
    ] as EditOperation[]);
    const menuCols = entryColumns(grouped.collections.menu);
    expect(menuCols.map((c) => c.key).slice(0, 5)).toEqual(['title', 'status', 'date', 'terms.categories', 'field.dish']);
    expect(cellText(grouped, grouped.collections.menu, grouped.collections.menu.entries.en_soup, menuCols[3])).toBe('Hot');
  });

  it('shows Foundation’s Journal with its author, categories and tags beside the title, status and date (#5308)', () => {
    const s = createStarterState('journal', 'Test Journal', false, 'foundation');
    const journal = s.collections.journal;
    const cols = entryColumns(journal);
    expect(cols.map((c) => c.label)).toEqual(['Title', 'Status', 'Publication date', 'Author', 'Categories', 'Tags']);
    const kitchen = Object.values(journal.entries).find((e) => e.title === 'Three questions to ask before you plan a kitchen')!;
    expect(cols.slice(3).map((c) => cellText(s, journal, kitchen, c))).toEqual(['Hannah Wells', 'Planning', 'Kitchens, Lighting']);
  });

  it('gives the sidebar’s width to the table only while it shows in Content, with nothing open over it (#5308)', () => {
    const base = {
      snapshot: { workspaceKey: 'w' },
      entryTableShown: 'w',
      leftTab: 'posts',
      post: null,
      contentIndex: false,
      workspace: 'posts',
      postView: 'write',
      mode: 'edit'
    } as Parameters<typeof entryTableTakesSidebar>[0];
    expect(entryTableTakesSidebar(base)).toBe(true);
    // List, another opening's table, another sidebar view, an entry open, the collections, the page: the sidebar shows.
    expect(entryTableTakesSidebar({ ...base, entryTableShown: null })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, entryTableShown: 'other' })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, leftTab: 'pages' })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, leftTab: null })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, leftTab: 'layers' })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, post: { collectionId: 'menu', entryId: 'en_soup' } })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, contentIndex: true })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, workspace: null })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, workspace: 'seo' })).toBe(false);
    // A post previewed over the writer, no project open: the sidebar shows.
    expect(entryTableTakesSidebar({ ...base, postView: 'preview' })).toBe(false);
    expect(entryTableTakesSidebar({ ...base, snapshot: null })).toBe(false);
  });

  it('names a release time still ahead among the Status choices, and Ready once none is (#6105)', () => {
    const labels = (draft: boolean, publishAt?: string) => statusChoices({ draft, publishAt }, 'en-GB').map((o) => o.label);
    const ahead = '2999-09-15T09:15:00Z';
    const time = formatScheduledTime(ahead, 'en-GB', true);
    expect(labels(false, ahead)).toEqual(['Draft', `Scheduled for ${time}`]);
    expect(labels(true, ahead)).toEqual(['Draft', `Schedule for ${time}`]);
    expect(labels(false, '2020-01-01T09:15:00Z')).toEqual(['Draft', 'Ready']);
    expect(labels(true)).toEqual(['Draft', 'Ready']);
    expect(labels(false, 'soon')).toEqual(['Draft', 'Scheduled']);
    // Undo names what the change did: a draft with its time ahead is scheduled, not added to the next publish.
    const s = run(site(), [{ type: 'entry.update', collectionId: 'menu', entryId: 'en_tart', publishAt: ahead }]);
    // Out of drafts and nothing else: the stored time is left as it is.
    expect(cellPlan(s, 'menu', 'en_tart', 'status', 'published')).toEqual({
      ok: true,
      label: `Schedule (${s.collections.menu.entries.en_tart.title})`,
      ops: [{ type: 'entry.update', collectionId: 'menu', entryId: 'en_tart', draft: false }]
    });
  });

  it('says each cell as the entry shows it, a field left out by its default', () => {
    const s = site();
    const menu = s.collections.menu;
    const text = (id: string, key: string) => cellText(s, menu, menu.entries[id], col(s, key));
    expect(text('en_soup', 'status')).toBe('Ready');
    expect(text('en_tart', 'status')).toBe('Draft');
    expect(text('en_soup', 'field.vegan')).toBe('Yes');
    expect(text('en_steak', 'field.vegan')).toBe('No');
    expect(text('en_soup', 'field.course')).toBe('Starter');
    expect(text('en_bread', 'field.course')).toBe('Main');
    expect(text('en_steak', 'field.price')).toBe('32');
    expect(text('en_soup', 'field.served')).toMatch(/2026/);
    expect(text('en_bread', 'field.served')).toBe('');
    expect(text('en_bread', 'field.photo')).toBe('');
  });

  it('leaves a number never set at its zero default empty, and shows and sorts a zero the entry gives (#6415)', () => {
    let s = site();
    const text = (id: string, key = 'field.price') => cellText(s, s.collections.menu, s.collections.menu.entries[id], col(s, key));
    s = run(s, [{ type: 'entry.update', collectionId: 'menu', entryId: 'en_soup', values: { price: 0 } }]);
    expect(text('en_soup')).toBe('0');
    expect(text('en_bread')).toBe('');
    expect(sorted(s, 'field.price', 'asc')).toEqual(['en_soup', 'en_tart', 'en_steak', 'en_bread']);
    expect(sorted(s, 'field.price', 'desc')).toEqual(['en_steak', 'en_tart', 'en_soup', 'en_bread']);
    // A price cleared in place goes back to none, not to a zero.
    const cleared = cellPlan(s, 'menu', 'en_steak', 'field.price', '');
    if (!cleared.ok) throw new Error(cleared.reason);
    s = run(s, cleared.ops);
    expect(text('en_steak')).toBe('');
    expect(sorted(s, 'field.price', 'asc')).toEqual(['en_soup', 'en_tart', ...['en_steak', 'en_bread'].sort(byList(s))]);
    // A default other than zero is what the page shows for an entry that gives none, so the cell shows and sorts it.
    s = run(s, [
      {
        type: 'collection.update',
        collectionId: 'menu',
        fields: { ...s.collections.menu.settings.fields, price: { type: 'number', label: 'Price', default: 20, min: 0, max: 100 } }
      } as EditOperation
    ]);
    expect(text('en_bread')).toBe('20');
    expect(sorted(s, 'field.price', 'desc')).toEqual([...['en_steak', 'en_bread'].sort(byList(s)), 'en_tart', 'en_soup']);
  });

  it('sorts by a column either way, empty cells last, ties in the list’s own order', () => {
    const s = site();
    // Bread's price was never set: empty, so it is last either way.
    expect(sorted(s, 'field.price', 'asc')).toEqual(['en_soup', 'en_tart', 'en_steak', 'en_bread']);
    expect(sorted(s, 'field.price', 'desc')).toEqual(['en_steak', 'en_tart', 'en_soup', 'en_bread']);
    expect(sorted(s, 'title', 'asc')).toEqual(['en_bread', 'en_soup', 'en_steak', 'en_tart']);
    // Steak and Soup have dates, by which they sort; the rest keep their order after them, whichever way.
    const listed = entryListView(s.collections.menu, '', 'all', s.collections).rows.map((r) => r.id);
    const undated = listed.filter((id) => id !== 'en_soup' && id !== 'en_steak');
    expect(sorted(s, 'field.served', 'asc')).toEqual(['en_steak', 'en_soup', ...undated]);
    expect(sorted(s, 'field.served', 'desc')).toEqual(['en_soup', 'en_steak', ...undated]);
    // No before Yes.
    expect(sorted(s, 'field.vegan', 'asc').at(-1)).toBe('en_soup');
    expect(sorted(s, 'field.vegan', 'desc')[0]).toBe('en_soup');
    // A choice in its options' order (Starter, Main, Dessert), not its labels'.
    const mains = listed.filter((id) => id === 'en_steak' || id === 'en_bread');
    expect(sorted(s, 'field.course', 'asc')).toEqual(['en_soup', ...mains, 'en_tart']);
    expect(sorted(s, 'field.course', 'desc')).toEqual(['en_tart', ...mains, 'en_soup']);
    // A heading cycles ascending, descending, then the list's own order.
    expect(nextSort(null, 'title')).toEqual({ column: 'title', dir: 'asc' });
    expect(nextSort({ column: 'title', dir: 'asc' }, 'title')).toEqual({ column: 'title', dir: 'desc' });
    expect(nextSort({ column: 'title', dir: 'desc' }, 'title')).toBeNull();
    expect(nextSort({ column: 'title', dir: 'desc' }, 'status')).toEqual({ column: 'status', dir: 'asc' });
  });

  it('names each change by its entry, as titled before the change, so History tells a list of them apart', () => {
    const s = site();
    const label = (state: typeof s, entry: string, key: string, input: string) => {
      const p = cellPlan(state, 'menu', entry, key, input);
      if (!p.ok) throw new Error(p.reason);
      return p.label;
    };
    const tart = s.collections.menu.entries.en_tart.title;
    const soup = s.collections.menu.entries.en_soup.title;
    expect(label(s, 'en_tart', 'field.price', '7')).toBe(`Change Price (${tart})`);
    expect(label(s, 'en_soup', 'field.price', '7')).toBe(`Change Price (${soup})`);
    expect(label(s, 'en_soup', 'status', 'draft')).toBe(`Move to drafts (${soup})`);
    expect(label(s, 'en_tart', 'title', 'Another name')).toBe(`Change Title (${tart})`);
    const untitled = structuredClone(s);
    untitled.collections.menu.entries.en_tart.title = '  ';
    expect(label(untitled, 'en_tart', 'field.price', '7')).toBe('Change Price (Untitled)');
  });

  it('makes one entry.update per cell that the project accepts, and refuses a value it would not', () => {
    let s = site();
    const plan = (entry: string, key: string, input: string | boolean) => cellPlan(s, 'menu', entry, key, input);
    const apply = (entry: string, key: string, input: string | boolean) => {
      const p = plan(entry, key, input);
      if (!p.ok) throw new Error(p.reason);
      s = run(s, p.ops);
      return p;
    };
    expect(apply('en_soup', 'field.price', '9.5').ops).toEqual([
      { type: 'entry.update', collectionId: 'menu', entryId: 'en_soup', values: { price: 9.5 } }
    ]);
    expect(s.collections.menu.entries.en_soup.values.price).toBe(9.5);
    apply('en_soup', 'field.vegan', false);
    expect(s.collections.menu.entries.en_soup.values.vegan).toBe(false);
    apply('en_steak', 'field.course', 'dessert');
    expect(s.collections.menu.entries.en_steak.values.course).toBe('dessert');
    apply('en_steak', 'field.dish', 'Ribeye\nwith chips');
    expect(s.collections.menu.entries.en_steak.values.dish).toBe('Ribeye with chips');
    apply('en_steak', 'field.served', '2026-07-04');
    expect(s.collections.menu.entries.en_steak.values.served).toBe('2026-07-04');
    apply('en_steak', 'title', '  Sirloin ');
    expect(s.collections.menu.entries.en_steak.title).toBe('Sirloin');
    const tart = s.collections.menu.entries.en_tart.title;
    expect(apply('en_tart', 'status', 'published').label).toBe(`Add to next publish (${tart})`);
    expect(s.collections.menu.entries.en_tart.draft).toBe(false);
    apply('en_tart', 'date', '2026-03-02');
    expect(s.collections.menu.entries.en_tart.updatedAt).toBe('2026-03-02');
    apply('en_tart', 'date', '');
    expect(s.collections.menu.entries.en_tart.updatedAt).toBeUndefined();
    // Left empty, a number goes back to its default.
    apply('en_soup', 'field.price', '');
    expect(s.collections.menu.entries.en_soup.values.price).toBeUndefined();
    // An explicit zero is not the same as none.
    expect(apply('en_soup', 'field.price', '0').ops).toEqual([
      { type: 'entry.update', collectionId: 'menu', entryId: 'en_soup', values: { price: 0 } }
    ]);
    expect(s.collections.menu.entries.en_soup.values.price).toBe(0);
    expect(plan('en_soup', 'field.price', '0')).toMatchObject({ ok: true, ops: [] });

    // The same value sends nothing.
    expect(plan('en_steak', 'field.course', 'dessert')).toMatchObject({ ok: true, ops: [] });
    // Values the operation would refuse are said here.
    expect(plan('en_steak', 'title', '   ')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'title', 'x'.repeat(201))).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', 'twelve')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', '-1')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', '101')).toMatchObject({ ok: false });
    // Read as a number field reads it: a comma or a unit is refused, never saved as another number.
    expect(plan('en_steak', 'field.price', '1,5')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', ',')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', '12px')).toMatchObject({ ok: false });
    // Lengths counted as the operation counts them, in UTF-16 units; a field with no limit of its own has the engine's.
    expect(plan('en_steak', 'title', '😀'.repeat(101))).toMatchObject({ ok: false });
    expect(plan('en_steak', 'title', '😀'.repeat(100))).toMatchObject({ ok: true });
    expect(plan('en_steak', 'field.dish', 'x'.repeat(41))).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.dish', 'x'.repeat(40))).toMatchObject({ ok: true });
    expect(plan('en_steak', 'field.notes', 'x'.repeat(2001))).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.notes', 'x'.repeat(2000))).toMatchObject({ ok: true });
    // A required field is never emptied.
    expect(plan('en_steak', 'field.code', ' ')).toMatchObject({ ok: false });
    // A date field with a time takes one written after a space, as it reads.
    apply('en_steak', 'field.sitting', '2026-07-04 18:30');
    expect(s.collections.menu.entries.en_steak.values.sitting).toBe('2026-07-04T18:30');
    expect(plan('en_steak', 'field.sitting', '2026-07-04 25:30')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.course', 'side')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.served', '2026-02-30')).toMatchObject({ ok: false });
    // A passage keeps its lines.
    apply('en_steak', 'field.notes', 'Rare\r\nor medium');
    expect(s.collections.menu.entries.en_steak.values.notes).toBe('Rare\nor medium');
    expect(plan('en_steak', 'field.photo', 'x')).toMatchObject({ ok: false });
    expect(plan('en_gone', 'title', 'x')).toMatchObject({ ok: false, gone: true });
  });

  it('refuses a cell changed since its editing began, rather than writing over that change', () => {
    let s = site();
    const from = cellStored(s.collections.menu, s.collections.menu.entries.en_steak, col(s, 'field.price'));
    expect(from).toBe(32);
    // Someone else changes the price meanwhile.
    s = run(s, [{ type: 'entry.update', collectionId: 'menu', entryId: 'en_steak', values: { price: 40 } }]);
    const refused = cellPlan(s, 'menu', 'en_steak', 'field.price', '35', { value: from });
    expect(refused).toMatchObject({ ok: false, conflict: { now: 40 } });
    expect(!refused.ok && refused.reason).toMatch(/changed meanwhile to “40”/);
    // Saved again knowing what it holds now, it goes through.
    expect(cellPlan(s, 'menu', 'en_steak', 'field.price', '35', { value: 40 })).toMatchObject({ ok: true });
    // A field left to its default is expected as none.
    const unset = cellStored(s.collections.menu, s.collections.menu.entries.en_bread, col(s, 'field.price'));
    expect(unset).toBeUndefined();
    expect(cellPlan(s, 'menu', 'en_bread', 'field.price', '3', { value: unset })).toMatchObject({ ok: true });
    // The title and the date are guarded alike.
    s = run(s, [{ type: 'entry.update', collectionId: 'menu', entryId: 'en_steak', title: 'Sirloin', updatedAt: '2026-04-04' }]);
    expect(cellPlan(s, 'menu', 'en_steak', 'title', 'Rump', { value: 'Steak' })).toMatchObject({ ok: false, conflict: { now: 'Sirloin' } });
    expect(cellPlan(s, 'menu', 'en_steak', 'date', '2026-05-05', { value: '' })).toMatchObject({
      ok: false,
      conflict: { now: '2026-04-04' }
    });
  });

  it('lets the host change every scalar cell, a writing guest its drafts within its grant, and no one a source’s', () => {
    const s = site();
    const menu = s.collections.menu;
    const host = tableAccess({ role: null, readOnly: false, paused: false, fromSource: false });
    const collaborator = tableAccess({ role: 'collaborator', readOnly: false, paused: false, fromSource: false });
    // As EntryList asks: a copy editor's grant is not a project open read-only.
    const copy = tableAccess({ role: 'copy-editor', readOnly: false, paused: false, fromSource: false });
    expect(copy).toBe('copy-editor');
    expect(host).toBe('host');
    expect(tableAccess({ role: null, readOnly: true, paused: false, fromSource: false })).toBe('none');
    expect(tableAccess({ role: null, readOnly: false, paused: false, fromSource: true })).toBe('none');
    expect(tableAccess({ role: 'viewer', readOnly: true, paused: false, fromSource: false })).toBe('none');
    expect(tableAccess({ role: 'collaborator', readOnly: false, paused: true, fromSource: false })).toBe('none');
    const can = (access: ReturnType<typeof tableAccess>, id: string, key: string) => cellEditable(access, col(s, key), menu.entries[id]);
    expect(can(host, 'en_soup', 'status')).toBe(true);
    expect(can(host, 'en_soup', 'field.photo')).toBe(false);
    expect(can('none', 'en_tart', 'title')).toBe(false);
    expect(can('none', 'en_tart', 'field.dish')).toBe(false);
    // A published entry is the host's.
    expect(can(collaborator, 'en_soup', 'field.price')).toBe(false);
    expect(can(collaborator, 'en_tart', 'field.price')).toBe(true);
    expect(can(collaborator, 'en_tart', 'title')).toBe(true);
    expect(can(collaborator, 'en_tart', 'status')).toBe(false);
    expect(can(collaborator, 'en_tart', 'date')).toBe(false);
    // A copy editor writes words alone.
    expect(can(copy, 'en_tart', 'field.dish')).toBe(true);
    expect(can(copy, 'en_tart', 'title')).toBe(true);
    expect(can(copy, 'en_soup', 'title')).toBe(false);
    expect(can(copy, 'en_soup', 'field.dish')).toBe(false);
    expect(can(copy, 'en_tart', 'field.price')).toBe(false);
    expect(can(copy, 'en_tart', 'field.served')).toBe(false);
  });

  it('refuses a change to a collection synced from a source', () => {
    const s = site();
    const synced: ProjectState = {
      ...s,
      collections: {
        ...s.collections,
        menu: { ...s.collections.menu, settings: { ...s.collections.menu.settings, sourceId: 'src_1' } as never }
      }
    };
    const cols: EntryColumn[] = entryColumns(synced.collections.menu);
    expect(cols.length).toBeGreaterThan(3);
    expect(cellPlan(synced, 'menu', 'en_soup', 'title', 'Broth')).toMatchObject({ ok: false, gone: true });
    expect(cellPlan(synced, 'menu', 'en_soup', 'field.price', '9')).toMatchObject({ ok: false, gone: true });
    expect(cellPlan(synced, 'menu', 'en_tart', 'status', 'published')).toMatchObject({ ok: false, gone: true });
  });
});

describe('the remembered entry view', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k)
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is kept per project and collection, List by default', () => {
    expect(rememberedEntryView('p1', 'menu')).toBe('list');
    rememberEntryView('p1', 'menu', 'table');
    expect(rememberedEntryView('p1', 'menu')).toBe('table');
    expect(rememberedEntryView('p1', 'team')).toBe('list');
    expect(rememberedEntryView('p2', 'menu')).toBe('list');
    rememberEntryView('p1', 'menu', 'list');
    expect(rememberedEntryView('p1', 'menu')).toBe('list');
    expect(rememberedEntryView(undefined, 'menu')).toBe('list');
    // With no project to keep it for, nothing is kept.
    rememberEntryView(undefined, 'menu', 'table');
    rememberEntryView('', 'menu', 'table');
    expect(rememberedEntryView('', 'menu')).toBe('list');
    expect(rememberedEntryView('undefined', 'menu')).toBe('list');
  });

  it('falls back to List where storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    });
    expect(() => rememberEntryView('p1', 'menu', 'table')).not.toThrow();
    expect(() => rememberEntryView('p1', 'menu', 'list')).not.toThrow();
    expect(rememberedEntryView('p1', 'menu')).toBe('list');
  });
});
