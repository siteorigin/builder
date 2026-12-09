/**
 * A `--so-border-*` token is a whole border (`border.default` is `1px solid var(--so-color-border)`), never a colour
 * (#3531). Written after a width and a style, as `1px solid var(--so-border-default, …)`, it makes
 * `1px solid 1px solid …`, which the browser drops, so the cart's discount field, its quantity stepper and the market
 * picker drew no border at all.
 */
import { describe, expect, it } from 'vitest';
import { SHOPIFY_CART_CSS } from '@generator/shopify-cart';
import { SHOPIFY_MARKET_CSS } from '@generator/shopify-market';
import { CONSENT_CSS } from '@generator/privacy-consent';
import { SHOP_FILES } from '@generator/commerce-files.generated';

/** A `--so-border-*` token after a border style or width, where it would repeat them. */
const BORDER_TOKEN_AFTER_STYLE =
  /(?:\b(?:none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)|\d(?:px|r?em|%)?|\b(?:thin|medium|thick))\s+var\(\s*--so-border-[\w-]*/gi;
/** A `--so-border-*` token as a border or outline colour longhand. */
const BORDER_TOKEN_AS_COLOUR = /\b(?:border|outline)(?:-[a-z-]+)?-color\s*:\s*var\(\s*--so-border-[\w-]*/gi;

const misuses = (css: string): string[] => [...(css.match(BORDER_TOKEN_AFTER_STYLE) ?? []), ...(css.match(BORDER_TOKEN_AS_COLOUR) ?? [])];

const generatorSources = import.meta.glob<string>('/src/generator/**/*.ts', { query: '?raw', import: 'default', eager: true });

describe('border tokens in the generated CSS (#3531)', () => {
  it('draws the cart, market picker and consent banner borders with the colour token', () => {
    for (const css of [SHOPIFY_CART_CSS, SHOPIFY_MARKET_CSS, CONSENT_CSS]) expect(misuses(css)).toEqual([]);
    expect(SHOPIFY_CART_CSS).toMatch(/:where\(\.so-cart__discount input\)[^}]*border: 1px solid var\(--so-color-control-edge, /);
    expect(SHOPIFY_CART_CSS).toMatch(/:where\(\.so-cart__quantity\)[^}]*border: 1px solid var\(--so-color-control-edge, /);
    expect(SHOPIFY_CART_CSS).toMatch(/:where\(\.so-cart-drawer__head\)[^}]*border-block-end: 1px solid var\(--so-color-border, /);
    expect(SHOPIFY_MARKET_CSS).toMatch(/:where\(\.so-market\)[^}]*border-block-start: 1px solid var\(--so-color-border, /);
    expect(SHOPIFY_MARKET_CSS).toMatch(/:where\(\.so-market__field select\)[^}]*border: 1px solid var\(--so-color-border, /);
    expect(CONSENT_CSS).toMatch(/:where\(\.so-consent\)[^}]*border-block-end: 1px solid var\(--so-color-border, /);
  });

  it('lets a theme set the shop gallery ratio and the shop controls edge (#5041)', () => {
    const file = (name: string) => SHOP_FILES.find(([n]) => n === name)?.[1] ?? '';
    const rule = (name: string, selector: string) =>
      file(name).match(new RegExp(`\n\t${selector.replace(/\./g, '\\.')}(?: [^{]*)? \\{([^}]*)\\}`))?.[1] ?? '';
    const edge = 'border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent));';
    expect(rule('ShopGallery.svelte', '.shop-gallery__image')).toContain('aspect-ratio: var(--so-shop-gallery-ratio, 1);');
    expect(file('ShopGallery.svelte').match(/aspect-ratio:/g)).toHaveLength(1);
    for (const [name, selector] of [
      ['ShopOptions.svelte', '.shop-options__value'],
      ['ShopOptions.svelte', '.shop-options__swatch'],
      ['ShopOptions.svelte', '.shop-options__select'],
      ['ShopPurchase.svelte', '.shop-buy__quantity']
    ] as const) {
      expect(rule(name, selector), selector).toContain(edge);
    }
    expect(file('ShopFilters.svelte')).toContain(edge);
    for (const [name, source] of SHOP_FILES) expect(source, name).not.toContain('currentColor 45%');
    const cartEdge = String.raw`border: 1px solid var\(--so-color-control-edge, color-mix\(in srgb, currentColor 52%, transparent\)\)`;
    expect(SHOPIFY_CART_CSS).toMatch(new RegExp(String.raw`:where\(\.so-cart__quantity\)[^}]*${cartEdge}`));
    expect(SHOPIFY_CART_CSS).toMatch(new RegExp(String.raw`:where\(\.so-cart__discount input\)[^}]*${cartEdge}`));
  });

  it('never puts a --so-border-* token after a width and style anywhere in the generator', () => {
    expect(Object.keys(generatorSources).length).toBeGreaterThan(10);
    const found = Object.entries(generatorSources).flatMap(([file, source]) => misuses(source).map((m) => `${file}: ${m}`));
    expect(found).toEqual([]);
  });

  it('recognises the mistake it guards against', () => {
    expect(misuses('border: 1px solid var(--so-border-default, currentColor);')).toHaveLength(1);
    expect(misuses('border-block-start: 2px dashed var(--so-border-strong);')).toHaveLength(1);
    expect(misuses('border: 1px var(--so-border-default);')).toHaveLength(1);
    expect(misuses('BORDER: 1PX SOLID VAR(--so-border-default);')).toHaveLength(1);
    expect(misuses('border-inline-start-color: var(--so-border-default);')).toHaveLength(1);
    expect(misuses('outline-color: var(--so-border-default);')).toHaveLength(1);
    expect(misuses('border: var(--so-border-default, 1px solid currentColor);')).toEqual([]);
    expect(misuses('border: 1px solid var(--so-color-border, currentColor);')).toEqual([]);
  });
});
