import { describe, expect, it } from 'vitest';
import { archivePartOffered } from '@shared/archive-presets';

describe('archivePartOffered', () => {
  it('offers Categories only for a collection with a categories grouping', () => {
    expect(archivePartOffered({ kind: 'structured' }, 'categories')).toBe(false);
    expect(archivePartOffered({ kind: 'structured', taxonomies: { tags: { terms: [] } } }, 'categories')).toBe(false);
    expect(archivePartOffered({ taxonomies: { categories: { terms: [] } } }, 'categories')).toBe(true);
    expect(archivePartOffered({ kind: 'structured', taxonomies: { categories: { terms: [] } } }, 'categories')).toBe(true);
  });
  it('leaves the other parts as they were', () => {
    expect(archivePartOffered({ kind: 'structured' }, 'excerpt')).toBe(true);
    expect(archivePartOffered({ kind: 'structured' }, 'date')).toBe(false);
    expect(archivePartOffered({}, 'author')).toBe(true);
  });
});
