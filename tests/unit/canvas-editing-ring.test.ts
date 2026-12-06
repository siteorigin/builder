import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The box-shadow layers of a rule in Canvas.css, outside any @media block. */
function shadowLayers(selector: string): string[] {
  const css = readFileSync('src/renderer/src/panels/Canvas.css', 'utf8');
  const at = css.indexOf(`${selector} {`);
  expect(at).toBeGreaterThan(-1);
  const rule = css.slice(at, css.indexOf('}', at));
  const value = /box-shadow:\s*([^;]+);/.exec(rule)?.[1];
  assert.ok(value, `Expected a box shadow for ${selector}`);
  // Split on the commas between layers, not those inside var() or color-mix().
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')') depth--;
    else if (value[i] === ',' && depth === 0) {
      layers.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  layers.push(value.slice(start).trim().replace(/;$/, ''));
  return layers;
}

describe('the ring around text being edited on the canvas (#3768)', () => {
  it('is drawn inside its box, so it never covers the text beside it, like an eyebrow right above a heading', () => {
    const layers = shadowLayers('.ov-selected.editing');
    expect(layers.length).toBeGreaterThan(0);
    for (const layer of layers) expect(layer).toMatch(/^inset /);
  });

  it('reads apart from a plain selection by a heavier band of the selection colour', () => {
    const width = (layers: string[]) =>
      Math.max(...layers.filter((l) => l.includes('var(--select)')).map((l) => Number(/0 0 0 (\d+)px/.exec(l)?.[1])));
    expect(width(shadowLayers('.ov-selected.editing'))).toBeGreaterThan(width(shadowLayers('.ov-selected')));
  });
});
