/**
 * Structural design diffs (#5171, src/engine/design-diff.ts): what two design states differ in, token values resolved,
 * pages, sections and the components placed in them, worked out from the documents alone.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { InstanceNode, PageDoc, ProjectState, TokenDef } from '@shared/types';
import { changeCount, PROP_PREVIEWS } from '@shared/design-diff';
import { designSwatches, diffDesign, propText, type DesignSide } from '../../src/engine/design-diff';

const starter = () => createStarterState('business', 'Diffs', false);
const sideOf = (s: ProjectState): DesignSide => ({
  site: s.site,
  tokens: s.tokens,
  themeLock: s.themeLock,
  pages: s.pages,
  components: s.components
});
/** A copy of `s` with `edit` made to it, documents and all. */
const edited = (s: ProjectState, edit: (s: ProjectState) => void) => {
  const next = structuredClone(s);
  edit(next);
  return next;
};
const home = (s: ProjectState) => s.pages[s.site.pageOrder[0]];
const sectionAt = (s: ProjectState, i: number) => home(s).nodes[home(s).rootIds[i]] as InstanceNode;

describe('structural design diffs (#5171)', () => {
  it('says when only the site’s own stylesheet differs, so the branch is never shown unchanged (#5178)', () => {
    const s = starter();
    const styled = edited(s, (n) => void (n.site.globalCss = '.so-button:hover { filter: brightness(0.9); }'));
    const diff = diffDesign(sideOf(s), sideOf(styled));
    expect(diff.globalCss).toBe(true);
    expect(changeCount(diff.counts)).toBe(0);
    expect(diffDesign(sideOf(s), sideOf(structuredClone(s))).globalCss).toBeUndefined();
  });

  it('finds nothing between two states that look the same, documents shared or copied', () => {
    const s = starter();
    for (const diff of [diffDesign(sideOf(s), sideOf(s)), diffDesign(sideOf(s), sideOf(structuredClone(s)))]) {
      expect(changeCount(diff.counts)).toBe(0);
      expect(diff.pages).toEqual([]);
      expect(diff.definitions).toEqual([]);
      expect(diff.theme).toBeUndefined();
      expect(Object.values(diff.tokens).flat()).toEqual([]);
    }
    // A token set to the value the theme gives it already looks the same.
    const same = edited(s, (n) => (n.tokens.overrides['color.brand'] = '#1f5a4c'));
    expect(changeCount(diffDesign(sideOf(s), sideOf(same)).counts)).toBe(0);
  });

  it('reports colours with their values before and after, links followed, hex and OKLCH alike', () => {
    const s = starter();
    const next = edited(s, (n) => {
      n.tokens.overrides['color.brand'] = 'oklch(0.62 0.19 29)';
      n.tokens.overrides['color.accent'] = '#FF00AA';
      // Following another colour: its value is that colour's.
      n.tokens.overrides['color.text'] = { token: 'color.accent' };
    });
    const diff = diffDesign(sideOf(s), sideOf(next));
    expect(byId(diff.tokens.color)).toEqual([
      { id: 'color.accent', label: expect.any(String), group: 'color', before: '#d98f48', after: '#FF00AA' },
      { id: 'color.brand', label: expect.any(String), group: 'color', before: '#1f5a4c', after: 'oklch(0.62 0.19 29)' },
      { id: 'color.text', label: expect.any(String), group: 'color', before: '#191a18', after: '#FF00AA' }
    ]);
    expect(diff.counts).toMatchObject({ color: 3, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 });
    expect(changeCount(diff.counts)).toBe(3);

    // A colour of the site's own that the branch removed is listed with nothing after it.
    const own = edited(s, (n) => n.tokens.custom.push({ id: 'color.custom', label: 'Custom', group: 'color', value: '#abcdef' }));
    expect(diffDesign(sideOf(own), sideOf(s)).tokens.color).toEqual([
      { id: 'color.custom', label: 'Custom', group: 'color', before: '#abcdef', after: null }
    ]);

    // A colour that follows one the branch changed changes with it.
    const brandLinked = edited(s, (n) => (n.tokens.overrides['color.focus'] = { token: 'color.brand' }));
    const relinked = edited(brandLinked, (n) => (n.tokens.overrides['color.brand'] = '#000000'));
    expect(byId(diffDesign(sideOf(brandLinked), sideOf(relinked)).tokens.color).map((t) => [t.id, t.after])).toEqual([
      ['color.brand', '#000000'],
      ['color.focus', '#000000']
    ]);

    // A link to a style that is gone says so, never shows as a removed token.
    const broken = edited(s, (n) => (n.tokens.overrides['color.brand'] = { token: 'color.gone' }));
    expect(diffDesign(sideOf(s), sideOf(broken)).tokens.color).toEqual([
      expect.objectContaining({ id: 'color.brand', before: '#1f5a4c', after: 'missing style color.gone' })
    ]);
  });

  it('reports the dark palette’s colours apart, once visitors can see it', () => {
    const s = edited(starter(), (n) => {
      n.tokens.colorSchemeMode = 'system';
      n.tokens.darkOverrides = { 'color.brand': '#88ccbb' };
    });
    const next = edited(s, (n) => (n.tokens.darkOverrides!['color.brand'] = '#aaddee'));
    expect(diffDesign(sideOf(s), sideOf(next)).tokens.color).toEqual([
      expect.objectContaining({ id: 'color.brand', scheme: 'dark', before: '#88ccbb', after: '#aaddee' })
    ]);
    // Turned on with a dark palette kept from before: dark-mode visitors now see it in place of the light colours.
    const off = edited(s, (n) => (n.tokens.colorSchemeMode = 'single'));
    const on = diffDesign(sideOf(off), sideOf(s));
    expect(on.colorScheme).toEqual({ before: 'single', after: 'system' });
    expect(on.tokens.color).toEqual([expect.objectContaining({ id: 'color.brand', scheme: 'dark', before: '#1f5a4c', after: '#88ccbb' })]);
    expect(on.counts.color).toBe(2);
    // And off again, with a toggle on the other side.
    const toggled = edited(s, (n) => (n.tokens.colorSchemeMode = 'toggle'));
    expect(diffDesign(sideOf(toggled), sideOf(off)).tokens.color).toEqual([
      expect.objectContaining({ id: 'color.brand', scheme: 'dark', before: '#88ccbb', after: '#1f5a4c' })
    ]);
    // Hidden from visitors (one palette), the dark palette is no change of the site's look.
    const single = edited(next, (n) => (n.tokens.colorSchemeMode = 'single'));
    const singleBefore = edited(s, (n) => (n.tokens.colorSchemeMode = 'single'));
    expect(diffDesign(sideOf(singleBefore), sideOf(single)).tokens.color).toEqual([]);
  });

  it('reports fonts and the text styles that follow them, with their families, as typography', () => {
    const s = starter();
    const next = edited(s, (n) => {
      n.tokens.overrides['font.display'] = "'Playfair Display', Georgia, serif";
      n.tokens.overrides['text.body'] = {
        family: { token: 'font.body' },
        size: '1.125rem',
        lineHeight: '1.7',
        weight: 400,
        tracking: '0em'
      };
    });
    const diff = diffDesign(sideOf(s), sideOf(next));
    const typography = Object.fromEntries(diff.tokens.typography.map((t) => [t.id, t]));
    expect(typography['font.display']).toMatchObject({
      group: 'font',
      before: "'Fraunces Variable', 'Fraunces', Georgia, 'Times New Roman', serif",
      after: "'Playfair Display', Georgia, serif",
      family: { before: 'Fraunces Variable', after: 'Playfair Display' }
    });
    // Every text style set in the display font changes with it, as the site shows it.
    for (const id of ['text.display', 'text.h1', 'text.h2', 'text.stat'])
      expect(typography[id]).toMatchObject({ group: 'text', family: { before: 'Fraunces Variable', after: 'Playfair Display' } });
    expect(typography['text.display'].after).toBe('Playfair Display 480 clamp(2.6rem, 1.4rem + 4.4vw, 4.5rem)/1.03 -0.025em');
    // The pairing whole (#5174): the body font it kept beside the display font it changed.
    expect(diff.fontFamilies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'font.display', before: 'Fraunces Variable', after: 'Playfair Display' }),
        expect.objectContaining({ id: 'font.body', before: 'Inter Variable', after: 'Inter Variable' })
      ])
    );
    // Only when a family changed.
    const colour = edited(s, (n) => (n.tokens.overrides['color.brand'] = '#ff3366'));
    expect(diffDesign(sideOf(s), sideOf(colour)).fontFamilies).toBeUndefined();
    // A text style whose metrics changed, in the same font.
    expect(typography['text.body']).toMatchObject({
      before: 'Inter Variable 400 1rem/1.625 -0.011em',
      after: 'Inter Variable 400 1.125rem/1.7',
      family: { before: 'Inter Variable', after: 'Inter Variable' }
    });
    expect(typography['text.h3']).toBeUndefined();

    // A font that follows another: the display styles' family is the body's now, two links away.
    const linked = edited(s, (n) => (n.tokens.overrides['font.display'] = { token: 'font.body' }));
    const hop = Object.fromEntries(diffDesign(sideOf(s), sideOf(linked)).tokens.typography.map((t) => [t.id, t]));
    expect(hop['text.display'].family).toEqual({ before: 'Fraunces Variable', after: 'Inter Variable' });
    // OpenType features alone are a change that shows.
    const metrics = { family: { token: 'font.body' }, size: '1rem', lineHeight: '1.625', weight: 400, tracking: '-0.011em' };
    const plain = edited(s, (n) => (n.tokens.overrides['text.body'] = metrics));
    const features = edited(s, (n) => (n.tokens.overrides['text.body'] = { ...metrics, features: '"tnum" 1' }));
    expect(changeCount(diffDesign(sideOf(s), sideOf(plain)).counts)).toBe(0);
    const [tnum] = diffDesign(sideOf(plain), sideOf(features)).tokens.typography;
    expect(tnum.id).toBe('text.body');
    expect(tnum.after).toContain('features "tnum" 1');
    expect(tnum.after).not.toBe(tnum.before);
    expect(diff.counts.typography).toBe(diff.tokens.typography.length);
    expect(diff.counts.color).toBe(0);

    // The swatches name the font changed to, once, and the colours shown are the head's main ones, none changed.
    const swatches = designSwatches(diff, sideOf(next));
    expect(swatches.fonts).toEqual(['Playfair Display']);
    expect(swatches.colors).toEqual([
      { id: 'color.brand', value: '#1f5a4c', changed: false },
      { id: 'color.accent', value: '#d98f48', changed: false },
      { id: 'color.background', value: '#fbfaf7', changed: false },
      { id: 'color.text', value: '#191a18', changed: false }
    ]);
  });

  it('groups spacing and widths, and corners, shadows and borders, by domain', () => {
    const s = starter();
    const next = edited(s, (n) => {
      n.tokens.overrides['space.lg'] = '28px';
      n.tokens.overrides['container.content'] = '1280px';
      n.tokens.overrides['radius.pill'] = '8px';
      n.tokens.overrides['shadow.md'] = 'none';
      n.tokens.overrides['border.default'] = '2px dashed red';
    });
    const diff = diffDesign(sideOf(s), sideOf(next));
    // grid.gutter follows space.lg, and radius.button follows radius.pill.
    expect(diff.tokens.spacing.map((t) => [t.id, t.before, t.after]).sort()).toEqual(
      [
        ['container.content', '1200px', '1280px'],
        ['grid.gutter', '24px', '28px'],
        ['space.lg', '24px', '28px']
      ].sort()
    );
    expect(diff.tokens.shape.map((t) => [t.id, t.before, t.after]).sort()).toEqual(
      [
        ['border.default', '1px solid var(--so-color-border)', '2px dashed red'],
        ['radius.button', '999px', '8px'],
        ['radius.pill', '999px', '8px'],
        ['shadow.md', '0 10px 30px -12px rgb(20 24 22 / 0.18), 0 2px 6px rgb(20 24 22 / 0.05)', 'none']
      ].sort()
    );
    expect(diff.counts).toMatchObject({ spacing: 3, shape: 4, color: 0, typography: 0 });
  });

  it('puts the colours a branch changed first in its swatches, then its main ones, each once', () => {
    const s = starter();
    const next = edited(s, (n) => {
      n.tokens.overrides['color.focus'] = '#123456';
      n.tokens.overrides['color.brand'] = '#123456';
      n.tokens.overrides['color.error'] = '#654321';
      n.tokens.overrides['color.muted'] = { token: 'color.gone' };
    });
    const swatches = designSwatches(diffDesign(sideOf(s), sideOf(next)), sideOf(next));
    // Changed first, in the theme's order, each value once; a colour that can't be followed is never a swatch.
    expect(swatches.colors).toEqual([
      { id: 'color.brand', value: '#123456', changed: true },
      { id: 'color.error', value: '#654321', changed: true },
      { id: 'color.accent', value: '#d98f48', changed: false },
      { id: 'color.background', value: '#fbfaf7', changed: false }
    ]);
    expect(swatches.counts.color).toBe(4);
    // At most SWATCH_COLORS, all of them changed when the branch changed that many.
    const many = edited(s, (n) => {
      ['color.background', 'color.surface', 'color.text', 'color.muted', 'color.brand'].forEach(
        (id, i) => (n.tokens.overrides[id] = `#00000${i}`)
      );
    });
    expect(designSwatches(diffDesign(sideOf(s), sideOf(many)), sideOf(many)).colors.map((c) => c.changed)).toEqual([
      true,
      true,
      true,
      true
    ]);
  });

  it('reports pages added, removed, renamed and given another address, and pages that are the same as none', () => {
    const s = starter();
    const [first, second, third] = s.site.pageOrder;
    const page = (id: string, title: string, route: string): PageDoc => ({
      ...structuredClone(home(s)),
      id,
      title,
      route
    });
    const next = edited(s, (n) => {
      n.pages[first].title = 'Welcome';
      n.pages[second].route = '/about-us';
      delete n.pages[third];
      n.pages.pg_new1 = page('pg_new1', 'Pricing', '/pricing');
      n.pages.pg_new2 = page('pg_new2', 'Careers', '/careers');
      n.site.pageOrder = [first, 'pg_new1', second, 'pg_new2'];
    });
    const diff = diffDesign(sideOf(s), sideOf(next));
    expect(diff.pages.map((p) => [p.id, p.change, p.title, p.route])).toEqual([
      [first, 'modified', 'Welcome', '/'],
      ['pg_new1', 'added', 'Pricing', '/pricing'],
      [second, 'modified', s.pages[second].title, '/about-us'],
      ['pg_new2', 'added', 'Careers', '/careers'],
      [third, 'removed', s.pages[third].title, s.pages[third].route]
    ]);
    expect(diff.pages[0].renamed).toEqual({ from: 'Home', to: 'Welcome' });
    expect(diff.pages[0].rerouted).toBeUndefined();
    expect(diff.pages[2].rerouted).toEqual({ from: s.pages[second].route, to: '/about-us' });
    // An added page's sections are all added, with what is placed in them; a removed page's all removed.
    expect(diff.pages[1].sections.map((x) => x.change)).toEqual(home(s).rootIds.map(() => 'added'));
    expect(diff.pages[1].sections[0].components).toEqual([
      expect.objectContaining({ id: home(s).rootIds[0], label: 'Split hero', definitionId: 'foundation.hero.split', change: 'added' })
    ]);
    // An added placement says what it was set to (#5174): its properties as written, at most PROP_PREVIEWS of them.
    const added = diff.pages[1].sections[0].components[0];
    expect(added.props).toHaveLength(PROP_PREVIEWS);
    expect(added.props![1]).toEqual({ name: 'heading', after: '"Calm, considered spaces for everyday life"' });
    expect(added.props!.every((p) => p.before === undefined)).toBe(true);
    expect(added.moreProps).toBeGreaterThan(0);
    expect(diff.pages[4].sections.map((x) => x.change)).toEqual(s.pages[third].rootIds.map(() => 'removed'));
    expect(diff.pages[4].sections.length).toBeGreaterThan(0);
    expect(diff.counts.pages).toBe(5);
    expect(changeCount(diffDesign(sideOf(next), sideOf(next)).counts)).toBe(0);
  });

  it('reports sections added, removed and moved, and only the one that moved when one moves', () => {
    const s = starter();
    const roots = home(s).rootIds;
    const next = edited(s, (n) => {
      const p = home(n);
      const removed = p.rootIds[1];
      // The last section moves to the top, one is removed and a copy of the hero is added.
      const last = p.rootIds[p.rootIds.length - 1];
      p.rootIds = [last, ...p.rootIds.filter((id) => id !== last && id !== removed), 'n_added01'];
      p.nodes.n_added01 = { ...structuredClone(p.nodes[roots[0]]), id: 'n_added01' } as InstanceNode;
      delete p.nodes[removed];
    });
    const changes = diffDesign(sideOf(s), sideOf(next)).pages[0].sections;
    expect(changes.map((c) => [c.id, c.change, c.label])).toEqual([
      [roots[roots.length - 1], 'moved', s.components['foundation.cta.banner'].name],
      ['n_added01', 'added', 'Split hero'],
      [roots[1], 'removed', 'Logo strip']
    ]);
    expect(changes[2].components).toEqual([
      expect.objectContaining({ id: roots[1], label: 'Logo strip', definitionId: 'foundation.logos.strip', change: 'removed' })
    ]);
    // A removed placement says what it had, never what it has.
    expect(changes[2].components[0].props?.length).toBeGreaterThan(0);
    expect(changes[2].components[0].props!.every((p) => p.after === undefined && p.before !== undefined)).toBe(true);
  });

  it('counts one section moved among others as one move', () => {
    const s = starter();
    const roots = home(s).rootIds;
    // [0, 3, 1, 2, 4, …]: the fourth section moved up to second.
    const next = edited(s, (n) => (home(n).rootIds = [roots[0], roots[3], roots[1], roots[2], ...roots.slice(4)]));
    expect(diffDesign(sideOf(s), sideOf(next)).pages[0].sections.map((c) => [c.id, c.change])).toEqual([[roots[3], 'moved']]);
  });

  it('follows a component moved from one section to another, with what changed in it, and counts it once', () => {
    const s = edited(starter(), (n) => {
      const p = home(n);
      p.nodes.n_wrapa001 = { id: 'n_wrapa001', kind: 'element', tag: 'section', children: ['n_card0001'] } as never;
      p.nodes.n_wrapb001 = { id: 'n_wrapb001', kind: 'element', tag: 'section', children: [] } as never;
      p.nodes.n_card0001 = { ...structuredClone(p.nodes[p.rootIds[0]]), id: 'n_card0001', name: 'Card' } as InstanceNode;
      p.rootIds.push('n_wrapa001', 'n_wrapb001');
    });
    const next = edited(s, (n) => {
      const p = home(n);
      (p.nodes.n_wrapa001 as unknown as { children: string[] }).children = [];
      (p.nodes.n_wrapb001 as unknown as { children: string[] }).children = ['n_card0001'];
      (p.nodes.n_card0001 as InstanceNode).props.heading = 'Moved and edited';
    });
    const diff = diffDesign(sideOf(s), sideOf(next));
    const sections = Object.fromEntries(diff.pages[0].sections.map((x) => [x.id, x]));
    expect(sections.n_wrapa001).toMatchObject({ change: 'modified', components: [], edits: 1 });
    expect(sections.n_wrapb001.components).toEqual([
      expect.objectContaining({
        id: 'n_card0001',
        change: 'modified',
        moved: true,
        props: [expect.objectContaining({ name: 'heading', after: '"Moved and edited"' })]
      })
    ]);
    expect(diff.counts.components).toBe(1);
  });

  it('notes a section whose components were only reordered, and one with a component changed besides', () => {
    const s = edited(starter(), (n) => {
      const p = home(n);
      p.nodes.n_row00001 = { id: 'n_row00001', kind: 'element', tag: 'section', children: ['n_a0000001', 'n_b0000001'] } as never;
      for (const id of ['n_a0000001', 'n_b0000001']) p.nodes[id] = { ...structuredClone(p.nodes[p.rootIds[0]]), id } as InstanceNode;
      p.rootIds.push('n_row00001');
    });
    const swapped = edited(
      s,
      (n) => ((home(n).nodes.n_row00001 as unknown as { children: string[] }).children = ['n_b0000001', 'n_a0000001'])
    );
    expect(diffDesign(sideOf(s), sideOf(swapped)).pages[0].sections).toEqual([
      expect.objectContaining({ id: 'n_row00001', change: 'modified', components: [], edits: 1 })
    ]);
    const both = edited(swapped, (n) => ((home(n).nodes.n_a0000001 as InstanceNode).props.heading = 'Changed'));
    expect(diffDesign(sideOf(s), sideOf(both)).pages[0].sections).toEqual([
      expect.objectContaining({
        id: 'n_row00001',
        edits: 1,
        components: [expect.objectContaining({ id: 'n_a0000001', change: 'modified' })]
      })
    ]);
  });

  it('reports a component whose own settings changed, and only its props when only they did', () => {
    const s = starter();
    const anchored = edited(s, (n) => (sectionAt(n, 0).anchor = 'top'));
    const [c] = diffDesign(sideOf(s), sideOf(anchored)).pages[0].sections[0].components;
    expect(c).toEqual({
      id: home(s).rootIds[0],
      label: 'Split hero',
      definitionId: 'foundation.hero.split',
      change: 'modified',
      settings: true
    });
    const worded = edited(s, (n) => (sectionAt(n, 0).props.heading = 'New'));
    const [w] = diffDesign(sideOf(s), sideOf(worded)).pages[0].sections[0].components;
    expect(w.variants).toBeUndefined();
    expect(w.styles).toBeUndefined();
    expect(w.settings).toBeUndefined();
  });

  it('reports a component’s changed properties by name, each value in short, and its variants and styles', () => {
    const s = starter();
    const next = edited(s, (n) => {
      const hero = sectionAt(n, 0);
      hero.props.heading = 'A much bolder headline for the branch that says a great deal more than it needs to';
      hero.props.headingLevel = 1;
      delete hero.props.eyebrow;
      hero.props.extra = { label: 'Read more', href: '/more' };
      hero.variants = { ...hero.variants, layout: 'image-left' };
      hero.overrides = { root: { base: { background: { token: 'color.accent' } } } } as InstanceNode['overrides'];
    });
    const [page] = diffDesign(sideOf(s), sideOf(next)).pages;
    expect(page.sections).toHaveLength(1);
    const [section] = page.sections;
    expect(section).toMatchObject({ id: home(s).rootIds[0], change: 'modified', label: 'Split hero', edits: 0 });
    const [hero] = section.components;
    expect(hero).toMatchObject({ change: 'modified', definitionId: 'foundation.hero.split', variants: true, styles: true });
    // Which choice changed, with both sides (#5174).
    expect(hero.variantChoices).toEqual([
      {
        name: 'layout',
        ...(sectionAt(s, 0).variants?.layout === undefined ? {} : { before: propText(sectionAt(s, 0).variants!.layout) }),
        after: '"image-left"'
      }
    ]);
    const props = Object.fromEntries(hero.props!.map((p) => [p.name, p]));
    expect(props.heading.after).toBe('"A much bolder headline for the branch that says…"');
    expect(props.headingLevel.after).toBe('1');
    expect(props.eyebrow).toEqual({ name: 'eyebrow', before: propText(sectionAt(s, 0).props.eyebrow) });
    expect(props.extra).toEqual({ name: 'extra', after: 'Read more' });
    expect(hero.moreProps).toBeUndefined();
  });

  it('shows at most a few changed properties of one component and counts the rest', () => {
    const s = starter();
    const next = edited(s, (n) => {
      const hero = sectionAt(n, 0);
      for (let i = 0; i < PROP_PREVIEWS + 3; i++) hero.props[`p${i}`] = i;
    });
    const [hero] = diffDesign(sideOf(s), sideOf(next)).pages[0].sections[0].components;
    expect(hero.props).toHaveLength(PROP_PREVIEWS);
    expect(hero.moreProps).toBe(3);
  });

  it('finds components placed inside a section’s nodes and slots, and counts its other nodes’ edits', () => {
    const s = edited(starter(), (n) => {
      const p = home(n);
      p.nodes.n_wrap0001 = { id: 'n_wrap0001', kind: 'element', tag: 'section', children: ['n_text0001'] } as never;
      p.nodes.n_text0001 = { id: 'n_text0001', kind: 'text', tag: 'p', text: 'Hello' } as never;
      p.rootIds.push('n_wrap0001');
    });
    const next = edited(s, (n) => {
      const p = home(n);
      (p.nodes.n_text0001 as unknown as { text: string }).text = 'Hello there';
      p.nodes.n_inner001 = { ...structuredClone(p.nodes[p.rootIds[0]]), id: 'n_inner001', name: 'Inner hero' } as InstanceNode;
      (p.nodes.n_wrap0001 as unknown as { children: string[] }).children.push('n_inner001');
    });
    const [section] = diffDesign(sideOf(s), sideOf(next)).pages[0].sections;
    // The text changed, and so did the wrapper, which holds one more node.
    expect(section).toMatchObject({ id: 'n_wrap0001', change: 'modified', label: 'Section', edits: 2 });
    expect(section.components).toEqual([
      expect.objectContaining({ id: 'n_inner001', label: 'Inner hero', definitionId: 'foundation.hero.split', change: 'added' })
    ]);
  });

  it('finds a component placed in another’s slot', () => {
    const s = edited(starter(), (n) => {
      const p = home(n);
      const host = sectionAt(n, 0);
      host.slots = { aside: ['n_slotted1'] };
      p.nodes.n_slotted1 = { ...structuredClone(p.nodes[p.rootIds[1]]), id: 'n_slotted1' } as InstanceNode;
    });
    const next = edited(s, (n) => ((home(n).nodes.n_slotted1 as InstanceNode).props.heading = 'In the slot'));
    const [section] = diffDesign(sideOf(s), sideOf(next)).pages[0].sections;
    expect(section.id).toBe(home(s).rootIds[0]);
    expect(section.components).toEqual([expect.objectContaining({ id: 'n_slotted1', change: 'modified' })]);
  });

  it('notes a component moved from one slot of another to the next, and slots reordered while their host changed', () => {
    const s = edited(starter(), (n) => {
      const p = home(n);
      sectionAt(n, 0).slots = { primary: ['n_slotted1', 'n_slotted2'] };
      for (const id of ['n_slotted1', 'n_slotted2']) p.nodes[id] = { ...structuredClone(p.nodes[p.rootIds[1]]), id } as InstanceNode;
    });
    const across = edited(s, (n) => (sectionAt(n, 0).slots = { secondary: ['n_slotted1', 'n_slotted2'] }));
    expect(diffDesign(sideOf(s), sideOf(across)).pages[0].sections).toEqual([
      expect.objectContaining({ id: home(s).rootIds[0], change: 'modified', components: [], edits: 1 })
    ]);
    const both = edited(s, (n) => {
      const host = sectionAt(n, 0);
      host.slots = { primary: ['n_slotted2', 'n_slotted1'] };
      host.props.heading = 'Reworded';
    });
    expect(diffDesign(sideOf(s), sideOf(both)).pages[0].sections).toEqual([
      expect.objectContaining({ edits: 1, components: [expect.objectContaining({ id: home(s).rootIds[0], change: 'modified' })] })
    ]);
  });

  it('reports the site’s own component definitions changed, and code by its source', () => {
    const s = starter();
    const id = Object.keys(s.components)[0];
    const next = edited(s, (n) => (n.components[id].description = 'Changed'));
    expect(diffDesign(sideOf(s), sideOf(next)).definitions).toEqual([{ id, name: s.components[id].name, change: 'modified' }]);
    const code = { ...sideOf(s), sources: { [id]: 'a'.repeat(64) } };
    const recoded = { ...sideOf(s), sources: { [id]: 'b'.repeat(64) } };
    expect(diffDesign(code, recoded).counts.components).toBe(1);
    expect(diffDesign(code, { ...sideOf(s), sources: { [id]: 'a'.repeat(64) } }).counts.components).toBe(0);
  });

  it('notes a change of theme, by version and by copy', () => {
    const s = starter();
    // Made with the committed Foundation, the project records its release by digest (#5459).
    const recorded = s.themeLock!.theme.digest!;
    expect(recorded).toMatch(/^[0-9a-f]{64}$/);
    const copyOf = (digest: string) => `(${digest.slice(0, 12)})`;
    const next = edited(s, (n) => (n.themeLock = { ...n.themeLock!, theme: { ...n.themeLock!.theme, version: '0.2.0' } }));
    expect(diffDesign(sideOf(s), sideOf(next)).theme).toEqual({
      before: `foundation 0.1.0 ${copyOf(recorded)}`,
      after: `foundation 0.2.0 ${copyOf(recorded)}`
    });
    const copy = edited(s, (n) => (n.themeLock = { ...n.themeLock!, theme: { ...n.themeLock!.theme, digest: 'f'.repeat(64) } }));
    expect(diffDesign(sideOf(s), sideOf(copy)).theme).toEqual({
      before: `foundation 0.1.0 ${copyOf(recorded)}`,
      after: `foundation 0.1.0 ${copyOf('f'.repeat(64))}`
    });
    // A lock that records no copy is named by its version alone.
    const unpinned = edited(s, (n) => (n.themeLock = { ...n.themeLock!, theme: { id: 'foundation', version: '0.1.0' } }));
    expect(diffDesign(sideOf(unpinned), sideOf(copy)).theme).toEqual({
      before: 'foundation 0.1.0',
      after: `foundation 0.1.0 ${copyOf('f'.repeat(64))}`
    });
  });

  it('notes a lock of another theme as no version of this one', () => {
    const s = starter();
    const other = edited(s, (n) => (n.themeLock = { ...n.themeLock!, theme: { id: 'other', version: '9.9.9' } }));
    expect(diffDesign(sideOf(s), sideOf(other)).theme).toEqual({
      before: `foundation 0.1.0 (${s.themeLock!.theme.digest!.slice(0, 12)})`,
      after: 'foundation'
    });
  });

  it('resolves each side against the theme tokens it was stored with, not the pack installed now', () => {
    const s = starter();
    const theme = (brand: string): TokenDef[] => [{ id: 'color.brand', label: 'Brand', group: 'color', value: brand }];
    // The same documents, saved under two releases of the theme whose brand colours differ.
    const diff = diffDesign({ ...sideOf(s), themeTokens: theme('#111111') }, { ...sideOf(s), themeTokens: theme('#222222') });
    expect(diff.tokens.color).toEqual([expect.objectContaining({ id: 'color.brand', before: '#111111', after: '#222222' })]);
  });

  it('reads damaged documents as far as it can', () => {
    const s = starter();
    const broken = { ...sideOf(s), tokens: { overrides: null } as never, pages: { [home(s).id]: { ...home(s), nodes: null } as never } };
    const diff = diffDesign(sideOf(s), broken);
    expect(diff.pages[0].sections.map((x) => x.change)).toEqual(home(s).rootIds.map(() => 'removed'));
    // Tokens a damaged document can't hold are none: the theme's own values, so nothing changed there.
    expect(Object.values(diff.tokens).flat()).toEqual([]);
    expect(diffDesign(broken, broken).counts.sections).toBe(0);
    // A section that names no node, and a node with no list of children, are passed over.
    const holes = edited(s, (n) => {
      const p = home(n);
      p.rootIds.push('n_nothing1', 'n_bad00001');
      (p.nodes as Record<string, unknown>).n_nothing1 = null;
      (p.nodes as Record<string, unknown>).n_bad00001 = { id: 'n_bad00001', kind: 'element', tag: 'div', children: null };
      p.rootIds.push('n_nokind01');
      (p.nodes as Record<string, unknown>).n_nokind01 = { id: 'n_nokind01', kind: '' };
    });
    expect(diffDesign(sideOf(s), sideOf(holes)).pages[0].sections).toEqual([
      expect.objectContaining({ id: 'n_bad00001', change: 'added', components: [] })
    ]);
  });
});

const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
