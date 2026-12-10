/**
 * The Table view of a collection's entries (#5202, lib/entry-table): its columns, what each cell says, how a column
 * sorts the rows, who may change which cell, and the `entry.update` a typed value makes, which the project accepts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryListView } from '../../src/renderer/src/lib/entry-list';
import {
  cellEditable,
  cellPlan,
  cellText,
  entryColumns,
  nextSort,
  rememberEntryView,
  rememberedEntryView,
  sortEntryRows,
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
        dish: { type: 'string', label: 'Dish', default: '' },
        notes: { type: 'string', label: 'Notes', default: '', multiline: true },
        price: { type: 'number', label: 'Price', default: 0, min: 0 },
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
      values: { price: 32, course: 'main' }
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
      ['field.photo', 'Photo', null]
    ]);
    expect(col(s, 'field.course').options?.map((o) => o.label)).toEqual(['Starter', 'Main', 'Dessert']);
    // An article collection's date is its publication.
    const posts = run(s, [{ type: 'collection.create', collectionId: 'posts' }]).collections.posts;
    expect(entryColumns(posts).find((c) => c.key === 'date')?.label).toBe('Published');
  });

  it('says each cell as the entry shows it, a field left out by its default', () => {
    const s = site();
    const menu = s.collections.menu;
    const text = (id: string, key: string) => cellText(s, menu, menu.entries[id], col(s, key));
    expect(text('en_soup', 'status')).toBe('Published');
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

  it('sorts by a column either way, empty cells last, ties in the list’s own order', () => {
    const s = site();
    expect(sorted(s, 'field.price', 'asc')).toEqual(['en_bread', 'en_soup', 'en_tart', 'en_steak']);
    expect(sorted(s, 'field.price', 'desc')).toEqual(['en_steak', 'en_tart', 'en_soup', 'en_bread']);
    expect(sorted(s, 'title', 'asc')).toEqual(['en_bread', 'en_soup', 'en_steak', 'en_tart']);
    // Only Soup has a date: the rest keep their order after it, whichever way.
    const listed = entryListView(s.collections.menu, '', 'all', s.collections).rows.map((r) => r.id);
    const undated = listed.filter((id) => id !== 'en_soup');
    expect(sorted(s, 'field.served', 'asc')).toEqual(['en_soup', ...undated]);
    expect(sorted(s, 'field.served', 'desc')).toEqual(['en_soup', ...undated]);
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
    expect(apply('en_tart', 'status', 'published').label).toBe('Publish');
    expect(s.collections.menu.entries.en_tart.draft).toBe(false);
    apply('en_tart', 'date', '2026-03-02');
    expect(s.collections.menu.entries.en_tart.updatedAt).toBe('2026-03-02');
    apply('en_tart', 'date', '');
    expect(s.collections.menu.entries.en_tart.updatedAt).toBeUndefined();
    // Left empty, a number goes back to its default.
    apply('en_soup', 'field.price', '');
    expect(s.collections.menu.entries.en_soup.values.price).toBeUndefined();

    // The same value sends nothing.
    expect(plan('en_steak', 'field.course', 'dessert')).toMatchObject({ ok: true, ops: [] });
    // Values the operation would refuse are said here.
    expect(plan('en_steak', 'title', '   ')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'title', 'x'.repeat(201))).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', 'twelve')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.price', '-1')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.course', 'side')).toMatchObject({ ok: false });
    expect(plan('en_steak', 'field.served', '2026-02-30')).toMatchObject({ ok: false });
    // A passage keeps its lines.
    apply('en_steak', 'field.notes', 'Rare\r\nor medium');
    expect(s.collections.menu.entries.en_steak.values.notes).toBe('Rare\nor medium');
    expect(plan('en_steak', 'field.photo', 'x')).toMatchObject({ ok: false });
    expect(plan('en_gone', 'title', 'x')).toMatchObject({ ok: false, gone: true });
  });

  it('lets the host change every scalar cell, a writing guest its drafts within its grant, and no one a source’s', () => {
    const s = site();
    const menu = s.collections.menu;
    const host = tableAccess({ role: null, readOnly: false, paused: false, fromSource: false });
    const collaborator = tableAccess({ role: 'collaborator', readOnly: false, paused: false, fromSource: false });
    const copy = tableAccess({ role: 'copy-editor', readOnly: true, paused: false, fromSource: false });
    expect(host).toBe('host');
    expect(tableAccess({ role: null, readOnly: true, paused: false, fromSource: false })).toBe('none');
    expect(tableAccess({ role: null, readOnly: false, paused: false, fromSource: true })).toBe('none');
    expect(tableAccess({ role: 'viewer', readOnly: true, paused: false, fromSource: false })).toBe('none');
    expect(tableAccess({ role: 'collaborator', readOnly: false, paused: true, fromSource: false })).toBe('none');
    const can = (access: ReturnType<typeof tableAccess>, id: string, key: string) => cellEditable(access, col(s, key), menu.entries[id]);
    expect(can(host, 'en_soup', 'status')).toBe(true);
    expect(can(host, 'en_soup', 'field.photo')).toBe(false);
    // A published entry is the host's.
    expect(can(collaborator, 'en_soup', 'field.price')).toBe(false);
    expect(can(collaborator, 'en_tart', 'field.price')).toBe(true);
    expect(can(collaborator, 'en_tart', 'title')).toBe(true);
    expect(can(collaborator, 'en_tart', 'status')).toBe(false);
    expect(can(collaborator, 'en_tart', 'date')).toBe(false);
    // A copy editor writes words alone.
    expect(can(copy, 'en_tart', 'field.dish')).toBe(true);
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
    expect(rememberedEntryView('p1', 'menu')).toBe('list');
  });
});
