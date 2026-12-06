/**
 * The Riverside Bakery export (wordpress/export.xml) with two navigation menus (#3706), as WordPress writes them in an
 * export: a `nav_menu` term each, and `nav_menu_item` items filed under it, out of order in the file.
 *
 * Main (nested): Home (the site's own address) · About us (page 2, no words of its own) · Services (`#`), under it
 * Winter workshop (post 12), under that News (category 2), and Old post (post 3, in the trash) · Shop (another site, in
 * a new tab) · Summer plans (post 14, a draft).
 * Footer: Contact (an email address) · Spring menu (post 13).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cdata = (s: string) => `<![CDATA[${s}]]>`;
const meta = (key: string, value: string) => `<wp:postmeta><wp:meta_key>${cdata(key)}</wp:meta_key><wp:meta_value>${cdata(value)}</wp:meta_value></wp:postmeta>`;

interface Item {
  id: number;
  menu: 'main' | 'footer';
  order: number;
  title?: string;
  parent?: number;
  type: 'custom' | 'post_type' | 'taxonomy';
  object: string;
  objectId?: number;
  url?: string;
  target?: string;
}

/** A menu item as an export writes it. */
function item(it: Item): string {
  return [
    '<item>',
    `<title>${cdata(it.title ?? '')}</title>`,
    `<wp:post_id>${it.id}</wp:post_id>`,
    `<wp:status>${cdata('publish')}</wp:status>`,
    `<wp:post_type>${cdata('nav_menu_item')}</wp:post_type>`,
    `<wp:menu_order>${it.order}</wp:menu_order>`,
    `<category domain="nav_menu" nicename="${it.menu}">${cdata(it.menu === 'main' ? 'Main' : 'Footer')}</category>`,
    meta('_menu_item_type', it.type),
    meta('_menu_item_menu_item_parent', String(it.parent ?? 0)),
    meta('_menu_item_object_id', String(it.objectId ?? it.id)),
    meta('_menu_item_object', it.object),
    meta('_menu_item_target', it.target ?? ''),
    meta('_menu_item_url', it.url ?? ''),
    '</item>'
  ].join('');
}

export const MENU_ITEMS: Item[] = [
  // Listed out of order: the site's order is their menu order.
  { id: 107, menu: 'main', order: 7, title: 'Shop', type: 'custom', object: 'custom', url: 'https://shop.example/', target: '_blank' },
  { id: 101, menu: 'main', order: 1, title: 'Home', type: 'custom', object: 'custom', url: 'https://riverside.example/' },
  { id: 102, menu: 'main', order: 2, type: 'post_type', object: 'page', objectId: 2 },
  { id: 103, menu: 'main', order: 3, title: 'Services', type: 'custom', object: 'custom', url: '#' },
  { id: 104, menu: 'main', order: 4, parent: 103, type: 'post_type', object: 'post', objectId: 12 },
  { id: 105, menu: 'main', order: 5, parent: 104, type: 'taxonomy', object: 'category', objectId: 2 },
  { id: 106, menu: 'main', order: 6, parent: 103, type: 'post_type', object: 'post', objectId: 3 },
  { id: 108, menu: 'main', order: 8, type: 'post_type', object: 'post', objectId: 14 },
  { id: 202, menu: 'footer', order: 2, type: 'post_type', object: 'post', objectId: 13 },
  { id: 201, menu: 'footer', order: 1, title: 'Contact', type: 'custom', object: 'custom', url: 'mailto:hello@riverside.example' }
];

/** The export's text with the menus' terms and items added. */
export function menuExport(items: Item[] = MENU_ITEMS): string {
  const xml = readFileSync(join(__dirname, 'wordpress', 'export.xml'), 'utf8');
  const terms = [
    `<wp:term><wp:term_id>30</wp:term_id><wp:term_taxonomy>${cdata('nav_menu')}</wp:term_taxonomy><wp:term_slug>${cdata('main')}</wp:term_slug><wp:term_name>${cdata('Main')}</wp:term_name></wp:term>`,
    `<wp:term><wp:term_id>31</wp:term_id><wp:term_taxonomy>${cdata('nav_menu')}</wp:term_taxonomy><wp:term_slug>${cdata('footer')}</wp:term_slug><wp:term_name>${cdata('Footer')}</wp:term_name></wp:term>`
  ].join('');
  return xml.replace('</channel>', `${terms}${items.map(item).join('')}</channel>`);
}
