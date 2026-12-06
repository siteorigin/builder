// The theme thumbnails are framed by the preview bridge's own inkBounds(), from the module the bridge imports it from
// (src/runtime/ink-bounds.js), run as text in the photographed page.
import { describe, expect, it } from 'vitest';
import { inkBoundsSource } from '../../scripts/packs/previews';
import { inkBounds } from '../../src/runtime/ink-bounds.js';
import { bridge } from './bridge-script';

describe('inkBoundsSource', () => {
  it('is the shared inkBounds() as an expression that runs it', () => {
    const source = inkBoundsSource();
    expect(source.startsWith('(function inkBounds() {')).toBe(true);
    expect(source.endsWith('\n})()')).toBe(true);
    // Its text is part of each thumbnail's cache key, the same from a checkout with any line endings.
    expect(source).toBe(`(${String(inkBounds).replace(/\r\n/g, '\n')})()`);
    expect(source).not.toContain('\r');
  });

  it('is the measure the bridge bundles', () => {
    expect(bridge.match(/\bfunction inkBounds\(\)/g)).toHaveLength(1);
  });
});
