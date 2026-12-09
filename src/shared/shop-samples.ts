/**
 * The site's own sample shop (#5045): the collections and products the editor shows in the shop components while the
 * site has no store to read, in place of the built-in samples (generator/commerce/samples.ts), so a theme, a starter or a
 * fixture shows a believable shop: its own collections, covers, prices and options. Never written into a website.
 *
 * A component's binding finds its sample by the binding's ID, then its handle. Kept in the site settings
 * (`SiteSettings.shopSamples`) as authored; read with readShopSamples, which refuses the whole catalogue when any part
 * of it is wrong, so the editor never shows half of one.
 */
import { z } from 'zod';
import { isShopifyHandle } from './shopify/connection';
import { isShopifyGid, type ShopifyGidType } from './shopify/gid';
import type { ProjectState } from './types';

/** Shopify's own limit on a product's options. */
export const MAX_SAMPLE_OPTIONS = 3;
/** The most combinations a sample product's options may make: each is a variant the editor builds. */
export const MAX_SAMPLE_COMBINATIONS = 100;
export const MAX_SAMPLE_PRODUCTS = 100;
export const MAX_SAMPLE_COLLECTIONS = 48;

const text = (max: number) => z.string().max(max);
/** The longest description a picture of the catalogue has. */
export const MAX_SAMPLE_ALT = 500;
const handle = z.string().refine(isShopifyHandle, 'is not a Shopify handle (lowercase letters, digits, hyphens and underscores)');
const gid = (type: ShopifyGidType) =>
  z.string().refine((v) => isShopifyGid(v, type), `is not a Shopify ${type} ID (gid://shopify/${type}/…)`);
/** An amount as Shopify writes one: `24`, `24.0`, `24.50`. */
const amount = z.string().regex(/^\d{1,9}(?:\.\d{1,2})?$/, 'is not an amount such as "24.00"');

/**
 * A picture: one of the project's images by its asset ID (a site kit names one of its theme's pictures as
 * `@media:<id>`), or an https:// address.
 */
const image = z.union([
  z.strictObject({ assetId: z.string().min(1).max(200), alt: text(MAX_SAMPLE_ALT).optional() }),
  z.strictObject({
    url: z.string().max(2048).refine(isHttpsAddress, 'is not an https:// address'),
    alt: text(MAX_SAMPLE_ALT).optional(),
    width: z.number().int().positive().max(10000).optional(),
    height: z.number().int().positive().max(10000).optional()
  })
]);

const option = z.strictObject({
  name: text(255).trim().min(1),
  values: z.array(text(255).trim().min(1)).min(1).max(MAX_SAMPLE_COMBINATIONS)
});

const product = z.strictObject({
  id: gid('Product').optional(),
  handle,
  title: text(255).trim().min(1),
  description: text(5000).optional(),
  vendor: text(255).optional(),
  price: amount,
  compareAtPrice: amount.optional(),
  currencyCode: z
    .string()
    .regex(/^[A-Z]{3}$/, 'is not a currency code such as "USD"')
    .optional(),
  /** Absent: it can be bought. */
  available: z.boolean().optional(),
  images: z.array(image).max(10).optional(),
  /** Absent or empty: the product has nothing to choose. */
  options: z.array(option).max(MAX_SAMPLE_OPTIONS).optional()
});

const collection = z.strictObject({
  id: gid('Collection').optional(),
  handle,
  title: text(255).trim().min(1),
  description: text(5000).optional(),
  image: image.optional(),
  /** Its products, by handle, in order. */
  products: z.array(handle).max(MAX_SAMPLE_PRODUCTS).optional()
});

function isHttpsAddress(v: string): boolean {
  if (/\s/.test(v) || !/^https:\/\/[^/?#]/i.test(v)) return false;
  try {
    const at = new URL(v);
    return at.protocol === 'https:' && !!at.hostname;
  } catch {
    return false;
  }
}

/** A sample's ID: its own, or one made from its handle, which no other sample of its kind may have. */
export const sampleProductId = (p: { id?: string; handle: string }): string => p.id ?? `gid://shopify/Product/site-${p.handle}`;
export const sampleCollectionId = (c: { id?: string; handle: string }): string => c.id ?? `gid://shopify/Collection/site-${c.handle}`;

const dupes = (values: readonly string[]) => values.filter((v, i) => values.indexOf(v) !== i);

export const SHOP_SAMPLES_SCHEMA = z
  .strictObject({
    collections: z.array(collection).max(MAX_SAMPLE_COLLECTIONS).optional(),
    products: z.array(product).max(MAX_SAMPLE_PRODUCTS).optional()
  })
  .superRefine((v, ctx) => {
    const issue = (path: Array<string | number>, message: string) => ctx.addIssue({ code: 'custom', path, message });
    const products = v.products ?? [];
    const collections = v.collections ?? [];
    for (const [kind, list, idOf] of [
      ['products', products, sampleProductId],
      ['collections', collections, sampleCollectionId]
    ] as const) {
      for (const h of new Set(dupes(list.map((x) => x.handle)))) issue([kind], `name the handle "${h}" twice`);
      // One's own ID may be the one another's handle gives it.
      for (const id of new Set(dupes(list.map(idOf)))) issue([kind], `name the ID "${id}" twice`);
    }
    const handles = new Set(products.map((p) => p.handle));
    collections.forEach((c, i) => {
      for (const h of c.products ?? []) if (!handles.has(h)) issue(['collections', i, 'products'], `name "${h}", which is not a product`);
      for (const h of new Set(dupes(c.products ?? []))) issue(['collections', i, 'products'], `name "${h}" twice`);
    });
    products.forEach((p, i) => {
      const options = p.options ?? [];
      for (const n of new Set(dupes(options.map((o) => o.name)))) issue(['products', i, 'options'], `name the option "${n}" twice`);
      options.forEach((o, j) => {
        for (const n of new Set(dupes(o.values))) issue(['products', i, 'options', j, 'values'], `name "${n}" twice`);
      });
      const combinations = options.reduce((n, o) => n * o.values.length, 1);
      if (combinations > MAX_SAMPLE_COMBINATIONS)
        issue(['products', i, 'options'], `make ${combinations} combinations, more than ${MAX_SAMPLE_COMBINATIONS}`);
    });
  });

export type ShopSamples = z.infer<typeof SHOP_SAMPLES_SCHEMA>;
export type ShopSampleImage = z.infer<typeof image>;
export type ShopSampleProduct = z.infer<typeof product>;
export type ShopSampleCollection = z.infer<typeof collection>;

/** The catalogue `v` is, or what is wrong with it, said as a sentence. */
export function readShopSamples(v: unknown): { ok: true; samples: ShopSamples } | { ok: false; problem: string } {
  const read = SHOP_SAMPLES_SCHEMA.safeParse(v);
  if (read.success) return { ok: true, samples: read.data };
  const first = read.error.issues[0];
  const where = first.path.length ? first.path.map(String).join('.') : 'it';
  return { ok: false, problem: `${where} ${first.message.replace(/^[A-Z]/, (c) => c.toLowerCase())}` };
}

/** Every project picture a catalogue shows, as it holds it, once each time it is shown: changing one changes the catalogue. */
export function shopSampleImages(samples: unknown): Array<{ assetId: string }> {
  if (!samples || typeof samples !== 'object') return [];
  const s = samples as { collections?: unknown; products?: unknown };
  const out: Array<{ assetId: string }> = [];
  const see = (img: unknown) => {
    const id = img && typeof img === 'object' ? (img as { assetId?: unknown }).assetId : undefined;
    if (typeof id === 'string' && id) out.push(img as { assetId: string });
  };
  for (const c of Array.isArray(s.collections) ? s.collections : []) see(c?.image);
  for (const p of Array.isArray(s.products) ? s.products : []) for (const img of Array.isArray(p?.images) ? p.images : []) see(img);
  return out;
}

/** Every project picture a catalogue shows, by asset ID, once each time it is shown. */
export const shopSampleAssetIds = (samples: unknown): string[] => shopSampleImages(samples).map((img) => img.assetId);

/** `state` as the website has it: without the site's sample shop, which only the editor shows. */
export function withoutShopSamples<T extends Pick<ProjectState, 'site'>>(state: T): T {
  if (state.site.shopSamples === undefined) return state;
  const { shopSamples: _samples, ...site } = state.site;
  void _samples;
  return { ...state, site };
}

/** The project's images the site's sample shop shows, once each time: an ID naming none of its images (a document, say) is not one. */
export const shopSampleImageUses = (state: Pick<ProjectState, 'site' | 'assets'>): string[] =>
  shopSampleAssetIds(state.site.shopSamples).filter(
    (id) => Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image'
  );
