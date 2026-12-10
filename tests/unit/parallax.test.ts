/**
 * Parallax (#3494): an image cropped to a frame, or a box's background image that fills it, drifts gently inside its
 * frame as the page scrolls, in CSS alone. Checks the style itself (its presets, where it is offered and refused),
 * what the stylesheet writes for it (its frame's variables, its gating on scroll-driven animations and reduced motion,
 * a background's moving layer standing in for the box's own picture), the markup that frames it, and that a page asking
 * for plain HTML stays plain. tests/unit/parallax-browser.test.ts checks where the picture is as a page scrolls.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { AssetRecord, ComponentDefinition, ElementNode, ImageNode, InstanceNode, ProjectState, TextNode } from '@shared/types';
import {
  RADIUS_CORNERS,
  PARALLAX_PRESETS,
  partStyleControls,
  stateStyleError,
  styleSetFor,
  styleToCss,
  validateStyleValue
} from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { prop } from '@catalogue/dsl';
import { applyOperations } from '@pipeline/apply';
import { generateProject, generateSiteCss, pageFile } from '@generator/index';
import { nodeClass, pageNodeClass } from '@shared/component-names';
import { defFile } from '@shared/component-paths';
import { PARALLAX_CSS, setsParallax, whereMoving } from '@generator/parallax';
import { GenerationCache } from '@generator/cache';
import { staticPageIds } from '@generator/static-pages';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { stylePreview } from '../../src/renderer/src/lib/style-preview';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const HERO: AssetRecord = {
  id: 'a_hero',
  name: 'Harbour at dusk',
  file: 'static/assets/harbour-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 900000,
  width: 2400,
  height: 1600,
  hash: 'h-hero',
  kind: 'image',
  variants: [{ width: 960, file: 'static/assets/harbour-1a2b3c4d-960w.jpg' }],
  createdAt: '2026-01-01T00:00:00.000Z'
};

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

function apply(s: ProjectState, ops: unknown[]): ProjectState {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]).state;
}
const style = (s: ProjectState, nodeId: string, property: string, value: unknown, scope = 'base') =>
  apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId, scope, property, value }]);

/** A home page with a band (`n_band`, a heading in it), a picture (`n_pic`) cropped to 16:9, and a box. */
function studio(): ProjectState {
  const s = createStarterState('business', 'Harbour Studio', false);
  s.assets.assets = { ...s.assets.assets, a_hero: structuredClone(HERO) };
  const page = home(s);
  page.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Sail with us' } as TextNode;
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'section', children: ['n_title'] } as ElementNode;
  page.nodes.n_pic = {
    id: 'n_pic',
    kind: 'image',
    image: { assetId: 'a_hero', alt: 'The harbour' },
    styles: { base: { aspectRatio: '16/9', objectFit: 'cover' } }
  } as ImageNode;
  page.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band', 'n_pic', 'n_box');
  return s;
}

/** The text of the block that opens with `head`, to its matching close. */
function block(css: string, head: string): string {
  const at = css.indexOf(head);
  expect(at, `no block opens with ${head}`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(at, i + 1);
  }
  throw new Error(`unclosed block ${head}`);
}

describe('the parallax style', () => {
  it('takes None, Subtle or Standard, each a shift and a scale whose extra covers the shift', () => {
    for (const v of ['none', 'subtle', 'standard']) expect(validateStyleValue('parallax', v)).toBeNull();
    expect(validateStyleValue('parallax', 'strong')).toMatch(/Parallax must be one of: none, subtle, standard/);
    expect(styleToCss('parallax', 'subtle')).toEqual(['--so-px-shift: 3%', '--so-px-scale: 1.08']);
    expect(styleToCss('parallax', 'standard')).toEqual(['--so-px-shift: 6%', '--so-px-scale: 1.14']);
    expect(styleToCss('parallax', 'none')).toEqual(['--so-px-shift: 0%', '--so-px-scale: 1']);
    expect(styleToCss('parallax', 'wild')).toEqual([]);
    // Drawn larger by more than twice the shift, so the frame never shows the picture's edge at either end.
    for (const p of Object.values(PARALLAX_PRESETS)) expect((p.scale - 1) / 2).toBeGreaterThanOrEqual(parseFloat(p.shift) / 100);
  });

  it('is offered on images and boxes, never on text, links or icons, nor in any interactive state', () => {
    expect(styleSetFor({ kind: 'image' })).toContain('parallax');
    expect(styleSetFor({ kind: 'element' })).toContain('parallax');
    for (const kind of ['text', 'link', 'icon']) expect(styleSetFor({ kind })).not.toContain('parallax');
    for (const state of ['hover', 'focus', 'active', 'selected', 'groupHover', 'groupFocus'] as const)
      expect(stateStyleError('parallax', state)).toMatch(/Parallax cannot change/);
    const s = studio();
    expect(() =>
      apply(s, [
        { type: 'node.setStyle', owner: owner(s), nodeId: 'n_pic', scope: 'base', state: 'hover', property: 'parallax', value: 'subtle' }
      ])
    ).toThrow(/Parallax cannot change/);
  });

  it('is offered on a design’s cropped image part and picture-backed box, and never on a release written in code', () => {
    const s = studio();
    const def = projectDesign(s, {
      componentId: 'project.photo',
      name: 'Photo',
      properties: { photo: { type: 'image', label: 'Photo', default: { assetId: 'a_hero', alt: '' } } },
      parts: {
        root: { nodeId: 'root', label: 'Box', styleControls: ['paddingBlock', 'background'] },
        photo: { nodeId: 'photo', label: 'Photo', styleControls: ['aspectRatio', 'radius'] },
        thumb: { nodeId: 'thumb', label: 'Thumb', styleControls: ['radius'] }
      },
      build: (b) =>
        b.el('root', 'div', { name: 'Box' }, [
          b.image('photo', prop('photo'), { name: 'Photo' }),
          b.image('thumb', prop('photo'), { name: 'Thumb' })
        ])
    });
    expect(partStyleControls(def, 'photo')).toEqual(['aspectRatio', 'objectPosition', 'parallax', 'radius', ...RADIUS_CORNERS, 'clipPath']);
    expect(partStyleControls(def, 'root')).toEqual([
      'paddingBlock',
      'background',
      'backgroundImage',
      'parallax',
      'backgroundClip',
      'clipPath'
    ]);
    // An image its design does not let authors crop is not offered it.
    expect(partStyleControls(def, 'thumb')).toEqual(['radius', ...RADIUS_CORNERS, 'clipPath']);
    const release = {
      kind: 'code',
      owner: 'theme',
      componentId: 'hero.centered',
      parts: {
        root: { nodeId: 'root', label: 'Hero', styleControls: ['paddingBlock', 'background'] },
        media: { nodeId: 'media', label: 'Media', styleControls: ['aspectRatio'] }
      }
    } as unknown as ComponentDefinition;
    expect(partStyleControls(release, 'root')).not.toContain('parallax');
    expect(partStyleControls(release, 'media')).not.toContain('parallax');
  });

  it('is set by the same operation as every style, and cleared by null', () => {
    let s = style(studio(), 'n_pic', 'parallax', 'subtle');
    s = style(s, 'n_pic', 'parallax', 'none', 'phone');
    expect(home(s).nodes.n_pic.styles).toEqual({
      base: { aspectRatio: '16/9', objectFit: 'cover', parallax: 'subtle' },
      phone: { parallax: 'none' }
    });
    expect(setsParallax(home(s).nodes.n_pic.styles)).toBe(true);
    expect(setsParallax({ base: { parallax: 'none' } })).toBe(false);
    s = style(s, 'n_pic', 'parallax', null);
    expect(home(s).nodes.n_pic.styles?.base).toEqual({ aspectRatio: '16/9', objectFit: 'cover' });
  });
});

describe('the stylesheet', () => {
  const band = `.${pageNodeClass('n_band')}`;
  const pic = `.${pageNodeClass('n_pic')}`;

  it('adds nothing to a site without parallax, and leaves its pictures painted as before', () => {
    const s = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    const css = generateSiteCss(s);
    expect(css).not.toContain('so-parallax');
    expect(css).not.toContain('--so-px');
    expect(css).toContain(`${band} {\n\t--so-bg-image: url("/assets/harbour-1a2b3c4d.jpg");`);
  });

  it('gives each framed node its preset, and the site the rules once, every motion behind scroll timelines and a screen without reduced motion', () => {
    let s = style(studio(), 'n_pic', 'parallax', 'standard');
    s = style(s, 'n_pic', 'parallax', 'subtle', 'phone');
    const css = generateSiteCss(s);
    expect(css).toContain(`${pic} {\n\taspect-ratio: 16/9;\n\tobject-fit: cover;\n\t--so-px-shift: 6%;\n\t--so-px-scale: 1.14;\n}`);
    expect(block(css, '@media (max-width: 767.98px)')).toContain(`${pic} {\n\t\t--so-px-shift: 3%;\n\t\t--so-px-scale: 1.08;\n\t}`);
    expect(css.split(PARALLAX_CSS).length).toBe(2);
    // Transforms only, from above the frame's middle to below it, as the frame crosses the screen.
    expect(block(PARALLAX_CSS, '@keyframes so-parallax')).toBe(
      '@keyframes so-parallax {\n\tfrom { transform: translateY(calc(-1 * var(--so-px-shift, 0%))) scale(var(--so-px-scale, 1)); }\n\tto { transform: translateY(var(--so-px-shift, 0%)) scale(var(--so-px-scale, 1)); }\n}'
    );
    // Everything that moves, names a timeline, shows the layer or hides the box's own picture is inside both gates.
    const gated = block(PARALLAX_CSS, '@supports (animation-timeline: view())');
    const motion = block(gated, '@media screen and (prefers-reduced-motion: no-preference)');
    const outside = PARALLAX_CSS.replace(gated, '');
    for (const decl of [
      'animation:',
      'animation-timeline:',
      'view-timeline:',
      '--so-px-hide: none',
      'position: relative',
      'display: block;\n\t\t\tposition: absolute'
    ])
      expect(motion, decl).toContain(decl);
    for (const decl of ['animation:', 'animation-timeline', 'animation-range', 'view-timeline', '--so-px-hide: none', '\tposition:'])
      expect(outside, decl).not.toContain(decl);
    // Outside the gates the layer is not drawn, and an image's frame clips a still picture at its own size.
    expect(outside).toContain('.so-px-layer {\n\tdisplay: none;\n}');
    // The frame's layout is SoImage's own (shared with an image that settles in): only a parallax frame's picture moves.
    expect(PARALLAX_CSS).not.toContain('.so-img-frame');
    expect(motion).toContain('.so-px-frame > picture > img, .so-px-layer::before {\n\t\t\tanimation: so-parallax linear both;');
    // The timeline is the frame's and the box's own, never the layer's, which a box set to Overflow Hidden would scroll.
    expect(block(motion, '.so-px-frame, .so-px {')).toContain('view-timeline: --so-px block;');
    expect(PARALLAX_CSS.match(/view-timeline:/g)).toHaveLength(1);
    expect(outside).toContain(':where(.so-px-frame, .so-px) {\n\t--so-px-shift: 0%;\n\t--so-px-scale: 1;\n}');
    expect(outside).toContain("@property --so-px-hide {\n\tsyntax: '*';\n\tinherits: false;\n}");
  });

  it('keeps an image’s Auto width its picture’s own on its frame', () => {
    let s = style(studio(), 'n_pic', 'parallax', 'subtle');
    s = style(s, 'n_pic', 'width', 'auto');
    expect(generateSiteCss(s)).toMatch(/\.so-n-n_pic \{[^}]*\n\twidth: fit-content;\n\}/);
    // Without parallax the image is no frame, and Auto is the browser's own.
    expect(generateSiteCss(style(studio(), 'n_pic', 'width', 'auto'))).toMatch(/\.so-n-n_pic \{[^}]*\n\twidth: auto;\n\}/);
  });

  it('moves a filling background in a layer of its own under a still scrim, and has the box paint it only where the layer is not drawn', () => {
    let s = style(studio(), 'n_band', 'backgroundImage', {
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.55)' },
        { type: 'image', assetId: 'a_hero', position: '50% 30%' }
      ]
    });
    s = style(s, 'n_band', 'parallax', 'subtle');
    const css = generateSiteCss(s);
    expect(css).toContain(
      `${band} {\n\t--so-bg-paint-0: linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.55));\n\t--so-bg-image: var(--so-px-hide, var(--so-bg-paint-0), url("/assets/harbour-1a2b3c4d.jpg"));\n\t--so-px-image: url("/assets/harbour-1a2b3c4d.jpg");\n\t--so-px-position: 50% 30%;\n\t--so-px-scrim: var(--so-bg-paint-0);\n\t--so-bg-size: 100% 100%, cover;`
    );
    // A phone's copy of the picture reaches the layer too.
    expect(block(css, '@media (max-width: 767.98px)')).toContain(
      `\t\t--so-px-image: image-set(url("/assets/harbour-1a2b3c4d-960w.jpg") 1.25x, url("/assets/harbour-1a2b3c4d.jpg") 3.125x);\n\t\t--so-px-position: 50% 30%;`
    );
    expect(css).toMatch(/\.so-n-n_band \{[^}]*\n\t--so-px-shift: 3%;\n\t--so-px-scale: 1\.08;/);
    // The layer paints the picture alone and the scrim over it, each only from what a filling picture gives it.
    const motion = block(PARALLAX_CSS, '@supports (animation-timeline: view())');
    expect(motion).toContain('background: var(--so-px-off, var(--so-px-image, none)) var(--so-px-position, 50% 50%) / cover no-repeat;');
    expect(motion).toContain('background: var(--so-px-off, var(--so-px-scrim, none)) no-repeat;');
    expect(PARALLAX_CSS).toContain(':where(.so-px) {\n\t--so-px-image: none;\n\t--so-px-scrim: none;\n\t--so-px-off: initial;\n}');
  });

  it('leaves a tile or a whole picture to the box, still, with its scrim painted once', () => {
    let s = style(studio(), 'n_band', 'backgroundImage', {
      layers: [
        { type: 'color', color: '#0008' },
        { type: 'image', assetId: 'a_hero', size: 'tile' }
      ]
    });
    s = style(s, 'n_band', 'parallax', 'standard');
    const css = generateSiteCss(s);
    expect(css).toContain(
      `${band} {\n\t--so-bg-paint-0: linear-gradient(#0008, #0008);\n\t--so-bg-image: var(--so-bg-paint-0), url("/assets/harbour-1a2b3c4d.jpg");\n\t--so-px-image: none;\n\t--so-px-scrim: none;`
    );
    expect(css).not.toContain('var(--so-px-hide');
    // A filling picture for every size and a tile on phones: the phone rule takes the layer's picture and scrim away again.
    let mixed = style(studio(), 'n_band', 'backgroundImage', {
      layers: [
        { type: 'color', color: '#0008' },
        { type: 'image', assetId: 'a_hero' }
      ]
    });
    mixed = style(
      mixed,
      'n_band',
      'backgroundImage',
      {
        layers: [
          { type: 'color', color: '#0008' },
          { type: 'image', assetId: 'a_hero', size: 'tile' }
        ]
      },
      'phone'
    );
    mixed = style(mixed, 'n_band', 'parallax', 'subtle');
    const phone = block(generateSiteCss(mixed), '@media (max-width: 767.98px)');
    expect(phone).toContain(
      `--so-bg-image: var(--so-bg-paint-0), url("/assets/harbour-1a2b3c4d.jpg");\n\t\t--so-px-image: none;\n\t\t--so-px-scrim: none;`
    );
    // A whole picture (Fit) is left to the box as a tile is.
    let whole = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero', size: 'contain' }] });
    whole = style(whole, 'n_band', 'parallax', 'standard');
    const wholeCss = generateSiteCss(whole);
    expect(wholeCss).not.toContain('var(--so-px-hide');
    expect(wholeCss).toMatch(/\.so-n-n_band \{[^}]*\n\t--so-px-image: none;\n\t--so-px-scrim: none;/);
  });

  it('positions a moving box set to Normal only where its picture moves, so the layer stays inside it, and leaves its offsets to a later size', () => {
    let s = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    s = style(s, 'n_band', 'parallax', 'subtle');
    s = style(s, 'n_band', 'position', 'static');
    s = style(s, 'n_band', 'top', '0');
    s = style(s, 'n_band', 'position', 'sticky', 'desktop');
    const css = generateSiteCss(s);
    // Normal, as the author set it, in print, for reduced motion and in an older browser.
    expect(css).toMatch(/\.so-n-n_band \{[^}]*\n\tposition: static;/);
    // Positioned where the picture moves, right after the rule that sets Normal, so it wins there and nowhere else.
    const moving = whereMoving(`${band} {\n\tposition: relative;\n}`);
    expect(moving).toBe(
      `@supports (animation-timeline: view()) {\n\t@media screen and (prefers-reduced-motion: no-preference) {\n\t\t${band} {\n\t\t\tposition: relative;\n\t\t}\n\t}\n}`
    );
    expect(css).toContain(moving);
    expect(css.indexOf(moving)).toBeGreaterThan(css.search(/\.so-n-n_band \{[^}]*position: static;/));
    // The base offset still reaches the desktop's Sticky: nothing where the picture moves takes it away.
    expect(css).not.toMatch(/inset: auto|z-index: auto/);
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\n(?:\t[^\n]*\n)*?\t\.so-n-n_band \{\n\t\tposition: sticky;\n\t\}/);
    // A box without parallax keeps Normal everywhere.
    expect(generateSiteCss(style(studio(), 'n_box', 'position', 'static'))).not.toContain('inset: auto');
    // Normal at every size, an offset kept from another position stays idle where the picture moves too.
    let normal = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    normal = style(normal, 'n_band', 'parallax', 'subtle');
    normal = style(normal, 'n_band', 'position', 'static');
    normal = style(normal, 'n_band', 'top', '24px');
    expect(generateSiteCss(normal)).toContain(whereMoving(`${band} {\n\tposition: relative;\n\tinset: auto;\n}`));
  });

  it('shows an offset dragged on a moving box at once, unless the box is set to Normal, where it waits for its save (#5204)', () => {
    let s = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    s = style(s, 'n_band', 'parallax', 'subtle');
    const offset = (st: ProjectState) =>
      stylePreview({ state: st, owner: owner(st), nodeId: 'n_band', scope: 'base', property: 'top', value: '24px', size: 'desktop' });
    expect(offset(style(s, 'n_band', 'position', 'relative'))).not.toBeNull();
    // Where the picture moves, the stylesheet sets a Normal box's offsets to auto: a shown offset would cover that.
    const normal = style(s, 'n_band', 'position', 'static');
    expect(generateSiteCss(style(normal, 'n_band', 'top', '24px'))).toContain(
      whereMoving(`${band} {\n\tposition: relative;\n\tinset: auto;\n}`)
    );
    expect(offset(normal)).toBeNull();
    // Normal at a size the canvas does not show is not in the way.
    expect(offset(style(style(s, 'n_band', 'position', 'relative'), 'n_band', 'position', 'static', 'phone'))).not.toBeNull();
  });

  it('leaves the files of a site with parallax as they were when an edit frames nothing new', () => {
    const cache = new GenerationCache();
    let s = style(studio(), 'n_pic', 'parallax', 'standard');
    s = apply(s, [{ type: 'page.create', pageId: 'pg_notes', title: 'Notes', route: '/notes/' }]);
    s.pages.pg_notes.nodes.n_note = { id: 'n_note', kind: 'element', tag: 'div', children: [] } as ElementNode;
    s.pages.pg_notes.rootIds.push('n_note');
    generateProject(s, {}, cache);
    const homeFile = pageFile(home(s));
    // Another page's box takes a height: only what shows that box is made again, never the home page with the picture.
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: { kind: 'page', id: 'pg_notes' },
        nodeId: 'n_note',
        scope: 'base',
        property: 'minHeight',
        value: '300px'
      }
    ]);
    const files = generateProject(s, {}, cache);
    expect(files).toEqual(generateProject(s));
    expect(cache.made.length).toBeGreaterThan(0);
    expect(cache.made.filter((k) => k.includes(homeFile) || k.includes(s.site.homePageId))).toEqual([]);
    expect(files.get(homeFile)).toContain('frame');
  });
});

describe('the markup', () => {
  it('frames an image with parallax, which takes its classes and attributes, and leaves every other image bare', () => {
    const s = style(studio(), 'n_pic', 'parallax', 'subtle');
    const files = generateProject(s);
    const own = files.get(pageFile(home(s)))!;
    expect(own).toMatch(/<SoImage image=\{\{.*\}\} frame class=\{\["so-n-n_pic"\]\} \/>/);
    const runtime = [...files].find(([k]) => k.endsWith('/runtime/Image.svelte'))![1];
    // SoImage's frame, the one an image that settles in takes, marked as moving.
    expect(runtime).toContain(`const framed = $derived(frame && !!image?.src);`);
    expect(runtime).toContain(`<span class={['so-img', 'so-img-frame', frame && 'so-px-frame', className]} {...frameAttrs}>`);
    const plain = generateProject(studio());
    expect(plain.get(pageFile(home(studio())))!).not.toContain(' frame ');
    // A site without parallax (or entrances) keeps the plain helper.
    expect([...plain].find(([k]) => k.endsWith('/runtime/Image.svelte'))![1]).not.toContain('frame');
  });

  it('frames an image that both reveals and drifts once, giving its entrance to the frame', () => {
    let s = style(studio(), 'n_pic', 'parallax', 'subtle');
    s = apply(s, [{ type: 'node.setContent', owner: owner(s), nodeId: 'n_pic', field: 'appear', value: 'reveal-left' }]);
    const files = generateProject(s);
    const tag = /<SoImage [^\n]*\/>/.exec(files.get(pageFile(home(s)))!)![0];
    expect(tag).toContain(' frame ');
    expect(tag).toContain('data-appear="reveal-left"');
    const runtime = [...files].find(([k]) => k.endsWith('/runtime/Image.svelte'))![1];
    // One frame for both: the entrance goes on it, so the picture drifts all the while and never jumps.
    expect(runtime).toContain('const framed = $derived((entering || frame) && !!image?.src);');
    expect(runtime).toContain(
      `<span class={['so-img', 'so-img-frame', frame && 'so-px-frame', className]} {...frameAttrs} {...(frame ? entrance : {})}>`
    );
    expect(runtime).toContain('{...(frame ? {} : entrance)}');
    // The picture that drifts is the <img> inside the reveal's <picture>.
    expect(generateSiteCss(s)).toContain('.so-px-frame > picture > img, .so-px-layer::before {');
  });

  it('gives a box with parallax its layer, first, and its class', () => {
    let s = style(studio(), 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    s = style(s, 'n_band', 'parallax', 'subtle');
    const own = generateProject(s).get(pageFile(home(s)))!;
    expect(own).toMatch(
      /<section class=\{\["so-n-n_band", "so-px"\]\}[^>]*>\n\t*<span class="so-px-layer" aria-hidden="true"><\/span>\n\t*<h2/
    );
    // None everywhere frames nothing.
    const off = style(s, 'n_band', 'parallax', 'none');
    expect(generateProject(off).get(pageFile(home(off)))).not.toContain('so-px');
  });

  it('frames a design’s image wherever any placement gives it parallax, in the design’s own file', () => {
    let s = studio();
    const def = projectDesign(s, {
      componentId: 'project.photo',
      name: 'Photo',
      properties: { photo: { type: 'image', label: 'Photo', default: { assetId: 'a_hero', alt: '' } } },
      parts: {
        root: { nodeId: 'root', label: 'Box', styleControls: ['background'] },
        photo: { nodeId: 'photo', label: 'Photo', styleControls: ['aspectRatio'] }
      },
      build: (b) => b.el('root', 'div', { name: 'Box' }, [b.image('photo', prop('photo'), { name: 'Photo' })])
    });
    s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, definitionId: def.id }]);
    expect(generateProject(s).get(defFile(def))).not.toContain(' frame ');
    const inst = Object.values(home(s).nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === def.id)!;
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: inst.id,
        partId: 'photo',
        scope: 'desktop',
        property: 'parallax',
        value: 'standard'
      }
    ]);
    const files = generateProject(s);
    expect(files.get(defFile(def))).toMatch(/<SoImage image=\{[^\n]*\} frame class=/);
    expect(generateSiteCss(s)).toContain(PARALLAX_CSS);
    // Hidden in the design and shown again by a placement, the frame is laid out as the flex box it is, never a block.
    const shownCss = (px: boolean) => {
      let t = structuredClone(s);
      t.components[def.id].tree!.nodes.photo.styles = { base: { hidden: true, aspectRatio: '16/9' } };
      t = apply(t, [
        { type: 'node.setStyle', owner: owner(t), nodeId: inst.id, partId: 'photo', scope: 'tablet', property: 'hidden', value: false }
      ]);
      if (!px)
        t = apply(t, [
          { type: 'node.setStyle', owner: owner(t), nodeId: inst.id, partId: 'photo', scope: 'desktop', property: 'parallax', value: null }
        ]);
      return [...generateProject(t)]
        .filter(([k]) => k.endsWith('.css'))
        .map(([, v]) => v)
        .join('\n');
    };
    const shownAgain = /\{\n\t*display: (block|flex);\n\t*\}/g;
    expect([...shownCss(false).matchAll(shownAgain)].map((m) => m[1])).toContain('block');
    expect([...shownCss(true).matchAll(shownAgain)].map((m) => m[1])).toContain('flex');
    expect([...shownCss(true).matchAll(shownAgain)].map((m) => m[1])).not.toContain('block');
    // The design's own rules write the frame's Auto width as its picture's.
    s.components[def.id].tree!.nodes.photo.styles = { base: { width: 'auto' } };
    expect(
      generateProject(s).get('src/lib/siteorigin/components.css') ??
        [...generateProject(s)].find(([k]) => k.endsWith('components.css'))?.[1]
    ).toContain(`.${nodeClass(def, 'photo')} {\n\twidth: fit-content;`);
  });
});

describe('a page served as plain HTML', () => {
  it('stays plain with a moving picture, which needs no script', () => {
    // A page of its own without the header, as a landing page is, holding the band and the picture.
    let s = studio();
    s = apply(s, [{ type: 'page.create', pageId: 'pg_harbour', title: 'Harbour', route: '/harbour/' }]);
    for (const id of ['n_title', 'n_band', 'n_pic']) {
      s.pages.pg_harbour.nodes[id] = structuredClone(home(s).nodes[id]);
      delete home(s).nodes[id];
    }
    home(s).rootIds = home(s).rootIds.filter((id) => id !== 'n_band' && id !== 'n_pic');
    s.pages.pg_harbour.rootIds.push('n_band', 'n_pic');
    s = apply(s, [{ type: 'page.update', pageId: 'pg_harbour', showHeader: false, preferStaticHtml: true }]);
    const on = (s: ProjectState, nodeId: string, property: string, value: unknown) =>
      apply(s, [{ type: 'node.setStyle', owner: { kind: 'page', id: 'pg_harbour' }, nodeId, scope: 'base', property, value }]);
    expect(staticPageIds(s)).toEqual(['pg_harbour']);
    s = on(s, 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_hero' }] });
    s = on(s, 'n_band', 'parallax', 'subtle');
    s = on(s, 'n_pic', 'parallax', 'standard');
    expect(staticPageIds(s)).toEqual(['pg_harbour']);
    const own = generateProject(s).get(pageFile(s.pages.pg_harbour))!;
    expect(own).toContain('so-px-layer');
    expect(own).toMatch(/ frame class=/);
  });
});
