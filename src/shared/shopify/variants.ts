/**
 * Which combinations of a product's options can be chosen and bought, for a product page's controls (#3220). Shopify
 * says it for every combination at once (`encodedVariantExistence`, `encodedVariantAvailability`), however many variants
 * there are, so a sold-out combination is told from one the product does not come in without reading every variant.
 * Nothing here assumes how many options there are, or that a page of variants holds them all.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { Product, ProductVariant, SelectedOption } from './operations';

/** What is known of one combination: it can be bought, it is sold out, the product does not come in it, or no one has said. */
export type CombinationState = 'available' | 'sold-out' | 'missing' | 'unknown';

/** What reading a product's combinations needs of it. */
export type VariantChoices = Pick<Product, 'options' | 'encodedVariantExistence' | 'encodedVariantAvailability' | 'variants'>;

/** The most combinations an encoded string is read for: Shopify's own limit on a product's variants, with room. */
const MAX_COMBINATIONS = 10_000;

/**
 * The combinations an encoded string names, each as its options' value indexes joined by commas (`0,2`), or null when
 * it is not one this code can read. The format is a tree: `v1_0:0-2,1:0 2,` is value 0 of the first option with 0 to 2
 * of the second, and value 1 with 0 and 2. `sizes` is how many values each option has; a combination outside them, or
 * of another length, makes the whole string unreadable rather than a guess.
 */
export function decodeVariants(encoded: string | null | undefined, sizes: readonly number[]): ReadonlySet<string> | null {
  if (typeof encoded !== 'string' || !sizes.length) return null;
  if (encoded === '' || encoded === 'v1_') return new Set();
  if (!encoded.startsWith('v1_')) return null;
  const text = encoded.slice(3);
  const out = new Set<string>();
  let at = 0;
  const number = (): number => {
    const m = /^\d{1,5}/.exec(text.slice(at, at + 5));
    if (!m) throw new RangeError();
    at += m[0].length;
    return Number(m[0]);
  };
  const level = (path: number[]) => {
    const depth = path.length;
    while (at < text.length && text[at] !== ',') {
      if (text[at] === ' ') {
        at++;
        continue;
      }
      const from = number();
      let to = from;
      if (text[at] === '-') {
        at++;
        to = number();
      }
      if (to < from || to >= sizes[depth]) throw new RangeError();
      if (text[at] === ':') {
        if (depth + 1 >= sizes.length) throw new RangeError();
        at++;
        const start = at;
        for (let i = from; i <= to; i++) {
          at = start;
          const before = out.size;
          level([...path, i]);
          // A branch that names no combination is not this format.
          if (out.size === before) throw new RangeError();
        }
        if (text[at] === ',') at++;
      } else {
        if (depth + 1 !== sizes.length) throw new RangeError();
        for (let i = from; i <= to; i++) {
          out.add([...path, i].join(','));
          if (out.size > MAX_COMBINATIONS) throw new RangeError();
        }
      }
    }
  };
  try {
    level([]);
    // A last comma closes the last group; anything after that is not this format.
    return at >= text.length && out.size ? out : null;
  } catch {
    return null;
  }
}

const sameTuple = (a: readonly SelectedOption[], b: readonly SelectedOption[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.name === x.name && y.value === x.value));

/** The variant with exactly these options among those given, or undefined. */
export const variantOf = (variants: readonly ProductVariant[], selected: readonly SelectedOption[]): ProductVariant | undefined =>
  variants.find((v) => sameTuple(v.selectedOptions, selected));

/**
 * What a product says of a combination of its options, as a function of it, its strings read once. It asks the variants
 * read with the product first, then the encoded strings, and says `unknown` when neither settles it.
 */
export function combinationStates(product: VariantChoices): (selected: readonly SelectedOption[]) => CombinationState {
  const sizes = product.options.map((o) => o.optionValues.length);
  const exists = decodeVariants(product.encodedVariantExistence, sizes);
  const sells = decodeVariants(product.encodedVariantAvailability, sizes);
  const whole = !product.variants.pageInfo.hasNextPage;
  return (selected) => {
    const known = variantOf(product.variants.nodes, selected);
    if (known) return known.availableForSale ? 'available' : 'sold-out';
    if (whole) return 'missing';
    const key = product.options.map((o) => o.optionValues.findIndex((v) => v.name === selected.find((s) => s.name === o.name)?.value));
    if (key.includes(-1)) return 'unknown';
    const path = key.join(',');
    if (exists && !exists.has(path)) return 'missing';
    if (sells && exists) return sells.has(path) ? 'available' : 'sold-out';
    return 'unknown';
  };
}

/** `selected` with one option's value changed: a value for every option of the product, in its order. */
export const withChoice = (selected: readonly SelectedOption[], name: string, value: string): SelectedOption[] =>
  selected.map((s) => (s.name === name ? { name, value } : s));

/**
 * The options a product page starts with: the visitor's choices where the product still has them, then the variant
 * Shopify offers first, then each option's first value. One for every option, in the product's order.
 */
export function startingOptions(
  product: Pick<Product, 'options' | 'selectedOrFirstAvailableVariant'>,
  chosen: Readonly<Record<string, string>> = {}
): SelectedOption[] {
  const first = product.selectedOrFirstAvailableVariant?.selectedOptions ?? [];
  return product.options.flatMap((o) => {
    const has = (v: string | undefined) => v !== undefined && o.optionValues.some((x) => x.name === v);
    const mine = Object.hasOwn(chosen, o.name) ? chosen[o.name] : undefined;
    const offered = first.find((s) => s.name === o.name)?.value;
    const value = has(mine) ? mine! : has(offered) ? offered! : o.optionValues[0]?.name;
    return value === undefined ? [] : [{ name: o.name, value }];
  });
}

/** Whether a product has a choice to make: not the single "Title / Default Title" option of a product without variants. */
export const hasChoices = (product: Pick<Product, 'options'>): boolean =>
  !(
    product.options.length === 0 ||
    (product.options.length === 1 &&
      product.options[0].name === 'Title' &&
      product.options[0].optionValues.length === 1 &&
      product.options[0].optionValues[0].name === 'Default Title')
  );
