/**
 * Where an image placement sits, for the describer (#4268): the page or collection it is placed in, which sets the
 * language its alt text is written in, and the words a visitor reads around it, which tell the model what the picture
 * is doing there. The same team photo says something else on About than in a post about the office move.
 */
import { NEARBY_TEXT_LIMIT, type DescribeImageRequest } from '@shared/api';
import type { EntryDoc, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { renderedContent, type RenderedContent } from '@generator/checks';
import { parentMap } from '@engine/locks';
import { hiddenLayers } from '@generator/search';
import { richTextToPlain, toRichText } from '@shared/richtext';

/** What a placement's request names besides the picture: where it is placed, and the context sent with it. */
export type PlacementRequest = Pick<DescribeImageRequest, 'pageId' | 'collectionId' | 'entryId' | 'context'>;

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function words(c: RenderedContent): string {
  const v = c.value;
  if (typeof v === 'number') return String(v);
  if (c.rich) {
    try {
      return oneLine(richTextToPlain(toRichText(v)));
    } catch {
      return '';
    }
  }
  return typeof v === 'string' ? oneLine(v) : '';
}

/** Lines joined until the limit, nearest first, each line whole or left out (a cut word reads as another word). */
function upTo(lines: readonly string[], limit = NEARBY_TEXT_LIMIT): string {
  const out: string[] = [];
  const seen = new Set<string>();
  let size = 0;
  for (const line of lines) {
    if (!line || seen.has(line)) continue;
    const more = (out.length ? 1 : 0) + line.length;
    if (size + more > limit) {
      if (!out.length) out.push(line.slice(0, limit).trim());
      break;
    }
    seen.add(line);
    out.push(line);
    size += more;
  }
  return out.join('\n');
}

/**
 * The words a visitor reads near the image placed at `nodeId` in `tree`, nearest first: a row's own words when the
 * picture is one row of a list (`itemId`, a Gallery's caption), then the rest of what that placement shows, then the
 * section it sits in, then the sections before and after it, until the describer's limit.
 */
export function placementNearbyText(state: ProjectState, tree: NodeTree, nodeId: string, itemId?: string): string {
  if (!Object.hasOwn(tree.nodes, nodeId)) return '';
  const up = parentMap(tree);
  const sectionOf = (id: string): string => {
    const seen = new Set<string>();
    let at = id;
    for (let p = up.get(at); p && !seen.has(p); p = up.get(at)) {
      seen.add(p);
      at = p;
    }
    return at;
  };
  // The image's ancestors, nearest first: words are as near as the closest of these they sit inside.
  const chain: string[] = [];
  for (let id: string | null | undefined = nodeId; id && !chain.includes(id); id = up.get(id)) chain.push(id);
  const depth = new Map(chain.map((id, i) => [id, i]));
  const shared = (id: string): number | undefined => {
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at && !seen.has(at); at = up.get(at)) {
      seen.add(at);
      const d = depth.get(at);
      if (d !== undefined) return d;
    }
    return undefined;
  };
  // What no visitor sees (a layer hidden at every size, with everything inside it) says nothing of the picture.
  const hidden = hiddenLayers(tree);
  const content = renderedContent(state, tree)
    .filter((c) => c.kind === 'text' && !c.custom && !c.computed && !hidden.has(c.nodeId))
    .map((c) => ({ c, line: words(c), section: sectionOf(c.nodeId) }))
    .filter((x) => x.line);
  const section = sectionOf(nodeId);
  const row = (x: (typeof content)[number]) =>
    !!itemId && x.c.nodeId === nodeId && x.c.source?.kind === 'prop' && x.c.source.itemId === itemId;
  const order = tree.rootIds;
  const at = order.indexOf(section);
  // The sections either side, the nearer first: the one before, then the one after, then further out.
  const sideRank = new Map<string, number>();
  for (let d = 1; at >= 0 && d < order.length; d++) {
    if (at - d >= 0) sideRank.set(order[at - d], d * 2 - 1);
    if (at + d < order.length) sideRank.set(order[at + d], d * 2);
  }
  const far = chain.length + 1;
  const rank = (x: (typeof content)[number]) => (row(x) ? -1 : (shared(x.c.nodeId) ?? far + (sideRank.get(x.section) ?? order.length * 2)));
  const ranked = content.map((x, i) => ({ x, i, r: rank(x) })).sort((a, b) => a.r - b.r || a.i - b.i);
  return upTo(ranked.map((y) => y.x.line));
}

/**
 * The words a list row shows beside its field `key` (a Gallery photo's caption), for a description of its picture: a
 * destination (a web or mail address, a path, an anchor) says nothing of it, and never leaves the computer as words.
 */
export const rowWords = (it: Record<string, unknown>, key: string): string =>
  Object.entries(it)
    .filter(
      ([k, v]) =>
        k !== 'id' && k !== key && typeof v === 'string' && v.trim() && !/^(https?:|mailto:|tel:|\/\S*$|#[a-z][\w-]*$)/i.test(v.trim())
    )
    .map(([, v]) => (v as string).replace(/\s+/g, ' ').trim())
    .join('\n');

/** The words of an entry around its pictures: its excerpt, then the opening of its text. */
export function entryNearbyText(entry: Pick<EntryDoc, 'excerpt' | 'body'>): string {
  const body = Array.isArray(entry.body) ? richTextToPlain(entry.body) : '';
  return upTo([oneLine(entry.excerpt ?? ''), ...body.split(/\n+/).map(oneLine)]);
}

/**
 * The request for an image placed at `nodeId` in `owner`'s tree: a page's own; a shared header's or footer's on the
 * page it is previewed with (`pageId`); a collection layout's in its collection; a component's design, placed
 * everywhere, in the site's language with its own words.
 */
export function placementRequest(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  itemId: string | undefined,
  pageId: string | null
): PlacementRequest {
  const tree =
    owner.kind === 'page'
      ? Object.hasOwn(state.pages, owner.id)
        ? state.pages[owner.id]
        : undefined
      : owner.kind === 'shell'
        ? owner.id === 'header' || owner.id === 'footer'
          ? state.site.shell[owner.id]
          : undefined
        : owner.kind === 'template' || owner.kind === 'archive'
          ? Object.hasOwn(state.collections ?? {}, owner.id)
            ? owner.kind === 'template'
              ? state.collections[owner.id].settings.template
              : state.collections[owner.id].settings.archiveTemplate
            : undefined
          : Object.hasOwn(state.components, owner.id)
            ? state.components[owner.id].tree
            : undefined;
  const nearbyText = tree ? placementNearbyText(state, tree, nodeId, itemId) : '';
  const context = nearbyText ? { context: { nearbyText } } : {};
  if (owner.kind === 'page' && Object.hasOwn(state.pages, owner.id)) return { pageId: owner.id, ...context };
  if (owner.kind === 'shell' && pageId && Object.hasOwn(state.pages, pageId)) return { pageId, ...context };
  if (owner.kind === 'template' && Object.hasOwn(state.collections ?? {}, owner.id)) return { collectionId: owner.id, ...context };
  // A collection's index is titled by the collection's name.
  if (owner.kind === 'archive' && Object.hasOwn(state.collections ?? {}, owner.id)) {
    const pageTitle = state.collections[owner.id].settings.name;
    return {
      collectionId: owner.id,
      ...(pageTitle || nearbyText ? { context: { ...(pageTitle ? { pageTitle } : {}), ...(nearbyText ? { nearbyText } : {}) } } : {})
    };
  }
  return context;
}

/**
 * The request for an image of an entry (its featured image, an image field, a Gallery's photo), written in its
 * collection's language: the words of the row it is in first (`own`, a photo's caption), then the entry's.
 */
export function entryRequest(collectionId: string, entry: EntryDoc, own?: string): PlacementRequest {
  const nearbyText = upTo([...(own ?? '').split('\n').map(oneLine), ...entryNearbyText(entry).split('\n')]);
  return { collectionId, entryId: entry.id, ...(nearbyText ? { context: { nearbyText } } : {}) };
}
