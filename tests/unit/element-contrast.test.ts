/**
 * Text an element's own colours make hard to read (#1489): a text colour picked in the Inspector that disappears into
 * its background, and text over a background picture nothing makes readable, each a warning in Project health on the
 * text it is about, at the screen sizes and in the palettes where it happens. Only what is known is measured: the
 * theme's own colours, a placed component's markup and anything this can't read stay quiet.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ElementNode, GraphNode, InstanceNode, ProjectState, ResponsiveStyles, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState, startersFor } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { adviceValidation, blocksSaving, validateState, type Diagnostic } from '@pipeline/validate';
import { bodyPaints, elementContrastDiagnostics, strongest } from '@pipeline/element-contrast';
import { themePropertyRules } from '@engine/theme-layout-rules';
import { scrimColor } from '@shared/scrim-color';
import { effectiveTokens } from '@engine/effective-tokens';
import { defKey } from '@shared/component-paths';

/** The class prefix of the test's card design (`p_card`), as the generator names it. */
const CARD_CLASS = `so-${defKey('p_card')}`;
import type { Rgba } from '@shared/color';
import { ValidationCache } from '@engine/validation-cache';
import { itemOverrideClass } from '@shared/item-styles';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { foundationAs } from './fixtures/packs';

const LOW = 'TEXT_CONTRAST_LOW';
const UNVERIFIED = 'TEXT_CONTRAST_UNVERIFIED';

/** A blank Foundation site with the issue's colours: an acid accent, and cards a warm off-white. */
function fresh(): ProjectState {
  const s = createStarterState('blank', 'Blank', false);
  s.tokens.overrides['color.accent'] = '#d4ff3a';
  s.tokens.overrides['color.surface'] = '#faf9f5';
  return s;
}
const home = (s: ProjectState) => s.pages[s.site.homePageId];
/** A fresh site with the same site styles as `s`. */
const fresh2 = (s: ProjectState) => Object.assign(fresh(), { tokens: structuredClone(s.tokens) });
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

const el = (id: string, styles?: ResponsiveStyles, children: string[] = [], extra: Partial<ElementNode> = {}): ElementNode =>
  ({ id, kind: 'element', tag: 'div', children, ...(styles ? { styles } : {}), ...extra }) as ElementNode;
const text = (id: string, words = 'Fresh bread every morning', styles?: ResponsiveStyles, extra: Partial<TextNode> = {}): TextNode =>
  ({ id, kind: 'text', tag: 'p', text: words, ...(styles ? { styles } : {}), ...extra }) as TextNode;

/** Home holding these nodes, the first placed at the top of the page (inside `into`'s content slot, when given). */
function page(nodes: GraphNode[], s = fresh(), into?: InstanceNode): ProjectState {
  const p = home(s);
  for (const n of nodes) p.nodes[n.id] = n;
  if (into) {
    p.nodes[into.id] = into;
    into.slots = { content: [nodes[0].id] };
    p.rootIds.push(into.id);
  } else p.rootIds.push(nodes[0].id);
  return s;
}
/** A Foundation Section placed on the page, as Insert wraps what it puts at the top of a page. */
const section = (s: ProjectState): InstanceNode => makeInstance(s.components[installComponent(s, 'layout.section')], {}) as InstanceNode;

const contrast = (s: ProjectState): Diagnostic[] => validateState(s).filter((d) => d.code === LOW || d.code === UNVERIFIED);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const setStyle = (s: ProjectState, nodeId: string, scope: string, property: string, value: unknown) =>
  apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId, scope, property, value } as EditOperation]);

/**
 * A background stack (#4602): picture `assetId`, under a colour or gradient layer `overlay` when given, as the old
 * picture-with-scrim value now reads.
 */
const stack = (assetId: string, overlay?: string) => ({
  layers: [
    ...(overlay ? [/^[a-z-]*gradient\(/i.test(overlay) ? { type: 'gradient', gradient: overlay } : { type: 'color', color: overlay }] : []),
    { type: 'image', assetId }
  ]
});

const ACCENT = { token: 'color.accent' };
const CARD = { token: 'color.surface' };
const INK = { token: 'color.text' };

function withPhoto(s: ProjectState): ProjectState {
  s.assets.assets['as_dark'] = {
    id: 'as_dark',
    name: 'Night street',
    file: 'static/assets/night.jpg',
    mime: 'image/jpeg',
    bytes: 1,
    width: 800,
    height: 600,
    hash: 'h',
    kind: 'image',
    createdAt: ''
  } as never;
  return s;
}

describe('text whose own colours disappear into its background (#1489)', () => {
  /** The issue's grid of cards in a section, one card's text set to Accent. */
  const cards = () => {
    const s = fresh();
    const sec = section(s);
    return page(
      [
        el('n_grid', { base: { layout: 'grid', columns: 2 } }, ['n_card1', 'n_card2']),
        el('n_card1', { base: { layout: 'stack', background: CARD, color: ACCENT } }, ['n_title1', 'n_body1']),
        el('n_card2', { base: { layout: 'stack', background: CARD } }, ['n_body2']),
        text('n_title1', 'Sourdough', undefined, { tag: 'h3' }),
        text('n_body1'),
        text('n_body2')
      ],
      s,
      sec
    );
  };

  it('is a warning on each text of the card, saying its ratio and what it needs, inside a placed section', () => {
    const s = cards();
    const found = contrast(s);
    expect(found.map((d) => [d.severity, d.code, d.owner, d.nodeId])).toEqual([
      ['warning', LOW, owner(s), 'n_title1'],
      ['warning', LOW, owner(s), 'n_body1']
    ]);
    expect(found[1].message).toBe(
      `${home(s).title}: The text “Fresh bread every morning” is hard to read: its color has 1.09:1 contrast with the background behind it, and text this size needs at least 4.5:1. Choose a text color or a background that stands further apart.`
    );
    // A heading may be large: it needs only 3:1, and still fails.
    expect(found[0].message).toContain(
      'The text “Sourdough” is hard to read: its color has 1.09:1 contrast with the background behind it, and text even this large needs at least 3:1.'
    );
    expect(found.some(blocksSaving)).toBe(false);
    // The other card, with the theme's text on it, is fine; so is the first once its text is readable.
    expect(contrast(setStyle(s, 'n_card1', 'base', 'color', INK))).toEqual([]);
  });

  it('reads the colour and background from the text itself or the nearest element around it', () => {
    // Text colour on the text, background two levels up.
    let s = page([
      el('n_card', { base: { background: CARD } }, ['n_wrap']),
      el('n_wrap', undefined, ['n_t']),
      text('n_t', undefined, { base: { color: ACCENT } })
    ]);
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
    // A nearer opaque background covers the card's.
    s = page([
      el('n_card', { base: { background: CARD, color: ACCENT } }, ['n_band']),
      el('n_band', { base: { background: { token: 'color.inverse' } } }, ['n_t']),
      text('n_t')
    ]);
    expect(contrast(s)).toEqual([]);
    // A text colour alone is read against the page background, at the top of the page.
    s = page([text('n_t', undefined, { base: { color: ACCENT } })]);
    expect(contrast(s).map((d) => d.message.match(/has ([\d.]+):1/)?.[1])).toEqual(['1.10']);
    // The text's own background is what it sits on: a highlight.
    s = page([
      el('n_card', { base: { background: { token: 'color.inverse' }, color: ACCENT } }, ['n_t']),
      text('n_t', undefined, { base: { background: CARD } })
    ]);
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
    // A card with no colour of its own keeps the colour around it: the theme's ink on a dark card.
    s = page([el('n_card', { base: { background: { token: 'color.inverse' } } }, ['n_t']), text('n_t')]);
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
    // Positioned or moved away from its card, the text may be over anything: not measured.
    s = page([
      el('n_card', { base: { background: CARD, color: ACCENT } }, ['n_t']),
      text('n_t', undefined, { base: { position: 'absolute' } })
    ]);
    expect(contrast(s)).toEqual([]);
    // So may text a transform stack moves (#4600); not one whose every layer is hidden, which moves nothing.
    const stacked = (hidden: boolean) =>
      page([
        el('n_card', { base: { background: CARD, color: ACCENT } }, ['n_t']),
        text('n_t', undefined, { base: { transform: { transforms: [{ kind: 'move', x: '0px', y: '40px', z: '0px', hidden }] } } })
      ]);
    expect(contrast(stacked(false))).toEqual([]);
    expect(contrast(stacked(true)).map((d) => d.nodeId)).toEqual(['n_t']);
    // An inset shadow paints over the card's background.
    s = page([el('n_card', { base: { background: CARD, color: ACCENT, shadow: 'inset 0 0 0 1000px #000' } }, ['n_t']), text('n_t')]);
    expect(contrast(s)).toEqual([]);
  });

  it('reads the colours an element’s style presets give it, under its own (#5388)', () => {
    // The card's background and the text's colour both come from presets.
    const linked = (textColor?: ResponsiveStyles) => {
      const s = page([
        el('n_card', undefined, ['n_t'], { stylePresets: ['sp_surface0'] }),
        text('n_t', undefined, textColor, { stylePresets: ['sp_acidtext'] })
      ]);
      s.tokens.stylePresets = {
        sp_surface0: { name: 'Surface', styles: { background: CARD } },
        sp_acidtext: { name: 'Acid text', styles: { color: ACCENT } }
      };
      return s;
    };
    expect(contrast(linked()).map((d) => d.nodeId)).toEqual(['n_t']);
    // The text's own colour wins over its preset's.
    expect(contrast(linked({ base: { color: INK } }))).toEqual([]);
  });

  it('says the screen sizes and palette where it happens', () => {
    let s = page([el('n_card', { base: { background: CARD }, phone: { color: ACCENT } }, ['n_t']), text('n_t')]);
    expect(contrast(s)[0].message).toMatch(/^[^:]+: On phones, the text “Fresh bread every morning” is hard to read/);
    // Hidden on phones, it never shows to go wrong.
    s = setStyle(s, 'n_t', 'phone', 'hidden', true);
    expect(contrast(s)).toEqual([]);
    // Failing everywhere, but hidden on tablets and desktops and shown again on desktops.
    s = page([el('n_card', { base: { background: CARD, color: ACCENT }, tablet: { hidden: true } }, ['n_t']), text('n_t')]);
    expect(contrast(s).map((d) => d.message.match(/: (On [a-z, ]+?), the /)?.[1])).toEqual(['On phones, desktops and wide screens']);

    // A dark palette visitors can see is checked too: here only it fails.
    s = page([el('n_card', { base: { background: CARD, color: INK } }, ['n_t']), text('n_t')]);
    expect(contrast(s)).toEqual([]);
    s.tokens.colorSchemeMode = 'toggle';
    s.tokens.darkOverrides = { 'color.surface': '#1a1b19', 'color.text': '#222322' };
    expect(contrast(s).map((d) => d.message.replace(/^[^:]+: /, '').slice(0, 65))).toEqual([
      'In the dark palette, the text “Fresh bread every morning” is hard'
    ]);
    // A dark palette visitors never see is not.
    s.tokens.colorSchemeMode = 'single';
    expect(contrast(s)).toEqual([]);
  });

  it('lays a see-through colour over what is beneath it, and measures text that may be large against 3:1', () => {
    // Ink at 10% over the card is nearly the card: ink on it reads well (ink at full strength would be ink on ink).
    let s = page([
      el('n_card', { base: { background: CARD } }, ['n_tint']),
      el('n_tint', { base: { background: { token: 'color.text', alpha: 0.1 } } }, ['n_t']),
      text('n_t', undefined, { base: { color: INK } })
    ]);
    expect(contrast(s)).toEqual([]);
    expect(contrast(setStyle(s, 'n_tint', 'base', 'background', INK)).map((d) => d.nodeId)).toEqual(['n_t']);
    // Muted text a touch too light: 3.5:1 fails body text and passes a heading.
    s = fresh();
    s.tokens.overrides['color.muted'] = '#8a8a86';
    s = page(
      [
        el('n_card', { base: { background: CARD, color: { token: 'color.muted' } } }, ['n_p', 'n_h']),
        text('n_p'),
        text('n_h', 'Big news', undefined, { tag: 'h2' })
      ],
      s
    );
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_p']);
    // Body text at a large size needs only 3:1 too, as does one a large text style sizes.
    expect(contrast(setStyle(s, 'n_p', 'base', 'fontSize', '28px'))).toEqual([]);
    expect(contrast(setStyle(s, 'n_p', 'base', 'textStyle', { token: 'text.h1' }))).toEqual([]);
    // A text style at one size and a font size at another: which wins there is not read, so 3:1 is the bar.
    expect(
      contrast(setStyle(setStyle(s, 'n_p', 'base', 'fontSize', '14px'), 'n_p', 'desktop', 'textStyle', { token: 'text.h1' })).map(
        (d) => d.message.match(/: (On [a-z, ]+?), the /)?.[1]
      )
    ).toEqual(['On phones and tablets']);
    // Where sizes need different minimums, the message gives the higher.
    const mixed = contrast(setStyle(s, 'n_p', 'phone', 'fontSize', '28px'));
    expect(mixed.map((d) => d.message.match(/needs at least ([\d.]+):1/)?.[1])).toEqual(['4.5']);
  });

  it('stays quiet where it can’t know the colours: a component’s own paint, custom CSS, a fade, a container width', () => {
    // Inside a placed code component with no text colour of the page's own, its own stylesheet decides: nothing is
    // measured, though the theme's ink on a dark card would fail at the top of the page. A section Foundation ships is
    // read as it paints (#2200): there it is found.
    let s = fresh();
    s = page([el('n_card', { base: { background: { token: 'color.inverse' } } }, ['n_t']), text('n_t')], s, section(s));
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
    const sec = s.components[(home(s).nodes[home(s).rootIds.at(-1)!] as InstanceNode).definitionId];
    sec.source = `${sec.source}\n`;
    expect(contrast(s)).toEqual([]);
    // A part of the section hidden at some size holds its content: what is placed in it is read where it shows.
    s = fresh();
    const hiding = section(s);
    hiding.overrides = { container: { base: { hidden: true }, desktop: { hidden: false } } };
    expect(
      contrast(page([el('n_card', { base: { background: CARD, color: ACCENT } }, ['n_t']), text('n_t')], s, hiding)).map(
        (d) => d.message.match(/: (On [a-z, ]+?), the /)?.[1]
      )
    ).toEqual(['On desktops and wide screens']);
    // The theme's own colours alone are its pairs' to check, however they read.
    s = fresh();
    s.tokens.overrides['color.text'] = '#f8f8f4';
    expect(contrast(page([el('n_box', undefined, ['n_t']), text('n_t')], s))).toEqual([]);
    const failing = (styles: ResponsiveStyles) =>
      contrast(page([el('n_card', { base: { background: CARD, color: ACCENT }, ...styles }, ['n_t']), text('n_t')]));
    expect(failing({})).toHaveLength(1);
    // Custom CSS that may paint is read only where it applies.
    expect(failing({ desktop: { customCss: 'color: black;' } })[0].message).toMatch(/: On phones and tablets, /);
    expect(failing({ base: { background: CARD, color: ACCENT, customCss: 'box-shadow: inset 0 0 0 99px #000;' } })).toEqual([]);
    expect(failing({ desktop: { backdropBlur: '12px' } })[0].message).toMatch(/: On phones and tablets, /);
    expect(failing({ desktop: { backdropBlur: '0' } })[0].message).not.toMatch(/: On /);
    expect(failing({ desktop: { opacity: 0.8 } })[0].message).toMatch(/: On phones and tablets, /);
    expect(failing({ 'cq-wide': { color: INK } } as ResponsiveStyles)).toEqual([]);
    // Hover styles are not read.
    expect(failing({ 'base:hover': { color: INK } } as ResponsiveStyles)).toHaveLength(1);
    // A colour this can't read.
    expect(
      contrast(page([el('n_card', { base: { background: 'linear-gradient(#fff, #eee)', color: ACCENT } }, ['n_t']), text('n_t')]))
    ).toEqual([]);
  });

  it('stays quiet under a filter or blend that changes the colours, not under one that changes nothing (#4522)', () => {
    const warnings = (styles: Record<string, unknown>) =>
      contrast(
        page([el('n_card', { base: { background: CARD, ...styles } }, ['n_t']), text('n_t', undefined, { base: { color: ACCENT } })])
      ).length;
    const filter = (amount: number) => ({
      filter: {
        layers: [
          { kind: 'brightness', amount },
          { kind: 'grayscale', amount: 0 }
        ]
      }
    });
    expect(warnings({})).toBe(1);
    expect(warnings(filter(1))).toBe(1);
    for (const layer of [
      { kind: 'blur', amount: '0.0px' },
      { kind: 'hue-rotate', amount: 360 }
    ])
      expect(warnings({ filter: { layers: [layer] } }), layer.kind).toBe(1);
    expect(warnings(filter(0.5))).toBe(0);
    expect(warnings({ mixBlendMode: 'multiply' })).toBe(0);
  });

  it('leaves alone text that may not show: empty, bound, conditional, in a collection’s items, or a button', () => {
    const inCard = (...nodes: GraphNode[]) =>
      contrast(page([el('n_card', { base: { background: CARD, color: ACCENT } }, [nodes[0].id]), ...nodes]));
    expect(inCard(text('n_t', '  '))).toEqual([]);
    expect(
      inCard({
        id: 'n_b',
        kind: 'link',
        link: { type: 'url', href: 'https://example.com' },
        label: 'Order',
        appearance: 'primary'
      } as unknown as GraphNode)
    ).toEqual([]);
    expect(inCard(text('n_t', undefined, undefined, { when: { $entry: 'title' } } as never))).toEqual([]);
    expect(inCard(text('n_t', undefined, undefined, { unless: { $entry: 'title' } } as never))).toEqual([]);
    expect(
      inCard(
        { id: 'n_loop', kind: 'repeat', list: { $query: { collection: 'posts' } }, children: ['n_t'] } as unknown as GraphNode,
        text('n_t')
      )
    ).toEqual([]);
    expect(inCard(text('n_t', { $entry: 'title' } as never))).toEqual([]);
    expect(inCard(text('n_t'))).toHaveLength(1);
  });

  it('reads the header and footer while a page shows them', () => {
    const s = fresh();
    const header = s.site.shell.header;
    header.nodes.n_bar = el('n_bar', { base: { background: CARD, color: ACCENT } }, ['n_t']);
    header.nodes.n_t = text('n_t', 'Call us');
    header.rootIds.push('n_bar');
    expect(contrast(s).map((d) => [d.owner, d.nodeId])).toEqual([[{ kind: 'shell', id: 'header' }, 'n_t']]);
    for (const p of Object.values(s.pages)) p.showHeader = false;
    expect(contrast(s)).toEqual([]);
  });
});

describe('text over a background picture (#1489)', () => {
  const photo = (scrim?: string, color: unknown = INK) =>
    page(
      [
        el('n_hero', { base: { layout: 'stack', backgroundImage: stack('as_dark', scrim), color } as never }, ['n_t']),
        text('n_t', 'Open late')
      ],
      withPhoto(fresh())
    );

  it('is a warning that it needs checking when the picture has no overlay', () => {
    const s = photo();
    const [d, ...rest] = contrast(s);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ severity: 'warning', code: UNVERIFIED, owner: owner(s), nodeId: 'n_t' });
    expect(d.message).toBe(
      `${home(s).title}: The text “Open late” sits on a background picture with no overlay, so its contrast can’t be measured, and text is hard to read wherever the picture is close to its color. Add an overlay to the picture (Darken, say), or check that the text reads well across it.`
    );
    // Even with the theme's own text colour on it.
    expect(
      contrast(
        page([el('n_hero', { base: { backgroundImage: stack('as_dark') } as never }, ['n_t']), text('n_t')], withPhoto(fresh()))
      ).map((d) => d.code)
    ).toEqual([UNVERIFIED]);
    // A card on the picture covers it; a nearly opaque one is measured over every colour the picture may have.
    const onCard = (background: unknown, color: unknown = INK) =>
      contrast(
        page(
          [
            el('n_hero', { base: { backgroundImage: stack('as_dark') } as never }, ['n_card']),
            el('n_card', { base: { background, color } as never }, ['n_t']),
            text('n_t')
          ],
          withPhoto(fresh())
        )
      );
    expect(onCard(CARD)).toEqual([]);
    expect(onCard('rgb(0 0 0 / 95%)', '#ffffff')).toEqual([]);
    expect(onCard('rgb(0 0 0 / 40%)', '#ffffff').map((d) => d.code)).toEqual([UNVERIFIED]);
    // A transparent card over it leaves the picture unmeasured.
    expect(onCard('transparent').map((d) => d.message.includes('with no overlay'))).toEqual([true]);
    // The card's own colour sits under its picture, which still needs checking.
    expect(
      contrast(
        page(
          [
            el('n_hero', { base: { background: '#000000', backgroundImage: stack('as_dark'), color: '#ffffff' } as never }, ['n_t']),
            text('n_t')
          ],
          withPhoto(fresh())
        )
      ).map((d) => d.code)
    ).toEqual([UNVERIFIED]);
    // A picture the site can't show (a file it can't serve) paints nothing.
    const broken = withPhoto(fresh());
    broken.assets.assets.as_dark.file = 'static/assets/night photo.jpg';
    expect(contrast(page([el('n_hero', { base: { backgroundImage: stack('as_dark') } as never }, ['n_t']), text('n_t')], broken))).toEqual(
      []
    );
    // Nor does one on desktops that the site can't show: the picture set for every size may still be there, under its overlay.
    const both = withPhoto(fresh());
    both.assets.assets.as_bad = { ...both.assets.assets.as_dark, id: 'as_bad', file: 'static/assets/bad name.jpg' };
    const hero = {
      base: { background: '#ffffff', color: '#ffffff', backgroundImage: stack('as_dark', '#000000') },
      desktop: { backgroundImage: stack('as_bad', '#000000') }
    };
    expect(contrast(page([el('n_hero', hero as never, ['n_t']), text('n_t')], both))).toEqual([]);
  });

  it('checks the text against its overlay: a solid one exactly, a see-through one over both light and dark parts', () => {
    expect(contrast(photo('#111111', { token: 'color.on-inverse' }))).toEqual([]);
    expect(contrast(photo('#111111')).map((d) => d.code)).toEqual([LOW]);
    // White on Darken strongly reads well over any picture; on Darken, the light parts of a picture can show through.
    expect(contrast(photo('rgba(0, 0, 0, 0.65)', '#ffffff'))).toEqual([]);
    const [d] = contrast(photo('rgba(0, 0, 0, 0.45)', '#ffffff'));
    expect(d.code).toBe(UNVERIFIED);
    expect(d.message).toContain(
      'sits on a background picture that shows through the color over it, so where the picture is light it has as little as 3.35:1 contrast, and text this size needs at least 4.5:1.'
    );
    // Black text on a light overlay: the picture's dark parts are the ones to check.
    expect(contrast(photo('rgba(255, 255, 255, 0.75)', '#000000'))).toEqual([]);
    expect(contrast(photo('rgba(255, 255, 255, 0.45)', '#000000'))[0].message).toContain(
      'where the picture is dark it has as little as 4.4'
    );
    // Gray text on a light overlay matches some part of any picture, see-through or not.
    expect(contrast(photo('rgba(0, 0, 0, 0.1)', '#777777'))[0].message).toContain(
      'where the picture is close to the text’s color it has as little as 1.00:1'
    );
    expect(contrast(photo('rgba(0, 0, 0, 0.1)', 'rgba(119, 119, 119, 0.95)'))[0].message).toContain(
      'where the picture is close to the text’s color it has as little as 1.0'
    );
    // See-through text is measured over grounds the picture can give: never below what any of them makes.
    expect(contrast(photo('rgba(255, 0, 0, 0.99)', 'rgba(0, 147, 0, 0.5)'))[0].message).toMatch(/as little as 1\.(7|8)\d:1/);
    // A see-through card over a gradient overlay: what shows through can't be measured.
    const overGradient = page(
      [
        el('n_hero', { base: { backgroundImage: stack('as_dark', 'linear-gradient(#000000, #111111)') } } as never, ['n_card']),
        el('n_card', { base: { background: 'rgb(0 0 0 / 40%)', color: '#ffffff' } }, ['n_t']),
        text('n_t')
      ],
      withPhoto(fresh())
    );
    expect(contrast(overGradient).map((d) => d.message.includes('with a gradient overlay'))).toEqual([true]);
    // A gradient overlay can't be measured.
    expect(contrast(photo('linear-gradient(to bottom, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))', '#ffffff'))[0].message).toContain(
      'with a gradient overlay, so its contrast can’t be measured'
    );
  });

  it('asks for light text under an overlay that darkens the picture, not a stronger overlay (#4089)', () => {
    // The theme's dark text under Darken: no strength of a black overlay makes it readable.
    const [d, ...rest] = contrast(photo('rgba(0, 0, 0, 0.45)', '#191a18'));
    expect(rest).toEqual([]);
    expect(d.code).toBe(UNVERIFIED);
    expect(d.message).toContain(
      'where the picture is close to the text’s color it has as little as 1.00:1 contrast, and text this size needs at least 4.5:1. A stronger overlay won’t make this text readable, since it takes what’s behind the text toward a dark color: choose a light text color, and check that the text reads well across the picture.'
    );
    expect(d.message).not.toContain('Make the overlay stronger');
    // Light text under an overlay that lightens the picture: the other way round.
    expect(contrast(photo('rgba(255, 255, 255, 0.6)', '#eeeeee'))[0].message).toContain(
      'since it takes what’s behind the text toward a light color: choose a dark text color,'
    );
    // A see-through card laid over the overlay: white text on a light wash over Darken, which a stronger overlay helps.
    const card = page(
      [
        el('n_hero', { base: { backgroundImage: stack('as_dark', 'rgba(0, 0, 0, 0.45)') } } as never, ['n_card']),
        el('n_card', { base: { background: 'rgb(255 255 255 / 35%)', color: '#ffffff' } }, ['n_t']),
        text('n_t')
      ],
      withPhoto(fresh())
    );
    expect(contrast(card)[0].message).toContain('Make the overlay stronger, or check that the text reads well across the picture.');
    // Dark text on a see-through dark card over Darken: a stronger overlay still leaves it on black.
    const darkCard = page(
      [
        el('n_hero', { base: { backgroundImage: stack('as_dark', 'rgba(0, 0, 0, 0.45)') } } as never, ['n_card']),
        el('n_card', { base: { background: 'rgb(0 0 0 / 20%)', color: '#191a18' } }, ['n_t']),
        text('n_t')
      ],
      withPhoto(fresh())
    );
    expect(contrast(darkCard)[0].message).toContain('toward a dark color: choose a light text color');
    // Light text on a light see-through card over Darken: a stronger overlay takes what's behind it toward the card's
    // light wash over black, not toward black.
    const lightCard = page(
      [
        el('n_hero', { base: { backgroundImage: stack('as_dark', 'rgba(0, 0, 0, 0.45)') } } as never, ['n_card']),
        el('n_card', { base: { background: 'rgb(255 255 255 / 65%)', color: '#eeeeee' } }, ['n_t']),
        text('n_t')
      ],
      withPhoto(fresh())
    );
    expect(contrast(lightCard)[0].message).toContain('toward a light color: choose a dark text color');
    // An overlay that follows the page's colour, light in one palette and dark in the other: gray text calls for dark
    // text in one and a stronger overlay in the other, so the advice says neither alone.
    const both = photo('color-mix(in srgb, var(--so-color-background) 45%, transparent)', '#888888');
    both.tokens.colorSchemeMode = 'toggle';
    both.tokens.darkOverrides = { 'color.background': '#111311' };
    const [mixed, ...others] = contrast(both);
    expect(others).toEqual([]);
    expect(mixed.message).toContain(
      'Choose a text color that stands further apart from the overlay’s color, or make the overlay stronger where that helps, and check that the text reads well across the picture.'
    );
    // Text a stronger overlay would make readable keeps that advice: light text on Darken, gray a full black reaches.
    for (const [scrim, color] of [
      ['rgba(0, 0, 0, 0.45)', '#ffffff'],
      ['rgba(0, 0, 0, 0.1)', '#777777'],
      ['rgba(255, 255, 255, 0.45)', '#000000']
    ])
      expect(contrast(photo(scrim, color))[0].message).toContain(
        'Make the overlay stronger, or check that the text reads well across the picture.'
      );
  });
});

describe('text over a picture whose overlay follows a site colour (#2330)', () => {
  const FADE = 'color-mix(in srgb, var(--so-color-background) 75%, transparent)';
  const photo = (scrim: string, color: unknown) =>
    page(
      [
        el('n_hero', { base: { layout: 'stack', backgroundImage: stack('as_dark', scrim), color } as never }, ['n_t']),
        text('n_t', 'Open late')
      ],
      withPhoto(fresh())
    );
  /** The picture with this overlay and the site's own text colour, on a site whose visitors can switch to dark. */
  const switchable = (scrim: string) => {
    const s = page(
      [
        el('n_hero', { base: { layout: 'stack', backgroundImage: stack('as_dark', scrim), color: { token: 'color.text' } } as never }, [
          'n_t'
        ]),
        text('n_t', 'Open late')
      ],
      withPhoto(fresh())
    );
    s.tokens.colorSchemeMode = 'toggle';
    s.tokens.darkOverrides = { 'color.background': '#111111', 'color.text': '#f5f5f5' };
    return s;
  };

  it('measures it in each palette, as that palette paints it', () => {
    expect(contrast(switchable(FADE))).toEqual([]);
    // The fixed white overlay it replaces reads in light, and fails once the dark palette turns the text light.
    expect(contrast(switchable('rgba(255, 255, 255, 0.75)')).map((d) => d.message.replace(/^[^:]+: /, '').slice(0, 19))).toEqual([
      'In the dark palette'
    ]);
  });

  it('mixes as CSS Color 5 does: shares scaled to their total, alpha premultiplied, a total under 100% see-through', () => {
    const tokens = effectiveTokens(fresh());
    const near = (got: Rgba | null, want: Rgba) =>
      expect(got && [got.r, got.g, got.b, got.a].map((v, i) => Math.abs(v - [want.r, want.g, want.b, want.a][i]) < 0.01)).toEqual([
        true,
        true,
        true,
        true
      ]);
    // 40% and 60% of the half: weights 0.2 and 0.15, red 4/7 and blue 3/7 of the mix, at 0.35 scaled by the 50% total.
    near(scrimColor('color-mix(in srgb, rgb(255 0 0 / 0.5) 20%, rgb(0 0 255 / 0.25) 30%)', tokens), {
      r: (255 * 4) / 7,
      g: 0,
      b: (255 * 3) / 7,
      a: 0.175
    });
    // A missing share is what the other leaves; two over 100% scale down to it, with no alpha gained.
    near(scrimColor('color-mix(in srgb, #ff0000 0%, #0000ff)', tokens), { r: 0, g: 0, b: 255, a: 1 });
    near(scrimColor('color-mix(in srgb, #ff0000 80%, #0000ff 80%)', tokens), { r: 127.5, g: 0, b: 127.5, a: 1 });
    near(scrimColor('color-mix(in oklch, transparent 30%, #000000)', tokens), { r: 0, g: 0, b: 0, a: 0.7 });
    // A site colour as this palette has it, and nothing for one a scrim can't follow or a colour outside srgb's gamut.
    near(scrimColor('color-mix(in srgb, var(--so-color-surface) 50%, transparent)', tokens), { r: 0xfa, g: 0xf9, b: 0xf5, a: 0.5 });
    expect(scrimColor('var(--so-color-nowhere)', tokens)).toBeNull();
    expect(scrimColor('color-mix(in srgb, oklch(65% 0.25 270), black)', tokens)).toBeNull();
    expect(scrimColor('color-mix(in srgb, hsl(0 200% 50%), rgb(50% 50% 50%))', tokens)).toBeNull();
    expect(scrimColor('color-mix(in srgb, rgb(300 0 0), black)', tokens)).toBeNull();
    near(scrimColor('color-mix(in srgb, rgb(100% 0 0), black)', tokens), { r: 127.5, g: 0, b: 0, a: 1 });
  });

  it('works out a mix with transparent in any space and two colours in srgb, and leaves other mixes unmeasured', () => {
    expect(contrast(photo('color-mix(in srgb, #000000 50%, #222222)', '#ffffff'))).toEqual([]);
    expect(contrast(photo('color-mix(in oklab, transparent, #000000 65%)', '#ffffff'))).toEqual([]);
    // Half black is Darken's 45% and a bit: light parts of the picture still show through.
    expect(contrast(photo('color-mix(in srgb, #000000 50%, transparent)', '#ffffff')).map((d) => d.code)).toEqual([UNVERIFIED]);
    expect(contrast(photo('color-mix(in oklch, #000000, #222222)', '#ffffff')).map((d) => d.code)).toEqual([UNVERIFIED]);
    expect(contrast(photo('oklch(0.1 0 0)', '#ffffff'))).toEqual([]);
  });
});

describe('the check as Project health runs it', () => {
  it('starts a page from the theme’s colours only when its body rule paints with them alone', () => {
    const ok = 'body { margin: 0; background: var(--so-color-background); color: var( --so-color-text ); }';
    expect(bodyPaints(ok)).toBe(true);
    expect(bodyPaints('/* body */ ' + ok)).toBe(true);
    expect(bodyPaints('body { background: var(--so-color-background); background-color: #000; color: var(--so-color-text); }')).toBe(false);
    expect(bodyPaints(`${ok} @media (prefers-color-scheme: dark) { body { background: #000; } }`)).toBe(false);
    expect(bodyPaints('main body { background: var(--so-color-background); color: var(--so-color-text); }')).toBe(false);
    expect(bodyPaints('body { color: var(--so-color-text); }')).toBe(false);
    expect(bodyPaints('@media screen { body { background: var(--so-color-background); color: var(--so-color-text); } }')).toBe(false);
    expect(bodyPaints('body { background: #000 !important; background: var(--so-color-background); color: var(--so-color-text); }')).toBe(
      false
    );
    expect(
      bodyPaints(
        'body { background: var(--so-color-background); color: var(--so-color-text); @media (prefers-color-scheme: dark) { background: #000; } }'
      )
    ).toBe(false);
    expect(bodyPaints('body { background: var(--so-color-BACKGROUND); color: var(--so-color-text); }')).toBe(false);
    expect(
      bodyPaints('body { --label: "x; background: var(--so-color-background)"; background: #000; color: var(--so-color-text); }')
    ).toBe(false);
    // Read in one pass: a long stylesheet with no braces at its end is quick.
    const started = performance.now();
    expect(bodyPaints(`${ok}${'@layer a, b, c;'.repeat(40_000)}`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('measures rich text holding a heading against 3:1', () => {
    const s = fresh();
    s.tokens.overrides['color.muted'] = '#888888';
    const rich = (blocks: unknown) => ({ id: 'n_t', kind: 'text', tag: 'div', rich: true, text: blocks }) as unknown as TextNode;
    const card = { base: { background: '#ffffff', color: { token: 'color.muted' } } };
    expect(contrast(page([el('n_card', card, ['n_t']), rich([{ type: 'h3', spans: [{ text: 'Opening hours' }] }])], s))).toEqual([]);
    expect(
      contrast(page([el('n_card', card, ['n_t']), rich([{ type: 'p', spans: [{ text: 'Opening hours' }] }])], fresh2(s))).map((d) => d.code)
    ).toEqual([LOW]);
  });

  it('measures an inherited bold weight as unknown once a text style and a size meet', () => {
    const s = fresh();
    s.tokens.overrides['color.muted'] = '#888888';
    const card = {
      base: { background: '#ffffff', color: { token: 'color.muted' }, textStyle: { token: 'text.h3' }, fontSize: '24px', fontWeight: '700' }
    };
    // #888 on white is 3.54:1: a 20px paragraph that may be bold needs only 3:1.
    expect(contrast(page([el('n_card', card as never, ['n_t']), text('n_t', undefined, { base: { fontSize: '20px' } })], s))).toEqual([]);
  });

  it('finds nothing in any starter of any theme', () => {
    for (const theme of listThemes())
      for (const starter of startersFor(theme.id))
        expect(contrast(createStarterState(starter.id, 'Site', false, theme.id)), `${theme.id} ${starter.id}`).toEqual([]);
  });

  it('is advice: kept by the validation cache for pages that did not change, and left out of what a save checks', () => {
    let s = page([el('n_card', { base: { background: CARD, color: ACCENT } }, ['n_t']), text('n_t')]);
    s = apply(s, [{ type: 'page.create', title: 'About', route: '/about' } as EditOperation]);
    const other = s.pages[Object.keys(s.pages).find((id) => id !== s.site.homePageId)!];
    other.nodes.n_other = text('n_other');
    other.rootIds.push('n_other');
    expect(validateState(s, { sectionLinks: false }).filter((d) => d.code === LOW)).toEqual([]);
    const cache = new ValidationCache();
    const low = (st: ProjectState) => adviceValidation(st, cache)[1].find((d) => d.code === LOW);
    const before = low(s);
    expect(before).toBeDefined();
    expect(before).toEqual(elementContrastDiagnostics(s)[0]);
    // Another page's content edited: the home page's finding is the very one kept.
    const about = Object.keys(s.pages).find((id) => id !== s.site.homePageId)!;
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: { kind: 'page', id: about },
        nodeId: 'n_other',
        scope: 'base',
        property: 'color',
        value: INK
      } as EditOperation
    ]);
    expect(low(s)).toBe(before);
    // A site style the text uses changed: worked out again, and gone once readable.
    s = apply(s, [{ type: 'token.set', tokenId: 'color.accent', value: '#14181a' } as EditOperation]);
    expect(low(s)).toBeUndefined();
    expect(adviceValidation(s, cache)).toStrictEqual(adviceValidation(structuredClone(s)));
  });
});

describe('text in a placed managed component’s own design (#1893)', () => {
  /** The issue's card: a pale background and a 16px regular heading whose colour is a site style property. */
  function managedCard(s: ProjectState): ComponentDefinition {
    const def = {
      schemaVersion: 1,
      id: 'p_card',
      componentId: 'p_card',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Notice card',
      description: '',
      category: 'content',
      tags: [],
      properties: { headingColor: { type: 'token', label: 'Heading color', tokenGroup: 'color', default: { token: 'color.text' } } },
      parts: {},
      tree: {
        rootIds: ['d_root'],
        nodes: {
          d_root: el('d_root', { base: { background: '#f6f9ff' } }, ['d_title']),
          d_title: text(
            'd_title',
            'Opening hours',
            { base: { color: { $prop: 'headingColor' }, fontSize: '16px', fontWeight: '400' } },
            { tag: 'h2' }
          )
        }
      }
    } as unknown as ComponentDefinition;
    s.components[def.id] = def;
    return def;
  }
  const placed = (s: ProjectState, id: string, token: string): InstanceNode => ({
    ...makeInstance(managedCard(s), { headingColor: { token } }),
    id
  });
  function issue(): ProjectState {
    const s = fresh();
    s.tokens.overrides['color.accent'] = '#d28226';
    s.tokens.overrides['color.brand'] = '#762752';
    const p = home(s);
    for (const inst of [placed(s, 'n_weak', 'color.accent'), placed(s, 'n_strong', 'color.brand')]) {
      p.nodes[inst.id] = inst;
      p.rootIds.push(inst.id);
    }
    return s;
  }

  it('warns on the placement whose chosen colour is too faint, naming its colour control, and not on the readable one', () => {
    const s = issue();
    const found = contrast(s);
    expect(found.map((d) => [d.severity, d.code, d.owner, d.nodeId])).toEqual([['warning', LOW, owner(s), 'n_weak']]);
    expect(found[0].message).toContain('2.86:1');
    expect(found[0].message).toContain('4.5:1');
    expect(found[0].message).toContain('Heading color');
    expect(destinationForDiagnostic(s, found[0])).toEqual({ kind: 'prop', owner: owner(s), nodeId: 'n_weak', prop: 'headingColor' });
  });

  it('names the heading and the placement, and asks for another of its property', () => {
    const [d] = contrast(issue());
    expect(d.message).toBe(
      `${home(issue()).title}: The text “Opening hours” in “Notice card” is hard to read: its color has 2.86:1 contrast with the background behind it, and text this size needs at least 4.5:1. Choose another Heading color for this placement, one that stands further apart from the background.`
    );
    expect(d.prop).toBe('headingColor');
    expect(d.site).toBe(JSON.stringify(['n_weak', 'd_title', 'low']));
  });

  it('follows the property’s default, and a placement’s own colour beats it with no property to point to', () => {
    let s = issue();
    // With no colour of its own, the placement shows the property's default: faint here, and named as its control.
    delete (home(s).nodes.n_weak as InstanceNode).props.headingColor;
    (s.components.p_card.properties.headingColor as { default: { token: string } }).default = { token: 'color.accent' };
    expect(contrast(s).map((d) => [d.nodeId, d.prop, d.message.match(/has ([\d.]+):1/)?.[1]])).toEqual([
      ['n_weak', 'headingColor', '2.86']
    ]);
    // A readable default is fine.
    (s.components.p_card.properties.headingColor as { default: { token: string } }).default = { token: 'color.text' };
    expect(contrast(s)).toEqual([]);
    // The placement's own text colour on the heading wins over the design's: the finding names no property.
    s = issue();
    const def = s.components.p_card;
    def.parts = { title: { nodeId: 'd_title', label: 'Title' } } as never;
    (home(s).nodes.n_strong as InstanceNode).overrides = { title: { base: { color: '#d28226' } } };
    const found = contrast(s);
    expect(found.map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    expect(found[1].prop).toBeUndefined();
    expect(found[1].message).toMatch(/Choose a text color or a background that stands further apart\.$/);
    // Its row leads to that colour, in the Style of the part it is set on (#2150).
    expect(destinationForDiagnostic(s, found[1])).toEqual({
      kind: 'style',
      owner: owner(s),
      nodeId: 'n_strong',
      partId: 'title',
      prop: 'color'
    });
  });

  it('points to the background’s property when that is what the placement chose', () => {
    const s = fresh();
    s.tokens.overrides['color.surface'] = '#2a2a2a';
    const def = managedCard(s);
    def.properties.cardColor = { type: 'token', label: 'Card color', tokenGroup: 'color', default: { token: 'color.background' } } as never;
    def.tree!.nodes.d_root.styles = { base: { background: { $prop: 'cardColor' } } } as never;
    def.tree!.nodes.d_title.styles = { base: { color: '#333333', fontSize: '16px' } };
    const inst = { ...makeInstance(def, { cardColor: { token: 'color.surface' } }), id: 'n_dark' };
    home(s).nodes.n_dark = inst;
    home(s).rootIds.push('n_dark');
    const [d] = contrast(s);
    expect(d.prop).toBe('cardColor');
    expect(d.message).toMatch(/Choose another Card color for this placement, one that stands further apart from the text color\.$/);
    expect(destinationForDiagnostic(s, d)).toEqual({ kind: 'prop', owner: owner(s), nodeId: 'n_dark', prop: 'cardColor' });
  });

  it('reads each of a list’s items, with an item’s own styles, and leaves out what a condition hides', () => {
    const s = fresh();
    s.tokens.overrides['color.accent'] = '#d28226';
    const def = managedCard(s);
    def.properties.notes = {
      type: 'list',
      label: 'Notes',
      itemLabel: 'Note',
      fields: { words: { type: 'string', label: 'Words', default: '' } },
      default: []
    } as never;
    def.properties.showNotes = { type: 'boolean', label: 'Show notes', default: true } as never;
    def.parts = { note: { nodeId: 'd_note', label: 'Note' } } as never;
    Object.assign(def.tree!.nodes, {
      d_list: { id: 'd_list', kind: 'repeat', list: { $prop: 'notes' }, children: ['d_note'], when: { $prop: 'showNotes' } },
      d_note: text('d_note', '', { base: { color: { token: 'color.accent' }, fontSize: '16px' } }, { text: { $item: 'words' } as never })
    });
    (def.tree!.nodes.d_root as ElementNode).children.push('d_list');
    const inst = { ...makeInstance(def, {}), id: 'n_notes' };
    inst.props.notes = [
      { id: 'i3', words: '' },
      { id: 'i2', words: 'Open late Fridays' },
      { id: 'i1', words: 'Closed Mondays' },
      { id: 'i4', words: 'Closed on holidays' }
    ];
    inst.itemOverrides = { note: { list: 'notes', items: { i2: { base: { color: '#333333' } } } } } as never;
    home(s).nodes.n_notes = inst;
    home(s).rootIds.push('n_notes');
    const found = contrast(s);
    // Two items are faint; one has a readable colour of its own; one says nothing. Each finding is its item's, by ID.
    const sites = [JSON.stringify(['n_notes', 'd_note', ['i1'], 'low']), JSON.stringify(['n_notes', 'd_note', ['i4'], 'low'])];
    expect(found.map((d) => d.site)).toEqual(sites);
    expect(found[0].message).toContain('The text “Closed Mondays” in “Notice card”');
    // Reordered, the items keep their findings.
    (home(s).nodes.n_notes as InstanceNode).props.notes = [...(inst.props.notes as unknown[])].reverse();
    expect(
      contrast(s)
        .map((d) => d.site)
        .sort()
    ).toEqual(sites);
    // Its own colour is the design's, not a property's: nothing to point to but the placement.
    expect(found[0].prop).toBeUndefined();
    // A theme rule naming the class the first item's own styles give it may repaint it: not measured.
    (home(s).nodes.n_notes as InstanceNode).itemOverrides!.note.items.i1 = { base: { fontWeight: '400' } };
    expect(contrast(s)).toHaveLength(2);
    const packs = listThemes();
    const theme = getTheme(s.site.themeId);
    registerPacks(
      packs.map((p) =>
        p.id === theme.id
          ? { ...p, baseCss: `${p.baseCss}\n.${itemOverrideClass('n_notes', 'note', 'i1')} { color: #111 !important; }` }
          : p
      )
    );
    try {
      expect(contrast(s).map((d) => d.site)).toEqual([sites[1]]);
    } finally {
      registerPacks(packs);
    }
    (home(s).nodes.n_notes as InstanceNode).props.showNotes = false;
    expect(contrast(s)).toEqual([]);
  });

  it('reads what the page put in its slot on the design’s background, at each place the design shows it', () => {
    let s = fresh();
    const def = managedCard(s);
    def.slots = { content: { label: 'Content' } } as never;
    def.tree!.nodes.d_slot = { id: 'd_slot', kind: 'slot', slot: 'content' } as never;
    (def.tree!.nodes.d_root as ElementNode).children.push('d_slot');
    const inst = { ...makeInstance(def, {}), id: 'n_holder' } as InstanceNode;
    s = page([text('n_t', undefined, { base: { color: '#c0c8d8' } })], s, inst);
    expect(contrast(s).map((d) => [d.nodeId, d.site])).toEqual([['n_t', JSON.stringify(['n_t', 'low'])]]);
    // Shown first on a dark band, where it reads, then on the pale card, where it does not: still found.
    s.components.p_card.tree!.nodes.d_band = el('d_band', { base: { background: '#111111' } }, ['d_slot2']);
    s.components.p_card.tree!.nodes.d_slot2 = { id: 'd_slot2', kind: 'slot', slot: 'content' } as never;
    (s.components.p_card.tree!.nodes.d_root as ElementNode).children.unshift('d_band');
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
  });

  it('leaves alone what UI state decides, and reads a design in a section’s content as Insert places it', () => {
    // Behind a state its buttons change, the heading may not be what shows: not read.
    let s = issue();
    s.components.p_card.tree!.nodes.d_title.unless = { $state: 'open' } as never;
    expect(contrast(s)).toEqual([]);
    // A comparison with the words "$state" reads a property, not the state: read.
    s = issue();
    s.components.p_card.properties.label = { type: 'string', label: 'Label', default: '$state' } as never;
    s.components.p_card.tree!.nodes.d_title.when = { ref: { $prop: 'label' }, eq: '$state' } as never;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    // Insert puts a component at the top of a page into a Foundation Section, a code component that shows its content.
    s = fresh();
    s.tokens.overrides['color.accent'] = '#d28226';
    const card = { ...makeInstance(managedCard(s), { headingColor: { token: 'color.accent' } }), id: 'n_card' } as InstanceNode;
    s = page([card], s, section(s));
    expect(s.components[(home(s).nodes[home(s).rootIds.at(-1)!] as InstanceNode).definitionId].kind).toBe('code');
    expect(contrast(s).map((d) => [d.nodeId, d.prop])).toEqual([['n_card', 'headingColor']]);
  });

  it('stays quiet where a theme rule may paint the design’s heading', () => {
    const packs = listThemes();
    const s = issue();
    const theme = getTheme(s.site.themeId);
    registerPacks(
      packs.map((p) => (p.id === theme.id ? { ...p, baseCss: `${p.baseCss}\n.${CARD_CLASS}__d_title { color: #111 !important; }` } : p))
    );
    try {
      expect(contrast(s)).toEqual([]);
    } finally {
      registerPacks(packs);
    }
    expect(contrast(issue())).toHaveLength(1);
  });

  it('stays quiet where the site’s own stylesheet may paint or size the design’s text', () => {
    // The author's CSS loaded last repaints the heading: not measured.
    let s = issue();
    s.site.globalCss = `.${CARD_CLASS}__d_title { color: #111 !important; }`;
    expect(contrast(s)).toEqual([]);
    // #888 on the pale card is 3.3:1: too little for 16px text, enough once a rule may make it large.
    s = issue();
    s.tokens.overrides['color.brand'] = '#888888';
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    s.site.globalCss = `.${CARD_CLASS}__d_title { font-size: 32px !important; }`;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    // A plain rule by tag sizes only text no rule of its own sizes: the design's 16px still needs 4.5:1.
    s.site.globalCss = 'h2 { font-size: 32px; }';
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
  });

  it('gives a theme rule the classes the markup carries, in their order, for the option chosen', () => {
    const packs = listThemes();
    const s = issue();
    const def = s.components.p_card;
    // Options of a first axis style only the root; the second's option styles the heading, which carries its class.
    def.variantAxes = {
      tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain', styles: { d_root: { base: { padding: '8px' } } } } } },
      size: {
        label: 'Size',
        default: 'large',
        options: {
          large: { label: 'Large', styles: { d_title: { base: { letterSpacing: '0' } } } },
          small: { label: 'Small', styles: { d_title: { base: { letterSpacing: '1px' } } } }
        }
      }
    } as never;
    (home(s).nodes.n_weak as InstanceNode).variants = { size: 'small' };
    const theme = getTheme(s.site.themeId);
    const withRule = (rule: string, check: () => void) => {
      registerPacks(packs.map((p) => (p.id === theme.id ? { ...p, baseCss: `${p.baseCss}\n${rule}` } : p)));
      try {
        check();
      } finally {
        registerPacks(packs);
      }
    };
    withRule(`[class^="${CARD_CLASS}__d_title ${CARD_CLASS}--size-small"] { color: #111 !important; }`, () =>
      expect(contrast(s)).toEqual([])
    );
    // The default option's class is not the one it carries.
    withRule(`[class^="${CARD_CLASS}__d_title ${CARD_CLASS}--size-large"] { color: #111 !important; }`, () =>
      expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak'])
    );
    expect(contrast(s)).toHaveLength(1);
  });

  it('reads nothing the page put in a slot the design never shows where it can be read', () => {
    let s = fresh();
    const def = managedCard(s);
    def.slots = { content: { label: 'Content' } } as never;
    const inner = { ...structuredClone(def), id: 'p_inner', componentId: 'p_inner', name: 'Inner' } as ComponentDefinition;
    inner.tree = {
      rootIds: ['i_root'],
      nodes: {
        i_root: el('i_root', undefined, ['i_slot']),
        i_slot: { id: 'i_slot', kind: 'slot', slot: 'content', when: { $prop: 'show' } } as never
      }
    };
    inner.properties = { show: { type: 'boolean', label: 'Show', default: false } } as never;
    s.components.p_inner = inner;
    // The outer design hands its slot on to the inner component, which never shows it.
    def.tree!.nodes.d_inner = { id: 'd_inner', kind: 'instance', definitionId: 'p_inner', props: {}, slots: { content: [] } } as never;
    def.tree!.nodes.d_handed = { id: 'd_handed', kind: 'slot', slot: 'content' } as never;
    (def.tree!.nodes.d_inner as InstanceNode).slots = { content: ['d_handed'] };
    (def.tree!.nodes.d_root as ElementNode).children.push('d_inner');
    const inst = { ...makeInstance(def, {}), id: 'n_holder' } as InstanceNode;
    s = page([text('n_t', undefined, { base: { color: '#ffffff', background: '#ffffff' } })], s, inst);
    expect(s.components.p_card.tree!.nodes.d_inner).toBeDefined();
    expect(contrast(s)).toEqual([]);
    // Shown by the design itself, the same text is found.
    s.components.p_card.tree!.nodes.d_slot = { id: 'd_slot', kind: 'slot', slot: 'content' } as never;
    (s.components.p_card.tree!.nodes.d_root as ElementNode).children.push('d_slot');
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
  });

  it('survives a project damaged by hand', () => {
    const s = issue();
    (s.site as { pageOrder: unknown }).pageOrder = null;
    expect(() => elementContrastDiagnostics(s)).not.toThrow();
  });

  it('reads the author’s stylesheet as the site ships it, past comments and nested rules', () => {
    // A site style's variable set past a comment repaints the faint heading: nothing is measured.
    let s = issue();
    s.site.globalCss = ':root { --so-color-accent/**/: #111; }';
    expect(contrast(s)).toEqual([]);
    // A comment that only mentions one changes nothing.
    s.site.globalCss = '/* Example: --so-color-accent: #111 */ .note { color: red; }';
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    // A page background set in a media query nested in the body's rule: white text on the page is not measured.
    s = page([text('n_t', undefined, { base: { color: '#ffffff' } })]);
    expect(contrast(s)).toHaveLength(1);
    s.site.globalCss = 'body { @media (min-width: 0px) { background: #000; } }';
    expect(contrast(s)).toEqual([]);
    // A rule for headings inside the main landmark paints them, not the page.
    s.site.globalCss = 'main h2 { color: #333; }';
    expect(contrast(s)).toHaveLength(1);
  });

  it('gives the author’s rules the rich text wrapper’s class first, and reads a bold rule on the theme’s own size', () => {
    let s = issue();
    s.tokens.overrides['color.brand'] = '#888888';
    const title = s.components.p_card.tree!.nodes.d_title as TextNode;
    Object.assign(title, { rich: true, tag: 'div', text: [{ type: 'p', spans: [{ text: 'Opening hours' }] }] });
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    s.site.globalCss = '[class^="so-rich "] { color: #111 !important; }';
    expect(contrast(s)).toEqual([]);
    // A paragraph at the theme's own size, which a rule this can't read makes bold, may be large text.
    s = issue();
    s.tokens.overrides['color.brand'] = '#888888';
    s.components.p_card.tree!.nodes.d_title = {
      ...title,
      rich: false,
      tag: 'p',
      text: 'Opening hours',
      styles: { base: { color: { $prop: 'headingColor' } } }
    } as never;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    s.site.globalCss = `.${CARD_CLASS}__d_title { font-weight: 700 !important; }`;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
  });

  it('reads a design in a code component’s slot as it renders, leaving out a slot of its own it does not show', () => {
    let s = fresh();
    const def = managedCard(s);
    def.slots = { content: { label: 'Content' } } as never;
    def.properties.showContent = { type: 'boolean', label: 'Show content', default: false } as never;
    def.tree!.nodes.d_slot = { id: 'd_slot', kind: 'slot', slot: 'content', when: { $prop: 'showContent' } } as never;
    (def.tree!.nodes.d_root as ElementNode).children.push('d_slot');
    const card = { ...makeInstance(def, {}), id: 'n_card', slots: { content: ['n_t'] } } as InstanceNode;
    s = page([card, text('n_t', undefined, { base: { color: '#ffffff', background: '#ffffff' } })], s, section(s));
    expect(contrast(s)).toEqual([]);
  });

  it('gives each placement its own share of the work, so a long one leaves the rest of the page read', () => {
    const s = issue();
    const def = s.components.p_card;
    def.properties.rows = { type: 'list', label: 'Rows', itemLabel: 'Row', fields: {}, default: [] } as never;
    def.properties.cols = { type: 'list', label: 'Columns', itemLabel: 'Column', fields: {}, default: [] } as never;
    def.properties.showDetails = { type: 'boolean', label: 'Show details', default: false } as never;
    const details = Array.from({ length: 8 }, (_, i) => `d_x${i}`);
    Object.assign(def.tree!.nodes, {
      d_rows: { id: 'd_rows', kind: 'repeat', list: { $prop: 'rows' }, children: ['d_cols'] },
      d_cols: { id: 'd_cols', kind: 'repeat', list: { $prop: 'cols' }, children: details },
      ...Object.fromEntries(details.map((id) => [id, text(id, 'Detail', undefined, { when: { $prop: 'showDetails' } as never })]))
    });
    (def.tree!.nodes.d_root as ElementNode).children.push('d_rows');
    const rows = (n: string) => Array.from({ length: 50 }, (_, i) => ({ id: `${n}${i}` }));
    Object.assign((home(s).nodes.n_weak as InstanceNode).props, { rows: rows('r'), cols: rows('c') });
    home(s).nodes.n_after = text('n_after', undefined, { base: { color: '#ffffff', background: '#ffffff' } });
    home(s).rootIds.push('n_after');
    expect(contrast(s).map((d) => d.nodeId)).toContain('n_after');
  });

  it('reads the author’s page rules past strings, inside :is(), and apart for the header and footer', () => {
    const white = () => page([text('n_t', undefined, { base: { color: '#ffffff' } })]);
    let s = white();
    s.site.globalCss = ':is(body, main) { background: #000; }';
    expect(contrast(s)).toEqual([]);
    // A string that looks like a comment's start hides nothing after it.
    s = issue();
    s.site.globalCss = 'code::before { content: "/*"; } :root { --so-color-accent: #111; }';
    expect(contrast(s)).toEqual([]);
    // The main landmark repainted: a page's content starts unknown, the shared footer (outside it) does not.
    s = white();
    s.site.shell.footer.nodes.n_f = text('n_f', undefined, { base: { color: '#ffffff' } });
    s.site.shell.footer.rootIds.push('n_f');
    expect(
      contrast(s)
        .map((d) => d.nodeId)
        .sort()
    ).toEqual(['n_f', 'n_t']);
    s.site.globalCss = 'main { background: #eee; }';
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_f']);
  });

  it('reads text sizes the author sets on the page, and bold words in rich text, as possibly large', () => {
    // #888 on the pale card: too faint for small text, enough for large.
    let s = issue();
    s.tokens.overrides['color.brand'] = '#888888';
    const title = s.components.p_card.tree!.nodes.d_title as TextNode;
    s.components.p_card.tree!.nodes.d_title = { ...title, tag: 'p', styles: { base: { color: { $prop: 'headingColor' } } } } as never;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    s.site.globalCss = 'body { font-size: 24px; }';
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    // Rich text at 20px whose words are all bold is large; a plain rule for its paragraphs may repaint them.
    s = issue();
    s.tokens.overrides['color.brand'] = '#888888';
    const rich = (strong: boolean) =>
      ({
        ...title,
        rich: true,
        tag: 'div',
        text: [{ type: 'p', spans: [{ text: 'Opening hours', ...(strong ? { strong: true } : {}) }] }],
        styles: { base: { color: { $prop: 'headingColor' }, fontSize: '20px' } }
      }) as never;
    s.components.p_card.tree!.nodes.d_title = rich(false);
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak', 'n_strong']);
    s.components.p_card.tree!.nodes.d_title = rich(true);
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    s.components.p_card.tree!.nodes.d_title = rich(false);
    s.site.globalCss = 'p { color: #111; }';
    expect(contrast(s)).toEqual([]);
  });

  it('is worked out again when the design changes, as validation without the cache would', () => {
    let s = issue();
    const cache = new ValidationCache();
    const low = (st: ProjectState) => adviceValidation(st, cache)[1].filter((d) => d.code === LOW);
    expect(low(s)).toHaveLength(1);
    s = { ...s, components: { ...s.components, p_card: structuredClone(s.components.p_card) } };
    s.components.p_card.tree!.nodes.d_root.styles = { base: { background: '#1d1d1d' } };
    // On a dark card the orange reads well and the plum does not.
    expect(low(s)).toEqual(adviceValidation(structuredClone(s))[1].filter((d) => d.code === LOW));
    expect(low(s).map((d) => d.nodeId)).toEqual(['n_strong']);
  });

  it('survives a damaged design', () => {
    const s = issue();
    const nodes = s.components.p_card.tree!.nodes;
    (nodes.d_root as ElementNode).children.push('d_root', 'd_missing');
    nodes.d_title = { ...nodes.d_title, styles: { base: { color: { $prop: 'nothing' } } } } as never;
    home(s).nodes.n_plain = text('n_plain', undefined, { base: { color: '#d28226' } });
    home(s).rootIds.push('n_plain');
    // The ordinary text beside it is still found.
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_plain']);
  });

  it('keeps to its own placement’s properties and to what reaches the markup', () => {
    // A placement's change that names a property writes nothing; nor does one for a part the design never declared.
    let s = issue();
    s.components.p_card.parts = { title: { nodeId: 'd_title', label: 'Title' } } as never;
    s.components.p_card.tree!.nodes.d_title.styles = { base: { color: '#333333', fontSize: '16px' } };
    (home(s).nodes.n_weak as InstanceNode).overrides = { title: { base: { color: { $prop: 'headingColor' } } } } as never;
    expect(contrast(s)).toEqual([]);
    // #333 on an orange root would be too faint, but the design declares no root part to take the change.
    (home(s).nodes.n_weak as InstanceNode).overrides = { root: { base: { background: '#d28226' } } } as never;
    expect(contrast(s)).toEqual([]);
    s.components.p_card.parts = { root: { nodeId: 'd_root', label: 'Card' } } as never;
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_weak']);
    // A placement in another's slot takes its colour from that one's property: it has nothing of its own to point to.
    s = issue();
    const outer = s.components.p_card;
    const holder = structuredClone(outer);
    Object.assign(holder, { id: 'p_holder', componentId: 'p_holder', name: 'Holder', slots: { content: { label: 'Content' } } });
    holder.tree!.nodes = {
      h_root: el('h_root', { base: { color: { $prop: 'headingColor' } } }, ['h_slot']) as never,
      h_slot: { id: 'h_slot', kind: 'slot', slot: 'content' } as never
    };
    holder.tree!.rootIds = ['h_root'];
    s.components.p_holder = holder;
    // The inner card's heading takes the holder's colour, on its own pale background.
    delete (outer.tree!.nodes.d_title as TextNode).styles!.base!.color;
    const h = { ...makeInstance(holder, { headingColor: { token: 'color.accent' } }), id: 'n_holder' } as InstanceNode;
    const p = home(s);
    p.rootIds = p.rootIds.filter((id) => id !== 'n_weak' && id !== 'n_strong');
    p.nodes.n_holder = h;
    p.rootIds.push('n_holder');
    h.slots = { content: ['n_weak'] };
    const found = contrast(s);
    expect(found.map((d) => [d.nodeId, d.prop])).toEqual([['n_weak', undefined]]);
  });

  it('reads a long list inside lists within its bounds', () => {
    const s = issue();
    const def = s.components.p_card;
    def.properties.rows = { type: 'list', label: 'Rows', itemLabel: 'Row', fields: {}, default: [] } as never;
    // Four lists of the same 50 rows, one inside the other: 6.25 million headings, were each read.
    Object.assign(def.tree!.nodes, {
      d_r1: { id: 'd_r1', kind: 'repeat', list: { $prop: 'rows' }, children: ['d_r2'] },
      d_r2: { id: 'd_r2', kind: 'repeat', list: { $prop: 'rows' }, children: ['d_r3'] },
      d_r3: { id: 'd_r3', kind: 'repeat', list: { $prop: 'rows' }, children: ['d_r4'] },
      d_r4: { id: 'd_r4', kind: 'repeat', list: { $prop: 'rows' }, children: ['d_title'] }
    });
    (def.tree!.nodes.d_root as ElementNode).children = ['d_r1'];
    (home(s).nodes.n_weak as InstanceNode).props.rows = Array.from({ length: 50 }, (_, i) => ({ id: `r${i}` }));
    const started = performance.now();
    expect(elementContrastDiagnostics(s).length).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('leads a finding to its property only while that placement and property are there', () => {
    const s = issue();
    const [d] = contrast(s);
    s.components.p_card.properties.headingColor = { type: 'string', label: 'Heading color', default: '' } as never;
    expect(destinationForDiagnostic(s, d)).toBeNull();
    delete home(s).nodes.n_weak;
    expect(destinationForDiagnostic(s, d)).toBeNull();
  });

  it('gives the same measure as the placement detached', () => {
    let s = issue();
    const measure = (d: Diagnostic) => [d.code, d.message.match(/has ([\d.]+):1/)?.[1], d.message.match(/needs at least ([\d.]+):1/)?.[1]];
    const placed = contrast(s).map(measure);
    s = apply(s, [{ type: 'component.detachInstance', owner: owner(s), nodeId: 'n_weak' } as EditOperation]);
    const detached = contrast(s);
    expect(detached).toHaveLength(1);
    expect(detached[0].nodeId).not.toBe('n_weak');
    expect(detached.map(measure)).toEqual(placed);
    expect(placed).toEqual([[LOW, '2.86', '4.5']]);
  });
});

describe('the sections Foundation ships, read as they paint their text (#2200)', () => {
  /** A Foundation section placed at the top of Home. */
  const place = (s: ProjectState, componentId: string, id = 'n_sec', extra: Partial<InstanceNode> = {}): ProjectState => {
    const inst = { ...makeInstance(s.components[installComponent(s, componentId)], {}), id, ...extra } as InstanceNode;
    home(s).nodes[id] = inst;
    home(s).rootIds.push(id);
    return s;
  };
  const partStyle = (
    s: ProjectState,
    partId: string,
    property: string,
    value: unknown,
    nodeId = 'n_sec',
    extra: Record<string, unknown> = {}
  ) => apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId, partId, scope: 'base', property, value, ...extra } as EditOperation]);
  const found = (s: ProjectState) => contrast(s).map((d) => [d.code, d.nodeId, JSON.parse(d.site!).slice(1)]);

  it('measures the Split hero’s heading in the text colour and background set on its section (the issue’s pair)', () => {
    let s = place(fresh(), 'hero.split');
    (home(s).nodes.n_sec as InstanceNode).props.heading = 'Rooms that rest';
    s = partStyle(s, 'root', 'background', '#f8fafc');
    // The background alone leaves the theme's dark ink on a pale band: it reads.
    expect(contrast(s)).toEqual([]);
    s = partStyle(s, 'root', 'color', '#e2e8f0');
    const [d, ...rest] = contrast(s);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ severity: 'warning', code: LOW, owner: owner(s), nodeId: 'n_sec' });
    expect(JSON.parse(d.site!)).toEqual(['n_sec', 'hero__heading', 'low']);
    expect(d.message).toMatch(/^Home: The text “Rooms that rest” in “Split hero” is hard to read: its color has 1\.1\d:1 contrast/);
    expect(d.message).toContain('even this large needs at least 3:1');
    expect(d.prop).toBeUndefined();
    // The eyebrow and supporting text keep their own colours, which read on the pale band; a text colour of their own is measured.
    s = partStyle(s, 'lead', 'color', '#eef2f6');
    expect(found(s)).toEqual([
      [LOW, 'n_sec', ['hero__heading', 'low']],
      [LOW, 'n_sec', ['hero__lead', 'low']]
    ]);
    // Repaired, nothing is left; an empty heading shows nothing to measure.
    s = partStyle(partStyle(s, 'root', 'color', '#111111'), 'lead', 'color', '#333333');
    expect(contrast(s)).toEqual([]);
    s = partStyle(s, 'root', 'color', '#e2e8f0');
    (home(s).nodes.n_sec as InstanceNode).props.heading = '  ';
    expect(contrast(s)).toEqual([]);
  });

  it('leaves a section’s own colours to the theme’s pairs, until the author sets one', () => {
    // The theme's text colour made pale: on the untouched hero the heading fails, but only the pairs in Site styles say so.
    const s = place(fresh(), 'hero.split');
    s.tokens.overrides['color.text'] = '#f4f4f4';
    expect(contrast(s)).toEqual([]);
    // The same background, set by the author, is theirs to change: now it is found.
    const background =
      s.tokens.overrides['color.background'] ?? getTheme(s.site.themeId).tokens.find((t) => t.id === 'color.background')!.value;
    expect(found(partStyle(s, 'root', 'background', background))).toEqual([[LOW, 'n_sec', ['hero__heading', 'low']]]);
    // A panel that paints its own text and background covers what the author set around it: its theme pair is not theirs.
    const cta = place(fresh(), 'cta.banner');
    cta.tokens.overrides['color.brand'] = '#777777';
    cta.tokens.overrides['color.on-brand'] = '#888888';
    expect(contrast(cta)).toEqual([]);
    expect(contrast(partStyle(cta, 'root', 'background', '#ffffff'))).toEqual([]);
    // Its own background with the author's text colour on it is theirs again.
    expect(found(partStyle(cta, 'heading', 'color', '#7a7a7a')).map((f) => f[2][0])).toEqual(['cta__heading']);
  });

  it('checks a fixed background on a section against the dark palette’s text, in the tone chosen', () => {
    let s = fresh();
    s.tokens.colorSchemeMode = 'toggle';
    s.tokens.darkOverrides = { 'color.background': '#111311', 'color.text': '#eaece9', 'color.muted': '#c9ccc7' };
    s = partStyle(place(s, 'hero.split'), 'root', 'background', '#ffffff');
    const low = contrast(s);
    expect(low.map((d) => JSON.parse(d.site!)[1])).toEqual(['hero__heading', 'hero__lead']);
    expect(low.every((d) => d.message.startsWith('Home: In the dark palette, '))).toBe(true);
    // Visitors who never see the dark palette: nothing.
    s.tokens.colorSchemeMode = 'single';
    expect(contrast(s)).toEqual([]);
    // The dark tone takes its text colour from On inverse: light on white in both palettes.
    s.tokens.colorSchemeMode = 'toggle';
    (home(s).nodes.n_sec as InstanceNode).variants = { tone: 'inverse' };
    s.tokens.overrides['color.on-inverse'] = '#111111';
    s.tokens.overrides['color.accent'] = '#1a1a1a';
    s.tokens.darkOverrides!['color.on-inverse'] = '#f4f4f4';
    // Dark On inverse reads on white in the light palette; the dark palette's light one does not. Its supporting text is
    // faded there, so only the heading is measured.
    expect(contrast(s).map((d) => [JSON.parse(d.site!)[1], d.message.match(/: (In the [a-z]+ palette)/)?.[1]])).toEqual([
      ['hero__heading', 'In the dark palette']
    ]);
    // Without the white background, the dark band's own colours are the theme's pairs' to check.
    (home(s).nodes.n_sec as InstanceNode).overrides = {};
    expect(contrast(s)).toEqual([]);
  });

  it('measures what is placed in a Section or a Split layout against the colours its parts paint', () => {
    // Text of the page's own colour on the Section's band: the theme's background is known now.
    let s = fresh();
    s.tokens.overrides['color.background'] = '#fbfbfb';
    s = page([text('n_t', undefined, { base: { color: '#f0f0f0' } })], s, section(s));
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_t']);
    // The section's part changes paint what is placed in it: a dark container behind light text reads.
    const sec = home(s).rootIds.at(-1)!;
    s = partStyle(s, 'container', 'background', '#111111', sec);
    expect(contrast(s)).toEqual([]);
    // Hidden on phones, it is read on the other sizes only.
    s = partStyle(s, 'container', 'background', '#ffffff', sec);
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: sec,
        partId: 'container',
        scope: 'phone',
        property: 'hidden',
        value: true
      } as EditOperation
    ]);
    expect(contrast(s).map((d) => d.message.match(/: (On [a-z, ]+?), the /)?.[1])).toEqual(['On tablets, desktops and wide screens']);

    // A Split layout: each column's content sits on that column's own background.
    s = fresh();
    const split = {
      ...makeInstance(s.components[installComponent(s, 'layout.split')], {}),
      id: 'n_split',
      slots: { primary: ['n_a'], secondary: ['n_b'] }
    } as InstanceNode;
    home(s).nodes.n_split = split;
    home(s).nodes.n_a = text('n_a', 'Left column');
    home(s).nodes.n_b = text('n_b', 'Right column');
    home(s).rootIds.push('n_split');
    s = partStyle(s, 'root', 'color', '#eeeeee', 'n_split');
    s = partStyle(s, 'primary', 'background', '#ffffff', 'n_split');
    s = partStyle(s, 'secondary', 'background', '#111111', 'n_split');
    // The section's light text on the white primary column fails; on the dark secondary one it reads.
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_a']);
    s = partStyle(partStyle(s, 'primary', 'background', '#111111', 'n_split'), 'secondary', 'background', '#ffffff', 'n_split');
    expect(contrast(s).map((d) => d.nodeId)).toEqual(['n_b']);
    // A column hidden takes only its own content with it.
    s = partStyle(s, 'primary', 'background', '#ffffff', 'n_split');
    expect(contrast(partStyle(s, 'primary', 'hidden', true, 'n_split')).map((d) => d.nodeId)).toEqual(['n_b']);
    expect(contrast(partStyle(s, 'secondary', 'hidden', true, 'n_split')).map((d) => d.nodeId)).toEqual(['n_a']);
    // A column with no background of its own shows the section's; pinned beside the other column from tablet up, what
    // is behind it there is not known.
    s = fresh();
    home(s).nodes.n_split = {
      ...split,
      definitionId: installComponent(s, 'layout.split'),
      overrides: { root: { base: { background: '#ffffff', color: '#eeeeee' } } }
    } as InstanceNode;
    home(s).nodes.n_a = text('n_a', 'Left column');
    home(s).nodes.n_b = text('n_b', 'Right column');
    home(s).rootIds.push('n_split');
    const where = () => contrast(s).map((d) => [d.nodeId, d.message.match(/: (On [a-z, ]+?), the /)?.[1]]);
    expect(where()).toEqual([
      ['n_a', undefined],
      ['n_b', undefined]
    ]);
    (home(s).nodes.n_split as InstanceNode).variants = { sticky: 'pin-secondary' };
    expect(where()).toEqual([
      ['n_a', undefined],
      ['n_b', 'On phones']
    ]);
  });

  it('reads the Call to action’s panel, the Services grid’s cards and the Text section’s body', () => {
    // The panel paints its own colours: a white section with white text around it changes nothing inside.
    let s = partStyle(partStyle(place(fresh(), 'cta.banner'), 'root', 'background', '#ffffff'), 'root', 'color', '#ffffff');
    expect(contrast(s)).toEqual([]);
    // A panel background close to its On brand text does not read; the white around it plays no part.
    s.tokens.overrides['color.on-brand'] = '#d0d0d0';
    s = partStyle(s, 'panel', 'background', '#c8c8c8');
    expect(found(s).map((f) => f[2][0])).toEqual(['cta__eyebrow', 'cta__heading', 'cta__lead']);
    // Far from its own text, though close to the section's white, it reads.
    expect(contrast(partStyle(s, 'panel', 'background', '#222222'))).toEqual([]);

    // A card's background the same colour as its title: each card's title and text, one item's own background too.
    s = place(fresh(), 'features.grid');
    const items = ((home(s).nodes.n_sec as InstanceNode).props.items as Array<{ id: string }>).map((i) => i.id);
    expect(items.length).toBeGreaterThan(1);
    s.tokens.overrides['color.text'] = '#202020';
    s = partStyle(s, 'card', 'background', '#262626');
    const fields = (st: ProjectState, cls: string) =>
      found(st)
        .filter((f) => f[2][0] === cls)
        .map((f) => f[2][1]);
    expect(fields(s, 'features__title')).toEqual(items.map((id) => [id]));
    // Each description too, in its own muted colour.
    expect(fields(s, 'features__text')).toEqual(items.map((id) => [id]));
    // A list connected to a collection shows its entries, not these items: not read.
    const connected = structuredClone(s);
    (home(connected).nodes.n_sec as InstanceNode).listSources = { items: { collection: 'services' } } as never;
    expect(contrast(connected)).toEqual([]);
    // With no items of its own, the placement shows the definition's.
    const bare = structuredClone(s);
    delete (home(bare).nodes.n_sec as InstanceNode).props.items;
    expect(fields(bare, 'features__title')).toHaveLength(
      (bare.components[(home(bare).nodes.n_sec as InstanceNode).definitionId].properties.items.default as unknown[]).length
    );
    s = partStyle(s, 'card', 'background', '#ffffff');
    expect(contrast(s)).toEqual([]);
    s = partStyle(s, 'card', 'background', '#262626', 'n_sec', { itemId: items[1] });
    expect(found(s).filter((f) => f[2][0] === 'features__title')).toEqual([[LOW, 'n_sec', ['features__title', [items[1]], 'low']]]);
    // On phones only, one card's own background: found there alone.
    s = partStyle(s, 'card', 'background', '#ffffff', 'n_sec', { itemId: items[1] });
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_sec',
        partId: 'card',
        itemId: items[1],
        scope: 'phone',
        property: 'background',
        value: '#262626'
      } as EditOperation
    ]);
    expect(
      contrast(s)
        .filter((d) => JSON.parse(d.site!)[1] === 'features__title')
        .map((d) => d.message.match(/: (On [a-z, ]+?), the /)?.[1])
    ).toEqual(['On phones']);
    // Every card hidden but one, shown again on phones with a dark background of its own: read there.
    s = partStyle(s, 'card', 'hidden', true);
    expect(contrast(s)).toEqual([]);
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: owner(s),
        nodeId: 'n_sec',
        partId: 'card',
        itemId: items[1],
        scope: 'phone',
        property: 'hidden',
        value: false
      } as EditOperation
    ]);
    expect(
      contrast(s)
        .filter((d) => JSON.parse(d.site!)[1] === 'features__title')
        .map((d) => [JSON.parse(d.site!)[2], d.message.match(/: (On [a-z, ]+?), the /)?.[1]])
    ).toEqual([[[items[1]], 'On phones']]);

    // The Text section's rich body in a colour of its own on the section's background.
    s = partStyle(place(fresh(), 'content.text'), 'body', 'color', '#fdfdfd');
    expect(found(s)).toEqual([[LOW, 'n_sec', ['text__body', 'low']]]);

    // A heading in it, in a grey at 3.95:1 on white: large as the theme sizes it, small as the site's Small does (#5386).
    s = partStyle(place(fresh(), 'content.text'), 'body', 'color', '#808080');
    (home(s).nodes.n_sec as InstanceNode).props.body = [{ type: 'h3', spans: [{ text: 'Opening hours' }] }];
    expect(found(s)).toEqual([]);
    s = apply(s, [
      { type: 'token.setElementDefault', tag: 'h3', patch: { textStyle: { token: 'text.small' } } } as unknown as EditOperation
    ]);
    expect(found(s)).toEqual([[LOW, 'n_sec', ['text__body', 'low']]]);
    // With paragraphs beside it, which the section's own rules size, the site's style for paragraphs isn't read there.
    s = partStyle(place(fresh(), 'content.text'), 'body', 'color', '#808080');
    (home(s).nodes.n_sec as InstanceNode).props.body = [
      { type: 'p', spans: [{ text: 'Open every day' }] },
      { type: 'h3', spans: [{ text: 'Opening hours' }] }
    ];
    s = apply(s, [
      { type: 'token.setElementDefault', tag: 'p', patch: { textStyle: { token: 'text.small' } } } as unknown as EditOperation
    ]);
    expect(found(s)).toEqual([]);
  });

  /** A section of another theme placed at the top of Home, as installing copies it. */
  const placeDef = (s: ProjectState, d: ComponentDefinition, id = 'n_sec'): ProjectState => {
    s.components[d.id] = structuredClone(d);
    home(s).nodes[id] = { ...makeInstance(s.components[d.id], {}), id } as InstanceNode;
    home(s).rootIds.push(id);
    return s;
  };
  /** Run with `packs` registered beside the releases. */
  const beside = (packs: ReturnType<typeof foundationAs>[], run: () => void) => {
    const loaded = listThemes();
    try {
      registerPacks([...loaded, ...packs]);
      run();
    } finally {
      registerPacks(loaded);
    }
  };
  /** The issue's pair on a Split hero: pale text on a pale band, and a lead of its own on it. */
  const pale = (s: ProjectState) => {
    (home(s).nodes.n_sec as InstanceNode).props.heading = 'Rooms that rest';
    return partStyle(partStyle(partStyle(s, 'root', 'background', '#f8fafc'), 'root', 'color', '#e2e8f0'), 'lead', 'color', '#eef2f6');
  };

  it('reads a Centered hero over a darkened picture in the Dark tone the site shows it in (#4089)', () => {
    // A theme whose Centered hero declares how it paints its heading, as Foundation's Split hero does.
    const T = (id: string) => ({ token: `color.${id}` });
    const paint = {
      tag: 'section',
      classes: ['hero', 'so-section'],
      part: 'root',
      rules: {
        base: { background: T('background'), color: T('text') },
        'tone-inverse': { background: T('inverse'), color: T('on-inverse') },
        'tone-brand': { background: T('brand'), color: T('on-brand') }
      },
      children: [
        {
          tag: 'h1',
          classes: ['hero__heading'],
          part: 'heading',
          rules: { base: { textStyle: 'text.h1' } },
          text: { prop: 'heading', tagProp: 'headingLevel' }
        }
      ]
    };
    const acme = foundationAs('acme', ['hero.centered'], (c) => ({ ...c, paint }) as ComponentDefinition);
    beside([acme], () => {
      const hero = (scrim: string) =>
        partStyle(withPhoto(placeDef(fresh(), acme.components[0])), 'root', 'backgroundImage', stack('as_dark', scrim));
      // Darkened strongly, its heading is On inverse's light colour, which reads over any picture.
      expect(contrast(hero('rgba(0, 0, 0, 0.65)'))).toEqual([]);
      // Under Darken, the light heading may meet a light part of the picture: a stronger overlay is the advice.
      const [d, ...rest] = contrast(hero('rgba(0, 0, 0, 0.45)'));
      expect(rest).toEqual([]);
      expect(JSON.parse(d.site!)).toEqual(['n_sec', 'hero__heading', 'overlay']);
      expect(d.message).toMatch(
        /where the picture is light it has as little as 2\.\d\d:1 contrast, and text even this large needs at least 3:1/
      );
      expect(d.message).toContain('Make the overlay stronger');
      // A lightening overlay leaves its tone as chosen: the theme's dark heading, which reads over it.
      expect(contrast(hero('rgba(255, 255, 255, 0.7)'))).toEqual([]);
      // Soft background is a light tone too: darkened, it shows (and is read in) the Dark tone.
      const soft = hero('rgba(0, 0, 0, 0.65)');
      (home(soft).nodes.n_sec as InstanceNode).variants = { tone: 'muted' };
      expect(contrast(soft)).toEqual([]);
      // Brand, chosen, is read as it is: its own light words.
      (home(soft).nodes.n_sec as InstanceNode).variants = { tone: 'brand' };
      expect(contrast(soft)).toEqual([]);
    });
  });

  it('reads another bundled theme’s section as its release declares it paints, exactly as Foundation’s (#3809)', () => {
    // Its Split hero under a component ID of its own, so nothing keyed by Foundation's IDs reads it.
    const banner = (c: ComponentDefinition): ComponentDefinition =>
      c.componentId === 'hero.split'
        ? { ...c, id: 'acme.banner.split', componentId: 'banner.split', provenance: { ...c.provenance!, componentId: 'banner.split' } }
        : c;
    const acme = foundationAs('acme', ['hero.split', 'layout.section'], banner);
    beside([acme], () => {
      const foundation = pale(place(fresh(), 'hero.split'));
      const other = pale(
        placeDef(
          fresh(),
          acme.components.find((c) => c.componentId === 'banner.split')!
        )
      );
      expect(found(foundation)).toEqual([
        [LOW, 'n_sec', ['hero__heading', 'low']],
        [LOW, 'n_sec', ['hero__lead', 'low']]
      ]);
      expect(found(other)).toEqual(found(foundation));
      expect(contrast(other).map((d) => d.message)).toEqual(contrast(foundation).map((d) => d.message));
      // What is placed in its layouts' slots sits on the band they paint.
      let s = placeDef(
        fresh(),
        acme.components.find((c) => c.componentId === 'layout.section')!
      );
      s = partStyle(s, 'root', 'background', '#ffffff');
      const inner = text('t_inner', 'Pale words', { base: { color: '#eeeeee' } });
      home(s).nodes.t_inner = inner;
      (home(s).nodes.n_sec as InstanceNode).slots = { content: ['t_inner'] };
      expect(found(s)).toEqual([[LOW, 't_inner', ['low']]]);
    });
  });

  it('stays opaque on another theme’s section that declares nothing, comes from an unsigned installed pack, or was changed (#3809)', () => {
    const bare = foundationAs('bare', ['hero.split'], ({ paint: _paint, ...c }) => c);
    const installed = foundationAs('shop', ['hero.split'], (c) => c, 'unsigned');
    const acme = foundationAs('acme', ['hero.split']);
    beside([bare, installed, acme], () => {
      for (const pack of [bare, installed]) expect(contrast(pale(placeDef(fresh(), pack.components[0]))), pack.id).toEqual([]);
      const hero = acme.components[0];
      expect(contrast(pale(placeDef(fresh(), hero)))).toHaveLength(2);
      // Its code, or what it declares, changed in the project: whatever it declares, it is its own code's to say.
      expect(
        contrast(
          pale(placeDef(fresh(), { ...hero, source: hero.source!.replace('.hero__heading {', '.hero__heading {\n\t\tcolor: #111;') }))
        )
      ).toEqual([]);
      expect(contrast(pale(placeDef(fresh(), { ...hero, paint: { ...hero.paint!, children: [] } })))).toEqual([]);
    });
  });

  it('stays opaque for a section changed from what Foundation ships, and quiet where the site’s stylesheet may paint it', () => {
    let s = partStyle(partStyle(place(fresh(), 'hero.split'), 'root', 'background', '#f8fafc'), 'root', 'color', '#e2e8f0');
    expect(contrast(s)).toHaveLength(1);
    s.site.globalCss = '.hero__heading { color: #111 !important; }';
    expect(contrast(s)).toEqual([]);
    // A rule naming the band's option around the heading may paint it too.
    s.site.globalCss = '.hero--tone-default .hero__heading { color: #111; }';
    expect(contrast(s)).toEqual([]);
    // One for something else leaves it measured.
    s.site.globalCss = '.newsletter { color: #111; }';
    expect(contrast(s)).toHaveLength(1);
    s.site.globalCss = '';
    const def = s.components[(home(s).nodes.n_sec as InstanceNode).definitionId];
    def.source = def.source!.replace('.hero__heading {', '.hero__heading {\n\t\tcolor: #111;');
    expect(contrast(s)).toEqual([]);
  });
});

describe('text over background layers with no picture (#4602)', () => {
  const codes = (styles: ResponsiveStyles) => contrast(page([el('n_box', styles, ['n_t']), text('n_t')])).map((d) => d.code);

  it('measures colour layers laid over what is beneath, top over bottom', () => {
    // White words on an opaque white layer can't be read, whatever the box paints beneath it.
    expect(codes({ base: { color: '#ffffff', backgroundImage: { layers: [{ type: 'color', color: '#ffffff' }] } } as never })).toContain(
      LOW
    );
    expect(codes({ base: { color: '#ffffff', backgroundImage: { layers: [{ type: 'color', color: '#000000' }] } } as never })).toEqual([]);
    // The top layer is what shows: black over white reads, white over black doesn't.
    const two = (top: string, bottom: string) =>
      codes({
        base: {
          color: '#ffffff',
          backgroundImage: {
            layers: [
              { type: 'color', color: top },
              { type: 'color', color: bottom }
            ]
          }
        } as never
      });
    expect(two('#000000', '#ffffff')).toEqual([]);
    expect(two('#ffffff', '#000000')).toContain(LOW);
    // No layers leaves the box's own background colour to read on.
    expect(codes({ base: { color: '#ffffff', background: '#ffffff', backgroundImage: { layers: [] } } as never })).toContain(LOW);
  });

  it('leaves a gradient, a layer cut to another box and letters cut from the background unmeasured', () => {
    expect(
      codes({
        base: { color: '#ffffff', backgroundImage: { layers: [{ type: 'gradient', gradient: 'linear-gradient(#fff, #fff)' }] } } as never
      })
    ).not.toContain(LOW);
    expect(
      codes({
        base: { color: '#ffffff', backgroundImage: { layers: [{ type: 'color', color: '#ffffff', clip: 'content-box' }] } } as never
      })
    ).not.toContain(LOW);
    // Over a picture around it, a gradient or boxed layer hides the picture too: nothing is asked of the picture.
    for (const layer of [
      { type: 'gradient', gradient: 'linear-gradient(#fff, #eee)' },
      { type: 'color', color: '#ffffff', clip: 'content-box' }
    ]) {
      const under = withPhoto(
        page([
          el('n_photo', { base: { backgroundImage: stack('as_dark') } } as never, ['n_box']),
          el('n_box', { base: { color: '#ffffff', backgroundImage: { layers: [layer] } } } as never, ['n_t']),
          text('n_t')
        ])
      );
      expect(
        contrast(under).map((d) => d.code),
        layer.type
      ).toEqual([]);
    }
    // Black on black, cut to its letters: the page shows black letters on white.
    const s = page([text('n_t', 'Sail with us', { base: { color: '#000000', background: '#000000', backgroundClip: 'text' } as never })]);
    expect(contrast(s).map((d) => d.code)).not.toContain(LOW);
    // The same, cut to its letters only in a narrow container: what it reads isn't known.
    const narrow = page([
      text('n_t', 'Sail with us', { base: { color: '#000000', background: '#000000' }, 'cq-narrow': { backgroundClip: 'text' } } as never)
    ]);
    expect(contrast(narrow).map((d) => d.code)).not.toContain(LOW);
  });
});

describe("the site's default colour for headings and paragraphs (#5386)", () => {
  const SLATE = '#6a6a6a';
  /** A fresh site with the custom grey Slate. */
  const slated = () => {
    const s = fresh();
    s.tokens.custom.push({ id: 'color.custom-slate', label: 'Slate', group: 'color', value: SLATE } as never);
    return s;
  };
  /** A box in Slate holding a Heading 2, and one inside a white element, at the top of `into` (a Section) or the page. */
  const boxed = (s = slated(), into: InstanceNode | undefined = section(s)) =>
    page(
      [
        el('n_box', { base: { layout: 'stack', background: SLATE } }, ['n_title', 'n_white']),
        text('n_title', 'Opening hours', undefined, { tag: 'h2' }),
        el('n_white', { base: { color: '#ffffff' } }, ['n_late']),
        text('n_late', 'Late on Fridays', undefined, { tag: 'h2' })
      ],
      s,
      into
    );
  const defaults = (s: ProjectState, colors: Record<string, string>) =>
    apply(
      s,
      Object.entries(colors).map(
        ([tag, token]) => ({ type: 'token.setElementDefault', tag, patch: { color: { token } } }) as unknown as EditOperation
      )
    );
  const lows = (s: ProjectState) => contrast(s).map((d) => [d.code, d.nodeId]);

  it('measures a heading in its default colour, not the colour of the section around it, which hands nothing down', () => {
    // The theme's text on the box reads, as a heading.
    expect(contrast(boxed())).toEqual([]);
    // Heading 2 in the box's own grey vanishes into it; the one inside a white element stays white, and reads.
    const found = contrast(defaults(boxed(), { h2: 'color.custom-slate' }));
    expect(found.map((d) => [d.code, d.nodeId])).toEqual([[LOW, 'n_title']]);
    expect(found[0].message).toContain('its color has 1.00:1 contrast with the background behind it');
  });

  it('measures a heading in a dark section in the colour the section draws its text in, and one in a lighter section inside it in its default', () => {
    const s = slated();
    const dark = section(s);
    dark.variants = { tone: 'inverse' };
    // The Dark tone hands its light text down to every heading in it, whatever Heading 2 says.
    expect(lows(defaults(boxed(s, dark), { h2: 'color.custom-slate' }))).toEqual([]);
    // A Default section inside it puts the default back.
    const s2 = slated();
    const outer = section(s2);
    outer.variants = { tone: 'inverse' };
    const inner = section(s2);
    const nested = boxed(s2, inner);
    home(nested).rootIds = home(nested).rootIds.filter((id) => id !== inner.id);
    home(nested).nodes[outer.id] = { ...outer, slots: { content: [inner.id] } };
    home(nested).rootIds.push(outer.id);
    expect(lows(defaults(nested, { h2: 'color.custom-slate' }))).toEqual([[LOW, 'n_title']]);
  });

  it('measures a dark option of a design in the colour the theme draws its text in there', () => {
    const s = slated();
    const light = effectiveTokens(s).find((t) => t.id === 'color.on-inverse')!.value as string;
    const def = {
      schemaVersion: 1,
      id: 'p_band',
      componentId: 'p_band',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Band',
      description: '',
      category: 'content',
      tags: [],
      properties: {},
      parts: {},
      variantAxes: { tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, inverse: { label: 'Dark' } } } },
      tree: {
        rootIds: ['d_root'],
        nodes: {
          d_root: el('d_root', { base: { background: light } }, ['d_title']),
          d_title: text('d_title', 'Opening hours', undefined, { tag: 'h2' })
        }
      }
    } as unknown as ComponentDefinition;
    s.components[def.id] = def;
    const band = { ...makeInstance(def, {}), id: 'n_band' } as InstanceNode;
    home(s).nodes[band.id] = band;
    home(s).rootIds.push(band.id);
    const text2 = defaults(s, { h2: 'color.text' });
    // Plain, Heading 2 is the theme's dark text on the light band, and reads.
    expect(lows(text2)).toEqual([]);
    // Dark, the theme draws it in its light ink, on a band of the same light colour.
    (home(text2).nodes.n_band as InstanceNode).variants = { tone: 'inverse' };
    expect(lows(text2)).toEqual([[LOW, 'n_band']]);
  });

  it("measures rich text's headings in their tag's default, and its paragraphs in theirs", () => {
    const rich = (blocks: unknown[]) =>
      page(
        [
          el('n_box', { base: { layout: 'stack', background: SLATE } }, ['n_rich']),
          text('n_rich', '', undefined, { tag: 'div', rich: true, text: blocks } as never)
        ],
        slated()
      );
    const both = [
      { type: 'p', spans: [{ text: 'Fresh bread every morning' }] },
      { type: 'h3', spans: [{ text: 'Opening hours' }] }
    ];
    // A Heading 3 in the box's grey vanishes, though the paragraphs have no default of their own.
    expect(lows(defaults(rich(both), { h3: 'color.custom-slate' }))).toEqual([[LOW, 'n_rich']]);
    // Headings alone in the theme's text read, whatever the paragraphs' default is.
    expect(lows(defaults(rich([both[1]]), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([]);
    expect(lows(defaults(rich(both), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([[LOW, 'n_rich']]);
    // A rule or a picture without a caption shows no words in the paragraphs' colour.
    const shown = [both[1], { type: 'hr' }, { type: 'image', assetId: 'as_loaf', alt: 'A loaf' }];
    expect(lows(defaults(rich(shown), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([]);
    // One with a caption does.
    const captioned = [both[1], { type: 'image', assetId: 'as_loaf', alt: 'A loaf', caption: 'Our sourdough' }];
    expect(lows(defaults(rich(captioned), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([[LOW, 'n_rich']]);
    const decorative = [both[1], { type: 'image', assetId: 'as_loaf', alt: '', decorative: true, caption: 'Our sourdough' }];
    expect(lows(defaults(rich(decorative), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([[LOW, 'n_rich']]);
    const blankCaption = [both[1], { type: 'image', assetId: 'as_loaf', alt: 'A loaf', caption: '  ' }];
    expect(lows(defaults(rich(blankCaption), { p: 'color.custom-slate', h3: 'color.text' }))).toEqual([]);
  });

  it('holds rich text’s headings to the size their tag’s site text style gives them, its paragraphs as before', () => {
    const H2 = { type: 'h2', spans: [{ text: 'Visit us' }] };
    const H3 = { type: 'h3', spans: [{ text: 'Opening hours' }] };
    const P = { type: 'p', spans: [{ text: 'Fresh bread every morning' }] };
    /**
     * Rich text of `blocks` in a white box, each time on a site of its own: Grey is 3.95:1 on white (enough for large
     * text, not for small), Light grey 3.36:1. `colors` and `styles` are the site's defaults by tag.
     */
    const rich = (
      blocks: unknown[],
      colors: Record<string, string>,
      styles: Record<string, string> = {},
      box: Record<string, unknown> = {},
      own?: ResponsiveStyles
    ) => {
      const s = slated();
      s.tokens.custom.push(
        { id: 'color.custom-grey', label: 'Grey', group: 'color', value: '#808080' } as never,
        { id: 'color.custom-light', label: 'Light grey', group: 'color', value: '#8c8c8c' } as never
      );
      const placed = page(
        [
          el('n_box', { base: { layout: 'stack', background: '#ffffff', ...box } }, ['n_rich']),
          text('n_rich', '', own, { tag: 'div', rich: true, text: blocks } as never)
        ],
        s
      );
      return apply(
        defaults(placed, colors),
        Object.entries(styles).map(
          ([tag, token]) => ({ type: 'token.setElementDefault', tag, patch: { textStyle: { token } } }) as unknown as EditOperation
        )
      );
    };
    const grey = { h3: 'color.custom-grey' };
    // As the theme's rule sizes it, a heading may be large; the site's Small makes it small, and it needs 4.5:1; its
    // Heading 1 keeps it large.
    expect(lows(rich([H3], grey))).toEqual([]);
    expect(lows(rich([H3], grey, { h3: 'text.small' }))).toEqual([[LOW, 'n_rich']]);
    expect(lows(rich([H3], grey, { h3: 'text.h1' }))).toEqual([]);
    // One small heading among large ones is enough.
    expect(lows(rich([H2, H3], grey))).toEqual([]);
    expect(lows(rich([H2, H3], grey, { h3: 'text.small' }))).toEqual([[LOW, 'n_rich']]);
    // A large size set on the rich text itself doesn't reach the heading, which its own rule sizes.
    const big = { base: { fontSize: '32px' } };
    expect(lows(rich([H3], grey, {}, {}, big))).toEqual([]);
    expect(lows(rich([H3], grey, { h3: 'text.small' }, {}, big))).toEqual([[LOW, 'n_rich']]);
    // Paragraphs beside it in Light grey pass at 3:1 while the heading may be large, as rich text holding a heading did;
    // once the heading is small, so is the rest, and they need 4.5:1 too.
    const mixed = { h3: 'color.custom-grey', p: 'color.custom-light' };
    expect(lows(rich([P, H3], mixed))).toEqual([]);
    expect(lows(rich([P, H3], mixed, { h3: 'text.small' }))).toEqual([[LOW, 'n_rich']]);
    // Paragraphs alone in a box set at 32px are large, until the site's style for paragraphs, which the site's rule gives
    // the rich text itself, makes them small.
    const prose = { p: 'color.custom-grey' };
    expect(lows(rich([P], prose, {}, { fontSize: '32px' }))).toEqual([]);
    expect(lows(rich([P], prose, { p: 'text.small' }, { fontSize: '32px' }))).toEqual([[LOW, 'n_rich']]);
    // A size of the rich text's own wins over the site's style for paragraphs.
    expect(lows(rich([P], prose, { p: 'text.small' }, {}, big))).toEqual([]);
    // Small paragraphs beside a large heading are small: the site's style for paragraphs sizes them, as it does alone.
    const ink = { h3: 'color.custom-grey', p: 'color.custom-grey' };
    expect(lows(rich([P, H3], ink, { h3: 'text.h1' }))).toEqual([]);
    expect(lows(rich([P, H3], ink, { h3: 'text.h1', p: 'text.small' }))).toEqual([[LOW, 'n_rich']]);
    expect(lows(rich([P, H3], ink, { h3: 'text.h1', p: 'text.h1' }))).toEqual([]);
    expect(lows(rich([P, H3], ink, { h3: 'text.h1', p: 'text.small' }, {}, big))).toEqual([]);
    // Headings alone take nothing from the site's style for paragraphs.
    expect(lows(rich([H3], ink, { h3: 'text.h1', p: 'text.small' }))).toEqual([]);
  });

  it('measures a heading with no text style of its own at the size of its tag’s site text style', () => {
    // A grey at 3.95:1 on white: enough for large text, not for small.
    const s = page([text('n_head', 'Opening hours', { base: { color: '#808080' } }, { tag: 'h2' })]);
    const small = (x: ProjectState, extra: ResponsiveStyles['base'] = {}) =>
      apply(x, [
        { type: 'token.setElementDefault', tag: 'h2', patch: { textStyle: { token: 'text.small' } } } as unknown as EditOperation,
        ...Object.entries(extra ?? {}).map(
          ([property, value]) =>
            ({
              type: 'node.setStyle',
              owner: { kind: 'page', id: x.site.homePageId },
              nodeId: 'n_head',
              scope: 'base',
              property,
              value
            }) as EditOperation
        )
      ]);
    expect(lows(s)).toEqual([]);
    expect(lows(small(s))).toEqual([[LOW, 'n_head']]);
    // A size of its own outweighs the default's.
    expect(lows(small(s, { fontSize: '40px' }))).toEqual([]);
  });

  it('measures text inside an element that renders as a paragraph in the paragraphs’ default', () => {
    const s = page(
      [
        el('n_para', { base: { background: SLATE } }, ['n_words'], { tag: 'p' }),
        text('n_words', 'Fresh bread every morning', { base: { fontSize: '28px' } }, { tag: 'span' })
      ],
      slated()
    );
    expect(lows(s)).toEqual([]);
    expect(lows(defaults(s, { p: 'color.custom-slate' }))).toEqual([[LOW, 'n_words']]);
    // Linked, it renders as the runtime's link, in the colour around it, while its destination resolves: not known.
    /** The state with the container linked: a copy, so the states it was made from keep theirs unlinked. */
    const linked = (x: ProjectState) => {
      const copy = structuredClone(x);
      (home(copy).nodes.n_para as ElementNode).link = { type: 'url', target: 'https://example.com' } as never;
      return copy;
    };
    expect(lows(linked(defaults(s, { p: 'color.custom-slate' })))).toEqual([]);
    // Unless both colours are the same: the theme's text on a box of that colour, linked or not.
    const ink = effectiveTokens(s).find((t) => t.id === 'color.text')!.value as string;
    expect(lows(linked(defaults(setStyle(s, 'n_para', 'base', 'background', ink), { p: 'color.text' })))).toEqual([[LOW, 'n_words']]);
    // A colour one channel away from the theme's text is another colour.
    expect(ink).toMatch(/^#[0-9a-f]{6}$/i);
    const near = `#${ink.slice(1, 3)}${ink.slice(3, 5).toLowerCase() === 'ff' ? '00' : 'ff'}${ink.slice(5, 7)}`;
    const apart = setStyle(s, 'n_para', 'base', 'background', near);
    apart.tokens = {
      ...apart.tokens,
      custom: [...apart.tokens.custom, { id: 'color.custom-near', label: 'Near', group: 'color', value: near } as never]
    };
    expect(lows(linked(defaults(apart, { p: 'color.custom-near' })))).toEqual([]);
    expect(lows(defaults(apart, { p: 'color.custom-near' }))).toEqual([[LOW, 'n_words']]);
  });

  it("measures a call to action's panel in the colour its own stylesheet draws text in there, both ways", () => {
    const cta = (panel: unknown, h2: string) => {
      const s = slated();
      const inst = makeInstance(s.components[installComponent(s, 'cta.banner')], {}) as InstanceNode;
      inst.overrides = { panel: { base: { background: panel } } } as never;
      home(s).nodes[inst.id] = inst;
      home(s).rootIds.push(inst.id);
      return defaults(s, { h2 });
    };
    /** The texts of the call to action found hard to read, by their class. */
    const texts = (s: ProjectState) => contrast(s).map((d) => (JSON.parse(d.site!) as string[])[1]);
    // The Brand panel draws its words in its light ink: on a white panel the heading vanishes with them, whatever
    // Heading 2 says.
    expect(texts(cta('#ffffff', 'color.text'))).toContain('cta__heading');
    // On a Brand panel it reads, though Heading 2 is Brand.
    expect(texts(cta({ token: 'color.brand' }, 'color.brand'))).toEqual([]);
    // The Soft panel puts the theme's text back, so its heading shows Heading 2's colour, on a panel of the same grey.
    const soft = cta(SLATE, 'color.custom-slate');
    (home(soft).nodes[home(soft).rootIds.at(-1)!] as InstanceNode).variants = { tone: 'muted' };
    expect(texts(soft)).toContain('cta__heading');
    // Its stylesheet sizes its heading, whatever text style Heading 2 has: on a mid grey its light ink reads as large text.
    const grey = cta('#8a8a8a', 'color.text');
    const small = apply(grey, [
      { type: 'token.setElementDefault', tag: 'h2', patch: { textStyle: { token: 'text.small' } } } as unknown as EditOperation
    ]);
    expect(contrast(grey).length).toBeGreaterThan(0);
    expect(texts(grey)).not.toContain('cta__heading');
    expect(texts(small)).not.toContain('cta__heading');
  });
});

describe("the theme's own ink for text, read from its rules (#5386)", () => {
  const rules = (css: string) => themePropertyRules(css, '--so-surface-ink');
  it('gives the value of the strongest rule naming an element’s classes, the last of those, and nothing for one no rule names', () => {
    const foundation = rules(getTheme('foundation').baseCss ?? '');
    expect(foundation.valueFor(['section', 'so-section', 'section--tone-inverse', 'section--width-default'])).toBe(
      'var(--so-color-on-inverse)'
    );
    expect(foundation.valueFor(['band', 'band--tone-brand'])).toBe('var(--so-color-on-brand)');
    expect(foundation.valueFor(['section', 'section--tone-default'])).toBe('initial');
    // A space ends a class: an option whose name runs on is another option.
    expect(foundation.valueFor(['band', 'band--tone-inverse-soft', 'band--width-wide'])).toBe('initial');
    expect(foundation.valueFor(['card', 'so-surface'])).toBe('initial');
    expect(foundation.valueFor(['so-n-n_box'])).toBeUndefined();
    const own = rules(
      '.dark { --so-surface-ink: white !important; } .dark { --so-surface-ink: black; } :where(.dim) { --so-surface-ink: grey; } .dim { --so-surface-ink: initial; } .a .b { --so-surface-ink: red; }'
    );
    // Important beats a later rule, and a later declaration in its own block; a class beats a rule in `:where()`.
    expect(own.valueFor(['dark'])).toBe('white !important');
    expect(rules('.x { --so-surface-ink: red !important; --so-surface-ink: blue; }').valueFor(['x'])).toBe('red !important');
    expect(rules('.x { --so-surface-ink: red ! IMPORTANT; } .x { --so-surface-ink: blue; }').valueFor(['x'])).toBe('red ! IMPORTANT');
    expect(rules('.x { --so-surface-ink: red !important; --so-surface-ink: blue !important; }').valueFor(['x'])).toBe('blue !important');
    expect(own.valueFor(['dim'])).toBe('initial');
    // A rule naming an element around reads the classes around, and is not known without them.
    expect(own.valueFor(['b'], ['a'])).toBe('red');
    expect(own.valueFor(['b'], ['z'])).toBeUndefined();
    expect(own.valueFor(['b'])).toBeNull();
    expect(own.valueFor(['c'])).toBeUndefined();
    // One this can't read exactly may give it to an element it names; one naming no class, to any.
    expect(rules('.a > .b { --so-surface-ink: red; }').valueFor(['b'], ['a'])).toBeNull();
    expect(rules('.band p { --so-surface-ink: red; }').valueFor(['c'])).toBeNull();
    // Unless a rule it reads outweighs it for certain: an important one over one that isn't.
    expect(rules('.y { --so-surface-ink: red !important; } .x .y { --so-surface-ink: blue; }').valueFor(['y'])).toBe('red !important');
    expect(rules('.y { --so-surface-ink: red; } .x .y { --so-surface-ink: blue; }').valueFor(['y'])).toBeNull();
    // A test with a space, on an element around, may span two elements: read loosely, and outweighed.
    const spaced = rules('.y { --so-surface-ink: red !important; } [class*="a b"] .y { --so-surface-ink: initial; }');
    expect(spaced.valueFor(['y'], ['a', 'b'])).toBe('red !important');
    expect(rules('[class*="a b"] .y { --so-surface-ink: initial; }').valueFor(['y'], ['a', 'b'])).toBeNull();
    expect(rules('[class*="ta"] .y { --so-surface-ink: initial; }').valueFor(['y'], ['cta', 'b'])).toBe('initial');
    // One read loosely may be as strong as any (an ID, a layer, a condition): only its importance is known.
    expect(rules('.y { --so-surface-ink: red; } #main .y { --so-surface-ink: blue; }').valueFor(['y'])).toBeNull();
    expect(rules('.y.z.w { --so-surface-ink: red; } #main .y { --so-surface-ink: blue; }').valueFor(['y', 'z', 'w'])).toBeNull();
    expect(rules('.y { --so-surface-ink: red !important; } #main .y { --so-surface-ink: blue; }').valueFor(['y'])).toBe('red !important');
    expect(
      rules('.y.z { --so-surface-ink: red !important; } @layer x { .y { --so-surface-ink: blue !important; } }').valueFor(['y', 'z'])
    ).toBeNull();
    // One naming no class may reach any element, as important as it is.
    expect(rules('.y { --so-surface-ink: red !important; } @media print { div { --so-surface-ink: blue; } }').valueFor(['y'])).toBe(
      'red !important'
    );
    expect(rules('.y { --so-surface-ink: red; } div { --so-surface-ink: blue; }').valueFor(['y'])).toBeNull();
    expect(rules('.y { --so-surface-ink: red !important; } div { --so-surface-ink: blue !important; }').valueFor(['y'])).toBeNull();
    expect(rules('div { --so-surface-ink: blue; }').valueFor(['q'])).toBeNull();
    // The strongest of them counts, wherever it is.
    expect(
      rules('.y { --so-surface-ink: red !important; } div { --so-surface-ink: blue !important; } p { --so-surface-ink: green; }').valueFor([
        'y'
      ])
    ).toBeNull();
  });

  it('weighs a shipped section’s rule over the theme’s by the class Svelte scopes it with, and its importance', () => {
    const known = (value: string, weight: number, important = false) => ({ value, weight, important });
    const unknown = (weight: number, important = false) => ({ unknown: true as const, weight, important });
    // The section's `.cta__panel` (scoped, two classes) over the theme's `.cta__panel`.
    expect(strongest(known('white', 1), known('black', 1))).toBe('white');
    expect(strongest(known('white', 1), undefined)).toBe('white');
    expect(strongest(undefined, known('black', 0))).toBe('black');
    expect(strongest(undefined, undefined)).toBeUndefined();
    // The theme's important rule over the section's plain one, not over an important one as strong.
    expect(strongest(known('white', 1), known('black', 1, true))).toBe('black');
    expect(strongest(known('white', 1, true), known('black', 1, true))).toBe('white');
    // One not known that may outweigh the other leaves it unknown; one certainly outweighed doesn't.
    expect(strongest(unknown(2, true), known('black', 1, true))).toBeNull();
    expect(strongest(known('white', 1), unknown(2))).toBeNull();
    expect(strongest(known('white', 1, true), unknown(2))).toBe('white');
    expect(strongest(unknown(0), known('black', 2))).toBe('black');
    expect(strongest(unknown(0), known('black', 1))).toBeNull();
    expect(strongest(unknown(1, true), known('black', 2, true))).toBeNull();
    // Two known as strong: which stylesheet comes last is not known.
    expect(strongest(known('white', 0), known('black', 1))).toBeNull();
  });
});
