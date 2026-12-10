/**
 * Choosing what to take from a design variation (#5177, src/renderer/src/lib/variation-adopt.ts): the review's changes
 * that can be picked, the ticks on them, the pick adopting is asked for, and what the editor says once it is applied.
 */
import { describe, expect, it } from 'vitest';
import type { DesignDiff } from '@shared/design-diff';
import {
  NO_PICKS,
  adoptRows,
  appliedMessage,
  groupState,
  keptPicks,
  pickOf,
  pickedCount,
  toggleGroup,
  togglePage,
  toggleSection,
  toggleStyle
} from '../../src/renderer/src/lib/variation-adopt';

const DIFF: DesignDiff = {
  colorScheme: { before: 'single', after: 'system' },
  tokens: {
    color: [
      { id: 'color.brand', label: 'Brand', group: 'color', before: '#123456', after: '#0b3d2e' },
      { id: 'color.brand', label: 'Brand', group: 'color', scheme: 'dark', before: '#222222', after: '#88ccaa' },
      { id: 'color.accent', label: 'Accent', group: 'color', before: '#aaaaaa', after: '#e07a1f' }
    ],
    typography: [
      {
        id: 'font.display',
        label: 'Display',
        group: 'font',
        before: 'Inter, sans-serif',
        after: 'Fraunces, serif',
        family: { before: 'Inter', after: 'Fraunces' }
      }
    ],
    spacing: [],
    shape: []
  },
  pages: [
    {
      id: 'p_home',
      title: 'Home',
      route: '/',
      change: 'modified',
      sections: [
        { id: 'n_hero', label: 'Hero', change: 'modified', index: 0, components: [], edits: 2 },
        { id: 'n_new', label: 'Pricing', change: 'added', index: 1, components: [], edits: 0 },
        { id: 'n_moved', label: 'Footer note', change: 'moved', index: 2, components: [], edits: 0 },
        { id: 'n_gone', label: 'Banner', change: 'removed', index: 3, components: [], edits: 0 }
      ]
    },
    { id: 'p_faq', title: 'FAQ', route: '/faq/', change: 'added', sections: [] },
    { id: 'p_old', title: 'Old', route: '/old/', change: 'removed', sections: [] }
  ],
  definitions: [],
  counts: { color: 3, typography: 1, spacing: 0, shape: 0, pages: 3, sections: 4, components: 0 }
};

describe('choosing changes from a variation (#5177)', () => {
  it('lists each changed style once with its light and dark changes, and the pages and sections that can be taken', () => {
    const rows = adoptRows(DIFF);
    expect(rows.styles.map((g) => [g.label, g.styles.map((s) => [s.id, s.changes.length]), g.colorScheme])).toEqual([
      [
        'Colors',
        [
          ['color.brand', 2],
          ['color.accent', 1]
        ],
        { before: 'single', after: 'system' }
      ],
      ['Typography', [['font.display', 1]], undefined]
    ]);
    // A page the branch removed is left as it is; so is a section it removed or only moved.
    expect(rows.pages.map((r) => [r.page.id, r.sections.map((s) => s.id)])).toEqual([
      ['p_home', ['n_hero', 'n_new']],
      ['p_faq', []]
    ]);
  });

  it('ticks a kind of style whole, palettes included, and clears it when it was all ticked', () => {
    const colors = adoptRows(DIFF).styles[0];
    expect(groupState(colors, NO_PICKS)).toBe('none');
    const some = toggleStyle(NO_PICKS, 'color.accent');
    expect(groupState(colors, some)).toBe('some');
    const all = toggleGroup(colors, some);
    expect(groupState(colors, all)).toBe('all');
    expect(pickOf(all)).toEqual({ tokens: ['color.accent', 'color.brand'], colorScheme: true });
    expect(groupState(colors, toggleGroup(colors, all))).toBe('none');
  });

  it('asks for a page whole and none of its sections, counting it once', () => {
    let picks = toggleSection(NO_PICKS, 'p_home', 'n_hero');
    picks = toggleSection(picks, 'p_home', 'n_new');
    expect(pickOf(picks)).toEqual({
      sections: [
        { pageId: 'p_home', sectionId: 'n_hero' },
        { pageId: 'p_home', sectionId: 'n_new' }
      ]
    });
    expect(pickedCount(picks)).toBe(2);
    picks = togglePage(picks, 'p_home');
    expect(pickOf(picks)).toEqual({ pages: ['p_home'] });
    expect(pickedCount(picks)).toBe(1);
  });

  it('lets go of a tick on what a fresh review no longer lists', () => {
    let picks = toggleStyle(NO_PICKS, 'color.brand');
    picks = toggleSection(togglePage(picks, 'p_faq'), 'p_home', 'n_new');
    const smaller: DesignDiff = { ...DIFF, colorScheme: undefined, tokens: { ...DIFF.tokens, color: [] }, pages: [DIFF.pages[0]] };
    expect(pickOf(keptPicks({ ...picks, colorScheme: true }, adoptRows(smaller)))).toEqual({
      sections: [{ pageId: 'p_home', sectionId: 'n_new' }]
    });
  });

  it('says what came with the changes applied', () => {
    expect(appliedMessage('Coastal', true)).toBe('Applied the design of “Coastal”.');
    expect(appliedMessage('Coastal', false, { components: [], media: [], styles: [] })).toBe('Applied changes from “Coastal”.');
    expect(appliedMessage('Coastal', false, { components: ['Section'], media: ['shore'], styles: [] })).toBe(
      'Applied changes from “Coastal”, with what they need: the “Section” component and “shore” from the media library.'
    );
    expect(appliedMessage('Coastal', false, { components: ['A', 'B'], media: ['c'], styles: ['Brand'] })).toBe(
      'Applied changes from “Coastal”, with what they need: the “A” component, the “B” component and 2 more.'
    );
  });
});
