/**
 * The SEO page and post view puts its previews beside the Search & sharing fields (#4110). The side-by-side layout
 * must start below the pane width of a 1440px window with the SEO list open (about 1084px), or the previews stack above
 * the fields and push them below the fold.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('SEO document layout', () => {
  it('goes two-column at a pane width a 1440px window with the SEO list open reaches', () => {
    const css = readFileSync('src/renderer/src/panels/SeoView.css', 'utf8');
    const start = css.indexOf('grid-template-columns: minmax(0, 1fr) minmax(340px, 400px)');
    expect(start).toBeGreaterThan(-1);
    const query = [...css.slice(0, start).matchAll(/@container \(min-width: (\d+)px\)/g)].pop();
    expect(query).toBeDefined();
    expect(Number(query![1])).toBeLessThanOrEqual(1000);
  });
});
