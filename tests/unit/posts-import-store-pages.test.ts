/**
 * The pages of a WooCommerce shop in a WordPress import (#6177): its product list, cart, checkout and account page
 * show only what WooCommerce draws, so each arrives as a draft that says what it was and needs, its menu links left
 * out unless the author keeps them going to the old shop. An export's are told by their blocks and shortcodes (and the
 * product list by its usual address, empty, beside products); a database's by WooCommerce's own options.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu } from '@engine/tree';
import type { ProjectState } from '@shared/types';
import { readWxr } from '../../src/main/posts-import/wxr';
import { keptItem, keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { WORDPRESS_OPTIONS } from '../../src/main/posts-import/wordpress-dump';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { checkPlan, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { menuOperations } from '../../src/main/posts-import/menus';
import { STORE_PAGE_OPTIONS, storePageOfText, wooBlocksNote } from '../../src/main/posts-import/store-pages';
import type { ParsedSource } from '../../src/main/posts-import/source';
import type { WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { MENU_ITEMS, menuExport } from './fixtures/posts-import/wordpress-menus';

const fresh = () => createStarterState('business', 'Riverside Bakery', false);
const pagesOf = (state: ProjectState) => Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

const cdata = (s: string) => `<![CDATA[${s}]]>`;
const page = (id: number, title: string, slug: string, content: string, type = 'page') =>
  `<item><title>${cdata(title)}</title><link>https://riverside.example/${slug}/</link><content:encoded>${cdata(content)}</content:encoded><wp:post_id>${id}</wp:post_id><wp:post_name>${cdata(slug)}</wp:post_name><wp:post_date>${cdata('2026-01-02 10:00:00')}</wp:post_date><wp:status>${cdata('publish')}</wp:status><wp:post_type>${cdata(type)}</wp:post_type></item>`;

const CART =
  '<!-- wp:woocommerce/cart --><div class="wp-block-woocommerce-cart alignwide is-loading"><!-- wp:woocommerce/filled-cart-block --><div class="wp-block-woocommerce-filled-cart-block"></div><!-- /wp:woocommerce/filled-cart-block --></div><!-- /wp:woocommerce/cart -->';
const CHECKOUT =
  '<!-- wp:woocommerce/checkout --><div class="wp-block-woocommerce-checkout alignwide wc-block-checkout is-loading"></div><!-- /wp:woocommerce/checkout -->';
const ACCOUNT = '<!-- wp:shortcode -->[woocommerce_my_account]<!-- /wp:shortcode -->';

/** The Riverside export as WooCommerce leaves it: its four store pages, a gift guide, a product, and Shop, Basket and My account in the menu. */
function shopExport({ products = true } = {}): string {
  const menu = [
    ...MENU_ITEMS.filter((it) => it.menu === 'footer'),
    { id: 401, menu: 'main' as const, order: 1, type: 'post_type' as const, object: 'page', objectId: 40 },
    // A custom link to the cart's address, as a theme's header often has it.
    {
      id: 402,
      menu: 'main' as const,
      order: 2,
      title: 'Basket',
      type: 'custom' as const,
      object: 'custom',
      url: 'https://riverside.example/cart/',
      // Opening in a new tab, which a link kept going to the old shop keeps doing.
      target: '_blank'
    },
    { id: 403, menu: 'main' as const, order: 3, type: 'post_type' as const, object: 'page', objectId: 43 },
    { id: 404, menu: 'main' as const, order: 4, type: 'post_type' as const, object: 'page', objectId: 44 }
  ];
  return menuExport(menu).replace(
    '</channel>',
    [
      page(40, 'Shop', 'shop', ''),
      page(41, 'Cart', 'cart', CART),
      page(42, 'Checkout', 'checkout', CHECKOUT),
      page(43, 'My account', 'my-account', ACCOUNT),
      page(44, 'Gift guide', 'gift-guide', '<p>Our favourite gifts this winter.</p>'),
      ...(products ? [page(50, 'Oat plate', 'oat-plate', '<p>A plate.</p>', 'product')] : []),
      '</channel>'
    ].join('')
  );
}

async function source(state: ProjectState, site: WordPressSite): Promise<ParsedSource> {
  return wordpressSource(site, {
    label: 'export.xml',
    pictures: folderLookup('/nowhere', '/nowhere'),
    pages: pagesOf(state),
    withPages: true,
    readFrom: 'export'
  });
}

const byTitle = (src: ParsedSource, title: string) => src.pages!.find((p) => p.title === title)!;

describe('the pages of a WooCommerce shop in a WordPress export (#6177)', () => {
  it('tells the cart and checkout blocks, the Classic Shortcode block and the classic shortcodes apart', () => {
    expect(storePageOfText(CART)).toBe('cart');
    expect(storePageOfText(CHECKOUT)).toBe('checkout');
    expect(storePageOfText(ACCOUNT)).toBe('account');
    expect(storePageOfText('[woocommerce_cart]')).toBe('cart');
    expect(storePageOfText('<p>Pay here</p>[woocommerce_checkout]')).toBe('checkout');
    expect(storePageOfText('<!-- wp:woocommerce/classic-shortcode /-->')).toBe('cart');
    expect(storePageOfText('<!-- wp:woocommerce/classic-shortcode {"shortcode":"checkout"} /-->')).toBe('checkout');
    // Another of WooCommerce's blocks, a product grid in an editorial page, makes no page of the shop.
    expect(storePageOfText('<!-- wp:woocommerce/product-collection {"queryId":0} /--><p>Gifts</p>')).toBeNull();
    expect(storePageOfText('<!-- wp:woocommerce/cart-link /-->')).toBeNull();
    expect(storePageOfText('<p>See [woocommerce_carts] here</p>')).toBeNull();
    // The checkout wins wherever it comes in the page.
    expect(storePageOfText('[woocommerce_cart]<p>then</p>[woocommerce_checkout]')).toBe('checkout');
    expect(storePageOfText(`${CART}${CHECKOUT}`)).toBe('checkout');
    // A shortcode shown as code is an example, which WordPress never runs.
    expect(storePageOfText('<p>Add this:</p><pre class="wp-block-code"><code>[woocommerce_cart]</code></pre>')).toBeNull();
    expect(storePageOfText('<p>Type <code>[woocommerce_my_account]</code> in a page.</p>')).toBeNull();
  });

  it('names WooCommerce’s other blocks a page or post loses, each kind once, never those inside one', () => {
    const grid =
      '<!-- wp:woocommerce/product-collection {"queryId":0} --><div><!-- wp:woocommerce/product-template --><!-- wp:woocommerce/product-image /--><!-- /wp:woocommerce/product-template --></div><!-- /wp:woocommerce/product-collection -->';
    expect(wooBlocksNote('<p>Gifts</p>')).toEqual([]);
    expect(wooBlocksNote(`<p>Gifts</p>${grid}`)).toEqual([
      'Left out WooCommerce’s “product collection” block: only the old site’s shop can show it. Put back what it showed, or link to the old shop, before publishing.'
    ]);
    // A block left open inside another, or standing alone with a space before its close, hides none after it.
    expect(
      wooBlocksNote(
        '<!-- wp:woocommerce/product-collection --><!-- wp:woocommerce/product-template --><div></div><!-- /wp:woocommerce/product-collection --><!-- wp:woocommerce/featured-product {"productId":5} / --><!-- wp:woocommerce/mini-cart /-->'
      )[0]
    ).toMatch(/^Left out WooCommerce’s “product collection”, “featured product” and “mini cart” blocks:/);
    expect(wooBlocksNote(`${grid}<!-- wp:woocommerce/featured-product {"productId":5} /-->${grid}`)[0]).toMatch(
      /^Left out WooCommerce’s “product collection” and “featured product” blocks: only the old site’s shop can show them\./
    );
  });

  it('keeps each page of the shop a draft that says what it was and what to do, and the other pages as they are', async () => {
    const src = await source(fresh(), readWxr(shopExport(), 'export.xml'));
    for (const [title, page] of [
      ['Shop', 'shop'],
      ['Cart', 'cart'],
      ['Checkout', 'checkout'],
      ['My account', 'account']
    ] as const) {
      const p = byTitle(src, title);
      expect(p, title).toMatchObject({ draft: true, store: { page, url: `https://riverside.example/${p.slug}/` } });
      expect(p.draftReason, title).toMatch(/^it was the WooCommerce .+, which only the old site’s shop can show$/);
      expect(p.notes[0], title).toMatch(/Only its title comes, so it stays a draft\. Replace it with a page of your own/);
    }
    expect(byTitle(src, 'Cart').notes[0]).toMatch(/^This was the old site’s WooCommerce cart\. Only its title comes/);
    // The product list holds nothing to tell it by: its address and the export's products say what it likely was.
    expect(byTitle(src, 'Shop').notes[0]).toMatch(/^This looks like the old site’s WooCommerce product list/);
    const guide = byTitle(src, 'Gift guide');
    expect(guide).toMatchObject({ draft: false, notes: [] });
    expect(guide.store).toBeUndefined();
  });

  it('reads the same from what a review keeps of the site, with products chosen or not', async () => {
    const site = readWxr(shopExport(), 'export.xml');
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    const stores = (src: ParsedSource) => src.pages!.map((p) => [p.title, p.store?.page ?? null, p.draft]);
    const first = stores(await source(fresh(), site));
    expect(stores(await source(fresh(), kept))).toEqual(first);
    const withProducts = await wordpressSource(kept, {
      label: 'export.xml',
      pictures: folderLookup('/nowhere', '/nowhere'),
      pages: pagesOf(fresh()),
      withPages: true,
      readFrom: 'export',
      postTypes: ['post', 'product']
    });
    expect(stores(withProducts)).toEqual(first);
  });

  it('says what doesn’t come of a page of the shop with words of its own', async () => {
    const xml = shopExport().replace(CART, `<p>Delivery is free over £50.</p>${CART}`);
    const cart = byTitle(await source(fresh(), readWxr(xml, 'export.xml')), 'Cart');
    expect(cart.notes[0]).toMatch(
      /^This was the old site’s WooCommerce cart\. What WooCommerce showed there doesn’t come, so it stays a draft\./
    );
  });

  it('tells an editorial page what WooCommerce blocks it lost, and keeps it as it is', async () => {
    const xml = shopExport().replace(
      '<p>Our favourite gifts this winter.</p>',
      '<p>Our favourite gifts this winter.</p><!-- wp:woocommerce/product-collection {"queryId":0} --><div></div><!-- /wp:woocommerce/product-collection -->'
    );
    const guide = byTitle(await source(fresh(), readWxr(xml, 'export.xml')), 'Gift guide');
    expect(guide.draft).toBe(false);
    expect(guide.notes).toEqual([expect.stringMatching(/^Left out WooCommerce’s “product collection” block/)]);
  });

  it('never takes a /shop/ page whose layout a page builder keeps for the shop, nor one beside draft products alone', async () => {
    const layout = JSON.stringify({
      widgets: [{ text: '<p>Visit our stall</p>', panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0 } }],
      grids: [{ cells: 1 }],
      grid_cells: [{ grid: 0, weight: 1 }]
    });
    const built = shopExport().replace(
      `<wp:post_id>40</wp:post_id>`,
      `<wp:post_id>40</wp:post_id><wp:postmeta><wp:meta_key>${cdata('panels_data')}</wp:meta_key><wp:meta_value>${cdata(layout)}</wp:meta_value></wp:postmeta>`
    );
    expect(byTitle(await source(fresh(), readWxr(built, 'export.xml')), 'Shop').store).toBeUndefined();
    const drafts = shopExport().replace(
      `<wp:post_id>50</wp:post_id><wp:post_name>${cdata('oat-plate')}</wp:post_name><wp:post_date>${cdata('2026-01-02 10:00:00')}</wp:post_date><wp:status>${cdata('publish')}`,
      `<wp:post_id>50</wp:post_id><wp:post_name>${cdata('oat-plate')}</wp:post_name><wp:post_date>${cdata('2026-01-02 10:00:00')}</wp:post_date><wp:status>${cdata('draft')}`
    );
    expect(drafts).not.toBe(shopExport());
    // A layout of widgets the import can't bring, or one of WooCommerce's blocks alone, is a page of its own too.
    const unsupported = shopExport().replace(
      `<wp:post_id>40</wp:post_id>`,
      `<wp:post_id>40</wp:post_id><wp:postmeta><wp:meta_key>${cdata('panels_data')}</wp:meta_key><wp:meta_value>${cdata(JSON.stringify({ widgets: [{ panels_info: { class: 'Some_Plugin_Widget', grid: 0, cell: 0 } }], grids: [{ cells: 1 }], grid_cells: [{ grid: 0, weight: 1 }] }))}</wp:meta_value></wp:postmeta>`
    );
    expect(byTitle(await source(fresh(), readWxr(unsupported, 'export.xml')), 'Shop').store).toBeUndefined();
    // Page Builder may keep its widgets as an object keyed by their numbers.
    const keyed = shopExport().replace(
      `<wp:post_id>40</wp:post_id>`,
      `<wp:post_id>40</wp:post_id><wp:postmeta><wp:meta_key>${cdata('panels_data')}</wp:meta_key><wp:meta_value>${cdata(JSON.stringify({ widgets: { 2: { panels_info: { class: 'Some_Plugin_Widget', grid: 0, cell: 0 } } }, grids: [{ cells: 1 }], grid_cells: [{ grid: 0, weight: 1 }] }))}</wp:meta_value></wp:postmeta>`
    );
    expect(byTitle(await source(fresh(), readWxr(keyed, 'export.xml')), 'Shop').store).toBeUndefined();
    // Or as PHP writes an object, and Elementor its elements with a gap first: any layout but an empty one counts.
    for (const [key, value] of [
      ['panels_data', 'O:8:"stdClass":1:{s:7:"widgets";O:8:"stdClass":1:{s:1:"0";a:0:{}}}'],
      ['_elementor_data', '[null,{"elType":"widget","widgetType":"some-plugin"}]']
    ]) {
      const xml = shopExport().replace(
        `<wp:post_id>40</wp:post_id>`,
        `<wp:post_id>40</wp:post_id><wp:postmeta><wp:meta_key>${cdata(key)}</wp:meta_key><wp:meta_value>${cdata(value)}</wp:meta_value></wp:postmeta>`
      );
      expect(byTitle(await source(fresh(), readWxr(xml, 'export.xml')), 'Shop').store, key).toBeUndefined();
    }
    const lone = shopExport().replace(
      `${cdata('')}</content:encoded><wp:post_id>40</wp:post_id>`,
      `${cdata('<!-- wp:woocommerce/product-collection {"queryId":0} /-->')}</content:encoded><wp:post_id>40</wp:post_id>`
    );
    expect(lone).not.toBe(shopExport());
    // An empty paragraph with settings, or a layout left behind empty, leaves the page empty: it is still the shop.
    for (const [content, extra] of [
      ['<!-- wp:paragraph {"align":"center"} --><p class="has-text-align-center"></p><!-- /wp:paragraph -->', ''],
      ['', `<wp:postmeta><wp:meta_key>${cdata('panels_data')}</wp:meta_key><wp:meta_value>${cdata('a:0:{}')}</wp:meta_value></wp:postmeta>`]
    ]) {
      const xml = shopExport().replace(
        `${cdata('')}</content:encoded><wp:post_id>40</wp:post_id>`,
        `${cdata(content)}</content:encoded><wp:post_id>40</wp:post_id>${extra}`
      );
      expect(byTitle(await source(fresh(), readWxr(xml, 'export.xml')), 'Shop').store?.page, content || extra).toBe('shop');
    }
    const shop = byTitle(await source(fresh(), readWxr(lone, 'export.xml')), 'Shop');
    expect(shop.store).toBeUndefined();
    expect(shop.notes).toEqual([expect.stringMatching(/^Left out WooCommerce’s “product collection” block/)]);
    expect(byTitle(await source(fresh(), readWxr(drafts, 'export.xml')), 'Shop')).toMatchObject({ draft: false, notes: [] });
  });

  it('never takes an empty page at /shop/ for the shop when the export holds no products', async () => {
    const src = await source(fresh(), readWxr(shopExport({ products: false }), 'export.xml'));
    expect(byTitle(src, 'Shop')).toMatchObject({ draft: false, notes: [] });
    // The cart's block says what it is, products or not.
    expect(byTitle(src, 'Cart').store?.page).toBe('cart');
  });

  it('takes the pages a database names in WooCommerce’s options, whatever they are called or hold', async () => {
    const xml = shopExport({ products: false }).replace('</channel>', `${page(45, 'Your basket', 'basket', '')}</channel>`);
    const site: WordPressSite = {
      ...readWxr(xml, 'export.xml'),
      options: new Map([
        ['home', 'https://riverside.example'],
        ['woocommerce_shop_page_id', '40'],
        ['woocommerce_cart_page_id', '45'],
        ['woocommerce_checkout_page_id', '42'],
        ['woocommerce_myaccount_page_id', '0']
      ])
    };
    const src = await source(fresh(), site);
    expect(byTitle(src, 'Your basket')).toMatchObject({ draft: true, store: { page: 'cart' } });
    expect(byTitle(src, 'Your basket').notes[0]).toMatch(/^This was the old site’s WooCommerce cart\./);
    // Named, not guessed.
    expect(byTitle(src, 'Shop').notes[0]).toMatch(/^This was the old site’s WooCommerce product list\./);
    // The old cart page's block still says what it was.
    expect(byTitle(src, 'Cart').store?.page).toBe('cart');
    // The database's word comes before what a page holds.
    const swapped = await source(fresh(), { ...site, options: new Map([...site.options!, ['woocommerce_checkout_page_id', '41']]) });
    expect(byTitle(swapped, 'Cart').store?.page).toBe('checkout');
    // The dump keeps the options, and so does a review between its choices.
    for (const [name] of STORE_PAGE_OPTIONS) expect(WORDPRESS_OPTIONS.has(name), name).toBe(true);
    const kept = keptSiteHeader({ ...site, items: [] });
    expect(kept.options?.get('woocommerce_cart_page_id')).toBe('45');
  });
});

describe('a WooCommerce shop’s pages in the import’s review and menus (#6177)', () => {
  it('lists the shop’s pages to check, as drafts, in the review', async () => {
    const state = fresh();
    const plan = planPostImport(state, await source(state, readWxr(shopExport(), 'export.xml')), '2026-12-06', { check: false });
    const preview = postImportPreview('r1', plan);
    const shown = (title: string) => preview.pages.find((p) => p.title === title)!;
    for (const title of ['Shop', 'Cart', 'Checkout', 'My account']) {
      expect(shown(title).draft, title).toBe(true);
      expect(shown(title).draftReason, title).toMatch(/WooCommerce/);
      expect(shown(title).notes.join(' '), title).toMatch(/Replace it with a page of your own/);
    }
    expect(shown('Gift guide')).toMatchObject({ draft: false, notes: [] });
  });

  it('leaves the menu’s links to the shop out, or keeps them going to the old shop when chosen', async () => {
    const state = fresh();
    const plan = planPostImport(state, await source(state, readWxr(shopExport(), 'export.xml')), '2026-12-06', { check: false });
    const [main] = checkPlan(state, plan);
    expect(main.preview.items).toEqual([
      { label: 'Shop', depth: 0, left: 'it went to the WooCommerce product list, which this site can’t show' },
      { label: 'Basket', depth: 0, newTab: true, left: 'it went to the WooCommerce cart, which this site can’t show' },
      { label: 'My account', depth: 0, left: 'it went to the WooCommerce customer account page, which this site can’t show' },
      { label: 'Gift guide', depth: 0, to: '/gift-guide/' }
    ]);
    const guide = plan.pages.find((p) => p.key === 'wp:44')!.pageId;
    expect(main.rows.header!.links).toEqual([{ label: 'Gift guide', link: { type: 'page', target: guide }, sub: false }]);
    // Kept going to the old shop, each at its address there.
    expect(main.preview.store).toEqual({
      links: [
        { label: 'Shop', url: 'https://riverside.example/shop/' },
        { label: 'Basket', url: 'https://riverside.example/cart/' },
        { label: 'My account', url: 'https://riverside.example/my-account/' }
      ],
      items: [
        { label: 'Shop', depth: 0, to: 'https://riverside.example/shop/' },
        { label: 'Basket', depth: 0, newTab: true, to: 'https://riverside.example/cart/' },
        { label: 'My account', depth: 0, to: 'https://riverside.example/my-account/' },
        { label: 'Gift guide', depth: 0, to: '/gift-guide/' }
      ],
      header: { links: 4 },
      footer: expect.anything()
    });
    expect(main.storeRows!.header!.links).toEqual([
      { label: 'Shop', link: { type: 'url', target: 'https://riverside.example/shop/' }, sub: false },
      { label: 'Basket', link: { type: 'url', target: 'https://riverside.example/cart/', newTab: true }, sub: false },
      { label: 'My account', link: { type: 'url', target: 'https://riverside.example/my-account/' }, sub: false },
      { label: 'Gift guide', link: { type: 'page', target: guide }, sub: false }
    ]);
    const ops = [
      ...planOperations(selectPlan(plan, 'skip'), new Map()),
      ...menuOperations(state, [{ part: 'header', rows: main.storeRows!.header! }])
    ];
    const after = applyOperations(state, ops).state;
    expect((headerMenu(after)!.node.props.links as Array<{ label: string; link: unknown }>).map((l) => [l.label, l.link])).toEqual([
      ['Shop', { type: 'url', target: 'https://riverside.example/shop/' }],
      ['Basket', { type: 'url', target: 'https://riverside.example/cart/', newTab: true }],
      ['My account', { type: 'url', target: 'https://riverside.example/my-account/' }],
      ['Gift guide', { type: 'page', target: guide }]
    ]);
  });

  it('still offers to keep the links to the shop when the posts and pages are left out', async () => {
    const state = fresh();
    const src = await source(state, readWxr(shopExport(), 'export.xml'));
    const plan = planPostImport(state, src, '2026-12-06', { check: false, content: false });
    expect(plan.pages).toEqual([]);
    const [main] = checkPlan(state, plan);
    expect(main.preview.items.find((it) => it.label === 'Basket')!.left).toBe(
      'it went to the WooCommerce cart, which this site can’t show'
    );
    expect(main.preview.store?.links.map((l) => l.label)).toEqual(['Shop', 'Basket', 'My account']);
    expect(main.storeRows!.header!.links.find((l) => l.label === 'Basket')!.link).toEqual({
      type: 'url',
      target: 'https://riverside.example/cart/',
      newTab: true
    });
  });

  it('keeps the link to a page of the shop already here and published once it has been replaced', async () => {
    const state = fresh();
    const first = planPostImport(state, await source(state, readWxr(shopExport(), 'export.xml')), '2026-12-06', { check: false });
    let after = applyOperations(state, planOperations(selectPlan(first, 'skip'), new Map())).state;
    const cart = first.pages.find((p) => p.key === 'wp:41')!.pageId;
    expect(after.pages[cart].draft).toBe(true);
    // The author has made the cart a page of their own, published.
    after = { ...after, pages: { ...after.pages, [cart]: { ...after.pages[cart], draft: false } } };
    const again = planPostImport(after, await source(after, readWxr(shopExport(), 'export.xml')), '2026-12-07', { check: false });
    const [main] = checkPlan(after, selectPlan(again, 'skip'));
    expect(main.preview.items.find((it) => it.label === 'Basket')).toEqual({ label: 'Basket', depth: 0, newTab: true, to: '/cart/' });
    expect(main.rows.header!.links.find((l) => l.label === 'Basket')!.link).toEqual({ type: 'page', target: cart, newTab: true });
    // The other pages of the shop are still drafts: theirs are offered still.
    expect(main.preview.store?.links.map((l) => l.label)).toEqual(['Shop', 'My account']);
    // With the posts and pages left out, the custom link to its address still finds the page already here.
    const menusAlone = planPostImport(after, await source(after, readWxr(shopExport(), 'export.xml')), '2026-12-07', {
      check: false,
      content: false
    });
    const [alone] = checkPlan(after, menusAlone);
    expect(alone.rows.header!.links.find((l) => l.label === 'Basket')!.link).toEqual({ type: 'page', target: cart, newTab: true });
  });

  it('offers nothing more for a menu with no link to the shop', async () => {
    const state = fresh();
    const plan = planPostImport(state, await source(state, readWxr(shopExport(), 'export.xml')), '2026-12-06', { check: false });
    const footer = checkPlan(state, plan)[1];
    expect(footer.preview.store).toBeUndefined();
    expect(footer.storeRows).toBeUndefined();
  });
});
