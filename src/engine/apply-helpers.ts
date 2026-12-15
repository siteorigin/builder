/** Helpers the operation handlers share: targets, asset usage and route allocation. A leaf: it imports no other apply-* module but the types. */
import { backgroundAssetIds, isBackgroundImageValue } from '@shared/background-image';
import {
  type ProjectState,
  type OwnerRef,
  type NodeTree,
  type ComponentDefinition,
  type InstanceNode,
  type PropSchema,
  isBinding,
  type CollectionFieldSchema,
  type EntryDoc,
  type Collection,
  type EntryPlace,
  type ImageValue,
  type LinkValue,
  type AssetRecord,
  type SiteRedirect,
  type StyleScopeKey
} from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { isSafeCssValue } from '@shared/styles';
import { addressKey, slugify, suggestRoute, validateRoute } from '@shared/routes';
import { collectionRouteOwner, keptPublishedAddresses, findEntry, archiveRouteOwner } from '@shared/collections';
import { type AddressOwner, keptOwnerAt, wasPublishedFor, withDroppedAddress } from '@shared/published';
import { withoutAddress } from '@shared/redirects';
import { findVariant } from '@shared/variants';
import { fontAssetUsages, familyUses, sameFontFamily, dropFontFamily, stackLeadsWith, withoutFamily } from '@shared/fonts';
import { isDocumentMime, documentFormat } from '@shared/document-files';
import { audioAssetId } from '@shared/audio';
import type { MediaUses } from '@shared/media-uses';
import { isVideoMime, videoFormat } from '@shared/video-files';
import { isAudioMime, audioFormat } from '@shared/audio-files';
import { listCellDefaults, listFieldCells } from '@shared/list-field';
import { authorAvatarIds } from '@shared/authors';
import { GALLERY_ITEM_ID } from '@shared/gallery-field';
import { siteTheme } from '@catalogue/index';
import { resolveFontStack } from '@catalogue/fonts';
import { variantBackgrounds, iconTokenPlaces, definitionIconTokens, isBackgroundPath } from './image-uses';
import type { CheckParts } from './validation-cache';
import { pageLinkUses } from './page-links';
import { dropOwnMenuLinks, followsPageOrder, dropHeaderLinks } from './header-order';
import { EngineError, getTree, fail, getNode, allTrees, findParent, subtreeIds } from './tree';
import { clone } from './install';
import type { ApplyContext } from './apply-types';
import { shopSampleImageUses } from '@shared/shop-samples';

/** Own-property lookup: externally supplied keys must never resolve to inherited prototype members. */
export function own<T>(rec: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function sourceHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Returns the tree for an owner, forking theme-owned definitions before a shared edit. */
export function editableTree(state: ProjectState, owner: OwnerRef): NodeTree {
  if (owner.kind === 'component') {
    const def = state.components[owner.id];
    if (def?.owner === 'theme') {
      throw new EngineError(
        'SCOPE_MISMATCH',
        `"${def.name}" is a theme component. Fork it first with component.fork, then edit the returned project definition.`
      );
    }
  }
  return getTree(state, owner);
}

export function variantOption(def: ComponentDefinition, id: string, axis?: string) {
  const found = findVariant(def, id, axis);
  if ('error' in found) fail(found.error);
  return found;
}

export function projectDef(state: ProjectState, id: string): ComponentDefinition {
  const def = own(state.components, id) ?? fail(`Component "${id}" does not exist.`);
  if (def.owner !== 'project') fail(`"${def.name}" belongs to the theme. Use component.fork or component.duplicate first.`);
  return def;
}

export function instanceTarget(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string
): { node: InstanceNode; def: ComponentDefinition; tree: NodeTree } {
  const tree = editableTree(state, owner);
  const node = getNode(tree, nodeId);
  if (node.kind !== 'instance') fail(`Node "${nodeId}" is not a component instance.`);
  const def = state.components[node.definitionId] ?? fail(`Missing definition "${node.definitionId}".`);
  return { node, def, tree };
}

/** A computed list's items are a collection's entries: they change with those entries, never one at a time here. */
export function refuseFeed(schema: PropSchema) {
  if (schema.type !== 'list' || !schema.feed) return;
  fail(
    `${schema.label} shows a collection’s published entries (in collection order when set, otherwise newest first) and changes with them. Edit a post in Posts, or choose which posts show with the section’s Collection, Category, Tag and Number of entries.`
  );
}

/**
 * A nested component's property that its design fills in, from the enclosing component's own property or from each
 * item of a list the design repeats, takes no value of its own: writing one would drop that link without a word.
 */
export function refuseBound(state: ProjectState, owner: OwnerRef, value: unknown, label: string) {
  if (!isBinding(value)) return;
  if ('$item' in value)
    fail(`${label} is filled in from each item of the list the design repeats. Edit those items, or unbind it in the design first.`);
  if ('$entry' in value) fail(`${label} shows each entry's own ${value.$entry}. Edit it in the entry, or unbind it in the layout first.`);
  const parent = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const from = parent && Object.hasOwn(parent.properties, value.$prop) ? parent.properties[value.$prop].label : value.$prop;
  fail(`${label} comes from the enclosing component's "${from}" property. Change it there, or unbind it in the design first.`);
}

export function listTarget(state: ProjectState, owner: OwnerRef, nodeId: string, prop: string) {
  const { node, def } = instanceTarget(state, owner, nodeId);
  const schema = def.properties[prop];
  if (!schema) fail(`"${def.name}" has no property "${prop}".`);
  if (schema.type !== 'list') fail(`"${prop}" is not a list property.`);
  refuseFeed(schema);
  refuseBound(state, owner, node.props[prop], schema.label);
  if (!Array.isArray(node.props[prop])) node.props[prop] = clone(schema.default);
  return { node, def, schema };
}

export function walkValues(state: ProjectState, fn: (v: unknown) => void) {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      fn(v);
      Object.values(v).forEach(walk);
    }
  };
  for (const t of allTrees(state)) walk(t.tree.nodes);
  for (const d of Object.values(state.components)) walk(d.properties);
  // A design's variant options style its elements, background layers among them.
  for (const v of variantBackgrounds(state)) walk(v.value);
  for (const p of Object.values(state.pages)) walk(p.seo);
  for (const c of Object.values(state.collections ?? {})) for (const v of collectionAssetValues(c)) walk(v.value);
}

/**
 * A value of a collection that can hold a picture, a recording or a link to a document: a custom field's default (no `entry`), an
 * entry's value of a field, or an entry's text (no `field`).
 */
export type CollectionAssetValue = { value: unknown } & (
  | { entry?: undefined; name: string; field: CollectionFieldSchema }
  | { entry: EntryDoc; name: string; field: CollectionFieldSchema }
  | { entry: EntryDoc; name?: undefined; field?: undefined }
);

/**
 * Every such value of a collection: each picture, gallery, link, rich text, recording or list field's default (only those hold one),
 * then, entry by entry, its values of those fields and its text. What counts, replaces and lists uses all read it.
 * A list field's are its picture, link, rich text and recording cells (#2935): each such cell's default, then each
 * row's own value of it (listFieldCells), every one the stored value itself, so a replacement changes it. Its other
 * cells are plain values, whatever they are named.
 */
export function collectionAssetValues(c: Collection, entries: readonly EntryDoc[] = Object.values(c.entries)): CollectionAssetValue[] {
  const holding = Object.entries(c.settings.fields ?? {}).filter(
    ([, f]) =>
      f?.type === 'image' ||
      f?.type === 'gallery' ||
      f?.type === 'link' ||
      f?.type === 'richtext' ||
      f?.type === 'audio' ||
      f?.type === 'list'
  );
  const out: CollectionAssetValue[] = holding.map(([name, field]) => ({
    name,
    field,
    value: field.type === 'list' ? listCellDefaults(field).map(([, cell]) => cell.default) : field.default
  }));
  for (const entry of entries) {
    for (const [name, field] of holding)
      if (Object.hasOwn(entry.values ?? {}, name))
        out.push({
          entry,
          name,
          field,
          value: field.type === 'list' ? listFieldCells(field, entry.values[name]).map((cell) => cell.value) : entry.values[name]
        });
    out.push({ entry, value: entry.body });
  }
  return out;
}

/**
 * The assets a value uses (walkValues): each picture, and each document a link goes to, as often as it is used. In a
 * tree's nodes (`nodes`), a node's background layers in its style rules are one use of each picture they show, however
 * many of their layers show it (see isBackgroundPath); any other value holding a list called `layers` is walked as any.
 */
function valueUses(root: unknown, out = new Map<string, number>(), nodes = false): Map<string, number> {
  const walk = (v: unknown, path: (string | number)[]) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
    else if (nodes && isBackgroundImageValue(v) && isBackgroundPath(path.slice(1))) {
      for (const id of backgroundAssetIds(v)) out.set(id, (out.get(id) ?? 0) + 1);
    } else if (v && typeof v === 'object') {
      countUse(out, v);
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    }
  };
  walk(root, []);
  return out;
}

/** The assets a tree uses: its values' (valueUses), and each library SVG an icon of it shows (#2112, see iconTokenPlaces). */
function treeUses(state: ProjectState, nodes: NodeTree['nodes']): Map<string, number> {
  const out = valueUses(nodes, undefined, true);
  for (const n of Object.values(nodes)) iconTokenPlaces(n, (id) => out.set(id, (out.get(id) ?? 0) + 1), state);
  return out;
}

function countUse(out: Map<string, number>, v: unknown) {
  const id = (v as { assetId?: unknown }).assetId;
  if (typeof id === 'string') out.set(id, (out.get(id) ?? 0) + 1);
  // A document is in use while a link goes to it.
  if (isDocumentLink(v)) out.set(v.target, (out.get(v.target) ?? 0) + 1);
}

/** The site's own pictures, its authors' portraits, each page's sharing image, then each entry's featured and sharing images. */
function pictureUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  const count = (id: string) => out.set(id, (out.get(id) ?? 0) + 1);
  for (const k of [state.site.favicon, state.site.socialImage, state.site.identity?.logo]) if (typeof k === 'string' && k) count(k);
  // A retired author's portrait too: the posts that credit the author still show it (#4325).
  for (const id of authorAvatarIds(state)) count(id);
  for (const p of Object.values(state.pages)) if (p.seo.socialImage) count(p.seo.socialImage);
  // The site's sample shop (#5045): its collections' covers and its products' pictures.
  for (const id of shopSampleImageUses(state)) count(id);
  for (const e of collectionEntries(state)) {
    if (typeof e.featuredImage === 'string' && e.featuredImage) count(e.featuredImage);
    const sharing = entrySharingImage(e);
    if (sharing) count(sharing);
  }
  return out;
}

/** The assets the components' properties use, then the backgrounds of their designs' variant options. */
function componentUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of Object.values(state.components)) {
    valueUses(d.properties, out);
    // Each library SVG a property starts with as an icon (#2112).
    definitionIconTokens(state, d, (id) => out.set(id, (out.get(id) ?? 0) + 1));
  }
  // Each picture the layers show, once: the stack has no picture of its own.
  for (const v of variantBackgrounds(state)) for (const id of backgroundAssetIds(v.value)) out.set(id, (out.get(id) ?? 0) + 1);
  return out;
}

/** The assets the collections' fields use: each picture, gallery, link or rich text field's default, and each entry's value and text. */
function collectionUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of Object.values(state.collections ?? {})) for (const v of collectionAssetValues(c)) valueUses(v.value, out);
  return out;
}

/** Text as one line, its runs of spaces and line breaks single spaces, as an entry stores a picture's description. */
export const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();

/** Every entry of every collection. */
export const collectionEntries = (state: ProjectState) => Object.values(state.collections ?? {}).flatMap((c) => Object.values(c.entries));

/** The image an entry chose to be shared with, when it chose one. */
export const entrySharingImage = (e: EntryDoc): string | undefined => {
  const id = e && typeof e === 'object' && e.seo && typeof e.seo === 'object' ? e.seo.socialImage : undefined;
  return typeof id === 'string' && id ? id : undefined;
};

/** The pictures in entries' text showing `assetId`, as the values a replacement changes, each with its place. */
export function entryBodyImages(
  state: ProjectState,
  assetId: string
): Array<{ value: { assetId: string | null; alt: string; decorative?: boolean }; place: EntryPlace }> {
  const out: Array<{ value: { assetId: string | null; alt: string; decorative?: boolean }; place: EntryPlace }> = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [entryId, e] of Object.entries(c.entries))
      (Array.isArray(e.body) ? e.body : []).forEach((b, i) => {
        if (b && typeof b === 'object' && b.type === 'image' && b.assetId === assetId)
          out.push({ value: b, place: { collectionId, entryId, path: ['body', i] } });
      });
  return out;
}

/**
 * The picture values of collections' image and gallery fields showing `assetId`: each picture field's default and each
 * entry's value, the picture of each photo of each entry's gallery, and each picture cell of a list field: its default,
 * and each row's own (#2935). An entry's own value comes with its place there (#3115); a default, which no one entry
 * holds, and a photo or row with no ID to find it by have none.
 */
export function collectionImageValues(state: ProjectState, assetId: string): Array<{ value: ImageValue; place?: EntryPlace }> {
  const out: Array<{ value: ImageValue; place?: EntryPlace }> = [];
  const pick = (v: unknown, place?: EntryPlace) => {
    if (v && typeof v === 'object' && (v as ImageValue).assetId === assetId)
      out.push({ value: v as ImageValue, ...(place ? { place } : {}) });
  };
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [name, f] of Object.entries(c.settings.fields ?? {})) {
      const at = (entryId: string, path: Array<string | number>): EntryPlace => ({
        collectionId,
        entryId,
        path: ['values', name, ...path]
      });
      if (f?.type === 'gallery') {
        // The photo's own picture value, so its ID, place, caption and description stay as they are.
        for (const [entryId, e] of Object.entries(c.entries))
          if (Object.hasOwn(e.values ?? {}, name) && Array.isArray(e.values[name]))
            (e.values[name] as unknown[]).forEach((row, i, rows) => {
              // Found again by its ID, which finds the first photo holding it: only that one, with a valid ID, has a place.
              const id = (row as { id?: unknown } | null)?.id;
              const first =
                typeof id === 'string' &&
                GALLERY_ITEM_ID.test(id) &&
                rows.findIndex((r) => (r as { id?: unknown } | null)?.id === id) === i;
              pick((row as { image?: unknown } | null)?.image, first ? at(entryId, [id, 'image']) : undefined);
            });
        continue;
      }
      if (f?.type === 'list') {
        // The row's own picture value, so its row, the row's other cells and its description stay as they are.
        for (const [, cell] of listCellDefaults(f, ['image'])) pick(cell.default);
        for (const [entryId, e] of Object.entries(c.entries))
          if (Object.hasOwn(e.values ?? {}, name))
            for (const cell of listFieldCells(f, e.values[name], ['image'])) pick(cell.value, at(entryId, [cell.rowId, cell.key]));
        continue;
      }
      if (f?.type !== 'image') continue;
      pick(f.default);
      for (const [entryId, e] of Object.entries(c.entries)) if (Object.hasOwn(e.values ?? {}, name)) pick(e.values[name], at(entryId, []));
    }
  return out;
}

/** Each entry whose featured image is `assetId`, with its place in the alt text checks (see entryFeaturedPicture). */
export function entryFeaturedImages(state: ProjectState, assetId: string): Array<{ entry: EntryDoc; place: EntryPlace }> {
  const out: Array<{ entry: EntryDoc; place: EntryPlace }> = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [entryId, e] of Object.entries(c.entries))
      if (e && typeof e === 'object' && e.featuredImage === assetId)
        out.push({ entry: e, place: { collectionId, entryId, path: ['featuredImage'] } });
  return out;
}

/** A stored link to a library document (see LinkValue). */
export function isDocumentLink(v: unknown): v is LinkValue & { type: 'document' } {
  return (
    !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'document' && typeof (v as { target?: unknown }).target === 'string'
  );
}

/**
 * Each video's and recording's uses, told apart as `assetReplace` moves them: the values that play it, and the links
 * that download it (#3876). A file nothing uses has no entry.
 */
export function mediaUseCounts(state: ProjectState): Map<string, MediaUses> {
  const out = new Map<string, MediaUses>();
  const add = (id: string | undefined, as: keyof MediaUses) => {
    const kind = id === undefined ? undefined : state.assets.assets[id]?.kind;
    if (kind !== 'video' && kind !== 'audio') return;
    const uses = out.get(id!) ?? { players: 0, links: 0 };
    uses[as]++;
    out.set(id!, uses);
  };
  walkValues(state, (v) => {
    // A video's value and a recording's have one shape: an ID alone plays the file.
    if (isDocumentLink(v)) add(v.target, 'links');
    else add(audioAssetId(v), 'players');
  });
  return out;
}

/** One video's or recording's uses (see mediaUseCounts). */
export function mediaUses(state: ProjectState, assetId: string): MediaUses {
  return mediaUseCounts(state).get(assetId) ?? { players: 0, links: 0 };
}

/** Whether a file is one of the document formats, its name and MIME type agreeing. */
export const isDocumentFile = (file: string, mime: string) => isDocumentMime(mime) && documentFormat(file)?.mime === mime;

/** Whether a file is an MP4 or WebM video, its name and MIME type agreeing. */
export const isVideoFile = (file: string, mime: string) => isVideoMime(mime) && videoFormat(file)?.mime === mime;
/** Whether a file is an MP3, M4A, Ogg, Opus or WAV recording, its name and MIME type agreeing. */
export const isAudioFile = (file: string, mime: string) => isAudioMime(mime) && audioFormat(file)?.mime === mime;

/** The redirects the site keeps that name a document of the library (#6465), in use now or not, in their order. */
const allDocumentRedirects = (state: ProjectState): Array<SiteRedirect & { assetId: string }> =>
  (Array.isArray(state.site.redirects) ? state.site.redirects : []).filter(
    (r): r is SiteRedirect & { assetId: string } => typeof r?.assetId === 'string' && typeof r.from === 'string'
  );

/** Those that name the document `assetId`. */
export const documentRedirects = (state: ProjectState, assetId: string): Array<SiteRedirect & { assetId: string }> =>
  allDocumentRedirects(state).filter((r) => r.assetId === assetId);

/**
 * How many places use each library asset. With `parts` (a session's validation keeper), each document's own count is
 * kept between states, so an edit counts again only what it changed (#966); the totals, and the order assets are named
 * in, are the same either way.
 */
export function assetUsages(state: ProjectState, parts?: CheckParts): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (counts: ReadonlyMap<string, number>) => {
    for (const [id, n] of counts) out[id] = (Object.hasOwn(out, id) ? out[id] : 0) + n;
  };
  const shared = (key: string, compute: () => Map<string, number>) => (parts ? parts.shared(key, compute) : compute());
  // The uses walkValues finds, part by part in its order: each tree, the components, each page's sharing settings,
  // then the collections.
  for (const t of allTrees(state))
    add(parts ? parts.tree(t, 'assetUses', () => treeUses(state, t.tree.nodes)) : treeUses(state, t.tree.nodes));
  add(shared('componentAssetUses', () => componentUses(state)));
  for (const [id, p] of Object.entries(state.pages))
    add(
      parts
        ? parts.tree({ owner: { kind: 'page', id }, tree: p, label: p.title }, 'seoAssetUses', () => valueUses(p.seo))
        : valueUses(p.seo)
    );
  add(shared('collectionAssetUses', () => collectionUses(state)));
  add(shared('pictureAssetUses', () => pictureUses(state)));
  // A document a redirect leads to is in use, though no page links to it (#6465).
  for (const r of allDocumentRedirects(state)) out[r.assetId] = (Object.hasOwn(out, r.assetId) ? out[r.assetId] : 0) + 1;
  // An imported font is in use while a token or style names its family.
  for (const [id, n] of Object.entries(fontAssetUsages(state, themeFontTokens(state)))) out[id] = (out[id] ?? 0) + n;
  return out;
}

/**
 * Settle the uses of a font file's family before the file goes. Any file of a family the site uses changes how
 * some text is drawn (a lone italic left to draw upright text, a Cyrillic file whose letters fall back), so it only
 * goes with the author's choice for those uses, made after seeing what changes: keep the family on its other
 * files, fall back (the family leaves every style), or put another font in its place.
 */
export function removeUsedFontFace(
  state: ProjectState,
  assetId: string,
  removing: AssetRecord,
  choice: Extract<EditOperation, { type: 'asset.remove' }>['fontUses']
) {
  const family = removing.font!.family;
  const fontTokens = themeFontTokens(state);
  const uses = familyUses(state, family, fontTokens).length;
  if (!uses) return;
  const times = `${uses} time${uses === 1 ? '' : 's'}`;
  const others = Object.entries(state.assets.assets).some(([k, x]) => k !== assetId && sameFontFamily(x, removing));
  if (!choice)
    fail(
      `This font is used ${times}. ${others ? `Text drawn with this file of ${family} would be drawn with another of its files, or a fallback font. ` : ''}Replace or remove those uses first, or remove the file in Assets, which shows what changes.`
    );
  if (choice === 'keep') {
    if (!others)
      fail(`This font is used ${times}, and it is the last file of ${family}. Choose another font for its uses, or let them fall back.`);
    return;
  }
  if (choice === 'fallback') return dropFontFamily(state, family, null, fontTokens);
  const stack = choice!.replaceWith;
  if (!/^[\p{L}\p{N}_\s'",.-]+$/u.test(stack) || !isSafeCssValue(stack) || stack.split(',').some((part) => !part.trim()))
    fail('Font stacks may contain names, quotes, commas and hyphens only.');
  const font = resolveFontStack(state, stack);
  if ('error' in font) fail(font.error);
  if (stackLeadsWith(font.stack, family)) fail(`Choose a font other than ${family} to put in its place.`);
  // A font that lists this family as a backup (a theme's own copy of it) keeps the rest of its stack.
  const rest = withoutFamily(font.stack, family);
  if (!rest) fail(`Choose a font other than ${family} to put in its place.`);
  dropFontFamily(state, family, rest, fontTokens);
}

/** The theme's font tokens, which may be named other than font.*: a site's choice in one is a use of its family. */
const themeFontTokens = (state: ProjectState) =>
  new Set(
    siteTheme(state)
      .tokens.filter((t) => t.group === 'font')
      .map((t) => t.id)
  );

/** assetUsages, kept for the rest of a run of removals when the batch holds the counts (ApplyContext.assetUses). */
export function batchAssetUsages(state: ProjectState, ctx: ApplyContext): Record<string, number> {
  const held = ctx.assetUses;
  if (!held) return assetUsages(state);
  if (!held.counts || held.state !== state) Object.assign(held, { state, counts: assetUsages(state) });
  return held.counts!;
}

/** How many links from the rest of the site go to a page: the links deleting it would move to a replacement (page lists' cards for it go with it). */
export function pageLinkReferences(state: ProjectState, pageId: string): number {
  // A header menu that follows the pages lets go of its links to the page instead, as pageRemove does.
  const view = clone(state);
  if (pageId !== state.site.homePageId) dropOwnMenuLinks(view, pageId);
  else if (followsPageOrder(state)) dropHeaderLinks(view, pageId);
  return pageLinkUses(view, pageId).filter((u) => !u.card).length;
}

export function routeTaken(state: ProjectState, route: string, exceptPageId?: string): boolean {
  return Object.values(state.pages).some((p) => p.id !== exceptPageId && p.route.toLowerCase() === route.toLowerCase());
}

/** Where the old address `route` is kept working, compared as disks that fold names do (addressKey); -1 when it is not. */
export function redirectIndex(state: ProjectState, route: string): number {
  const list: unknown = state.site.redirects;
  if (!Array.isArray(list)) return -1;
  const key = addressKey(route);
  const known = redirectKeys(list);
  return known ? (known.first.get(key) ?? -1) : list.findIndex((r) => typeof r?.from === 'string' && isAddressKey(r.from, key));
}

/**
 * Where each address's first redirect is in a list of them, by the address's key (addressKey), and the addresses kept more
 * than once: a long import (#4551) looks each line's address up here rather than through every redirect again. Kept
 * only for a list redirect.add made (appendRedirect), and only while it is as long as it was then: a list is otherwise
 * replaced whole, spliced shorter, or given another redirect at the same address (redirect.update), never added to in
 * place.
 */
type RedirectKeys = { length: number; first: Map<string, number>; twice: Set<string> };
const keysByList = new WeakMap<unknown[], RedirectKeys>();

function addKey(known: RedirectKeys, item: unknown, i: number) {
  const from = (item as { from?: unknown } | null)?.from;
  if (typeof from !== 'string') return;
  const key = addressKey(from);
  if (known.first.has(key)) known.twice.add(key);
  else known.first.set(key, i);
}

/** The addresses of a list of redirects redirect.add made, while it is still as it made it. */
export function redirectKeys(list: unknown[]): RedirectKeys | undefined {
  const known = keysByList.get(list);
  return known && known.length === list.length ? known : undefined;
}

/** Keep `record` after the site's redirects, in a list of its own whose addresses are known (redirectKeys). */
export function appendRedirect(state: ProjectState, record: SiteRedirect) {
  const list: unknown[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  let known = redirectKeys(list);
  // Moved on to the new list: the old one, kept by undo or put back by an import's refused line, finds its own again.
  if (known) keysByList.delete(list);
  else {
    known = { length: 0, first: new Map(), twice: new Set() };
    for (const [i, item] of list.entries()) addKey(known, item, i);
  }
  const next = [...list, record] as SiteRedirect[];
  addKey(known, record, list.length);
  known.length = next.length;
  keysByList.set(next, known);
  state.site.redirects = next;
}

/**
 * Whether `address` is the one `key` (an addressKey) names, ignoring case and how its accents are spelled: by length
 * first for one of plain characters, which is as long as its key, so a long list of redirects is looked through without
 * spelling each anew (Import redirects adds thousands at once, #4551).
 */
export function isAddressKey(address: string, key: string): boolean {
  if (address.length !== key.length && /^[\x20-\x7e]*$/.test(address)) return false;
  return addressKey(address) === key;
}

/**
 * Whether a route chosen automatically for `forPageId` (or a new page) would collide: with another page, or with
 * an old address kept working for another page or for an entry. A page may take back an old address of its own.
 */
function routeReserved(state: ProjectState, route: string, forPageId?: string): boolean {
  if (routeTaken(state, route, forPageId) || collectionRouteOwner(state, route)) return true;
  const i = redirectIndex(state, route);
  const kept = i >= 0 ? state.site.redirects![i] : keptPublishedAt(state, route);
  return !!kept && !(forPageId !== undefined && kept.pageId === forPageId);
}

/** The address an export delivered for a page that has left it, kept working at `route` (see shared/published). */
export function keptPublishedAt(state: ProjectState, route: string): SiteRedirect | undefined {
  const key = addressKey(route);
  // Only an address an export recorded is kept (addressesLeft): one it never recorded is looked up without working out
  // every kept one, which looks through all the site's redirects (an import adds thousands, #4551).
  const recorded = (list: unknown) => !!list && typeof list === 'object' && Object.hasOwn(list, key);
  if (!recorded(state.published?.pages) && !recorded(state.published?.entries)) return undefined;
  return keptPublishedAddresses(state).find((r) => r.from === key);
}

/**
 * Whether the address of the page `pageId` can be kept working once the page is removed (#5939): one visitors had (an
 * export delivered it for the page, see wasPublishedFor) that nothing else of the site holds. Home's never is, since
 * "/" always has a page.
 */
export function canKeepAddress(state: ProjectState, pageId: string): boolean {
  const route = own(state.pages, pageId)?.route;
  return (
    route !== undefined &&
    pageId !== state.site.homePageId &&
    !validateRoute(route) &&
    wasPublishedFor(state, route, pageId) &&
    redirectIndex(state, route) < 0 &&
    !routeTaken(state, route, pageId) &&
    !collectionRouteOwner(state, route)
  );
}

/**
 * Stop keeping `address` working for the page, or the entry's own page, an export delivered it for (or a page was live
 * at before it was imported, #3092), should it leave it (or have left it).
 */
export function dropAddress(state: ProjectState, address: string, owner: AddressOwner | undefined = keptOwnerAt(state, address)) {
  const live = owner && ('pageId' in owner ? Object.hasOwn(state.pages, owner.pageId) : !!findEntry(state, owner.entryId));
  const dropped = withDroppedAddress(state, address, live ? owner : undefined);
  if (dropped) state.site.droppedAddresses = dropped;
}

/**
 * The route a page titled `title` gets automatically: its slug (made valid when it is a reserved name), with a
 * numbered suffix when it is taken, kept within the 60-character segment limit. The Pages panel previews new
 * pages' routes the same way.
 */
export function autoRoute(state: ProjectState, title: string, fallback: string, forPageId?: string, folder = '/'): string {
  // Inside a collection's archive folders every address is kept for its archive pages: no number would free one.
  const archive = folder !== '/' ? archiveRouteOwner(state, `${folder}${slugify(title) || fallback}/`) : undefined;
  if (archive) fail(`Pages inside ${folder} would use addresses kept for ${archive.label}. Move the page there to another address first.`);
  const route = suggestRoute(title, (r) => routeReserved(state, r, forPageId), fallback, folder).route;
  // The search is bounded: where every numbered address is taken, none is given out twice.
  if (routeReserved(state, route, forPageId))
    fail(`Every address for “${title.slice(0, 80)}” in ${folder} is taken. Give the page an address of its own.`);
  return route;
}

/** Refuses an address a collection or one of its entries holds: a page can never take it over. */
export function refuseCollectionRoute(state: ProjectState, route: string) {
  const owner = collectionRouteOwner(state, route);
  if (owner) fail(`${route} is the address of ${owner.label}. Choose another address for the page.`);
}

/**
 * A published page now uses `route`: an old address kept working there stops redirecting, because the page takes it
 * over. A draft never does: the website leaves it out and keeps sending visitors on from there until it is published.
 */
export function claimRoute(state: ProjectState, route: string) {
  const i = redirectIndex(state, route);
  if (i < 0) return;
  // An imported old site's is only set aside: it works again once the page leaves, or the website's folder changes (#5961).
  const list = state.site.redirects!;
  state.site.redirects = [...list.slice(0, i), ...withoutAddress(list[i]), ...list.slice(i + 1)];
  if (!state.site.redirects!.length) delete state.site.redirects;
}

export function removeNode(tree: NodeTree, nodeId: string) {
  const info = findParent(tree, nodeId) ?? fail(`Node "${nodeId}" is not attached.`);
  info.list.splice(info.index, 1);
  for (const id of subtreeIds(tree, nodeId)) delete tree.nodes[id];
}

/**
 * Remove empty records left behind in a placement's item styles, then the map itself once it is empty. A record
 * that is not an object (a hand-edited document) holds no styles and goes the same way.
 */
export function pruneEmptyItemStyles(node: InstanceNode) {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const [partId, entry] of Object.entries(node.itemOverrides ?? {})) {
    if (!isObject(entry) || !isObject(entry.items)) continue;
    for (const [itemId, rs] of Object.entries(entry.items)) {
      if (isObject(rs))
        for (const scope of Object.keys(rs) as StyleScopeKey[])
          if (!isObject(rs[scope]) || !Object.keys(rs[scope]!).length) delete rs[scope];
      if (!isObject(rs) || !Object.keys(rs).length) delete entry.items[itemId];
    }
    if (!Object.keys(entry.items).length) delete node.itemOverrides![partId];
  }
  if (node.itemOverrides && !Object.keys(node.itemOverrides).length) delete node.itemOverrides;
}
