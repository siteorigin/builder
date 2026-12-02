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
import type { ComponentDefinition, ProjectState, PropSchema, SiteDoc } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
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
export const storefrontTemplate = (state: Pick<ProjectState, 'site' | 'components'>, kind: CatalogueKind): ComponentDefinition => customTemplate(state, kind) ?? shownDefault(kind);

/** The template a component is, or null when the site uses it as none. */
export const templateKindOf = (state: Pick<ProjectState, 'site' | 'components'>, definitionId: string): CatalogueKind | null => TEMPLATE_KINDS.find((k) => customTemplate(state, k)?.id === definitionId) ?? null;

/** Points a kind's pages at a component of the project, or back at the default design. */
export function setTemplate(site: SiteDoc, kind: CatalogueKind, definitionId: string | null): void {
  const next = { ...site.storefront };
  if (definitionId) next[TEMPLATE_KEYS[kind]] = definitionId;
  else delete next[TEMPLATE_KEYS[kind]];
  if (Object.keys(next).length) site.storefront = next;
  else delete site.storefront;
}

const trail = (sample: string[]): PropSchema =>
  P.list('Breadcrumb', 'Step', { label: P.str('Label', ''), link: P.link('Link') }, sample.map((label, i) => ({ id: `step-${i}`, label, link: { type: 'none', target: '' } })));

const crumb = (b: TreeBuilder) =>
  b.el('trail', 'nav', { name: 'Breadcrumb', ariaLabel: 'Breadcrumb', styles: { layout: 'row', wrap: true, gap: tok('space.xs') } }, [b.repeat('trail-steps', 'trail', [b.link('trail-link', item('link'), item('label'), 'link')])]);

const productProperties: Record<string, PropSchema> = {
  trail: trail(['Home', 'Shop']),
  title: P.str('Title', 'Product title'),
  vendor: P.str('Vendor', 'Vendor'),
  image: P.image('Picture'),
  price: P.str('Price', '$25.00'),
  compareAtPrice: P.str('Price before the sale', ''),
  availability: P.str('Availability', 'In stock'),
  soldOut: P.bool('Sold out', false),
  description: P.text('Description', 'The product’s own description shows here.')
};

const collectionProperties: Record<string, PropSchema> = {
  trail: trail(['Home', 'Shop']),
  title: P.str('Title', 'Collection title'),
  description: P.text('Description', 'The collection’s own description shows here.'),
  image: P.image('Picture'),
  products: P.list(
    'Products',
    'Product',
    { title: P.str('Title', ''), image: P.image('Picture'), price: P.str('Price', ''), availability: P.str('Availability', ''), soldOut: P.bool('Sold out', false), link: P.link('Link') },
    ['First product', 'Second product', 'Third product'].map((title, i) => ({ id: `sample-${i}`, title, image: { assetId: null, alt: '' }, price: '$25.00', availability: 'In stock', soldOut: false, link: { type: 'none', target: '' } }))
  ),
  emptyText: P.str('Text without products', ''),
  moreLabel: P.str('Next products label', 'Show more products'),
  moreLink: P.link('Next products link')
};

/** The ID of a kind's default design: never a project component's, so it takes the place of none. */
export const templateId = (kind: CatalogueKind): string => `storefront.${kind}-template`;

const defaults = new Map<CatalogueKind, ComponentDefinition>();

/** The default design of a kind as the website is made from it: one object, the same for every state. */
export function shownDefault(kind: CatalogueKind): ComponentDefinition {
  let def = defaults.get(kind);
  if (!def) defaults.set(kind, (def = defaultTemplate(kind)));
  return def;
}

/**
 * The components the website is made from: the project's, with the default design of each storefront template the
 * author has not made their own. The project itself when there is nothing to add.
 */
export function withStorefrontTemplates(state: ProjectState): ProjectState {
  if (!hasStorefront(state.site)) return state;
  const added = TEMPLATE_KINDS.filter((kind) => !customTemplate(state, kind)).map(shownDefault);
  return added.length ? { ...state, components: { ...state.components, ...Object.fromEntries(added.map((def) => [def.id, def])) } } : state;
}

/** The default design of a kind, as the author's first edit puts it in the project. */
export function defaultTemplate(kind: CatalogueKind): ComponentDefinition {
  const b = new TreeBuilder();
  const container = { paddingInline: tok('container.gutter'), paddingBlock: tok('space.section'), maxWidth: tok('container.content'), marginInline: 'auto', width: '100%', layout: 'stack', gap: tok('space.lg') };
  const root =
    kind === 'product'
      ? b.el('root', 'section', { styles: container }, [
          crumb(b),
          b.el('layout', 'div', { styles: { base: { layout: 'grid', columns: 2, gap: tok('space.xl') }, phone: { columns: 1 } } }, [
            b.image('picture', prop('image'), { when: prop('image'), fallbackAlt: prop('title') }),
            b.el('details', 'div', { styles: { layout: 'stack', gap: tok('space.md') } }, [
              b.text('vendor', 'p', prop('vendor'), { when: prop('vendor'), styles: { textStyle: tok('text.small'), color: tok('color.muted') } }),
              b.text('title', 'h1', prop('title'), { styles: { textStyle: tok('text.h1') } }),
              b.el('price-row', 'div', { styles: { layout: 'row', wrap: true, gap: tok('space.sm') } }, [
                b.text('price', 'p', prop('price'), { when: prop('price'), styles: { fontWeight: '600' } }),
                b.text('compare', 'p', prop('compareAtPrice'), { when: prop('compareAtPrice'), styles: { color: tok('color.muted') } }),
                b.text('availability', 'p', prop('availability'))
              ]),
              b.text('description', 'p', prop('description'), { when: prop('description') })
            ])
          ])
        ])
      : b.el('root', 'section', { styles: container }, [
          crumb(b),
          b.text('title', 'h1', prop('title'), { styles: { textStyle: tok('text.h1') } }),
          b.text('description', 'p', prop('description'), { when: prop('description') }),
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
    description: kind === 'product' ? 'The page of every product of the connected Shopify store.' : 'The page of every collection of the connected Shopify store.',
    category: 'custom',
    tags: ['custom', 'project', 'shopify'],
    icon: 'component',
    properties: kind === 'product' ? productProperties : collectionProperties,
    parts: Object.fromEntries((kind === 'product' ? [['root', 'Page'], ['picture', 'Picture'], ['title', 'Title'], ['price', 'Price'], ['description', 'Description']] : [['root', 'Page'], ['title', 'Title'], ['products', 'Products'], ['product', 'Product'], ['more', 'Next products']]).map(([id, label]) => [id, { nodeId: id, label }])),
    tree: { rootIds: [root], nodes: b.nodes },
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
}
