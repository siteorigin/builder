/**
 * The shared footer's columns of page links (#4941). Foundation's footer shows a column of links only while a link
 * names it in its Column (one naming none, or a column it does not have, is in the first). A heading for a column no
 * link is in shows nowhere, so its field is left out of the footer's Content until a link is moved there, keeping Links
 * and the contact heading easy to find. The first column's heading always stays: a new link goes there. The headings
 * of columns that have links stay in the "One row" layout too, as Find and replace still lists them there
 * (footerColumnHeadings in generator/checks.ts).
 */
import { rendersAsShipped } from '@engine/shipped-copy';
import { propRuleState } from './prop-rules';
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

/** A group of page links the shared footer shows: the value a link's Column takes to be in it, and its name. */
export interface FooterGroup {
  value: string;
  name: string;
}

/**
 * The groups of page links the shared footer shows, in order: each of its columns that has a link, named by its
 * heading, or by the Column option's own label while it has none (or one bound to data). A heading that another group
 * is named too is followed by that label, so each can be told apart. Every first-party theme's footer, and a project's
 * own that follows them, names its headings `linksHeading`, `links2Heading` and so on. Empty when the footer's links
 * have no Column, there are none, one's Column is bound to data, or its layout shows every link in one row: a footer's
 * One row, or a layout whose property rules hide every later heading.
 */
export function footerGroups(def: ComponentDefinition | undefined, node: Pick<InstanceNode, 'props' | 'variants'>): FooterGroup[] {
  const list = def?.properties.links;
  const column = list?.type === 'list' ? list.fields.column : undefined;
  if (!def || list?.type !== 'list' || column?.type !== 'enum') return [];
  const links = node.props.links ?? list.default;
  if (!Array.isArray(links)) return [];
  const rules = propRuleState(def, { props: node.props, variants: node.variants });
  if (def.componentId === 'shell.footer' && rules.holds({ axis: 'layout', equals: 'minimal' }) === true) return [];
  const used = new Set<string>();
  for (const item of links) {
    const value = item && typeof item === 'object' ? (item as Record<string, unknown>).column : undefined;
    // A Column bound to data is known only where the footer renders, so which groups show is too.
    if (value != null && typeof value !== 'string') return [];
    used.add(column.options.some((o) => o.value === value) ? (value as string) : column.default);
  }
  const shown = column.options.filter((o) => used.has(o.value));
  const headingOf = (value: string) => (value === '1' ? 'linksHeading' : `links${value}Heading`);
  const later = column.options.map((o) => headingOf(o.value)).filter((key) => key !== 'linksHeading' && def.properties[key]);
  if (later.length && later.every((key) => rules.visible(key) === false)) return [];
  const groups = shown.map((o) => {
    const own = rules.value(headingOf(o.value));
    const heading = typeof own === 'string' ? own.trim().replace(/\s+/g, ' ') : '';
    return { value: o.value, label: o.label, heading, name: heading || o.label };
  });
  const shared = (g: (typeof groups)[number]) => groups.some((o) => o !== g && o.name.toLowerCase() === g.name.toLowerCase());
  return groups.map((g) => ({ value: g.value, name: g.heading && shared(g) ? `${g.heading} (${g.label})` : g.name }));
}
