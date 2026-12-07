/**
 * Authoring helpers for a theme's content (catalogue/content.ts): page layouts, patterns, site kits, collection
 * layouts and style variations, written in TypeScript beside a theme's components and built into its release. Like
 * the component helpers in ./dsl, they only build plain static data.
 *
 *   const about = pageLayout({ id: 'about', name: 'About', description: '…', category: 'about' }, (b) => [
 *     b.place('intro.page', { heading: '{pageTitle}' }),
 *     b.place('content.media', { actionLink: pageLink('contact') }, { variant: { layout: 'media-end' } })
 *   ]);
 */
import type { ImageValue, LinkValue, ResponsiveStyles } from '@shared/types';
import { TreeBuilder } from './dsl';
import type {
  CollectionLayout,
  KitCollection,
  KitPage,
  PackInstanceNode,
  PackNode,
  PackTree,
  PageLayout,
  Pattern,
  SiteKit,
  StyleVariation
} from './content';

/** Options of a placement in theme content. */
export interface PlaceOpts {
  /** The node's ID in the tree; one is made from the component's ID when not given. */
  id?: string;
  /** The option chosen on each variant axis, such as `{ tone: 'muted' }`. */
  variant?: Record<string, string>;
  /** Content for the component's slots: node IDs made with this builder. */
  slots?: Record<string, string[]>;
  name?: string;
  anchor?: string;
  /** Styles of the placement's parts, by part ID. */
  overrides?: Record<string, ResponsiveStyles>;
}

/** Builds one tree of theme content: elements and text as TreeBuilder makes them, and placements of the theme's components. */
export class ContentBuilder extends TreeBuilder {
  private counts = new Map<string, number>();

  /** Place one of the theme's components, giving only the values that differ from its defaults. */
  place(componentId: string, props: Record<string, unknown> = {}, opts: PlaceOpts = {}): string {
    const n = (this.counts.get(componentId) ?? 0) + 1;
    this.counts.set(componentId, n);
    const id = opts.id ?? `${componentId.replace(/[^a-z0-9-]/g, '-')}-${n}`;
    if (this.nodes[id]) throw new Error(`Duplicate node id ${id}`);
    const node: PackInstanceNode = {
      id,
      kind: 'instance',
      componentId,
      props,
      ...(opts.variant && Object.keys(opts.variant).length ? { variants: opts.variant } : {}),
      ...(opts.slots ? { slots: opts.slots } : {}),
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.anchor ? { anchor: opts.anchor } : {}),
      ...(opts.overrides ? { overrides: opts.overrides } : {})
    };
    (this.nodes as Record<string, PackNode>)[id] = node;
    return id;
  }

  /** The tree, with these nodes at its top level. */
  tree(rootIds: string[]): PackTree {
    return { rootIds, nodes: this.nodes as unknown as Record<string, PackNode> };
  }
}

/** A tree of theme content: `build` places its nodes and returns the top-level ones in order. */
export function contentTree(build: (b: ContentBuilder) => string[]): PackTree {
  const b = new ContentBuilder();
  return b.tree(build(b));
}

/** A link to a page: a kit's page by key, or (outside a kit) the project's page at `/<key>/` (`home`: Home). */
export const pageLink = (key: string): LinkValue => ({ type: 'page', target: `@page:${key}` });
/** A link to the index of a collection a kit makes. */
export const collectionLink = (key: string): LinkValue => ({ type: 'collection', target: `@collection:${key}` });
/** One of the theme's sample pictures; its description is the theme's unless `alt` is given. */
export const sampleImage = (id: string, alt = ''): ImageValue => ({ assetId: `@media:${id}`, alt });
/** The `@media:<id>` placeholder alone, for an entry's featured image. */
export const sampleRef = (id: string): string => `@media:${id}`;

type Card = Omit<PageLayout, 'tree' | 'preview'>;

export function pageLayout(card: Card & Pick<PageLayout, 'showHeader' | 'showFooter'>, build: (b: ContentBuilder) => string[]): PageLayout {
  return { ...card, tree: contentTree(build) };
}

export function pattern(card: Omit<Pattern, 'tree' | 'preview'>, build: (b: ContentBuilder) => string[]): Pattern {
  return { ...card, tree: contentTree(build) };
}

export function collectionLayout(
  card: Omit<CollectionLayout, 'tree' | 'preview'>,
  build: (b: ContentBuilder) => string[]
): CollectionLayout {
  return { ...card, tree: contentTree(build) };
}

export function styleVariation(v: Omit<StyleVariation, 'preview'>): StyleVariation {
  return v;
}

/** A kit page: one of the theme's layouts by ID, or sections of its own. */
export function kitPage(page: Omit<KitPage, 'tree'>, build?: (b: ContentBuilder) => string[]): KitPage {
  return build ? { ...page, tree: contentTree(build) } : page;
}

export function siteKit(
  kit: Omit<SiteKit, 'header' | 'footer' | 'preview' | 'pagePreviews' | 'collections'> & { collections?: KitCollection[] },
  shell: { header: (b: ContentBuilder) => string[]; footer: (b: ContentBuilder) => string[] }
): SiteKit {
  return { ...kit, header: contentTree(shell.header), footer: contentTree(shell.footer) };
}
