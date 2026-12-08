/**
 * Hover presets (#3492): Lift card, Zoom image and Underline link write ordinary state styles in one edit, are
 * recognised while those styles hold, and are removed without touching anything else; and a state's shift or scale
 * applies only for visitors who have not asked for reduced motion.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { ElementNode, ImageNode, InstanceNode, LinkNode, ListItem, ProjectState } from '@shared/types';
import { HOVER_PRESETS, hoverPresetMatch, hoverPresetProblem, hoverPresetRules } from '@shared/hover-presets';
import { MOTION_OK_QUERY, REDUCED_MOTION_QUERY, stateStyleError, styleToCss, tokenVar, validateStyleValue } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { listThemes, registerPacks } from '@catalogue/index';
import { foundationAs } from './fixtures/packs';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { hoverPresetTarget } from '@engine/hover-presets';
import { installComponent, makeInstance } from '@engine/install';
import { generateSiteCss } from '@generator/index';
import { pageNodeClass } from '@shared/component-names';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const grid = (s: ProjectState) => {
  const p = home(s);
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === 'features.grid')!;
};

function apply(s: ProjectState, ops: unknown[]): ProjectState {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]).state;
}
const rejects = (fn: () => unknown, msg: RegExp) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as Error).message).toMatch(msg);
    return;
  }
  throw new Error('expected the operation to be rejected');
};

/** Home with a card `n_card` (a box), a frame `n_frame` clipping a picture `n_pic`, a loose picture `n_loose`, and a text link `n_link`. */
function withTargets(): ProjectState {
  const s = fresh();
  const page = home(s);
  const add = (n: ElementNode | ImageNode | LinkNode, root = true) => {
    page.nodes[n.id] = n;
    if (root) page.rootIds.push(n.id);
  };
  add({
    id: 'n_card',
    kind: 'element',
    tag: 'div',
    children: [],
    styles: { base: { background: '#ffffff', radius: '12px' } }
  } as ElementNode);
  add({ id: 'n_pic', kind: 'image', image: { src: '' }, alt: '' } as unknown as ImageNode, false);
  add({ id: 'n_frame', kind: 'element', tag: 'div', children: ['n_pic'], styles: { base: { overflow: 'clip' } } } as ElementNode);
  add({ id: 'n_loose', kind: 'image', image: { src: '' }, alt: '' } as unknown as ImageNode);
  add({
    id: 'n_link',
    kind: 'link',
    link: { type: 'url', target: 'https://example.com/' },
    label: 'Read more',
    appearance: 'link'
  } as LinkNode);
  return s;
}
const node = (s: ProjectState, id: string) => home(s).nodes[id] as ElementNode;
const preset = (s: ProjectState, nodeId: string, name: string, on: boolean, extra: Record<string, unknown> = {}) => ({
  type: 'node.setHoverPreset',
  owner: owner(s),
  nodeId,
  preset: name,
  on,
  ...extra
});

describe('hover presets in the document', () => {
  it("Lift card writes its resting timing and its hover and focus lift, keeping the card's own styles", () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_card', 'lift-card', true)]);
    expect(node(s, 'n_card').styles).toEqual({
      base: {
        background: '#ffffff',
        radius: '12px',
        transition: { transitions: [{ property: 'common', duration: '200ms', easing: 'smooth' }] }
      },
      'base:hover': { translateY: '-4px', shadow: { token: 'shadow.md' } },
      'base:focus': { translateY: '-4px', shadow: { token: 'shadow.md' } }
    });
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('all');
    // Removing it takes only what it wrote.
    s = apply(s, [preset(s, 'n_card', 'lift-card', false)]);
    expect(node(s, 'n_card').styles).toEqual({ base: { background: '#ffffff', radius: '12px' } });
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('none');
  });

  it('a preset changed since is no longer on, and removing it keeps the changed value', () => {
    let s = withTargets();
    s = apply(s, [
      preset(s, 'n_card', 'lift-card', true),
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_card', scope: 'base', state: 'hover', property: 'translateY', value: '-8px' },
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_card',
        scope: 'base',
        state: 'focus',
        property: 'shadow',
        value: { token: 'shadow.lg' }
      },
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_card', scope: 'phone', property: 'paddingBlock', value: '8px' }
    ]);
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('some');
    s = apply(s, [preset(s, 'n_card', 'lift-card', false)]);
    expect(node(s, 'n_card').styles).toEqual({
      base: { background: '#ffffff', radius: '12px' },
      phone: { paddingBlock: '8px' },
      'base:hover': { translateY: '-8px' },
      'base:focus': { shadow: { token: 'shadow.lg' } }
    });
    // Applying it again writes the whole recipe over the changed value.
    s = apply(s, [preset(s, 'n_card', 'lift-card', true)]);
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('all');
  });

  it('timing another preset shares, or an author set by hand, is no trace of a preset and is never removed with one', () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_card', 'lift-card', true)]);
    // Lift card and Underline link share their duration and easing; Zoom image its easing.
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'underline-link')).toBe('none');
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'zoom-image')).toBe('none');
    const before = node(s, 'n_card').styles;
    s = apply(s, [preset(s, 'n_card', 'underline-link', false), preset(s, 'n_card', 'zoom-image', false)]);
    expect(node(s, 'n_card').styles).toEqual(before);
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('all');
    // Timing set by hand alone is no preset either.
    const clean = withTargets();
    const timed = apply(clean, [
      { type: 'node.setStyle', owner: owner(clean), nodeId: 'n_card', scope: 'base', property: 'transitionEasing', value: 'smooth' }
    ]);
    for (const p of HOVER_PRESETS) expect(hoverPresetMatch(node(timed, 'n_card').styles, p), p).toBe('none');
  });

  it('takes a transition set by hand for no preset, and leaves one whose change was edited away to the author', () => {
    let s = withTargets();
    // A link that eases its own hover colour is not a partly set Underline link.
    s = apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_link', scope: 'base', property: 'transition', value: 'colors' }]);
    expect(hoverPresetMatch(node(s, 'n_link').styles, 'underline-link')).toBe('none');
    s = apply(s, [preset(s, 'n_link', 'underline-link', false)]);
    expect(node(s, 'n_link').styles?.base).toEqual({ transition: 'colors' });
    // Once Zoom image's scale is the author's own, what eases it is too.
    s = apply(s, [
      preset(s, 'n_pic', 'zoom-image', true),
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_pic', scope: 'base', state: 'hover', property: 'scale', value: 1.06 }
    ]);
    expect(hoverPresetMatch(node(s, 'n_pic').styles, 'zoom-image')).toBe('none');
    // The hidden underline is the Underline link's alone: it stays removable when both its states were changed.
    s = apply(s, [
      preset(s, 'n_link', 'underline-link', true),
      ...(['hover', 'focus'] as const).map((state): EditOperation => ({
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_link',
        scope: 'base',
        state,
        property: 'underlineReveal',
        value: 'hidden'
      }))
    ]);
    expect(hoverPresetMatch(node(s, 'n_link').styles, 'underline-link')).toBe('some');
  });

  it('a preset for one screen size is recognised and removed there alone', () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_card', 'lift-card', true), preset(s, 'n_card', 'lift-card', true, { scope: 'desktop' })]);
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card', 'desktop')).toBe('all');
    s = apply(s, [preset(s, 'n_card', 'lift-card', false, { scope: 'desktop' })]);
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card', 'desktop')).toBe('none');
    expect(hoverPresetMatch(node(s, 'n_card').styles, 'lift-card')).toBe('all');
    rejects(() => apply(s, [preset(s, 'n_card', 'lift-card', true, { scope: 'cq-wide' })]), /not a container width/);
  });

  it('Zoom image scales a picture whose frame clips it, and gives one that would spill a box of its own', () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_pic', 'zoom-image', true)]);
    expect(node(s, 'n_pic').styles).toEqual({
      base: { transition: { transitions: [{ property: 'movement', duration: '300ms', easing: 'smooth' }] } },
      'base:hover': { scale: 1.04 }
    });
    expect(hoverPresetMatch(node(s, 'n_pic').styles, 'zoom-image')).toBe('all');
    expect((home(s).nodes.n_pic as ImageNode).zoomFrame).toBeUndefined();
    s = apply(s, [preset(s, 'n_pic', 'zoom-image', false)]);
    expect(node(s, 'n_pic').styles).toBeUndefined();
    const framedBy = (st: ProjectState) => (home(st).nodes.n_pic as ImageNode).zoomFrame;
    // A frame set to clip earlier in the same batch is a frame.
    const unclipped = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_frame', scope: 'base', property: 'overflow', value: null }
    ]);
    const framed = apply(unclipped, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_frame', scope: 'base', property: 'overflow', value: 'hidden' },
      preset(unclipped, 'n_pic', 'zoom-image', true)
    ]);
    expect(hoverPresetMatch(node(framed, 'n_pic').styles, 'zoom-image')).toBe('all');
    expect(framedBy(framed)).toBeUndefined();
    // A frame that doesn't clip, or stops clipping at one size or through its own CSS, would let the picture spill: it
    // gets a box of its own instead.
    expect(framedBy(apply(unclipped, [preset(unclipped, 'n_pic', 'zoom-image', true)]))).toBe(true);
    const visible = apply(unclipped, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_frame', scope: 'base', property: 'overflow', value: 'visible' }
    ]);
    expect(framedBy(apply(visible, [preset(visible, 'n_pic', 'zoom-image', true)]))).toBe(true);
    const spilling = withTargets();
    const phoneSpill = apply(spilling, [
      { type: 'node.setStyle', owner: owner(spilling), nodeId: 'n_frame', scope: 'phone', property: 'overflow', value: 'visible' }
    ]);
    expect(framedBy(apply(phoneSpill, [preset(phoneSpill, 'n_pic', 'zoom-image', true)]))).toBe(true);
    const custom = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_frame', scope: 'phone', property: 'customCss', value: 'OVERFLOW-X: visible' }
    ]);
    expect(hoverPresetTarget(custom.components, home(custom), node(custom, 'n_pic'))!.framed).toBe(false);
    expect(framedBy(apply(custom, [preset(custom, 'n_pic', 'zoom-image', true)]))).toBe(true);
    // A loose picture too, in the same batch as another preset.
    const loose = apply(s, [preset(s, 'n_card', 'lift-card', true), preset(s, 'n_loose', 'zoom-image', true)]);
    expect((home(loose).nodes.n_loose as ImageNode).zoomFrame).toBe(true);
  });

  it('Zoom image gives a picture nothing clips its own clipping box, in a Foundation Section too, and None takes it away (#4096)', () => {
    let s = fresh();
    const o = owner(s);
    const placed = applyOperations(s, [{ type: 'node.insert', owner: o, parentId: null, componentId: 'layout.section' }]);
    s = placed.state;
    const section = placed.results[0].nodeId as string;
    const inserted = applyOperations(s, [{ type: 'node.insert', owner: o, parentId: section, slot: 'content', primitive: 'image' }]);
    s = inserted.state;
    const pic = inserted.results[0].nodeId as string;
    const before = structuredClone(home(s).nodes[pic]) as ImageNode;
    const slotted = () => (home(s).nodes[section] as InstanceNode).slots?.content;
    const at = slotted();
    // Nothing around it clips, yet Zoom image fits: the edit gives it a box of its own.
    expect(hoverPresetProblem('zoom-image', hoverPresetTarget(s.components, home(s), home(s).nodes[pic])!)).toBeNull();
    s = apply(s, [preset(s, pic, 'zoom-image', true)]);
    const zoomed = home(s).nodes[pic] as ImageNode;
    expect(zoomed.zoomFrame).toBe(true);
    expect(hoverPresetMatch(zoomed.styles, 'zoom-image')).toBe('all');
    // The same picture, in the same place: no layer is added around it, so the slot still holds just it.
    expect(slotted()).toEqual(at);
    expect(zoomed.image).toEqual(before.image);
    // Removing it at one size leaves the box while another size still zooms; removing the last takes the box too.
    s = apply(s, [preset(s, pic, 'zoom-image', true, { scope: 'desktop' }), preset(s, pic, 'zoom-image', false)]);
    expect((home(s).nodes[pic] as ImageNode).zoomFrame).toBe(true);
    s = apply(s, [preset(s, pic, 'zoom-image', false, { scope: 'desktop' })]);
    expect(home(s).nodes[pic]).toEqual(before);
    // A scale set by hand over it keeps the box, which goes once no state scales the picture: cleared, or reset.
    const set = (value: number | null): EditOperation => ({
      type: 'node.setStyle',
      owner: o,
      nodeId: pic,
      scope: 'base',
      state: 'hover',
      property: 'scale',
      value
    });
    s = apply(s, [preset(s, pic, 'zoom-image', true), set(1.06)]);
    expect((home(s).nodes[pic] as ImageNode).zoomFrame).toBe(true);
    expect(hoverPresetMatch(home(s).nodes[pic].styles, 'zoom-image')).toBe('none');
    expect((apply(s, [set(null)]).pages[s.site.homePageId].nodes[pic] as ImageNode).zoomFrame).toBeUndefined();
    const reset = apply(s, [{ type: 'node.resetStyles', owner: o, nodeId: pic }]);
    expect((reset.pages[s.site.homePageId].nodes[pic] as ImageNode).zoomFrame).toBeUndefined();
    // A zoom the author changed keeps its box when the preset comes and goes at another size.
    s = apply(s, [{ type: 'node.resetStyles', owner: o, nodeId: pic }, preset(s, pic, 'zoom-image', true), set(1.06)]);
    s = apply(s, [preset(s, pic, 'zoom-image', true, { scope: 'tablet' })]);
    s = apply(s, [preset(s, pic, 'zoom-image', false, { scope: 'tablet' })]);
    expect((home(s).nodes[pic] as ImageNode).zoomFrame).toBe(true);
    expect(home(s).nodes[pic].styles?.['base:hover']).toEqual({ scale: 1.06 });
    // A picture whose frame already clips it scales in that frame, as before, and takes no box of its own.
    let t = withTargets();
    t = apply(t, [preset(t, 'n_pic', 'zoom-image', true)]);
    expect((home(t).nodes.n_pic as ImageNode).zoomFrame).toBeUndefined();
  });

  it('a design’s picture keeps its own box through a rebuild, and its placements’ part takes Zoom image there (#4096)', () => {
    let s = fresh();
    const nodes = [
      { kind: 'element', id: 'root', tag: 'div', children: ['photo'] },
      { kind: 'image', id: 'photo', image: { assetId: null, alt: '' } }
    ];
    const made = applyOperations(s, [{ type: 'component.upsert', name: 'Photo card', properties: {}, nodes } as never]);
    s = made.state;
    const id = made.results[0].definitionId as string;
    const design = { kind: 'component' as const, id };
    s = apply(s, [{ type: 'node.setHoverPreset', owner: design, nodeId: 'photo', preset: 'zoom-image', on: true }]);
    const photo = () => s.components[id].tree!.nodes.photo as ImageNode;
    expect(photo().zoomFrame).toBe(true);
    // A placement's picture part is framed by the design's own box.
    s.components[id].parts.photo = { nodeId: 'photo', label: 'Photo' };
    const placed = makeInstance(s.components[id], {});
    home(s).nodes[placed.id] = placed;
    home(s).rootIds.push(placed.id);
    expect(hoverPresetTarget(s.components, home(s), placed, 'photo')!.framed).toBe(true);
    // Rebuilt with the same picture and its styles, it keeps the box; rebuilt without its zoom, it doesn't.
    const rebuild = (styles: unknown, clips = false) =>
      applyOperations(s, [
        {
          type: 'component.upsert',
          definitionId: id,
          name: 'Photo card',
          properties: {},
          nodes: [
            { ...nodes[0], ...(clips ? { styles: { base: { overflow: 'clip' } } } : {}) },
            { ...nodes[1], ...(styles ? { styles } : {}) }
          ]
        } as never
      ]).state.components[id].tree!.nodes.photo as ImageNode;
    expect(rebuild(photo().styles).zoomFrame).toBe(true);
    expect(rebuild(undefined).zoomFrame).toBeUndefined();
    // Rebuilt inside a box that clips it, it needs none of its own.
    expect(rebuild(photo().styles, true).zoomFrame).toBeUndefined();
  });

  it('Underline link draws the line in on hover and focus, and fits only a link shown as text', () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_link', 'underline-link', true)]);
    expect(node(s, 'n_link').styles).toEqual({
      base: { underlineReveal: 'hidden', transition: { transitions: [{ property: 'colors', duration: '200ms', easing: 'smooth' }] } },
      'base:hover': { underlineReveal: 'shown' },
      'base:focus': { underlineReveal: 'shown' }
    });
    expect(hoverPresetMatch(node(s, 'n_link').styles, 'underline-link')).toBe('all');
    s = apply(s, [preset(s, 'n_link', 'underline-link', false)]);
    expect(node(s, 'n_link').styles).toBeUndefined();
    (home(s).nodes.n_link as LinkNode).appearance = 'primary';
    rejects(() => apply(s, [preset(s, 'n_link', 'underline-link', true)]), /shown as text/);
  });

  it('each preset fits only its own kind of element', () => {
    const s = withTargets();
    const target = (id: string) => hoverPresetTarget(s.components, home(s), home(s).nodes[id])!;
    const fits = (id: string) => HOVER_PRESETS.filter((p) => !hoverPresetProblem(p, target(id)));
    expect(fits('n_card')).toEqual(['lift-card']);
    expect(fits('n_pic')).toEqual(['zoom-image']);
    // A loose picture takes Zoom image too: the edit gives it a clipping box of its own (#4096).
    expect(fits('n_loose')).toEqual(['zoom-image']);
    expect(fits('n_link')).toEqual(['underline-link']);
    rejects(() => apply(s, [preset(s, 'n_link', 'lift-card', true)]), /for a card/);
    rejects(() => apply(s, [preset(s, 'n_card', 'zoom-image', true)]), /for a picture/);
  });

  it("fits Foundation's card part and picture part by the controls they offer, and styles one item alone", () => {
    let s = fresh();
    const g = grid(s);
    const def = s.components[g.definitionId];
    expect(hoverPresetProblem('lift-card', hoverPresetTarget(s.components, home(s), g, 'card')!)).toBeNull();
    // The card part offers no drawn underline.
    expect(hoverPresetProblem('underline-link', hoverPresetTarget(s.components, home(s), g, 'card')!)).toMatch(/for a link shown as text/);
    // A picture part (scale, no shift) takes Zoom image, a card part does not.
    const pictures = Object.entries(s.components).flatMap(([, d]) =>
      Object.keys(d.parts).filter((p) => d.parts[p].styleControls?.includes('scale') && !d.parts[p].styleControls?.includes('translateY'))
    );
    expect(pictures.length).toBeGreaterThan(0);
    expect(hoverPresetProblem('zoom-image', hoverPresetTarget(s.components, home(s), g, 'card')!)).toMatch(/for a picture/);
    const [first, second] = (g.props.items as ListItem[]).map((i) => i.id);
    s = apply(s, [preset(s, g.id, 'lift-card', true, { partId: 'card', itemId: second })]);
    const after = grid(s);
    expect(after.overrides?.card).toBeUndefined();
    expect(hoverPresetMatch(after.itemOverrides?.card.items[second], 'lift-card')).toBe('all');
    expect(after.itemOverrides?.card.items[first]).toBeUndefined();
    s = apply(s, [preset(s, g.id, 'lift-card', false, { partId: 'card', itemId: second })]);
    expect(grid(s).itemOverrides).toBeUndefined();
    // Every item shares it without an itemId.
    s = apply(s, [preset(s, g.id, 'lift-card', true, { partId: 'card' })]);
    expect(hoverPresetMatch(grid(s).overrides?.card, 'lift-card')).toBe('all');
    expect(def.parts.card).toBeDefined();
  });

  it('offers Zoom image on a theme picture part only where its code clips it, and applies it there', () => {
    let s = fresh();
    const place = (componentId: string) => {
      const inst = makeInstance(s.components[installComponent(s, componentId)]) as InstanceNode;
      home(s).nodes[inst.id] = inst;
      home(s).rootIds.push(inst.id);
      return inst;
    };
    const bento = place('features.bento');
    const gallery = place('media.gallery');
    const feature = place('block.feature');
    const zoom = (n: InstanceNode, part: string) => hoverPresetProblem('zoom-image', hoverPresetTarget(s.components, home(s), n, part)!);
    expect(zoom(bento, 'cardImage')).toBeNull();
    expect(zoom(feature, 'image')).toBeNull();
    // The gallery's picture sits in no clipping frame; a feature's link is no picture.
    expect(zoom(gallery, 'image')).toMatch(/draws its picture in none/);
    expect(zoom(feature, 'link')).toMatch(/for a picture/);
    s = apply(s, [preset(s, bento.id, 'zoom-image', true, { partId: 'cardImage' })]);
    expect(hoverPresetMatch((home(s).nodes[bento.id] as InstanceNode).overrides?.cardImage, 'zoom-image')).toBe('all');
    rejects(() => apply(s, [preset(s, gallery.id, 'zoom-image', true, { partId: 'image' })]), /draws its picture in none/);
    // Code the project changed may draw the picture anywhere: no longer known to clip it.
    s.components[feature.definitionId] = {
      ...s.components[feature.definitionId],
      source: `${s.components[feature.definitionId].source}\n`
    };
    expect(zoom(feature, 'image')).toMatch(/draws its picture in none/);
  });

  it('offers Zoom image on another bundled theme’s pictures its release declares clipped, and nowhere else (#3809)', () => {
    // Its Bento under a component ID of its own, declaring only its featured picture: what it declares is what is read.
    const acme = foundationAs('acme', ['features.bento', 'block.feature'], (c) =>
      c.componentId === 'features.bento'
        ? {
            ...c,
            id: 'acme.bento.grid',
            componentId: 'bento.grid',
            provenance: { ...c.provenance!, componentId: 'bento.grid' },
            clippedPictures: ['featuredImage']
          }
        : c
    );
    const bare = foundationAs('bare', ['features.bento'], ({ clippedPictures: _clipped, ...c }) => c);
    const shop = foundationAs('shop', ['features.bento'], (c) => c, 'unsigned');
    const loaded = listThemes();
    try {
      registerPacks([...loaded, acme, bare, shop]);
      let s = fresh();
      const place = (componentId: string, pack = acme) => {
        const d = structuredClone(pack.components.find((c) => c.componentId === componentId)!);
        s.components[d.id] = d;
        const inst = makeInstance(d) as InstanceNode;
        home(s).nodes[inst.id] = inst;
        home(s).rootIds.push(inst.id);
        return inst;
      };
      const bento = place('bento.grid');
      const feature = place('block.feature');
      const plain = place('features.bento', bare);
      const installed = place('features.bento', shop);
      const zoom = (n: InstanceNode, part: string) => hoverPresetProblem('zoom-image', hoverPresetTarget(s.components, home(s), n, part)!);
      expect(zoom(bento, 'featuredImage')).toBeNull();
      expect(zoom(feature, 'image')).toBeNull();
      // Its cards' pictures, which Foundation's Bento declares and this one doesn't, are not known to be clipped.
      expect(zoom(bento, 'cardImage')).toMatch(/draws its picture in none/);
      // The same code declaring nothing, or from a pack the app doesn't bundle, is not known to clip.
      expect(zoom(plain, 'cardImage')).toMatch(/draws its picture in none/);
      expect(zoom(installed, 'cardImage')).toMatch(/draws its picture in none/);
      s = apply(s, [preset(s, bento.id, 'zoom-image', true, { partId: 'featuredImage' })]);
      expect(hoverPresetMatch((home(s).nodes[bento.id] as InstanceNode).overrides?.featuredImage, 'zoom-image')).toBe('all');
      rejects(() => apply(s, [preset(s, bento.id, 'zoom-image', true, { partId: 'cardImage' })]), /draws its picture in none/);
      rejects(() => apply(s, [preset(s, plain.id, 'zoom-image', true, { partId: 'cardImage' })]), /draws its picture in none/);
      // A declaration of the project's own counts for nothing.
      s.components[plain.definitionId] = { ...s.components[plain.definitionId], clippedPictures: ['cardImage'] };
      expect(zoom(plain, 'cardImage')).toMatch(/draws its picture in none/);
    } finally {
      registerPacks(loaded);
    }
  });

  it('every preset writes only what its states can hold', () => {
    for (const p of HOVER_PRESETS)
      for (const r of hoverPresetRules(p)) {
        expect(validateStyleValue(r.property, r.value), `${p} ${r.property}`).toBeNull();
        if (r.state) expect(stateStyleError(r.property, r.state), `${p} ${r.state} ${r.property}`).toBeNull();
      }
  });
});

describe('hover presets in the stylesheet', () => {
  it("a state's shift and scale apply only without reduced motion; its look applies either way", () => {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_card', 'lift-card', true), preset(s, 'n_pic', 'zoom-image', true)]);
    const css = generateSiteCss(s);
    const card = `.${pageNodeClass('n_card')}`;
    // The hover's shadow sits in the hover rule; the lift in a rule of its own, only for visitors who allow motion.
    const hover = css.slice(css.indexOf(`${card}:where(:hover)`));
    const look = hover.slice(0, hover.indexOf('}'));
    expect(look).toContain('box-shadow');
    expect(look).not.toContain('--_so-translate-y');
    expect(css).toContain(`@media ${MOTION_OK_QUERY} {\n\t\t${card}:where(:hover) {\n\t\t\t--_so-translate-y: -4px;`);
    expect(css).toContain(
      `@media ${MOTION_OK_QUERY} {\n\t${card}:where(:focus-visible, .so-action:focus-visible > *, :has(:focus-visible)) {\n\t\t--_so-translate-y: -4px;`
    );
    expect(css).toContain(`@media ${MOTION_OK_QUERY} {\n\t\t.${pageNodeClass('n_pic')}:where(:hover) {\n\t\t\tscale: 1.04;`);
    // A picture zooming in a box of its own scales inside it; a resting scale stays the box's (#4096).
    let z = apply(s, [
      preset(s, 'n_loose', 'zoom-image', true),
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_loose', scope: 'base', property: 'scale', value: 0.8 }
    ]);
    const zcss = generateSiteCss(z);
    const loose = `.${pageNodeClass('n_loose')}`;
    expect(zcss).toContain(`@media ${MOTION_OK_QUERY} {\n\t\t${loose}:where(:hover) > picture > img {\n\t\t\tscale: 1.04;`);
    expect(zcss).toMatch(new RegExp(`\\${loose} \\{[^}]*scale: 0\\.8;`));
    expect(zcss).not.toMatch(new RegExp(`\\${loose} > picture > img \\{[^}]*\\bscale:`));
    expect(zcss).toMatch(new RegExp(`\\${loose} > picture > img \\{[^}]*transition-duration`));
    z = apply(z, [preset(z, 'n_loose', 'zoom-image', false)]);
    expect(generateSiteCss(z)).not.toContain(`${loose} > picture`);
    // No state rule outside that query moves anything.
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{\n(\t+)[^\n]*\{[^}]*\}\n\t*\}/g, '');
    expect(outside).not.toMatch(/:where\(:(hover|focus-visible)[^{]*\{[^}]*(--_so-translate-y: -4px|scale: 1\.04)/);
    // The resting timing still finishes at once for reduced motion.
    expect(css).toContain(`@media ${REDUCED_MOTION_QUERY}`);
  });

  it('draws the underline as a growing line in the text colour', () => {
    expect(styleToCss('underlineReveal', 'hidden')).toContain('background-size: 0% max(1px, 0.0625em)');
    expect(styleToCss('underlineReveal', 'shown')).toContain('background-size: 100% max(1px, 0.0625em)');
    expect(styleToCss('underlineReveal', 'shown')).toContain('text-decoration-line: none');
    expect(styleToCss('underlineReveal', 'hidden')).toContain('background-image: linear-gradient(currentColor, currentColor)');
    expect(styleToCss('transition', 'colors')[0]).toContain('background-size');
    let s = withTargets();
    s = apply(s, [preset(s, 'n_link', 'underline-link', true)]);
    const css = generateSiteCss(s);
    const link = `.${pageNodeClass('n_link')}`;
    const hover = css.slice(css.indexOf(`${link}:where(:hover)`));
    expect(hover.slice(0, hover.indexOf('}'))).toContain('background-size: 100%');
  });
});

/** What the presets do is the browser's to decide: these run where Playwright's Chromium is installed. */
const BROWSER = existsSync(chromium.executablePath());
let browser: Browser | undefined;
beforeAll(async () => {
  if (BROWSER) browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

describe.runIf(BROWSER)('hover presets in a browser', () => {
  /** The lifted card's shift and shadow, resting, under the pointer and with keyboard focus on the link inside it. */
  async function lift(motion: 'reduce' | 'no-preference') {
    let s = withTargets();
    s = apply(s, [preset(s, 'n_card', 'lift-card', true)]);
    const css = generateSiteCss(s);
    const tab = await browser!.newPage({ viewport: { width: 1200, height: 600 }, reducedMotion: motion });
    try {
      await tab.setContent(
        `<!doctype html><html><head><style>:root { ${tokenVar('shadow.md')}: 0 8px 24px rgb(0 0 0 / 0.2); }\n${css}</style></head><body style="padding:40px"><div class="${pageNodeClass('n_card')}" style="width:200px;height:100px">Card <a href="#x">Read more</a></div></body></html>`
      );
      const read = `(() => { const s = getComputedStyle(document.querySelector('.${pageNodeClass('n_card')}')); return { translate: s.translate, shadow: s.boxShadow }; })()`;
      const resting = (await tab.evaluate(read)) as { translate: string; shadow: string };
      await tab.keyboard.press('Tab');
      await tab.waitForTimeout(300);
      const focused = (await tab.evaluate(read)) as { translate: string; shadow: string };
      await tab.evaluate('document.activeElement.blur()');
      await tab.hover(`.${pageNodeClass('n_card')}`);
      await tab.waitForTimeout(300);
      const hovered = (await tab.evaluate(read)) as { translate: string; shadow: string };
      return { resting, focused, hovered };
    } finally {
      await tab.close();
    }
  }

  it('lifts a card on hover and while the link inside it has keyboard focus', async () => {
    const { resting, focused, hovered } = await lift('no-preference');
    expect(resting.shadow).toBe('none');
    expect(focused.translate).toBe('0px -4px');
    expect(focused.shadow).not.toBe('none');
    expect(hovered.translate).toBe('0px -4px');
    expect(hovered.shadow).not.toBe('none');
  });

  it('moves nothing for a visitor who asks for reduced motion, and still changes how the card looks', async () => {
    const { resting, focused, hovered } = await lift('reduce');
    expect(focused.translate).toBe(resting.translate);
    expect(hovered.translate).toBe(resting.translate);
    expect(focused.shadow).not.toBe('none');
    expect(hovered.shadow).not.toBe('none');
  });
});
