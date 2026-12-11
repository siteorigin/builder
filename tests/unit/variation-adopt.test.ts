/**
 * Choosing what to take from a design variation (#5177, src/renderer/src/lib/variation-adopt.ts): the review's changes
 * that can be picked, the ticks on them, the pick adopting is asked for, and what the editor says once it is applied.
 */
import { describe, expect, it } from 'vitest';
import type { DesignDiff, SectionChange } from '@shared/design-diff';
import {
  NO_PICKS,
  adoptRows,
  appliedMessage,
  bringsMessage,
  comparisonNote,
  groupCount,
  groupState,
  groupTickable,
  keptPicks,
  pickOf,
  pickedCount,
  sectionHint,
  toggleGroup,
  togglePage,
  toggleSection,
  toggleStyle,
  removedNote,
  sideHint,
  wholeOnlyMessage
} from '../../src/renderer/src/lib/variation-adopt';
import type { VariationSides } from '@shared/variation-adopt';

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
        { id: 'n_gone', label: 'Banner', change: 'removed', index: 3, components: [], edits: 0 },
        { id: 'n_shifted', label: 'Testimonials', change: 'moved', index: 4, components: [], edits: 3 },
        {
          id: 'n_restyled',
          label: 'Team',
          change: 'moved',
          index: 5,
          components: [{ id: 'n_card', label: 'Card', definitionId: 'c_card', change: 'added' }],
          edits: 0
        }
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
    // Both sides with a dark palette: a colour's dark change is its own.
    const both = adoptRows({ ...DIFF, colorScheme: { before: 'toggle', after: 'system' } });
    expect(both.styles.map((g) => [g.label, g.styles.map((s) => [s.id, s.changes.length]), g.colorScheme])).toEqual([
      [
        'Colors',
        [
          ['color.brand', 2],
          ['color.accent', 1]
        ],
        { before: 'toggle', after: 'system' }
      ],
      ['Typography', [['font.display', 1]], undefined]
    ]);
    // A page the branch removed is left as it is; so is a section it removed or only moved. One it moved and changed is
    // offered, and one it removed is listed as going with the whole page alone.
    const rows = adoptRows(DIFF);
    expect(rows.pages.map((r) => [r.page.id, r.sections.map((s) => s.id), r.removed.map((s) => s.id)])).toEqual([
      ['p_home', ['n_hero', 'n_new', 'n_shifted', 'n_restyled'], ['n_gone']],
      ['p_faq', [], []]
    ]);
  });

  it('leaves the dark colours a palette turned on or off changes to the palettes, not to each colour', () => {
    // One palette on the canvas, light and dark in the variation: Brand's dark change is the palettes'.
    const colors = adoptRows(DIFF).styles[0];
    expect(colors.styles.map((s) => [s.id, s.changes.map((c) => c.scheme ?? 'light')])).toEqual([
      ['color.brand', ['light']],
      ['color.accent', ['light']]
    ]);
    expect(colors.colorScheme).toEqual({ before: 'single', after: 'system' });
    // A colour whose only change is its dark one is not offered on its own then.
    const darkOnly: DesignDiff = {
      ...DIFF,
      tokens: {
        ...DIFF.tokens,
        color: [{ id: 'color.ink', label: 'Ink', group: 'color', scheme: 'dark', before: '#000000', after: '#eeeeee' }]
      }
    };
    expect(adoptRows(darkOnly).styles[0].styles).toEqual([]);
    // Turned off in the variation, the same.
    const off = adoptRows({ ...DIFF, colorScheme: { before: 'system', after: 'single' } }).styles[0];
    expect(off.styles.map((s) => [s.id, s.changes.map((c) => c.scheme ?? 'light')])).toEqual([
      ['color.brand', ['light']],
      ['color.accent', ['light']]
    ]);
    expect(adoptRows({ ...darkOnly, colorScheme: { before: 'system', after: 'single' } }).styles[0].styles).toEqual([]);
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
    // A review that finds the branch on another theme now lets go of every style ticked, palettes included.
    expect(pickOf(keptPicks({ ...picks, colorScheme: true }, adoptRows(DIFF), true))).toEqual({
      pages: ['p_faq'],
      sections: [{ pageId: 'p_home', sectionId: 'n_new' }]
    });
  });

  it('says what the ticked changes bring before they are applied', () => {
    expect(bringsMessage(undefined)).toBeNull();
    expect(bringsMessage({ components: [], media: [], styles: [] })).toBeNull();
    expect(bringsMessage({ components: ['Section'], media: ['shore', 'reef'], styles: ['Brand'] })).toBe(
      'They also bring what they need: the “Section” component, “shore” from the media library, “reef” from the media library and the “Brand” style.'
    );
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

describe('telling changed sections apart (#5407)', () => {
  const section = (over: Partial<SectionChange>): SectionChange => ({
    id: 'n_hero',
    label: 'Hero',
    change: 'modified',
    index: 0,
    components: [],
    edits: 0,
    ...over
  });

  it('says what of the placement a section is changed, by its properties’ names, never by its own name again', () => {
    const own = { id: 'n_hero', label: 'Hero', definitionId: 'c_hero', change: 'modified' as const };
    // One property: as it now reads, so two sections with the same change tell apart.
    expect(sectionHint(section({ components: [{ ...own, props: [{ name: 'heading', before: '"Hi"', after: '"Hello"' }] }] }))).toBe(
      'Heading now “Hello”'
    );
    expect(sectionHint(section({ components: [{ ...own, props: [{ name: 'columns', before: '2', after: '3' }] }] }))).toBe(
      'Columns changed'
    );
    expect(
      sectionHint(
        section({ components: [{ ...own, props: [{ name: 'heading' }, { name: 'ctaLabel' }, { name: 'image' }], moreProps: 2 }] })
      )
    ).toBe('Heading, cta label and 3 more changed');
    expect(sectionHint(section({ components: [{ ...own, variantChoices: [{ name: 'tone' }], variants: true }] }))).toBe('Tone changed');
    expect(sectionHint(section({ components: [{ ...own, styles: true }] }))).toBe('Styles changed');
    expect(sectionHint(section({ components: [{ ...own, settings: true }] }))).toBe('Settings changed');
    // Its label is the section's own, whichever component it is now.
    expect(sectionHint(section({ components: [{ ...own, replaced: { from: 'c_old' } }] }))).toBe('Component replaced');
  });

  it('names the components changed inside a section and counts its other edits', () => {
    const inner = (id: string, label: string, change: 'added' | 'removed' | 'modified', more = {}) => ({
      id,
      label,
      definitionId: `c_${id}`,
      change,
      ...more
    });
    expect(
      sectionHint(
        section({
          components: [
            inner('n_heading', 'Heading', 'modified', { props: [{ name: 'text' }] }),
            inner('n_button', 'Button', 'modified', { styles: true }),
            inner('n_gallery', 'Gallery', 'added'),
            inner('n_card', 'Card', 'modified', { moved: true }),
            inner('n_quote', 'Quote', 'removed')
          ],
          edits: 2
        })
      )
    ).toBe('Gallery added, Heading and Button changed, Card moved here, Quote removed, 2 other edits');
    expect(sectionHint(section({ edits: 1 }))).toBe('1 edit');
    expect(sectionHint(section({ edits: 3 }))).toBe('3 edits');
    // A move alone isn't said: picked on its own, a section's changes apply where it is here.
    expect(sectionHint(section({ change: 'moved', edits: 0 }))).toBeNull();
    expect(sectionHint(section({ change: 'moved', edits: 3 }))).toBe('3 edits');
  });
});

describe('what only the whole design changes (#5407)', () => {
  it('names it beside the changes the list offers, and points to applying the whole design to the open branch', () => {
    expect(wholeOnlyMessage('Coastal', 'Bold', [], false)).toBeNull();
    expect(
      wholeOnlyMessage(
        'Coastal',
        'Bold',
        [{ kind: 'header' }, { kind: 'footer' }, { kind: 'globalCss' }, { kind: 'removedPages', names: ['About'] }],
        false
      )
    ).toBe(
      '“Coastal” also changes the shared header and footer and the custom CSS, and removes the “About” page. Those changes can’t be picked here: to apply them to “Bold” with the rest, choose Apply whole design… in its Use menu.'
    );
    expect(wholeOnlyMessage('Coastal', 'Bold', [{ kind: 'footer' }, { kind: 'media' }, { kind: 'authors' }], false)).toBe(
      '“Coastal” also changes the shared footer, the media library and author profiles. Those changes can’t be picked here: to apply them to “Bold” with the rest, choose Apply whole design… in its Use menu.'
    );
    expect(wholeOnlyMessage('Coastal', 'Bold', [{ kind: 'removedPages', names: ['About'] }], false)).toBe(
      '“Coastal” also removes the “About” page. Those changes can’t be picked here: to apply them to “Bold” with the rest, choose Apply whole design… in its Use menu.'
    );
  });

  it('says what only the whole design changes in place of a list with nothing to pick', () => {
    expect(
      wholeOnlyMessage(
        'Coastal',
        'Bold',
        [
          { kind: 'components', names: ['Promo', 'Card'] },
          { kind: 'media', names: ['shore'] },
          { kind: 'pageSettings', names: ['Home'] },
          { kind: 'pageOrder' }
        ],
        true
      )
    ).toBe(
      'Nothing here can be picked on its own: “Coastal” changes the “Promo” and “Card” components, “shore” in the media library, the settings of the “Home” page and the order of the pages. To apply those changes to “Bold”, choose Apply whole design… in its Use menu.'
    );
    expect(wholeOnlyMessage('Coastal', 'Bold', [{ kind: 'removedPages', names: ['About', 'Team'] }], true)).toBe(
      'Nothing here can be picked on its own: “Coastal” removes the “About” and “Team” pages. To apply those changes to “Bold”, choose Apply whole design… in its Use menu.'
    );
  });
});

/**
 * The variation changed Accent and the Hero section, the open branch Brand and the palettes since the two branched, and
 * both changed the display font and the Testimonials section; Home's settings changed on the open branch too.
 */
const SIDES: VariationSides = {
  tokens: { 'color.brand': 'destination', 'color.accent': 'source', 'font.display': 'both' },
  colorScheme: 'destination',
  pages: {
    p_home: {
      side: 'both',
      sections: { n_hero: 'source', n_new: 'source', n_shifted: 'both', n_restyled: 'destination', n_gone: 'source' }
    },
    p_faq: { side: 'source', sections: {} }
  }
};

describe('choosing changes made since two branches started (#5437)', () => {
  it('ticks only the variation’s own changes when a kind of style is ticked whole, never one made on the open branch', () => {
    const rows = adoptRows(DIFF, SIDES);
    const [colors, type] = rows.styles;
    expect(colors.styles.map((s) => [s.id, s.side])).toEqual([
      ['color.brand', 'destination'],
      ['color.accent', 'source']
    ]);
    expect(colors.colorScheme?.side).toBe('destination');
    // All colours takes Accent alone: Brand and the palettes, changed on the open branch, stay as they are.
    const all = toggleGroup(colors, NO_PICKS);
    expect([...all.tokens]).toEqual(['color.accent']);
    expect(all.colorScheme).toBe(false);
    expect(groupState(colors, all)).toBe('all');
    expect(groupCount(colors, all)).toEqual({ on: 1, total: 3 });
    // Brand ticked on its own as well: cleared whole, the group leaves it ticked, as the author chose it.
    const brand = toggleStyle(all, 'color.brand');
    expect(groupState(colors, brand)).toBe('all');
    const cleared = toggleGroup(colors, brand);
    expect([...cleared.tokens]).toEqual(['color.brand']);
    expect(groupState(colors, cleared)).toBe('some');
    // A kind whose only change was made on both branches can't be ticked whole: its change is ticked on its own.
    expect(groupTickable(type)).toBe(false);
    expect(toggleGroup(type, NO_PICKS)).toEqual(NO_PICKS);
    expect(groupTickable(colors)).toBe(true);
    // Pages and sections say which branch changed them.
    expect(rows.pages.map((r) => [r.page.id, r.side, r.sections.map((sec) => r.sides?.[sec.id])])).toEqual([
      ['p_home', 'both', ['source', 'source', 'both', 'destination']],
      ['p_faq', 'source', []]
    ]);
  });

  it('ticks every change of a kind when the review couldn’t tell which branch made it', () => {
    const colors = adoptRows(DIFF).styles[0];
    expect(groupTickable(colors)).toBe(true);
    const all = toggleGroup(colors, NO_PICKS);
    expect([...all.tokens]).toEqual(['color.brand', 'color.accent']);
    expect(all.colorScheme).toBe(true);
  });

  it('lets go of a tick on a change that is now made on the open branch as well, and keeps the rest', () => {
    const before = adoptRows(DIFF, SIDES);
    const ticked = toggleSection(
      toggleSection(toggleStyle(toggleStyle(NO_PICKS, 'color.accent'), 'color.brand'), 'p_home', 'n_hero'),
      'p_home',
      'n_shifted'
    );
    // Accent and Hero were edited here too since they were ticked.
    const now = adoptRows(DIFF, {
      ...SIDES,
      tokens: { ...SIDES.tokens, 'color.accent': 'both' },
      pages: { ...SIDES.pages, p_home: { ...SIDES.pages.p_home, sections: { ...SIDES.pages.p_home.sections, n_hero: 'both' } } }
    });
    const kept = keptPicks(ticked, now, false, before);
    expect([...kept.tokens]).toEqual(['color.brand']);
    expect([...kept.sections]).toEqual(['p_home\nn_shifted']);
    // With nothing to compare with, what is still listed stays ticked.
    expect([...keptPicks(ticked, now).tokens].sort()).toEqual(['color.accent', 'color.brand']);
    // A change of the open branch's ticked on its own, then changed there again: the tick is for the old change.
    const again: DesignDiff = {
      ...DIFF,
      tokens: {
        ...DIFF.tokens,
        color: DIFF.tokens.color.map((t) => (t.id === 'color.brand' && !t.scheme ? { ...t, before: '#000000' } : t))
      }
    };
    expect([...keptPicks(ticked, adoptRows(again, SIDES), false, before).tokens]).toEqual(['color.accent']);
    // The palettes and a whole page ticked, then made on the open branch too: let go; still the variation's: kept.
    const whole = { ...togglePage(NO_PICKS, 'p_faq'), colorScheme: true };
    const fromHere: VariationSides = {
      ...SIDES,
      colorScheme: 'source',
      pages: { ...SIDES.pages, p_faq: { side: 'source', sections: {} } }
    };
    const was = adoptRows(DIFF, fromHere);
    const both: VariationSides = { ...fromHere, colorScheme: 'both', pages: { ...fromHere.pages, p_faq: { side: 'both', sections: {} } } };
    expect(keptPicks(whole, adoptRows(DIFF, both), false, was)).toMatchObject({ colorScheme: false, pages: new Set() });
    expect(keptPicks(whole, was, false, was)).toMatchObject({ colorScheme: true, pages: new Set(['p_faq']) });
  });

  it('ticks a kind whose only change of the variation’s own is the palettes', () => {
    const colors = adoptRows(DIFF, { ...SIDES, colorScheme: 'source', tokens: { ...SIDES.tokens, 'color.accent': 'both' } }).styles[0];
    expect(groupTickable(colors)).toBe(true);
    const all = toggleGroup(colors, NO_PICKS);
    expect(all.colorScheme).toBe(true);
    expect([...all.tokens]).toEqual([]);
    expect(toggleGroup(colors, all).colorScheme).toBe(false);
  });

  it('says what ticking a change made on the open branch does, and how the two designs were compared', () => {
    expect(sideHint('source', 'Bold')).toBeNull();
    expect(sideHint(undefined, 'Bold')).toBeNull();
    expect(sideHint('destination', 'Bold')).toBe('Changed only in “Bold”. Ticked, it goes back to how both started.');
    expect(sideHint('both', 'Bold', 'page')).toBe('Changed in “Bold” too. Ticked, this version of the page replaces those changes.');
    expect(sideHint('destination', 'Bold', 'page')).toBe('Changed only in “Bold”. Ticked, the page goes back to how both started.');
    expect(removedNote('destination', 'Bold')).toBe('Added in “Bold”. Ticking the whole page removes it.');
    expect(removedNote('both', 'Bold')).toBe('Changed in “Bold”. Ticking the whole page removes it.');
    expect(removedNote('source', 'Bold')).toBe('Goes only with the whole page');
    const rows = adoptRows(DIFF, SIDES);
    expect(comparisonNote('Coastal', 'Bold', rows, SIDES)).toBe(
      'Changes made in “Bold” since the two branched are marked. Ticking a whole kind of style leaves them out, so they stay unless ticked one at a time.'
    );
    expect(comparisonNote('Coastal', 'Bold', adoptRows(DIFF), undefined)).toMatch(
      /^“Coastal” and “Bold” can’t be compared from a starting design both share, so this compares their designs as they are now\./
    );
    const onlyHere: VariationSides = {
      tokens: { 'color.brand': 'destination', 'color.accent': 'destination', 'font.display': 'destination' },
      colorScheme: 'destination',
      pages: {
        p_home: {
          side: 'destination',
          sections: { n_hero: 'destination', n_new: 'destination', n_shifted: 'destination', n_restyled: 'destination' }
        },
        p_faq: { side: 'destination', sections: {} }
      }
    };
    expect(comparisonNote('Coastal', 'Bold', adoptRows(DIFF, onlyHere), onlyHere)).toMatch(/^“Coastal” hasn’t changed any of this since/);
    const allSource: VariationSides = { tokens: {}, pages: {} };
    expect(comparisonNote('Coastal', 'Bold', adoptRows(DIFF, allSource), allSource)).toBeNull();
    // Nothing listed: nothing to say.
    expect(comparisonNote('Coastal', 'Bold', { styles: [], pages: [] }, undefined)).toBeNull();
  });
});
