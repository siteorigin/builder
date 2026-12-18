/** The words under a section's Heading level, which say how many headings it sets (#6853). */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { pageOutline, type LevelGroup, type PageOutline } from '@shared/outline';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/inspector/heading-level';
let LevelReach: FunctionComponent<{ state: ProjectState; group: LevelGroup; outline: PageOutline }>;

beforeAll(async () => {
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined
  };
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
  LevelReach = (await import(PANEL_PATH)).LevelReach;
});

/** The text shown for a price list whose items fall in these categories. */
function shown(categories: string[], heading = 'Repairs', headingLevel = 'h2'): string {
  const started = createStarterState('blank', 'Test Shop', false);
  const pageId = started.site.homePageId;
  const items = categories.map((category, i) => ({ id: `i${i}`, category, name: 'Tune-up', price: '$40', description: '' }));
  const state = applyOperations(started, [
    {
      type: 'node.insert',
      owner: { kind: 'page', id: pageId },
      componentId: 'pricing.menu',
      props: { heading, headingLevel, items }
    } as EditOperation
  ]).state;
  const outline = pageOutline(state, pageId);
  const [group] = Object.values(outline.groups);
  return renderToStaticMarkup(createElement(LevelReach, { state, group, outline })).replace(/<[^>]*>/g, '');
}

describe('the headings a price list’s Heading level sets', () => {
  it('speaks of one category as one throughout', () => {
    const text = shown(['Bike repairs', 'Bike repairs', 'Bike repairs']);
    expect(text).toContain('Category heading, Heading 3');
    expect(text).toContain('Its category heading sits one level below its heading. Its look stays the same.');
  });

  it.each([
    ['Repairs', 'h5'],
    ['Repairs', 'h6'],
    ['', 'h2']
  ])('does so with the title “%s” at %s', (heading, level) => {
    const text = shown(['Bike repairs'], heading, level);
    expect(text).toContain('Its look stays the same.');
    expect(text).not.toContain('category headings');
  });

  it('keeps the plural for several categories', () => {
    const text = shown(['Bike repairs', 'Parts']);
    expect(text).toContain('2 category headings, Heading 3');
    expect(text).toContain('Its category headings sit one level below its heading. Their look stays the same.');
  });
});
