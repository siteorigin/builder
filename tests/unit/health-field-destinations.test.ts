/**
 * Project health's way to the field a finding is about (#2150): an image with no description lands on its
 * description, a button with no link and a link to a draft on the link that holds it, text too faint to read on the
 * Style colour that makes it so, and a finding in a collection's layout or a component's design on its element there.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type {
  AssetRecord,
  ComponentDefinition,
  GraphNode,
  ImageNode,
  InstanceNode,
  LinkNode,
  OwnerRef,
  ProjectState,
  TextNode
} from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { contentFieldHolding } from '@engine/content-field';
import { destinationForDiagnostic, destinationLabel, diagnosticTarget, styleDestination } from '../../src/renderer/src/lib/destinations';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const of = (s: ProjectState, code: string) => validateState(s).filter((d) => d.code === code);
const fresh = () => createStarterState('business', 'Harbour', false);
const homeId = (s: ProjectState) => s.site.homePageId;
const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: homeId(s) });
/** The Home page's placement of a Foundation section. */
const placed = (s: ProjectState, componentId: string) =>
  Object.values(s.pages[homeId(s)].nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === componentId
  )!;
/** A picture added to the library. */
function imageAsset(s: ProjectState): string {
  s.assets.assets.as_photo = {
    id: 'as_photo',
    name: 'Photo',
    file: 'static/assets/photo.png',
    mime: 'image/png',
    bytes: 10,
    width: 8,
    height: 8,
    hash: 'x',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  } as AssetRecord;
  return 'as_photo';
}

/** `nodes` added at the end of the Home page, the first of them at its top level. */
function addToHome(s: ProjectState, ...nodes: GraphNode[]) {
  const page = s.pages[homeId(s)];
  for (const n of nodes) page.nodes[n.id] = n;
  page.rootIds.push(nodes[0].id);
}

describe('an image with no description', () => {
  it('leads to the description of a section’s image, not its picker', () => {
    const s = fresh();
    const media = placed(s, 'content.media');
    media.props.image = { assetId: imageAsset(s), alt: '' };
    const found = of(s, 'ALT_MISSING').find((d) => d.nodeId === media.id)!;
    expect(found.at).toEqual({ prop: 'image' });
    const dest = destinationForDiagnostic(s, found);
    expect(dest).toEqual({ kind: 'prop', owner: home(s), nodeId: media.id, prop: 'image', control: 'alt' });
    expect(destinationLabel(dest!)).toBe('Go to field');
  });

  it('leads to the one list item whose image has none', () => {
    const s = fresh();
    const gallery = placed(s, 'media.gallery');
    const items = gallery.props.images as Array<{ id: string; image: { assetId: string | null; alt: string } }>;
    for (const it of items) it.image = { assetId: imageAsset(s), alt: 'A described picture' };
    items[1].image = { assetId: imageAsset(s), alt: '' };
    const found = of(s, 'ALT_MISSING').filter((d) => d.nodeId === gallery.id);
    expect(found).toHaveLength(1);
    expect(destinationForDiagnostic(s, found[0])).toEqual({
      kind: 'prop',
      owner: home(s),
      nodeId: gallery.id,
      prop: 'images',
      itemId: items[1].id,
      field: 'image',
      control: 'alt'
    });
  });

  it('leads to a basic image’s own description', () => {
    const s = fresh();
    addToHome(s, { id: 'n_pic', kind: 'image', image: { assetId: imageAsset(s), alt: '' }, styles: {} } as ImageNode);
    const found = of(s, 'ALT_MISSING').find((d) => d.nodeId === 'n_pic')!;
    expect(destinationForDiagnostic(s, found)).toEqual({ kind: 'prop', owner: home(s), nodeId: 'n_pic', prop: 'image', control: 'alt' });
    // Gone since: no way to it, rather than one to an element that is no longer there.
    delete s.pages[homeId(s)].nodes.n_pic;
    expect(destinationForDiagnostic(s, found)).toBeNull();
  });
});

describe('a button with no link', () => {
  it('leads to a section’s link field', () => {
    const s = fresh();
    const banner = placed(s, 'cta.banner');
    banner.props.primaryLink = { type: 'none', target: '' };
    const found = of(s, 'BUTTON_UNLINKED').find((d) => d.nodeId === banner.id)!;
    expect(found).toBeDefined();
    expect(destinationForDiagnostic(s, found)).toEqual({ kind: 'prop', owner: home(s), nodeId: banner.id, prop: 'primaryLink' });
  });

  it('leads to a basic button’s own link', () => {
    const s = fresh();
    addToHome(s, {
      id: 'n_btn',
      kind: 'link',
      link: { type: 'none', target: '' },
      label: 'Book now',
      appearance: 'primary',
      styles: {}
    } as LinkNode);
    const found = of(s, 'BUTTON_UNLINKED').find((d) => d.nodeId === 'n_btn')!;
    expect(destinationForDiagnostic(s, found)).toEqual({ kind: 'prop', owner: home(s), nodeId: 'n_btn', prop: 'link' });
  });
});

describe('a link to a draft', () => {
  it('on a page leads to the field holding the link, and a typed address in the shared footer to its own', () => {
    let s = run(
      fresh(),
      { type: 'site.update', baseUrl: 'https://example.com' },
      { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon', draft: true }
    );
    const banner = placed(s, 'cta.banner');
    s = run(
      s,
      { type: 'instance.setProp', owner: home(s), nodeId: banner.id, prop: 'secondaryLabel', value: 'Soon' },
      { type: 'instance.setProp', owner: home(s), nodeId: banner.id, prop: 'secondaryLink', value: { type: 'page', target: 'pg_soon' } }
    );
    s = run(
      s,
      { type: 'node.insert', newNodeId: 'n_typed', owner: { kind: 'shell', id: 'footer' }, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: 'n_typed', prop: 'primaryLabel', value: 'Soon' },
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: 'n_typed',
        prop: 'primaryLink',
        value: { type: 'url', target: 'https://example.com/soon/' }
      }
    );
    const found = of(s, 'LINK_TO_DRAFT');
    expect(
      destinationForDiagnostic(
        s,
        found.find((d) => d.nodeId === banner.id)!
      )
    ).toEqual({ kind: 'prop', owner: home(s), nodeId: banner.id, prop: 'secondaryLink' });
    expect(
      destinationForDiagnostic(
        s,
        found.find((d) => d.nodeId === 'n_typed')!
      )
    ).toEqual({ kind: 'prop', owner: { kind: 'shell', id: 'footer' }, nodeId: 'n_typed', prop: 'primaryLink' });
  });
});

describe('links to one draft', () => {
  /** A site with a draft page Soon and its address. */
  const drafted = () =>
    run(
      fresh(),
      { type: 'site.update', baseUrl: 'https://example.com' },
      { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon', draft: true }
    );

  it('in two fields of one section each lead to their own field', () => {
    let s = drafted();
    const banner = placed(s, 'cta.banner');
    const set = (prop: string, value: unknown): EditOperation => ({
      type: 'instance.setProp',
      owner: home(s),
      nodeId: banner.id,
      prop,
      value
    });
    s = run(
      s,
      set('primaryLabel', 'First'),
      set('primaryLink', { type: 'page', target: 'pg_soon' }),
      set('secondaryLabel', 'Second'),
      set('secondaryLink', { type: 'page', target: 'pg_soon' })
    );
    const found = of(s, 'LINK_TO_DRAFT').filter((d) => d.nodeId === banner.id);
    // Each by its own button's words.
    expect(
      found.map((d) => [d.message.includes('“First”') ? 'First' : d.message.includes('“Second”') ? 'Second' : d.message, d.at?.prop]).sort()
    ).toEqual([
      ['First', 'primaryLink'],
      ['Second', 'secondaryLink']
    ]);
  });

  it('in a basic text’s words lands on the words, not their formatting buttons', () => {
    const s = drafted();
    addToHome(s, {
      id: 'n_words',
      kind: 'text',
      tag: 'p',
      rich: true,
      text: [{ type: 'p', spans: [{ text: 'See what is ' }, { text: 'coming', link: { type: 'page', target: 'pg_soon' } }] }],
      styles: {}
    } as unknown as TextNode);
    const found = of(s, 'LINK_TO_DRAFT').find((d) => d.nodeId === 'n_words')!;
    expect(destinationForDiagnostic(s, found)).toEqual({ kind: 'prop', owner: home(s), nodeId: 'n_words', prop: 'text', control: 'text' });
  });
});

describe('the content field holding a value', () => {
  it('is narrowed to the list item’s field, and is none for a value the node does not hold', () => {
    const s = fresh();
    const features = placed(s, 'features.grid');
    const items = features.props.items as Array<{ id: string; link?: unknown }>;
    const wanted = { type: 'page', target: 'pg_x' };
    items[1].link = wanted;
    expect(contentFieldHolding(s, features, (x) => x === wanted)).toEqual({ prop: 'items', itemId: items[1].id, field: 'link' });
    expect(contentFieldHolding(s, features, (x) => x === 'nowhere')).toBeUndefined();
    expect(contentFieldHolding(s, undefined, () => true)).toBeUndefined();
  });
});

describe('text too faint to read', () => {
  it('leads to the Style colour a basic text, or the element around it, sets', () => {
    const s = fresh();
    const box = {
      id: 'n_box',
      kind: 'element',
      tag: 'div',
      children: ['n_words'],
      styles: { phone: { background: '#ffffff' } }
    } as unknown as GraphNode;
    const words = {
      id: 'n_words',
      kind: 'text',
      tag: 'p',
      text: 'Opening hours',
      styles: { base: { color: '#eeeeee' } }
    } as unknown as TextNode;
    addToHome(s, box, words);
    expect(styleDestination(s, home(s), 'n_words')).toEqual({ kind: 'style', owner: home(s), nodeId: 'n_words', prop: 'color' });
    delete (s.pages[homeId(s)].nodes.n_words as TextNode).styles!.base;
    // Set for phones only, on the element around it: that element's Style, at that size.
    const dest = styleDestination(s, home(s), 'n_words')!;
    expect(dest).toEqual({ kind: 'style', owner: home(s), nodeId: 'n_box', prop: 'background', scope: 'phone' });
    expect(destinationLabel(dest)).toBe('Go to Background');
    expect(styleDestination(s, home(s), 'n_gone')).toBeNull();
  });

  it('leads to the placement’s part that sets the colour, else the placement’s own Style', () => {
    const s = fresh();
    const media = placed(s, 'content.media');
    const def = s.components[media.definitionId];
    const heading = def.parts.heading.nodeId;
    media.overrides = { heading: { base: { color: '#eeeeee' } }, root: { tablet: { background: '#ffffff' } } };
    expect(styleDestination(s, home(s), media.id, JSON.stringify([media.id, heading, 'low']))).toEqual({
      kind: 'style',
      owner: home(s),
      nodeId: media.id,
      partId: 'heading',
      prop: 'color'
    });
    // Text in another part: the placement's own background.
    expect(styleDestination(s, home(s), media.id, JSON.stringify([media.id, 'elsewhere', 'low']))).toEqual({
      kind: 'style',
      owner: home(s),
      nodeId: media.id,
      prop: 'background',
      scope: 'tablet'
    });
    // A code component's markup names the part with its prefix.
    expect(styleDestination(s, home(s), media.id, JSON.stringify([media.id, `media__${heading}`, 'low']))).toMatchObject({
      partId: 'heading',
      prop: 'color'
    });
    // A part declared at exactly that node wins over one its suffix names.
    def.parts.exact = { nodeId: `media__${heading}`, label: 'Exact' } as never;
    media.overrides.exact = { base: { background: '#ffffff' } };
    expect(styleDestination(s, home(s), media.id, JSON.stringify([media.id, `media__${heading}`, 'low']))).toMatchObject({
      partId: 'exact',
      prop: 'background'
    });
    media.overrides = {};
    expect(styleDestination(s, home(s), media.id)).toEqual({ kind: 'style', owner: home(s), nodeId: media.id });
  });
});

describe('a finding’s element', () => {
  it('is shown in a collection’s layout and a project component’s design, never a theme’s', () => {
    let s = run(fresh(), { type: 'collection.create', collectionId: 'posts' });
    s = run(s, {
      type: 'node.insert',
      newNodeId: 'n_layout',
      owner: { kind: 'template', id: 'posts' },
      parentId: null,
      componentId: 'cta.banner'
    });
    const at = (owner: OwnerRef, nodeId: string) => diagnosticTarget(s, { severity: 'warning', code: 'X', message: '', owner, nodeId });
    expect(at({ kind: 'template', id: 'posts' }, 'n_layout')).toEqual({
      owner: { kind: 'template', id: 'posts' },
      instancePath: [],
      nodeId: 'n_layout'
    });
    expect(at({ kind: 'template', id: 'posts' }, 'n_gone')).toBeNull();
    // An index layout only while the index is shown: a collection with none has nowhere to open it.
    expect(at({ kind: 'archive', id: 'posts' }, 'n_layout')).toBeNull();
    const design = (id: string, owner: 'theme' | 'project') =>
      (s.components[id] = {
        ...Object.values(s.components)[0],
        id,
        owner,
        kind: 'managed',
        tree: {
          rootIds: ['d_root'],
          nodes: { d_root: { id: 'd_root', kind: 'element', tag: 'div', children: [], styles: {} } as unknown as GraphNode }
        }
      } as ComponentDefinition);
    design('c_theme', 'theme');
    design('c_own', 'project');
    expect(at({ kind: 'component', id: 'c_theme' }, 'd_root')).toBeNull();
    expect(at({ kind: 'component', id: 'c_own' }, 'd_root')).toEqual({
      owner: { kind: 'component', id: 'c_own' },
      instancePath: [],
      nodeId: 'd_root'
    });
  });
});
