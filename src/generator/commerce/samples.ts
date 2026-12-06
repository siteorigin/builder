import type { MoneyV2 } from '@shared/shopify/money';
import type { Collection, CollectionSummary, Product, ProductSummary, ProductVariant, ShopifyImage } from '@shared/shopify/operations';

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
