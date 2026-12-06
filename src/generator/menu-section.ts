/**
 * What Foundation's Menu / price list shows (#2283), for everything that reads a page's words without running its code:
 * the Markdown copies, the site's own search, the heading outline and Project health. Its markup groups the items by the
 * category each names, so no managed design can stand for it (generator/shipped-outlines.ts); the grouping here is the
 * component's own, and tests/unit/foundation-html.test.ts holds the two together. For a definition as the app ships it only
 * (rendersAsShipped): any other code decides for itself what it shows.
 */
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { isBinding } from '@shared/types';
import { rendersAsShipped } from '@engine/shipped-copy';
import { itemHeadingFor } from '@shared/item-heading';
import { codePartsHidden } from './checks';

export interface MenuItem {
  name: string;
  price: string;
  description: string;
  badges: string[];
}
export interface MenuGroup {
  /** The category's heading; '' for the items that name none, which come first. */
  label: string;
  items: MenuItem[];
}
export interface MenuSection {
  /** Its heading's words, or '' without one or while its placement hides it at every size. */
  heading: string;
  /** The level of its categories' headings, one below its own. */
  categoryLevel: number;
  /** Its categories as their headings are read: '' too while the placement hides those headings. One whose items it hides has none. */
  groups: MenuGroup[];
}

const words = (v: unknown): string => (v && (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '');

/** Whether `def` is the Menu / price list as the app ships it. */
export const isMenuSection = (def: ComponentDefinition): boolean => def.componentId === 'pricing.menu' && rendersAsShipped(def);

/** What a placement of it shows with these effective values, less the parts the placement hides at every size. */
export function menuSection(def: ComponentDefinition, props: Readonly<Record<string, unknown>>, n: InstanceNode): MenuSection {
  const hidden = (...parts: string[]) => codePartsHidden(def, n, parts);
  const schema = def.properties.items;
  const fields = schema?.type === 'list' ? schema.fields : {};
  // A row's value the placement never set is its field's default, as the site fills it in; a list handed in by the
  // design around it arrives as that design gives it.
  const filled = !isBinding(n.props.items);
  const field = (r: Record<string, unknown>, k: string) =>
    words(Object.hasOwn(r, k) || !filled ? r[k] : (fields[k] as { default?: unknown } | undefined)?.default);
  const named = new Map<string, MenuGroup>();
  const plain: MenuGroup = { label: '', items: [] };
  const [noItems, noNames, noPrices, noCategories] = [hidden('item'), hidden('item', 'name'), hidden('item', 'price'), hidden('category')];
  for (const r of Array.isArray(props.items) ? (props.items as unknown[]) : []) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const [name, price, description, tags] = ['name', 'price', 'description', 'tags'].map((k) => field(row, k));
    const badges = tags
      .split(/[,،，、]/)
      .map(words)
      .filter(Boolean);
    if (!name && !price && !description && !badges.length) continue;
    const label = field(row, 'category');
    const key = label.toLowerCase();
    let group = key ? named.get(key) : plain;
    if (!group) named.set(key, (group = { label: noCategories ? '' : label, items: [] }));
    const item = { name: noNames ? '' : name, price: noPrices ? '' : price, description, badges };
    if (!noItems && (item.name || item.price || description || badges.length)) group.items.push(item);
  }
  return {
    heading: hidden('heading') ? '' : words(props.heading),
    categoryLevel: Number(itemHeadingFor(props.headingLevel)[1]),
    groups: [plain, ...named.values()].filter((g) => g.label || g.items.length)
  };
}
