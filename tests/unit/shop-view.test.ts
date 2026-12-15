/**
 * The editor's view of a shop with no store as its visitors see it (#6474). The editor's pages show sample products in
 * every shop component, so a Product details' own name, picture and words for no store, which the website shows, never
 * showed in Studio. On request the preview serves the website's own shop connection (no samples) to the editor's pages,
 * so every theme's shop components take their no-store branch, while a site with a store keeps the editor's.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { SHOP_CONNECTION_PATH, isShopView, offersVisitorShop, showsShop, usesShop } from '@shared/shop-view';
import { createStarterState } from '@catalogue/starters';
import { SHOP_CONNECTION_FILE } from '@generator/commerce';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { devPlugin } from '@runtime/dev-plugin';

const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function shop(shopify?: ShopifyConnection): ProjectState {
  const s = createStarterState('showcase', 'Bakery', false, 'foundation');
  if (shopify) s.site.shopify = shopify;
  return s;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(dir: string, rel: string, text: string) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

/** A project folder holding the website's and the editor's generated files of `state`, as a save leaves them. */
function generated(state: ProjectState, also: string[] = []) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-shopview-')));
  dirs.push(dir);
  const website = generateProject(state);
  const editor = generateProject(state, { instrument: true });
  const hashes: Record<string, string> = {};
  for (const rel of [SHOP_CONNECTION_PATH, ...also]) {
    put(dir, rel, website.get(rel)!);
    put(dir, `.siteorigin/cache/dev/${rel}`, editor.get(rel)!);
    hashes[rel] = sha(website.get(rel)!);
  }
  put(dir, '.siteorigin/cache/dev/.clean-hashes.json', JSON.stringify(hashes));
  return { dir, website, editor, load: (plugin: ReturnType<typeof devPlugin>, rel = SHOP_CONNECTION_PATH) => plugin.load(`${dir}/${rel}`) };
}

describe('which sites have a visitors’ view of their shop', () => {
  it('is a site with shop components and no store to read', () => {
    const storeless = shop();
    expect(usesShop(storeless)).toBe(true);
    expect(offersVisitorShop(storeless)).toBe(true);
    // A store's own products are what its visitors see: the editor shows them already.
    expect(offersVisitorShop(shop(MOCK))).toBe(false);
    // A site with no shop component has no shop to show either way.
    const plain = shop();
    for (const [id, def] of Object.entries(plain.components)) if (showsShop(def)) delete plain.components[id];
    expect(offersVisitorShop(plain)).toBe(false);
    expect([isShopView('samples'), isShopView('visitors'), isShopView('store'), isShopView(null)]).toEqual([true, true, false, false]);
  });

  it('names the shop runtime’s connection module where the generator writes it', () => {
    expect(SHOP_CONNECTION_PATH).toBe(`${RUNTIME_DIR}/${SHOP_CONNECTION_FILE}`);
    expect(generateProject(shop()).get(SHOP_CONNECTION_PATH)).toContain('export const samples = null;');
  });
});

describe('the preview’s shop connection in visitors’ view', () => {
  /** A generated component of the site, which the editor's pages take from its own instrumented copy. */
  const componentOf = (state: ProjectState) => {
    const website = generateProject(state);
    const editor = generateProject(state, { instrument: true });
    return [...editor.keys()].find(
      (rel) => rel.endsWith('.svelte') && rel.includes('/generated/') && website.get(rel) !== editor.get(rel)
    )!;
  };

  it('serves the website’s own connection, with no samples, to the editor’s pages, and the samples again on the way back', () => {
    const state = shop();
    const component = componentOf(state);
    const { dir, load, editor } = generated(state, [component]);
    const plugin = devPlugin(dir);
    // The editor's own: sample products in every shop component.
    expect(load(plugin)).toBe(editor.get(SHOP_CONNECTION_PATH));
    expect(load(plugin)).not.toContain('export const samples = null;');
    expect(plugin.setShopView('visitors')).toBe(true);
    // Nothing served in its place: Vite reads the project's own file, the website's, with no samples.
    expect(load(plugin)).toBeNull();
    // Only the connection: every other module is still the editor's, so the page can still be edited.
    expect(load(plugin, component)).toBe(editor.get(component));
    expect(plugin.setShopView('visitors')).toBe(false);
    expect(plugin.setShopView('samples')).toBe(true);
    expect(load(plugin)).toBe(editor.get(SHOP_CONNECTION_PATH));
  });

  it('starts in the view the editor chose, for a server started again', () => {
    const { dir, load } = generated(shop());
    expect(load(devPlugin(dir, undefined, undefined, 'visitors'))).toBeNull();
    expect(load(devPlugin(dir))).not.toBeNull();
  });

  it('keeps the editor’s own connection on a site with a store', () => {
    const connected = generated(shop(MOCK));
    const plugin = devPlugin(connected.dir, undefined, undefined, 'visitors');
    expect(connected.load(plugin)).toBe(connected.editor.get(SHOP_CONNECTION_PATH));
  });
});
