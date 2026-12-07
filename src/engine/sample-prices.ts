/**
 * The placeholder prices a placement keeps (InstanceNode.samplePrices, see shared/sample-prices.ts) as its properties
 * are written: the page tool's writes name them, every other edit lets go of those whose text it changes, and a copy's
 * follow its list items to their new IDs.
 */
import type { ComponentDefinition, InstanceNode, ListItem, SamplePrice } from '@shared/types';
import { parsePricePath, priceText, samePlace, samplePriceAt, samplePricesOf, setSamplePrices } from '@shared/sample-prices';
import { fail } from './tree';

/**
 * After a write of `props` (every property, for a new placement): the placement keeps each sample price whose place
 * still holds the text it was written with, and with `paths`, gains those the write names in the values as written.
 * A named place that holds no price as written (a field a merge left to inherit) is passed over, never a refusal.
 */
export function writeSamplePrices(
  node: InstanceNode,
  def: ComponentDefinition,
  props: ReadonlySet<string> | null,
  paths: readonly string[] | undefined
): void {
  const had = samplePricesOf(node);
  const marks = had.filter((m) => (props && !props.has(m.prop)) || priceText(node, def, m) === m.value);
  for (const path of paths ?? []) {
    const at = parsePricePath(path) ?? fail(`samplePrices: "${path}" is not a place, such as "plans[0].price".`);
    if (props && !props.has(at.prop))
      fail(`samplePrices: "${path}" is not in ${[...props].join(', ')}, the propert${props.size === 1 ? 'y' : 'ies'} written.`);
    const mark = samplePriceAt(node, def, at);
    if (typeof mark !== 'string' && !marks.some((m) => samePlace(m, mark))) marks.push(mark);
  }
  if (marks.length !== had.length || paths?.length) setSamplePrices(node, marks);
}

/**
 * After a change of design (instance.swapComponent): each sample price stays where the new design shows its text at
 * the same place, or for a list item, at the field of the same name of the item with its ID, in whichever list holds
 * it. One the new design did not carry so goes.
 */
export function carrySamplePrices(node: InstanceNode, def: ComponentDefinition): void {
  const had = samplePricesOf(node);
  if (!had.length) return;
  const out: SamplePrice[] = [];
  for (const m of had) {
    if (priceText(node, def, m) === m.value) {
      out.push(m);
      continue;
    }
    if (m.itemId === undefined) continue;
    // The item, by its ID, in whichever list of the new design holds it, with its text in the field of the same name.
    // A field of another name holding the same text may be the author's own price: the mark goes rather than guess.
    let carried: SamplePrice | undefined;
    for (const [prop, schema] of Object.entries(def.properties)) {
      if (
        carried ||
        schema.type !== 'list' ||
        !Array.isArray(node.props[prop]) ||
        m.field === undefined ||
        schema.fields[m.field]?.type !== 'string'
      )
        continue;
      const item = (node.props[prop] as ListItem[]).find((it) => it?.id === m.itemId);
      if (item && item[m.field] === m.value) carried = { prop, itemId: m.itemId, field: m.field, value: m.value };
    }
    if (carried) out.push(carried);
  }
  setSamplePrices(node, out);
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
