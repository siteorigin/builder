/**
 * The shared footer's columns of page links (#4941). Foundation's footer shows a column of links only while a link
 * names it in its Column (one naming none, or a column it does not have, is in the first). A heading for a column no
 * link is in shows nowhere, so its field is left out of the footer's Content until a link is moved there, keeping Links
 * and the contact heading easy to find. The first column's heading always stays: a new link goes there. The headings
 * of columns that have links stay in the "One row" layout too, as Find and replace still lists them there
 * (footerColumnHeadings in generator/checks.ts).
 */
import { rendersAsShipped } from '@engine/shipped-copy';
import type { ComponentDefinition, InstanceNode } from './types';

/** The heading of each column after the first, by the value a link's Column takes for it. */
const LATER_HEADINGS: ReadonlyArray<readonly [string, string]> = [
  ['2', 'links2Heading'],
  ['3', 'links3Heading'],
  ['4', 'links4Heading']
];

/**
 * The footer's column headings that show nowhere as the placement stands: those of the columns after the first that
 * no link is in. Only for the footer exactly as Foundation ships it (rendersAsShipped): a copy made unique decides in
 * its own code what its headings do. Links bound to data or filled from a collection, or a Column bound to data, are
 * known only where the footer renders, so every heading stays then.
 */
export function footerColumnHiddenProps(
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  listSources?: InstanceNode['listSources']
): string[] {
  if (!def || def.componentId !== 'shell.footer' || !rendersAsShipped(def)) return [];
  const later = LATER_HEADINGS.filter(([, key]) => def.properties[key]?.type === 'string');
  const list = def.properties.links;
  if (!later.length || list?.type !== 'list' || list.fields.column?.type !== 'enum') return [];
  if (Object.hasOwn(listSources ?? {}, 'links')) return [];
  const links = Object.hasOwn(props, 'links') ? props.links : list.default;
  if (!Array.isArray(links)) return [];
  const used = new Set<string>();
  for (const item of links) {
    const column = item && typeof item === 'object' ? (item as Record<string, unknown>).column : undefined;
    // A Column bound to data (or holding anything but a column's value) is known only where the footer renders.
    if (column != null && typeof column !== 'string') return [];
    used.add(typeof column === 'string' && later.some(([value]) => value === column) ? column : '1');
  }
  return later.filter(([value]) => !used.has(value)).map(([, key]) => key);
}
