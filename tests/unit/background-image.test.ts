/**
 * Background images (#354), as background layers (#4602): a library image behind a container's or a section part's
 * content, with how it fills the box and its focus, under a colour or gradient layer that keeps text readable (once a
 * scrim). It is stored as a structured style value naming the asset, checked at the edit boundary and on load,
 * counted, replaced and refused removal like any image use, and written only by the generator, from the library's own
 * record of the file, so no style text can fetch an address.
 */
import { describe, expect, it } from 'vitest';
import { calibratedMs } from './helpers/calibrated-ms';
import { compile } from 'svelte/compiler';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { AssetRecord, ComponentDefinition, ElementNode, ElementRef, InstanceNode, ProjectState, TextNode } from '@shared/types';
import {
  canonicalStyleValue,
  flattenStates,
  partStyleControls,
  placementStyleControls,
  styleSetFor,
  styleToCss,
  validateStyleValue
} from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
import { FOUNDATION_AUTHOR, projectDesign } from './fixtures/packs';
import { prop } from '@catalogue/dsl';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { EngineError, codeTakesOverrides } from '@engine/tree';
import { imageUses } from '@engine/image-uses';
import { validateState } from '@pipeline/validate';
import { isSampleFinding } from '@pipeline/sample-content';
import { generateComponentsCss, generateProject, generateSiteCss } from '@generator/index';
import { nodeClass, pageNodeClass, variantClass } from '@shared/component-names';
import { defFile } from '@shared/component-paths';
import { fileVar, paintPropertiesCss, paintPropertyCss, typesCss } from '@generator/background';
import { pageNodesCss } from '@generator/style-rules';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { imageUseRows } from '../../src/renderer/src/lib/asset-uses';
import { imageInfo } from '../../src/main/project/media';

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
  variants: [
    { width: 480, file: 'static/assets/harbour-1a2b3c4d-480w.jpg' },
    { width: 960, file: 'static/assets/harbour-1a2b3c4d-960w.jpg' },
    { width: 1440, file: 'static/assets/harbour-1a2b3c4d-1440w.jpg' }
  ],
  altSuggestion: 'Boats moored in the harbour at dusk',
  createdAt: '2026-01-01T00:00:00.000Z'
};
const OTHER: AssetRecord = {
  ...HERO,
  id: 'a_other',
  name: 'Market',
  file: 'static/assets/market-5e6f7a8b.jpg',
  hash: 'h-other',
  variants: undefined,
  width: undefined,
  altSuggestion: 'The market square'
};
const FONT: AssetRecord = {
  id: 'a_font',
  name: 'Display face',
  file: 'static/assets/display-9a8b7c6d.woff2',
  mime: 'font/woff2',
  bytes: 100,
  hash: 'h-font',
  kind: 'font',
  font: { family: 'Display', weight: '400', style: 'normal' },
  createdAt: '2026-01-01T00:00:00.000Z'
};
const DOC: AssetRecord = {
  id: 'a_doc',
  name: 'Menu',
  file: 'static/assets/menu-0a1b2c3d.pdf',
  mime: 'application/pdf',
  bytes: 100,
  hash: 'h-doc',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};

/** A picture layer. */
const pic = (assetId: string, more: Record<string, unknown> = {}) => ({ type: 'image' as const, assetId, ...more });
/** A colour layer, or a gradient layer for a gradient's text: what an overlay over a picture is. */
const paint = (text: string) =>
  /^[a-z-]*gradient\(/i.test(text) ? { type: 'gradient' as const, gradient: text } : { type: 'color' as const, color: text };
/** A stack of one picture, with an overlay layer above it when one is given. */
const photo = (assetId: string, more: Record<string, unknown> = {}, overlay?: string) => ({
  layers: [...(overlay === undefined ? [] : [paint(overlay)]), pic(assetId, more)]
});

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** Applies operations the way the session does: each parsed by its schema first, then applied as one batch. */
function apply(s: ProjectState, ops: unknown[]) {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]);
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

/** A project whose home page has a hero band (`n_band`, with a heading in it) and a plain box beside it, with the library's images, a font and a document. */
function studio(): ProjectState {
  const s = createStarterState('business', 'Harbour Studio', false);
  s.assets.assets = {
    ...s.assets.assets,
    a_hero: structuredClone(HERO),
    a_other: structuredClone(OTHER),
    a_font: structuredClone(FONT),
    a_doc: structuredClone(DOC)
  };
  const page = home(s);
  page.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Sail with us' } as TextNode;
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'section', children: ['n_title'] } as ElementNode;
  page.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band', 'n_box');
  return s;
}

const setBg = (s: ProjectState, value: unknown, extra: Record<string, unknown> = {}) =>
  apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_band', scope: 'base', property: 'backgroundImage', value, ...extra }])
    .state;

/** A project design with a Tone axis, whose Dark option gives its box a photograph of its own. */
function toned(s: ProjectState): ComponentDefinition {
  const def = {
    ...FOUNDATION_AUTHOR.managed({
      componentId: 'project.banner',
      name: 'Banner',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      description: '',
      properties: { lead: { type: 'string', label: 'Lead', default: 'Lead' } },
      parts: {
        root: { nodeId: 'root', label: 'Box', styleControls: ['paddingBlock', 'background', 'color'] },
        lead: { nodeId: 'lead', label: 'Lead', styleControls: ['color', 'background'] }
      },
      variantAxes: {
        tone: {
          label: 'Tone',
          default: 'light',
          options: {
            light: { label: 'Light' },
            dark: { label: 'Dark', styles: { root: { base: { backgroundImage: photo('a_hero', {}, 'rgba(0, 0, 0, 0.6)') } } } }
          }
        }
      },
      build: (b) => b.el('root', 'div', { name: 'Box' }, [b.text('lead', 'p', prop('lead'), { name: 'Lead' })])
    }),
    owner: 'project' as const
  } as ComponentDefinition;
  s.components[def.id] = def;
  return def;
}

describe('the backgroundImage value', () => {
  it('takes a library image with an optional fill and focus, under an optional overlay layer, and nothing else', () => {
    expect(validateStyleValue('backgroundImage', photo('a_hero'))).toBeNull();
    expect(
      validateStyleValue('backgroundImage', photo('a_hero', { size: 'contain', position: '30% 70%' }, 'rgba(0, 0, 0, 0.5)'))
    ).toBeNull();
    expect(
      validateStyleValue('backgroundImage', photo('a_hero', {}, 'linear-gradient(to bottom, rgba(0, 0, 0, 0), #000000cc)'))
    ).toBeNull();
    expect(validateStyleValue('backgroundImage', photo('a_hero', { position: 'top' }))).toBeNull();
    // An address, a token, an extra key or a value outside each field's grammar is refused.
    expect(validateStyleValue('backgroundImage', 'url(/assets/harbour.jpg)' as never)).toMatch(/assetId/);
    expect(validateStyleValue('backgroundImage', { token: 'color.brand' } as never)).toMatch(/"layers"/);
    expect(validateStyleValue('backgroundImage', { ...photo('a_hero'), token: 'color.brand' } as never)).toMatch(/not "token"/);
    expect(validateStyleValue('backgroundImage', { layers: [pic('a_hero', { url: '/x.jpg' })] } as never)).toMatch(/not "url"/);
    expect(validateStyleValue('backgroundImage', photo(''))).toMatch(/assetId/);
    expect(validateStyleValue('backgroundImage', photo('a_hero', { size: 'stretch' }) as never)).toMatch(/cover/);
    expect(validateStyleValue('backgroundImage', photo('a_hero', { position: '120% 10%' }))).toMatch(/percentages/);
    // An overlay is a colour layer or one gradient's layer: it never fetches anything, stacks layers, names a variable
    // other than a site colour's (one naming the picture itself would make the browser drop the picture) or leaves a
    // colour to be read at run time. A site colour's variable, alone or mixed, follows the dark palette (#2330).
    for (const scrim of [
      'var(--so-color-brand)',
      'linear-gradient(var(--so-color-fade), #000)',
      'color-mix(in srgb, var(--so-color-background) 80%, transparent)',
      'color-mix(in oklab, #000 40%, var(--so-color-brand))',
      'color-mix(in srgb, red, blue)',
      'linear-gradient(to bottom, color-mix(in srgb, var(--so-color-background) 90%, transparent), transparent 70%)',
      'oklch(0.2 0.05 260 / 0.6)',
      'oklch(20% 0.05 260deg)',
      'oklab(0.3 -0.02 0.04 / 50%)',
      'lch(30 20 120)',
      'lab(30 10 -20 / 0.4)',
      'rgb(0 0 0 / 0.5)',
      'rgb(0% 0% 0% / 50%)',
      'hsl(210deg 40% 20%)',
      'hsl(210 40 20)',
      'hsla(210, 40%, 20%, 0.4)',
      'radial-gradient(at -10% top, #000, #fff)',
      'black',
      'linear-gradient(180deg, #000 0%, #0000 60%)',
      'linear-gradient(to top left, #000, #fff)',
      'linear-gradient(#000 -20%, #fff 120%)',
      'radial-gradient(circle at center, #0000, #000c)',
      'radial-gradient(farthest-corner circle at 30% 40%, #000, #fff)',
      // Conic and repeating gradients, as the gradient editor writes them (#4520).
      'conic-gradient(#000, #fff)',
      'conic-gradient(from 45deg at 20% 30%, #000 0deg, #0000 0.5turn, #000 100%)',
      'conic-gradient(at left top, #000, #fff)',
      'repeating-linear-gradient(45deg, #000 0%, #0000 10%)',
      'repeating-radial-gradient(circle closest-side at 50% 50%, #0008 0%, #0000 20%)',
      'repeating-conic-gradient(var(--so-color-text) 0% 25%, transparent 25% 50%)'
    ]) {
      expect(validateStyleValue('backgroundImage', photo('a_hero', {}, scrim)), scrim).toBeNull();
      // A colour layer takes no gradient, and a gradient layer no plain colour.
      const other = 'gradient' in paint(scrim) ? { type: 'color', color: scrim } : { type: 'gradient', gradient: scrim };
      expect(validateStyleValue('backgroundImage', { layers: [other, pic('a_hero')] } as never), scrim).toMatch(
        /(color|gradient) layer holds one/
      );
    }
    for (const scrim of [
      'url(/x.jpg)',
      'image-set(url(/x.jpg) 1x)',
      'linear-gradient(#000, #fff), linear-gradient(#fff, #000)',
      'linear-gradient(#000, #fff), #000',
      'linear-gradient(var(--so-bg-image), black)',
      `var(${fileVar('a_hero')})`,
      'var(--so-color-brand, #000)',
      'var(--so-space-lg)',
      'color-mix(in srgb, var(--so-bg-image), transparent)',
      'color-mix(in srgb, color-mix(in srgb, red, blue), transparent)',
      'color-mix(in oklch longer hue, red, blue)',
      'color-mix(in srgb, red 0%, blue 0%)',
      'color-mix(in srgb, red 120%, blue)',
      'color-mix(in srgb, red, blue, green)',
      'color-mix(in srgb,, red, blue)',
      'color-mix(in srgb, red,, blue)',
      'var(\u00a0--so-color-background)',
      'color-mix(in\u00a0srgb, black 100%, transparent)',
      'rgba(0,\t0, 0, 0.5)',
      'color-mix(srgb, red, blue)',
      'color-mix(in srgb, url(/x.jpg), red)',
      'oklch(0.2, 0.05, 260)',
      'oklch(0.2 0.05 calc(260deg))',
      'oklch(0.2 0.05)',
      'rgb(from red r g b)',
      '#00000',
      'linear-gradient(90deg in hsl longer hue, #f00, #00f)',
      'linear-gradient(#000 /* x */, #fff)',
      'linear-gradient(#000)',
      'linear-gradient(#000,, #fff)',
      'rgb(0, 0 0)',
      'rgb(0 0 0, 0.5)',
      'rgb(0deg 0 0)',
      'hsl(210, 40, 20)',
      'radial-gradient(at top -10%, #000, #fff)',
      'linear-gradient(to left right, #000, #fff)',
      'radial-gradient(circle ellipse, #000, #fff)',
      'conic-gradient(#000 10px, #fff)',
      'conic-gradient(from 10%, #000, #fff)',
      'conic-gradient(from 45deg at 10px 20px, #000, #fff)',
      'conic-gradient(circle, #000, #fff)',
      'repeating-conic-gradient(#000)',
      'repeating-linear-gradient(#000, #fff), #000',
      'red; color: blue'
    ])
      // Refused as a colour layer and as a gradient layer alike.
      for (const layer of [
        { type: 'color', color: scrim },
        { type: 'gradient', gradient: scrim }
      ])
        expect(validateStyleValue('backgroundImage', { layers: [layer, pic('a_hero')] } as never), `${layer.type} ${scrim}`).toMatch(
          /(color|gradient) layer holds one/
        );
    // A long malformed colour is refused at once, not after trying every way to split its digits.
    const started = performance.now();
    expect(validateStyleValue('backgroundImage', photo('a_hero', {}, `rgb(${'1'.repeat(380)})`))).toMatch(/color layer holds one/);
    expect(performance.now() - started).toBeLessThan(calibratedMs(50));
    // No other property takes one, and url() stays out of every text value.
    expect(validateStyleValue('background', photo('a_hero') as never)).not.toBeNull();
    expect(validateStyleValue('background', 'url(/x.jpg)')).not.toBeNull();
    expect(validateStyleValue('customCss', 'background-image: url(/x.jpg)')).not.toBeNull();
  });

  it('is stored without what is assumed anyway, and written by no style text', () => {
    expect(
      canonicalStyleValue({
        layers: [
          {
            type: 'image',
            assetId: 'a_hero',
            size: 'cover',
            position: 'center',
            repeat: 'no-repeat',
            attachment: 'scroll',
            origin: 'padding-box',
            clip: 'border-box'
          }
        ]
      })
    ).toEqual({ layers: [{ type: 'image', assetId: 'a_hero' }] });
    expect(
      canonicalStyleValue({
        layers: [
          { color: ' #0008 ', type: 'color' },
          { position: '30% 70%', size: 'contain', assetId: 'a_hero', type: 'image' }
        ]
      })
    ).toEqual({
      layers: [
        { type: 'color', color: '#0008' },
        { type: 'image', assetId: 'a_hero', size: 'contain', position: '30% 70%' }
      ]
    });
    // A keyword focus is stored as the point it names.
    expect(canonicalStyleValue(photo('a_hero', { position: 'top' }))).toEqual({
      layers: [{ type: 'image', assetId: 'a_hero', position: '50% 0%' }]
    });
    // Only the generator writes it, from the library.
    expect(styleToCss('backgroundImage', photo('a_hero'))).toEqual([]);
  });

  it('is offered on containers and on a design part that lets its background change', () => {
    expect(styleSetFor({ kind: 'element' })).toContain('backgroundImage');
    for (const kind of ['text', 'link', 'image', 'icon']) expect(styleSetFor({ kind })).not.toContain('backgroundImage');
    const s = studio();
    const def = toned(s);
    expect(partStyleControls(def, 'root')).toEqual([
      'paddingBlock',
      'background',
      'backgroundImage',
      'parallax',
      'backgroundClip',
      'color',
      'clipPath'
    ]);
    // A text part keeps its own list (with the clip that cuts its background to its letters, #4602), and so does a box
    // that does not let its background change.
    expect(partStyleControls(def, 'lead')).toEqual(['color', 'background', 'backgroundClip']);
    def.parts.root.styleControls = ['paddingBlock', 'color'];
    expect(partStyleControls(def, 'root')).toEqual(['paddingBlock', 'color', 'clipPath']);
  });

  it('is offered on the whole of a release section, which is code, so a photo band is made on the section itself (#1473)', () => {
    let s = studio();
    for (const componentId of ['layout.section', 'hero.centered']) {
      const r = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, componentId }]);
      s = r.state;
      const def = s.components[(home(s).nodes[r.results[0].nodeId as string] as InstanceNode).definitionId];
      expect(def.kind).toBe('code');
      const offered = placementStyleControls(def, 'root', codeTakesOverrides(def))!;
      expect(offered.slice(offered.indexOf('background'), offered.indexOf('background') + 2)).toEqual(['background', 'backgroundImage']);
      // A part inside the code may be anything, even one that lets its background change.
      const inner = { nodeId: 'inner', label: 'Inner', styleControls: ['background'] };
      expect(partStyleControls({ ...def, parts: { ...def.parts, inner } }, 'inner')).toEqual(['background']);
      // A copy in the project may have had its code rewritten, and a design's root says by its tree whether it is a box:
      // only the release's own manifest, which lists it (#3504), or the release itself, offers it.
      expect(def.parts.root.styleControls).toContain('backgroundImage');
      const unlisted = {
        ...def,
        parts: {
          ...def.parts,
          root: { ...def.parts.root, styleControls: def.parts.root.styleControls!.filter((c) => c !== 'backgroundImage') }
        }
      };
      expect(partStyleControls(unlisted, 'root')).toContain('backgroundImage');
      expect(partStyleControls({ ...unlisted, owner: 'project' }, 'root')).not.toContain('backgroundImage');
      expect(partStyleControls({ ...unlisted, kind: 'managed' }, 'root')).not.toContain('backgroundImage');
      // Another section written in code is not one of the two.
      expect(partStyleControls({ ...unlisted, componentId: 'cta.banner' }, 'root')).not.toContain('backgroundImage');
    }
  });
});

describe('a tiled background image', () => {
  const GRAIN: AssetRecord = {
    ...OTHER,
    id: 'a_grain',
    name: 'Paper grain',
    file: 'static/assets/grain-11112222.png',
    mime: 'image/png',
    hash: 'h-grain',
    width: 128,
    height: 128
  };
  const DOTS: AssetRecord = {
    ...OTHER,
    id: 'a_dots',
    name: 'Dot grid',
    file: 'static/assets/dots-33334444.svg',
    mime: 'image/svg+xml',
    hash: 'h-dots',
    width: 24,
    height: 12
  };
  const tiles = () => {
    const s = studio();
    s.assets.assets.a_grain = structuredClone(GRAIN);
    s.assets.assets.a_dots = structuredClone(DOTS);
    return s;
  };
  const band = `.${pageNodeClass('n_band')}`;
  const declared = (css: string, name: string) =>
    new RegExp(`${band.replace('.', '\\.')} \\{\\n(?:\\t[^\\n]*\\n)*?\\t${name}: ([^;]*);`).exec(css)?.[1];
  const geometry = (s: ProjectState) => {
    const css = generateSiteCss(s);
    return ['size', 'position', 'repeat'].map((n) => declared(css, `--so-bg-${n}`));
  };

  it('takes a tile width in whole pixels, kept while the picture is not tiled', () => {
    for (const tileSize of [1, 24, 4000])
      expect(validateStyleValue('backgroundImage', photo('a_hero', { size: 'tile', tileSize }))).toBeNull();
    for (const tileSize of [0, -4, 1.5, 4001, NaN, Infinity, '24px'])
      expect(validateStyleValue('backgroundImage', photo('a_hero', { size: 'tile', tileSize }) as never), String(tileSize)).toMatch(
        /tileSize/
      );
    expect(canonicalStyleValue({ layers: [{ tileSize: 24, size: 'tile', assetId: 'a_hero', type: 'image' }] })).toEqual({
      layers: [{ type: 'image', assetId: 'a_hero', size: 'tile', tileSize: 24 }]
    });
    expect(canonicalStyleValue(photo('a_hero', { size: 'cover', tileSize: 24 }))).toEqual({
      layers: [{ type: 'image', assetId: 'a_hero', tileSize: 24 }]
    });
    expect(
      validateOperation({
        type: 'node.setStyle',
        owner: owner(studio()),
        nodeId: 'n_band',
        scope: 'base',
        property: 'backgroundImage',
        value: photo('a_hero', { size: 'tile', tileSize: 24 })
      }).ok
    ).toBe(true);
    expect(() => setBg(studio(), photo('a_hero', { size: 'tile', tileSize: 0 }))).toThrow(/tileSize/);
    // A width waiting for the next tiling is held to the same rule.
    for (const size of [undefined, 'cover', 'contain'])
      expect(validateStyleValue('backgroundImage', photo('a_hero', { size, tileSize: 0 }) as never), String(size)).toMatch(/tileSize/);
  });

  it('repeats only the picture, from the top left, under an overlay drawn once over the whole box', () => {
    const scrim = 'linear-gradient(to bottom, rgba(0, 0, 0, 0), #000000cc)';
    const s = setBg(tiles(), photo('a_grain', { size: 'tile', tileSize: 96, position: '30% 20%' }, scrim));
    expect(generateSiteCss(s)).toContain(
      `--so-bg-paint-0: ${scrim};\n\t--so-bg-image: var(--so-bg-paint-0), url("/assets/grain-11112222.png");`
    );
    expect(geometry(s)).toEqual(['100% 100%, 96px auto', 'center, 0% 0%', 'no-repeat, repeat']);
    expect(geometry(setBg(s, photo('a_grain', { size: 'tile', tileSize: 96 })))).toEqual(['96px auto', '0% 0%', 'repeat']);
    // Back to filling the box: the focus returns, nothing repeats, and the width waits for the next tiling.
    const covered = setBg(s, photo('a_grain', { tileSize: 96, position: '30% 20%' }, scrim));
    expect(geometry(covered)).toEqual(['100% 100%, cover', 'center, 30% 20%', 'no-repeat, no-repeat']);
    expect(generateSiteCss(covered)).not.toContain('96px');
  });

  it('sizes a tile with no width set by the picture itself, and an SVG by the width on record', () => {
    expect(geometry(setBg(tiles(), photo('a_grain', { size: 'tile' })))[0]).toBe('auto');
    // A viewBox-only SVG has no size of its own: "auto" would stretch one tile over the box.
    expect(geometry(setBg(tiles(), photo('a_dots', { size: 'tile' })))[0]).toBe('24px auto');
    const s = tiles();
    delete s.assets.assets.a_dots.width;
    expect(geometry(setBg(s, photo('a_dots', { size: 'tile' })))[0]).toBe('auto');
  });

  it('records an SVG at the size it declares, and at its viewBox’s only where it declares none', () => {
    const size = (attributes: string) => {
      const info = imageInfo(
        Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><rect width="3" height="3"/></svg>`),
        'image/svg+xml'
      );
      return info && [info.width, info.height];
    };
    expect(size('viewBox="0 0 48 24"')).toEqual([48, 24]);
    expect(size('viewBox="0e0 0 3.2e1 16"')).toEqual([32, 16]);
    // A 16px pattern drawn on a 512-unit grid tiles at 16px.
    expect(size('width="16" height="16" viewBox="0 0 512 512"')).toEqual([16, 16]);
    expect(size("width='12pt' viewBox='0 0 200 100'")).toEqual([16, 8]);
    expect(size('height="10px" viewBox="0 0 200 100"')).toEqual([20, 10]);
    // A share of the box is no size of its own.
    expect(size('width="100%" height="100%" viewBox="0 0 40 20"')).toEqual([40, 20]);
    expect(size('width="20" height="20"')).toEqual([20, 20]);
    // Text inside another attribute's value is not an attribute.
    expect(size('data-name="Pattern width=\'512\' height=\'32\'" width="16" height="16"')).toEqual([16, 16]);
    expect(size('stroke-width="4"')).toBeNull();
    expect(size('width="20"')).toBeNull();
  });

  it('keeps its width and overlay when the picture is replaced, and takes the new one’s own size without a width', () => {
    const replace = (s: ProjectState) => apply(s, [{ type: 'asset.replace', assetId: 'a_dots', withAssetId: 'a_grain' }]).state;
    const sized = replace(setBg(tiles(), photo('a_dots', { size: 'tile', tileSize: 48 }, '#0008')));
    expect(home(sized).nodes.n_band.styles?.base?.backgroundImage).toEqual({
      layers: [
        { type: 'color', color: '#0008' },
        { type: 'image', assetId: 'a_grain', size: 'tile', tileSize: 48 }
      ]
    });
    expect(geometry(sized)).toEqual(['100% 100%, 48px auto', 'center, 0% 0%', 'no-repeat, repeat']);
    expect(generateSiteCss(sized)).not.toContain('dots-33334444');
    expect(geometry(replace(setBg(tiles(), photo('a_dots', { size: 'tile' }))))[0]).toBe('auto');
  });

  it('tiles the original at every screen size, never a copy that would change the tile', () => {
    const css = generateSiteCss(setBg(tiles(), photo('a_hero', { size: 'tile' })));
    expect(css).not.toContain('image-set(');
    expect(css).not.toContain('-960w');
    // Each size still names the picture in its own rule, so it keeps winning over a weaker cropped one.
    for (const query of ['\\(max-width: 767\\.98px\\)', '\\(min-width: 768px\\) and \\(max-width: 1023\\.98px\\)'])
      expect(css).toMatch(
        new RegExp(`@media ${query} \\{\\n\\t\\.so-n-n_band \\{\\n\\t\\t--so-bg-image: url\\("/assets/harbour-1a2b3c4d\\.jpg"\\);`)
      );
  });

  it('never shares a design’s file variable between a tiled and a cropped use of one picture', () => {
    const s = studio();
    const def = toned(s);
    def.variantAxes!.tone.options.light.styles = { root: { base: { backgroundImage: photo('a_hero', { size: 'tile' }) } } };
    const shared = generateComponentsCss(s);
    const own = generateProject(s).get(defFile(def))!;
    const tiled = shared.slice(shared.indexOf('@media (max-width: 767.98px)'));
    expect(tiled).toContain(
      `.${variantClass(def, 'tone', 'light')}.${nodeClass(def, 'root')} {\n\t\t--so-bg-image: var(${fileVar('a_hero')});`
    );
    expect(tiled).toContain(`var(${fileVar('a_hero', 768)});`);
    expect(own).toContain(`${fileVar('a_hero')}: url("/assets/harbour-1a2b3c4d.jpg");`);
    expect(own).toContain(`${fileVar('a_hero', 768)}: image-set(`);
  });
});

describe('an overlay layer that follows a site colour (#2330)', () => {
  const FADE = 'color-mix(in srgb, var(--so-color-background) 75%, transparent)';
  const band = `.${pageNodeClass('n_band')}`;

  it('is stored and written as the variable, so the dark palette repaints it, through the registered paint layer', () => {
    const s = setBg(studio(), photo('a_hero', {}, FADE));
    expect(home(s).nodes.n_band.styles?.base?.backgroundImage).toEqual({
      layers: [
        { type: 'color', color: FADE },
        { type: 'image', assetId: 'a_hero' }
      ]
    });
    const css = generateSiteCss(s);
    expect(css).toContain(
      `${band} {\n\t--so-bg-paint-0: linear-gradient(${FADE}, ${FADE});\n\t--so-bg-image: var(--so-bg-paint-0), url("/assets/harbour-1a2b3c4d.jpg");\n\t--so-bg-size: 100% 100%, cover;`
    );
    // Registered as an image, ahead of every rule: an overlay a browser can't paint becomes a clear layer, never takes the picture.
    expect(css.startsWith(paintPropertyCss(0))).toBe(true);
    expect(paintPropertiesCss(css)).toBe(paintPropertyCss(0));
    expect(paintPropertyCss(0)).toBe(
      "@property --so-bg-paint-0 {\n\tsyntax: '<image>';\n\tinherits: false;\n\tinitial-value: linear-gradient(transparent, transparent);\n}\n"
    );
    // A site with no overlay registers nothing; a design's own overlay registers it in components.css too.
    expect(generateSiteCss(setBg(studio(), photo('a_hero')))).not.toContain('@property');
    const designed = studio();
    toned(designed);
    expect(generateComponentsCss(designed).startsWith(paintPropertyCss(0))).toBe(true);
  });

  it('refuses a site colour the site doesn’t have, and warns of one that has gone', () => {
    expect(() => setBg(studio(), photo('a_hero', {}, 'color-mix(in srgb, var(--so-color-nowhere) 50%, transparent)'))).toThrow(
      /--so-color-nowhere, which is not one of the site's colors/
    );
    const s = studio();
    home(s).nodes.n_band.styles = {
      base: { backgroundImage: photo('a_hero', { size: 'contain' }, 'linear-gradient(var(--so-color-nowhere), #000)') }
    };
    const found = validateState(s).filter((d) => d.nodeId === 'n_band' && !isSampleFinding(d));
    expect(found.map((d) => [d.severity, d.code, d.site])).toEqual([['warning', 'STYLE_VALUE_INVALID', 'n_band|own|base|backgroundImage']]);
    expect(found[0].message).toMatch(/a background layer names --so-color-nowhere/);
  });

  it('keeps a custom colour an overlay names from being removed', () => {
    let s = apply(studio(), [{ type: 'token.create', group: 'color', label: 'Teal', value: '#008080' }]).state;
    const teal = s.tokens.custom.find((t) => t.label === 'Teal')!;
    s = setBg(s, photo('a_hero', {}, `color-mix(in srgb, var(--so-${teal.id.replace(/[^a-zA-Z0-9]+/g, '-')}) 60%, transparent)`));
    expect(() => apply(s, [{ type: 'token.remove', tokenId: teal.id, detach: true }])).toThrow(
      `"Teal" is written into ${home(s).title}. Change those first.`
    );
  });
});

describe('setting a background image', () => {
  it('stores the value on a container, a placement part, one item and a variant option', () => {
    let s = setBg(studio(), photo('a_hero', { size: 'cover', position: '50% 30%' }, 'rgba(0, 0, 0, 0.55)'));
    expect(home(s).nodes.n_band.styles).toEqual({
      base: {
        backgroundImage: {
          layers: [
            { type: 'color', color: 'rgba(0, 0, 0, 0.55)' },
            { type: 'image', assetId: 'a_hero', position: '50% 30%' }
          ]
        }
      }
    });
    // A section placement's part.
    const r = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, componentId: 'layout.section' }]);
    s = r.state;
    const sectionId = r.results[0].nodeId as string;
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: sectionId,
        partId: 'root',
        scope: 'phone',
        property: 'backgroundImage',
        value: photo('a_other')
      }
    ]).state;
    expect((home(s).nodes[sectionId] as InstanceNode).overrides?.root).toEqual({
      phone: { backgroundImage: { layers: [{ type: 'image', assetId: 'a_other' }] } }
    });
    // One card of a grid, leaving its siblings on the shared style.
    const g = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, componentId: 'features.grid' }]);
    s = g.state;
    const gridId = g.results[0].nodeId as string;
    const [first, second] = ((home(s).nodes[gridId] as InstanceNode).props.items as Array<{ id: string }>).map((i) => i.id);
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: gridId,
        partId: 'card',
        itemId: second,
        scope: 'base',
        property: 'backgroundImage',
        value: photo('a_hero', {}, '#0008')
      }
    ]).state;
    const items = (home(s).nodes[gridId] as InstanceNode).itemOverrides!.card.items;
    expect(items[second]).toEqual({
      base: {
        backgroundImage: {
          layers: [
            { type: 'color', color: '#0008' },
            { type: 'image', assetId: 'a_hero' }
          ]
        }
      }
    });
    expect(items[first]).toBeUndefined();
    // A design's variant option.
    const def = toned(s);
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: { kind: 'component', id: def.id },
        nodeId: 'root',
        variant: 'light',
        axis: 'tone',
        scope: 'base',
        property: 'backgroundImage',
        value: photo('a_other', { size: 'contain' })
      }
    ]).state;
    expect(s.components[def.id].variantAxes!.tone.options.light.styles?.root).toEqual({
      base: { backgroundImage: { layers: [{ type: 'image', assetId: 'a_other', size: 'contain' }] } }
    });
    // null removes it here.
    expect(home(setBg(s, null)).nodes.n_band.styles).toBeUndefined();
  });

  it('refuses a font, a document, an asset the library does not have, and a shape the schema does not take', () => {
    const s = studio();
    // An image record whose file is not a picture is no picture either.
    s.assets.assets.a_odd = { ...structuredClone(OTHER), id: 'a_odd', name: 'Odd file', mime: 'font/woff2' };
    rejects(() => setBg(s, photo('a_odd')), /"Odd file" is not an image/);
    rejects(() => setBg(s, photo('a_font')), /"Display face" is not an image/);
    rejects(() => setBg(s, photo('a_doc')), /"Menu" is not an image/);
    rejects(() => setBg(s, photo('a_gone')), /asset "a_gone" does not exist/);
    // Every picture in the stack is checked, not only the first.
    rejects(() => setBg(s, { layers: [pic('a_hero'), pic('a_font')] }), /"Display face" is not an image/);
    expect(
      validateOperation({
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_band',
        scope: 'base',
        property: 'backgroundImage',
        value: photo('a_hero', { alt: 'Boats' })
      }).ok
    ).toBe(false);
    rejects(() => setBg(s, photo('a_hero', {}, 'url(/x.jpg)')), /color layer holds one/);
  });

  it('takes one in a component described whole, checked as node.setStyle checks it', () => {
    const s = studio();
    const upsert = (value: unknown) =>
      apply(s, [
        {
          type: 'component.upsert',
          name: 'Photo band',
          properties: {},
          nodes: [{ kind: 'element', id: 'root', children: [], styles: { base: { backgroundImage: value } } }]
        }
      ]);
    const r = upsert(photo('a_hero', {}, '#0008'));
    const id = r.results[0].definitionId as string;
    expect(r.state.components[id].tree!.nodes.root.styles?.base?.backgroundImage).toEqual({
      layers: [
        { type: 'color', color: '#0008' },
        { type: 'image', assetId: 'a_hero' }
      ]
    });
    rejects(() => upsert(photo('a_font')), /"root": Background layers: "Display face" is not an image/);
  });
});

describe('the library tracks background images as image uses', () => {
  /** The hero image behind the band, a section part on phones, and the Dark option of a design no page chooses. */
  function used() {
    let s = setBg(studio(), photo('a_hero', { position: '50% 30%' }, 'rgba(0, 0, 0, 0.55)'));
    const r = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, componentId: 'layout.section' }]);
    s = r.state;
    const sectionId = r.results[0].nodeId as string;
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: sectionId,
        partId: 'root',
        scope: 'phone',
        state: 'hover',
        property: 'backgroundImage',
        value: photo('a_hero', { size: 'contain' })
      }
    ]).state;
    const def = toned(s);
    return { s, sectionId, def };
  }

  it('counts each one, refuses removal while any is left, and lists each with its place', () => {
    const { s, def } = used();
    expect(assetUsages(s).a_hero).toBe(3);
    rejects(() => apply(s, [{ type: 'asset.remove', assetId: 'a_hero' }]), /This image is used 3 times/);
    const rows = imageUseRows(s, 'a_hero');
    // The band (a section element), the section placement's root on phones on hover, and the design's Dark option.
    expect(rows.map((r) => r.what).sort()).toEqual([
      'Box (background image, Dark tone)',
      'Section (background image)',
      'Section (background image, phone on hover)'
    ]);
    expect(rows.every((r) => r.background && r.alt === undefined)).toBe(true);
    // The variant's use is replaced only with every other one.
    const variant = imageUses(s, 'a_hero').find((u) => u.place && 'owner' in u.place && u.place.owner.kind === 'component');
    expect(variant).toMatchObject({ target: null, background: true, place: { owner: { kind: 'component', id: def.id }, nodeId: 'root' } });
  });

  it('replaces only the picture, never adding a description, everywhere or in the places chosen', () => {
    const { s, sectionId, def } = used();
    const all = apply(s, [{ type: 'asset.replace', assetId: 'a_hero', withAssetId: 'a_other' }]);
    expect(all.results[0].altReview).toEqual([]);
    expect(home(all.state).nodes.n_band.styles?.base?.backgroundImage).toEqual(
      photo('a_other', { position: '50% 30%' }, 'rgba(0, 0, 0, 0.55)')
    );
    expect((home(all.state).nodes[sectionId] as InstanceNode).overrides?.root['phone:hover']?.backgroundImage).toEqual(
      photo('a_other', { size: 'contain' })
    );
    expect(all.state.components[def.id].variantAxes!.tone.options.dark.styles!.root.base!.backgroundImage).toEqual(
      photo('a_other', {}, 'rgba(0, 0, 0, 0.6)')
    );
    expect(assetUsages(all.state).a_hero ?? 0).toBe(0);
    // In some places: the band alone, named by its style path.
    const band = imageUses(s, 'a_hero').find((u) => u.target?.kind === 'node' && u.target.nodeId === 'n_band')!.target!;
    expect(band).toEqual({ kind: 'node', owner: owner(s), nodeId: 'n_band', path: ['styles', 'base', 'backgroundImage'] });
    const some = apply(s, [{ type: 'asset.replace', assetId: 'a_hero', withAssetId: 'a_other', uses: [band] }]);
    expect(home(some.state).nodes.n_band.styles?.base?.backgroundImage).toEqual(
      photo('a_other', { position: '50% 30%' }, 'rgba(0, 0, 0, 0.55)')
    );
    expect((home(some.state).nodes[sectionId] as InstanceNode).overrides?.root['phone:hover']?.backgroundImage).toEqual(
      photo('a_hero', { size: 'contain' })
    );
    expect(assetUsages(some.state).a_hero).toBe(2);
    // A part's rule in a state, named by its path, alone.
    const part = imageUses(s, 'a_hero').find((u) => u.target?.kind === 'node' && u.target.nodeId === sectionId)!.target!;
    expect(part).toEqual({
      kind: 'node',
      owner: owner(s),
      nodeId: sectionId,
      path: ['overrides', 'root', 'phone:hover', 'backgroundImage']
    });
    const onlyPart = apply(s, [{ type: 'asset.replace', assetId: 'a_hero', withAssetId: 'a_other', uses: [part] }]).state;
    expect(home(onlyPart).nodes.n_band.styles?.base?.backgroundImage).toMatchObject({
      layers: [{ type: 'color' }, { type: 'image', assetId: 'a_hero' }]
    });
    expect((home(onlyPart).nodes[sectionId] as InstanceNode).overrides?.root['phone:hover']?.backgroundImage).toEqual(
      photo('a_other', { size: 'contain' })
    );
  });

  it('replaces a detached copy of a design’s picture without changing the design', () => {
    let s = studio();
    const def = toned(s);
    const r = apply(s, [
      { type: 'node.insert', owner: owner(s), parentId: null, index: 0, definitionId: def.id, variants: { tone: 'dark' } }
    ]);
    s = apply(r.state, [{ type: 'component.detachInstance', owner: owner(r.state), nodeId: r.results[0].nodeId as string }]).state;
    const copy = imageUses(s, 'a_hero').find((u) => u.target?.kind === 'node' && u.target.owner.kind === 'page')!.target!;
    const t = apply(s, [{ type: 'asset.replace', assetId: 'a_hero', withAssetId: 'a_other', uses: [copy] }]).state;
    expect(t.components[def.id].variantAxes!.tone.options.dark.styles!.root.base!.backgroundImage).toEqual(
      photo('a_hero', {}, 'rgba(0, 0, 0, 0.6)')
    );
    expect(imageUses(t, 'a_other').filter((u) => u.background)).toHaveLength(1);
  });

  it('never takes a component’s starting picture for a background image, whatever its property is called', () => {
    const s = studio();
    const def = toned(s);
    def.properties.styles = {
      type: 'object',
      label: 'Styles',
      fields: { backgroundImage: { type: 'image', label: 'Background', default: { assetId: null, alt: '' } } },
      default: { backgroundImage: { assetId: 'a_hero', alt: HERO.altSuggestion! } }
    } as never;
    const start = imageUses(s, 'a_hero').find((u) => u.place && 'definitionId' in u.place)!;
    expect(start.place!.path).toEqual(['styles', 'default', 'backgroundImage']);
    expect(start.background).toBeUndefined();
    // So a replacement treats it as the picture it is: its suggested description follows the new picture.
    const t = apply(s, [{ type: 'asset.replace', assetId: 'a_hero', withAssetId: 'a_other' }]).state;
    expect(
      (t.components[def.id].properties.styles as unknown as { default: { backgroundImage: unknown } }).default.backgroundImage
    ).toEqual({ assetId: 'a_other', alt: OTHER.altSuggestion });
  });
});

describe('a stored background image, checked on load', () => {
  it('reports a missing or non-image asset and a broken shape once, where it is, and never asks for a description', () => {
    const s = studio();
    const band = home(s).nodes.n_band;
    // One of the theme's sample photos, under the ID a new project gives it.
    const sample = sampleAssetId('foundation', 'hero');
    s.assets.assets[sample] = { ...structuredClone(HERO), id: sample };
    band.styles = { base: { backgroundImage: photo(sample, {}, 'rgba(0, 0, 0, 0.5)') } };
    const clean = validateState(s);
    // A starter photo as a background is still sample content (#1640), named once at its element; nothing else is wrong.
    expect(clean.filter((d) => d.nodeId === 'n_band' && !isSampleFinding(d))).toEqual([]);
    expect(clean.filter((d) => d.nodeId === 'n_band' && isSampleFinding(d)).map((d) => d.code)).toEqual(['SAMPLE_STARTER_PHOTO']);
    s.assets.assets.a_odd = { ...structuredClone(OTHER), id: 'a_odd', name: 'Odd file', mime: 'font/woff2' };
    band.styles = {
      base: { backgroundImage: photo('a_gone') },
      phone: { backgroundImage: photo('a_font') },
      tablet: { backgroundImage: photo('a_hero', { url: 'x' }) as never },
      desktop: { backgroundImage: photo('a_odd') }
    };
    const found = validateState(s).filter((d) => d.nodeId === 'n_band' && !isSampleFinding(d));
    expect(found.map((d) => [d.code, d.site]).sort()).toEqual([
      ['ASSET_MISSING', 'n_band|own|base|backgroundImage'],
      ['ASSET_NOT_IMAGE', 'n_band|own|desktop|backgroundImage'],
      ['ASSET_NOT_IMAGE', 'n_band|own|phone|backgroundImage'],
      ['STYLE_VALUE_INVALID', 'n_band|own|tablet|backgroundImage']
    ]);
    expect(found.find((d) => d.code === 'ASSET_MISSING')!.message).toMatch(/a background layer references a missing asset/);
    expect(found.some((d) => d.code === 'ALT_MISSING')).toBe(false);
  });
});

describe('the stylesheet', () => {
  const band = (s: ProjectState) => `.${pageNodeClass('n_band')}`;

  it('paints the library file under its overlay, the copy each screen needs, and the focus kept in view', () => {
    const s = setBg(studio(), photo('a_hero', { position: '50% 30%' }, 'rgba(0, 0, 0, 0.55)'));
    const css = generateSiteCss(s);
    expect(css).toContain(
      `${band(s)} {\n\t--so-bg-paint-0: linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.55));\n\t--so-bg-image: var(--so-bg-paint-0), url("/assets/harbour-1a2b3c4d.jpg");\n\t--so-bg-size: 100% 100%, cover;\n\t--so-bg-position: center, 50% 30%;\n\t--so-bg-repeat: no-repeat, no-repeat;\n\tbackground-image: var(--so-bg-image, none);`
    );
    // Phones and tablets take the smallest copy as wide as their widest screen, and the wider ones by density.
    expect(css).toMatch(
      /@media \(max-width: 767\.98px\) \{\n\t\.so-n-n_band \{\n\t\t--so-bg-image: var\(--so-bg-paint-0\), image-set\(url\("\/assets\/harbour-1a2b3c4d-960w\.jpg"\) 1\.25x, url\("\/assets\/harbour-1a2b3c4d-1440w\.jpg"\) 1\.875x, url\("\/assets\/harbour-1a2b3c4d\.jpg"\) 3\.125x\);/
    );
    expect(css).toMatch(
      /@media \(min-width: 768px\) and \(max-width: 1023\.98px\) \{\n\t\.so-n-n_band \{\n\t\t--so-bg-image: var\(--so-bg-paint-0\), image-set\(url\("\/assets\/harbour-1a2b3c4d-1440w\.jpg"\) 1\.406x, url\("\/assets\/harbour-1a2b3c4d\.jpg"\) 2\.344x\);/
    );
    // A box inside never takes the band's picture.
    expect(css).toContain(`:where(${band(s)}) {\n\t--so-bg-image: initial;`);
  });

  it('keeps the picture under a background colour set for one size, and leaves boxes without one as they were', () => {
    let s = setBg(studio(), photo('a_other'));
    s = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_band', scope: 'phone', property: 'background', value: '#102030' },
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_box', scope: 'base', property: 'background', value: '#ffffff' }
    ]).state;
    const css = generateSiteCss(s);
    expect(css).toContain(
      `\t${band(s)} {\n\t\tbackground: #102030;\n\t\tbackground-image: var(--so-bg-image, none);\n\t\tbackground-size: var(--so-bg-size, auto);\n\t\tbackground-position: var(--so-bg-position, 0% 0%);\n\t\tbackground-repeat: var(--so-bg-repeat, repeat);\n\t}`
    );
    // No width on record: the original alone, at every size, each size saying so in its own rule.
    expect(css).toContain('--so-bg-image: url("/assets/market-5e6f7a8b.jpg");');
    expect(css).not.toContain('image-set(url("/assets/market');
    expect(css).toMatch(
      /@media \(max-width: 767\.98px\) \{\n\t\.so-n-n_band \{\n\t\t--so-bg-image: url\("\/assets\/market-5e6f7a8b\.jpg"\);\n\t\}/
    );
    expect(css).toContain(`.${pageNodeClass('n_box')} {\n\tbackground: #ffffff;\n}`);
  });

  it('lets a size’s own picture on an earlier axis win over a later axis’s picture for every size, as the cascade says', () => {
    const s = studio();
    const def = toned(s);
    // Tone (first) gives phones a picture under an overlay; Layout (second) gives every size another, with no overlay.
    def.variantAxes = {
      tone: {
        label: 'Tone',
        default: 'dark',
        options: { dark: { label: 'Dark', styles: { root: { phone: { backgroundImage: photo('a_hero', {}, '#0008') } } } } }
      },
      layout: {
        label: 'Layout',
        default: 'wide',
        options: { wide: { label: 'Wide', styles: { root: { base: { backgroundImage: photo('a_other') } } } } }
      }
    };
    const css = generateComponentsCss(s);
    const phone = css.slice(css.indexOf('@media (max-width: 767.98px)'));
    const copy = phone.indexOf(
      `.${variantClass(def, 'layout', 'wide')}.${nodeClass(def, 'root')} {\n\t\t--so-bg-image: var(${fileVar('a_other', 768)});`
    );
    const own = phone.indexOf(
      `.${variantClass(def, 'tone', 'dark')}.${nodeClass(def, 'root')} {\n\t\t--so-bg-paint-0: linear-gradient(#0008, #0008);\n\t\t--so-bg-image: var(--so-bg-paint-0), var(${fileVar('a_hero', 768)});`
    );
    expect(copy).toBeGreaterThan(-1);
    expect(own).toBeGreaterThan(copy);
  });

  it('falls back on what the element’s own gradient paints, without its colour, and never on text the stylesheet refuses', () => {
    let s = setBg(studio(), photo('a_other'), { scope: 'phone' });
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_band',
        scope: 'base',
        property: 'background',
        value: 'linear-gradient(#ff0000, #0000ff), #112233'
      }
    ]).state;
    expect(generateSiteCss(s)).toContain(
      `${band(s)} {\n\tbackground: linear-gradient(#ff0000, #0000ff), #112233;\n\tbackground-image: var(--so-bg-image, linear-gradient(#ff0000, #0000ff));`
    );
    // A hand-edited gradient holding a comment writes nothing, and nothing after it.
    home(s).nodes.n_band.styles!.base = { background: 'linear-gradient(red /* x, blue)' };
    const css = generateSiteCss(s);
    expect(css).not.toContain('/* x');
    expect(css).not.toContain('linear-gradient(red');
  });

  it('keeps the picture of a component placed as a design’s box under a colour its placement sets', () => {
    const s = studio();
    const inner = toned(s);
    const outer = structuredClone(inner);
    outer.id = 'foundation.project.wrapper';
    outer.componentId = 'project.wrapper';
    outer.name = 'Wrapper';
    outer.variantAxes = undefined;
    outer.properties = {};
    outer.parts = { root: { nodeId: 'inner', label: 'Box', styleControls: ['background'] } };
    outer.tree = {
      rootIds: ['inner'],
      nodes: {
        inner: {
          id: 'inner',
          kind: 'instance',
          definitionId: inner.id,
          props: {},
          overrides: { root: { base: { backgroundImage: photo('a_hero') } } }
        } as InstanceNode
      }
    };
    s.components[outer.id] = outer;
    const r = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, definitionId: outer.id }]);
    const t = apply(r.state, [
      {
        type: 'node.setStyle',
        owner: owner(r.state),
        nodeId: r.results[0].nodeId as string,
        partId: 'root',
        scope: 'phone',
        property: 'background',
        value: '#102030'
      }
    ]).state;
    expect(generateSiteCss(t)).toMatch(/\{\n\t\tbackground: #102030;\n\t\tbackground-image: var\(--so-bg-image, none\);/);
  });

  it('writes nothing for a picture the library cannot show, or a file path that could escape its address', () => {
    const s = studio();
    const nodes = home(s).nodes;
    nodes.n_band.styles = { base: { backgroundImage: photo('a_font') } };
    nodes.n_box.styles = { base: { backgroundImage: photo('a_gone') } };
    expect(generateSiteCss(s)).not.toContain('url(');
    s.assets.assets.a_other.file = 'static/assets/x") , url("https://evil.example/y.jpg';
    nodes.n_band.styles = { base: { backgroundImage: photo('a_other') } };
    expect(generateSiteCss(s)).not.toContain('url(');
  });

  it('writes a hover picture after the resting rules, in the hover query', () => {
    let s = setBg(studio(), photo('a_hero'));
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_band',
        scope: 'base',
        state: 'hover',
        property: 'backgroundImage',
        value: photo('a_other', {}, '#0008')
      }
    ]).state;
    const css = generateSiteCss(s);
    const hover = css.search(
      /@media \(hover: hover\) \{\n\t\.so-n-n_band:where\(:hover\) \{\n\t\t--so-bg-paint-0: linear-gradient\(#0008, #0008\);\n\t\t--so-bg-image: var\(--so-bg-paint-0\), url\("\/assets\/market-5e6f7a8b\.jpg"\);/
    );
    expect(hover).toBeGreaterThan(-1);
    // After the resting picture at every size, its phone copy included.
    expect(css.lastIndexOf('harbour-1a2b3c4d')).toBeLessThan(hover);
  });

  it('names a design’s picture in its own file, not in components.css, so a design no live page places ships none', () => {
    const s = studio();
    const def = toned(s);
    // Foundation's sections are code components with files of their own, so the design with no picture is the project's too.
    const plain = projectDesign(s, {
      componentId: 'project.note',
      name: 'Note',
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Box' } },
      build: (b) => b.el('root', 'div', { name: 'Box' }, [])
    });
    const files = generateProject(s);
    const shared = generateComponentsCss(s);
    expect(shared).not.toContain('url(');
    // Every rule stays in components.css, in its place in the cascade, naming the picture by its variable; it is reset there too.
    const v = fileVar('a_hero');
    const dark = `.${variantClass(def, 'tone', 'dark')}.${nodeClass(def, 'root')}`;
    expect(shared).toContain(
      `${dark} {\n\t--so-bg-paint-0: linear-gradient(rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0.6));\n\t--so-bg-image: var(--so-bg-paint-0), var(${v});`
    );
    expect(shared).toMatch(
      new RegExp(
        `@media \\(max-width: 767\\.98px\\) \\{\\n\\t${dark.replace(/[.-]/g, '\\$&')} \\{\\n\\t\\t--so-bg-image: var\\(--so-bg-paint-0\\), var\\(${fileVar('a_hero', 768)}\\);`
      )
    );
    expect(shared).toContain(`:where(${dark}) {\n\t--so-bg-image: initial;`);
    // The design's own file defines each variable, for every size, on :root.
    const own = files.get(defFile(def))!;
    expect(own).toContain(`<style>\n\t:global(:root) {\n\t\t${v}: url("/assets/harbour-1a2b3c4d.jpg");`);
    expect(own).toContain(`\t\t${fileVar('a_hero', 768)}: image-set(url("/assets/harbour-1a2b3c4d-960w.jpg") 1.25x,`);
    // Svelte takes the block as it is and keeps it in the component's CSS.
    const compiled = compile(own, { filename: defFile(def), generate: 'client', runes: true, css: 'external' });
    expect(compiled.css?.code).toMatch(new RegExp(`:root \\{\\s*${v}: url\\("/assets/harbour-1a2b3c4d\\.jpg"\\);`));
    expect(compiled.warnings).toEqual([]);
    // A design with no picture keeps its file as it was.
    expect(files.get(defFile(plain))).toBeDefined();
    expect(files.get(defFile(plain))).not.toContain('<style>');
  });
});

describe('detaching a placement with a background image', () => {
  it('folds a design’s hover picture under a placement’s background colour, which never undoes it', () => {
    const folded = flattenStates([
      { styles: { 'base:hover': { backgroundImage: photo('a_hero') } }, strength: 1 },
      { styles: { base: { background: '#ffffff' } }, strength: 2 }
    ]);
    expect(folded).toEqual({ 'base:hover': { backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] } } });
  });
});

describe('a design with a background image', () => {
  it('is not converted to code, which would keep its picture as an address no one tracks', () => {
    let s = studio();
    const def = toned(s);
    const r = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, definitionId: def.id }]);
    s = r.state;
    const nodeId = r.results[0].nodeId as string;
    rejects(() => apply(s, [{ type: 'component.convertToCode', owner: owner(s), nodeId }]), /background image from the library/);
    // A picture in the design's own rules is refused too; with none, the design converts.
    const own = structuredClone(s);
    own.components[def.id].variantAxes = undefined;
    own.components[def.id].tree!.nodes.root.styles = { base: { backgroundImage: photo('a_hero') } };
    rejects(() => apply(own, [{ type: 'component.convertToCode', owner: owner(own), nodeId }]), /background image from the library/);
    delete own.components[def.id].tree!.nodes.root.styles;
    expect(() => apply(own, [{ type: 'component.convertToCode', owner: owner(own), nodeId }])).not.toThrow();
  });

  it('pastes its style only where the library has the picture', () => {
    const s = setBg(studio(), photo('a_hero', {}, '#0008'));
    const from: ElementRef = { owner: owner(s), instancePath: [], nodeId: 'n_band' };
    const to: ElementRef = { owner: owner(s), instancePath: [], nodeId: 'n_box' };
    const copy = captureStyle(s, from)!;
    expect(planStylePaste(s, copy, to, 'every').operations).toEqual([
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_box',
        scope: 'base',
        property: 'backgroundImage',
        value: {
          layers: [
            { type: 'color', color: '#0008' },
            { type: 'image', assetId: 'a_hero' }
          ]
        }
      }
    ]);
    for (const make of [
      (x: ProjectState) => delete x.assets.assets.a_hero,
      (x: ProjectState) => (x.assets.assets.a_hero = { ...structuredClone(FONT), id: 'a_hero' }),
      (x: ProjectState) => (x.assets.assets.a_hero.mime = 'font/woff2')
    ]) {
      const gone = structuredClone(s);
      make(gone);
      const plan = planStylePaste(gone, copy, to, 'every');
      expect(plan.operations).toEqual([]);
      expect(plan.rows).toEqual([
        expect.objectContaining({
          property: 'backgroundImage',
          status: 'skip',
          reason: expect.stringMatching(/not in this project’s library/)
        })
      ]);
    }
  });

  it('skips a picture whose overlay follows a site colour this project doesn’t have, and pastes the rest (#2330)', () => {
    let s = apply(studio(), [{ type: 'token.create', group: 'color', label: 'Teal', value: '#008080' }]).state;
    const teal = s.tokens.custom.find((t) => t.label === 'Teal')!;
    s = setBg(s, photo('a_hero', {}, `color-mix(in srgb, var(--so-${teal.id.replace(/[^a-zA-Z0-9]+/g, '-')}) 60%, transparent)`));
    s = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_band', scope: 'base', property: 'paddingBlock', value: '24px' }
    ]).state;
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_band' })!;
    const elsewhere = studio();
    const plan = planStylePaste(elsewhere, copy, { owner: owner(elsewhere), instancePath: [], nodeId: 'n_box' }, 'every');
    expect(plan.operations.map((o) => (o as { property: string }).property)).toEqual(['paddingBlock']);
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        property: 'backgroundImage',
        status: 'skip',
        reason: expect.stringMatching(/background layer follows the site style “color-custom-teal”/)
      })
    );
    expect(() => applyOperations(elsewhere, plan.operations as EditOperation[])).not.toThrow();
    // Into a project that has the colour, the picture goes with it.
    const here = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_box' }, 'every');
    expect(here.operations.map((o) => (o as { property: string }).property).sort()).toEqual(['backgroundImage', 'paddingBlock']);
  });
});

describe('a background picture in modern formats (#4221)', () => {
  /** A photo the library holds in AVIF and WebP too, at its own width and each copy's. */
  const KITCHEN: AssetRecord = {
    ...HERO,
    id: 'a_kitchen',
    name: 'Kitchen',
    file: 'static/assets/kitchen-f6676ed6.jpg',
    hash: 'h-kitchen',
    variants: [960, 1440, 2400].flatMap((w) =>
      ['jpg', 'webp', 'avif']
        .filter((ext) => !(w === 2400 && ext === 'jpg'))
        .map((ext) => ({ width: w, file: `static/assets/kitchen-f6676ed6${w === 2400 ? '' : `-${w}w`}.${ext}` }))
    )
  };
  const kitchen = (patch: Partial<AssetRecord> = {}) => {
    const s = studio();
    s.assets.assets.a_kitchen = { ...structuredClone(KITCHEN), ...patch };
    return s;
  };
  const band = `.${pageNodeClass('n_band')}`;
  /** The variable a rule offers the picture's modern formats in, for a screen at most `span` wide. */
  const m = (span?: number, id = 'a_kitchen') => fileVar(id, span).replace(/^--so-bgf-/, '--so-bgm-');
  const at = (w: number | null, ext: string) => `url("/assets/kitchen-f6676ed6${w ? `-${w}w` : ''}.${ext}")`;
  /** Each width's AVIF, then WebP, each tagged, then its own JPEG, at its density. */
  const offer = (entries: [number | null, string][], formats = ['avif', 'webp']) =>
    `image-set(${entries
      .flatMap(([w, d]) => [...formats.map((f) => `${at(w, f)} type("image/${f}") ${d}`), `${at(w, 'jpg')} ${d}`])
      .join(', ')})`;

  it('offers AVIF, then WebP, then the original format at every size, at the widths it picked before', () => {
    const css = generateSiteCss(setBg(kitchen(), photo('a_kitchen', {}, '#0008')));
    // The switch goes ahead of the rules, set only where a browser reads type().
    expect(css.startsWith(`${paintPropertyCss(0)}${typesCss()}`)).toBe(true);
    expect(typesCss()).toBe(
      '@supports (background-image: image-set(url("x.avif") type("image/avif") 1x)) {\n\t:root {\n\t\t--so-img-types: ;\n\t}\n}\n'
    );
    // A wide screen takes the whole picture, in the best format the browser shows, at its own size.
    expect(css).toContain(
      `${band} {\n\t--so-bg-paint-0: linear-gradient(#0008, #0008);\n\t${m()}: var(--so-img-types) ${offer([[null, '1x']])};\n\t--so-bg-image: var(--so-bg-paint-0), var(${m()}, ${at(null, 'jpg')});`
    );
    // Phones and tablets: the same copies and densities as the original format's list, each in every format.
    expect(css).toContain(
      `@media (max-width: 767.98px) {\n\t${band} {\n\t\t${m(768)}: var(--so-img-types) ${offer([
        [960, '1.25x'],
        [1440, '1.875x'],
        [null, '3.125x']
      ])};\n\t\t--so-bg-image: var(--so-bg-paint-0), var(${m(768)}, image-set(${at(960, 'jpg')} 1.25x, ${at(1440, 'jpg')} 1.875x, ${at(null, 'jpg')} 3.125x));`
    );
    expect(css).toContain(
      `\t\t${m(1024)}: var(--so-img-types) ${offer([
        [1440, '1.406x'],
        [null, '2.344x']
      ])};\n\t\t--so-bg-image: var(--so-bg-paint-0), var(${m(1024)}, image-set(${at(1440, 'jpg')} 1.406x, ${at(null, 'jpg')} 2.344x));`
    );
  });

  it('offers only the formats every chosen width has, in the order a <picture> offers them', () => {
    // No WebP at 960: a phone, which takes that width, is offered AVIF alone, so it picks the same width whatever it
    // can show; a tablet, which never takes it, is offered both.
    const gap = kitchen({ variants: KITCHEN.variants!.filter((v) => v.file !== 'static/assets/kitchen-f6676ed6-960w.webp') });
    const css = generateSiteCss(setBg(gap, photo('a_kitchen')));
    expect(css).toContain(`${m()}: var(--so-img-types) ${offer([[null, '1x']])};`);
    expect(css).toContain(
      `${m(1024)}: var(--so-img-types) ${offer([
        [1440, '1.406x'],
        [null, '2.344x']
      ])};`
    );
    expect(css).toContain(
      `${m(768)}: var(--so-img-types) ${offer(
        [
          [960, '1.25x'],
          [1440, '1.875x'],
          [null, '3.125x']
        ],
        ['avif']
      )};`
    );
    // A WebP original is offered as AVIF first; an AVIF one as itself, then as WebP, as a <picture> offers it.
    const webp = generateSiteCss(setBg(kitchen({ file: 'static/assets/kitchen-f6676ed6.webp', mime: 'image/webp' }), photo('a_kitchen')));
    expect(webp).toContain(`${m()}: var(--so-img-types) image-set(${at(null, 'avif')} type("image/avif") 1x, ${at(null, 'webp')} 1x);`);
    expect(webp).not.toContain('type("image/webp")');
    const avif = generateSiteCss(setBg(kitchen({ file: 'static/assets/kitchen-f6676ed6.avif', mime: 'image/avif' }), photo('a_kitchen')));
    expect(avif).toContain(
      `${m()}: var(--so-img-types) image-set(${at(null, 'avif')} type("image/avif") 1x, ${at(null, 'webp')} type("image/webp") 1x, ${at(null, 'avif')} 1x);`
    );
    // With no WebP copies, an AVIF picture has nothing to offer but itself, and is written as before.
    const lone = generateSiteCss(
      setBg(
        kitchen({
          file: 'static/assets/kitchen-f6676ed6.avif',
          mime: 'image/avif',
          variants: KITCHEN.variants!.filter((v) => !v.file.endsWith('.webp'))
        }),
        photo('a_kitchen')
      )
    );
    expect(lone).not.toContain('--so-bgm-');
    expect(lone).not.toContain('--so-img-types');
    expect(lone).toContain(`--so-bg-image: ${at(null, 'avif')};`);
    // A picture with copies in its own format alone is written as it always was, with no switch.
    const plain = generateSiteCss(setBg(studio(), photo('a_hero')));
    expect(plain).not.toContain('--so-img-types');
    expect(plain).toContain('--so-bg-image: url("/assets/harbour-1a2b3c4d.jpg");');
  });

  it('sets the switch with no overlay, and on the editor’s stand-ins, and offers a lone copy at its own size', () => {
    let s = setBg(kitchen(), photo('a_kitchen'));
    expect(generateSiteCss(s).startsWith(typesCss())).toBe(true);
    const standIn = pageNodesCss(s, home(s), ['n_band']);
    expect(standIn.startsWith(typesCss())).toBe(true);
    expect(standIn).toContain(`${m()}: var(--so-img-types) ${offer([[null, '1x']])};`);
    // A 1000px picture with one narrower copy: a phone needs only the whole picture, offered at 1x as before it was bare.
    s = setBg(
      kitchen({
        width: 1000,
        variants: ['jpg', 'webp', 'avif'].flatMap((ext) => [
          { width: 480, file: `static/assets/kitchen-f6676ed6-480w.${ext}` },
          ...(ext === 'jpg' ? [] : [{ width: 1000, file: `static/assets/kitchen-f6676ed6.${ext}` }])
        ])
      }),
      photo('a_kitchen')
    );
    expect(generateSiteCss(s)).toContain(
      `\t\t${m(768)}: var(--so-img-types) ${offer([[null, '1x']])};\n\t\t--so-bg-image: var(${m(768)}, ${at(null, 'jpg')});`
    );
  });

  it('tiles the whole picture at its own size in every format, and moves a filling one in its parallax layer', () => {
    const tiled = generateSiteCss(setBg(kitchen(), photo('a_kitchen', { size: 'tile' })));
    expect(tiled).not.toContain('-960w');
    expect(tiled).not.toContain('1.25x');
    expect(tiled).toContain(`${m()}: var(--so-img-types) ${offer([[null, '1x']])};\n\t--so-bg-image: var(${m()}, ${at(null, 'jpg')});`);
    let s = setBg(kitchen(), photo('a_kitchen', {}, '#0008'));
    s = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_band', scope: 'base', property: 'parallax', value: 'subtle' }
    ]).state;
    const moving = generateSiteCss(s);
    // The box and its moving layer read the same offer, made once in the rule.
    expect(moving).toContain(
      `\t${m()}: var(--so-img-types) ${offer([[null, '1x']])};\n\t--so-bg-image: var(--so-px-hide, var(--so-bg-paint-0), var(${m()}, ${at(null, 'jpg')}));\n\t--so-px-image: var(${m()}, ${at(null, 'jpg')});`
    );
    // The overlay stays over the moving picture, from its own paint variable.
    expect(moving).toContain('\t--so-px-scrim: var(--so-bg-paint-0);');
  });

  it('keeps each picture’s offer to itself, so a rule painting another never changes what a moving layer reads', () => {
    let s = kitchen();
    s.assets.assets.a_pantry = {
      ...structuredClone(KITCHEN),
      id: 'a_pantry',
      file: 'static/assets/pantry-0a0b0c0d.jpg',
      hash: 'h-pantry',
      variants: KITCHEN.variants!.map((v) => ({ ...v, file: v.file.replace('kitchen-f6676ed6', 'pantry-0a0b0c0d') }))
    };
    s = setBg(s, photo('a_kitchen'));
    s = apply(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_band', scope: 'base', property: 'parallax', value: 'subtle' },
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_band',
        scope: 'base',
        state: 'hover',
        property: 'backgroundImage',
        value: photo('a_pantry', { size: 'tile' })
      }
    ]).state;
    const css = generateSiteCss(s);
    // The resting rule's moving layer reads the kitchen's own offer; the hover rule offers the pantry in a variable of its own.
    expect(css).toContain(`\t--so-px-image: var(${m()}, ${at(null, 'jpg')});`);
    const hover = css.slice(css.indexOf('@media (hover: hover)'));
    expect(hover).toContain(`${m(undefined, 'a_pantry')}: var(--so-img-types) image-set(url("/assets/pantry-0a0b0c0d.avif")`);
    expect(hover).not.toContain(`${m()}:`);
  });

  it('offers a design’s picture in its own file, with the switch beside it, which Svelte keeps as written', () => {
    const s = kitchen();
    const def = toned(s);
    def.variantAxes!.tone.options.dark.styles = { root: { base: { backgroundImage: photo('a_kitchen') } } };
    const s2 = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, definitionId: def.id }]).state;
    const shared = generateComponentsCss(s2);
    // The design's rules name the variable alone, as before.
    expect(shared).toContain(`--so-bg-image: var(${fileVar('a_kitchen')});`);
    expect(shared).not.toContain('type(');
    const own = generateProject(s2).get(defFile(def))!;
    const v = fileVar('a_kitchen');
    expect(own).toContain(typesCss(true).replace(/^/gm, '\t').replace(/\t$/, ''));
    expect(own).toContain(`\t\t${v}: var(${v}-m, ${at(null, 'jpg')});\n`);
    expect(own).toContain(`\t\t${v}-m: var(--so-img-types) ${offer([[null, '1x']])};\n`);
    const phone = fileVar('a_kitchen', 768);
    expect(own).toContain(
      `\t\t${phone}-m: var(--so-img-types) ${offer([
        [960, '1.25x'],
        [1440, '1.875x'],
        [null, '3.125x']
      ])};\n`
    );
    const compiled = compile(own, { filename: defFile(def), generate: 'client', runes: true, css: 'external' });
    expect(compiled.warnings).toEqual([]);
    expect(compiled.css?.code).toMatch(
      /@supports \(background-image: image-set\(url\("x\.avif"\) type\("image\/avif"\) 1x\)\) \{\s*:root \{\s*--so-img-types: ;/
    );
    expect(compiled.css?.code).toContain(`${v}-m: var(--so-img-types) ${offer([[null, '1x']])};`);
  });
});
