/**
 * How Foundation's sections paint their text, exactly as the Builder listed it by hand (src/engine/foundation-paint.ts)
 * before each section declared it in its manifest (`paint`, #3809). tests/unit/section-paint.test.ts holds both of
 * Foundation's releases to it, so the contrast check reads Foundation's sections as it did: changing one is a decision
 * made in both repositories.
 */
import type { StyleProps } from '@shared/types';
import type { PaintNode } from '@shared/section-paint';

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
const PINNED: StyleProps = { position: 'sticky', top: 'calc(var(--so-header-offset, 4.5rem) + 1.5rem)' };

/** By component ID, each section's root. */
export const FOUNDATION_PAINT: Readonly<Record<string, PaintNode>> = {
  'hero.split': band('hero', { muted: true, inverse: true }, [
    {
      tag: 'div',
      classes: ['hero__inner'],
      part: 'container',
      children: [{ tag: 'div', classes: ['hero__content'], children: [eyebrow('hero__eyebrow', 'eyebrow'), { ...heading('hero__heading', 'text.h1'), tag: 'h1' }, lead('hero__lead', 'lead')], part: 'content' }]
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
