/**
 * A connected site's storefront (#3219): the two templates the author edits, the links to it, and the routes the
 * generator writes for a site with a server and for a static one. Real builds of both are in starter-host-build.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { customTemplate, storefrontTemplate, TEMPLATE_KINDS } from '@engine/storefront-templates';
import { normalizeLink } from '@engine/values';
import { holdingState } from '@generator/holding';
import { draftOnlyComponents, generateProject } from '@generator/index';
import { choosesDeployTarget, publishDeployTarget } from '@shared/deploy-target';
import type { EditOperation } from '@shared/ops';
import type { ShopifyConnection } from '@shared/shopify/connection';
import type { ProjectState } from '@shared/types';

const TOKEN = '0123456789abcdef0123456789abcdef';
const LIVE: ShopifyConnection = { connectionId: 'store', provider: 'shopify', mode: 'live', shopDomain: 'harbour-lane.myshopify.com', apiVersion: '2026-10', publicToken: TOKEN };
const site = (over: Partial<ProjectState['site']> = {}): ProjectState => {
  const s = createStarterState('business', 'Harbour Lane', false);
  return { ...s, site: { ...s.site, baseUrl: 'https://harbour.example/venue', shopify: LIVE, ...over } };
};
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const ROUTES = ['products/[handle]', 'collections/[handle]', 'shop', 'search', 'cart'];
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
    expect(text(files, 'src/routes/cart/+page.server.js')).toContain("'private, no-store'");
    expect(files.has('src/lib/siteorigin/storefront/storefront.server.js')).toBe(true);
    expect(files.has('src/lib/siteorigin/storefront/ask.js')).toBe(false);
    // Each answer is kept under the connection's own market.
    expect(text(files, 'src/lib/siteorigin/storefront/storefront.server.js')).toContain('market: CONNECTION.market, operation');
  });

  it('ask with the public token alone on a static website, whose files name no private one', () => {
    const files = generateProject(site()) as Map<string, string>;
    for (const r of ROUTES) expect(files.has(`src/routes/${r}/+page.js`), r).toBe(true);
    expect(files.has('src/lib/siteorigin/storefront/storefront.server.js')).toBe(false);
    for (const [path, body] of files) if (path.startsWith('src/lib/siteorigin/storefront/') || path.startsWith('src/routes/')) expect(String(body), path).not.toContain('SHOPIFY_STOREFRONT_PRIVATE_TOKEN');
    expect(JSON.parse(text(files, 'src/lib/siteorigin/paths.json')).storefront).toMatchObject({ token: TOKEN });
    expect(JSON.parse(text(generateProject(site({ storefront: { prerender: false } })) as Map<string, string>, 'src/lib/siteorigin/paths.json')).storefront).toEqual({});
  });

  it('make no page document of a product, and leave the author’s own page where it is', () => {
    const s = site();
    const before = Object.keys(s.pages).length;
    const own = run(s, { type: 'page.update', pageId: Object.values(s.pages).find((p) => p.title === 'About')!.id, route: '/shop/' });
    const files = generateProject(own) as Map<string, string>;
    expect(text(files, 'src/routes/shop/+page.svelte')).not.toContain('StorefrontPage');
    expect(text(files, 'src/routes/cart/+page.svelte')).toContain('StorefrontPage');
    expect(Object.keys(own.pages)).toHaveLength(before);
  });

  it('name the storefront’s sitemap in robots.txt only while the site is listed', () => {
    expect(text(generateProject(site()) as Map<string, string>, 'static/robots.txt')).toContain('Sitemap: https://harbour.example/venue/sitemap-shop.xml');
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
    expect(run(site(), { type: 'site.update', storefront: { cacheSeconds: 5 } }, { type: 'site.update', storefront: { cacheSeconds: 30 } }).site.storefront).toBeUndefined();
  });

  it('are left out of a holding page', () => {
    expect(holdingState(site({ visibility: 'coming-soon' })).site).not.toHaveProperty('shopify');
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

  it('need a connected store', () => {
    expect(() => run(site({ shopify: undefined }), { type: 'storefront.customize', kind: 'product' })).toThrow(/not connected to a Shopify store/);
  });
});

describe('a link to the storefront', () => {
  it('is kept by what it names, and refused without a store or a page it can name', () => {
    expect(normalizeLink('storefront:products/candle' as never, site(), 'Link')).toEqual({ type: 'storefront', target: 'products/candle' });
    expect(normalizeLink('/cart/' as never, site(), 'Link')).toEqual({ type: 'storefront', target: 'cart' });
    expect(() => normalizeLink({ type: 'storefront', target: 'about' }, site(), 'Link')).toThrow(/shop, search, cart/);
    expect(() => normalizeLink({ type: 'storefront', target: 'shop' }, site({ shopify: undefined }), 'Link')).toThrow(/not connected/);
  });
});

describe('how a connected site is published', () => {
  it('is the author’s to choose without Developer mode', () => {
    const none = { hooks: [], routes: [], complete: true } as never;
    expect(choosesDeployTarget({}, false)).toBe(false);
    expect(choosesDeployTarget({}, true)).toBe(true);
    expect(choosesDeployTarget({ shopify: LIVE }, false)).toBe(true);
    expect(publishDeployTarget({ shopify: LIVE, deployTarget: 'node' }, none, false)).toBe('node');
    expect(publishDeployTarget({ shopify: LIVE }, none, false)).toBe('static');
  });
});
