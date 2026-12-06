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
export function writeSamplePrices(node: InstanceNode, def: ComponentDefinition, props: ReadonlySet<string> | null, paths: readonly string[] | undefined): void {
  const had = samplePricesOf(node);
  const marks = had.filter((m) => (props && !props.has(m.prop)) || priceText(node, def, m) === m.value);
  for (const path of paths ?? []) {
    const at = parsePricePath(path) ?? fail(`samplePrices: "${path}" is not a place, such as "plans[0].price".`);
    if (props && !props.has(at.prop)) fail(`samplePrices: "${path}" is not in ${[...props].join(', ')}, the propert${props.size === 1 ? 'y' : 'ies'} written.`);
    const mark = samplePriceAt(node, def, at);
    if (typeof mark !== 'string' && !marks.some((m) => samePlace(m, mark))) marks.push(mark);
  }
  if (marks.length !== had.length || paths?.length) setSamplePrices(node, marks);
}

/**
 * After a change of design (instance.swapComponent): each sample price goes where the new design carried its text, by
 * the same property and field, or for a list item, the item with its ID whose field of the same name, or else whose one
 * price field, holds that text. One the new design did not carry, or not certainly, goes.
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
    // The item, by its ID, in whichever list of the new design holds it: the field of the same name if it holds the
    // text, or else the one field holding it that is named for a price. Anything less certain lets the mark go.
    let carried: SamplePrice | undefined;
    for (const [prop, schema] of Object.entries(def.properties)) {
      if (carried || schema.type !== 'list' || !Array.isArray(node.props[prop])) continue;
      const item = (node.props[prop] as ListItem[]).find((it) => it?.id === m.itemId);
      if (!item) continue;
      const fields = Object.keys(schema.fields).filter((f) => schema.fields[f].type === 'string' && item[f] === m.value);
      const priced = fields.filter((f) => /price/i.test(f));
      const field = m.field !== undefined && fields.includes(m.field) ? m.field : priced.length === 1 ? priced[0] : undefined;
      if (field) carried = { prop, itemId: m.itemId, field, value: m.value };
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
