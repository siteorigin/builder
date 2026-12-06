/**
 * The placeholder prices a placement keeps (InstanceNode.samplePrices, see shared/sample-prices.ts) as its properties
 * are written: the page tool's writes name them, every other edit lets go of those whose text it changes, and a copy's
 * follow its list items to their new IDs.
 */
import type { ComponentDefinition, InstanceNode, ListItem, SamplePrice } from '@shared/types';
import { parsePricePath, priceText, samePlace, samplePriceAt, samplePricesOf, setSamplePrices } from '@shared/sample-prices';
import { fail } from './tree';

/**
 * After a write of `props` (every property, for a new placement): with `paths`, those properties' sample prices are
 * the ones the paths name, in the values as written; without, each keeps only those whose text is unchanged.
 */
export function writeSamplePrices(node: InstanceNode, def: ComponentDefinition, props: ReadonlySet<string> | null, paths: readonly string[] | undefined): void {
  const had = samplePricesOf(node);
  if (paths === undefined) {
    if (had.length) setSamplePrices(node, had.filter((m) => (props && !props.has(m.prop)) || priceText(node, def, m) === m.value));
    return;
  }
  const marks = had.filter((m) => props && !props.has(m.prop));
  for (const path of paths) {
    const at = parsePricePath(path) ?? fail(`samplePrices: "${path}" is not a place, such as "plans[0].price".`);
    if (props && !props.has(at.prop)) fail(`samplePrices: "${path}" is not in ${[...props].join(', ')}, the propert${props.size === 1 ? 'y' : 'ies'} written.`);
    const mark = samplePriceAt(node, def, at);
    if (typeof mark === 'string') fail(`samplePrices: "${path}": ${mark}.`);
    if (!marks.some((m) => samePlace(m, mark))) marks.push(mark);
  }
  setSamplePrices(node, marks);
}

/** A copy's list items get new IDs (copySubtree): its sample prices move to the new IDs of the same items. */
export function remapSamplePrices(node: InstanceNode, before: Record<string, unknown>): void {
  const had = samplePricesOf(node);
  if (!had.length) return;
  const out: SamplePrice[] = [];
  for (const m of had) {
    const from = before[m.prop];
    const to = node.props[m.prop];
    if (m.itemId === undefined || !Array.isArray(from) || !Array.isArray(to) || from === to) {
      out.push(m);
      continue;
    }
    const at = from.findIndex((it) => (it as ListItem | undefined)?.id === m.itemId);
    const id = at >= 0 ? (to[at] as ListItem | undefined)?.id : undefined;
    if (typeof id === 'string') out.push({ ...m, itemId: id });
  }
  setSamplePrices(node, out);
}
