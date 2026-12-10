/**
 * Background layer stacks (#4602): `backgroundImage` holds ordered layers (pictures, gradients and colours, top
 * first), each picture with its own repeat and attachment, each layer with its own origin and clip, and an element's own
 * `backgroundClip` cuts its background to its text for a gradient headline. Checked at the edit boundary, written by the
 * generator as aligned lists (with only what the project uses), counted and replaced as one use per rule.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type {
  LinkNode,
  AssetRecord,
  BackgroundImageValue,
  BackgroundLayer,
  ComponentDefinition,
  ElementNode,
  ProjectState,
  TextNode
} from '@shared/types';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { canonicalStyleValue, cssNames, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { backgroundExtras, movingPicture, switchLayerType, topOverlay } from '@shared/background-image';
import { isFilterValue } from '@shared/filters';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { imageUses } from '@engine/image-uses';
import { moveImageFocus } from '@pipeline/focus-remap';
import { backgroundImageAt, backgroundImageDecls, clipDecls, paintPropertyCss } from '@generator/background';
import { PARALLAX_CSS } from '@generator/parallax';
import { designHasMedia } from '@engine/design-styles';
import { generateSiteCss } from '@generator/index';
import { pageNodeClass } from '@shared/component-names';

const picture = (id: string, file: string): AssetRecord => ({
  id,
  name: id,
  file,
  mime: 'image/png',
  bytes: 1000,
  width: 48,
  height: 48,
  hash: `h-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});
const GRAIN = picture('a_grain', 'static/assets/grain-11112222.png');
const DOTS = picture('a_dots', 'static/assets/dots-33334444.png');
const ASSETS = { a_grain: GRAIN, a_dots: DOTS };

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

function apply(s: ProjectState, ops: unknown[]) {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]);
}

/** A home page with a band (`n_band`) and a heading (`n_title`) in it, and two library pictures. */
function studio(): ProjectState {
  const s = createStarterState('business', 'Harbour Studio', false);
  s.assets.assets = { ...s.assets.assets, a_grain: structuredClone(GRAIN), a_dots: structuredClone(DOTS) };
  const page = home(s);
  page.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Sail with us' } as TextNode;
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'section', children: ['n_title'] } as ElementNode;
  page.rootIds.push('n_band');
  return s;
}

const set = (s: ProjectState, nodeId: string, property: string, value: unknown, scope = 'base', state?: string) =>
  apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId, scope, property, value, ...(state ? { state } : {}) }]).state;

/** The declarations of the first rule for a page node's own class, in order. */
function ruleOf(css: string, nodeId: string, suffix = ''): string[] {
  const sel = `.${pageNodeClass(nodeId)}${suffix} {\n`;
  const at = css.indexOf(sel);
  if (at < 0) return [];
  const body = css.slice(at + sel.length, css.indexOf('\n}', at));
  return body.split('\n').map((l) => l.trim().replace(/;$/, ''));
}

const STACK: BackgroundLayer[] = [
  { type: 'gradient', gradient: 'linear-gradient(180deg, transparent, #11224499)' },
  { type: 'color', color: 'rgba(0, 0, 0, 0.25)' },
  { type: 'image', assetId: 'a_grain', size: 'tile', tileSize: 24, repeat: 'repeat-x', attachment: 'fixed' }
];

describe('a background stack', () => {
  it('takes pictures, gradients and colors in order, and refuses anything else', () => {
    expect(validateStyleValue('backgroundImage', { layers: STACK })).toBeNull();
    expect(validateStyleValue('backgroundImage', { layers: [] })).toBeNull();
    expect(validateStyleValue('backgroundImage', { assetId: 'a_grain' } as never)).toMatch(/layers/);
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'video', assetId: 'x' }] } as never)).toMatch(/type/);
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'color', color: 'red', size: 'cover' }] } as never)).toMatch(
      /not "size"/
    );
    // A colour layer holds no gradient, and a gradient layer no plain colour, nor anything that could fetch a file.
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'color', color: 'linear-gradient(#000, #fff)' }] })).toMatch(
      /color layer/
    );
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'gradient', gradient: '#000' }] })).toMatch(/gradient layer/);
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'gradient', gradient: 'url(/x.png)' }] })).toMatch(/gradient layer/);
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'image', assetId: 'a_grain', repeat: 'space' }] } as never)).toMatch(
      /repeat/
    );
    expect(
      validateStyleValue('backgroundImage', { layers: [{ type: 'image', assetId: 'a_grain', attachment: 'local' }] } as never)
    ).toMatch(/attachment/);
    expect(validateStyleValue('backgroundImage', { layers: [{ type: 'color', color: 'red', clip: 'text' }] } as never)).toMatch(/clip/);
    expect(
      validateStyleValue('backgroundImage', { layers: Array.from({ length: 8 }, () => ({ type: 'color' as const, color: 'red' })) })
    ).toBeNull();
    expect(
      validateStyleValue('backgroundImage', { layers: Array.from({ length: 9 }, () => ({ type: 'color' as const, color: 'red' })) })
    ).toMatch(/at most 8/);
    // A layer's mistake names its place in the stack.
    expect(validateStyleValue('backgroundImage', { layers: [STACK[0], { type: 'image', assetId: '' }] })).toMatch(/^Layer 2:/);
    // The operation's schema takes the stack, and the old single-picture shape no longer.
    const op = (value: unknown) =>
      validateOperation({
        type: 'node.setStyle',
        owner: owner(studio()),
        nodeId: 'n_band',
        scope: 'base',
        property: 'backgroundImage',
        value
      }).ok;
    expect(op({ layers: STACK })).toBe(true);
    expect(op({ assetId: 'a_grain', scrim: 'rgba(0, 0, 0, 0.5)' })).toBe(false);
  });

  it('is stored without what is assumed anyway, and keeps what differs from it', () => {
    expect(
      canonicalStyleValue({
        layers: [
          {
            type: 'image',
            assetId: 'a_grain',
            size: 'cover',
            position: 'center',
            repeat: 'no-repeat',
            attachment: 'scroll',
            origin: 'padding-box',
            clip: 'border-box'
          },
          { type: 'image', assetId: 'a_dots', size: 'tile', repeat: 'repeat' },
          { type: 'color', color: ' red ', origin: 'padding-box' }
        ]
      })
    ).toEqual({
      layers: [
        { type: 'image', assetId: 'a_grain' },
        { type: 'image', assetId: 'a_dots', size: 'tile' },
        { type: 'color', color: 'red' }
      ]
    });
    // What differs from the default its fill implies is kept: a tile shown once, a cropped picture repeated across.
    expect(
      canonicalStyleValue({
        layers: [
          { type: 'image', assetId: 'a_dots', size: 'tile', repeat: 'no-repeat', attachment: 'fixed', clip: 'content-box' },
          { type: 'image', assetId: 'a_grain', repeat: 'repeat-x', origin: 'border-box' }
        ]
      })
    ).toEqual({
      layers: [
        { type: 'image', assetId: 'a_dots', size: 'tile', repeat: 'no-repeat', attachment: 'fixed', clip: 'content-box' },
        { type: 'image', assetId: 'a_grain', repeat: 'repeat-x', origin: 'border-box' }
      ]
    });
  });

  it("switching a layer's kind drops the old kind's geometry and keeps its origin and clip", () => {
    const from: BackgroundLayer = {
      type: 'image',
      assetId: 'a_grain',
      size: 'tile',
      tileSize: 24,
      position: '20% 30%',
      repeat: 'repeat-y',
      attachment: 'fixed',
      origin: 'content-box',
      clip: 'padding-box'
    };
    expect(switchLayerType(from, 'gradient', { gradient: 'linear-gradient(#000, #fff)' })).toEqual({
      type: 'gradient',
      gradient: 'linear-gradient(#000, #fff)',
      origin: 'content-box',
      clip: 'padding-box'
    });
    expect(switchLayerType({ type: 'color', color: 'red' }, 'image', { assetId: 'a_dots' })).toEqual({ type: 'image', assetId: 'a_dots' });
    expect(switchLayerType({ type: 'color', color: 'red', clip: 'content-box' }, 'image', { assetId: 'a_dots' })).toEqual({
      type: 'image',
      assetId: 'a_dots',
      clip: 'content-box'
    });
  });

  it('writes one aligned list per longhand, top layer first, each colour and gradient through its own registered variable', () => {
    expect(backgroundImageDecls({ layers: STACK }, ASSETS)).toEqual([
      '--so-bg-paint-0: linear-gradient(180deg, transparent, #11224499)',
      '--so-bg-paint-1: linear-gradient(rgba(0, 0, 0, 0.25), rgba(0, 0, 0, 0.25))',
      '--so-bg-image: var(--so-bg-paint-0), var(--so-bg-paint-1), url("/assets/grain-11112222.png")',
      '--so-bg-size: 100% 100%, 100% 100%, 24px auto',
      '--so-bg-position: center, center, 0% 0%',
      '--so-bg-repeat: no-repeat, no-repeat, repeat-x',
      '--so-bg-attachment: scroll, scroll, fixed',
      'background-image: var(--so-bg-image, none)',
      'background-size: var(--so-bg-size, auto)',
      'background-position: var(--so-bg-position, 0% 0%)',
      'background-repeat: var(--so-bg-repeat, repeat)',
      'background-attachment: var(--so-bg-attachment, scroll)'
    ]);
    expect(paintPropertyCss(1)).toBe(
      "@property --so-bg-paint-1 {\n\tsyntax: '<image>';\n\tinherits: false;\n\tinitial-value: linear-gradient(transparent, transparent);\n}\n"
    );
  });

  it('leaves out attachment, origin and clip where nothing uses them, and unsets them where the project does', () => {
    const plain: BackgroundImageValue = { layers: [{ type: 'image', assetId: 'a_grain' }] };
    const decls = backgroundImageDecls(plain, ASSETS);
    expect(decls.some((d) => /attachment|origin|clip/.test(d))).toBe(false);
    // Another rule of the project fixes a picture: this one unsets the list, so it never takes that rule's.
    const unset = backgroundImageDecls(plain, ASSETS, undefined, undefined, false, new Set(['attachment', 'clip']));
    expect(unset).toContain('--so-bg-attachment: initial');
    expect(unset).toContain('--so-bg-clip: initial');
    expect(unset).toContain('background-attachment: var(--so-bg-attachment, scroll)');
    expect(unset).toContain('background-clip: var(--so-bg-clip-all, var(--so-bg-clip, border-box))');
    expect(unset).toContain('-webkit-background-clip: var(--so-bg-clip-all, var(--so-bg-clip, border-box))');
    expect(unset.some((d) => d.includes('origin'))).toBe(false);
    // A layer's own origin and clip, in their lists.
    const boxed = backgroundImageDecls(
      {
        layers: [
          { type: 'color', color: 'red', clip: 'content-box' },
          { type: 'image', assetId: 'a_grain', origin: 'border-box' }
        ]
      },
      ASSETS
    );
    expect(boxed).toContain('--so-bg-origin: padding-box, border-box');
    expect(boxed).toContain('--so-bg-clip: content-box, border-box');
    expect(backgroundExtras({ layers: STACK })).toEqual(new Set(['attachment']));
  });

  it('drops a picture the library no longer has and paints the rest; an empty stack turns off what is beneath', () => {
    const gone = backgroundImageDecls({ layers: [STACK[1], { type: 'image', assetId: 'a_missing' }] }, ASSETS);
    expect(gone).toContain('--so-bg-image: var(--so-bg-paint-0)');
    expect(backgroundImageDecls({ layers: [{ type: 'image', assetId: 'a_missing' }] }, ASSETS)).toEqual([]);
    const off = backgroundImageDecls({ layers: [] }, ASSETS);
    expect(off).toContain('--so-bg-image: initial');
    expect(off).toContain('background-image: var(--so-bg-image, none)');
  });

  it('moves only a stack whose one picture fills the box beneath its overlays', () => {
    expect(movingPicture({ layers: [STACK[0], { type: 'image', assetId: 'a_grain' }] })?.overlays).toEqual([STACK[0]]);
    expect(movingPicture({ layers: STACK })).toBeNull();
    expect(movingPicture({ layers: [{ type: 'image', assetId: 'a_grain', attachment: 'fixed' }] })).toBeNull();
    expect(
      movingPicture({
        layers: [
          { type: 'image', assetId: 'a_dots' },
          { type: 'image', assetId: 'a_grain' }
        ]
      })
    ).toBeNull();
    const moving = backgroundImageDecls({ layers: [STACK[1], { type: 'image', assetId: 'a_grain' }] }, ASSETS, undefined, undefined, true);
    expect(moving).toContain('--so-px-scrim: var(--so-bg-paint-0)');
    expect(moving).toContain('--so-px-image: url("/assets/grain-11112222.png")');
    const still = backgroundImageDecls({ layers: STACK }, ASSETS, undefined, undefined, true);
    expect(still).toContain('--so-px-image: none');
  });

  it('is never read as a filter list (the token check reads a stack for the site colors it names: background-image.test.ts)', () => {
    expect(isFilterValue({ layers: STACK })).toBe(false);
    expect(isFilterValue({ layers: [{ kind: 'blur', amount: '4px' }] })).toBe(true);
  });

  it('reads its top layer for the text over it', () => {
    expect(topOverlay({ layers: [STACK[1], STACK[2]] })).toBe('rgba(0, 0, 0, 0.25)');
    expect(topOverlay({ layers: [STACK[2]] })).toBe('');
    expect(topOverlay({ layers: [STACK[0], STACK[1], STACK[2]] })).toBe('linear-gradient(180deg, transparent, #11224499)');
    expect(topOverlay({ layers: [{ type: 'color', color: 'red' }, STACK[1], STACK[2]] })).toBe('red');
    expect(topOverlay({ layers: [{ type: 'color', color: 'red', clip: 'content-box' }, STACK[2]] })).toBeNull();
  });
});

describe('background clip', () => {
  it('is offered beside the background, and writes the prefixed property and the letters clear for text', () => {
    expect(styleSetFor({ id: 'x', kind: 'text', tag: 'h2', text: '' } as TextNode)).toContain('backgroundClip');
    expect(styleSetFor({ id: 'x', kind: 'element', tag: 'div', children: [] } as ElementNode)).toContain('backgroundClip');
    expect(validateStyleValue('backgroundClip', 'text')).toBeNull();
    expect(validateStyleValue('backgroundClip', 'margin-box')).toMatch(/one of/);
    expect(styleToCss('backgroundClip', 'text')).toEqual([
      '-webkit-background-clip: text',
      'background-clip: text',
      '-webkit-text-fill-color: transparent'
    ]);
    // Any other clip gives the letters their colour back, so a size or state that clips text elsewhere turns it off.
    expect(styleToCss('backgroundClip', 'padding-box')).toEqual([
      '-webkit-background-clip: padding-box',
      'background-clip: padding-box',
      '-webkit-text-fill-color: currentcolor'
    ]);
    expect(cssNames('backgroundImage', { layers: STACK })).toContain('background-attachment');
  });

  it('makes a gradient headline that keeps its clip when a hover gradient paints the background again', () => {
    let s = studio();
    s = set(s, 'n_title', 'background', 'linear-gradient(90deg, #f06, #48f)');
    s = set(s, 'n_title', 'backgroundClip', 'text');
    s = set(s, 'n_title', 'background', 'linear-gradient(90deg, #48f, #f06)', 'base', 'hover');
    const css = generateSiteCss(s);
    const rest = ruleOf(css, 'n_title');
    expect(rest).toContain('-webkit-background-clip: text');
    expect(rest).toContain('background-clip: text');
    expect(rest).toContain('--so-bg-clip-all: text');
    // Registered so a box or link inside never takes the heading's clip.
    expect(css).toContain("@property --so-bg-clip-all {\n\tsyntax: '*';\n\tinherits: false;\n}");
    // The hover's background shorthand resets the clip; the rule paints it again from the element's own.
    const hover = css.slice(css.indexOf(`.${pageNodeClass('n_title')}:where(:hover)`));
    const body = hover.slice(0, hover.indexOf('\n}'));
    expect(body).toMatch(
      /background: linear-gradient\(90deg, #48f, #f06\);[\s\S]*background-clip: var\(--so-bg-clip-all, var\(--so-bg-clip, border-box\)\)/
    );
    // A box inside never takes the heading's clip.
    expect(css).toContain(`:where(.${pageNodeClass('n_title')}) {`);
  });

  it('turns a stronger stack of defaults back from a weaker fixed picture at another size', () => {
    let s = studio();
    s = set(s, 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_grain', attachment: 'fixed' }] });
    s = set(s, 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_grain' }] }, 'phone');
    const css = generateSiteCss(s);
    // Every rule naming the band: the one for all sizes fixes its picture; the phone's own stack, of defaults, unsets it.
    const rules = css
      .split(`.${pageNodeClass('n_band')} {\n`)
      .slice(1)
      .map((r) => r.slice(0, r.indexOf('\n}')));
    const stacks = rules.filter((r) => r.includes('--so-bg-size'));
    expect(stacks).toHaveLength(2);
    expect(stacks[0]).toContain('--so-bg-attachment: fixed');
    expect(stacks[1]).toContain('--so-bg-attachment: initial');
    expect(stacks[1]).toContain('background-attachment: var(--so-bg-attachment, scroll)');
  });
});

describe('a stack as a library use', () => {
  const stacked = () => {
    let s = studio();
    s = set(s, 'n_band', 'backgroundImage', {
      layers: [
        { type: 'image', assetId: 'a_grain', position: '20% 20%' },
        { type: 'color', color: 'rgba(0, 0, 0, 0.3)' },
        { type: 'image', assetId: 'a_grain', position: '80% 80%' },
        { type: 'image', assetId: 'a_dots', position: '10% 90%' }
      ]
    });
    return s;
  };

  it('is one use of each picture it shows, named by its rule', () => {
    const s = stacked();
    expect(assetUsages(s).a_grain).toBe(1);
    expect(assetUsages(s).a_dots).toBe(1);
    const uses = imageUses(s, 'a_grain');
    expect(uses).toHaveLength(1);
    expect(uses[0].target).toEqual({ kind: 'node', owner: owner(s), nodeId: 'n_band', path: ['styles', 'base', 'backgroundImage'] });
  });

  it('replaces every layer showing the picture, keeping each layer’s settings and the others', () => {
    const s = stacked();
    s.assets.assets.a_other = picture('a_other', 'static/assets/other-55556666.png');
    const next = apply(s, [{ type: 'asset.replace', assetId: 'a_grain', withAssetId: 'a_other' }]).state;
    expect(home(next).nodes.n_band.styles?.base?.backgroundImage).toEqual({
      layers: [
        { type: 'image', assetId: 'a_other', position: '20% 20%' },
        { type: 'color', color: 'rgba(0, 0, 0, 0.3)' },
        { type: 'image', assetId: 'a_other', position: '80% 80%' },
        { type: 'image', assetId: 'a_dots', position: '10% 90%' }
      ]
    });
    // The old project is untouched: the replacement wrote a value of its own.
    expect((home(s).nodes.n_band.styles!.base!.backgroundImage as { layers: Array<{ assetId?: string }> }).layers[0].assetId).toBe(
      'a_grain'
    );
  });

  it('refuses removing a picture that only a design option’s stack shows', () => {
    const s = studio();
    const def = {
      ...FOUNDATION_AUTHOR.managed({
        componentId: 'project.banner',
        name: 'Banner',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        description: '',
        properties: {},
        parts: { root: { nodeId: 'root', label: 'Box', styleControls: ['background'] } },
        variantAxes: {
          tone: {
            label: 'Tone',
            default: 'light',
            options: {
              light: { label: 'Light' },
              dark: {
                label: 'Dark',
                styles: {
                  root: {
                    base: {
                      backgroundImage: {
                        layers: [
                          { type: 'color', color: 'red' },
                          { type: 'image', assetId: 'a_dots' }
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        },
        build: (b) => b.el('root', 'div', { name: 'Box' }, [])
      }),
      owner: 'project' as const
    } as ComponentDefinition;
    s.components[def.id] = def;
    expect(assetUsages(s).a_dots).toBe(1);
    expect(() => apply(s, [{ type: 'asset.remove', assetId: 'a_dots' }])).toThrow(/used/);
    expect(imageUses(s, 'a_dots')).toHaveLength(1);
  });

  it('moves the focus of every layer showing a re-cropped picture', () => {
    const s = structuredClone(stacked());
    // The picture turned a quarter: each point moves to where that part of it now sits, across and down.
    moveImageFocus(s, 'a_grain', (p) => ({ x: 100 - p.y, y: p.x }));
    const layers = (home(s).nodes.n_band.styles!.base!.backgroundImage as { layers: BackgroundLayer[] }).layers;
    expect(layers[0]).toEqual({ type: 'image', assetId: 'a_grain', position: '80% 20%' });
    expect(layers[2]).toEqual({ type: 'image', assetId: 'a_grain', position: '20% 80%' });
    // Another picture's focus stays where it was.
    expect(layers[3]).toEqual({ type: 'image', assetId: 'a_dots', position: '10% 90%' });
  });
});

describe('review cases (#4602)', () => {
  it('counts a picture a content value names, even beside a list of its own called layers', () => {
    const s = studio();
    (home(s).nodes.n_band as unknown as Record<string, unknown>).content = { layers: [], cover: { assetId: 'a_dots', alt: 'Dots' } };
    expect(assetUsages(s).a_dots).toBe(1);
    // Even under a name a style takes: only a style rule's value is background layers.
    (home(s).nodes.n_band as unknown as Record<string, unknown>).content = {
      backgroundImage: { layers: [], cover: { assetId: 'a_dots', alt: 'Dots' } }
    };
    expect(assetUsages(s).a_dots).toBe(1);
  });

  it('asks the library of a design only for the pictures its layers show', () => {
    const design = (stack: BackgroundImageValue) =>
      ({
        tree: {
          rootIds: ['root'],
          nodes: { root: { id: 'root', kind: 'element', tag: 'div', children: [], styles: { base: { backgroundImage: stack } } } }
        }
      }) as unknown as ComponentDefinition;
    expect(designHasMedia(design({ layers: [{ type: 'gradient', gradient: 'linear-gradient(#000, #fff)' }] }))).toBe(false);
    expect(designHasMedia(design({ layers: [] }))).toBe(false);
    expect(designHasMedia(design({ layers: [STACK[1], { type: 'image', assetId: 'a_dots' }] }))).toBe(true);
  });

  it('gives every stack its phone and tablet copy, so a rule for all sizes that wins keeps winning there', () => {
    expect(backgroundImageAt({ layers: [STACK[1]] }, ASSETS, 768)).toEqual(['--so-bg-image: var(--so-bg-paint-0)']);
    expect(backgroundImageAt({ layers: [] }, ASSETS, 768)).toEqual(['--so-bg-image: initial']);
    expect(backgroundImageAt({ layers: [] }, ASSETS, 768, undefined, true)).toEqual([
      '--so-bg-image: initial',
      '--so-px-image: none',
      '--so-px-scrim: none'
    ]);
    const css = generateSiteCss(set(studio(), 'n_band', 'backgroundImage', { layers: [STACK[0], STACK[1]] }));
    const phone = css.slice(css.indexOf('@media (max-width: 767.98px)'));
    expect(phone).toContain(`.${pageNodeClass('n_band')} {\n\t\t--so-bg-image: var(--so-bg-paint-0), var(--so-bg-paint-1);`);
    // Each colour and gradient the stylesheet paints is registered.
    expect(css).toContain('@property --so-bg-paint-0 {');
    expect(css).toContain('@property --so-bg-paint-1 {');
  });

  it('keeps a moving picture still on a box whose own clip cuts it to less than the whole box', () => {
    let s = studio();
    s = set(s, 'n_band', 'backgroundImage', { layers: [{ type: 'image', assetId: 'a_grain' }] });
    s = set(s, 'n_band', 'parallax', 'subtle');
    const moving = generateSiteCss(s);
    expect(moving).toContain('background: var(--so-px-off, var(--so-px-image, none))');
    expect(ruleOf(moving, 'n_band')).not.toContain('--so-px-off: none');
    const cut = generateSiteCss(set(s, 'n_band', 'backgroundClip', 'content-box'));
    expect(ruleOf(cut, 'n_band')).toEqual(
      expect.arrayContaining(['--so-bg-clip-all: content-box', '--so-px-off: none', '--so-px-hide: initial'])
    );
    // A box inside with a moving picture of its own turns its layer back on.
    expect(PARALLAX_CSS).toMatch(/:where\(\.so-px\) \{[^}]*--so-px-off: initial;/);
    // The whole box again lets it move; anything that isn't a moving box only carries its clip.
    expect(clipDecls('border-box', true)).toEqual(['--so-bg-clip-all: border-box', '--so-px-off: initial']);
    expect(clipDecls('text', false)).toEqual(['--so-bg-clip-all: text']);
  });

  it("paints a link's clip again after its hover background", () => {
    let s = studio();
    home(s).nodes.n_link = {
      id: 'n_link',
      kind: 'link',
      link: { type: 'url', target: 'https://example.com/' },
      label: 'Sail with us',
      appearance: 'link'
    } as LinkNode;
    home(s).rootIds.push('n_link');
    s = set(s, 'n_link', 'background', 'linear-gradient(90deg, #f06, #48f)');
    s = set(s, 'n_link', 'backgroundClip', 'text');
    s = set(s, 'n_link', 'background', 'linear-gradient(90deg, #48f, #f06)', 'base', 'hover');
    const css = generateSiteCss(s);
    expect(ruleOf(css, 'n_link')).toContain('--so-bg-clip-all: text');
    const hover = css.slice(css.indexOf(`.${pageNodeClass('n_link')}:where(:hover)`));
    // Only the link's own clip: never a box's layer clips around it.
    expect(hover.slice(0, hover.indexOf('\n}'))).toMatch(/background: [^;]+;[\s\S]*background-clip: var\(--so-bg-clip-all, border-box\);/);
  });
});
