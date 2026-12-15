/**
 * A small museum's export from a site Polylang translates (#6312): Home, Visit, Collection and Shop in English, French
 * and Arabic, Tours in English and French alone, no posts, and a primary menu for each language of five, five and four
 * links, as WordPress writes them in an export, which names no theme location for any.
 */
const cdata = (s: string) => `<![CDATA[${s}]]>`;
const term = (id: number, taxonomy: string, slug: string, name: string, description = '') =>
  `<wp:term><wp:term_id>${id}</wp:term_id><wp:term_taxonomy>${taxonomy}</wp:term_taxonomy><wp:term_slug>${slug}</wp:term_slug><wp:term_name>${cdata(name)}</wp:term_name>${description ? `<wp:term_description>${cdata(description)}</wp:term_description>` : ''}</wp:term>`;
const language = (id: number, slug: string, name: string, locale: string) =>
  term(id, 'language', slug, name, `a:1:{s:6:"locale";s:${locale.length}:"${locale}";}`);

type Lang = 'en' | 'fr' | 'ar';
/** Each page: its ID, language, set of versions, title and address. */
const PAGES: Array<[number, Lang, string, string, string]> = [
  [10, 'en', 'home', 'Home', '/'],
  [11, 'fr', 'home', 'Accueil', '/fr/'],
  [12, 'ar', 'home', 'الرئيسية', '/ar/'],
  [13, 'en', 'visit', 'Visit', '/visit/'],
  [14, 'fr', 'visit', 'Visiter', '/fr/visiter/'],
  [15, 'ar', 'visit', 'زيارة', '/ar/ziyara/'],
  [16, 'en', 'collection', 'Collection', '/collection/'],
  [17, 'fr', 'collection', 'Les collections', '/fr/collections/'],
  [18, 'ar', 'collection', 'المجموعة', '/ar/majmua/'],
  [19, 'en', 'shop', 'Museum shop', '/museum-shop/'],
  [20, 'fr', 'shop', 'Boutique', '/fr/boutique/'],
  [21, 'ar', 'shop', 'المتجر', '/ar/matjar/'],
  [22, 'en', 'tours', 'Tours', '/tours/'],
  [23, 'fr', 'tours', 'Visites guidées', '/fr/visites/']
];
export const MUSEUM_MENUS: Array<{ id: number; slug: string; name: string; pages: number[] }> = [
  { id: 40, slug: 'primary-en', name: 'Primary', pages: [10, 13, 16, 22, 19] },
  { id: 41, slug: 'primary-fr', name: 'Principal', pages: [11, 14, 17, 23, 20] },
  { id: 42, slug: 'primary-ar', name: 'القائمة', pages: [12, 15, 18, 21] }
];

const page = ([id, lang, set, title, path]: (typeof PAGES)[number]) =>
  `<item><title>${cdata(title)}</title><link>https://museum.example${path}</link><wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type><wp:status>publish</wp:status><wp:post_name>${path.split('/').filter(Boolean).pop() ?? 'home'}</wp:post_name><category domain="language" nicename="${lang}">${cdata(lang)}</category><category domain="post_translations" nicename="pll_${set}">${cdata(`pll_${set}`)}</category><content:encoded>${cdata(`<p>${title}.</p>`)}</content:encoded></item>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${cdata(key)}</wp:meta_key><wp:meta_value>${cdata(value)}</wp:meta_value></wp:postmeta>`;
const link = (menu: (typeof MUSEUM_MENUS)[number], target: number, order: number) =>
  `<item><title></title><wp:post_id>${menu.id * 10 + order}</wp:post_id><wp:status>publish</wp:status><wp:post_type>nav_menu_item</wp:post_type><wp:menu_order>${order}</wp:menu_order><category domain="nav_menu" nicename="${menu.slug}">${cdata(menu.name)}</category>${meta('_menu_item_type', 'post_type')}${meta('_menu_item_menu_item_parent', '0')}${meta('_menu_item_object_id', String(target))}${meta('_menu_item_object', 'page')}${meta('_menu_item_url', '')}</item>`;

export const museumExport = (menus = MUSEUM_MENUS): string =>
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Museum</title><link>https://museum.example</link><language>en-US</language><wp:wxr_version>1.2</wp:wxr_version>${[
    language(2, 'en', 'English', 'en_US'),
    language(3, 'fr', 'Français', 'fr_FR'),
    language(4, 'ar', 'العربية', 'ar'),
    ...menus.map((m) => term(m.id, 'nav_menu', m.slug, m.name)),
    ...PAGES.map(page),
    ...menus.flatMap((m) => m.pages.map((p, i) => link(m, p, i + 1)))
  ].join('')}</channel></rss>`;
