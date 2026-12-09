import type { MoneyV2 } from '@shared/shopify/money';
import type { Collection, CollectionSummary, Product, ProductSummary, ProductVariant, ShopifyImage } from '@shared/shopify/operations';
import type { ProjectState } from '@shared/types';
import { isPictureAsset } from '@shared/background-image';
import { readShopSamples, sampleCollectionId, sampleProductId, type ShopSampleImage, type ShopSampleProduct } from '@shared/shop-samples';

/**
 * What the shop components show in the editor before a product or collection is chosen, or when the store cannot be
 * reached, and in a pack's thumbnails. Never written into a website. The pictures are drawn, so nothing is loaded.
 */
const SHAPES = ['M120 150h160v210H120z', 'M110 190q90-70 180 0v170H110z', 'M140 120h120l30 240H110z', 'M200 130l95 230H105z'];
const COLORS = [
  ['#e9e2d8', '#b8a38a'],
  ['#dfe6e1', '#7f9a8a'],
  ['#e6e1ea', '#94869f'],
  ['#ece0da', '#b98472']
];
const image = (n: number, alt: string): ShopifyImage => ({
  id: null,
  url: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 480"><path fill="${COLORS[n % 4][0]}" d="M0 0h400v480H0z"/><path fill="${COLORS[n % 4][1]}" d="${SHAPES[n % 4]}"/></svg>`)}`,
  altText: alt,
  width: 400,
  height: 480
});
const usd = (amount: string): MoneyV2 => ({ amount, currencyCode: 'USD' });

const summary = (n: number, title: string, price: string, was: string | null, availableForSale = true): ProductSummary =>
  ({
    id: `gid://shopify/Product/${n + 1}`,
    handle: `sample-${n + 1}`,
    title,
    vendor: 'Sample',
    productType: '',
    tags: [],
    description: '',
    availableForSale,
    featuredImage: image(n, title),
    priceRange: { minVariantPrice: usd(price), maxVariantPrice: usd(price) },
    compareAtPriceRange: { minVariantPrice: usd(was ?? '0.0'), maxVariantPrice: usd(was ?? '0.0') }
  }) as unknown as ProductSummary;

const PRODUCTS = [
  summary(0, 'Sample product one', '24.0', null),
  summary(1, 'Sample product two', '32.0', '40.0'),
  summary(2, 'Sample product three', '18.0', null, false),
  summary(3, 'Sample product four', '56.0', null)
];
const COLOR_NAMES = ['Sand', 'Sage'];
const SIZES = ['Small', 'Large'];
const variants = COLOR_NAMES.flatMap((color, c) =>
  SIZES.map(
    (size, s) =>
      ({
        id: `gid://shopify/ProductVariant/${c * 2 + s + 1}`,
        title: `${color} / ${size}`,
        availableForSale: !(c === 1 && s === 1),
        selectedOptions: [
          { name: 'Color', value: color },
          { name: 'Size', value: size }
        ],
        price: usd(s ? '32.0' : '24.0'),
        compareAtPrice: s ? usd('40.0') : null,
        image: image(c, `Sample product in ${color}`)
      }) as unknown as ProductVariant
  )
);
const option = (name: string, values: string[], swatches?: string[]) => ({
  id: `gid://shopify/ProductOption/${name}`,
  name,
  optionValues: values.map((v, i) => ({
    id: `gid://shopify/ProductOptionValue/${v}`,
    name: v,
    swatch: swatches ? { color: swatches[i], image: null } : null
  }))
});
const page = { hasNextPage: false, endCursor: null };

const PRODUCT = {
  ...PRODUCTS[0],
  descriptionHtml: '<p>The description you write for a product in Shopify shows here.</p>',
  description: 'The description you write for a product in Shopify shows here.',
  options: [option('Color', COLOR_NAMES, ['#b8a38a', '#7f9a8a']), option('Size', SIZES)],
  encodedVariantExistence: null,
  encodedVariantAvailability: null,
  requiresSellingPlan: false,
  selectedOrFirstAvailableVariant: variants[0],
  images: { pageInfo: page, nodes: [image(0, 'Sample product in Sand'), image(1, 'Sample product in Sage')] },
  variants: { pageInfo: page, nodes: variants }
} as unknown as Product;

const COLLECTIONS = ['Sample collection one', 'Sample collection two', 'Sample collection three'].map((title, n) => ({
  id: `gid://shopify/Collection/${n + 1}`,
  handle: `sample-${n + 1}`,
  title,
  description: '',
  image: image(n + 1, title)
})) as unknown as CollectionSummary[];
const FILTERS = [
  {
    id: 'filter.v.availability',
    label: 'Availability',
    type: 'LIST',
    values: [
      { id: 'in', label: 'In stock', count: 3, input: '{"available":true}' },
      { id: 'out', label: 'Out of stock', count: 1, input: '{"available":false}' }
    ]
  }
] as unknown as Collection['products']['filters'];

export const SHOP_SAMPLES = {
  grid: { title: 'Sample collection', filters: FILTERS, pageInfo: page, nodes: PRODUCTS },
  product: PRODUCT,
  collections: COLLECTIONS,
  suggestions: { products: PRODUCTS.slice(0, 3), collections: COLLECTIONS.slice(0, 1), queries: [] }
};

// ---------------------------------------------------------------------------
// The site's own samples (#5045)
// ---------------------------------------------------------------------------

/** A collection of the site's samples, with its products' IDs in order. */
export type SiteSampleCollection = CollectionSummary & { products: string[] };

/** The site's samples as the shop runtime reads them: null for a kind the site supplies none of. */
export interface SiteSampleShop {
  collections: SiteSampleCollection[] | null;
  products: Product[] | null;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A picture of the catalogue as Shopify gives one: a project image at its address in the site, or null when it has none. */
function sampleImage(state: ProjectState, img: ShopSampleImage | undefined, fallbackAlt: string): ShopifyImage | null {
  if (!img) return null;
  const alt = img.alt ?? fallbackAlt;
  if ('url' in img) return { id: null, url: img.url, altText: alt, width: img.width ?? null, height: img.height ?? null };
  const asset = Object.hasOwn(state.assets.assets, img.assetId) ? state.assets.assets[img.assetId] : undefined;
  if (!asset || !isPictureAsset(asset) || typeof asset.file !== 'string' || !asset.file) return null;
  return {
    id: null,
    url: '/' + asset.file.replace(/^static\//, ''),
    altText: alt,
    width: asset.width ?? null,
    height: asset.height ?? null
  };
}

/** Every combination of the options' values, in order: one empty combination for a product with none. */
const combinations = (options: ReadonlyArray<{ name: string; values: string[] }>): Array<Array<{ name: string; value: string }>> =>
  options.reduce<Array<Array<{ name: string; value: string }>>>(
    (all, o) => all.flatMap((c) => o.values.map((value) => [...c, { name: o.name, value }])),
    [[]]
  );

function sampleProduct(state: ProjectState, p: ShopSampleProduct): Product {
  const id = sampleProductId(p);
  const currencyCode = p.currencyCode ?? 'USD';
  const money = (amount: string): MoneyV2 => ({ amount, currencyCode });
  const available = p.available ?? true;
  // Each picture once: a gallery shows each by its address.
  const images = (p.images ?? [])
    .map((img) => sampleImage(state, img, p.title))
    .filter((img, i, all): img is ShopifyImage => !!img && all.findIndex((x) => x?.url === img.url) === i);
  const featuredImage = images[0] ?? null;
  const options = p.options ?? [];
  const variants: ProductVariant[] = combinations(options).map((selectedOptions, n) => ({
    id: `gid://shopify/ProductVariant/site-${p.handle}-${n + 1}`,
    title: selectedOptions.length ? selectedOptions.map((s) => s.value).join(' / ') : 'Default Title',
    availableForSale: available,
    selectedOptions,
    price: money(p.price),
    compareAtPrice: p.compareAtPrice ? money(p.compareAtPrice) : null,
    image: featuredImage
  }));
  const description = p.description ?? '';
  return {
    id,
    handle: p.handle,
    title: p.title,
    vendor: p.vendor ?? '',
    productType: '',
    availableForSale: available,
    featuredImage,
    priceRange: { minVariantPrice: money(p.price), maxVariantPrice: money(p.price) },
    compareAtPriceRange: { minVariantPrice: money(p.compareAtPrice ?? '0.0'), maxVariantPrice: money(p.compareAtPrice ?? '0.0') },
    description,
    descriptionHtml: description
      .split(/\n\s*\n/)
      .map((para) => para.trim())
      .filter(Boolean)
      .map((para) => `<p>${escapeHtml(para)}</p>`)
      .join(''),
    seo: { title: null, description: null },
    images: { pageInfo: page, nodes: images },
    options: options.map((o) => option(o.name, o.values)),
    encodedVariantExistence: null,
    encodedVariantAvailability: null,
    requiresSellingPlan: false,
    selectedOrFirstAvailableVariant: variants.find((v) => v.availableForSale) ?? variants[0],
    variants: { pageInfo: page, nodes: variants }
  };
}

/**
 * The collections and products the site supplies for the editor's shop components (SiteSettings.shopSamples), as the
 * Storefront API gives them, or null when it supplies none or its catalogue cannot be read (validation says why).
 */
export function siteShopSamples(state: ProjectState): SiteSampleShop | null {
  const read = state.site.shopSamples === undefined ? null : readShopSamples(state.site.shopSamples);
  if (!read?.ok) return null;
  const products = (read.samples.products ?? []).map((p) => sampleProduct(state, p));
  const byHandle = new Map(products.map((p) => [p.handle, p.id]));
  const collections = (read.samples.collections ?? []).map((c): SiteSampleCollection => ({
    id: sampleCollectionId(c),
    handle: c.handle,
    title: c.title,
    description: c.description ?? '',
    image: sampleImage(state, c.image, c.title),
    products: (c.products ?? []).flatMap((h) => (byHandle.has(h) ? [byHandle.get(h)!] : []))
  }));
  if (!products.length && !collections.length) return null;
  return { collections: collections.length ? collections : null, products: products.length ? products : null };
}
