/**
 * The panel seam's grip reaches into the canvas, so it has to stand over everything the canvas draws, the loading
 * skeleton included; at the skeleton's own layer the skeleton (later in the DOM) covered half of it (#3913).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (p: string): string => readFileSync(join(process.cwd(), 'src/renderer/src', p), 'utf8');
const tokens = src('styles/tokens.css');
const layer = (name: string): number => Number(new RegExp(`--z-${name}:\\s*(\\d+)`).exec(tokens)?.[1]);
/** The layer token a rule's `z-index` names. */
const layerOf = (css: string, selector: string): string | undefined =>
  new RegExp(`${selector} \\{[^}]*z-index: var\\(--z-([\\w-]+)\\)`).exec(css)?.[1];

describe('the seam layer (#3913)', () => {
  it('stands over the canvas skeleton, the foot stack and the state card, and under the toolbar and peeks', () => {
    expect(layerOf(src('styles/layout.css'), '\\.seam')).toBe('seam');
    for (const [file, selector] of [
      ['components/EditorSkeleton.css', '\\.canvas-skeleton'],
      ['panels/Canvas.css', '\\.canvas-foot'],
      ['panels/PreviewStatus.css', '\\.canvas-state']
    ]) {
      const name = layerOf(src(file), selector);
      expect(name, selector).toBeTruthy();
      expect(layer('seam'), selector).toBeGreaterThan(layer(name!));
    }
    expect(layer('seam')).toBeLessThan(layer('chrome'));
    expect(layer('seam')).toBeLessThan(layer('peek'));
  });

  it('keeps the preview’s width grips over the seam, whose splitter reaches into their gutter at Fit, and under the toolbar', () => {
    const grip = layerOf(src('panels/Canvas.css'), '\\.frame-handle');
    expect(grip).toBe('frame-grip');
    expect(layer('frame-grip')).toBeGreaterThan(layer('seam'));
    expect(layer('frame-grip')).toBeLessThan(layer('chrome'));
  });
});
