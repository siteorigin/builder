/**
 * Value, link and media resolution: a property's stored value (a link, an image, a video, audio, rich text, a list, a
 * table, an object, a token or a Shopify binding) as the value the generated code holds.
 */
import { hasConditionalDefaults, placementDefault } from '@shared/prop-rules';
import { formPlacing } from '@engine/form-destinations';
import type {
  AssetRecord,
  ComponentDefinition,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListProp,
  ProjectState,
  PropSchema,
  ResolvedLink,
  ResolvedTableValue
} from '@shared/types';
import { COPYRIGHT_PROP, copyrightYearParts } from '@shared/site-name';
import { audioAssetPath, audioUrlProblem, isAudioValue, type ResolvedAudio } from '@shared/audio';
import { tokenVar } from '@shared/styles';
import { dialString } from '@shared/contact-links';
import {
  linkFragment,
  linkQuery,
  isImageBlock,
  isTelephone,
  mapRuns,
  richTextToParagraphs,
  toRichText,
  type RichListType,
  type RichSpan
} from '@shared/richtext';
import { cellSpans, columnAlign, groupColumnOf } from '@shared/table-cells';
import { linkRels, relAttribute } from '@shared/link-rel';
import { checkPaymentLink, PAYMENT_PRICE_MAX, paymentLinkUsable, priceText } from '@shared/payment-links';
import { linkCount } from '@shared/link-count';
import { copyMime, MODERN_FORMATS } from '@shared/picture-formats';
import { effectiveItem } from '@shared/page-teasers';
import { NO_QUERY, entryQuery, entryQueryKey, feedCollection, feedLimit, feedRows, type EntryQuery } from '@shared/entry-feed';
import { withChoiceSources } from '@shared/form-choice-sources';
import { entryRoute, findEntry, isEntryPath } from '@shared/collections';
// collection-loops and rss import ./index, which imports this module: what they export is read only at generation time, never while loading.
import { connectedListItems, keptBack } from './collection-loops';
import {
  archivePages,
  authorArchiveKey,
  authorArchiveRoutes,
  collectionIndexRoutes,
  termArchiveKey,
  termArchiveRoutes
} from '@shared/archives';
import { derived, isTracked } from './cache';
import { storefrontPath } from '@shared/storefront/routes';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import { isVideoValue, parseVideoUrl, videoAssetPath } from '@shared/video';
import { perRun } from './structured-data';
import { RSS_HREF, hasSiteFeed } from './rss';
import { js } from './primitives';
import { isLinkedFileKind } from '@shared/document-files';
import { codeTakesBlocks } from '@shared/component-props';

/**
 * A property's stored value as generated code. A copyright line that says `{year}` reads the year when the site is
 * built or shown (#828): plain JavaScript in the property's value, so the site needs nothing of SiteOrigin Studio for it.
 */
export function valueExpr(propName: string, schema: PropSchema, value: unknown, ctx: ResolveContext): string {
  const parts = propName === COPYRIGHT_PROP && schema.type === 'string' && typeof value === 'string' ? copyrightYearParts(value) : null;
  // `globalThis` so that a property the design names `Date` cannot stand in for the clock.
  return parts ? `${js(parts[0])} + new globalThis.Date().getFullYear() + ${js(parts[1])}` : js(resolveValue(schema, value, ctx));
}

export interface ResolveContext {
  state: ProjectState;
  /** The value goes to a code component, which takes each rich text property in the form it declares. */
  forCode?: boolean;
  /** The collection entry whose page is being written: an entry feed there defaults to its collection and leaves it out. */
  entry?: { collectionId: string; entryId: string };
  /** The archive page being written: the collection whose page it is, and the entries it lists, in order. */
  archive?: { collectionId: string; entryIds: readonly string[] };
  /**
   * The page being written asks for the password (#5515): its lists may show a password protected collection's
   * entries, which every other page's leave out (collection-loops.ts keptBack).
   */
  private?: true;
}

/**
 * The rows a computed list holds where it is placed (see shared/entry-feed.ts), `query` being what the placement
 * chose. In a cached run the rows are worked out once per state, so a page depends on the rows it lists and not on
 * every entry of the project.
 */
export function placedRows(
  ctx: ResolveContext,
  schema: Pick<ListProp, 'feed' | 'max'>,
  query?: EntryQuery
): Array<Record<string, unknown>> {
  if (schema.feed !== 'entries') return [];
  const q = query ?? NO_QUERY;
  const limit = feedLimit(schema);
  const max = Number.isFinite(limit) ? limit : undefined;
  const entry = ctx.entry;
  // A password protected collection's entries are listed only where visitors need the password too (#5515).
  if (keptBack(ctx.state, feedCollection(ctx.state, q, { entry }), ctx)) return [];
  const key = `entryRows:${entryQueryKey(q, max)}:${entry ? `${entry.collectionId}/${entry.entryId}` : ''}`;
  // One for each entry's page a layout's feed is on, each reading its whole collection: worked out for every state.
  return derived(ctx.state, key, (s) => feedRows(s, { feed: 'entries', ...(max !== undefined ? { max } : {}) }, { entry, query: q }), {
    opaque: true
  });
}

/**
 * An email target as a valid mailto: URL. Addresses are percent-encoded (keeping "@", "+" and the commas between
 * recipients readable); an optional ?subject=… keeps its existing escapes and gains the ones it is missing.
 */
export function encodeMailto(target: string): string {
  const q = target.indexOf('?');
  const address = (q < 0 ? target : target.slice(0, q)).trim();
  const encoded = encodeURIComponent(address).replace(/%40/g, '@').replace(/%2B/g, '+').replace(/%2C/g, ',');
  if (q < 0) return encoded;
  const query = target
    .slice(q + 1)
    .replace(/%(?![0-9a-f]{2})/gi, '%25')
    .replace(/[\s"<>#]/g, (c) => encodeURIComponent(c));
  return `${encoded}?${query}`;
}

/** Every category's and tag's archive address, worked out once per run outside a cached one too: every post's terms read it. */
function termArchiveRoutesOf(state: ProjectState): Record<string, string> {
  if (isTracked(state)) return termArchiveRoutes(derived(state, 'archivePages', archivePages));
  return perRun(state, 'termArchiveRoutes', (s) => termArchiveRoutes(archivePages(s)));
}

/** Every author's archive address, worked out once per run as the terms' are: every post's authors read it. */
function authorArchiveRoutesOf(state: ProjectState): Record<string, string> {
  if (isTracked(state)) return authorArchiveRoutes(derived(state, 'archivePages', archivePages));
  return perRun(state, 'authorArchiveRoutes', (s) => authorArchiveRoutes(archivePages(s)));
}

/**
 * A link as the site's components take it: where it goes, whether it opens a new tab, a document's download name,
 * and `rel` (the whole attribute, security tokens first) only when the author declared a relationship, so a link
 * without one is the object it always was and each component adds `noopener noreferrer` for a new tab itself. A link
 * whose clicks are counted has `event` (see ResolvedLink), which the anchor carries as LINK_EVENT_ATTR.
 */
export function resolveLink(link: LinkValue | null | undefined, ctx: ResolveContext): ResolvedLink | null {
  // A destination that is not text (a hand edit, a theme pack's layout) goes nowhere rather than failing the build.
  if (!link || link.type === 'none' || !link.target || typeof link.target !== 'string') return null;
  let href = '';
  switch (link.type) {
    case 'document': {
      // The file itself, from the site's own folder, saved under the name it was imported with; or, for one that opens
      // in the browser (#6192), shown there, at the page its fragment names and in a tab of its own when asked.
      const doc = Object.hasOwn(ctx.state.assets.assets, link.target) ? ctx.state.assets.assets[link.target] : undefined;
      if (!doc || !isLinkedFileKind(doc.kind) || typeof doc.file !== 'string' || !doc.file.startsWith('static/')) return null;
      const query = typeof link.query === 'string' && link.query.startsWith('?') ? linkQuery(link.query) : '';
      const fragment = typeof link.fragment === 'string' ? linkFragment(link.fragment) : '';
      const at = '/' + doc.file.slice('static/'.length) + query + (fragment ? `#${fragment}` : '');
      if (!link.open) return counted({ href: at, download: downloadName(doc) }, link);
      return counted({ href: at, mime: doc.mime, ...(link.newTab ? { newTab: true } : {}) }, link);
    }
    case 'page': {
      const page = ctx.state.pages[link.target];
      if (!page) return null;
      href =
        page.route +
        (typeof link.query === 'string' && link.query.startsWith('?') ? linkQuery(link.query) : '') +
        (link.anchor ? `#${link.anchor}` : '');
      break;
    }
    case 'url':
      if (!/^https?:\/\//i.test(link.target)) return null;
      href = link.target;
      break;
    case 'email':
      href = `mailto:${encodeMailto(link.target)}`;
      break;
    case 'tel':
      // A number that is not dialable (too few digits, or only a country code and its trunk zero, "+358 (0)") dials
      // nothing: it shows its words alone.
      if (!isTelephone(link.target) || !isTelephone(dialString(link.target))) return null;
      href = `tel:${dialString(link.target)}`;
      break;
    case 'anchor':
      href = `#${link.target.replace(/^#/, '')}`;
      break;
    case 'entry': {
      // An entry's page, at its current address: a link to an entry the site does not publish shows its words alone.
      const found = findEntry(ctx.state, link.target);
      if (!found || !isEntryPath(found.collection, found.entry)) return null;
      href =
        entryRoute(found.collection, found.entry)! +
        (typeof link.query === 'string' && link.query.startsWith('?') ? linkQuery(link.query) : '') +
        (link.anchor ? `#${link.anchor}` : '');
      break;
    }
    case 'collection': {
      // A category's or tag's archive, at its current address, while it has one (an entry's linked terms); otherwise
      // its words alone.
      // An author's archive in the collection, while they have one (an entry's linked authors, #4338).
      if (typeof link.authorId === 'string') {
        const authors = derived(ctx.state, 'authorArchiveRoutes', authorArchiveRoutesOf);
        const key = authorArchiveKey(link.target, link.authorId);
        if (!Object.hasOwn(authors, key)) return null;
        href = authors[key];
        break;
      }
      if (link.term) {
        const terms = derived(ctx.state, 'termArchiveRoutes', termArchiveRoutesOf);
        const key = termArchiveKey(link.target, link.term);
        if (!Object.hasOwn(terms, key)) return null;
        href = terms[key];
        break;
      }
      // The first page of the collection's list, at its current address: one the website has no index for shows its
      // words alone, as a link to an entry it does not publish does.
      const routes = derived(ctx.state, 'collectionIndexRoutes', collectionIndexRoutes);
      if (!Object.hasOwn(routes, link.target)) return null;
      href = routes[link.target];
      break;
    }
    case 'feed':
      // The site's RSS feed, at its address on this site so Preview opens the one it builds (#3139), while the site has
      // one: without a Public URL, or with no published entry listed in it, there is no feed, and the link shows its
      // words alone.
      if (link.target !== RSS_HREF || !hasSiteFeed(ctx.state)) return null;
      href = RSS_HREF;
      break;
    case 'storefront': {
      // A page of the storefront (#3219), while the website has one: its words alone without a store it can reach.
      const path = isShopifyConnection(ctx.state.site.shopify) ? storefrontPath(link.target) : null;
      if (!path) return null;
      href = path;
      break;
    }
    case 'payment': {
      // A provider's hosted checkout (#5508), checked again here since a hand edit or a theme's default reaches the build
      // without an edit: anything but an https:// checkout address of a provider's shows the words alone. It always
      // carries `noopener noreferrer`, so the checkout page can neither reach back into the site nor learn which page
      // sent the visitor, in this tab or a new one.
      // A bare stand-in (`TODO`) is no address at all: its words alone, as Markdown and the site both show it.
      if (!paymentLinkUsable(checkPaymentLink(link.target)) || !/^https:\/\//i.test(link.target.trim())) return null;
      const price = priceText(link.price).slice(0, PAYMENT_PRICE_MAX);
      return {
        href: link.target.trim(),
        ...(link.newTab ? { newTab: true } : {}),
        rel: relAttribute(true, []),
        ...(price ? { price } : {})
      };
    }
  }
  const rels = linkRels(link);
  const out: ResolvedLink = link.newTab ? { href, newTab: true } : { href };
  if (rels.length) out.rel = relAttribute(link.newTab, rels);
  return counted(out, link);
}

/** A resolved link with `event` when its clicks are counted (LinkValue.count): the name, or "" for its own words. */
function counted(out: ResolvedLink, link: LinkValue): ResolvedLink {
  const count = linkCount(link);
  return count ? { ...out, event: count.event ?? '' } : out;
}

/**
 * An audio property's value as a code component takes it (#1945): the address its player plays and, for a library
 * recording, the name a download of it is saved under. A library recording is its file in the site, root-relative
 * ("/assets/interview-1a2b3c4d.m4a", which the component puts under the site's base path), while it is a recording
 * in Assets; one that has gone plays nothing. A pasted address reaches the code only when it is an https:// one.
 * Nothing to play is null.
 */
export function resolveAudio(value: unknown, ctx: Pick<ResolveContext, 'state'>): ResolvedAudio | null {
  if (!isAudioValue(value)) return null;
  if ('assetId' in value) {
    const a = Object.hasOwn(ctx.state.assets.assets, value.assetId) ? ctx.state.assets.assets[value.assetId] : undefined;
    const src = audioAssetPath(a);
    return src ? { src, download: downloadName(a!) } : null;
  }
  const url = value.url.trim();
  return url && !audioUrlProblem(url) ? { src: url } : null;
}

/**
 * The name a visitor's download is saved under: the file the document (or recording) was imported from, else its
 * library name, with the stored file's extension. Characters file systems refuse are left out.
 */
export function downloadName(doc: AssetRecord): string {
  const ext = /\.[a-z0-9]+$/i.exec(doc.file)?.[0] ?? '';
  const clean = (s: unknown) =>
    typeof s === 'string'
      ? s
          .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  const noun = doc.kind === 'audio' ? 'recording' : 'document';
  // Cut to length first, so the end of a cut name is checked as the rest is.
  let base = (clean(doc.originalName).replace(/\.[a-z0-9]+$/i, '') || clean(doc.name) || noun).slice(0, 120);
  // A name shaped like a stored file's ("guide-1a2b3c4d") would make the website build keep that file for it.
  if (/^[a-z0-9-]*-[a-f0-9]{8}$/i.test(base)) base = base.replace(/-/g, ' ');
  // Nor may one hold a stored file's name inside it ("interview-1a2b3c4d.mp3 (edited)"): a page names its download
  // even where the download is not offered.
  base = base.replace(/(?<=[a-z0-9])-(?=[a-f0-9]{8}(?![a-z0-9]))/gi, ' ');
  return `${base.replace(/[. ]+$/, '') || noun}${ext.toLowerCase()}`;
}

/** A WebP or AVIF set of a picture's copies, as a page's <picture> offers it before the picture's own format. */
export interface ImageSource {
  type: string;
  srcset: string;
}

/**
 * A library image's copies as a page offers them (see renderVariants): `srcset`, the copies in its own format with the
 * original at its full width, for its <img>; and `sources`, its WebP and AVIF sets, best first, for the <source>s of a
 * <picture>. Each set lists each width once, narrowest first, the original at its own width. A modern set is offered
 * only when it reaches the picture's full width, so a wide screen never gets a smaller picture than the <img> would
 * give it. A picture's own format is a source only while another follows it (an AVIF's, before its WebP set); the
 * <img> offers it otherwise. An image whose record lists only copies in its own format (as every image imported
 * before WebP and AVIF copies were made does) gets the srcset it always had, and no sources.
 */
export function pictureSets(asset: AssetRecord): { srcset?: string; sources: ImageSource[] } {
  const own = asset.mime;
  const full = asset.width;
  if (typeof full !== 'number' || !Number.isInteger(full) || full <= 0 || !Array.isArray(asset.variants) || !asset.variants.length)
    return { sources: [] };
  const url = (file: string) => `/${file.replace(/^static\//, '')}`;
  const sets = new Map<string, Map<number, string>>();
  const add = (mime: string, width: number, file: string) => {
    const set = sets.get(mime) ?? sets.set(mime, new Map()).get(mime)!;
    if (!set.has(width)) set.set(width, url(file));
  };
  add(own, full, asset.file);
  // A width a browser would not read, or one wider than the picture itself, is no copy of it.
  for (const v of asset.variants) {
    const mime = copyMime(v?.file);
    if (mime && Number.isInteger(v.width) && v.width > 0 && v.width <= full) add(mime, v.width, v.file);
  }
  const listed = (set: Map<number, string>) =>
    [...set]
      .sort(([a], [b]) => a - b)
      .map(([w, u]) => `${u} ${w}w`)
      .join(', ');
  const ownSet = sets.get(own)!;
  const sources: ImageSource[] = MODERN_FORMATS.flatMap((type) => {
    const set = sets.get(type);
    return set?.has(full) ? [{ type, srcset: listed(set) }] : [];
  });
  while (sources.at(-1)?.type === own) sources.pop();
  return { ...(ownSet.size > 1 ? { srcset: listed(ownSet) } : {}), sources };
}

export function resolveImage(img: ImageValue | null | undefined, ctx: ResolveContext) {
  if (!img) return null;
  const asset = img.assetId ? ctx.state.assets.assets[img.assetId] : undefined;
  const out: Record<string, unknown> = { src: asset ? '/' + asset.file.replace(/^static\//, '') : null, alt: img.alt ?? '' };
  if (asset?.width) out.width = asset.width;
  if (asset?.height) out.height = asset.height;
  if (asset) {
    const { srcset, sources } = pictureSets(asset);
    if (srcset) out.srcset = srcset;
    if (sources.length) out.sources = sources;
  }
  if (img.decorative) out.decorative = true;
  return out;
}

/**
 * A video property's value as a code component takes it (#1899): the address its VideoPlayer reads. A library video is
 * its file in the site, root-relative ("/assets/tour-1a2b3c4d.mp4", which the player puts under the site's base path),
 * while it is a video in Assets; one that has gone plays nothing. A pasted address reaches the code as written, so the
 * editor's player can say why one it can't play shows nothing, except a path in the site: only a library video may
 * name one, so the file it plays is counted as used.
 */
export function resolveVideo(value: unknown, ctx: Pick<ResolveContext, 'state'>): string {
  if (!isVideoValue(value)) return '';
  if ('assetId' in value)
    return videoAssetPath(Object.hasOwn(ctx.state.assets.assets, value.assetId) ? ctx.state.assets.assets[value.assetId] : undefined) ?? '';
  const url = value.url.trim();
  return parseVideoUrl(url) || !url.startsWith('/') ? url : '';
}

/**
 * Rich text ready to render: page links become their current routes, and a link that cannot resolve is plain text.
 * A picture in an article becomes the image to show (a placeholder when it is no longer a library image) and its caption.
 */
export function resolveRichText(value: unknown, ctx: ResolveContext, plainAs?: RichListType) {
  const spans = (list: RichSpan[]) =>
    list.map(({ link, ...s }) => {
      const resolved = link ? resolveLink(link, ctx) : null;
      return resolved ? { ...s, link: resolved } : s;
    });
  return toRichText(value, plainAs).map((b) => {
    if (isImageBlock(b)) {
      const asset = Object.hasOwn(ctx.state.assets.assets, b.assetId) ? ctx.state.assets.assets[b.assetId] : undefined;
      const image = resolveImage(
        { assetId: asset?.kind === 'image' ? b.assetId : null, alt: b.alt, ...(b.decorative ? { decorative: true } : {}) },
        ctx
      );
      return { type: b.type, image, ...(b.caption ? { caption: b.caption } : {}) };
    }
    // Each run's links resolved to where they go now, the block's shape (a table's cells, a list's depth) kept.
    return mapRuns(b, spans as unknown as (run: RichSpan[]) => RichSpan[]);
  });
}

/**
 * A table as a component shows it: each column's ID, name and alignment (`center` or `end`; none at the start), and each row's
 * cells by column ID, as spans whose links are their current destinations (`{ href, newTab?, rel?, download? }`). A
 * link that goes nowhere now (a page made a draft, say) leaves its words. A group heading's row names the column its
 * words are under (`groupColumnId`). A damaged saved value shows what it can.
 */
export function resolveTable(value: unknown, ctx: ResolveContext): ResolvedTableValue {
  const t = value && typeof value === 'object' && !Array.isArray(value) ? (value as { columns?: unknown; rows?: unknown }) : {};
  const entry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  // A column at the start says nothing: a table without links reaches code as it is stored.
  const columns = (Array.isArray(t.columns) ? t.columns : [])
    .filter((c): c is Record<string, unknown> & { id: string } => entry(c) && typeof c.id === 'string')
    .map((c) => {
      const align = columnAlign(c);
      return { id: c.id, label: typeof c.label === 'string' ? c.label : '', ...(align === 'start' ? {} : { align }) };
    });
  const rows = (Array.isArray(t.rows) ? t.rows : []).filter(entry).map((r) => {
    const groupColumnId = groupColumnOf(r, columns);
    return {
      id: typeof r.id === 'string' ? r.id : '',
      cells: Object.fromEntries(
        columns.map((c) => [
          c.id,
          cellSpans(entry(r.cells) && Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : []).map(({ link, ...s }) => {
            const resolved = link ? resolveLink(link, ctx) : null;
            return resolved ? { ...s, link: resolved } : s;
          })
        ])
      ),
      ...(groupColumnId ? { groupColumnId } : {})
    };
  });
  return { columns, rows };
}

/** The rich text fields of a list a code component takes as paragraph strings. */
export const paragraphFields = (schema: PropSchema): string[] =>
  schema.type === 'list' || schema.type === 'object'
    ? Object.entries(schema.fields)
        .filter(([, f]) => f.type === 'richtext' && !codeTakesBlocks(f))
        .map(([k]) => k)
    : [];

export function resolveValue(schema: PropSchema | undefined, value: unknown, ctx: ResolveContext, query?: EntryQuery): unknown {
  if (!schema) return value;
  switch (schema.type) {
    case 'link':
      return resolveLink((value as LinkValue) ?? schema.default, ctx);
    case 'image':
      return resolveImage((value as ImageValue) ?? schema.default, ctx);
    case 'video':
      return resolveVideo(value ?? schema.default, ctx);
    case 'audio':
      return resolveAudio(value ?? schema.default, ctx);
    case 'richtext':
      return ctx.forCode && !codeTakesBlocks(schema)
        ? richTextToParagraphs(toRichText(value ?? schema.default, schema.plainAs))
        : resolveRichText(value ?? schema.default, ctx, schema.plainAs);
    case 'list': {
      // A computed list holds what a collection's entries give it where it is placed, whatever is stored: what its
      // placement's `query` chose.
      const items: Array<Record<string, unknown>> = schema.feed
        ? placedRows(ctx, schema, query)
        : Array.isArray(value)
          ? value
          : schema.default;
      return items.map((raw: Record<string, unknown>) => {
        // A page list's empty fields show the linked page's own values, as they are when the site is generated.
        const it = effectiveItem(ctx.state, schema, raw);
        const out: Record<string, unknown> = { id: it.id };
        for (const [k, f] of Object.entries(schema.fields)) out[k] = resolveValue(f, it[k] ?? f.default, ctx);
        return out;
      });
    }
    case 'table':
      return resolveTable(value ?? schema.default, ctx);
    case 'number':
      return typeof value === 'number' ? value : Number(value ?? schema.default);
    case 'boolean':
      return typeof value === 'boolean' ? value : schema.default;
    case 'object': {
      // Each field as a property of its type shows it: a page link as its address, rich text as its blocks.
      const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : schema.default;
      const out: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(schema.fields))
        out[k] = resolveValue(f, Object.hasOwn(v, k) ? v[k] : Object.hasOwn(schema.default, k) ? schema.default[k] : f.default, ctx);
      return out;
    }
    case 'token': {
      // A token choice is the token's CSS variable, so a placement follows later edits to the token itself.
      const ref =
        value && typeof value === 'object' && typeof (value as { token?: unknown }).token === 'string'
          ? (value as { token: string }).token
          : schema.default.token;
      return `var(${tokenVar(ref)})`;
    }
    case 'shopify': {
      // Only what a binding holds, and only one of the property's kind: a hand edit's anything else is nothing chosen.
      const b = value as ShopifyBinding | null | undefined;
      return b && shopifyBindingProblem(b) === null && b.kind === schema.bindingKind
        ? { kind: b.kind, connectionId: b.connectionId, id: b.id, handle: b.handle }
        : null;
    }
    default:
      return value ?? schema.default;
  }
}

/** A list as one holding the items it is given: a connected list that would fill itself shows the collection's entries. */
export const ownItems = (schema: PropSchema): PropSchema =>
  schema.type === 'list' && schema.feed ? { ...schema, feed: undefined } : schema;

export function resolveInstanceProps(def: ComponentDefinition, node: InstanceNode, ctx: ResolveContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const rctx = def.kind === 'code' ? { ...ctx, forCode: true } : ctx;
  const query = entryQuery(def.properties, node.props);
  let placing: boolean | undefined;
  for (const [name, schema] of Object.entries(def.properties)) {
    // A list connected to a collection shows the entries it finds (see ./collection-loops), not its own items.
    const connected = connectedListItems(ctx.state, def, node, name, ctx);
    // A form's questions connected to a collection offer its entries (see shared/form-choice-sources.ts).
    // Without a value of its own a placement shows its default: the conditional one that holds, if any (#4531).
    const raw =
      connected ??
      withChoiceSources(
        ctx.state,
        def,
        node,
        name,
        Object.hasOwn(node.props, name)
          ? node.props[name]
          : // A contact form, or a design that places one, shows its own default (see formPlacing).
            hasConditionalDefaults(schema) && (placing ??= formPlacing(ctx.state).has(def.id))
            ? schema.default
            : placementDefault(def, name, { props: node.props, variants: node.variants })
      );
    out[name] = resolveValue(connected ? ownItems(schema) : schema, raw, rctx, query);
  }
  return out;
}
