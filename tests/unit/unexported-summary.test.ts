/** How the Export dialog says what changed in the website since its last export (#2137). */
import { describe, expect, it } from 'vitest';
import type { UnexportedChanges } from '@shared/api';
import { namedList, unexportedSentences } from '../../src/renderer/src/lib/unexported';

const changes = (more: Partial<UnexportedChanges>): UnexportedChanges => ({ exportedAt: '2026-09-14T10:42:00.000Z', path: '/exports/site', format: 'folder', pages: [], entries: [], shared: [], ...more });

describe('namedList', () => {
  it('names a few and counts the rest', () => {
    expect(namedList([])).toBe('');
    expect(namedList(['A'])).toBe('A');
    expect(namedList(['A', 'B'])).toBe('A and B');
    expect(namedList(['A', 'B', 'C', 'D'])).toBe('A, B, C and D');
    expect(namedList(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C and 3 more');
  });
});

describe('unexportedSentences', () => {
  it('names pages, entries and shared parts that changed, and those taken off the website', () => {
    const said = unexportedSentences(
      changes({
        pages: [{ id: 'pg_home', title: 'Home' }, { id: 'pg_sale', title: 'Spring sale', removed: true }],
        entries: [{ id: 'en_hours', title: 'Opening hours', collectionId: 'posts', added: true }],
        shared: [{ kind: 'header' }]
      })
    );
    expect(said).toEqual({ changed: 'Changed since then: “Home”, “Opening hours” and the header.', removed: 'Taken off the website: “Spring sale”.' });
  });

  it('names a component and a collection’s settings, and says nothing of what did not happen', () => {
    const said = unexportedSentences(changes({ shared: [{ kind: 'component', id: 'cmp_card', name: 'Price card' }, { kind: 'collection', id: 'posts', name: 'Blog' }, { kind: 'styles' }, { kind: 'media' }] }));
    expect(said).toEqual({ changed: 'Changed since then: the “Price card” component, the “Blog” settings, site styles and the media library.', removed: null });
  });
});
