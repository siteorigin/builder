/**
 * Foundation's Logo strip (`logos.strip`), whose Ticker layout moves the row past (#3496). Its Content leaves out the
 * ticker's Speed and Direction while it wraps, where they change nothing. Each keeps its value for a switch back, and
 * a layout bound to data, only known where the page renders, leaves them in.
 */
import type { ComponentDefinition, InstanceNode } from './types';

export const LOGO_STRIP_COMPONENT_ID = 'logos.strip';

export function logoStripHiddenProps(def: ComponentDefinition | undefined, variants: InstanceNode['variants']): string[] {
  const axis = def?.variantAxes?.layout;
  if (!def || def.componentId !== LOGO_STRIP_COMPONENT_ID || !axis?.options || !Object.hasOwn(axis.options, 'ticker')) return [];
  const own = variants && Object.hasOwn(variants, 'layout') ? variants.layout : undefined;
  // A choice the axis no longer offers shows the wrapping row, as the axis default does.
  const layout = own === undefined || (typeof own === 'string' && !Object.hasOwn(axis.options, own)) ? axis.default : own;
  if (typeof layout !== 'string' || layout === 'ticker') return [];
  return ['speed', 'direction'].filter((p) => Object.hasOwn(def.properties ?? {}, p));
}
