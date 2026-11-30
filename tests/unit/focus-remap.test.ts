/**
 * Cropping, turning or showing as it was a library image moves each focal point set for it to the same part of the
 * picture (#2171): its backgrounds' positions, its image elements' focus, and the focus placements and items set for
 * parts showing it. A rule shared with other pictures stays as it is.
 */
import { describe, expect, it } from 'vitest';
import { applyOperations } from '@engine/apply';
import { createStarterState } from '@catalogue/starters';
import { editedPoint } from '@shared/image-edit';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ComponentDefinition, GraphNode, InstanceNode, PageDoc, ProjectState } from '@shared/types';

const picture = (id: string, over: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 1000,
  hash: '1'.repeat(64),
  width: 400,
  height: 300,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
});

/** Turned a quarter clockwise, then cut to 200 × 100 from (10, 20) of the turned 300 × 400 picture. */
const TURN_AND_CROP = { rotate: 90 as const, crop: { x: 10, y: 20, width: 200, height: 100 } };
type Edit = { rotate: 0 | 90 | 180 | 270; crop?: { x: number; y: number; width: number; height: number } };
const editOp = (edit: Edit | null): EditOperation => {
  if (!edit) return { type: 'asset.edit', assetId: 'a_photo', edit: null, file: 'static/assets/a_photo-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 1000, hash: '1'.repeat(64), width: 400, height: 300 };
  const shown = edit.crop ?? (edit.rotate % 180 ? { width: 300, height: 400 } : { width: 400, height: 300 });
  return { type: 'asset.edit', assetId: 'a_photo', edit, file: 'static/assets/a_photo-5e6f7a8b.jpg', mime: 'image/jpeg', bytes: 800, hash: '2'.repeat(64), width: shown.width, height: shown.height };
};

const home = (s: ProjectState): PageDoc => s.pages[s.site.pageOrder[0]];

function design(s: ProjectState, id: string, nodes: GraphNode[], extra: Partial<ComponentDefinition>): void {
  s.components[id] = {
    schemaVersion: 1,
    id,
    componentId: id,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: id,
    description: '',
    category: 'content',
    tags: [],
    properties: {},
    parts: {},
    tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) },
    ...extra
  } as ComponentDefinition;
}

/**
 * A page with every kind of focus a picture can have: a fixed image, a background, a placement's part showing a
 * picture its placement chose (this one, and another), and a list's items, one showing this picture and one another.
 */
function project(): ProjectState {
  const s = createStarterState('blank', 'Focus', false);
  s.assets.assets.a_photo = picture('a_photo');
  s.assets.assets.a_other = picture('a_other');
  design(
    s,
    'd_card',
    [
      { id: 'box', kind: 'element', tag: 'div', children: ['img'] } as GraphNode,
      { id: 'img', kind: 'image', image: { $prop: 'image' }, styles: { base: { objectPosition: '25% 40%' } } } as GraphNode
    ],
    {
      properties: { image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } } } as ComponentDefinition['properties'],
      parts: { media: { nodeId: 'img', label: 'Image' } } as ComponentDefinition['parts']
    }
  );
  design(
    s,
    'd_grid',
    [
      { id: 'grid', kind: 'element', tag: 'div', children: ['loop'] } as GraphNode,
      { id: 'loop', kind: 'repeat', list: { $prop: 'items' }, children: ['photo'] } as GraphNode,
      { id: 'photo', kind: 'image', image: { $item: 'image' } } as GraphNode
    ],
    {
      properties: { items: { type: 'list', label: 'Items', fields: { image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } } }, default: [] } } as unknown as ComponentDefinition['properties'],
      parts: { tile: { nodeId: 'photo', label: 'Photo' } } as ComponentDefinition['parts']
    }
  );
  const page = home(s);
  const add = (n: GraphNode) => {
    page.nodes[n.id] = n;
    page.rootIds.push(n.id);
  };
  add({ id: 'n_fixed', kind: 'image', image: { assetId: 'a_photo', alt: 'Team' }, styles: { base: { objectPosition: '25% 40%' }, phone: { objectPosition: 'center' }, 'tablet:hover': { objectPosition: 'top' } } } as GraphNode);
  add({ id: 'n_bg', kind: 'element', tag: 'div', children: [], styles: { base: { backgroundImage: { assetId: 'a_photo', position: '25% 40%', scrim: 'rgba(0, 0, 0, 0.5)' } } } } as GraphNode);
  add({ id: 'n_card', kind: 'instance', definitionId: 'd_card', props: { image: { assetId: 'a_photo', alt: 'Team' } }, overrides: { media: { base: { objectPosition: '25% 40%' } } } } as InstanceNode);
  add({ id: 'n_card_other', kind: 'instance', definitionId: 'd_card', props: { image: { assetId: 'a_other', alt: 'Other' } }, overrides: { media: { base: { objectPosition: '25% 40%' } } } } as InstanceNode);
  add({
    id: 'n_grid',
    kind: 'instance',
    definitionId: 'd_grid',
    props: { items: [{ id: 'i1', image: { assetId: 'a_photo', alt: 'Team' } }, { id: 'i2', image: { assetId: 'a_other', alt: 'Other' } }] },
    overrides: { tile: { base: { objectPosition: '25% 40%' } } },
    itemOverrides: { tile: { list: 'items', items: { i1: { base: { objectPosition: '25% 40%' } }, i2: { base: { objectPosition: '25% 40%' } } } } }
  } as InstanceNode);
  return s;
}

const node = (s: ProjectState, id: string) => home(s).nodes[id] as GraphNode & { styles?: Record<string, Record<string, unknown>> } & Partial<InstanceNode>;

describe('editedPoint', () => {
  it('follows a point through a turn and a crop, and back to the picture as it was', () => {
    // (100, 120) of the 400 × 300 source is (180, 100) of it turned, and (170, 80) of the 200 × 100 crop.
    const [x, y] = editedPoint(0.25, 0.4, null, TURN_AND_CROP, { width: 400, height: 300 });
    expect([x, y].map((n) => Math.round(n * 1000) / 10)).toEqual([85, 80]);
    const [bx, by] = editedPoint(x, y, TURN_AND_CROP, null, { width: 400, height: 300 });
    expect([bx, by].map((n) => Math.round(n * 1000) / 10)).toEqual([25, 40]);
  });

  it('turns each quarter as the picture turns, and puts a point the crop leaves out beyond the edge', () => {
    const size = { width: 400, height: 300 };
    const at = (rotate: 0 | 90 | 180 | 270) => editedPoint(0.25, 0.4, null, { rotate }, size).map((n) => Math.round(n * 1000) / 10);
    expect(at(0)).toEqual([25, 40]);
    expect(at(90)).toEqual([60, 25]);
    expect(at(180)).toEqual([75, 60]);
    expect(at(270)).toEqual([40, 75]);
    // From one edit straight to another, through the source.
    expect(editedPoint(0.6, 0.25, { rotate: 90 }, { rotate: 270 }, size).map((n) => Math.round(n * 1000) / 10)).toEqual([40, 75]);
    const [x] = editedPoint(0.9, 0.5, null, { rotate: 0, crop: { x: 0, y: 0, width: 200, height: 300 } }, size);
    expect(x).toBeGreaterThan(1);
  });
});

describe('cropping and turning a picture moves its focus', () => {
  it('moves every focal point set for the picture to the same part of it, and back when it is shown as it was', () => {
    const before = project();
    const kept = JSON.stringify(before);
    const edited = applyOperations(before, [editOp(TURN_AND_CROP)]).state;
    // The project it was made from is untouched (undo has it as it was).
    expect(JSON.stringify(before)).toBe(kept);

    // A fixed image, at every size and state; the centre of the turned picture is not the centre of the crop.
    expect(node(edited, 'n_fixed').styles).toEqual({ base: { objectPosition: '85% 80%' }, phone: { objectPosition: '70% 100%' }, 'tablet:hover': { objectPosition: '100% 100%' } });
    // A background's own position, the rest of its value as it was.
    expect(node(edited, 'n_bg').styles!.base.backgroundImage).toEqual({ assetId: 'a_photo', position: '85% 80%', scrim: 'rgba(0, 0, 0, 0.5)' });
    // A placement's part showing the picture its placement chose; another placement's picture is not this one.
    expect(node(edited, 'n_card').overrides).toEqual({ media: { base: { objectPosition: '85% 80%' } } });
    expect(node(edited, 'n_card_other').overrides).toEqual({ media: { base: { objectPosition: '25% 40%' } } });
    // The design's own rule is every placement's, each with its own picture.
    expect((edited.components.d_card.tree!.nodes.img as { styles?: unknown }).styles).toEqual({ base: { objectPosition: '25% 40%' } });
    // One item's rule follows its own picture; the rule for every item stays while the items show other pictures.
    expect(node(edited, 'n_grid').itemOverrides!.tile.items).toEqual({ i1: { base: { objectPosition: '85% 80%' } }, i2: { base: { objectPosition: '25% 40%' } } });
    expect(node(edited, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '25% 40%' } } });

    const back = applyOperations(edited, [editOp(null)]).state;
    expect(node(back, 'n_fixed').styles!.base).toEqual({ objectPosition: '25% 40%' });
    expect(node(back, 'n_bg').styles!.base.backgroundImage).toEqual({ assetId: 'a_photo', position: '25% 40%', scrim: 'rgba(0, 0, 0, 0.5)' });
    expect(node(back, 'n_card').overrides).toEqual({ media: { base: { objectPosition: '25% 40%' } } });
    expect(node(back, 'n_grid').itemOverrides!.tile.items.i1).toEqual({ base: { objectPosition: '25% 40%' } });
  });

  it('keeps a keyword the turn leaves where it was, and moves a list’s rule when every item shows the picture', () => {
    const s = project();
    (node(s, 'n_grid').props!.items as Array<{ image: { assetId: string } }>)[1].image.assetId = 'a_photo';
    const turned = applyOperations(s, [editOp({ rotate: 180 })]).state;
    expect(node(turned, 'n_fixed').styles).toEqual({ base: { objectPosition: '75% 60%' }, phone: { objectPosition: 'center' }, 'tablet:hover': { objectPosition: '50% 100%' } });
    expect(node(turned, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '75% 60%' } } });
  });

  it('keeps a background moved onto the centre there, so it moves back when the picture is shown as it was', () => {
    const s = project();
    (node(s, 'n_bg').styles!.base.backgroundImage as { position: string }).position = '25% 50%';
    const cropped = applyOperations(s, [editOp({ rotate: 0, crop: { x: 0, y: 0, width: 200, height: 300 } })]).state;
    expect(node(cropped, 'n_bg').styles!.base.backgroundImage).toEqual({ assetId: 'a_photo', position: '50% 50%', scrim: 'rgba(0, 0, 0, 0.5)' });
    const back = applyOperations(cropped, [editOp(null)]).state;
    expect(node(back, 'n_bg').styles!.base.backgroundImage).toEqual({ assetId: 'a_photo', position: '25% 50%', scrim: 'rgba(0, 0, 0, 0.5)' });
  });
  it('moves the focus a placement sets for a code component’s picture (the business hero’s image)', () => {
    const s = createStarterState('business', 'Hero', true);
    const page = Object.values(s.pages).find((p) => Object.values(p.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split'))!;
    const hero = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split') as InstanceNode;
    expect((hero.props.image as { assetId?: string }).assetId).toBe('a_hero');
    hero.overrides = { ...hero.overrides, media: { base: { objectPosition: '25% 40%' } } };
    s.assets.assets.a_hero = picture('a_hero', { width: 1024, height: 1280 });
    const op: EditOperation = { type: 'asset.edit', assetId: 'a_hero', edit: { rotate: 90, crop: { x: 100, y: 50, width: 800, height: 450 } }, file: 'static/assets/a_hero-5e6f7a8b.jpg', mime: 'image/jpeg', bytes: 800, hash: '2'.repeat(64), width: 800, height: 450 };
    const edited = applyOperations(s, [op]).state;
    // (256, 512) of the 1024 × 1280 picture is (768, 256) once turned, and (668, 206) of the 800 × 450 crop.
    expect((edited.pages[page.id].nodes[hero.id] as InstanceNode).overrides?.media).toEqual({ base: { objectPosition: '83.5% 45.8%' } });
  });
});
