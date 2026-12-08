/** Custom W:H aspect ratios on images and boxes, and all five image fits (#4606). */
import { describe, expect, it } from 'vitest';
import { formatRatioPair, parseRatioPair, ratioPreset, readRatioSide, stepRatioSide } from '@shared/ratio';
import { STYLE_PROPS, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { fitCrops } from '@shared/focus';
import type { ProjectState, ResponsiveStyles } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';

const options = (id: string) => STYLE_PROPS.find((p) => p.id === id)!.options!.map((o) => o.value);

describe('aspect ratios', () => {
  it('offers the cinema and portrait presets on images and boxes', () => {
    for (const preset of ['2.39/1', '2/1', '16/9', '3/2', '4/3', '1/1', '4/5', '3/4', '2/3', '9/16'])
      expect(options('aspectRatio')).toContain(preset);
    for (const kind of ['image', 'element'] as const) expect(styleSetFor({ kind } as never), kind).toContain('aspectRatio');
    // Fit belongs to pictures alone.
    expect(styleSetFor({ kind: 'element' } as never)).not.toContain('objectFit');
  });

  it('takes auto or two numbers above zero, and never writes anything else', () => {
    for (const value of ['auto', '16/9', '2.39 / 1', '21/9', '0.5/1']) {
      expect(validateStyleValue('aspectRatio', value), value).toBeNull();
      expect(styleToCss('aspectRatio', value), value).toEqual([`aspect-ratio: ${value}`]);
    }
    for (const value of [
      '16/0',
      '0/9',
      '16/0.0',
      '/9',
      '16/',
      '-1/2',
      '1.5',
      'wide',
      '0.0000001/1',
      `1/${'0'.repeat(400)}`,
      `${'9'.repeat(400)}/1`
    ]) {
      expect(validateStyleValue('aspectRatio', value), value).toMatch(/two numbers above zero/);
      expect(styleToCss('aspectRatio', value), value).toEqual([]);
    }
  });

  it('reads and steps one side', () => {
    expect(['16', '2.39', '.5', '2.'].map(readRatioSide)).toEqual([16, 2.39, 0.5, 2]);
    expect(['0', '0.00001', '-1', '', '1e3', '10001', 'a'].map(readRatioSide)).toEqual([null, null, null, null, null, null, null]);
    expect(stepRatioSide('2.39', 1, 0.1)).toBe(2.49);
    expect(stepRatioSide('', 9, 1)).toBe(10);
    // Never down to zero.
    expect(stepRatioSide('1', 1, -1)).toBe(1);
    expect(stepRatioSide('0.5', 1, -10)).toBe(0.5);
    expect(stepRatioSide('10000', 1, 1)).toBe(10000);
    expect(formatRatioPair({ w: 2.39, h: 1 })).toBe('2.39/1');
    expect(parseRatioPair('2.39/1')).toEqual({ w: 2.39, h: 1 });
  });

  it('names a preset by its numbers, not its shape', () => {
    const presets = STYLE_PROPS.find((p) => p.id === 'aspectRatio')!.options!;
    expect(ratioPreset('16 / 9', presets)).toBe('16/9');
    expect(ratioPreset('32/18', presets)).toBeUndefined();
    expect(ratioPreset('auto', presets)).toBe('auto');
  });
});

describe('image fits', () => {
  it('offers all five CSS values', () => {
    expect(options('objectFit')).toEqual(['cover', 'contain', 'fill', 'none', 'scale-down']);
    for (const value of options('objectFit')) expect(styleToCss('objectFit', value)).toEqual([`object-fit: ${value}`]);
  });

  it('draws a crop only for the fit that cuts to the box’s shape', () => {
    expect([undefined, 'cover'].map(fitCrops)).toEqual([true, true]);
    expect(['contain', 'fill', 'none', 'scale-down'].map(fitCrops)).toEqual([false, false, false, false]);
  });
});

describe('a picture shown at its own size', () => {
  /** A home page with `Photo`, a design whose image is bound to a property, and `Frame`, a design that places it. */
  function project(styles?: ResponsiveStyles) {
    const s = createStarterState('business', 'Ratio Studio', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const asset = {
      id: 'a_wide',
      name: 'Wide',
      file: 'static/assets/wide-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 10,
      width: 2400,
      height: 1600,
      hash: 'h',
      kind: 'image' as const,
      createdAt: 'now',
      variants: [320, 640, 2400].map((w) => ({ width: w, file: `static/assets/wide-1a2b3c4d-${w}w.jpg` }))
    };
    const image = { assetId: 'a_wide', alt: '' };
    let r = applyOperations(s, [
      { type: 'asset.add', asset },
      {
        type: 'component.upsert',
        name: 'Photo',
        properties: { image: { type: 'image', label: 'Image', default: image } },
        parts: { root: { nodeId: 'media', label: 'Image', styleControls: ['objectFit', 'maxWidth'] } },
        nodes: [{ kind: 'image', id: 'media', image: { $prop: 'image' }, styles: styles ?? { base: { maxWidth: '400px' } } }]
      }
    ]);
    const photo = r.results[1].definitionId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: photo }]);
    return { state: r.state, owner, photo, placement: r.results[0].nodeId as string };
  }
  const markup = (state: ProjectState) =>
    [...generateProject(state).values()].filter((f) => f.includes('<SoImage image={image}')).join('\n');
  const natural = 'sizes={(image)?.width ? `${(image).width}px` : undefined}';

  it('gives a bound picture its real width as the page renders, from its design’s or a placement’s fit', () => {
    const { state, owner, placement } = project();
    expect(markup(state)).toContain('sizes="400px"');
    expect(markup(project({ base: { objectFit: 'none' } }).state)).toContain(natural);
    const placed = applyOperations(state, [
      { type: 'node.setStyle', owner, nodeId: placement, partId: 'root', scope: 'phone', property: 'objectFit', value: 'scale-down' }
    ]);
    expect(markup(placed.state)).toContain(natural);
  });

  it('keeps the real width in the code a design is converted to', () => {
    const { state, owner, placement } = project({ base: { maxWidth: '400px', objectFit: 'none' } });
    const converted = applyOperations(state, [{ type: 'component.convertToCode', owner, nodeId: placement, name: 'Photo code' }]);
    const code = Object.values(converted.state.components).find((d) => d.name === 'Photo code')!;
    expect(code.source).toContain(natural);
  });

  it('follows a fit set on a design that places a design with the picture at its root', () => {
    const { state, photo } = project();
    let r = applyOperations(state, [
      { type: 'component.upsert', name: 'Frame', parts: {}, nodes: [{ kind: 'instance', id: 'inner', definitionId: photo }] } as never
    ]);
    const frame = r.results[0].definitionId as string;
    expect(markup(r.state)).not.toContain(natural);
    r = applyOperations(r.state, [
      {
        type: 'component.upsert',
        name: 'Wall',
        parts: {},
        nodes: [{ kind: 'instance', id: 'framed', definitionId: frame, overrides: { root: { base: { objectFit: 'none' } } } }]
      } as never
    ]);
    expect(markup(r.state)).toContain(natural);
  });

  it('reports a pasted or imported ratio that writes nothing', () => {
    const { state, photo } = project();
    // As a hand-edited document or a pasted node holds it: an edit would refuse it.
    state.components[photo].tree!.nodes.media.styles = { base: { aspectRatio: '0/1' } };
    expect(validateState(state).map((d) => d.message)).toEqual(expect.arrayContaining([expect.stringContaining('two numbers above zero')]));
  });
});
