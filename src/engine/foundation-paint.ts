/**
 * How the sections Foundation ships paint their own text (#2200), for the element contrast check
 * (pipeline/element-contrast). A code component's markup and stylesheet are its own, so nothing in a definition says
 * what colour its words end up or what is behind them. Builder vouches for its own release instead, as it does for
 * their copy (engine/shipped-copy): for each section listed here, the elements on the way from its root to each text
 * it shows and each slot it renders, with the classes and part hook (`so_o`) the markup gives each, and the colours,
 * text styles, fades and positions its stylesheet sets on them, rule by rule.
 *
 * - A rule is keyed by when it applies: `base` always; otherwise the options it needs, as `axis-option` joined by `+`,
 *   and a screen size after `@` (`@tablet` from tablet up, `@desktop`, `@phone` below tablet). The rules of each
 *   element come in the stylesheet's order, every one as strong as the element's own class (Foundation writes its
 *   conditions in `:where()`), so a later one wins where both apply.
 * - Values are the style properties the Inspector writes, a colour as its site style (`{ token: 'color.text' }`), a
 *   text style as its ID.
 * - Left out: what paints no text and nothing behind it (layout, spacing, borders), buttons and icons, which draw in
 *   their own colours, and the Call to action panel's inset ring, a hairline at its edge.
 *
 * It describes only a definition that renders exactly as the bundled one (rendersAsShipped). tests/unit/
 * foundation-paint.test.ts reads each committed release's Svelte source and holds every entry to its markup and its
 * stylesheet.
 */
import type { ComponentDefinition, StyleProps } from '@shared/types';
import { rendersAsShipped } from './shipped-copy';

/** One element of a shipped section's markup, on the way to a text or a slot. */
export interface PaintNode {
  /** The tag it renders with; for a text whose tag a property picks, what it is when the property says nothing. */
  tag: string;
  /** The classes its markup always gives it, its own first. */
  classes: string[];
  /** The part whose override class it carries (`so_o`); for a list's part, its item's class too (`so_oi`). */
  part?: string;
  /** Its stylesheet's rules (see the comment at the top). */
  rules?: Record<string, StyleProps>;
  /**
   * The words it shows: a property's, or a field of its list's item; and the property that picks its tag, or for an
   * item's title (`itemHeading`), that its tag is one level below the section's `headingLevel` (shared/item-heading.ts).
   */
  text?: { prop?: string; field?: string; tagProp?: string; itemHeading?: boolean; rich?: boolean };
  /** Rendered once per item of this list property. */
  each?: string;
  /** The slot whose content it renders, and nothing else. */
  slot?: string;
  children?: PaintNode[];
}

const T = (id: string) => ({ token: `color.${id}` });

/** A section's band: the page's ground and text colour, or those of the tone chosen. */
function band(cls: string, tones: { muted?: true; inverse?: true; brand?: true }, children: PaintNode[]): PaintNode {
  const rules: Record<string, StyleProps> = { base: { background: T('background'), color: T('text') } };
  if (tones.muted) rules['tone-muted'] = { background: T('surface-alt') };
  if (tones.inverse) rules['tone-inverse'] = { background: T('inverse'), color: T('on-inverse') };
  if (tones.brand) rules['tone-brand'] = { background: T('brand'), color: T('on-brand') };
  return { tag: 'section', classes: [cls, 'so-section'], part: 'root', rules, children };
}

/** An eyebrow in the brand colour, in the accent on a dark band. */
const eyebrow = (cls: string, part?: string): PaintNode => ({
  tag: 'p',
  classes: [cls],
  ...(part ? { part } : {}),
  rules: { base: { textStyle: 'text.eyebrow', color: T('brand') }, 'tone-inverse': { color: T('accent') } },
  text: { prop: 'eyebrow' }
});
const heading = (cls: string, style: string): PaintNode => ({ tag: 'h2', classes: [cls], part: 'heading', rules: { base: { textStyle: style } }, text: { prop: 'heading', tagProp: 'headingLevel' } });
/** Supporting text, muted, and faded on a dark band. */
const lead = (cls: string, part?: string): PaintNode => ({
  tag: 'p',
  classes: [cls],
  ...(part ? { part } : {}),
  rules: { base: { textStyle: 'text.lead', color: T('muted') }, 'tone-inverse': { color: T('on-inverse'), opacity: 0.78 } },
  text: { prop: 'lead' }
});
/** Pinned beside what scrolls past it, from tablet up: what is behind it is not known there. */
const PINNED: StyleProps = { position: 'sticky', inset: 'calc(var(--so-header-offset, 4.5rem) + 1.5rem)' };

/** By component ID, each section's root. */
export const FOUNDATION_PAINT: Readonly<Record<string, PaintNode>> = {
  'hero.split': band('hero', { muted: true, inverse: true }, [
    {
      tag: 'div',
      classes: ['hero__inner'],
      part: 'container',
      children: [
        {
          tag: 'div',
          classes: ['hero__grid'],
          children: [{ tag: 'div', classes: ['hero__content'], children: [eyebrow('hero__eyebrow', 'eyebrow'), { ...heading('hero__heading', 'text.h1'), tag: 'h1' }, lead('hero__lead', 'lead')] }]
        }
      ]
    }
  ]),
  'features.grid': band('features', { muted: true, inverse: true }, [
    {
      tag: 'div',
      classes: ['features__inner'],
      children: [
        { tag: 'div', classes: ['features__intro'], rules: { 'layout-sticky-split@tablet': PINNED }, children: [eyebrow('features__eyebrow'), heading('features__heading', 'text.h2'), lead('features__lead')] },
        {
          tag: 'ul',
          classes: ['features__grid'],
          part: 'grid',
          rules: { base: { background: T('surface') } },
          children: [
            {
              tag: 'li',
              classes: ['features__card', 'so-surface'],
              part: 'card',
              each: 'items',
              rules: { base: { color: T('text') } },
              children: [
                { tag: 'h3', classes: ['features__title'], part: 'cardTitle', rules: { base: { textStyle: 'text.h3' } }, text: { field: 'title', itemHeading: true } },
                { tag: 'p', classes: ['features__text'], rules: { base: { color: T('muted') } }, text: { field: 'description' } }
              ]
            }
          ]
        }
      ]
    }
  ]),
  'content.text': band('text', { muted: true, inverse: true }, [
    {
      tag: 'div',
      classes: ['text__inner'],
      children: [
        { tag: 'div', classes: ['text__intro'], children: [eyebrow('text__eyebrow'), heading('text__heading', 'text.h2')] },
        { tag: 'div', classes: ['text__body'], part: 'body', rules: { base: { textStyle: 'text.body' } }, text: { prop: 'body', rich: true } }
      ]
    }
  ]),
  'cta.banner': {
    ...band('cta', {}, []),
    children: [
      {
        tag: 'div',
        classes: ['cta__inner'],
        children: [
          {
            tag: 'div',
            classes: ['cta__panel'],
            part: 'panel',
            rules: {
              base: { background: T('brand'), color: T('on-brand') },
              'tone-muted': { background: T('surface-alt'), color: T('text') },
              'tone-inverse': { background: T('inverse'), color: T('on-inverse') }
            },
            children: [
              {
                tag: 'div',
                classes: ['cta__copy'],
                children: [
                  { tag: 'p', classes: ['cta__eyebrow'], rules: { base: { textStyle: 'text.eyebrow' }, 'tone-muted': { color: T('brand') }, 'tone-inverse': { color: T('accent') } }, text: { prop: 'eyebrow' } },
                  { ...heading('cta__heading', 'text.h1'), tag: 'h2' },
                  { tag: 'p', classes: ['cta__lead'], part: 'lead', rules: { base: { textStyle: 'text.lead' }, 'tone-muted': { color: T('muted') } }, text: { prop: 'lead' } }
                ]
              }
            ]
          }
        ]
      }
    ]
  },
  'layout.section': band('section', { muted: true, inverse: true, brand: true }, [{ tag: 'div', classes: ['section__inner'], part: 'container', slot: 'content' }]),
  'layout.split': band('split', { muted: true, inverse: true }, [
    {
      tag: 'div',
      classes: ['split__inner'],
      part: 'container',
      children: [
        { tag: 'div', classes: ['split__primary'], part: 'primary', slot: 'primary' },
        { tag: 'div', classes: ['split__secondary'], part: 'secondary', slot: 'secondary', rules: { 'sticky-pin-secondary@tablet': PINNED } }
      ]
    }
  ])
};

/** How `def` paints its text (FOUNDATION_PAINT), when it renders exactly as a section Foundation ships; none otherwise. */
export function foundationPaint(def: ComponentDefinition): PaintNode | undefined {
  const model = Object.hasOwn(FOUNDATION_PAINT, def.componentId) ? FOUNDATION_PAINT[def.componentId] : undefined;
  return model && rendersAsShipped(def) ? model : undefined;
}

const SIZES = ['phone', 'tablet', 'desktop'] as const;
const FROM: Record<string, readonly (typeof SIZES)[number][]> = { phone: ['phone'], tablet: ['tablet', 'desktop'], desktop: ['desktop'] };

/**
 * An element's rules for the options a placement chose (`option`), as one layer of styles: the rules that apply,
 * a later one winning where both do. Null when a rule's key can't be read.
 */
export function paintStyles(rules: PaintNode['rules'], option: (axis: string) => string): Record<string, StyleProps> | null {
  const out: Record<string, StyleProps> = {};
  for (const [key, props] of Object.entries(rules ?? {})) {
    const [when, size] = key.split('@');
    if (size !== undefined && !Object.hasOwn(FROM, size)) return null;
    const applies =
      when === 'base' ||
      when.split('+').every((c) => {
        const dash = c.indexOf('-');
        return dash > 0 && option(c.slice(0, dash)) === c.slice(dash + 1);
      });
    if (!applies) continue;
    for (const scope of size === undefined ? ['base'] : FROM[size]) out[scope] = { ...out[scope], ...props };
  }
  return out;
}
