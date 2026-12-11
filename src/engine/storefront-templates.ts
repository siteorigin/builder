/**
 * The storefront's two templates (#3219): the one design every product's page shows, and the one every collection's
 * does. Each is a managed component, so it is opened, styled and bound as any design is (Component Studio, the
 * Inspector, the assistant), and a change to it changes every product's page without a page of its own for any.
 *
 * A site connected to a store has both from the start: until the author edits one, the website is made from the default
 * design here, which is no document. Editing it first puts that same design in the project's components and names it in
 * SiteDoc.storefront. Removing that component goes back to the default.
 *
 * A template's properties are what the website gives it of the product or collection (shared/storefront/pages.ts,
 * productProps and collectionProps); their defaults are only the sample the editor shows.
 */
import type { ComponentDefinition, InstanceNode, ProjectState, PropSchema, SiteDoc } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import { defaultTheme, findSiteTheme, packsGeneration, type ThemePack } from '@catalogue/index';
import { installComponent } from './install';
import { definitionHash } from '@shared/definition-hash';
import { isShopifyConnection } from '@shared/shopify/connection';
import type { CatalogueKind } from '@shared/storefront/routes';
import { P, TreeBuilder, item, prop, tok } from '@catalogue/dsl';

export const TEMPLATE_KINDS: readonly CatalogueKind[] = ['product', 'collection'];
export const TEMPLATE_NAMES: Readonly<Record<CatalogueKind, string>> = { product: 'Product template', collection: 'Collection template' };
const TEMPLATE_KEYS = { product: 'productTemplate', collection: 'collectionTemplate' } as const;

/** Whether the website has a storefront: the site's Shopify connection can be used. */
export const hasStorefront = (site: Pick<SiteDoc, 'shopify'>): boolean => isShopifyConnection(site.shopify);

/** The project component customizing a template, or null while the website uses the default design. */
export function customTemplate(state: Pick<ProjectState, 'site' | 'components'>, kind: CatalogueKind): ComponentDefinition | null {
  const id = state.site.storefront?.[TEMPLATE_KEYS[kind]];
  const def = typeof id === 'string' && Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  return def?.kind === 'managed' && def.tree ? def : null;
}

/** The design a kind's pages show: the project's, else the default. */
export const storefrontTemplate = (state: Pick<ProjectState, 'site' | 'components'>, kind: CatalogueKind): ComponentDefinition =>
  customTemplate(state, kind) ?? shownDefault(kind, buyControls(state, kind)?.def);

/** The template a component is, or null when the site uses it as none. */
export const templateKindOf = (state: Pick<ProjectState, 'site' | 'components'>, definitionId: string): CatalogueKind | null =>
  TEMPLATE_KINDS.find((k) => customTemplate(state, k)?.id === definitionId) ?? null;

/** Points a kind's pages at a component of the project, or back at the default design. */
export function setTemplate(site: SiteDoc, kind: CatalogueKind, definitionId: string | null): void {
  const next = { ...site.storefront };
  if (definitionId) next[TEMPLATE_KEYS[kind]] = definitionId;
  else delete next[TEMPLATE_KEYS[kind]];
  if (Object.keys(next).length) site.storefront = next;
  else delete site.storefront;
}

const trail = (sample: string[]): PropSchema =>
  P.list(
    'Breadcrumb',
    'Step',
    { label: P.str('Label', ''), link: P.link('Link') },
    sample.map((label, i) => ({ id: `step-${i}`, label, link: { type: 'none', target: '' } }))
  );

const crumb = (b: TreeBuilder) =>
  b.el('trail', 'nav', { name: 'Breadcrumb', ariaLabel: 'Breadcrumb', styles: { layout: 'row', wrap: true, gap: tok('space.xs') } }, [
    b.repeat('trail-steps', 'trail', [b.link('trail-link', item('link'), item('label'), 'link')])
  ]);

const productProperties: Record<string, PropSchema> = {
  trail: trail(['Home', 'Shop']),
  title: P.str('Title', 'Product title'),
  vendor: P.str('Vendor', 'Vendor'),
  image: P.image('Picture'),
  price: P.str('Price', '$25.00'),
  compareAtPrice: P.str('Price before the sale', ''),
  availability: P.str('Availability', 'In stock'),
  soldOut: P.bool('Sold out', false),
  description: P.rich('Description', ['The product’s own description shows here.'])
};

const collectionProperties: Record<string, PropSchema> = {
  trail: trail(['Home', 'Shop']),
  title: P.str('Title', 'Collection title'),
  description: P.rich('Description', ['The collection’s own description shows here.']),
  image: P.image('Picture'),
  products: P.list(
    'Products',
    'Product',
    {
      title: P.str('Title', ''),
      image: P.image('Picture'),
      price: P.str('Price', ''),
      availability: P.str('Availability', ''),
      soldOut: P.bool('Sold out', false),
      link: P.link('Link')
    },
    ['First product', 'Second product', 'Third product'].map((title, i) => ({
      id: `sample-${i}`,
      title,
      image: { assetId: null, alt: '' },
      price: '$25.00',
      availability: 'In stock',
      soldOut: false,
      link: { type: 'none', target: '' }
    }))
  ),
  emptyText: P.str('Text without products', ''),
  moreLabel: P.str('Next products label', 'Show more products'),
  moreLink: P.link('Next products link')
};

/**
 * A product's page around Product details: the breadcrumb lined up with its content, then the section itself, which
 * leaves its product unchosen so it shows the one the page's address names.
 */
function productPage(b: TreeBuilder, details: ComponentDefinition): string {
  const trailRow = b.el(
    'trail-row',
    'div',
    {
      styles: {
        paddingInline: tok('container.gutter'),
        paddingBlockStart: tok('space.lg'),
        maxWidth: tok('container.content'),
        marginInline: 'auto',
        width: '100%'
      }
    },
    [crumb(b)]
  );
  const node: InstanceNode = {
    id: 'product-details',
    kind: 'instance',
    definitionId: details.id,
    props: { product: null, ...(details.properties.showVendor?.type === 'boolean' ? { showVendor: true } : {}) }
  };
  b.nodes[node.id] = node;
  return b.el('root', 'div', { styles: { layout: 'stack' } }, [trailRow, node.id]);
}

/** The ID of a kind's default design: never a project component's, so it takes the place of none. */
export const templateId = (kind: CatalogueKind): string => `storefront.${kind}-template`;

/** What a product's page is built around: the section with its options, quantity and Add to cart (#3533). */
const BUY_CONTROLS = 'shop.product-details';

/** A Product details a template can place unbound: one whose product, left empty, is the one the page's address names. */
const takesPageProduct = (def: ComponentDefinition | undefined): def is ComponentDefinition => {
  const product = def?.properties.product;
  return product?.type === 'shopify' && product.bindingKind === 'product' && product.default == null;
};

/**
 * The Product details the default Product template places, and the theme it is installed from: the site's own theme's,
 * else the default theme's (a site may place any installed theme's components), else none, and the template shows the
 * product without buying it. Null for the Collection template, which has none.
 */
function buyControls(
  state: Pick<ProjectState, 'site'> & Partial<Pick<ProjectState, 'themeLock'>>,
  kind: CatalogueKind
): { pack: ThemePack; def: ComponentDefinition } | null {
  if (kind !== 'product') return null;
  let fallback: ThemePack | undefined;
  try {
    fallback = defaultTheme();
  } catch {
    // No packs are loaded: there is nothing to place.
  }
  // The site's own theme's from the release the project adopted (#5351), and never another release of it in its place:
  // what is placed from the site's theme is installed from that release.
  const own = findSiteTheme(state);
  for (const pack of [own, fallback?.id === state.site.themeId ? undefined : fallback]) {
    const def = pack?.components.find((c) => c.componentId === BUY_CONTROLS);
    if (pack && takesPageProduct(def)) return { pack, def };
  }
  return null;
}

/** Installs what a kind's default design places into `state`, as the author's first edit and the website both need it. */
function installBuyControls(state: ProjectState, kind: CatalogueKind): ComponentDefinition | undefined {
  const found = buyControls(state, kind);
  return found ? state.components[installComponent(state, found.def.componentId, found.pack.id)] : undefined;
}

const defaults = new Map<string, ComponentDefinition>();
let defaultsFor = -1;

/** The default design of a kind as the website is made from it: one object for each kind and Product details placed. */
export function shownDefault(kind: CatalogueKind, details?: ComponentDefinition): ComponentDefinition {
  // A release of the same pack may change what the design gives its Product details: packs loaded again start again.
  if (defaultsFor !== packsGeneration()) {
    defaults.clear();
    defaultsFor = packsGeneration();
  }
  // By its definition, not only its ID: two releases of a theme may each ship their own (#5351).
  const key = `${kind}\u0000${details ? definitionHash(details) : ''}`;
  let def = defaults.get(key);
  if (!def) defaults.set(key, (def = defaultTemplate(kind, details)));
  return def;
}

/**
 * The components the website is made from: the project's, with the default design of each storefront template the
 * author has not made their own, and what that design places. The project itself when there is nothing to add.
 */
export function withStorefrontTemplates(state: ProjectState): ProjectState {
  if (!hasStorefront(state.site)) return state;
  const kinds = TEMPLATE_KINDS.filter((kind) => !customTemplate(state, kind));
  if (!kinds.length) return state;
  const site: ProjectState = {
    ...state,
    components: { ...state.components },
    themeLock: { ...state.themeLock, components: { ...state.themeLock.components } }
  };
  for (const kind of kinds) {
    const def = shownDefault(kind, installBuyControls(site, kind));
    site.components[def.id] = def;
  }
  return site;
}

/**
 * A kind's default design made the project's own (storefront.customize): a fresh copy, with what it places installed
 * in the project beside it.
 */
export function customizedDefault(state: ProjectState, kind: CatalogueKind): ComponentDefinition {
  return defaultTemplate(kind, installBuyControls(state, kind));
}

/**
 * The default design of a kind. A product's page is built around `details`, an installed Product details that shows
 * the page's product with its options, quantity and Add to cart (or Sold out), under the breadcrumb. Without one it is
 * the product's picture, title, price and description, which a visitor can read but not buy.
 */
export function defaultTemplate(kind: CatalogueKind, details?: ComponentDefinition): ComponentDefinition {
  const b = new TreeBuilder();
  const container = {
    paddingInline: tok('container.gutter'),
    paddingBlock: tok('space.section'),
    maxWidth: tok('container.content'),
    marginInline: 'auto',
    width: '100%',
    layout: 'stack',
    gap: tok('space.lg')
  };
  const root =
    kind === 'product' && details
      ? productPage(b, details)
      : kind === 'product'
        ? b.el('root', 'section', { styles: container }, [
            crumb(b),
            b.el('layout', 'div', { styles: { base: { layout: 'grid', columns: 2, gap: tok('space.xl') }, phone: { columns: 1 } } }, [
              b.image('picture', prop('image'), { when: prop('image'), fallbackAlt: prop('title') }),
              b.el('details', 'div', { styles: { layout: 'stack', gap: tok('space.md') } }, [
                b.text('vendor', 'p', prop('vendor'), {
                  when: prop('vendor'),
                  styles: { textStyle: tok('text.small'), color: tok('color.muted') }
                }),
                b.text('title', 'h1', prop('title'), { styles: { textStyle: tok('text.h1') } }),
                b.el('price-row', 'div', { styles: { layout: 'row', wrap: true, gap: tok('space.sm') } }, [
                  b.text('price', 'p', prop('price'), { when: prop('price'), styles: { fontWeight: '600' } }),
                  b.text('compare', 'p', prop('compareAtPrice'), { when: prop('compareAtPrice'), styles: { color: tok('color.muted') } }),
                  b.text('availability', 'p', prop('availability'))
                ]),
                b.rich('description', prop('description'), { when: prop('description') })
              ])
            ])
          ])
        : b.el('root', 'section', { styles: container }, [
            crumb(b),
            b.text('title', 'h1', prop('title'), { styles: { textStyle: tok('text.h1') } }),
            b.rich('description', prop('description'), { when: prop('description') }),
            b.el('products', 'ul', { styles: { base: { layout: 'grid', columns: 3, gap: tok('space.lg') }, phone: { columns: 1 } } }, [
              b.repeat('product-rows', 'products', [
                b.el('product', 'li', { styles: { layout: 'stack', gap: tok('space.sm') } }, [
                  b.image('product-picture', item('image'), { when: item('image') }),
                  b.link('product-link', item('link'), item('title'), 'link'),
                  b.text('product-price', 'p', item('price'), { when: item('price') }),
                  b.text('product-sold-out', 'p', item('availability'), { when: item('soldOut'), styles: { color: tok('color.muted') } })
                ])
              ])
            ]),
            b.text('empty', 'p', prop('emptyText'), { when: prop('emptyText') }),
            b.link('more', prop('moreLink'), prop('moreLabel'), 'secondary', { when: prop('moreLink') })
          ]);
  const name = TEMPLATE_NAMES[kind];
  return {
    schemaVersion: SCHEMA_VERSION,
    id: templateId(kind),
    componentId: `project.storefront-${kind}`,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name,
    description:
      kind === 'product'
        ? 'The page of every product of the connected Shopify store.'
        : 'The page of every collection of the connected Shopify store.',
    category: 'custom',
    tags: ['custom', 'project', 'shopify'],
    icon: 'component',
    properties: kind === 'product' ? productProperties : collectionProperties,
    parts: Object.fromEntries(
      (kind === 'product' && details
        ? [
            ['root', 'Page'],
            ['trail', 'Breadcrumb']
          ]
        : kind === 'product'
          ? [
              ['root', 'Page'],
              ['picture', 'Picture'],
              ['title', 'Title'],
              ['price', 'Price'],
              ['description', 'Description']
            ]
          : [
              ['root', 'Page'],
              ['title', 'Title'],
              ['products', 'Products'],
              ['product', 'Product'],
              ['more', 'Next products']
            ]
      ).map(([id, label]) => [id, { nodeId: id, label }])
    ),
    tree: { rootIds: [root], nodes: b.nodes },
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
}
