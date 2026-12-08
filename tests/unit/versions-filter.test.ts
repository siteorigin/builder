import { describe, expect, it } from 'vitest';
import type { SavedVersionInfo } from '../../src/shared/api';
import { filterVersions, twinsOf } from '../../src/renderer/src/lib/versions';

const v = (id: string, name: string, extra: Partial<SavedVersionInfo> = {}): SavedVersionInfo => ({
  id,
  name,
  time: `2026-11-28T10:00:${id.length < 2 ? '0' : ''}${id.length}Z`,
  auto: false,
  pages: 1,
  bytes: 1,
  missing: [],
  ...extra
});

const list = [
  v('a', 'Approved draft'),
  v('b', 'Before restore', { auto: true }),
  v('c', 'Café launch', { pinned: true }),
  v('d', 'Approved draft', { auto: true, pinned: true })
];

describe('filterVersions (#4626)', () => {
  it('keeps every version for no search and All', () => {
    expect(filterVersions(list, '', 'all')).toEqual(list);
    expect(filterVersions(list, '   ', 'all')).toEqual(list);
  });
  it('splits Named, Automatic and Pinned', () => {
    expect(filterVersions(list, '', 'named').map((x) => x.id)).toEqual(['a', 'c']);
    expect(filterVersions(list, '', 'auto').map((x) => x.id)).toEqual(['b', 'd']);
    expect(filterVersions(list, '', 'pinned').map((x) => x.id)).toEqual(['c', 'd']);
  });
  it('matches names case-insensitively, with spacing and Unicode form ignored', () => {
    expect(filterVersions(list, 'APPROVED', 'all').map((x) => x.id)).toEqual(['a', 'd']);
    expect(filterVersions(list, ' approved   dr', 'all').map((x) => x.id)).toEqual(['a', 'd']);
    expect(filterVersions(list, 'café', 'all').map((x) => x.id)).toEqual(['c']);
  });
  it('combines the search with the filter', () => {
    expect(filterVersions(list, 'approved', 'auto').map((x) => x.id)).toEqual(['d']);
    expect(filterVersions(list, 'nothing', 'all')).toEqual([]);
  });
  it('leaves twin places to the whole list', () => {
    const t = twinsOf(list);
    const shown = filterVersions(list, 'approved', 'auto');
    expect(shown.map((x) => t.get(x.id)?.place)).toEqual(['2 of 2 with this name, oldest first']);
  });
});
