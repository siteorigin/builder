/**
 * The buttons of Foundation's Call to action and Heroes are parts of their own (#2892): one placement's button takes a
 * local size, padding and colour through the class its markup places, without touching the site's button styles or
 * the same section placed on another page.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { generateProject, pageFile } from '@generator/index';

const CASES = [
  ['cta.banner', 'action', 'link'],
  ['hero.centered', 'primary', 'secondary'],
  ['hero.split', 'primary', 'secondary'],
  ['hero.screenshot', 'primary', 'secondary']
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
        props: { primaryLabel: 'Book a visit', primaryLink: { type: 'page', target: 'pg_one' }, secondaryLabel: 'See our work', secondaryLink: { type: 'page', target: 'pg_two' } }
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
const css = (files: Map<string, string>) => [...files.entries()].filter(([p]) => p.endsWith('.css')).map(([, c]) => c);

describe('a Call to action’s and a Hero’s buttons take local styles (#2892)', () => {
  for (const [componentId, first, second] of CASES) {
    it(`${componentId} styles one placement’s ${first} and ${second} and leaves the other page’s as it was`, () => {
      const { s, one } = twoPages(componentId);
      const owner = { kind: 'page' as const, id: 'pg_one' };
      const set = (partId: string, property: string, value: unknown) => ({ type: 'node.setStyle', owner, nodeId: one, partId, scope: 'base', property, value }) as EditOperation;
      const styled = applyOperations(s, [
        set(first, 'fontSize', '1.5rem'),
        set(first, 'paddingInline', '3rem'),
        set(first, 'background', '#123456'),
        set(second, 'color', '#654321')
      ]);
      expect(styled.results.every((r) => !('error' in r))).toBe(true);
      const files = generateProject(styled.state, { instrument: false });
      const before = generateProject(s, { instrument: false });

      const onOne = overrideMaps(files.get(pageFile(styled.state.pages.pg_one))!).find((m) => m[first]);
      expect(onOne, 'page one hands its placement the button classes').toBeDefined();
      const firstCls = onOne![first].split(' ')[0];
      const secondCls = onOne![second].split(' ')[0];
      const sheet = css(files).join('\n');
      const rule = (cls: string) => sheet.match(new RegExp(`\\.${cls}[^{]*\\{[^}]*\\}`, 'g'))?.join('\n') ?? '';
      expect(rule(firstCls)).toMatch(/font-size: 1\.5rem/);
      expect(rule(firstCls)).toMatch(/padding-inline: 3rem/);
      expect(rule(firstCls)).toMatch(/background(-color)?: #123456/);
      expect(rule(secondCls)).toMatch(/color: #654321/);

      // The other page's placement carries none of those classes, and the site's tokens are untouched.
      const twoRoute = files.get(pageFile(styled.state.pages.pg_two))!;
      expect(twoRoute).not.toContain(firstCls);
      expect(twoRoute).not.toContain(secondCls);
      const tokens = [...files.keys()].filter((p) => /tokens/.test(p) && p.endsWith('.css'));
      expect(tokens.length).toBeGreaterThan(0);
      for (const p of tokens) expect(files.get(p)).toBe(before.get(p));
    });
  }
});
