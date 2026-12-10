import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { renderedContent } from '@generator/checks';
import { findContent } from '@shared/find-content';

/** The Journal starter, whose Home shows its posts through Foundation's Posts section, an entry feed (#5299). */
const journal = () => createStarterState('journal', 'Harbor Studio', false);
const home = (s: ReturnType<typeof journal>) => s.pages[s.site.homePageId];

describe('Find and replace on a page that lists a collection’s entries (#5299)', () => {
  it('counts an entry feed’s rows as the entries’ words, not the section design’s', () => {
    const s = journal();
    const rows = renderedContent(s, home(s)).filter((c) => typeof c.value === 'string' && /kitchen/i.test(c.value));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((c) => c.computed && !c.source)).toBe(true);
  });

  it('finds words only a post holds in the post alone, with no locked match on the page listing it', () => {
    const s = journal();
    const post = Object.values(s.collections.journal.entries).find((e) => /plan a kitchen/.test(e.title))!;
    const found = findContent(s, 'kitchen');
    expect(found.filter((m) => m.field.owner.kind !== 'entry')).toEqual([]);
    expect(found.map((m) => m.field.entry?.field)).toEqual(['title', 'body', 'body']);
    expect(found.every((m) => m.field.entry?.entryId === post.id && !m.blocked)).toBe(true);
  });

  it('still finds the Posts section’s own heading on the page, changed there', () => {
    const s = journal();
    const found = findContent(s, 'Latest from the journal');
    expect(found.map((m) => [m.field.where, m.field.section, m.field.label, m.blocked])).toEqual([
      ['Home', 'Posts', 'Heading', undefined]
    ]);
  });
});
