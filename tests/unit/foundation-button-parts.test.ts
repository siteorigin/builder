/**
 * The buttons of Foundation's Call to action and Heroes are parts of their own (#2892): one placement's button takes a
 * local size, padding and colour through the class its markup places, without touching the site's button styles or
 * the same section placed on another page.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { routeCss } from './fixtures/route-css';

const CASES = [
  ['cta.banner', 'action', 'link'],
  ['hero.centered', 'action', 'secondaryAction'],
  ['hero.split', 'action', 'secondaryAction'],
  ['hero.screenshot', 'action', 'secondaryAction']
] as const;

/** Two pages, each with the section placed on it, its buttons linked. */
function twoPages(componentId: string) {
  let s: ProjectState = createStarterState('business', 'Button Parts', false);
  s = applyOperations(s, [
    { type: 'page.create', pageId: 'pg_one', title: 'One', route: '/one/' },
    { type: 'page.create', pageId: 'pg_two', title: 'Two', route: '/two/' }
  ]).state;
  const place = (pageId: string) => {
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: pageId },
        componentId,
        index: 0,
        props: {
          primaryLabel: 'Book a visit',
          primaryLink: { type: 'page', target: 'pg_one' },
          secondaryLabel: 'See our work',
          secondaryLink: { type: 'page', target: 'pg_two' }
        }
      } as EditOperation
    ]);
    s = r.state;
    return r.results[0].nodeId as string;
  };
  const one = place('pg_one');
  const two = place('pg_two');
  return { s, one, two };
}

/** Every override map the page hands a placement (`so_o={{...}}`). */
const overrideMaps = (route: string) => [...route.matchAll(/so_o=\{(\{[^}]*\})\}/g)].map((m) => JSON.parse(m[1]) as Record<string, string>);
/** The declarations of the site stylesheet's rule for exactly this override class (repeated for strength). */
const ruleFor = (sheet: string, cls: string) => {
  const selector = `.${cls}`.repeat(3);
  const blocks = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector);
  expect(blocks, selector).toHaveLength(1);
  return blocks[0][2];
};

describe('a Call to action’s and a Hero’s buttons take local styles (#2892)', () => {
  for (const [componentId, first, second] of CASES) {
    it(`${componentId} styles one placement’s ${first} and ${second} and leaves the other page’s as it was`, () => {
      const { s, one } = twoPages(componentId);
      const owner = { kind: 'page' as const, id: 'pg_one' };
      const set = (partId: string, property: string, value: unknown) =>
        ({ type: 'node.setStyle', owner, nodeId: one, partId, scope: 'base', property, value }) as EditOperation;
      const styled = applyOperations(s, [
        set(first, 'fontSize', '1.5rem'),
        set(first, 'paddingInline', '3rem'),
        set(first, 'background', '#123456'),
        set(second, 'color', '#654321')
      ]).state;
      const files = generateProject(styled, { instrument: false });
      const before = generateProject(s, { instrument: false });

      const routeOne = files.get(pageFile(styled.pages.pg_one))!;
      // The buttons render linked, so the export keeps them.
      expect(routeOne).toContain('primaryLink={{"href":"/one/"}}');
      expect(routeOne).toContain('secondaryLink={{"href":"/two/"}}');
      const map = overrideMaps(routeOne).find((m) => m[first]);
      expect(map, 'page one hands its placement the button classes').toBeDefined();
      const firstCls = map![first].split(' ')[0];
      const secondCls = map![second].split(' ')[0];
      const sheet = routeCss(files);
      const firstRule = ruleFor(sheet, firstCls);
      expect(firstRule).toMatch(/font-size: 1\.5rem/);
      expect(firstRule).toMatch(/padding-inline: 3rem/);
      expect(firstRule).toMatch(/background(-color)?: #123456/);
      expect(ruleFor(sheet, secondCls)).toMatch(/color: #654321/);

      // The other page renders exactly as it did, and the site's tokens are untouched.
      expect(files.get(pageFile(styled.pages.pg_two))).toBe(before.get(pageFile(s.pages.pg_two)));
      expect(files.get(`${STYLES_DIR}/tokens.css`)).toBeTruthy();
      expect(files.get(`${STYLES_DIR}/tokens.css`)).toBe(before.get(`${STYLES_DIR}/tokens.css`));
    });
  }

  it('keeps a Hero button’s styles off the Split layout’s columns when it is swapped for one, and on the Call to action’s button', () => {
    const { s, one } = twoPages('hero.split');
    const owner = { kind: 'page' as const, id: 'pg_one' };
    const hidden = applyOperations(s, [
      { type: 'node.setStyle', owner, nodeId: one, partId: 'action', scope: 'base', property: 'hidden', value: true } as EditOperation
    ]).state;
    const overridesAfter = (componentId: string) => {
      const swapped = applyOperations(hidden, [
        { type: 'instance.swapComponent', owner, nodeId: one, componentId, allowDrops: true } as EditOperation
      ]).state;
      const node = swapped.pages.pg_one.nodes[one] as { definitionId: string; overrides?: Record<string, unknown> };
      expect(node.definitionId).toBe(`foundation.${componentId}`);
      return node.overrides ?? {};
    };
    const layout = overridesAfter('layout.split');
    expect(layout.primary).toBeUndefined();
    expect(layout.secondary).toBeUndefined();
    expect(overridesAfter('cta.banner').action).toEqual(
      (hidden.pages.pg_one.nodes[one] as { overrides?: Record<string, unknown> }).overrides!.action
    );
  });

  it('still refuses a part the section does not have', () => {
    const { s, one } = twoPages('hero.centered');
    expect(() =>
      applyOperations(s, [
        {
          type: 'node.setStyle',
          owner: { kind: 'page', id: 'pg_one' },
          nodeId: one,
          partId: 'primary',
          scope: 'base',
          property: 'color',
          value: '#000000'
        } as EditOperation
      ])
    ).toThrow(/has no part/);
  });
});
