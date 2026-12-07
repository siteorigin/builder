/**
 * Foundation's Product grid (`shop.product-grid`), which shows a collection's products or the products chosen in it
 * (`productGrid` in generator/commerce/shop.svelte.js reads one or the other by its `source`, #4225). Its Content leaves
 * out the source it is not reading: the chosen Products list while it shows a collection, and the Collection while it
 * shows chosen products. Each keeps its value for a switch back, and a source bound to data, only known where the page
 * renders, leaves both in.
 */
import { isBindingRef, type ComponentDefinition } from './types';

export const PRODUCT_GRID_COMPONENT_ID = 'shop.product-grid';

export function productGridHiddenProps(def: ComponentDefinition | undefined, props: Record<string, unknown>): string[] {
  const schema = def?.properties?.source;
  if (!def || def.componentId !== PRODUCT_GRID_COMPONENT_ID || schema?.type !== 'enum') return [];
  const source = Object.hasOwn(props, 'source') ? props.source : schema.default;
  if (isBindingRef(source)) return [];
  // The grid reads its chosen products for "manual" alone: any other value, unset or not, shows a collection.
  const unused = source === 'manual' ? ['collection'] : ['products'];
  return unused.filter((p) => Object.hasOwn(def.properties, p));
}
