// A blank page's opening sections (catalogue/opening-sections.ts, #6759), which New project pictures and the canvas
// offers, and the outline both draw the page's first-section room in (site-look.ts outlineColor).
import { describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import { openingSections } from '@catalogue/opening-sections';
import { outlineColor } from '@catalogue/site-look';
import { parseColor } from '@shared/color';
import { contrastBetween } from '@shared/contrast';

const component = (componentId: string, category: string, tags: string[] = [], insertAs?: 'element') => ({
  id: `t.${componentId}`,
  componentId,
  name: componentId,
  category,
  tags,
  ...(insertAs ? { insertAs } : {})
});
const previews = (ids: string[], night: string[] = []) =>
  Object.fromEntries(
    ids.map((id) => [
      id,
      { default: `previews/${id}.webp`, ...(night.includes(id) ? { variations: { night: { default: `previews/night_${id}.webp` } } } : {}) }
    ])
  );
const pack = (components: ReturnType<typeof component>[], shots: ReturnType<typeof previews>) =>
  ({ id: 't', components, previews: shots }) as unknown as ThemePack;

const ids = (p: ThemePack, opts?: Parameters<typeof openingSections>[1]) => openingSections(p, opts).map((s) => s.componentId);

describe('opening sections', () => {
  const heroes = [
    component('hero.centered', 'hero'),
    component('hero.split', 'hero'),
    component('intro.page', 'hero', ['intro', 'inner page']),
    component('hero.screenshot', 'hero'),
    component('content.text', 'content'),
    component('block.callout', 'hero', [], 'element')
  ];
  const all = pack(
    heroes,
    previews(
      ['hero.centered', 'hero.split', 'intro.page', 'hero.screenshot', 'content.text', 'block.callout'],
      ['hero.centered', 'hero.split', 'intro.page']
    )
  );

  it("offers the theme's heroes in its own order, three at most, never a block or another category", () => {
    expect(ids(all)).toEqual(['hero.centered', 'hero.split', 'hero.screenshot']);
  });
  it('puts an inner-page introduction first on any page but Home', () => {
    expect(ids(all, { home: false })).toEqual(['intro.page', 'hero.centered', 'hero.split']);
  });
  it('offers only what the theme drew in the style chosen, in that style', () => {
    const night = openingSections(all, { variation: 'night' });
    expect(night.map((s) => s.componentId)).toEqual(['hero.centered', 'hero.split', 'intro.page']);
    expect(night.map((s) => s.file)).toEqual([
      'previews/night_hero.centered.webp',
      'previews/night_hero.split.webp',
      'previews/night_intro.page.webp'
    ]);
    // A style the theme drew none of them in falls back to their own pictures.
    expect(ids(all, { variation: 'mono' })).toEqual(['hero.centered', 'hero.split', 'hero.screenshot']);
  });
  // The project decides what goes in as a block (its own copy of a component can), over what the theme ships.
  it('leaves out a section with no thumbnail, and one the project inserts as a block', () => {
    const some = pack(heroes, previews(['hero.split', 'hero.screenshot']));
    expect(ids(some)).toEqual(['hero.split', 'hero.screenshot']);
    expect(ids(all, { isSection: (id) => id !== 'hero.split' && id !== 'block.callout' })).toEqual([
      'hero.centered',
      'hero.screenshot',
      'intro.page'
    ]);
  });
  it('offers none from a theme with no heroes', () => {
    expect(ids(pack([component('content.text', 'content')], previews(['content.text'])))).toEqual([]);
  });
});

describe('first-section outline', () => {
  const ratio = (a: string, b: string) => contrastBetween(parseColor(a)!, parseColor(b)!);

  it('holds 3:1 against the paper, light or dark', () => {
    for (const [text, bg] of [
      ['#1c1a17', '#fbfaf7'],
      ['#e8ebe9', '#111614'],
      ['#333333', '#ffffff'],
      ['#2a2a2a', '#f4efe6']
    ]) {
      const line = outlineColor(text, bg)!;
      expect(ratio(line, bg)).toBeGreaterThanOrEqual(3);
      // As quiet as that allows: quieter than the text itself.
      expect(ratio(line, bg)).toBeLessThan(ratio(text, bg));
    }
  });
  it('falls back to the text where no mix reaches 3:1', () => {
    expect(outlineColor('#777777', '#888888')).toBe('#777777');
  });
  it("leaves colours it can't read to the stylesheet", () => {
    expect(outlineColor('var(--x)', '#ffffff')).toBeUndefined();
    expect(outlineColor(undefined, '#ffffff')).toBeUndefined();
  });
});
