/**
 * Collection entries and archives: an entry's page, the layout of an archive page, and the article styles they share.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { GraphNode, ProjectState } from '@shared/types';
import { isBinding, isEntryBinding } from '@shared/types';
import { translationGroup } from '@shared/languages';
import { toRichText } from '@shared/richtext';
import { entryRoute } from '@shared/collections';
import { entryNeighbours, materializeTemplate } from './entry-template';
import type { EntryNeighbours } from '@shared/entry-fields';
import { prepareLoops } from './collection-loops';
import { archiveLoopIds } from './collection-browse';
import { hasMarkdownMirror } from './llms';
import { entryMetadata } from './seo-metadata';
import { siteEntrances } from './appear';
import { webMcpOn } from '@shared/webmcp';
import { pageToolNames } from './webmcp';
import { documentTrail, graphScript } from './structured-data';
import { collectionFeedLink } from './rss';
import { type GenerateOptions, js, HEADER_NOTE, MARKDOWN_ALTERNATE } from './primitives';
import { type ResolveContext } from './resolve';
import { type EmitCtx, renderImports, editingState, hotBoundary, emitNode } from './markup';
import { HERO_ASSET_IMPORT, breadcrumbContext, eagerSection, entryFile, heroPreload, routeCssImport, seoHead, shellTools } from './routes';
import { collectionAlternateTags, collectionVersionsOf } from './route-languages';
import { entryCommentRegion } from './comments';

/**
 * An entry's page: its collection's layout template read for the entry (see ./entry-template), inside the site's
 * own header and footer. Its head carries what a page's does, and says it is a dated article. Only what the entry,
 * its collection (with its template), the entries listed beside it and the site settings say is read, so a change to
 * one post makes its page again, and a change to the template makes every entry's.
 */
export function generateEntry(state: ProjectState, collectionId: string, entryId: string, opts: GenerateOptions = {}): string {
  const collection = state.collections[collectionId];
  const entry = collection.entries[entryId];
  // Only an entry the site has a page for is written (see siteEntries), so it has an address.
  const route = entryRoute(collection, entry)!;
  const file = entryFile(route);
  const here = { collectionId, entryId };
  const neighbours = entryNeighbours(state, collectionId, entryId);
  const { tree, loops } = prepareLoops(state, materializeTemplate(state, collection, entry, neighbours, { readOnly: true }), {
    state,
    entry: here
  });
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    tree,
    loops,
    ctxExpr: `template:${collectionId}`,
    items: [],
    rctx: { state, entry: { collectionId, entryId } },
    indent: 0,
    locals: new Map(),
    articleBody: articleBodyIds(collection),
    entryNav: entryNavIds(collection, neighbours),
    // The layout's sections that come in as the site's motion style says (#3506).
    siteAppear: siteEntrances(state, { kind: 'template', id: collectionId })
  };
  if (!opts.instrument && webMcpOn(state.site)) ctx.toolNames = pageToolNames(state, tree, shellTools(state).names);
  // The first section is usually what fills the first screen; its images load eagerly (see eagerSection).
  const eager = eagerSection(ctx, tree.rootIds);
  const markup = tree.rootIds
    .map((id) => {
      ctx.firstSection = id === eager.id;
      return emitNode(ctx, id);
    })
    .filter(Boolean)
    .join('\n');
  ctx.firstSection = false;
  // What the entry says about itself to search engines and link previews: its own search settings, else its title,
  // excerpt and featured image, as the SEO audit reads them.
  // Open Graph names every published language of the entry; search engines are led to the versions they may list.
  const versions = translationGroup(entry) ? (collectionVersionsOf(state)[`entry:${entryId}`] ?? []) : [];
  const meta = entryMetadata(state, collectionId, entryId, route)!;
  const head = seoHead(state, meta, {
    article: true,
    alternates: versions.map((v) => v.language)
  });
  head.push(...collectionAlternateTags(state, `entry:${entryId}`));
  const hero = heroPreload(eager.hero);
  if (hero) head.splice(1, 0, hero);
  // The same connected graph as a page's: who publishes the site, the website, this entry and its trail from Home.
  const graph = graphScript(state, { kind: 'entry', collectionId, entryId });
  if (graph) head.push(`\t{@html ${js(graph)}}`);
  if (hasMarkdownMirror(state, { kind: 'entry', collectionId, entryId })) head.push(MARKDOWN_ALTERNATE);
  const ownFeed = collectionFeedTag(state, collectionId);
  if (ownFeed) head.push(ownFeed);
  const crumbs = breadcrumbContext(state, tree, (s) => documentTrail(s, { kind: 'entry', collectionId, entryId }));
  // The comments under the entry (#5779), after its layout, in a thread that is the entry's for good.
  const comments = entryCommentRegion(
    state,
    file,
    { collectionId, entryId, url: meta.canonical, title: typeof entry.title === 'string' ? entry.title : '', language: meta.language },
    !!opts.instrument
  );
  // The collection layout's own stylesheet on the website, first (see generateRouteCss).
  const imports = [
    routeCssImport(state, file, { kind: 'template', id: collectionId }, opts),
    renderImports(ctx.imports),
    hero ? HERO_ASSET_IMPORT : '',
    crumbs?.imports ?? '',
    comments?.imports ?? ''
  ]
    .filter(Boolean)
    .join('\n');
  const script = [imports, crumbs?.script ?? '', editingState(ctx).trimEnd()].filter(Boolean).join('\n\n');
  // An entry's text, whatever it holds, gets the article's rules.
  const article = toRichText(entry.body).length > 0;
  return (
    HEADER_NOTE(`siteorigin/collections/${collection.settings.id}/entries/${entry.id}.json`) +
    (script ? `<script>\n${script}\n</script>\n\n` : '') +
    `<svelte:head>\n${head.join('\n')}\n</svelte:head>\n\n${opts.instrument ? hotBoundary(markup, tree.rootIds.length) : markup}\n` +
    (comments ? `\n${comments.markup}\n` : '') +
    (article ? `\n${ARTICLE_STYLE}` : '')
  );
}

/**
 * The link a collection's pages (its entries' and its archives') name its own feed with in their `<head>`, beside the
 * site's in the shared layout, or '' when it has none.
 */
export function collectionFeedTag(state: ProjectState, collectionId: string): string {
  const feed = collectionFeedLink(state, collectionId);
  return feed ? `\t<link rel="alternate" type="application/rss+xml" title={${js(feed.title)}} href={${js(feed.url)}} />` : '';
}

/**
 * A collection's archive layout (`archiveTemplate`) as one archive page shows it: its sections written as a page's are,
 * the loops over the page's entries (`{ $archive: true }`) repeating once for each entry it lists, in order. Its
 * imports and script go in the page's script; its markup in place of the ready-made cards.
 */
export function emitArchiveLayout(
  state: ProjectState,
  collectionId: string,
  entryIds: readonly string[],
  file: string,
  opts: GenerateOptions = {},
  browse?: { matches: string }
): { imports: string[]; script: string; markup: string } {
  const layout = state.collections[collectionId]?.settings.archiveTemplate;
  const rctx: ResolveContext = { state, archive: { collectionId, entryIds } };
  const { tree, loops } = prepareLoops(state, layout && typeof layout === 'object' ? layout : { rootIds: [], nodes: {} }, rctx);
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    tree,
    loops,
    ctxExpr: `archive:${collectionId}`,
    items: [],
    rctx,
    indent: 0,
    locals: new Map(),
    // The layout's sections that come in as the site's motion style says (#3506).
    siteAppear: siteEntrances(state, { kind: 'archive', id: collectionId }),
    // While visitors browse the index, its loops over the page's entries show the ones that match (see generateArchive).
    ...(browse ? { archiveBrowse: { matches: browse.matches, slots: new Map(archiveLoopIds(layout).map((id, i) => [id, i])) } } : {})
  };
  // Its forms are named as a page's are, around the shell's (see generatePage).
  if (!opts.instrument && webMcpOn(state.site)) ctx.toolNames = pageToolNames(state, tree, shellTools(state).names);
  const roots = Array.isArray(tree.rootIds) ? tree.rootIds : [];
  const markup = roots
    .map((id, i) => {
      ctx.firstSection = i === 0;
      return emitNode(ctx, id);
    })
    .filter(Boolean)
    .join('\n');
  const imports = renderImports(ctx.imports);
  return {
    imports: imports ? imports.split('\n') : [],
    script: editingState(ctx).trimEnd(),
    markup: opts.instrument ? hotBoundary(markup, roots.length) : markup
  };
}

/** The rich texts of a collection's layout that show an entry's own text (`{ $entry: 'body' }`), by node ID. */
function articleBodyIds(collection: { settings: { template?: unknown } }): Set<string> {
  const nodes = (collection.settings.template as { nodes?: Record<string, GraphNode> } | undefined)?.nodes;
  const ids = new Set<string>();
  for (const n of Object.values(nodes && typeof nodes === 'object' ? nodes : {}))
    if (n && n.kind === 'text' && n.rich && isBinding(n.text) && (n.text as { $entry?: unknown }).$entry === 'body') ids.add(n.id);
  return ids;
}

/**
 * The nodes of a collection's layout that take ENTRY_NAV_CLASS on one entry's page, by node ID: links and cards to the
 * previous or next entry (`{ $entry: 'prevEntry' }`, `{ $entry: 'nextEntry' }`), wherever the author put them, and an
 * element named for them (`ariaLabel: { $entry: 'entryNavLabel' }`) while everything in it is one of those. A card
 * takes it only while it is a link (an entry beside this one, and no action other than following it): otherwise it is
 * a plain container whose content prints. A note or link of the author's own inside the named element keeps it, and
 * only the entry links in it take the class.
 */
function entryNavIds(collection: { settings: { template?: unknown } }, neighbours: EntryNeighbours): Set<string> {
  const raw = (collection.settings.template as { nodes?: Record<string, GraphNode> } | undefined)?.nodes;
  const nodes = raw && typeof raw === 'object' ? raw : {};
  const ids = new Set<string>();
  const bound = (v: unknown, fields: readonly string[]) => isEntryBinding(v) && fields.includes(v.$entry);
  // A card is a link only while the entry it names exists and no other action is set.
  // So are linked plain words (a heading leading to the entry beside this one): plain words while there is none.
  const linked = (n: GraphNode) =>
    n.kind === 'link' ||
    (((n.kind === 'element' && (n.action === undefined || n.action === 'link')) || (n.kind === 'text' && !n.rich)) &&
      !!neighbours[(n.link as { $entry: string }).$entry === 'prevEntry' ? 'prev' : 'next']);
  for (const n of Object.values(nodes))
    if ((n?.kind === 'link' || n?.kind === 'element' || n?.kind === 'text') && bound(n.link, ['prevEntry', 'nextEntry']) && linked(n))
      ids.add(n.id);
  // Only entry links, directly or in elements of nothing else (a layout's row); `seen` stops a malformed cycle.
  const only = (id: string, seen: Set<string>): boolean => {
    if (ids.has(id)) return true;
    const n = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (n?.kind !== 'element' || seen.has(id) || !Array.isArray(n.children) || !n.children.length) return false;
    seen.add(id);
    return n.children.every((c) => only(c, seen));
  };
  for (const n of Object.values(nodes))
    if (n?.kind === 'element' && bound(n.ariaLabel, ['entryNavLabel']) && only(n.id, new Set())) ids.add(n.id);
  return ids;
}

/**
 * How an entry's text reads: its lines kept to a comfortable measure, about 72 characters (its pictures keep the
 * column's width), its section headings with room above them and close to what they introduce, and its pictures with
 * a caption. The rules reach the entry's own text alone (ARTICLE_BODY_CLASS), not a text section of its layout.
 */
export const ARTICLE_RULES = `	:global(.so-rich.so-article-body > :is(p, h2, h3, h4, blockquote, ul, ol)) {
		max-inline-size: 56ch;
	}
	:global(.so-rich.so-article-body > :is(h3, h4)) {
		margin-top: var(--so-space-lg, 1.5rem);
	}
	:global(.so-rich.so-article-body > :is(h2, h3, h4) + *) {
		margin-top: var(--so-space-xs, 0.5rem);
	}
	:global(.so-rich.so-article-body h2) {
		margin-top: var(--so-space-xl, 2rem);
		font-family: var(--so-text-h2-family, inherit);
		font-size: var(--so-text-h2-size, 2rem);
		line-height: var(--so-text-h2-line-height, 1.2);
		font-weight: var(--so-text-h2-weight, 600);
		letter-spacing: var(--so-text-h2-tracking, normal);
		font-feature-settings: var(--so-text-h2-features, normal);
		font-variation-settings: var(--so-text-h2-variations, normal);
	}
	:global(.so-article-body .so-rich__figure) {
		margin-block: var(--so-space-xl, 2rem);
	}
	:global(.so-article-body .so-rich__figure img) {
		display: block;
		width: 100%;
		height: auto;
		border-radius: var(--so-radius-md, 0);
	}
	:global(.so-article-body .so-rich__figure figcaption) {
		margin-top: var(--so-space-xs, 0.5rem);
		font-family: var(--so-text-small-family, inherit);
		font-size: var(--so-text-small-size, 0.875rem);
		line-height: var(--so-text-small-line-height, 1.5);
		max-inline-size: 56ch;
		color: var(--so-color-muted, inherit);
	}
	:global(.so-article-body :is(code, pre)) {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 0.9em;
	}
	:global(.so-article-body :not(pre) > code) {
		padding: 0.1em 0.3em;
		border-radius: var(--so-radius-sm, 0.25rem);
		background: color-mix(in srgb, currentColor 8%, transparent);
	}
	:global(.so-article-body .so-rich__code) {
		margin-block: var(--so-space-md, 1rem);
		padding: var(--so-space-sm, 0.75rem) var(--so-space-md, 1rem);
		overflow-x: auto;
		white-space: pre;
		tab-size: 4;
		line-height: 1.5;
		border-radius: var(--so-radius-md, 0.375rem);
		background: color-mix(in srgb, currentColor 6%, transparent);
	}
	:global(.so-article-body .so-rich__table) {
		margin-block: var(--so-space-md, 1rem);
		max-inline-size: 100%;
		overflow-x: auto;
		/* The box takes its column's width and never asks for its table's: a table of whole words wider than the column
		   scrolls here, and can't widen a row or grid the entry's text sits in. Where the text sizes to its content (a
		   stack that doesn't grow, a fit-content box), the box asks for 16rem, narrower than any phone's column. */
		contain: inline-size;
		contain-intrinsic-inline-size: 16rem;
	}
	:global(.so-article-body .so-rich__table table) {
		border-collapse: collapse;
		min-inline-size: min(100%, 32rem);
	}
	:global(.so-article-body .so-rich__table :is(th, td)) {
		padding: 0.5em 0.75em;
		text-align: start;
		vertical-align: top;
		overflow-wrap: break-word;
		border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
	}
	:global(.so-article-body .so-rich__table th) {
		font-weight: 600;
		border-bottom-width: 2px;
	}
	:global(.so-article-body hr) {
		margin-block: var(--so-space-xl, 2rem);
		border: 0;
		border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	}
`;

const ARTICLE_STYLE = `<style>
${ARTICLE_RULES}</style>
`;
