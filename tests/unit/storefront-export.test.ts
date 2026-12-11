/**
 * A connected site's storefront (#3219): the two templates the author edits, the links to it, and the routes the
 * generator writes for a site with a server and for a static one. Real builds of both are in starter-host-build-browser.test.ts.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { customTemplate, storefrontTemplate, TEMPLATE_KINDS, withStorefrontTemplates } from '@engine/storefront-templates';
import { listThemes, registerPacks } from '@catalogue/index';
import { normalizeLink } from '@engine/values';
import { holdingState } from '@generator/holding';
import { draftOnlyComponents, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { importsStorefront } from '@generator/storefront';
import { validateState } from '@pipeline/validate';
import { ProjectSession } from '../../src/main/project/session';
import { articleLinks } from '../../src/renderer/src/lib/article-links';
import { choosesDeployTarget, publishDeployTarget } from '@shared/deploy-target';
import type { EditOperation } from '@shared/ops';
import type { ShopifyConnection } from '@shared/shopify/connection';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';

const TOKEN = '0123456789abcdef0123456789abcdef';
const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: TOKEN
};
const site = (over: Partial<ProjectState['site']> = {}): ProjectState => {
  const s = createStarterState('business', 'Harbour Lane', false);
  return { ...s, site: { ...s.site, baseUrl: 'https://harbour.example/venue', shopify: LIVE, ...over } };
};
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const ROUTES = ['products/[handle]', 'collections/[handle]', 'shop', 'search'];
const text = (files: Map<string, string | Uint8Array>, path: string) => String(files.get(path));

describe('the storefront’s files', () => {
  it('are only in a connected site', () => {
    const files = [...generateProject(site({ shopify: undefined })).keys()];
    expect(files.filter((f) => /storefront|src\/routes\/(products|collections|shop|search|cart|sitemap-shop)/.test(f))).toEqual([]);
  });

  it('ask on the server on a site with one, and never prerender', () => {
    const files = generateProject(site({ deployTarget: 'node' })) as Map<string, string>;
    for (const r of ROUTES) {
      expect(text(files, `src/routes/${r}/+page.server.js`)).toContain('prerender = false');
      expect(files.has(`src/routes/${r}/+page.js`), r).toBe(false);
    }
    // The cart is #3221's: neither its page nor its endpoint is kept on the way.
    expect(text(files, 'src/routes/cart/+page.server.js')).toContain("'private, no-store'");
    expect(generateProject(site()).has('src/routes/cart/+page.server.js')).toBe(false);
    expect(text(files, 'src/routes/api/siteorigin/cart/+server.js')).toContain("'private, no-store'");
    expect(files.has('src/lib/siteorigin/storefront/storefront.server.js')).toBe(true);
    expect(files.has('src/lib/siteorigin/storefront/ask.js')).toBe(false);
    // Each answer is kept under the market it was asked in: the buyer's for a page (run for real in
    // shopify-market-site.test.ts), the site's own for the sitemap.
    const server = text(files, 'src/lib/siteorigin/storefront/storefront.server.js');
    expect(server).toContain('kept.read(scope(market, kind');
    expect(server).toContain("kept.read(scope(CONNECTION.market, 'handles'");
    expect(server).toContain('Sales channels > Headless > your storefront >\n// Storefront API > Manage > Credentials.');
  });

  it('ask with the public token alone on a static website, whose files name no private one', () => {
    const files = generateProject(site()) as Map<string, string>;
    for (const r of ROUTES) expect(files.has(`src/routes/${r}/+page.js`), r).toBe(true);
    expect(files.has('src/lib/siteorigin/storefront/storefront.server.js')).toBe(false);
    for (const [path, body] of files)
      if (path.startsWith('src/lib/siteorigin/storefront/') || path.startsWith('src/routes/'))
        expect(String(body), path).not.toContain('SHOPIFY_STOREFRONT_PRIVATE_TOKEN');
    expect(JSON.parse(text(files, 'src/lib/siteorigin/paths.json')).storefront).toMatchObject({ token: TOKEN });
    expect(
      JSON.parse(
        text(
          generateProject(run(site(), { type: 'site.update', storefront: { prerender: false } })) as Map<string, string>,
          'src/lib/siteorigin/paths.json'
        )
      ).storefront
    ).toEqual({});
  });

  it('make no page document of a product, and leave the author’s own page where it is', () => {
    const s = site();
    const before = Object.keys(s.pages).length;
    const own = run(s, { type: 'page.update', pageId: Object.values(s.pages).find((p) => p.title === 'About')!.id, route: '/shop/' });
    const files = generateProject(own) as Map<string, string>;
    expect(files.get('src/routes/shop/+page.svelte')).toBeTypeOf('string');
    expect(text(files, 'src/routes/shop/+page.svelte')).not.toContain('StorefrontPage');
    expect(validateState(own).filter((d) => d.code === 'STOREFRONT_PAGE_REPLACED')).toMatchObject([
      { severity: 'warning', message: expect.stringContaining('“About” is at /shop/') }
    ]);
    const moved = run(s, { type: 'redirect.add', from: '/search/', to: '/contact/' });
    expect(() => validateState({ ...s, site: { ...s.site, redirects: {} as never } })).not.toThrow();
    expect(validateState(moved).filter((d) => d.code === 'STOREFRONT_PAGE_REPLACED')).toMatchObject([
      { message: expect.stringContaining('A redirect is at /search/') }
    ]);
    expect(validateState(s).filter((d) => d.code === 'STOREFRONT_PAGE_REPLACED')).toEqual([]);
    expect(text(files, 'src/routes/search/+page.svelte')).toContain('StorefrontPage');
    expect(Object.keys(own.pages)).toHaveLength(before);
  });

  it('name the storefront’s sitemap in robots.txt only while the site is listed', () => {
    expect(text(generateProject(site()) as Map<string, string>, 'static/robots.txt')).toContain(
      'Sitemap: https://harbour.example/venue/sitemap-shop.xml'
    );
    for (const over of [{ noindex: true }, { baseUrl: '' }]) {
      const files = generateProject(site(over as never)) as Map<string, string>;
      expect(files.has('src/routes/sitemap-shop.xml/+server.js')).toBe(false);
      expect(text(files, 'static/robots.txt')).not.toContain('sitemap-shop');
    }
  });

  it('write the seconds a server keeps answers', () => {
    const config = (s: ProjectState) => text(generateProject(s) as Map<string, string>, 'src/lib/siteorigin/storefront/config.js');
    expect(config(site())).toContain('KEEP_SECONDS = 30;');
    expect(config(run(site(), { type: 'site.update', storefront: { cacheSeconds: 0 } }))).toContain('KEEP_SECONDS = 0;');
    expect(config(run(site(), { type: 'site.update', storefront: { cacheSeconds: 300 } }))).toContain('KEEP_SECONDS = 300;');
    expect(
      run(site(), { type: 'site.update', storefront: { cacheSeconds: 5 } }, { type: 'site.update', storefront: { cacheSeconds: 30 } }).site
        .storefront
    ).toBeUndefined();
  });

  it('are left out of a holding page', () => {
    const held = holdingState(site({ visibility: 'coming-soon', storefront: { cacheSeconds: 5 } })).site;
    expect(held).not.toHaveProperty('shopify');
    expect(held).not.toHaveProperty('storefront');
  });
});

describe('the templates', () => {
  it('are the default designs until customized, then one project component each, which the pages use', () => {
    for (const kind of TEMPLATE_KINDS) {
      const s = site();
      expect(customTemplate(s, kind)).toBeNull();
      const first = applyOperations(s, [{ type: 'storefront.customize', kind }]);
      const def = customTemplate(first.state, kind)!;
      expect(def.tree).toEqual(storefrontTemplate(s, kind).tree);
      // Asked again, it is the same one; and it is on the website, though no page places it.
      expect(customTemplate(run(first.state, { type: 'storefront.customize', kind }), kind)!.id).toBe(def.id);
      expect(draftOnlyComponents(first.state).map((d) => d.id)).not.toContain(def.id);
      // Removing it goes back to the default design.
      expect(run(first.state, { type: 'component.remove', definitionId: def.id }).site.storefront).toBeUndefined();
    }
  });

  it('show in the pages as the author made them', () => {
    const s = run(site(), { type: 'storefront.customize', kind: 'product' }, { type: 'storefront.customize', kind: 'collection' });
    const [product, collection] = TEMPLATE_KINDS.map((kind) => customTemplate(s, kind)!);
    const page = text(generateProject(s) as Map<string, string>, 'src/lib/siteorigin/storefront/StorefrontPage.svelte');
    const imported = (name: string) => new RegExp(`import ${name} from '\\.\\./(.*)'`).exec(page)![1];
    expect(imported('Product')).not.toBe(imported('List'));
    for (const [name, def] of [
      ['Product', product],
      ['List', collection]
    ] as const)
      expect(`src/lib/siteorigin/${imported(name)}`).toBe(defFile(def));
  });

  it('need a connected store', () => {
    expect(() => run(site({ shopify: undefined }), { type: 'storefront.customize', kind: 'product' })).toThrow(
      /not connected to a Shopify store/
    );
  });
});

describe('the default Product template (#3533)', () => {
  /** The Product details a product's page places, and what it is given. */
  const placed = (def: ComponentDefinition) => Object.values(def.tree!.nodes).filter((n): n is InstanceNode => n.kind === 'instance');

  it('sells from every product’s page: it is built around Product details, left to show the page’s product', () => {
    const s = site();
    // A business site that has placed nothing of the shop yet.
    expect(Object.keys(s.components).filter((id) => id.includes('product-details'))).toEqual([]);
    const shown = withStorefrontTemplates(s);
    const template = storefrontTemplate(s, 'product');
    expect(shown.components[template.id]).toBe(template);
    const [details] = placed(template);
    expect(details).toMatchObject({ definitionId: 'foundation.shop.product-details', props: { product: null, showVendor: true } });
    // The website has the section it places, and is a valid project with it.
    expect(shown.components[details.definitionId]?.componentId).toBe('shop.product-details');
    expect(shown.themeLock.components[details.definitionId]).toBeDefined();
    expect(s.components[details.definitionId]).toBeUndefined();
    expect(validateState(shown).filter((i) => i.severity === 'error')).toEqual([]);
    // Its breadcrumb stays, as a part of the design.
    const trail = template.tree!.nodes[template.parts.trail.nodeId];
    expect(trail).toMatchObject({ kind: 'element', tag: 'nav' });
    expect(trail.kind === 'element' && trail.children.map((id) => template.tree!.nodes[id])).toEqual([
      expect.objectContaining({ kind: 'repeat', list: { $prop: 'trail' } })
    ]);
    const files = generateProject(s) as Map<string, string>;
    const page = text(files, defFile(template));
    const file = defFile(shown.components[details.definitionId]);
    expect(files.has(file)).toBe(true);
    expect(page).toContain(file.split('/').at(-1)!);
  });

  it('is made the project’s own with the Product details it places', () => {
    const s = site();
    const own = run(s, { type: 'storefront.customize', kind: 'product' });
    const def = customTemplate(own, 'product')!;
    const [details] = placed(def);
    expect(own.components[details.definitionId]?.componentId).toBe('shop.product-details');
    expect(own.themeLock.components[details.definitionId]).toBeDefined();
    expect(validateState(own).filter((i) => i.severity === 'error')).toEqual([]);
    // The default the website shows is not the copy the author edits.
    expect(def).not.toBe(storefrontTemplate(s, 'product'));
    expect(def.tree).not.toBe(storefrontTemplate(s, 'product').tree);
    expect(def.tree!.nodes).not.toBe(storefrontTemplate(s, 'product').tree!.nodes);
    expect(def.tree).toEqual(storefrontTemplate(s, 'product').tree);
  });

  it('places the site’s own theme’s Product details, else the default theme’s, else shows the product without buying it', () => {
    const alt = site({ themeId: 'foundation-alt' });
    expect(placed(storefrontTemplate(alt, 'product'))[0].definitionId).toBe('foundation-alt.shop.product-details');
    expect(withStorefrontTemplates(alt).components['foundation-alt.shop.product-details']?.provenance?.pack).toBe('foundation-alt');
    expect(placed(storefrontTemplate(site(), 'product'))[0].definitionId).toBe('foundation.shop.product-details');
    const packs = listThemes();
    try {
      // A theme without the section borrows the default theme's.
      registerPacks(
        packs.map((p) =>
          p.id === 'foundation-alt' ? { ...p, components: p.components.filter((c) => c.componentId !== 'shop.product-details') } : p
        )
      );
      expect(placed(storefrontTemplate(alt, 'product'))[0].definitionId).toBe('foundation.shop.product-details');
      // With none loaded, the page still shows the product.
      registerPacks(packs.map((p) => ({ ...p, components: p.components.filter((c) => c.componentId !== 'shop.product-details') })));
      const plain = storefrontTemplate(site(), 'product');
      expect(placed(plain)).toEqual([]);
      expect(Object.values(plain.tree!.nodes).some((n) => n.kind === 'text' && n.tag === 'h1')).toBe(true);
      expect(withStorefrontTemplates(site()).components[plain.id]).toBe(plain);
    } finally {
      registerPacks(packs);
    }
  });

  it('leaves the Collection template as it was', () => {
    expect(placed(storefrontTemplate(site(), 'collection'))).toEqual([]);
  });
});

describe('a link to the storefront', () => {
  it('is kept by what it names, and refused without a store or a page it can name', () => {
    expect(normalizeLink('storefront:products/candle' as never, site(), 'Link')).toEqual({ type: 'storefront', target: 'products/candle' });
    expect(normalizeLink('/cart/' as never, site(), 'Link')).toEqual({ type: 'storefront', target: 'cart' });
    expect(normalizeLink({ type: 'storefront', target: 'shop', newTab: true }, site(), 'Link')).toEqual({
      type: 'storefront',
      target: 'shop',
      newTab: true
    });
    // Read from a pasted address by the Posts writer as the canvas reads it, and never without a store.
    expect(articleLinks(site()).link('/products/candle/', false, [])).toEqual({ type: 'storefront', target: 'products/candle' });
    expect(articleLinks(site({ shopify: undefined })).link('/products/candle/', false, [])).toBeNull();
    expect(() => normalizeLink({ type: 'storefront', target: 'about' }, site(), 'Link')).toThrow(/shop, search, cart/);
    expect(() => normalizeLink({ type: 'storefront', target: 'shop' }, site({ shopify: undefined }), 'Link')).toThrow(/not connected/);
  });
});

describe('a route file edited outside the app and no longer generated', () => {
  it('is claimed while it imports the storefront, whose library went with the store or the way the site was built', () => {
    for (const deployTarget of ['node', 'static'] as const) {
      const files = [...(generateProject(site({ deployTarget })) as Map<string, string>)].filter(([path]) =>
        /^src\/routes\/(products|collections|shop|search|sitemap-shop)/.test(path)
      );
      expect(files.length).toBeGreaterThan(6);
      for (const [path, body] of files) expect(importsStorefront(path, `${body}\n// edited`), path).toBe(true);
    }
    // A page of the author's own at the same address is not the store's.
    expect(importsStorefront('src/routes/shop/+page.svelte', '<h1>Shop</h1>')).toBe(false);
  });
});

describe('a storefront loader edited outside the app, then made obsolete by a switch to a static website', () => {
  it('stays claimed, in conflict, until it is restored (removed)', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-store-session-')));
    const s = await ProjectSession.create(dir, site({ deployTarget: 'node' }));
    try {
      for (const path of ['src/routes/shop/+page.server.js', 'src/routes/search/+page.server.js']) {
        const file = join(dir, path);
        // The first keeps only its note and the flag that would stop a static build.
        const own = readFileSync(file, 'utf8');
        writeFileSync(file, path.includes('/shop/') ? `${own.split('\n')[0]}\nexport const prerender = false;\n` : `${own}// mine\n`);
      }
      await s.apply({ operations: [{ type: 'site.update', deployTarget: 'static' }] }, { label: 'Static' });
      for (const path of ['src/routes/shop/+page.server.js', 'src/routes/search/+page.server.js']) {
        expect(s.conflicts.find((c) => c.path === path)?.reason, path).toContain('Shopify storefront');
        await s.restoreGeneratedFile(path);
        expect(existsSync(join(dir, path)), path).toBe(false);
        expect(
          s.conflicts.map((c) => c.path),
          path
        ).not.toContain(path);
      }
    } finally {
      await s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('how a connected site is published', () => {
  it('turns its files over with the choice, both ways', () => {
    const node = run(site(), { type: 'site.update', deployTarget: 'node' });
    expect(generateProject(node).has('src/routes/shop/+page.server.js')).toBe(true);
    const back = generateProject(run(node, { type: 'site.update', deployTarget: 'static' }));
    expect(back.has('src/routes/shop/+page.server.js')).toBe(false);
    expect(back.has('src/routes/shop/+page.js')).toBe(true);
  });

  it('is the author’s to choose without Developer mode', () => {
    const none = { hooks: [], routes: [], complete: true } as never;
    expect(choosesDeployTarget({}, false)).toBe(false);
    expect(choosesDeployTarget({}, true)).toBe(true);
    expect(choosesDeployTarget({ shopify: LIVE }, false)).toBe(true);
    expect(publishDeployTarget({ shopify: LIVE, deployTarget: 'node' }, none, false)).toBe('node');
    expect(publishDeployTarget({ shopify: LIVE }, none, false)).toBe('static');
  });
});
