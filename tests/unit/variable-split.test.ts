import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentDefinition, ElementRef, InstanceNode, PartVariable, ProjectState, SplitHandle } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { placementCss } from '@generator/style-rules';
import { generateComponentsCss, generateSiteCss } from '@generator/index';
import { P } from '@catalogue/dsl';
import { foundationDesign } from './fixtures/packs';
import {
  planVariableSplit,
  selectedSplits,
  splitLine,
  splitMeasured,
  splitText,
  splitValueAt,
  splitXFor,
  splitsMeasure,
  tracksFor,
  splitsShownFor
} from '../../src/renderer/src/lib/variable-split';
import { stylePreview } from '../../src/renderer/src/lib/style-preview';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { handlePartsOf, type FrameTrack } from '../../src/renderer/src/lib/payload';
import { componentDetail, describeSelection } from '@agent/context';
import { selectionTools } from '@agent/selection';
import { executeTool } from '@agent/tools';
import { planSwap } from '@engine/swap';
import type { EditOperation } from '@shared/ops';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';

// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const { VariableField } = await import('../../src/renderer/src/panels/VariableField');

const SPLIT: PartVariable = {
  css: '--hero-split',
  kind: 'number',
  label: 'Copy width',
  min: 3,
  max: 9,
  step: 1,
  default: 5,
  presets: [
    { value: 4, label: 'Wide picture' },
    { value: 6, label: 'Even' }
  ]
};
const HANDLE: SplitHandle = {
  kind: 'split',
  label: 'Copy and picture',
  part: 'container',
  variable: 'copyShare',
  between: ['content', 'figure'],
  of: 12,
  sizing: 'tracks'
};

/** A starter whose Split hero (Foundation's, written in code) declares its copy's share of the row and a split for it. */
function fresh(): { s: ProjectState; inst: InstanceNode; def: ComponentDefinition; owner: { kind: 'page'; id: string } } {
  const s = createStarterState('business', 'Test Studio', true);
  const page = s.pages[s.site.homePageId];
  const inst = page.rootIds
    .map((id) => page.nodes[id] as InstanceNode)
    .find((n) => s.components[n.definitionId]?.componentId === 'hero.split')!;
  const was = s.components[inst.definitionId];
  const def: ComponentDefinition = {
    ...was,
    parts: {
      ...was.parts,
      container: { ...was.parts.container, variables: { copyShare: SPLIT } },
      content: { ...was.parts.content, styleControls: ['maxWidth', 'gap'] },
      figure: { ...was.parts.figure, styleControls: ['width', 'maxWidth', 'aspectRatio'] }
    },
    handles: [HANDLE]
  };
  s.components[def.id] = def;
  return { s, inst, def, owner: { kind: 'page', id: s.site.homePageId } };
}
const partRef = (f: ReturnType<typeof fresh>, partId: string): ElementRef => ({
  owner: f.owner,
  instancePath: [f.inst.id],
  nodeId: f.def.parts[partId].nodeId,
  partId
});
const setVar = (f: ReturnType<typeof fresh>, value: unknown, extra: Record<string, unknown> = {}) =>
  applyOperations(f.s, [
    {
      type: 'node.setStyle',
      owner: f.owner,
      nodeId: f.inst.id,
      partId: 'container',
      scope: 'base',
      property: 'var:copyShare',
      value,
      ...extra
    } as never
  ]);
const placedAfter = (s: ProjectState, f: ReturnType<typeof fresh>) => s.pages[f.owner.id].nodes[f.inst.id] as InstanceNode;

// The copy on the left of a 1200px row of twelve 80px columns with 30px gutters, the picture on the right.
const COLS: FrameTrack[] = Array.from({ length: 12 }, (_, i) => [100 + i * 110, 80] as FrameTrack);
const COPY = { x: 100, y: 50, width: 520, height: 300 };
const PICTURE = { x: 650, y: 20, width: 740, height: 400 };
const TRACKS = { of: 12, sizing: 'tracks' } as const;
const SPACE = { of: 12, sizing: 'space' } as const;
/** The line between track k and k + 1 of COLS, counted from the left: midway across their gutter. */
const lineAt = (k: number) => 100 + k * 110 - 15;

describe('splitLine: where a split’s divider sits between two parts', () => {
  it('stands midway between the facing edges, as tall as the taller part, the first part on its left', () => {
    expect(splitLine(COPY, PICTURE)).toEqual({ x: 635, top: 20, height: 400, outerA: 100, outerB: 1390, gap: 30, dir: 1 });
  });

  it('counts the row of the part holding the two, and its gap, where the page measured them', () => {
    expect(splitLine(COPY, PICTURE, { x: 80, width: 1340, gap: 40 })).toMatchObject({ outerA: 80, outerB: 1420, gap: 40 });
  });

  it('is mirrored where the first part shows on the right (a right-to-left page, a layout that puts the picture first)', () => {
    const copy = { ...COPY, x: 870 };
    const picture = { ...PICTURE, x: 100 };
    expect(splitLine(copy, picture)).toEqual({ x: 855, top: 20, height: 400, outerA: 1390, outerB: 100, gap: 30, dir: -1 });
  });

  it('is not drawn where the two parts are stacked or overlap across the page', () => {
    expect(splitLine(COPY, { ...PICTURE, x: 100, y: 400 })).toBeNull();
    // Clear of each other across the page, but one below the other (just touching, then apart).
    expect(splitLine(COPY, { ...PICTURE, y: 350 })).toBeNull();
    expect(splitLine(COPY, { ...PICTURE, y: 500 })).toBeNull();
    expect(splitLine(COPY, { ...PICTURE, x: 600 })).toBeNull();
    expect(splitLine(COPY, { ...PICTURE, width: 0 })).toBeNull();
  });
});

describe('a "tracks" split: the first part covers round(tracks × value / of) of its grid’s tracks', () => {
  const line = splitLine(COPY, PICTURE)!;

  it('rounds as CSS’s round() does, halves up, leaving each part a track', () => {
    expect(tracksFor(5, 12, 12)).toBe(5);
    // Eight tracks: 5/12 of them is 3⅓, so three; 9/12 is six; 3/12 is two; a half rounds up.
    expect(tracksFor(5, 12, 8)).toBe(3);
    expect(tracksFor(9, 12, 8)).toBe(6);
    expect(tracksFor(3, 12, 8)).toBe(2);
    expect(tracksFor(3, 12, 2)).toBe(1);
    expect(tracksFor(6, 12, 3)).toBe(2);
    expect(tracksFor(11, 12, 4)).toBe(3);
    expect(tracksFor(1, 12, 4)).toBe(1);
  });

  it('stands on the grid line after the tracks the first part covers, never where its box ends', () => {
    expect(splitXFor(line, 5, TRACKS, COLS)).toBe(lineAt(5));
    // Seven tracks to the copy, its box held to 300px by a max width of its own: the line is still the seventh.
    const capped = splitLine({ ...COPY, width: 300 }, { ...PICTURE, x: lineAt(7) + 15, width: 1390 - lineAt(7) - 15 })!;
    expect(splitXFor(capped, 7, TRACKS, COLS)).toBe(lineAt(7));
    // A drag just right of that line keeps 7, never the share of the boxes (5).
    expect(splitValueAt(capped, lineAt(7) + 10, TRACKS, SPLIT, COLS, 7)).toBe(7);
    // No grid reported: nowhere to stand.
    expect(splitXFor(line, 5, TRACKS, null)).toBeNull();
    expect(splitValueAt(line, 600, TRACKS, SPLIT, [])).toBeNull();
  });

  it('snaps a pointer to the nearest line, keeping the value it has while that is its line, else the nearest share', () => {
    expect(splitValueAt(line, lineAt(5) + 5, TRACKS, SPLIT, COLS)).toBe(5);
    expect(splitValueAt(line, lineAt(6) - 40, TRACKS, SPLIT, COLS)).toBe(6);
    // Eight tracks across the same row: lines every 165px. Line 3 is covered by 4 and by 5 (of 12): it keeps 5 where it
    // has 5, else takes 4 or 5, whichever is nearest 3 × 12 / 8 = 4.5 (the first, a tie).
    const eight: FrameTrack[] = Array.from({ length: 8 }, (_, i) => [100 + i * 165, 135] as FrameTrack);
    const line3 = 100 + 3 * 165 - 15;
    expect(splitXFor(line, 5, TRACKS, eight)).toBe(line3);
    expect(splitXFor(line, 4, TRACKS, eight)).toBe(line3);
    expect(splitValueAt(line, line3, TRACKS, SPLIT, eight, 5)).toBe(5);
    expect(splitValueAt(line, line3, TRACKS, SPLIT, eight, 4)).toBe(4);
    expect(splitValueAt(line, line3, TRACKS, SPLIT, eight)).toBe(4);
    // Line 6 (9 of 12) is within bounds; line 7 is covered by nothing it takes (10 and up): the nearest it can reach.
    expect(splitValueAt(line, 100 + 6 * 165 - 15, TRACKS, SPLIT, eight)).toBe(9);
    expect(splitValueAt(line, 100 + 7 * 165 - 15, TRACKS, SPLIT, eight)).toBe(9);
    // Twenty-four tracks of 55px for twelve shares: only every other line is covered. Just right of line 11, which none
    // is, line 12 is nearer than line 10.
    const twentyFour: FrameTrack[] = Array.from({ length: 24 }, (_, i) => [100 + i * 55, 25] as FrameTrack);
    const lineOf = (n: number) => 100 + n * 55 - 15;
    expect(splitValueAt(line, lineOf(11) + 5, TRACKS, SPLIT, twentyFour)).toBe(6);
    expect(splitValueAt(line, lineOf(11) - 5, TRACKS, SPLIT, twentyFour)).toBe(5);
  });

  it('reads a mirrored row from the first part’s side, with the tracks in their right-to-left order', () => {
    const mirrored = splitLine({ ...COPY, x: 870 }, { ...PICTURE, x: 100 })!;
    const rtl = [...COLS].reverse();
    // Five columns on the copy's side (the right): the line between the seventh and eighth from the left.
    expect(splitXFor(mirrored, 5, TRACKS, rtl)).toBe(lineAt(7));
    expect(splitValueAt(mirrored, lineAt(7), TRACKS, SPLIT, rtl)).toBe(5);
  });

  it('puts each value where a drag would set it again, on any number of tracks, either way round', () => {
    const mirrored = splitLine({ ...COPY, x: 870 }, { ...PICTURE, x: 100 })!;
    for (const n of [12, 8, 6, 24, 5])
      for (const l of [line, mirrored]) {
        const cols: FrameTrack[] = Array.from({ length: n }, (_, i) => [100 + (i * 1320) / n, 1320 / n - 30] as FrameTrack);
        for (let v = SPLIT.min; v <= SPLIT.max; v++)
          expect(splitValueAt(l, splitXFor(l, v, TRACKS, cols)!, TRACKS, SPLIT, cols, v), `${n} ${l.dir} ${v}`).toBe(v);
      }
  });
});

describe('a "space" split: the two share the row after the gap between them', () => {
  // A 600px flex row with a 160px gap: 440px to share.
  const line = splitLine(
    { x: 0, y: 0, width: 110, height: 100 },
    { x: 270, y: 0, width: 330, height: 80 },
    { x: 0, width: 600, gap: 160 }
  )!;

  it('gives the first part value / of of the row after the gap, its divider in the middle of the gap', () => {
    // Three of twelve: 110px, the gap from 110 to 270, the divider at 190.
    expect(splitXFor(line, 3, SPACE)).toBe(190);
    expect(splitValueAt(line, 190, SPACE, SPLIT)).toBe(3);
    expect(splitValueAt(line, 190 + 440 / 12 + 2, SPACE, SPLIT)).toBe(4);
    // Past either bound it stops there.
    expect(splitValueAt(line, 5, SPACE, SPLIT)).toBe(3);
    expect(splitValueAt(line, 595, SPACE, SPLIT)).toBe(9);
  });

  it('agrees with itself both ways, either way round, and stands nowhere in a row no wider than its gap', () => {
    const mirrored = splitLine(
      { x: 490, y: 0, width: 110, height: 100 },
      { x: 0, y: 0, width: 330, height: 80 },
      { x: 0, width: 600, gap: 160 }
    )!;
    expect(splitXFor(mirrored, 3, SPACE)).toBe(410);
    for (const l of [line, mirrored])
      for (let v = SPLIT.min; v <= SPLIT.max; v++) expect(splitValueAt(l, splitXFor(l, v, SPACE)!, SPACE, SPLIT)).toBe(v);
    const tight = splitLine(COPY, PICTURE, { x: 100, width: 100, gap: 100 })!;
    expect(splitXFor(tight, 5, SPACE)).toBeNull();
  });
});

describe('the readout', () => {
  it('names each part’s share in the order they stand on the page, and the preset a value is', () => {
    expect(splitText(5, 12, SPLIT)).toBe('5 : 7');
    expect(splitText(6, 12, SPLIT)).toBe('6 : 6, Even');
    expect(splitText(5, 12, SPLIT, 1, ['Copy', 'Picture'])).toBe('Copy 5 and Picture 7');
    // The picture on the left: it is read first.
    expect(splitText(5, 12, SPLIT, -1, ['Copy', 'Picture'])).toBe('Picture 7 and Copy 5');
    expect(splitText(4, 12, SPLIT, -1, ['Copy', 'Picture'])).toBe('Picture 8 and Copy 4, Wide picture');
  });
});

describe('the splits a selection draws, and what dragging one writes', () => {
  it('draws every split on the placement, and on a part only those that name it', () => {
    const f = fresh();
    expect(selectedSplits(f.s, { owner: f.owner, instancePath: [], nodeId: f.inst.id })?.handles).toEqual([HANDLE]);
    expect(selectedSplits(f.s, partRef(f, 'figure'))?.handles).toEqual([HANDLE]);
    expect(selectedSplits(f.s, partRef(f, 'container'))?.handles).toEqual([HANDLE]);
    expect(selectedSplits(f.s, partRef(f, 'heading'))).toBeNull();
    expect(splitsShownFor(f.def, 'media')).toEqual([]);
    expect(splitsMeasure([HANDLE])).toEqual(['content', 'figure', 'container']);
  });

  it('writes the variable on the part it is set on, at the size being edited, unless another value would win where shown', () => {
    const f = fresh();
    const plan = planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'base', 'desktop')!;
    expect(plan).toMatchObject({ value: 5, stored: undefined });
    expect(plan).toMatchObject({ key: 'var:copyShare' });
    expect(plan.target).toMatchObject({ nodeId: f.inst.id, partId: 'container', offered: ['var:copyShare'], everyItem: false });
    f.inst.overrides = { container: { base: { 'var:copyShare': 4 } as never } };
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'base', 'desktop')).toMatchObject({ value: 4, stored: 4 });
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'desktop', 'desktop')).toMatchObject({ value: 4, stored: undefined });
    // Another size than the canvas shows, a desktop value under All sizes, a container width's.
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'tablet', 'desktop')).toBeNull();
    f.inst.overrides = { container: { desktop: { 'var:copyShare': 7 } as never } };
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'base', 'desktop')).toBeNull();
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'desktop', 'desktop')).toMatchObject({ value: 7, stored: 7 });
    f.inst.overrides = { container: { 'cq-wide': { 'var:copyShare': 7 } as never } };
    expect(planVariableSplit(f.def, f.inst, f.owner, HANDLE, 'desktop', 'desktop')).toBeNull();
  });

  it('draws no divider where the placement’s own styles lay out what the split drives', () => {
    const f = fresh();
    const plan = (overrides: InstanceNode['overrides'], handle: SplitHandle = HANDLE) =>
      planVariableSplit(f.def, { ...f.inst, overrides }, f.owner, handle, 'base', 'desktop');
    expect(plan({})).not.toBeNull();
    // The holder's columns, a part's place on them, or the same in Custom CSS, at All sizes or the size shown.
    expect(plan({ container: { base: { gridTemplate: '1fr 2fr' } } })).toBeNull();
    expect(plan({ container: { base: { customCss: 'grid-template-columns: 1fr 1fr' } } })).toBeNull();
    expect(plan({ figure: { desktop: { customCss: 'grid-column: 1 / -1' } } })).toBeNull();
    expect(plan({ content: { base: { columnSpan: 4 } } })).toBeNull();
    // Another size's, a hover's, or anything else: still drawn.
    expect(plan({ container: { phone: { gridTemplate: '1fr' } } })).not.toBeNull();
    expect(plan({ figure: { 'base:hover': { customCss: 'grid-column: 1 / -1' } } })).not.toBeNull();
    expect(plan({ figure: { base: { customCss: 'opacity: 0.5', maxWidth: '400px' } } })).not.toBeNull();
    // A split of the space after the gap is driven by each part's own width in the row.
    const space: SplitHandle = { ...HANDLE, sizing: 'space' };
    expect(plan({ figure: { base: { maxWidth: '400px' } } }, space)).toBeNull();
    expect(plan({ content: { base: { customCss: 'flex: 1' } } }, space)).toBeNull();
    // ...and by the holder's own columns where it lays them out on a grid.
    expect(plan({ container: { base: { customCss: 'grid-template-columns: 1fr 1fr' } } }, space)).toBeNull();
  });

  it('reads the parts the page measured for a split, leaving out anything malformed', () => {
    expect(
      handlePartsOf({
        content: { box: COPY, rtl: false },
        container: { box: PICTURE, rtl: true, cols: COLS, inner: { x: 100, width: 1290 }, gap: 30 },
        row: { box: PICTURE, rtl: false, inner: { x: 'a', width: 1 }, gap: -1 },
        figure: { box: { x: 'a' } },
        'bad id!': { box: COPY }
      })
    ).toEqual({
      content: { box: COPY, rtl: false },
      container: { box: PICTURE, rtl: true, cols: COLS, inner: { x: 100, width: 1290 }, gap: 30 },
      row: { box: PICTURE, rtl: false }
    });
    expect(handlePartsOf([COPY])).toEqual({});
    // A part drawn at another size than its tracks (scaled, say) is kept as that alone.
    expect(handlePartsOf({ container: { box: PICTURE, rtl: true, distorted: true, cols: COLS, inner: { x: 1, width: 2 } } })).toEqual({
      container: { box: PICTURE, rtl: true, distorted: true }
    });
  });

  it('draws no divider for a split that names a distorted part, leaving every other split its own', () => {
    const parts = handlePartsOf({
      content: { box: COPY, rtl: false },
      figure: { box: PICTURE, rtl: false },
      container: { box: PICTURE, rtl: false, cols: COLS },
      aside: { box: COPY, rtl: false, distorted: true },
      other: { box: PICTURE, rtl: false }
    });
    expect(splitMeasured(HANDLE, parts)).toEqual({ a: parts[HANDLE.between[0]], b: parts[HANDLE.between[1]], holder: parts.container });
    // One of its two parts, or the part holding them, distorted: none for it.
    const near: SplitHandle = { ...HANDLE, between: ['aside', 'other'], part: 'container' };
    expect(splitMeasured(near, parts)).toBeNull();
    expect(splitMeasured(HANDLE, { ...parts, container: { ...parts.container, distorted: true } })).toBeNull();
    // Either part not shown.
    expect(splitMeasured({ ...HANDLE, between: ['content', 'gone'] }, parts)).toBeNull();
    // Held by a part it names itself: no holder apart from them.
    expect(splitMeasured({ ...HANDLE, part: HANDLE.between[0] }, parts)?.holder).toBeUndefined();
  });
});

describe('a split and a variable that belong to some layouts (#5625)', () => {
  /** The fixture with the split and its variable belonging to the Split hero's default layout alone. */
  const byLayout = () => {
    const f = fresh();
    f.def.parts.container.variables = { copyShare: { ...SPLIT, variants: { layout: ['default'] } } };
    f.def.handles = [{ ...HANDLE, variants: { layout: ['default'] } }];
    return f;
  };
  const switchTo = (s: ProjectState, f: ReturnType<typeof fresh>, layout: string) =>
    applyOperations(s, [{ type: 'instance.setVariant', owner: f.owner, nodeId: f.inst.id, axis: 'layout', variant: layout } as never])
      .state;
  const whole = (f: ReturnType<typeof fresh>) => ({ owner: f.owner, instancePath: [], nodeId: f.inst.id });

  it('draws the divider, and offers the variable, only on a placement showing those options, keeping its value through a switch', () => {
    const f = byLayout();
    expect(selectedSplits(f.s, whole(f))?.handles).toEqual([f.def.handles![0]]);
    const enumOf = (st: ProjectState) =>
      (
        selectionTools(st, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!.parameters
          .properties as Record<string, { items: { properties: { property: { enum?: string[] } } } }>
      ).styles.items.properties.property.enum ?? [];
    expect(enumOf(f.s)).toContain('var:copyShare');
    let s = setVar(f, 7).state;
    s = switchTo(s, f, 'media-start');
    // Not drawn, not offered to the assistant, not told as the placement's: the layout's CSS doesn't read it.
    expect(selectedSplits(s, whole(f))).toBeNull();
    expect(selectedSplits(s, partRef(f, 'figure'))).toBeNull();
    expect((describeSelection(s, whole(f)) as { variables?: unknown }).variables).toBeUndefined();
    const tool = selectionTools(s, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!;
    const offered = (tool.parameters.properties as Record<string, { items: { properties: { property: { enum: string[] } } } }>).styles;
    expect(offered.items.properties.property.enum ?? []).not.toContain('var:copyShare');
    // Kept, and reported nowhere: still the placement's, written as ever (the layout's CSS decides whether it reads it).
    expect(placedAfter(s, f).overrides?.container).toEqual({ base: { 'var:copyShare': 7 } });
    expect(placementCss(s, placedAfter(s, f))).toMatch(/--hero-split: 7 !important/);
    expect(validateState(s).filter((d) => d.code.startsWith('STYLE_VARIABLE') || d.code === 'VARIABLE_DECLARATION_INVALID')).toEqual([]);
    // And there again on switching back.
    s = switchTo(s, f, 'default');
    expect(selectedSplits(s, whole(f))?.handles).toHaveLength(1);
    expect(planVariableSplit(f.def, placedAfter(s, f), f.owner, f.def.handles![0], 'base', 'desktop')?.value).toBe(7);
    expect((describeSelection(s, whole(f)) as { variables?: unknown }).variables).toEqual({
      container: { 'var:copyShare': expect.objectContaining({ set: { base: 7 }, variants: { layout: ['default'] } }) }
    });
  });

  it('offers a split of other parts on the other layout, each with its own value', () => {
    const f = byLayout();
    f.def.parts.figure.variables = { pictureShare: { ...SPLIT, css: '--hero-picture', default: 6, variants: { layout: ['media-start'] } } };
    const other: SplitHandle = {
      ...HANDLE,
      label: 'Picture and copy',
      part: 'figure',
      variable: 'pictureShare',
      between: ['figure', 'content']
    };
    f.def.handles = [...f.def.handles!, other];
    expect(validateState(f.s).filter((d) => d.code.includes('VARIABLE') || d.code.includes('HANDLE'))).toEqual([]);
    expect(selectedSplits(f.s, whole(f))?.handles.map((h) => h.variable)).toEqual(['copyShare']);
    let s = setVar(f, 4).state;
    s = switchTo(s, f, 'media-start');
    expect(selectedSplits(s, whole(f))?.handles.map((h) => h.variable)).toEqual(['pictureShare']);
    // The figure selected offers only the split that belongs to the layout shown.
    expect(selectedSplits(s, partRef(f, 'figure'))?.handles).toEqual([other]);
    expect(selectedSplits(f.s, partRef(f, 'figure'))?.handles.map((h) => h.variable)).toEqual(['copyShare']);
    // Each keeps its own value: one set here leaves the other layout's as it was.
    s = applyOperations(s, [
      {
        type: 'node.setStyle',
        owner: f.owner,
        nodeId: f.inst.id,
        partId: 'figure',
        scope: 'base',
        property: 'var:pictureShare',
        value: 8
      } as never
    ]).state;
    expect(planVariableSplit(f.def, placedAfter(s, f), f.owner, other, 'base', 'desktop')?.value).toBe(8);
    s = switchTo(s, f, 'default');
    expect(planVariableSplit(f.def, placedAfter(s, f), f.owner, f.def.handles![0], 'base', 'desktop')?.value).toBe(4);
    expect(placedAfter(s, f).overrides).toMatchObject({
      container: { base: { 'var:copyShare': 4 } },
      figure: { base: { 'var:pictureShare': 8 } }
    });
  });

  it('draws a split that belongs to fewer options than its variable only on those, the variable offered on the rest', () => {
    const f = fresh();
    f.def.handles = [{ ...HANDLE, variants: { layout: ['default'] } }];
    expect(selectedSplits(f.s, whole(f))?.handles).toHaveLength(1);
    const s = switchTo(f.s, f, 'media-start');
    expect(selectedSplits(s, whole(f))).toBeNull();
    expect((describeSelection(s, whole(f)) as { variables?: Record<string, unknown> }).variables?.container).toBeDefined();
  });

  it('reports a damaged split in Project health without stopping the check', () => {
    const f = fresh();
    (f.def.parts as Record<string, unknown>).figure = null;
    expect(() => validateState(f.s)).not.toThrow();
    expect(
      validateState(f.s)
        .filter((d) => d.code === 'VARIABLE_DECLARATION_INVALID')
        .map((d) => d.message)
        .join(' ')
    ).toMatch(/needs "between": two different parts/);
  });

  it('reports a project component whose variable names an option it no longer has, keeping what was saved', () => {
    const f = byLayout();
    const s = setVar(f, 7).state;
    // A hand edit takes the option away (the editor's own removal is refused, below).
    delete s.components[f.def.id].variantAxes!.layout.options.default;
    s.components[f.def.id].variantAxes!.layout.default = 'media-start';
    const found = validateState(s).filter((d) => d.code === 'VARIABLE_DECLARATION_INVALID');
    // Once for the variable and once for its split, each told by its component.
    expect(found).toHaveLength(2);
    expect(found.every((d) => d.owner?.id === f.def.id && d.site === 'variables')).toBe(true);
    const said = found.map((d) => d.message).join(' ');
    expect(said).toMatch(/the variable copyShare names the layout "default", which the component does not have/);
    expect(said).toMatch(/handle 1 \(Copy and picture\) names the layout "default"/);
    // Offered nowhere, drawn nowhere, still written.
    expect(selectedSplits(s, whole(f))).toBeNull();
    expect(placementCss(s, placedAfter(s, f))).toMatch(/--hero-split: 7 !important/);
  });

  it('can’t lose the option a variable or a split belongs to from a project’s own component', () => {
    const f = byLayout();
    f.def.owner = 'project';
    expect(() =>
      applyOperations(f.s, [{ type: 'component.removeVariant', definitionId: f.def.id, axis: 'layout', variant: 'default' }])
    ).toThrow(/the layout "default" can't be removed while one of its variables or handles belongs to it: .*names the layout "default"/);
    // Another option is free to go.
    expect(() =>
      applyOperations(f.s, [{ type: 'component.removeVariant', definitionId: f.def.id, axis: 'layout', variant: 'media-start' }])
    ).not.toThrow();
    // An option that is not the default, too.
    const other = fresh();
    other.def.owner = 'project';
    other.def.parts.container.variables = { copyShare: { ...SPLIT, variants: { layout: ['media-start'] } } };
    expect(() =>
      applyOperations(other.s, [{ type: 'component.removeVariant', definitionId: other.def.id, axis: 'layout', variant: 'media-start' }])
    ).toThrow(/names the layout "media-start"/);
    // A split alone belonging to it holds it as well.
    const handleOnly = fresh();
    handleOnly.def.owner = 'project';
    handleOnly.def.handles = [{ ...HANDLE, variants: { layout: ['default'] } }];
    expect(() =>
      applyOperations(handleOnly.s, [
        { type: 'component.removeVariant', definitionId: handleOnly.def.id, axis: 'layout', variant: 'default' }
      ])
    ).toThrow(/handle 1 \(Copy and picture\) names the layout "default"/);
  });
});

describe('a part variable as a placement sets it', () => {
  it('is stored by scope in the part’s overrides, a container width’s too, and written into the part’s class', () => {
    const f = fresh();
    const r = setVar(f, 6);
    expect(placedAfter(r.state, f).overrides?.container).toEqual({ base: { 'var:copyShare': 6 } });
    expect(placementCss(r.state, placedAfter(r.state, f))).toMatch(/--hero-split: 6 !important/);
    expect(placementCss(r.state, placedAfter(r.state, f))).not.toMatch(/var:copyShare/);
    const wide = setVar(f, 8, { scope: 'cq-wide' });
    expect(placedAfter(wide.state, f).overrides?.container).toEqual({ 'cq-wide': { 'var:copyShare': 8 } });
    // A later release may write it under another CSS name: what is saved is unchanged, and the page follows.
    const renamed = structuredClone(r.state);
    renamed.components[f.def.id].parts.container.variables = { copyShare: { ...SPLIT, css: '--hero-copy' } };
    expect(placementCss(renamed, placedAfter(renamed, f))).toMatch(/--hero-copy: 6 !important/);
    expect(placedAfter(setVar({ ...f, s: r.state }, null).state, f).overrides?.container).toBeUndefined();
  });

  it('refuses a value off its bounds or steps, in a state, on an element, or one the part does not declare', () => {
    const f = fresh();
    expect(() => setVar(f, 10)).toThrow(/Copy width takes a number from 3 to 9; 10 is outside that/);
    expect(() => setVar(f, 5.5)).toThrow(/steps of 1/);
    expect(() => setVar(f, '6')).toThrow(/takes a number/);
    expect(() => setVar(f, 6, { state: 'hover' })).toThrow(/set at rest only/);
    expect(() => setVar(f, 6, { partId: 'content' })).toThrow(
      /declares no variable var:copyShare on its part "content"\. It declares var:copyShare on container/
    );
    // Its CSS name is not how it is set.
    expect(() => setVar(f, 6, { property: '--hero-split' })).toThrow(/is a variable's CSS name; set the variable by its ID, as "var:<id>"/);
    expect(() =>
      applyOperations(f.s, [
        {
          type: 'node.setStyle',
          owner: f.owner,
          nodeId: f.inst.id,
          partId: 'container',
          scope: 'base',
          property: '--so-gap',
          value: 1
        } as never
      ])
    ).toThrow(/--so-gap is a variable's CSS name/);
    // One a theme update took away can still be cleared.
    expect(() => setVar(f, null, { partId: 'content' })).not.toThrow();
  });

  it('is written only where the part declares it, at rest, with a value it takes: a leftover changes nothing', () => {
    const f = fresh();
    const n = placedAfter(f.s, f);
    n.overrides = {
      container: {
        base: { 'var:copyShare': 12, '--hero-split': 6, maxWidth: '900px' } as never,
        'base:hover': { 'var:copyShare': 6 } as never
      },
      content: { base: { 'var:copyShare': 5 } as never }
    };
    const css = placementCss(f.s, n);
    expect(css).not.toMatch(/--hero-split/);
    expect(css).toMatch(/max-width: 900px/);
    n.overrides = { container: { desktop: { 'var:copyShare': 7 } as never } };
    expect(placementCss(f.s, n)).toMatch(/--hero-split: 7 !important/);
  });

  it('is never written by an element’s own styles or a design’s options, where nothing declares it', () => {
    const f = fresh();
    // A box on the page around the hero, its styles hand-edited to set the hero's variable for it to inherit.
    const box = applyOperations(f.s, [{ type: 'node.insert', owner: f.owner, parentId: null, index: 0, primitive: 'container' } as never]);
    const boxId = String(box.results[0].nodeId);
    const page = box.state.pages[f.owner.id];
    (page.nodes[boxId] as { styles?: unknown }).styles = { base: { '--hero-split': 20, 'var:copyShare': 4, paddingBlock: '8px' } };
    // A design whose option and node styles set it too.
    const design = structuredClone(
      foundationDesign({
        componentId: 'test.box',
        name: 'Box',
        properties: { heading: P.str('Heading', 'Box') },
        parts: { root: { nodeId: 'root', label: 'Section' } },
        variantAxes: {
          tone: {
            label: 'Tone',
            default: 'plain',
            options: {
              plain: { label: 'Plain' },
              wide: { label: 'Wide', styles: { root: { base: { '--hero-split': 9, 'var:copyShare': 9 } as never } } }
            }
          }
        },
        build: (b) =>
          b.el('root', 'section', { name: 'Section', styles: { base: { '--hero-split': 8, paddingBlock: '4px' } as never } }, [])
      })
    );
    box.state.components[design.id] = design;
    const site = generateSiteCss(box.state);
    expect(site).toMatch(/padding-block: 8px/);
    expect(site).not.toMatch(/--hero-split/);
    const components = generateComponentsCss(box.state);
    expect(components).toMatch(/padding-block: 4px/);
    expect(components).not.toMatch(/--hero-split/);
  });

  it('leaves a part’s styles that are not a record out of the page, and reports them, without stopping the rest', () => {
    const f = fresh();
    const n = placedAfter(f.s, f);
    n.overrides = { container: null as never, content: { base: { maxWidth: '600px' } } };
    let css = '';
    expect(() => (css = generateSiteCss(f.s))).not.toThrow();
    expect(placementCss(f.s, n)).toMatch(/max-width: 600px/);
    expect(css).toMatch(/max-width: 600px/);
    expect(validateState(f.s).find((d) => d.code === 'PART_STYLES_INVALID')?.message).toMatch(
      /the “container” part of .* not in the expected form/
    );
  });

  it('is flagged by the project’s health where the part does not declare it, or its value is not one it takes', () => {
    const f = fresh();
    const n = placedAfter(f.s, f);
    n.overrides = { container: { base: { 'var:copyShare': 12 } as never }, content: { tablet: { 'var:copyShare': 5 } as never } };
    const found = validateState(f.s).filter((d) => d.code.startsWith('STYLE_VARIABLE'));
    expect(found.map((d) => d.code).sort()).toEqual(['STYLE_VARIABLE_UNKNOWN', 'STYLE_VARIABLE_VALUE']);
    expect(found.find((d) => d.code === 'STYLE_VARIABLE_VALUE')?.message).toMatch(/takes a number from 3 to 9; 12 is outside that/);
    n.overrides = { container: { base: { 'var:copyShare': 6 } as never } };
    expect(validateState(f.s).filter((d) => d.code.startsWith('STYLE_VARIABLE'))).toEqual([]);
    // Saved under its CSS name, which is not how a value is kept: reported, so it can be cleared.
    n.overrides = { container: { base: { '--hero-split': 6 } as never } };
    expect(validateState(f.s).map((d) => d.code)).toContain('STYLE_VARIABLE_UNKNOWN');
  });

  it('shows in the Inspector before its save, as the number the stylesheet writes', () => {
    const f = fresh();
    const pick = {
      state: f.s,
      owner: f.owner,
      nodeId: f.inst.id,
      partId: 'container',
      scope: 'base' as const,
      property: 'var:copyShare',
      size: 'desktop' as const
    };
    // Shown under the CSS name the part's stylesheet reads, and only a value it takes.
    expect(stylePreview({ ...pick, value: 7 })?.decls).toEqual([['--hero-split', '7']]);
    expect(stylePreview({ ...pick, value: 12 })).toBeNull();
    expect(stylePreview({ ...pick, property: '--hero-split', value: 7 })).toBeNull();
    expect(stylePreview({ ...pick, value: 'wide' })).toBeNull();
    expect(stylePreview({ ...pick, value: 7, inState: 'hover' })).toBeNull();
    // Desktop's own value would cover All sizes' on the desktop canvas: it waits for its save.
    const n = placedAfter(f.s, f);
    n.overrides = { container: { desktop: { 'var:copyShare': 7 } as never } };
    expect(stylePreview({ ...pick, value: 6 })).toBeNull();
    expect(stylePreview({ ...pick, scope: 'desktop', value: 6 })?.decls).toEqual([['--hero-split', '6']]);
    // One the stylesheet leaves out (off its bounds, or kept under its CSS name) covers nothing.
    n.overrides = { container: { desktop: { 'var:copyShare': 12, '--hero-split': 4 } as never } };
    expect(stylePreview({ ...pick, value: 6 })?.decls).toEqual([['--hero-split', '6']]);
  });

  it('shows in its Inspector field what the page shows, and offers Reset for whatever is set there', () => {
    const field = (value: unknown, under?: unknown) =>
      renderToStaticMarkup(
        createElement(VariableField, {
          name: 'var:copyShare',
          spec: SPLIT,
          value: value as never,
          under: under as never,
          onSet: () => undefined
        })
      );
    const slider = (html: string) =>
      Number(/type="range"[^>]*value="([^"]+)"|value="([^"]+)"[^>]*type="range"/.exec(html)!.slice(1).find(Boolean));
    // Set to a value it takes: that, with Reset.
    expect(slider(field(7))).toBe(7);
    expect(field(7)).toMatch(/Reset copy width/);
    // Out of range since a theme update (the page leaves it out): what shows through, still with Reset, and why.
    const narrowed = field(12, 6);
    expect(slider(narrowed)).toBe(6);
    expect(narrowed).toMatch(/Reset copy width/);
    expect(narrowed).toMatch(/12 is not a value it takes/);
    // Malformed: the default, with Reset.
    const malformed = field('wide');
    expect(slider(malformed)).toBe(5);
    expect(malformed).toMatch(/Reset copy width/);
    // Nothing set: what shows through, a malformed one through too counting as none, and no Reset.
    expect(slider(field(undefined, 4))).toBe(4);
    expect(slider(field(undefined, 40))).toBe(5);
    expect(field(undefined, 4)).not.toMatch(/Reset copy width/);
  });

  it('is pasted only onto the same part of the same component, declaring the same variable and taking the value', () => {
    const f = fresh();
    const s = setVar(f, 7).state;
    const copy = captureStyle(s, partRef(f, 'container'))!;
    const onto = planStylePaste(s, copy, partRef(f, 'container'), 'every');
    expect(onto.rows.find((r) => r.property === 'var:copyShare')).toMatchObject({ status: 'same', label: 'Copy width' });
    const elsewhere = planStylePaste(s, copy, partRef(f, 'content'), 'every');
    expect(elsewhere.rows.find((r) => r.property === 'var:copyShare')).toMatchObject({
      status: 'skip',
      reason: expect.stringMatching(/goes only onto that part of the same component/)
    });
    // Another component declaring a variable of the same ID on a part of the same name: it means something else there.
    const stranger = structuredClone(s);
    stranger.components[f.def.id] = { ...stranger.components[f.def.id], componentId: 'hero.other' };
    const across = planStylePaste(stranger, copy, partRef(f, 'container'), 'every');
    expect(across.rows.find((r) => r.property === 'var:copyShare')).toMatchObject({
      status: 'skip',
      reason: expect.stringMatching(/goes only onto that part of the same component/)
    });
    // Onto the placement before it was set: one edit of the variable on the part.
    const before = planStylePaste(f.s, copy, partRef(f, 'container'), 'every');
    expect(before.rows.find((r) => r.property === 'var:copyShare')?.status).not.toMatch(/skip|same/);
    expect(before.operations).toContainEqual(
      expect.objectContaining({ type: 'node.setStyle', partId: 'container', property: 'var:copyShare', value: 7 })
    );
    // Onto another placement whose part takes a narrower range, a value outside it is left out.
    const narrow = structuredClone(s);
    const def = narrow.components[f.def.id];
    def.parts.container.variables = { copyShare: { ...SPLIT, max: 6, presets: undefined } };
    const other = planStylePaste(narrow, copy, partRef(f, 'container'), 'every');
    expect(other.rows.find((r) => r.property === 'var:copyShare')).toMatchObject({
      status: 'skip',
      reason: expect.stringMatching(/from 3 to 6/)
    });
  });
});

describe('the assistant reads and sets a part’s variables', () => {
  it('lists each part’s variables, with what the placement sets, and offers them to its style tool on that part', () => {
    const f = fresh();
    const detail = componentDetail(f.def) as { parts: Record<string, { variables?: unknown }> };
    expect(detail.parts.container.variables).toEqual({
      'var:copyShare': { label: 'Copy width', min: 3, max: 9, step: 1, default: 5, presets: SPLIT.presets }
    });
    expect(detail.parts.content.variables).toBeUndefined();
    const s = setVar(f, 7).state;
    const said = describeSelection(s, { owner: f.owner, instancePath: [], nodeId: f.inst.id }) as { variables?: Record<string, unknown> };
    expect(said.variables).toEqual({ container: { 'var:copyShare': expect.objectContaining({ default: 5, set: { base: 7 } }) } });
    const tool = selectionTools(s, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!;
    const styles = (tool.parameters.properties as Record<string, { items: { properties: { property: { enum: string[] } } } }>).styles;
    expect(styles.items.properties.property.enum).toContain('var:copyShare');
    expect(tool.description).toMatch(/var:copyShare on part "container" \(Copy width: 3 to 9, default 5; 4 Wide picture, 6 Even\)/);
    // A small or constrained model reads the brief in place of the description: it says how a variable is sent too.
    for (const compact of [false, true]) {
      const brief = selectionTools(s, { owner: f.owner, nodeId: f.inst.id }, { compact })!.find(
        (t) => t.name === 'style_selected_element'
      )!.brief;
      expect(brief).toMatch(
        /"var:" property .*a number on the part that declares it \(var:copyShare on partId "container", 3 to 9\), with no state, at any scope; null clears it/
      );
    }
    // With what it is for, where the component says.
    const described = structuredClone(s);
    described.components[f.def.id].parts.container.variables = { copyShare: { ...SPLIT, description: 'Columns the copy takes.' } };
    const withWhy = selectionTools(described, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!;
    expect(withWhy.description).toMatch(/\(Copy width, Columns the copy takes: 3 to 9/);
    // A leftover the part no longer declares is offered too, so it can be cleared.
    placedAfter(s, f).overrides = { ...placedAfter(s, f).overrides, content: { tablet: { 'var:oldSplit': 4 } as never } };
    const again = selectionTools(s, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!;
    const offered = (again.parameters.properties as Record<string, { items: { properties: { property: { enum: string[] } } } }>).styles;
    expect(offered.items.properties.property.enum).toContain('var:oldSplit');
    // A leftover alone, where its part declares none now: the brief still says null clears it.
    const bare = structuredClone(s);
    delete bare.components[f.def.id].parts.container.variables;
    const left = selectionTools(bare, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!;
    expect(left.brief).toMatch(
      /A "var:" property is a leftover no part declares now: it only takes null, on the part and at the scope it is set, with no state/
    );
    expect(left.brief).not.toMatch(/a number/);
    // Beside one the part declares, the leftover is told apart.
    expect(again.brief).toMatch(/var:copyShare on partId "container", 3 to 9.* A "var:" property not listed is a leftover/);
    // With no variable at all, the brief says nothing of them.
    const none = structuredClone(bare);
    placedAfter(none, f).overrides = {};
    expect(
      selectionTools(none, { owner: f.owner, nodeId: f.inst.id })!.find((t) => t.name === 'style_selected_element')!.brief
    ).not.toMatch(/var:/);
  });
});

describe('the assistant’s tools take a part’s variables where they are placed', () => {
  const hostFor = (get: () => ProjectState, set: (s: ProjectState) => void, measure = false) =>
    ({
      state: get,
      revision: () => 1,
      diagnostics: () => validateState(get()),
      apply: async (ops: EditOperation[]) => {
        const r = applyOperations(get(), ops);
        set(r.state);
        return { ok: true, revision: 2, results: r.results };
      },
      ...(measure
        ? {
            inspectComponent: async (steps: ComponentPreviewStep[]) =>
              steps.map((st): ComponentPreviewResult => ({
                state: 'ready',
                width: st.width,
                definitionId: 'x',
                bounds: null,
                text: '',
                report: {
                  viewportWidth: st.width,
                  issues: [],
                  runtimeErrors: [],
                  checks: { contrast: { checked: 1, failed: 0, unverified: 0 } },
                  gaps: []
                }
              }))
          }
        : {})
    }) as unknown as Parameters<typeof executeTool>[2];

  it('names them, with their bounds, in what inspect_component says of the component', async () => {
    const f = fresh();
    const out = await executeTool(
      'inspect_component',
      JSON.stringify({ definitionId: f.def.id }),
      hostFor(
        () => f.s,
        () => undefined,
        true
      ),
      'c1'
    );
    expect(out.ok, JSON.stringify(out.content)).toBe(true);
    expect((out.content as { variables?: unknown }).variables).toEqual({
      container: { 'var:copyShare': { label: 'Copy width', min: 3, max: 9, step: 1, default: 5, presets: SPLIT.presets } }
    });
  });

  it('sets one on a code section placed inside a design, held to its part’s declaration', async () => {
    const f = fresh();
    let s = f.s;
    const design = (value: unknown, part = 'container') => ({
      name: 'Hero band',
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['hero'] },
        { kind: 'instance', id: 'hero', definitionId: f.def.id, styles: [{ part, property: 'var:copyShare', value }] }
      ]
    });
    const host = hostFor(
      () => s,
      (next) => (s = next)
    );
    const refused = await executeTool('upsert_managed_component', JSON.stringify(design(12)), host, 'm1');
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.content)).toMatch(/takes a number from 3 to 9; 12 is outside that/);
    const elsewhere = await executeTool('upsert_managed_component', JSON.stringify(design(6, 'content')), host, 'm2');
    expect(JSON.stringify(elsewhere.content)).toMatch(/part \\"content\\" declares no variable var:copyShare/);
    const made = await executeTool('upsert_managed_component', JSON.stringify(design(6)), host, 'm3');
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    const band = Object.values(s.components).find((d) => d.name === 'Hero band')!;
    expect((band.tree!.nodes.hero as InstanceNode).overrides).toEqual({ container: { base: { 'var:copyShare': 6 } } });
  });
});

describe('a section swap', () => {
  it('carries a variable only to the same component’s part declaring it, and says which it leaves behind', () => {
    const f = fresh();
    const s = setVar(f, 7).state;
    const tree = s.pages[f.owner.id];
    const node = placedAfter(s, f);
    // The same contract (another theme's hero.split, say): kept.
    const twin = { ...structuredClone(f.def), id: 'other.hero-split' };
    expect(planSwap(s, f.owner, tree, node, twin).overrides?.container).toEqual({ base: { 'var:copyShare': 7 } });
    // Another component with a variable of that ID on a part of that name: dropped, and named in the swap's preview.
    const other = { ...structuredClone(f.def), id: 'other.hero', componentId: 'hero.other' };
    const plan = planSwap(s, f.owner, tree, node, other);
    expect(plan.overrides?.container).toEqual({ base: {} });
    expect(plan.restyled).toContain('Copy width of Container');
  });
});

describe('a component’s own edits keep its variables and splits in step', () => {
  it('keeps a part’s variables when it is renamed, and drops a split whose part is removed', () => {
    const f = fresh();
    f.s.components[f.def.id] = { ...f.s.components[f.def.id], owner: 'project' };
    const renamed = applyOperations(f.s, [
      { type: 'component.setPart', definitionId: f.def.id, partId: 'container', nodeId: 'container', label: 'Row' } as never
    ]).state;
    expect(renamed.components[f.def.id].parts.container).toMatchObject({ label: 'Row', variables: { copyShare: SPLIT } });
    // An edit that would leave a split the loader refuses is refused: a split's part placing itself on its columns.
    expect(() =>
      applyOperations(renamed, [
        {
          type: 'component.setPart',
          definitionId: f.def.id,
          partId: 'figure',
          nodeId: 'figure',
          label: 'Image container',
          styleControls: ['width', 'columnSpan']
        } as never
      ])
    ).toThrow(/splits part "figure", which declares columnSpan/);
    const removed = applyOperations(renamed, [{ type: 'component.removePart', definitionId: f.def.id, partId: 'figure' } as never]).state;
    expect(removed.components[f.def.id].handles).toBeUndefined();
  });
});
