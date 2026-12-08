/**
 * Cropping, turning or showing as it was a library image moves each focal point set for it to the same part of the
 * picture (#2171): its backgrounds' positions, its image elements' focus, and the focus placements and items set for
 * parts showing it. A rule shared with other pictures stays as it is.
 */
import { describe, expect, it } from 'vitest';
import { applyOperations } from '@pipeline/apply';
import { createStarterState } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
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
  if (!edit)
    return {
      type: 'asset.edit',
      assetId: 'a_photo',
      edit: null,
      file: 'static/assets/a_photo-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 1000,
      hash: '1'.repeat(64),
      width: 400,
      height: 300
    };
  const shown = edit.crop ?? (edit.rotate % 180 ? { width: 300, height: 400 } : { width: 400, height: 300 });
  return {
    type: 'asset.edit',
    assetId: 'a_photo',
    edit,
    file: 'static/assets/a_photo-5e6f7a8b.jpg',
    mime: 'image/jpeg',
    bytes: 800,
    hash: '2'.repeat(64),
    width: shown.width,
    height: shown.height
  };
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
      properties: {
        items: {
          type: 'list',
          label: 'Items',
          fields: { image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } } },
          default: []
        }
      } as unknown as ComponentDefinition['properties'],
      parts: { tile: { nodeId: 'photo', label: 'Photo' } } as ComponentDefinition['parts']
    }
  );
  design(
    s,
    'd_fixed',
    [
      { id: 'frame', kind: 'element', tag: 'div', children: ['pic', 'chosen'] } as GraphNode,
      {
        id: 'pic',
        kind: 'image',
        image: { assetId: 'a_photo', alt: 'Team' },
        styles: { base: { objectPosition: '25% 40%' } }
      } as GraphNode,
      { id: 'chosen', kind: 'image', image: { $prop: 'image' } } as GraphNode
    ],
    {
      properties: {
        image: { type: 'image', label: 'Image', default: { assetId: 'a_photo', alt: '' } }
      } as ComponentDefinition['properties'],
      parts: { pic: { nodeId: 'pic', label: 'Picture' }, chosen: { nodeId: 'chosen', label: 'Chosen' } } as ComponentDefinition['parts'],
      variantAxes: {
        look: {
          label: 'Look',
          default: 'plain',
          options: {
            plain: { label: 'Plain', styles: { pic: { phone: { objectPosition: '25% 40%' } } } },
            // Picked by no placement: still the fixed picture's.
            framed: {
              label: 'Framed',
              styles: { pic: { base: { objectPosition: '25% 40%' } }, chosen: { base: { objectPosition: '25% 40%' } } }
            }
          }
        }
      }
    }
  );
  design(
    s,
    'd_pages',
    [
      { id: 'list', kind: 'element', tag: 'div', children: ['each'] } as GraphNode,
      { id: 'each', kind: 'repeat', list: { $prop: 'cards' }, children: ['thumb'] } as GraphNode,
      { id: 'thumb', kind: 'image', image: { $item: 'image' } } as GraphNode
    ],
    {
      properties: {
        cards: {
          type: 'list',
          label: 'Cards',
          itemLabel: 'Card',
          fields: {
            link: { type: 'link', label: 'Page' },
            title: { type: 'text', label: 'Title', default: '' },
            image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } }
          },
          default: [],
          pageTeaser: { link: 'link', title: 'title', image: 'image' }
        }
      } as unknown as ComponentDefinition['properties'],
      parts: { thumb: { nodeId: 'thumb', label: 'Thumbnail' } } as ComponentDefinition['parts']
    }
  );
  const page = home(s);
  const add = (n: GraphNode) => {
    page.nodes[n.id] = n;
    page.rootIds.push(n.id);
  };
  add({
    id: 'n_fixed',
    kind: 'image',
    image: { assetId: 'a_photo', alt: 'Team' },
    styles: { base: { objectPosition: '25% 40%' }, phone: { objectPosition: 'center' }, tablet: { objectPosition: 'top' } }
  } as GraphNode);
  add({
    id: 'n_bg',
    kind: 'element',
    tag: 'div',
    children: [],
    styles: {
      base: {
        backgroundImage: {
          layers: [
            { type: 'color', color: 'rgba(0, 0, 0, 0.5)' },
            { type: 'image', assetId: 'a_photo', position: '25% 40%' }
          ]
        }
      }
    }
  } as GraphNode);
  add({
    id: 'n_card',
    kind: 'instance',
    definitionId: 'd_card',
    props: { image: { assetId: 'a_photo', alt: 'Team' } },
    overrides: { media: { base: { objectPosition: '25% 40%' } } }
  } as InstanceNode);
  add({
    id: 'n_card_other',
    kind: 'instance',
    definitionId: 'd_card',
    props: { image: { assetId: 'a_other', alt: 'Other' } },
    overrides: { media: { base: { objectPosition: '25% 40%' } } }
  } as InstanceNode);
  add({
    id: 'n_grid',
    kind: 'instance',
    definitionId: 'd_grid',
    props: {
      items: [
        { id: 'i1', image: { assetId: 'a_photo', alt: 'Team' } },
        { id: 'i2', image: { assetId: 'a_other', alt: 'Other' } }
      ]
    },
    overrides: { tile: { base: { objectPosition: '25% 40%' } } },
    itemOverrides: {
      tile: { list: 'items', items: { i1: { base: { objectPosition: '25% 40%' } }, i2: { base: { objectPosition: '25% 40%' } } } }
    }
  } as InstanceNode);
  add({
    id: 'n_bg_centred',
    kind: 'element',
    tag: 'div',
    children: [],
    styles: { base: { backgroundImage: { layers: [{ type: 'image', assetId: 'a_photo' }] } } }
  } as GraphNode);
  add({
    id: 'n_fixed_part',
    kind: 'instance',
    definitionId: 'd_fixed',
    props: { image: { assetId: 'a_other', alt: 'Other' } },
    variants: { look: 'plain' },
    overrides: { pic: { base: { objectPosition: '25% 40%' } }, chosen: { base: { objectPosition: '25% 40%' } } }
  } as InstanceNode);
  return s;
}

const bg = (s: ProjectState, id = 'n_bg') =>
  (home(s).nodes[id] as unknown as { styles: { base: { backgroundImage: unknown } } }).styles.base.backgroundImage;
const node = (s: ProjectState, id: string) =>
  home(s).nodes[id] as GraphNode & { styles?: Record<string, Record<string, unknown>> } & Partial<InstanceNode>;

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
    expect(node(edited, 'n_fixed').styles).toEqual({
      base: { objectPosition: '85% 80%' },
      phone: { objectPosition: '70% 100%' },
      tablet: { objectPosition: '100% 100%' }
    });
    // A background's own position, the rest of its value as it was.
    expect(bg(edited)).toEqual({
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.5)' },
        { type: 'image', assetId: 'a_photo', position: '85% 80%' }
      ]
    });
    // A placement's part showing the picture its placement chose; another placement's picture is not this one.
    expect(node(edited, 'n_card').overrides).toEqual({ media: { base: { objectPosition: '85% 80%' } } });
    expect(node(edited, 'n_card_other').overrides).toEqual({ media: { base: { objectPosition: '25% 40%' } } });
    // The design's own rule is every placement's, each with its own picture.
    expect((edited.components.d_card.tree!.nodes.img as { styles?: unknown }).styles).toEqual({ base: { objectPosition: '25% 40%' } });
    // One item's rule follows its own picture; the rule for every item stays while the items show other pictures.
    expect(node(edited, 'n_grid').itemOverrides!.tile.items).toEqual({
      i1: { base: { objectPosition: '85% 80%' } },
      i2: { base: { objectPosition: '25% 40%' } }
    });
    expect(node(edited, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '25% 40%' } } });

    // A design's fixed picture, in its own rule and every option's, picked or not; the picture each placement chooses is not.
    const fixed = edited.components.d_fixed;
    expect((fixed.tree!.nodes.pic as { styles?: unknown }).styles).toEqual({ base: { objectPosition: '85% 80%' } });
    expect(fixed.variantAxes!.look.options.plain.styles).toEqual({ pic: { phone: { objectPosition: '85% 80%' } } });
    expect(fixed.variantAxes!.look.options.framed.styles).toEqual({
      pic: { base: { objectPosition: '85% 80%' } },
      chosen: { base: { objectPosition: '25% 40%' } }
    });
    // A placement's part showing the design's fixed picture follows it; its part showing another picture doesn't.
    expect(node(edited, 'n_fixed_part').overrides).toEqual({
      pic: { base: { objectPosition: '85% 80%' } },
      chosen: { base: { objectPosition: '25% 40%' } }
    });
    // A background with no focus of its own keeps none.
    expect(bg(edited, 'n_bg_centred')).toEqual({ layers: [{ type: 'image', assetId: 'a_photo' }] });

    const back = applyOperations(edited, [editOp(null)]).state;
    expect(back.components.d_fixed.variantAxes!.look.options.framed.styles!.pic).toEqual({ base: { objectPosition: '25% 40%' } });
    expect(node(back, 'n_fixed').styles!.base).toEqual({ objectPosition: '25% 40%' });
    expect(bg(back)).toEqual({
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.5)' },
        { type: 'image', assetId: 'a_photo', position: '25% 40%' }
      ]
    });
    expect(node(back, 'n_card').overrides).toEqual({ media: { base: { objectPosition: '25% 40%' } } });
    expect(node(back, 'n_grid').itemOverrides!.tile.items.i1).toEqual({ base: { objectPosition: '25% 40%' } });
  });

  it('keeps a keyword the turn leaves where it was, and moves a list’s rule when every item shows the picture', () => {
    const s = project();
    (node(s, 'n_grid').props!.items as Array<{ image: { assetId: string } }>)[1].image.assetId = 'a_photo';
    const turned = applyOperations(s, [editOp({ rotate: 180 })]).state;
    expect(node(turned, 'n_fixed').styles).toEqual({
      base: { objectPosition: '75% 60%' },
      phone: { objectPosition: 'center' },
      tablet: { objectPosition: '50% 100%' }
    });
    expect(node(turned, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '75% 60%' } } });
  });

  it('keeps a background moved onto the centre there, so it moves back when the picture is shown as it was', () => {
    const s = project();
    (bg(s) as { layers: Array<{ position?: string }> }).layers[1].position = '25% 50%';
    const cropped = applyOperations(s, [editOp({ rotate: 0, crop: { x: 0, y: 0, width: 200, height: 300 } })]).state;
    expect(bg(cropped)).toEqual({
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.5)' },
        { type: 'image', assetId: 'a_photo', position: '50% 50%' }
      ]
    });
    const back = applyOperations(cropped, [editOp(null)]).state;
    expect(bg(back)).toEqual({
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.5)' },
        { type: 'image', assetId: 'a_photo', position: '25% 50%' }
      ]
    });
  });
  it('moves a list’s rule for every item when the items without a picture show none, and each item’s rule with its own picture', () => {
    const s = project();
    (node(s, 'n_grid').props!.items as Array<{ image: { assetId: string | null } }>)[1].image.assetId = null;
    const edited = applyOperations(s, [editOp({ rotate: 180 })]).state;
    expect(node(edited, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '75% 60%' } } });
    expect(node(edited, 'n_grid').itemOverrides!.tile.items).toEqual({
      i1: { base: { objectPosition: '75% 60%' } },
      i2: { base: { objectPosition: '25% 40%' } }
    });

    // With the items the other way round, only the second item's rule follows it.
    const swapped = project();
    const items = node(swapped, 'n_grid').props!.items as Array<{ image: { assetId: string } }>;
    [items[0].image.assetId, items[1].image.assetId] = ['a_other', 'a_photo'];
    delete (home(swapped).nodes.n_grid as InstanceNode).overrides;
    const turned = applyOperations(swapped, [editOp({ rotate: 180 })]).state;
    expect(node(turned, 'n_grid').itemOverrides!.tile.items).toEqual({
      i1: { base: { objectPosition: '25% 40%' } },
      i2: { base: { objectPosition: '75% 60%' } }
    });
  });

  it('leaves a list connected to a collection alone: it shows the entries’ pictures, not its own items’', () => {
    const s = project();
    for (const item of node(s, 'n_grid').props!.items as Array<{ image: { assetId: string } }>) item.image.assetId = 'a_photo';
    s.collections.people = {
      settings: { id: 'people', name: 'People', fields: {} },
      entries: { e1: { id: 'e1', title: 'Ann', featuredImage: 'a_other', values: {}, body: [] } }
    } as unknown as ProjectState['collections'][string];
    (home(s).nodes.n_grid as InstanceNode).listSources = {
      items: { query: { collectionId: 'people' }, fields: { image: 'featuredImage' } }
    } as unknown as InstanceNode['listSources'];
    const edited = applyOperations(s, [editOp({ rotate: 180 })]).state;
    expect(node(edited, 'n_grid').overrides).toEqual({ tile: { base: { objectPosition: '25% 40%' } } });
    expect(node(edited, 'n_grid').itemOverrides!.tile.items.i1).toEqual({ base: { objectPosition: '25% 40%' } });
  });

  it('follows a page card’s own picture, and the linked page’s when the card leaves it to the page', () => {
    const s = project();
    const about = Object.values(s.pages)[0];
    about.seo.socialImage = 'a_photo';
    home(s).nodes.n_pages = {
      id: 'n_pages',
      kind: 'instance',
      definitionId: 'd_pages',
      props: {
        cards: [
          { id: 'c1', title: 'Own', image: { assetId: 'a_photo', alt: 'Team' } },
          { id: 'c2', title: '', link: { type: 'page', target: about.id }, image: { assetId: null, alt: '' } },
          { id: 'c3', title: 'Other', image: { assetId: 'a_other', alt: 'Other' } }
        ]
      },
      itemOverrides: {
        thumb: {
          list: 'cards',
          items: {
            c1: { base: { objectPosition: '25% 40%' } },
            c2: { base: { objectPosition: '25% 40%' } },
            c3: { base: { objectPosition: '25% 40%' } }
          }
        }
      }
    } as InstanceNode;
    home(s).rootIds.push('n_pages');
    const edited = applyOperations(s, [editOp({ rotate: 180 })]).state;
    expect(node(edited, 'n_pages').itemOverrides!.thumb.items).toEqual({
      c1: { base: { objectPosition: '75% 60%' } },
      c2: { base: { objectPosition: '75% 60%' } },
      c3: { base: { objectPosition: '25% 40%' } }
    });
  });

  it('moves the focus a placement sets for a code component’s picture (the business hero’s image)', () => {
    const s = createStarterState('business', 'Hero', true);
    const page = Object.values(s.pages).find((p) =>
      Object.values(p.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split')
    )!;
    const hero = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split') as InstanceNode;
    const heroId = sampleAssetId('foundation', 'hero');
    expect((hero.props.image as { assetId?: string }).assetId).toBe(heroId);
    hero.overrides = { ...hero.overrides, media: { base: { objectPosition: '25% 40%' } } };
    s.assets.assets[heroId] = picture(heroId, { width: 1024, height: 1280 });
    const op: EditOperation = {
      type: 'asset.edit',
      assetId: heroId,
      edit: { rotate: 90, crop: { x: 100, y: 50, width: 800, height: 450 } },
      file: `static/assets/${heroId}-5e6f7a8b.jpg`,
      mime: 'image/jpeg',
      bytes: 800,
      hash: '2'.repeat(64),
      width: 800,
      height: 450
    };
    const edited = applyOperations(s, [op]).state;
    // (256, 512) of the 1024 × 1280 picture is (768, 256) once turned, and (668, 206) of the 800 × 450 crop.
    expect((edited.pages[page.id].nodes[hero.id] as InstanceNode).overrides?.media).toEqual({ base: { objectPosition: '83.5% 45.8%' } });
  });
});
