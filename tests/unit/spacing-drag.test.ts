import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ListItem, ProjectState, ResponsiveScope, StyleValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { placementStyleControls } from '@shared/styles';
import {
  SPACING_HANDLES,
  dragLabel,
  GRIP_HALF,
  dragValue,
  draggedSize,
  handlesTarget,
  onScreen,
  paddingFollow,
  paddingGripAt,
  planHandle,
  previewDecls,
  previewMedia,
  spaceScale,
  spaceSignature,
  spaceTokens,
  spacingUnchanged,
  spacingOp,
  spacingTarget,
  storedSpacing,
  type SpaceStop,
  type SpacingHandle,
  type SpacingTarget
} from '../../src/renderer/src/lib/spacing-drag';
import { chosenReach, itemReachKey, reachByItem, showReach } from '../../src/renderer/src/lib/item-reach';
import { LONG_HALF, planGap } from '../../src/renderer/src/lib/layout-drag';
import { spacingOf, spaceSizes } from '../../src/renderer/src/lib/payload';
import { projectDesign } from './fixtures/packs';
import { placeOnHome, splitHero } from './fixtures/inspector-workflows-designs';
import { addEntryList, addPosts } from './fixtures/entry-list-design';

// The foundation theme's spacing scale, as the page measures it at a desktop width.
const SCALE: SpaceStop[] = [
  { token: 'space.2xs', label: '2XS', px: 4 },
  { token: 'space.xs', label: 'XS', px: 8 },
  { token: 'space.sm', label: 'Small', px: 12 },
  { token: 'space.md', label: 'Medium', px: 16 },
  { token: 'space.lg', label: 'Large', px: 24 },
  { token: 'space.xl', label: 'XL', px: 32 },
  { token: 'space.2xl', label: '2XL', px: 48 },
  { token: 'space.3xl', label: '3XL', px: 72 },
  { token: 'space.section', label: 'Section', px: 120 }
];

describe('draggedSize: pointer travel at the canvas zoom', () => {
  it('takes screen pixels back through the zoom', () => {
    expect(draggedSize(24, 20, 1, 1)).toBe(44);
    expect(draggedSize(24, 20, 0.5, 1)).toBe(64);
    expect(draggedSize(24, 20, 2, 1)).toBe(34);
  });

  it('grows the way the handle faces and shrinks the other way', () => {
    const bottom = SPACING_HANDLES.find((h) => h.box === 'padding' && h.side === 'bottom')!;
    expect(draggedSize(48, -30, 1, bottom.grow)).toBe(78);
    expect(draggedSize(48, 30, 1, bottom.grow)).toBe(18);
  });

  it('never goes below zero', () => {
    expect(draggedSize(16, -200, 1, 1)).toBe(0);
  });

  it('treats a missing or broken zoom as 1, and broken travel as none', () => {
    expect(draggedSize(10, 10, 0, 1)).toBe(20);
    expect(draggedSize(10, 10, -2, 1)).toBe(20);
    expect(draggedSize(10, 10, Number.NaN, 1)).toBe(20);
    expect(draggedSize(Number.NaN, 10, 1, 1)).toBe(10);
    expect(draggedSize(10, Number.NaN, 1, 1)).toBe(10);
  });

  it('turns the same drag into the same page distance at a fractional fit zoom, either way', () => {
    const top = SPACING_HANDLES[0];
    expect(draggedSize(24, 30, 0.75, top.grow)).toBeCloseTo(64);
    expect(draggedSize(24, -15, 0.75, top.grow)).toBeCloseTo(4);
    expect(draggedSize(24, onScreen(40, 0.75), 0.75, top.grow)).toBeCloseTo(64);
  });

  it('lets a margin go below zero, never padding', () => {
    expect(draggedSize(-12, -10, 1, 1, true)).toBe(-22);
    expect(draggedSize(-12, -10, 1, 1)).toBe(0);
  });

  it('draws frame pixels at the zoom', () => {
    expect(onScreen(24, 0.5)).toBe(12);
    expect(onScreen(24, 1.25)).toBe(30);
    expect(onScreen(24, 0)).toBe(24);
  });
});

describe('dragValue: snapping to the spacing scale', () => {
  it('snaps to the nearest spacing site style', () => {
    expect(dragValue(25, SCALE, false)).toEqual({ value: { token: 'space.lg' }, px: 24, stop: SCALE[4] });
    expect(dragValue(60, SCALE, false).value).toEqual({ token: 'space.2xl' });
    expect(dragValue(61, SCALE, false).value).toEqual({ token: 'space.3xl' });
    expect(dragValue(500, SCALE, false).value).toEqual({ token: 'space.section' });
  });

  it('takes the smaller style on an even split', () => {
    expect(dragValue(20, SCALE, false).value).toEqual({ token: 'space.md' });
    expect(dragValue(96, SCALE, false).value).toEqual({ token: 'space.3xl' });
  });

  it('writes no space when zero is nearer than the smallest style', () => {
    expect(dragValue(1.9, SCALE, false)).toEqual({ value: '0', px: 0 });
    expect(dragValue(2, SCALE, false)).toEqual({ value: '0', px: 0 });
    expect(dragValue(2.1, SCALE, false).value).toEqual({ token: 'space.2xs' });
  });

  it('works from the sizes the page measured, in any order, whatever the styles are called', () => {
    const shuffled = [SCALE[8], SCALE[0], SCALE[5], SCALE[3]];
    expect(dragValue(30, shuffled, false).value).toEqual({ token: 'space.xl' });
    // Larger first: an even split still goes to the smaller.
    expect(dragValue(20, [SCALE[4], SCALE[3]], false).value).toEqual({ token: 'space.md' });
    const custom = [{ token: 'space.roomy', label: 'Roomy', px: 40 }];
    expect(dragValue(35, custom, false).value).toEqual({ token: 'space.roomy' });
  });

  it('keeps stops at least half a pixel apart, measured from the last one kept', () => {
    const close = [8, 8.25, 8.49, 8.5].map((px) => ({ token: `space.s${px}`, label: String(px), px }));
    expect(spaceScale(close).map((s) => s.px)).toEqual([8, 8.5]);
    expect(spaceScale([{ token: 'space.inf', label: 'Inf', px: Infinity }, SCALE[0]]).map((s) => s.token)).toEqual(['space.2xs']);
  });

  it('keeps the first of two styles the same size', () => {
    const alias = [...SCALE, { token: 'space.gutter', label: 'Gutter', px: 24 }];
    expect(dragValue(24, alias, false).value).toEqual({ token: 'space.lg' });
    expect(spaceScale(alias).map((s) => s.token)).not.toContain('space.gutter');
  });

  it('ignores a style the page could not measure', () => {
    const broken = [{ token: 'space.bad', label: 'Bad', px: Number.NaN }, { token: 'space.none', label: 'None', px: 0 }, SCALE[4]];
    expect(spaceScale(broken).map((s) => s.token)).toEqual(['space.lg']);
    expect(dragValue(3, broken, false)).toEqual({ value: '0', px: 0 });
    expect(dragValue(20, broken, false).value).toEqual({ token: 'space.lg' });
  });

  it('writes whole pixels for an exact margin below zero, and snaps one to zero at most', () => {
    expect(dragValue(-12.4, SCALE, true, true)).toEqual({ value: '-12px', px: -12 });
    expect(dragValue(-12.6, SCALE, true, true)).toEqual({ value: '-13px', px: -13 });
    expect(dragValue(-0.4, SCALE, true, true)).toEqual({ value: '0', px: 0 });
    expect(dragValue(-12.4, SCALE, false, true)).toEqual({ value: '0', px: 0 });
    expect(dragValue(-12.4, SCALE, true)).toEqual({ value: '0', px: 0 });
  });

  it('falls back to whole pixels when no style could be measured', () => {
    const none = [{ token: 'space.bad', label: 'Bad', px: Number.NaN }];
    expect(dragValue(30.2, none, false)).toEqual({ value: '30px', px: 30 });
  });

  it('writes whole pixels when dragged exactly, or with no styles to snap to', () => {
    expect(dragValue(37.4, SCALE, true)).toEqual({ value: '37px', px: 37 });
    expect(dragValue(37.6, [], false)).toEqual({ value: '38px', px: 38 });
    expect(dragValue(0.3, SCALE, true)).toEqual({ value: '0', px: 0 });
  });

  it('labels the HUD with the style and its size, or the size alone', () => {
    expect(dragLabel(dragValue(25, SCALE, false))).toBe('Large (24px)');
    expect(dragLabel(dragValue(37.4, SCALE, true))).toBe('37px');
    expect(dragLabel(dragValue(1, SCALE, false))).toBe('0px');
    expect(dragLabel(dragValue(100, [{ token: 'space.section', label: 'Section', px: 101.25 }], false))).toBe('Section (101px)');
  });
});

describe('the handles', () => {
  it('write padding on four sides and margin above and below, growing away from the content', () => {
    expect(SPACING_HANDLES.map((h) => [h.box, h.side, h.edge, h.pair, h.axis, h.grow])).toEqual([
      ['padding', 'top', 'paddingBlockStart', 'paddingBlock', 'y', 1],
      ['padding', 'bottom', 'paddingBlockEnd', 'paddingBlock', 'y', -1],
      ['padding', 'left', 'paddingInlineStart', 'paddingInline', 'x', 1],
      ['padding', 'right', 'paddingInlineEnd', 'paddingInline', 'x', -1],
      ['margin', 'top', 'marginBlockStart', null, 'y', -1],
      ['margin', 'bottom', 'marginBlockEnd', null, 'y', 1]
    ]);
  });
});

// ---------------------------------------------------------------------------
// Where a drag writes
// ---------------------------------------------------------------------------

const fresh = () => createStarterState('business', 'Test Studio', true);
const homeId = (s: ProjectState) => s.site.homePageId;
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: homeId(s) });
const placed = (s: ProjectState, componentId: string) => {
  const p = s.pages[homeId(s)];
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
};
const section = (s: ProjectState, componentId: string): ElementRef => ({
  owner: owner(s),
  instancePath: [],
  nodeId: placed(s, componentId).id
});
const part = (s: ProjectState, componentId: string, partId: string, itemId?: string): ElementRef => {
  const n = placed(s, componentId);
  return {
    owner: owner(s),
    instancePath: [n.id],
    nodeId: s.components[n.definitionId].parts[partId].nodeId,
    partId,
    ...(itemId ? { itemPath: [itemId] } : {})
  };
};
const handle = (box: SpacingHandle['box'], side: SpacingHandle['side']) => SPACING_HANDLES.find((h) => h.box === box && h.side === side)!;
const apply = (s: ProjectState, ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
/** A Split hero built in the editor, placed last on Home: a design whose root element and unnamed wrappers a pick can land on. */
const builtHero = (s: ProjectState) => placeOnHome(s, projectDesign(s, splitHero()));
const element = (offered: string[], styles: SpacingTarget['styles'] = {}): SpacingTarget => ({
  owner: { kind: 'page', id: 'p' },
  nodeId: 'n',
  styles,
  offered,
  everyItem: false
});
const EDGES = [
  'paddingBlockStart',
  'paddingBlockEnd',
  'paddingInlineStart',
  'paddingInlineEnd',
  'marginBlockStart',
  'marginBlockEnd',
  'paddingBlock',
  'paddingInline'
];

describe('spacingTarget: the styles a drag writes', () => {
  it('writes a section to its own styles, as the inspector does', () => {
    const s = fresh();
    const t = spacingTarget(s, section(s, 'hero.split'))!;
    expect(t).toMatchObject({ owner: owner(s), nodeId: placed(s, 'hero.split').id, partId: 'root', everyItem: false });
    expect(t.offered).toContain('paddingBlock');
  });

  it('writes a section picked by its design\u2019s root element to the section', () => {
    const s = fresh();
    const n = builtHero(s);
    const root = s.components[n.definitionId].tree!.rootIds[0];
    expect(spacingTarget(s, { owner: owner(s), instancePath: [n.id], nodeId: root, partId: 'root' })).toMatchObject({
      nodeId: n.id,
      partId: 'root'
    });
  });

  it('writes a part to the placement\u2019s styles for it, and every card of a list by default', () => {
    const s = fresh();
    const g = placed(s, 'features.grid');
    const first = (g.props.items as ListItem[])[0].id;
    expect(spacingTarget(s, part(s, 'features.grid', 'card', first))).toMatchObject({ nodeId: g.id, partId: 'card', everyItem: true });
    expect(spacingTarget(s, part(s, 'features.grid', 'card', first))?.itemId).toBeUndefined();
  });

  it('writes one card on its own once "This card" is chosen for it, or when it has styles of its own', () => {
    let s = fresh();
    const g = placed(s, 'features.grid');
    const [first, second] = (g.props.items as ListItem[]).map((i) => i.id);
    const chosen = spacingTarget(s, part(s, 'features.grid', 'card', first), (k) =>
      k === itemReachKey(owner(s), g.id, first) ? 'item' : undefined
    )!;
    expect(chosen).toMatchObject({ partId: 'card', itemId: first, everyItem: false });
    expect(spacingOp(chosen, 'base', 'paddingBlock', { token: 'space.lg' })).toEqual({
      type: 'node.setStyle',
      owner: owner(s),
      nodeId: g.id,
      partId: 'card',
      itemId: first,
      scope: 'base',
      property: 'paddingBlock',
      value: { token: 'space.lg' }
    });
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: g.id,
        partId: 'card',
        itemId: second,
        scope: 'base',
        property: 'background',
        value: '#dbeeff'
      }
    ]);
    expect(spacingTarget(s, part(s, 'features.grid', 'card', second))).toMatchObject({
      itemId: second,
      styles: { base: { background: '#dbeeff' } }
    });
    expect(spacingTarget(s, part(s, 'features.grid', 'card', second), () => 'all')).toMatchObject({ everyItem: true });
  });

  it('writes a part shown once to its placement alone, and a card picked from Layers to every card', () => {
    const s = fresh();
    const g = placed(s, 'features.grid');
    expect(spacingTarget(s, part(s, 'hero.split', 'container'))).toMatchObject({
      nodeId: placed(s, 'hero.split').id,
      partId: 'container',
      everyItem: false
    });
    const fromLayers = spacingTarget(s, part(s, 'features.grid', 'card'))!;
    expect(fromLayers).toMatchObject({ nodeId: g.id, partId: 'card', everyItem: true });
    expect(fromLayers.itemId).toBeUndefined();
  });

  it('shows a post card\u2019s change on every post of a list of them, which it styles all at once', () => {
    let s = addPosts(fresh(), [
      { entryId: 'en_post', title: 'Kiln day', publishedAt: '2099-01-02' },
      { entryId: 'en_other', title: 'Glaze night', publishedAt: '2099-01-01' }
    ]);
    s = apply(s, [{ type: 'node.insert', owner: owner(s), definitionId: addEntryList(s) }]);
    const t = spacingTarget(s, part(s, 'test.entry-list', 'card', 'en_post'))!;
    expect(t).toMatchObject({ partId: 'card', everyItem: true });
    expect(t.itemId).toBeUndefined();
  });

  it('follows the reach the inspector shows for a card over the one last chosen', () => {
    const s = fresh();
    const g = placed(s, 'features.grid');
    const first = (g.props.items as ListItem[])[0].id;
    const key = itemReachKey(owner(s), g.id, first);
    expect(key).toBe(JSON.stringify(['page', homeId(s), g.id, first]));
    reachByItem.set(key, 'all');
    const hide = showReach(key, 'item');
    expect(chosenReach(key)).toBe('item');
    expect(spacingTarget(s, part(s, 'features.grid', 'card', first), chosenReach)).toMatchObject({ itemId: first });
    hide();
    expect(chosenReach(key)).toBe('all');
    // Taking back an older registration leaves a newer one in place.
    const older = showReach(key, 'item');
    const newer = showReach(key, 'all');
    older();
    expect(chosenReach(key)).toBe('all');
    newer();
    reachByItem.delete(key);
    expect(chosenReach(key)).toBeUndefined();
  });

  it('writes nothing for an element inside a section that is not one of its parts', () => {
    const s = fresh();
    const n = builtHero(s);
    const def = s.components[n.definitionId];
    const named = new Set(Object.values(def.parts).map((p) => p.nodeId));
    const inner = Object.keys(def.tree!.nodes).find((id) => !named.has(id) && id !== def.tree!.rootIds[0])!;
    expect(inner).toBeDefined();
    expect(spacingTarget(s, { owner: owner(s), instancePath: [n.id], nodeId: inner })).toBeNull();
  });

  it('a drag that returns a default side to the size it showed saves nothing', () => {
    // Margin handle dragged toward less space on a side whose default is 0: it lands on 0 where it began.
    const toZero = dragValue(draggedSize(0, 20, 1, -1, true), SCALE, false, true);
    expect(toZero.value).toBe('0');
    expect(spacingUnchanged(undefined, toZero.value, toZero.px, 0)).toBe(true);
    // Landing on the token the default already resolves to is the same size.
    const onToken = dragValue(16, SCALE, false);
    expect(spacingUnchanged(undefined, onToken.value, onToken.px, 16)).toBe(true);
    // A drag down to 0 on a side whose default is larger still saves.
    const down = dragValue(0, SCALE, false);
    expect(spacingUnchanged(undefined, down.value, down.px, 16)).toBe(false);
    // Sides that showed other sizes, or a fraction of a pixel dropped to zero, still save.
    expect(spacingUnchanged(undefined, '0', 0, null)).toBe(false);
    expect(spacingUnchanged(undefined, '0', 0, 0.25)).toBe(false);
    // A side with a value stored compares with that value.
    expect(spacingUnchanged({ token: 'space.md' }, { token: 'space.md' }, 16, 24)).toBe(true);
    expect(spacingUnchanged({ token: 'space.md' }, '0', 0, 0)).toBe(false);
  });

  it('builds one valid node.setStyle edit for a section', () => {
    const s = fresh();
    const t = spacingTarget(s, section(s, 'hero.split'))!;
    const op = spacingOp(t, 'phone', 'paddingBlock', { token: 'space.lg' });
    expect(validateOperation(op).ok).toBe(true);
    const after = apply(s, [op]);
    expect((after.pages[homeId(s)].nodes[t.nodeId] as InstanceNode).overrides?.root?.phone).toEqual({
      paddingBlock: { token: 'space.lg' }
    });
    expect(storedSpacing(spacingTarget(after, section(after, 'hero.split'))!, 'phone', 'paddingBlock')).toEqual({ token: 'space.lg' });
  });

  it('snaps to the theme\u2019s spacing styles, by the CSS variable the page holds each in', () => {
    const tokens = spaceTokens(fresh());
    expect(tokens.find((t) => t.token === 'space.lg')).toEqual({ token: 'space.lg', label: 'Large', cssVar: '--so-space-lg' });
    expect(tokens.every((t) => t.token.startsWith('space.'))).toBe(true);
  });

  it('marks a measured scale stale when a spacing style\u2019s value changes, and only then', () => {
    const s = fresh();
    const sig = spaceSignature(s);
    expect(spaceSignature({ ...s, tokens: { ...s.tokens, overrides: { ...s.tokens.overrides, 'space.lg': '64px' } } })).not.toBe(sig);
    expect(spaceSignature({ ...s, tokens: { ...s.tokens, overrides: { ...s.tokens.overrides, 'color.brand': '#123456' } } })).toBe(sig);
  });
});

describe('handlesTarget: a code component’s part takes the size and spacing handles it declares (#4900)', () => {
  /** The project with one code component's part declaring other style controls. */
  const declaring = (s: ProjectState, componentId: string, partId: string, styleControls: string[]): ProjectState => {
    const defId = placed(s, componentId).definitionId;
    const def = s.components[defId];
    return {
      ...s,
      components: { ...s.components, [defId]: { ...def, parts: { ...def.parts, [partId]: { ...def.parts[partId], styleControls } } } }
    };
  };
  const handle = (box: SpacingHandle['box'], side: SpacingHandle['side']) => SPACING_HANDLES.find((h) => h.box === box && h.side === side)!;

  it('offers a part only the sizes and spacing its component declares for it', () => {
    const s = fresh();
    // Alignment is the inspector's alone: no handle drags it.
    expect(handlesTarget(s, part(s, 'hero.split', 'container'))?.offered).toEqual(['maxWidth', 'gap']);
    // The Split hero's Copy and Image container lie on the site's grid and size its picture (#4903); the picture itself
    // declares no size or spacing of its own, so it has no handles.
    expect(handlesTarget(s, part(s, 'hero.split', 'content'))?.offered).toEqual(['maxWidth', 'gap', 'columnSpan']);
    expect(handlesTarget(s, part(s, 'hero.split', 'figure'))?.offered).toEqual([
      'width',
      'maxWidth',
      'height',
      'aspectRatio',
      'columnSpan'
    ]);
    expect(handlesTarget(s, part(s, 'hero.split', 'media'))).toBeNull();
    // Content with image's picture declares Aspect ratio alone.
    const studio = createStarterState('studio', 'Test Studio', true);
    expect(handlesTarget(studio, part(studio, 'content.media', 'media'))?.offered).toEqual(['aspectRatio']);
    // A button that declares its padding and a min height has both, and none of its type or colours.
    expect(handlesTarget(s, part(s, 'hero.split', 'action'))?.offered).toEqual(['paddingBlock', 'paddingInline', 'minHeight']);
  });

  it('gives a part that declares neither a size nor spacing no handles at all', () => {
    const s = fresh();
    expect(handlesTarget(s, part(s, 'hero.split', 'eyebrow'))).toBeNull();
    expect(spacingTarget(s, part(s, 'hero.split', 'eyebrow'))).not.toBeNull();
    expect(
      handlesTarget(declaring(s, 'hero.split', 'action', ['color', 'radius', 'marginInline']), part(s, 'hero.split', 'action'))
    ).toBeNull();
    // One that lists nothing: the Inspector offers it the code parts' usual styles, padding among them, and the canvas
    // still draws nothing on it, whose layout is its code's.
    const unlisted = declaring(s, 'hero.split', 'action', undefined as never);
    const def = unlisted.components[placed(s, 'hero.split').definitionId];
    expect(placementStyleControls(def, 'action', true)).toContain('paddingBlock');
    expect(handlesTarget(unlisted, part(s, 'hero.split', 'action'))).toBeNull();
  });

  it('gives a card that declares its padding the padding handles, for every card', () => {
    const s = fresh();
    const first = (placed(s, 'features.grid').props.items as ListItem[])[0].id;
    const card = handlesTarget(s, part(s, 'features.grid', 'card', first))!;
    expect(card).toMatchObject({ partId: 'card', offered: ['paddingBlock', 'paddingInline'], everyItem: true });
    expect(planHandle(handle('padding', 'top'), card, 'base', 'desktop', false)).toMatchObject({
      property: 'paddingBlock',
      sides: ['top', 'bottom']
    });
    // A card that keeps a padding of its own would not follow a drag for every card: the inspector edits that.
    const kept = { ...card, items: { [first]: { base: { paddingBlock: '4px' } } } };
    expect(planHandle(handle('padding', 'top'), kept, 'base', 'desktop', false)).toBeNull();
    expect(planHandle(handle('padding', 'left'), kept, 'base', 'desktop', false)).toMatchObject({ property: 'paddingInline' });
  });

  it('offers each padding and margin handle only for what is declared, and writes the declared style', () => {
    const s = fresh();
    const at = (controls: string[]) => handlesTarget(declaring(s, 'hero.split', 'action', controls), part(s, 'hero.split', 'action'))!;
    const plans = (t: SpacingTarget, rtl = false) =>
      Object.fromEntries(SPACING_HANDLES.map((h) => [`${h.box} ${h.side}`, planHandle(h, t, 'base', 'desktop', rtl)?.property ?? null]));
    // Side padding alone: the left and right handles, writing Side padding, and nothing above or below.
    expect(plans(at(['paddingInline']))).toEqual({
      'padding top': null,
      'padding bottom': null,
      'padding left': 'paddingInline',
      'padding right': 'paddingInline',
      'margin top': null,
      'margin bottom': null
    });
    // Vertical padding writes both sides from either handle.
    expect(planHandle(handle('padding', 'bottom'), at(['paddingBlock']), 'base', 'desktop', false)).toMatchObject({
      property: 'paddingBlock',
      sides: ['bottom', 'top']
    });
    // One side's own padding: the handle on the side it names, which a right-to-left page puts on the right.
    expect(plans(at(['paddingInlineStart']))).toMatchObject({ 'padding left': 'paddingInlineStart', 'padding right': null });
    expect(plans(at(['paddingInlineStart']), true)).toMatchObject({ 'padding left': null, 'padding right': 'paddingInlineStart' });
    expect(plans(at(['paddingInlineEnd']))).toMatchObject({ 'padding left': null, 'padding right': 'paddingInlineEnd' });
    expect(plans(at(['paddingInlineEnd']), true)).toMatchObject({ 'padding left': 'paddingInlineEnd', 'padding right': null });
    expect(plans(at(['paddingBlockStart']))).toMatchObject({ 'padding top': 'paddingBlockStart', 'padding bottom': null });
    expect(plans(at(['paddingBlockEnd']))).toMatchObject({ 'padding top': null, 'padding bottom': 'paddingBlockEnd' });
    // Space above and below, each its own handle.
    expect(plans(at(['marginBlockStart']))).toMatchObject({ 'margin top': 'marginBlockStart', 'margin bottom': null });
    expect(plans(at(['marginBlockStart', 'marginBlockEnd']))).toMatchObject({
      'margin top': 'marginBlockStart',
      'margin bottom': 'marginBlockEnd'
    });
  });

  it('offers each gap handle only for the gaps declared: Gap both, Row gap or Column gap its own alone', () => {
    const s = fresh();
    const at = (controls: string[]) => handlesTarget(declaring(s, 'hero.split', 'actions', controls), part(s, 'hero.split', 'actions'))!;
    expect(planGap('x', at(['gap']), 'base', 'desktop')).toMatchObject({ property: 'gap', axes: ['x', 'y'] });
    expect(planGap('y', at(['gap']), 'base', 'desktop')).toMatchObject({ property: 'gap', axes: ['y', 'x'] });
    expect(planGap('y', at(['rowGap']), 'base', 'desktop')).toMatchObject({ property: 'rowGap', axes: ['y'] });
    expect(planGap('x', at(['rowGap']), 'base', 'desktop')).toBeNull();
    expect(planGap('x', at(['columnGap']), 'base', 'desktop')).toMatchObject({ property: 'columnGap', axes: ['x'] });
    expect(planGap('y', at(['columnGap']), 'base', 'desktop')).toBeNull();
    // No padding handle on a part that declares only its gap.
    for (const h of SPACING_HANDLES) expect(planHandle(h, at(['gap']), 'base', 'desktop', false)).toBeNull();
  });

  it('keeps column sizes the code’s, whatever a part declares', () => {
    const s = fresh();
    const t = handlesTarget(
      declaring(s, 'hero.split', 'container', ['gridTemplate', 'columns', 'gap']),
      part(s, 'hero.split', 'container')
    )!;
    expect(t.offered).toEqual(['gap']);
    expect(handlesTarget(declaring(s, 'hero.split', 'container', ['gridTemplate']), part(s, 'hero.split', 'container'))).toBeNull();
  });

  it('holds a code part’s spacing handles to what would be beaten, as an element’s', () => {
    const s = fresh();
    const action = handlesTarget(s, part(s, 'hero.split', 'action'))!;
    const top = handle('padding', 'top');
    expect(planHandle(top, action, 'base', 'desktop', false)).not.toBeNull();
    // The placement's own value at the size shown beats one for All sizes; Custom CSS beats the named style.
    expect(planHandle(top, { ...action, styles: { desktop: { paddingBlock: '8px' } } }, 'base', 'desktop', false)).toBeNull();
    expect(planHandle(top, { ...action, styles: { desktop: { paddingBlock: '8px' } } }, 'desktop', 'desktop', false)).not.toBeNull();
    expect(planHandle(top, { ...action, styles: { base: { customCss: 'padding-block: 4px' } } }, 'base', 'desktop', false)).toBeNull();
    const actions = handlesTarget(s, part(s, 'hero.split', 'actions'))!;
    expect(planGap('x', { ...actions, styles: { base: { customCss: 'gap: 4px' } } }, 'base', 'desktop')).toBeNull();
    // Another size than the canvas shows is never dragged.
    expect(planHandle(top, action, 'phone', 'desktop', false)).toBeNull();
  });

  it('saves a dragged padding as one edit to the placement’s styles for the part, which the pipeline takes', () => {
    const s = fresh();
    const hero = placed(s, 'hero.split');
    const target = handlesTarget(s, part(s, 'hero.split', 'action'))!;
    // What the left padding handle writes, as the canvas plans it.
    const plan = planHandle(handle('padding', 'left'), target, 'base', 'desktop', false)!;
    const op = spacingOp(target, 'base', plan.property, { token: 'space.lg' });
    expect(op).toEqual({
      type: 'node.setStyle',
      owner: owner(s),
      nodeId: hero.id,
      partId: 'action',
      scope: 'base',
      property: 'paddingInline',
      value: { token: 'space.lg' }
    });
    const after = apply(s, [op]);
    expect((after.pages[homeId(s)].nodes[hero.id] as InstanceNode).overrides?.action).toEqual({
      base: { paddingInline: { token: 'space.lg' } }
    });
  });

  it('gives a code placement itself the handles its root declares, measured on its code’s root element', () => {
    const s = fresh();
    const t = spacingTarget(s, section(s, 'hero.split'))!;
    expect(t.offered).toEqual(expect.arrayContaining(['paddingBlock', 'minHeight', 'background']));
    expect(handlesTarget(s, section(s, 'hero.split'))).toEqual({ ...t, offered: ['paddingBlock', 'minHeight'] });
  });

  it('saves a dragged size as one edit to the placement’s styles for the part', () => {
    const s = fresh();
    const hero = placed(s, 'hero.split');
    const op = spacingOp(handlesTarget(s, part(s, 'hero.split', 'figure'))!, 'base', 'height', '480px');
    expect(op).toEqual({
      type: 'node.setStyle',
      owner: owner(s),
      nodeId: hero.id,
      partId: 'figure',
      scope: 'base',
      property: 'height',
      value: '480px'
    });
    const after = apply(s, [op]);
    expect((after.pages[homeId(s)].nodes[hero.id] as InstanceNode).overrides?.figure).toEqual({ base: { height: '480px' } });
  });
});

describe('planHandle: what each handle writes', () => {
  const plan = (
    box: SpacingHandle['box'],
    side: SpacingHandle['side'],
    t: SpacingTarget,
    scope: ResponsiveScope = 'base',
    shown: Exclude<ResponsiveScope, 'base'> = 'desktop',
    rtl = false
  ) => planHandle(handle(box, side), t, scope, shown, rtl);

  it('writes the dragged side alone when that is offered', () => {
    expect(plan('padding', 'top', element(EDGES))).toMatchObject({ property: 'paddingBlockStart', label: 'Padding top', sides: ['top'] });
    expect(plan('padding', 'right', element(EDGES))).toMatchObject({ property: 'paddingInlineEnd', sides: ['right'] });
    expect(plan('margin', 'bottom', element(EDGES))).toMatchObject({ property: 'marginBlockEnd', label: 'Space below', sides: ['bottom'] });
  });

  it('writes both sides when only the pair is offered, as the Split hero offers Vertical padding', () => {
    const s = fresh();
    const t = spacingTarget(s, section(s, 'hero.split'))!;
    expect(t.offered).not.toContain('paddingBlockStart');
    expect(plan('padding', 'top', t)).toMatchObject({ property: 'paddingBlock', label: 'Vertical padding', sides: ['top', 'bottom'] });
    expect(plan('padding', 'bottom', element(['paddingBlock']))).toMatchObject({ property: 'paddingBlock', sides: ['bottom', 'top'] });
  });

  it('keeps writing the dragged side alone over a pair that is set, which the inspector then names as overridden', () => {
    const t = element(EDGES, { base: { paddingBlock: '24px', paddingInline: '16px' } });
    expect(plan('padding', 'top', t)).toMatchObject({ property: 'paddingBlockStart', sides: ['top'] });
    expect(plan('padding', 'left', t, 'base', 'desktop', true)).toMatchObject({ property: 'paddingInlineEnd', sides: ['left'] });
    expect(plan('padding', 'bottom', t, 'phone', 'phone')).toMatchObject({ property: 'paddingBlockEnd', sides: ['bottom'] });
  });

  it('shows no handle for what is not offered', () => {
    expect(plan('padding', 'left', element(['paddingBlock']))).toBeNull();
    expect(plan('margin', 'top', element(['paddingBlock']))).toBeNull();
  });

  it('shows no handle while another size is edited than the canvas shows', () => {
    expect(plan('padding', 'top', element(EDGES), 'phone', 'desktop')).toBeNull();
    expect(plan('padding', 'top', element(EDGES), 'phone', 'phone')).toMatchObject({ property: 'paddingBlockStart' });
    expect(plan('padding', 'top', element(EDGES), 'base', 'phone')).toMatchObject({ property: 'paddingBlockStart' });
  });

  it('shows no handle when a value the size shown has of its own would keep the side where it is', () => {
    const phonePadded = element(EDGES, { phone: { paddingBlock: '16px' } });
    expect(plan('padding', 'top', phonePadded, 'base', 'phone')).toBeNull();
    expect(plan('padding', 'top', phonePadded, 'base', 'desktop')).toMatchObject({ property: 'paddingBlockStart' });
    expect(plan('padding', 'top', phonePadded, 'phone', 'phone')).toMatchObject({ property: 'paddingBlockStart' });
  });

  it('shows no handle for a side the size shown sets on its own, and keeps the other side\u2019s', () => {
    const t = element(EDGES, { phone: { paddingBlockStart: '16px' } });
    expect(plan('padding', 'top', t, 'base', 'phone')).toBeNull();
    expect(plan('padding', 'bottom', t, 'base', 'phone')).toMatchObject({ property: 'paddingBlockEnd' });
  });

  it('shows no handle where Custom CSS sets the side, since it is written after the named styles', () => {
    expect(plan('padding', 'top', element(EDGES, { base: { customCss: 'padding-block-start: 60px' } }))).toBeNull();
    expect(plan('padding', 'top', element(EDGES, { base: { customCss: 'opacity: 0.9; padding-block-start: 60px' } }))).toBeNull();
    expect(plan('padding', 'top', element(EDGES, { base: { customCss: 'padding: 60px' } }))).toBeNull();
    expect(plan('padding', 'top', element(EDGES, { base: { customCss: 'padding-block: 60px' } }))).toBeNull();
    expect(plan('padding', 'top', element(EDGES, { phone: { customCss: 'padding-block-start: 60px' } }), 'base', 'phone')).toBeNull();
    expect(plan('padding', 'bottom', element(EDGES, { base: { customCss: 'padding-block-start: 60px' } }))).toMatchObject({
      property: 'paddingBlockEnd'
    });
    expect(plan('margin', 'top', element(EDGES, { base: { customCss: 'padding-block-start: 60px' } }))).toMatchObject({
      property: 'marginBlockStart'
    });
    expect(plan('margin', 'top', element(EDGES, { base: { customCss: 'margin-block-start: 0' } }))).toBeNull();
    expect(plan('padding', 'left', element(EDGES, { base: { customCss: 'padding-inline-end: 4px' } }), 'base', 'desktop', true)).toBeNull();
    // Custom CSS never writes physical names, so one there leaves the handle.
    expect(plan('padding', 'top', element(EDGES, { base: { customCss: 'padding-top: 60px' } }))).toMatchObject({
      property: 'paddingBlockStart'
    });
  });

  it('leaves a change to every card to the inspector when some card keeps a moving side of its own', () => {
    const shared = (items: SpacingTarget['items']) => ({ ...element(['paddingBlock']), everyItem: true, items });
    expect(plan('padding', 'top', shared({ a: { phone: { paddingBlock: '48px' } } }), 'phone', 'phone')).toBeNull();
    expect(plan('padding', 'top', shared({ a: { base: { paddingBlock: '48px' } } }), 'phone', 'phone')).toBeNull();
    // Its own bottom is moved by the pair too.
    expect(plan('padding', 'top', shared({ a: { base: { paddingBlockEnd: '2px' } } }))).toBeNull();
    expect(plan('padding', 'top', shared({ a: { base: { customCss: 'padding-block-end: 2px' } } }))).toBeNull();
    expect(plan('padding', 'top', shared({ a: { base: { background: '#fff' } }, b: { base: { paddingBlockStart: '2px' } } }))).toBeNull();
    // Nothing of its own on these sides at the size shown, or nothing to do with spacing: the handle stays.
    expect(plan('padding', 'top', shared({ a: { tablet: { paddingBlock: '9px' } } }), 'base', 'phone')).toMatchObject({
      property: 'paddingBlock',
      sides: ['top', 'bottom']
    });
    expect(plan('padding', 'top', shared({ a: { base: { background: '#fff' } } }))).toMatchObject({ property: 'paddingBlock' });
    expect(plan('margin', 'top', { ...element(EDGES), everyItem: true, items: { a: { base: { paddingBlock: '4px' } } } })).toMatchObject({
      property: 'marginBlockStart'
    });
    // A card styled on its own writes its own styles: other cards' values don't matter.
    expect(plan('padding', 'top', { ...shared({ a: { base: { paddingBlock: '48px' } } }), everyItem: false })).toMatchObject({
      property: 'paddingBlock'
    });
  });

  it('moves only the side a pair reaches past a side\u2019s own value', () => {
    const t = element(['paddingBlock'], { base: { paddingBlockEnd: '8px' } });
    expect(plan('padding', 'top', t)).toMatchObject({ property: 'paddingBlock', sides: ['top'] });
    expect(plan('padding', 'bottom', t)).toBeNull();
  });

  it('writes the side where a line starts on a right-to-left page', () => {
    expect(plan('padding', 'left', element(EDGES), 'base', 'desktop', true)).toMatchObject({
      property: 'paddingInlineEnd',
      sides: ['left']
    });
    expect(plan('padding', 'right', element(EDGES), 'base', 'desktop', true)).toMatchObject({
      property: 'paddingInlineStart',
      sides: ['right']
    });
  });
});

describe('previewDecls: what the page shows while dragging', () => {
  it('gives each moving side the dragged value, as the stylesheet names it', () => {
    const top = planHandle(handle('padding', 'top'), element(['paddingBlock']), 'base', 'desktop', false)!;
    expect(previewDecls(top, { token: 'space.lg' }, false)).toEqual([
      ['padding-block-start', 'var(--so-space-lg)'],
      ['padding-block-end', 'var(--so-space-lg)']
    ]);
    const left = planHandle(handle('padding', 'left'), element(EDGES), 'base', 'desktop', true)!;
    expect(previewDecls(left, '37px', true)).toEqual([['padding-inline-end', '37px']]);
    const above = planHandle(handle('margin', 'top'), element(EDGES), 'base', 'desktop', false)!;
    expect(previewDecls(above, '-12px' as StyleValue, false)).toEqual([['margin-block-start', '-12px']]);
    // Where a line starts: the left on a left-to-right page, the right on a right-to-left one.
    const ltrLeft = planHandle(handle('padding', 'left'), element(EDGES), 'base', 'desktop', false)!;
    const rtlRight = planHandle(handle('padding', 'right'), element(EDGES), 'base', 'desktop', true)!;
    expect(previewDecls(ltrLeft, '8px', false)).toEqual([['padding-inline-start', '8px']]);
    expect(previewDecls(rtlRight, '8px', true)).toEqual([['padding-inline-start', '8px']]);
    const ltrRight = planHandle(handle('padding', 'right'), element(EDGES), 'base', 'desktop', false)!;
    expect(previewDecls(ltrRight, '8px', false)).toEqual([['padding-inline-end', '8px']]);
    const below = planHandle(handle('margin', 'bottom'), element(EDGES), 'base', 'desktop', false)!;
    expect(previewDecls(below, { token: 'space.xl' }, false)).toEqual([['margin-block-end', 'var(--so-space-xl)']]);
  });

  it('applies only at the size being edited', () => {
    expect(previewMedia('base')).toBeNull();
    expect(previewMedia('phone')).toBe('(max-width: 767.98px)');
    expect(previewMedia('tablet')).toBe('(min-width: 768px) and (max-width: 1023.98px)');
    expect(previewMedia('desktop')).toBe('(min-width: 1024px)');
  });
});

describe('the frame\u2019s spacing report', () => {
  const sides = { top: 1, right: 2, bottom: 3, left: 4 };
  const desc = { ctx: 'page:p', node: 'n', items: '' };
  it('reads padding, border and margin with what it measured, and drops anything malformed', () => {
    expect(spacingOf({ padding: sides, border: sides, margin: { ...sides, top: -8 }, rtl: true, ...desc })).toEqual({
      padding: sides,
      border: sides,
      margin: { ...sides, top: -8 },
      rtl: true,
      desc,
      layout: null
    });
    expect(spacingOf({ padding: sides, border: sides, margin: sides, ...desc })?.rtl).toBe(false);
    expect(spacingOf({ padding: { ...sides, top: 0 }, border: sides, margin: sides, ...desc })?.padding.top).toBe(0);
    expect(spacingOf({ padding: { ...sides, top: -1 }, border: sides, margin: sides, ...desc })).toBeNull();
    expect(spacingOf({ padding: sides, border: { ...sides, left: -1 }, margin: sides, ...desc })).toBeNull();
    expect(spacingOf({ padding: { ...sides, top: Infinity }, border: sides, margin: sides, ...desc })).toBeNull();
    expect(spacingOf({ padding: { ...sides, top: 100000 }, border: sides, margin: sides, ...desc })).toBeNull();
    expect(spacingOf({ padding: sides, border: sides, margin: { ...sides, left: 'x' }, ...desc })).toBeNull();
    expect(spacingOf({ padding: sides, border: sides, margin: sides, ctx: 'page:p', node: 'n' })).toBeNull();
    expect(spacingOf({ padding: sides, border: sides, margin: sides, node: 'n', items: '' })).toBeNull();
    expect(spacingOf(null)).toBeNull();
  });

  it('reads the margins that collapse into a larger one (#4513), dropping a malformed side alone', () => {
    const at = (collapse: unknown) =>
      spacingOf({ padding: sides, border: sides, margin: { ...sides, top: 8, bottom: 12 }, ...desc, collapse });
    const named = { px: 24, side: 'top', relation: 'next', ctx: 'page:p', node: 'm', items: '' };
    expect(at({ top: null, bottom: named })?.collapse).toEqual({
      bottom: { px: 24, side: 'top', relation: 'next', desc: { ctx: 'page:p', node: 'm', items: '' } }
    });
    // A winner the page does not name is told by where it stands.
    expect(at({ top: { px: 40, side: 'bottom', relation: 'parent' } })?.collapse).toEqual({
      top: { px: 40, side: 'bottom', relation: 'parent', desc: null }
    });
    // Neither side: no collapse at all, as before.
    expect(at(undefined)).not.toHaveProperty('collapse');
    expect(at({ top: null, bottom: null })).not.toHaveProperty('collapse');
    // A winner no larger than the side's own margin, an unknown relation or side, or a bad size is dropped.
    expect(at({ bottom: { ...named, px: 12 } })).not.toHaveProperty('collapse');
    expect(at({ bottom: { ...named, relation: 'cousin' } })).not.toHaveProperty('collapse');
    expect(at({ bottom: { ...named, side: 'left' } })).not.toHaveProperty('collapse');
    expect(at({ bottom: { ...named, px: Infinity } })).not.toHaveProperty('collapse');
    expect(at({ bottom: { ...named, px: 100000 } })).not.toHaveProperty('collapse');
    expect(at({ bottom: { ...named, px: 100001 } })).not.toHaveProperty('collapse');
    expect(at({ top: { ...named, px: 'x' }, bottom: named })?.collapse).toEqual({ bottom: expect.objectContaining({ px: 24 }) });
    // Nor is a margin of its own that is not positive ever marked.
    const flat = spacingOf({ padding: sides, border: sides, margin: { ...sides, top: 0 }, ...desc, collapse: { top: named } });
    expect(flat).not.toHaveProperty('collapse');
    // A malformed name keeps the side, told by where it stands.
    expect(at({ bottom: { ...named, node: 7 } })?.collapse?.bottom?.desc).toBeNull();
  });

  it('follows a side padding by the edge that moves with it: a box as wide as what it holds grows with its padding', () => {
    const inward = { rate: 1, outer: false, inward: true };
    // Its width holds: the content's edge moves in as far as the padding grows.
    expect(paddingFollow('right', null)).toEqual(inward);
    expect(paddingFollow('right', { left: null, right: null, both: null }, true)).toEqual(inward);
    expect(paddingFollow('top', { left: 0, right: 0, both: 0 })).toEqual(inward);
    // A button as wide as its label, its left held: its right padding moves its own right edge out, as far.
    expect(paddingFollow('right', { left: 0, right: 0 })).toEqual({ rate: 1, outer: true, inward: false });
    // ...and its left padding moves its label right, as far.
    expect(paddingFollow('left', { left: 0, right: 0 })).toEqual(inward);
    // Centred: its label's edge moves in half as far.
    expect(paddingFollow('right', { left: 0.5, right: 0.5 })).toEqual({ rate: 0.5, outer: false, inward: true });
    // Its right held: its left padding moves its own left edge out.
    expect(paddingFollow('left', { left: 1, right: 1 })).toEqual({ rate: 1, outer: true, inward: false });
    // Both sides at once (paddingInline), centred: the label holds, and each of its own edges moves out as far.
    const centred = { left: 0.5, right: 0.5, both: 0.5 };
    expect(paddingFollow('right', centred, true)).toEqual({ rate: 1, outer: true, inward: false });
    expect(paddingFollow('left', centred, true)).toEqual({ rate: 1, outer: true, inward: false });
    // Its left held: the right edge goes out twice as far, the label's left edge in as far.
    const held = { left: 0, right: 0, both: 0 };
    expect(paddingFollow('right', held, true)).toEqual({ rate: 2, outer: true, inward: false });
    expect(paddingFollow('left', held, true)).toEqual(inward);
    // Its width holding for both, or not known: as any box.
    expect(paddingFollow('right', { left: 0, right: 0, both: null }, true)).toEqual(inward);
  });

  it('keeps a grip that follows the box’s own edge its distance from that edge while it is dragged', () => {
    const box = { left: 0, top: 0, width: 200, height: 40 };
    const sides = { top: 0, right: 0, bottom: 0, left: 0 };
    const pad = { top: 8, right: 30, bottom: 8, left: 20 };
    const before = paddingGripAt(box, sides, { ...pad, right: 20 }, 'right', 1);
    // Wider by 10px of padding: the grip is as far from the new right edge as it was from the old one.
    const wider = { ...box, width: 210 };
    expect(paddingGripAt(wider, sides, pad, 'right', 1, 20, undefined, true).x - 210).toBe(before.x - 200);
  });

  it('reads the measured scale in request order', () => {
    expect(spaceSizes([4, null, 'x', -1, 24], 5)).toEqual([4, null, null, null, 24]);
    expect(spaceSizes([4], 2)).toBeNull();
  });
});

describe('where a padding handle is drawn (#905)', () => {
  const sides = (top: number, right: number, bottom: number, left: number) => ({ top, right, bottom, left });
  const none = sides(0, 0, 0, 0);
  /** How far the grip reaches into the content box along its axis, in screen pixels (0: it covers none of it). */
  const intoContent = (
    box: { left: number; top: number; width: number; height: number },
    border: ReturnType<typeof sides>,
    padding: ReturnType<typeof sides>,
    z: number
  ) => {
    const content = {
      top: box.top + (border.top + padding.top) * z,
      bottom: box.top + box.height - (border.bottom + padding.bottom) * z,
      left: box.left + (border.left + padding.left) * z,
      right: box.left + box.width - (border.right + padding.right) * z
    };
    const at = (side: 'top' | 'bottom' | 'left' | 'right') => paddingGripAt(box, border, padding, side, z);
    return {
      top: Math.max(0, at('top').y + GRIP_HALF - content.top),
      bottom: Math.max(0, content.bottom - (at('bottom').y - GRIP_HALF)),
      left: Math.max(0, at('left').x + GRIP_HALF - content.left),
      right: Math.max(0, content.right - (at('right').x - GRIP_HALF))
    };
  };

  it('sits in the middle of a padding band wide enough to hold it, clear of the content', () => {
    // A Logo strip: deep vertical padding around a line of text.
    const box = { left: 100, top: 50, width: 800, height: 200 };
    const padding = sides(64, 24, 64, 24);
    expect(paddingGripAt(box, none, padding, 'top', 1)).toEqual({ x: 500, y: 50 + 32 });
    expect(paddingGripAt(box, none, padding, 'bottom', 1)).toEqual({ x: 500, y: 250 - 32 });
    expect(paddingGripAt(box, none, padding, 'left', 1)).toEqual({ x: 100 + 12, y: 150 });
    expect(paddingGripAt(box, none, padding, 'right', 1)).toEqual({ x: 900 - 12, y: 150 });
    expect(intoContent(box, none, padding, 1)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    // Inside the border, at the canvas zoom.
    expect(paddingGripAt(box, sides(2, 2, 2, 2), padding, 'top', 0.5)).toEqual({ x: 500, y: 50 + 1 + 16 });
  });

  it('never covers a small button’s label, standing out over its edge instead', () => {
    // A small button at a zoom that leaves its padding thinner than a grip: before, half of each grip lay on the label.
    const box = { left: 10, top: 10, width: 90, height: 30 };
    for (const z of [1, 0.6, 0.35]) {
      const padding = sides(8, 16, 8, 16);
      expect(intoContent(box, sides(1, 1, 1, 1), padding, z), `zoom ${z}`).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    }
    // No padding at all: the grip sits just outside the box, its inner edge on the box's.
    expect(paddingGripAt(box, none, none, 'top', 1)).toEqual({ x: 55, y: 10 - GRIP_HALF });
    expect(paddingGripAt(box, none, none, 'right', 1)).toEqual({ x: 100 + GRIP_HALF, y: 25 });
  });

  it('measures the grip as the canvas draws it', () => {
    // GRIP_HALF is half the 24px square a grip is in Canvas.css, either way; a mismatch would let the grip onto content.
    const css = readFileSync('src/renderer/src/panels/Canvas.css', 'utf8');
    expect(css).toMatch(new RegExp(`\\.ov-space-handle \\{[^}]*width: ${GRIP_HALF * 2}px;\\s+height: ${GRIP_HALF * 2}px;`));
    // A handle that drags across (.x) is the same square, not resized.
    expect(css).not.toMatch(/\.ov-space-handle\.x \{[^}]*(width|height):/);
    // A bar (padding, margin, gap, a size's edge) runs LONG_HALF either side along its length, as handle placement
    // (hitHalves) sizes it; a column divider, a max width, a grid item's span edge and a size's corner stay square.
    expect(css).toMatch(
      new RegExp(`\\.ov-space-handle\\.y:not\\(\\.split, \\.width, \\.span, \\.corner\\) \\{\\s+width: ${LONG_HALF * 2}px;\\s+\\}`)
    );
    expect(css).toMatch(
      new RegExp(`\\.ov-space-handle\\.x:not\\(\\.split, \\.width, \\.span, \\.corner\\) \\{\\s+height: ${LONG_HALF * 2}px;\\s+\\}`)
    );
    expect(css).toMatch(new RegExp(`\\.ov-space-handle\\.corner \\{\\s+width: ${GRIP_HALF * 2}px;\\s+height: ${GRIP_HALF * 2}px;`));
  });

  it('keeps a grip that would stand past the page’s edge on the page, so it can still be dragged', () => {
    // A full-width section with no side padding: its side grips would sit wholly outside the page, out of reach.
    const box = { left: 0, top: 40, width: 1000, height: 300 };
    const frame = { width: 1000, height: 600 };
    expect(paddingGripAt(box, none, none, 'left', 1, undefined, frame)).toEqual({ x: GRIP_HALF, y: 190 });
    expect(paddingGripAt(box, none, none, 'right', 1, undefined, frame)).toEqual({ x: 1000 - GRIP_HALF, y: 190 });
    // One at the very top of the page, likewise.
    expect(paddingGripAt({ ...box, top: 0 }, none, none, 'top', 1, undefined, frame).y).toBe(GRIP_HALF);
    // A grip inside its band is where it was.
    expect(paddingGripAt(box, none, sides(32, 32, 32, 32), 'left', 1, undefined, frame)).toEqual({ x: 16, y: 190 });
    // An edge scrolled out of view keeps its grip with it, rather than one drawn over what is shown.
    expect(paddingGripAt({ ...box, top: -200 }, none, sides(32, 0, 32, 0), 'top', 1, undefined, frame).y).toBe(-200 + 16);
  });

  it('keeps a dragged grip by its content edge, never on the content, as the box grows under it', () => {
    // An auto-height section 100px down: 16px of vertical padding around 68px of content, at 100%.
    const at = (pad: number, from?: number) =>
      paddingGripAt({ left: 0, top: 100, width: 400, height: 68 + pad * 2 }, none, sides(pad, 0, pad, 0), 'bottom', 1, from);
    // The band is thinner than a grip: its inner edge meets the content's, which ends at 184.
    const start = at(16);
    expect(start.y).toBe(184 + GRIP_HALF);
    // Dragged to 48px of vertical padding: the box is 164px tall and its content ends at 216.
    const held = at(48, 16);
    expect(held.y).toBe(216 + GRIP_HALF);
    // The same distance from the content's edge as when the drag began, so the grip stays off the content.
    expect(216 - (held.y - GRIP_HALF)).toBeLessThanOrEqual(0);
    // Without a drag, the grip goes to the middle of the band.
    expect(at(48).y).toBe(100 + 164 - 24);
  });
});
