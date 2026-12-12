/**
 * The order every surface that offers designs shares (#5566, catalogue/design-priority.ts): the catalogue's featured
 * designs in its order, then its themes by rating, the highest first, then its index order, then the themes it doesn't
 * list as they come. Exact numbers, one policy for a theme with no rating, and a theme's kits in their own order.
 */
import { describe, expect, it } from 'vitest';
import { compareDesigns, designKey, designRanks, sortByPriority } from '@catalogue/design-priority';

type Row = { theme: string; kit: string };
const rows = (...pairs: string[]): Row[] => pairs.map((p) => ({ theme: p.split('/')[0], kit: p.split('/')[1] }));
const names = (list: readonly Row[]) => list.map((r) => `${r.theme}/${r.kit}`);
const sorted = (list: readonly Row[], ranks: ReturnType<typeof designRanks>, options?: Parameters<typeof sortByPriority>[3]) =>
  names(sortByPriority(list, ranks, (r) => r, options));

describe('the shared order of designs (#5566)', () => {
  it('puts the higher of two very close ratings first, in either index order', () => {
    for (const themes of [
      [
        { id: 'a', rating: 8.91 },
        { id: 'b', rating: 8.92 }
      ],
      [
        { id: 'b', rating: 8.92 },
        { id: 'a', rating: 8.91 }
      ]
    ]) {
      const ranks = designRanks({ themes, featured: [] });
      expect(sorted(rows('a/one', 'b/one'), ranks)).toEqual(['b/one', 'a/one']);
      expect(sorted(rows('b/one', 'a/one'), ranks)).toEqual(['b/one', 'a/one']);
    }
  });

  it('keeps the index order between equal ratings and among the unrated, the rated (0 too) before the unrated', () => {
    const ranks = designRanks({
      themes: [{ id: 'u1' }, { id: 'a', rating: 7.5 }, { id: 'zero', rating: 0 }, { id: 'u2' }, { id: 'b', rating: 7.5 }],
      featured: []
    });
    const all = rows('u2/one', 'b/one', 'zero/one', 'u1/one', 'a/one', 'own/one');
    // A theme the catalogue doesn't list (installed from a file) comes last, still offered.
    expect(sorted(all, ranks)).toEqual(['a/one', 'b/one', 'zero/one', 'u1/one', 'u2/one', 'own/one']);
  });

  it('is one order, never a cycle: an unrated theme between two close ratings in the index', () => {
    const ranks = designRanks({ themes: [{ id: 'a', rating: 8.91 }, { id: 'u' }, { id: 'b', rating: 8.92 }], featured: [] });
    const all = rows('a/k', 'u/k', 'b/k');
    // Every order they come in gives the same answer, and the comparison is antisymmetric and transitive.
    for (const perm of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0]
    ])
      expect(
        sorted(
          perm.map((i) => all[i]),
          ranks
        )
      ).toEqual(['b/k', 'a/k', 'u/k']);
    for (const x of all)
      for (const y of all) expect(Math.sign(compareDesigns(ranks, x, y))).toBe(-Math.sign(compareDesigns(ranks, y, x)) || 0);
  });

  it('leads with the featured designs in their curated order, whatever their themes’ ratings, then rates the rest', () => {
    const ranks = designRanks({
      themes: [
        { id: 'low', rating: 1 },
        { id: 'high', rating: 9.5 },
        { id: 'mid', rating: 5 }
      ],
      featured: [
        { theme: 'low', kit: 'two' },
        { theme: 'mid', kit: 'one' },
        { theme: 'low', kit: 'one' }
      ]
    });
    const all = rows('low/one', 'low/two', 'low/three', 'high/one', 'high/two', 'mid/one', 'mid/two');
    expect(sorted(all, ranks)).toEqual(['low/two', 'mid/one', 'low/one', 'high/one', 'high/two', 'mid/two', 'low/three']);
    // Among the designs a search finds as closely as each other, the featured order steps aside for the ratings; a
    // theme's kits still keep their own order.
    expect(sorted(all, ranks, { featured: false })).toEqual([
      'high/one',
      'high/two',
      'mid/one',
      'mid/two',
      'low/one',
      'low/two',
      'low/three'
    ]);
    // An order chosen by hand leaves ratings out: its ties keep the featured and index order.
    expect(sorted(all, ranks, { rated: false })).toEqual(['low/two', 'mid/one', 'low/one', 'low/three', 'high/one', 'high/two', 'mid/two']);
  });

  it('reads nothing into a catalogue it doesn’t have, or a rating that isn’t a number', () => {
    const none = designRanks(null);
    expect(sorted(rows('b/one', 'a/one'), none)).toEqual(['b/one', 'a/one']);
    const odd = designRanks({
      themes: [
        { id: 'a', rating: Number.NaN },
        { id: 'b', rating: 3 }
      ],
      featured: []
    });
    expect([...odd.ratings]).toEqual([['b', 3]]);
    expect(designKey('a', 'one')).toBe('a\none');
  });

  it('follows a catalogue that only changes its ratings', () => {
    const before = designRanks({
      themes: [
        { id: 'a', rating: 8.92 },
        { id: 'b', rating: 8.91 }
      ],
      featured: []
    });
    const after = designRanks({
      themes: [
        { id: 'a', rating: 8.91 },
        { id: 'b', rating: 8.92 }
      ],
      featured: []
    });
    const all = rows('a/one', 'b/one');
    expect(sorted(all, before)).toEqual(['a/one', 'b/one']);
    expect(sorted(all, after)).toEqual(['b/one', 'a/one']);
  });
});
