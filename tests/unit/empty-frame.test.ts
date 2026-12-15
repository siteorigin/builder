/**
 * Taking a picture out of a section whose design always shows one (#6359): the image card says the page is left with an
 * empty frame, for the fields Project health warns about and no others.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { ImageValue, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import { P } from '@catalogue/dsl';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EMPTY_FRAME_NOTE, leavesEmptyFrame, placedImageField } from '../../src/renderer/src/lib/empty-frame';
import { projectDesign, type DesignSpec } from './fixtures/packs';
import { GALLERY, SPLIT_HERO, TEAM } from './fixtures/image-drop-designs';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const PICTURE = { assetId: 'img_studio', alt: 'A studio' };

/** A blank site with `spec` (or a theme's section) placed on its home page as n_at. */
function placed(spec: DesignSpec | string) {
  const s = createStarterState('blank', 'Studio', true);
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  s.assets.assets.img_studio = {
    id: 'img_studio',
    name: 'Studio',
    file: 'static/assets/img_studio.png',
    mime: 'image/png',
    bytes: 1000,
    width: 1200,
    height: 800,
    hash: 'img_studio',
    kind: 'image',
    createdAt: '2026-11-24T09:00:00.000Z'
  };
  const what = typeof spec === 'string' ? { componentId: spec } : { definitionId: projectDesign(s, spec).id };
  const state = run(s, { type: 'node.insert', newNodeId: 'n_at', owner, parentId: null, ...what });
  return { state, owner, node: state.pages[owner.id].nodes.n_at as InstanceNode };
}

describe('the field an image editor’s place names', () => {
  const owner: OwnerRef = { kind: 'page', id: 'pg_home' };
  it('is a property, a field of one, or an item’s, of that placement alone', () => {
    const at = (key: string) => placedImageField(key, owner, 'n_at');
    expect(at('page:pg_home:n_at|prop:image')).toEqual({ prop: 'image' });
    expect(at('page:pg_home:n_at|prop:card|field:picture')).toEqual({ prop: 'card', field: 'picture' });
    expect(at('page:pg_home:n_at|prop:people|item:i_1:portrait')).toEqual({ prop: 'people', itemId: 'i_1', field: 'portrait' });
    expect(at('page:pg_home:n_at|prop:people|item:i:a|b:portrait')).toEqual({ prop: 'people', itemId: 'i:a|b', field: 'portrait' });
    for (const other of ['', 'page:pg_home:n_at:image', 'page:pg_home:n_other|prop:image', 'component:c_1:n_at|prop:image'])
      expect(at(other), other).toBeNull();
  });
});

describe('whether a section keeps the frame of a picture taken out of it', () => {
  it('is yes where its design always shows the image, whatever it holds now', () => {
    for (const hero of ['hero.split', SPLIT_HERO]) {
      const { state, owner } = placed(hero);
      expect(leavesEmptyFrame(state, owner, 'n_at', { prop: 'image' })).toBe(true);
      for (const value of [PICTURE, { ...PICTURE, decorative: true }]) {
        const filled = run(state, { type: 'instance.setProp', owner, nodeId: 'n_at', prop: 'image', value });
        expect(leavesEmptyFrame(filled, owner, 'n_at', { prop: 'image' })).toBe(true);
      }
    }
  });

  it('is no where the design leaves the image out, or the field is no image of a placement', () => {
    const feature = placed('block.feature');
    expect(leavesEmptyFrame(feature.state, feature.owner, 'n_at', { prop: 'image' })).toBe(false);
    const team = placed(TEAM);
    const [person] = team.node.props.people as ListItem[];
    expect(leavesEmptyFrame(team.state, team.owner, 'n_at', { prop: 'people', itemId: person.id, field: 'portrait' })).toBe(false);
    const hero = placed(SPLIT_HERO);
    expect(leavesEmptyFrame(hero.state, hero.owner, 'n_gone', { prop: 'image' })).toBe(false);
    expect(leavesEmptyFrame(hero.state, hero.owner, 'n_at', { prop: 'heading' })).toBe(false);
  });

  it('is no while the section is hidden at every size', () => {
    const { state, owner } = placed('hero.split');
    const hidden = run(state, { type: 'node.setStyle', owner, nodeId: 'n_at', scope: 'base', property: 'hidden', value: true });
    expect(leavesEmptyFrame(hidden, owner, 'n_at', { prop: 'image' })).toBe(false);
  });

  it('is never said of a picture only the component’s code decides to show', () => {
    const { state, owner, node } = placed('block.feature');
    const withMarkup = (markup: string) => {
      const t = structuredClone(state);
      t.components[node.definitionId].source =
        `<script>\n  import SoImage from '../runtime/Image.svelte';\n  let { image, showPhoto } = $props();\n</script>\n${markup}`;
      return leavesEmptyFrame(t, owner, 'n_at', { prop: 'image' });
    };
    expect(withMarkup('<SoImage {image} />')).toBe(true);
    expect(withMarkup('{#if showPhoto}<p>Photo</p>{/if}<SoImage {image} />')).toBe(true);
    expect(withMarkup('{#if showPhoto}<SoImage {image} />{/if}')).toBe(false);
    expect(withMarkup('{#if showPhoto}<p>Photo</p>{:else}<SoImage {image} />{/if}')).toBe(false);
  });

  it('is told for a theme gallery’s picture, whose list is only asked whether it has any', () => {
    const { state, owner } = placed('media.gallery');
    const t = run(state, { type: 'instance.setProp', owner, nodeId: 'n_at', prop: 'images', value: [{ id: 'i_one', image: PICTURE }] });
    const at = { prop: 'images', itemId: 'i_one', field: 'image' };
    expect(leavesEmptyFrame(t, owner, 'n_at', at)).toBe(true);
    // Any other question of the list, or a loop over another one, is the code's own to answer.
    const { definitionId } = t.pages[owner.id].nodes.n_at as InstanceNode;
    const source = t.components[definitionId].source!;
    for (const [was, now] of [
      ['{#if has(images)}', '{#if images.length > 1}'],
      ['{#each images as', '{#each shown as'],
      // The each's own fallback, a `has` of the component's own, a list its script makes, and a quoted tag.
      ['<SoImage', '{:else}<SoImage'],
      ['import { has,', 'import { has as any,'],
      ['</script>', 'const images = [];</script>'],
      ['<SoImage', '{"{/if}"}<SoImage']
    ]) {
      expect(source).toContain(was);
      t.components[definitionId].source = source.replace(was, now);
      expect(leavesEmptyFrame(t, owner, 'n_at', at), now).toBe(false);
    }
  });

  it('is told in a collection’s layout', () => {
    const s = run(
      createStarterState('blank', 'Studio', true),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' }
    );
    for (const kind of ['template', 'archive'] as const) {
      const owner: OwnerRef = { kind, id: 'posts' };
      const t = run(s, { type: 'node.insert', newNodeId: 'n_at', owner, parentId: null, componentId: 'hero.split' });
      expect(leavesEmptyFrame(t, owner, 'n_at', { prop: 'image' }), kind).toBe(true);
    }
  });

  it('is told for one item of a list, beside others that are empty', () => {
    const { state, owner } = placed(GALLERY);
    const images = [
      { id: 'i_one', image: PICTURE, caption: 'One' },
      { id: 'i_two', image: { assetId: null, alt: '' }, caption: 'Two' }
    ];
    const t = run(state, { type: 'instance.setProp', owner, nodeId: 'n_at', prop: 'images', value: images });
    expect(leavesEmptyFrame(t, owner, 'n_at', { prop: 'images', itemId: 'i_one', field: 'image' })).toBe(true);
    expect(leavesEmptyFrame(t, owner, 'n_at', { prop: 'images', itemId: 'i_none', field: 'image' })).toBe(false);
  });

  it('is told for a picture that is one field of a property', () => {
    const CARD: DesignSpec = {
      ...SPLIT_HERO,
      componentId: 'project.card',
      name: 'Card',
      properties: { card: P.object('Card', { picture: P.image('Picture'), title: P.str('Title', 'A card') }) },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) => b.el('root', 'section', { name: 'Section' }, [b.image('media', { $prop: 'card', field: 'picture' }, { name: 'Image' })])
    };
    const { state, owner } = placed(CARD);
    expect(leavesEmptyFrame(state, owner, 'n_at', { prop: 'card', field: 'picture' })).toBe(true);
    expect(leavesEmptyFrame(state, owner, 'n_at', { prop: 'card', field: 'title' })).toBe(false);
  });
});

describe('the image card', () => {
  type Any = (props: Record<string, unknown>) => null;
  let editor: Any;
  let home: Any;
  let place: import('react').Context<unknown>;
  beforeAll(async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal('window', {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
      builder: { platform: 'test' }
    });
    const load = (path: string) => import(/* @vite-ignore */ path);
    editor = (await load('../../src/renderer/src/panels/PropEditors')).ImageEditor;
    home = (await load('../../src/renderer/src/components/ui')).FieldHome;
    place = (await load('../../src/renderer/src/components/AltWriter')).ImagePlaceContext;
  });

  const card = (component: string, value: ImageValue) => {
    const { state, owner } = placed(component);
    const t = run(state, { type: 'instance.setProp', owner, nodeId: 'n_at', prop: 'image', value });
    return renderToStaticMarkup(
      createElement(
        place.Provider,
        { value: { at: { owner, nodeId: 'n_at' }, request: () => null } },
        createElement(
          home,
          { root: `page:${owner.id}:n_at` },
          createElement(home, { part: 'prop:image' }, createElement(editor, { value, state: t, title: 'Image', onChange: () => undefined }))
        )
      )
    );
  };

  it('says visitors see an empty frame while the picture is missing, read with its Choose button', () => {
    const empty = card('hero.split', { assetId: null, alt: '' });
    const id = /<div class="field-hint" id="([^"]+)">([^<]*)</.exec(empty);
    expect(id?.[2]).toBe(EMPTY_FRAME_NOTE);
    const choose = /<button[^>]*aria-describedby="([^"]+)"[^>]*aria-haspopup="dialog"/.exec(empty);
    expect(choose?.[1].split(' ')).toContain(id![1]);
  });

  it('says nothing once a picture is chosen, or where the section drops the image', () => {
    expect(card('hero.split', PICTURE)).not.toContain(EMPTY_FRAME_NOTE);
    expect(card('block.feature', { assetId: null, alt: '' })).not.toContain(EMPTY_FRAME_NOTE);
  });
});
