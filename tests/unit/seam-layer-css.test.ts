/**
 * The panel seam's grip reaches into the canvas, so it has to stand over everything the canvas draws, the loading
 * skeleton included; at the skeleton's own layer the skeleton (later in the DOM) covered half of it (#3913).
 */
import { describe, expect, it } from 'vitest';
import tokens from '../../src/renderer/src/styles/tokens.css?raw';
import layout from '../../src/renderer/src/styles/layout.css?raw';
import skeleton from '../../src/renderer/src/components/EditorSkeleton.css?raw';
import canvasCss from '../../src/renderer/src/panels/Canvas.css?raw';
import statusCss from '../../src/renderer/src/panels/PreviewStatus.css?raw';

const layer = (name: string): number => Number(new RegExp(`--${name}:\\s*(\\d+)`).exec(tokens)?.[1]);

describe('the seam layer (#3913)', () => {
  it('stands over the canvas skeleton, the foot stack and the state card', () => {
    expect(layout).toMatch(/\.seam \{[^}]*z-index: var\(--z-seam\)/);
    const used = (css: string, cls: string) => /var\(--z-([\w-]+)\)/.exec(new RegExp(`\\.${cls} \\{[^}]*z-index: var\\(--z-([\\w-]+)\\)`).exec(css)?.[0] ?? '')?.[1];
    for (const [css, cls] of [[skeleton, 'canvas-skeleton'], [canvasCss, 'canvas-foot'], [statusCss, 'canvas-state']] as const) {
      const name = used(css, cls);
      expect(name, cls).toBeTruthy();
      expect(layer('z-seam')).toBeGreaterThan(layer(`z-${name}`));
    }
  });
});
