// The uses of a library image as the Assets panel lists them: one row for each place that shows it (each row of a
// gallery or team on its own), named as the inspector names it, with where Show goes and what a replacement in some
// places sends to name it. Plain functions, tested without a renderer.
import { imageUses, isBackgroundPath, useKey } from '@engine/image-uses';
import { parseStyleScopeKey } from '@shared/types';
import { STATE_WORDS } from '@shared/styles';
import { placeRoot } from '@engine/alt-review';
import { galleryRows } from '@shared/gallery-field';
import { listFieldCells } from '@shared/list-field';
import { projectAuthors } from '@shared/authors';
import { allTrees, displayName } from '@engine/tree';
import type { EntryDoc, EntryPlace, GraphNode, ImageUseTarget, OwnerRef, ProjectState, ValuePlace } from '@shared/types';

/** The field of a placed component an image is in, for the inspector to open: a property, or one field of a list row. */
export interface UseField {
  prop: string;
  itemId?: string;
  field?: string;
}

/** Where a value is, in words, and the element that shows it. */
export interface PlaceLabel {
  icon: 'page' | 'shell' | 'component' | 'post';
  /** The page, shared part, component or post it is in. */
  where: string;
  /** The element, and the list row when it is in one ("Gallery (Image 2: Studio front)"). */
  what: string;
  /** The element to show it at: in a project component's design, in Component Studio. None in a component's starting
   *  value, which belongs to no one element, nor in a theme component's design, which can't be changed. */
  at?: { owner: OwnerRef; nodeId: string };
  /** The field the inspector opens there, when the image is a placed component's property or a field of its list. */
  field?: UseField;
  /** The component whose design or starting value it is in: no page shows it as such, Component Studio does. */
  definitionId?: string;
  /** For a starting value: the property it is the starting value of, and for an object property, which field. */
  prop?: string;
  part?: string;
  /**
   * A collection entry's featured image or a picture in its text opens that entry in Posts, at picture `n` of its text;
   * an alt text check opens it at the control that changes the words (#3115): the featured image's alt text (`field`),
   * or the picture, gallery or list field `value`.
   */
  post?: { collectionId: string; entryId: string; n?: number; field?: 'featuredImageAlt'; value?: string };
}

/** The row of a list property an image is in ("Image 3: Custom"): its position, and its title when it has one. */
function rowLabel(state: ProjectState, node: GraphNode, path: ReadonlyArray<string | number>): string | undefined {
  if (node.kind !== 'instance' || path[0] !== 'props' || typeof path[1] !== 'string' || path.length < 4) return undefined;
  const schema = state.components[node.definitionId]?.properties[path[1]];
  const items = node.props[path[1]] as unknown;
  if (schema?.type !== 'list' || !Array.isArray(items)) return undefined;
  const rows = items as Array<Record<string, unknown> | null | undefined>;
  const i = typeof path[2] === 'number' ? path[2] : rows.findIndex((x) => x?.id === path[2]);
  if (i < 0 || !rows[i]) return undefined;
  const field = schema.titleField ? rows[i]![schema.titleField] : undefined;
  const title = typeof field === 'string' ? field.trim() : '';
  return `${schema.itemLabel} ${i + 1}${title ? `: ${title}` : ''}`;
}

/**
 * A background image's place in words: which part of a placement, for which item and size, or which option of the
 * design ("background image, Card, phone", "background image, Dark tone"), said after the element in parentheses.
 */
function backgroundLabel(state: ProjectState, node: GraphNode, path: ReadonlyArray<string | number>, owner: OwnerRef): string {
  const def =
    node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const partName = (id: unknown) => (typeof id === 'string' && id !== 'root' ? (def?.parts[id]?.label ?? id) : undefined);
  const size = (key: unknown) => {
    const at = typeof key === 'string' ? parseStyleScopeKey(key) : null;
    if (!at) return undefined;
    const sizeWord = at.scope === 'base' ? undefined : at.scope;
    return [sizeWord, at.state ? STATE_WORDS[at.state] : undefined].filter(Boolean).join(' ') || undefined;
  };
  let bits: Array<string | undefined>;
  if (path[0] === 'variant') {
    // A design's own option: its label, as the design names it.
    const design = owner.kind === 'component' && Object.hasOwn(state.components, owner.id) ? state.components[owner.id] : undefined;
    const axis =
      typeof path[1] === 'string' && design?.variantAxes && Object.hasOwn(design.variantAxes, path[1])
        ? design.variantAxes[path[1]]
        : undefined;
    const option = typeof path[2] === 'string' && axis && Object.hasOwn(axis.options, path[2]) ? axis.options[path[2]] : undefined;
    bits = [`${option?.label ?? String(path[2])} ${(axis?.label ?? String(path[1])).toLowerCase()}`, size(path[3])];
  } else if (path[0] === 'overrides') bits = [partName(path[1]), size(path[2])];
  else if (path[0] === 'itemOverrides') bits = [partName(path[1]), 'one item', size(path[4])];
  else bits = [size(path[1])];
  return ['background image', ...bits.filter(Boolean)].join(', ');
}

/**
 * The inspector field an image value is in: a placed component's property (`props.hero`), or one field of a row of
 * its list, by the row's ID (`props.images.g2.image`). Anything else (an image element's own picture, a value
 * deeper in, a row with no ID) has none, and Show selects the element.
 */
function fieldOf(node: GraphNode, path: ReadonlyArray<string | number>): UseField | undefined {
  if (node.kind !== 'instance' || path[0] !== 'props' || typeof path[1] !== 'string') return undefined;
  if (path.length === 2) return { prop: path[1] };
  if (path.length === 4 && typeof path[2] === 'string' && typeof path[3] === 'string')
    return { prop: path[1], itemId: path[2], field: path[3] };
  return undefined;
}

/** A value's place named as the Assets panel names it, or null when its element or component has gone. */
export function describePlace(
  state: ProjectState,
  place: ValuePlace,
  trees = new Map(allTrees(state).map((t) => [`${t.owner.kind}/${t.owner.id}`, t]))
): PlaceLabel | null {
  if ('definitionId' in place) {
    const def = Object.hasOwn(state.components, place.definitionId) ? state.components[place.definitionId] : undefined;
    if (!def) return null;
    const prop = typeof place.path[0] === 'string' ? place.path[0] : undefined;
    const schema = prop ? def.properties[prop] : undefined;
    const label = schema?.label;
    // One field of an object property: its value (['hero', 'default', 'image']) or that field's own ('fields', 'image').
    const part =
      schema?.type === 'object' && (place.path[1] === 'default' || place.path[1] === 'fields') && typeof place.path[2] === 'string'
        ? place.path[2]
        : undefined;
    return {
      icon: 'component',
      where: `${def.name} default`,
      what: label ? `${label}: starting image for new copies` : 'Starting image for new copies',
      definitionId: def.id,
      ...(prop ? { prop } : {}),
      ...(part ? { part } : {})
    };
  }
  const t = trees.get(`${place.owner.kind}/${place.owner.id}`);
  const node = placeRoot(state, place) as GraphNode | undefined;
  if (!t || !node) return null;
  const row = rowLabel(state, node, place.path);
  const what = isBackgroundPath(place.path)
    ? `${displayName(state, node)} (${backgroundLabel(state, node, place.path, place.owner)})`
    : row
      ? `${displayName(state, node)} (${row})`
      : displayName(state, node);
  const field = fieldOf(node, place.path);
  const at = { owner: t.owner, nodeId: node.id };
  if (t.owner.kind === 'component') {
    const design = { icon: 'component' as const, where: `${t.label} design`, what, definitionId: t.owner.id };
    return state.components[t.owner.id]?.owner === 'project' ? { ...design, at, ...(field ? { field } : {}) } : design;
  }
  const shown = { what, at, ...(field ? { field } : {}) };
  return t.owner.kind === 'page'
    ? { icon: 'page', where: t.label, ...shown }
    : { icon: 'shell', where: `Shared ${t.label.toLowerCase()}`, ...shown };
}

/**
 * A use in a collection entry named as the Assets panel names it (see imageUseRows): a picture in a post's text, which
 * opens that picture in the writer, or the entry's featured image or a picture of one of its picture fields, galleries
 * or lists (#3115), which open the entry. Null when the entry, the field or the picture has gone.
 */
export function describeEntryPlace(state: ProjectState, place: EntryPlace): PlaceLabel | null {
  const e = placeRoot(state, place) as EntryDoc | undefined;
  if (!e || typeof e !== 'object') return null;
  const where = typeof e.title === 'string' && e.title ? e.title : e.id;
  const at = { collectionId: place.collectionId, entryId: place.entryId };
  const [head, name, row, cell] = place.path;
  if (head === 'featuredImage' && place.path.length === 1)
    return { icon: 'post', where, what: 'Featured image', post: { ...at, field: 'featuredImageAlt' } };
  if (head === 'values' && typeof name === 'string') {
    // A picture field opens at its control; a gallery's photo or a list's row opens the entry, since the field's
    // control would be another photo's or row's when that one is not the one open.
    const entry = { icon: 'post' as const, where, post: place.path.length === 2 ? { ...at, value: name } : at };
    const fields = state.collections[place.collectionId]?.settings.fields ?? {};
    const f = Object.hasOwn(fields, name) ? fields[name] : undefined;
    const value = e.values && Object.hasOwn(e.values, name) ? e.values[name] : undefined;
    if (f?.type === 'image' && place.path.length === 2) return { ...entry, what: f.label || 'Picture' };
    if (f?.type === 'gallery' && place.path.length === 4 && cell === 'image') {
      const n = galleryRows(value).findIndex((r) => r.id === row) + 1;
      return n ? { ...entry, what: `${f.label || 'Gallery'}: photo ${n}` } : null;
    }
    if (f?.type === 'list' && place.path.length === 4) {
      const c = listFieldCells(f, value, ['image']).find((x) => x.rowId === row && x.key === cell);
      return c ? { ...entry, what: `${f.label} › ${c.cell.label || c.key}: row ${c.index + 1}` } : null;
    }
    return null;
  }
  const i = place.path[1];
  if (head !== 'body' || place.path.length !== 2 || typeof i !== 'number' || !Array.isArray(e.body)) return null;
  const block = e.body[i] as { type?: unknown } | undefined;
  if (!block || block.type !== 'image') return null;
  // Counted from 1 among the text's pictures, as the writer shows them (see entryImageUses).
  const n = e.body.slice(0, i + 1).filter((b) => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'image').length;
  return { icon: 'post', where, what: `Picture ${n} in the text`, post: { collectionId: place.collectionId, entryId: place.entryId, n } };
}

/** One use of an image, as the Assets panel lists it and a replacement in some places chooses it. */
export interface ImageUseRow extends Omit<PlaceLabel, 'icon'> {
  icon: PlaceLabel['icon'] | 'site';
  /** Tells the row apart from every other use of the image, and stays the same while the row is reordered or renamed. */
  key: string;
  /** What a replacement in some places names it by. None for a value reached through a list row with no ID. */
  target: ImageUseTarget | null;
  /** A page's sharing image opens that page; the site's own images open Site styles. */
  setting?: { pageId: string } | 'site';
  /** The alt text it has, and whether it is decorative: an image value's own. */
  alt?: string;
  decorative?: boolean;
  /** A picture behind an element's content, which has no description. */
  background?: true;
  /** An SVG shown as an icon (#2112), which has no description either. */
  asIcon?: true;
}

/** Every use of an image, one row each, in the order a replacement changes them. */
export function imageUseRows(state: ProjectState, assetId: string): ImageUseRow[] {
  const trees = new Map(allTrees(state).map((t) => [`${t.owner.kind}/${t.owner.id}`, t]));
  return numberAlike(
    apartPages(
      state,
      imageUses(state, assetId).map((u, i): ImageUseRow => {
        const t = u.target;
        const key = t ? useKey(t) : `unnamed:${i}`;
        if (u.entry) {
          const e = u.entry;
          // A gallery's photo by its field and its own ID, so the row stays the same while the gallery is reordered.
          // A list's row by its field, its own ID and the picture cell, for the same reason, and a list cell's default by its field and cell.
          const key = JSON.stringify([
            'entry',
            e.collectionId,
            e.entryId,
            e.field,
            e.field === 'gallery' || e.cell !== undefined ? (e.name ?? '') : (e.label ?? ''),
            e.field === 'gallery' ? (e.photo ?? '') : e.cell !== undefined ? `${e.photo ?? ''}/${e.cell}` : (e.n ?? 0)
          ]);
          const what =
            e.field === 'featured'
              ? 'Featured image'
              : e.field === 'sharing'
                ? 'Sharing image'
                : e.field === 'body'
                  ? `Picture ${e.n} in the text`
                  : e.field === 'default'
                    ? `${e.label}: starting picture for new entries`
                    : e.field === 'gallery'
                      ? `${e.label ?? 'Gallery'}: photo ${e.n}`
                      : e.field === 'list'
                        ? `${e.label ?? 'List'}: row ${e.n}`
                        : (e.label ?? 'Picture');
          // A collection's default is in no one entry: there is no post to open for it.
          if (e.field === 'default') return { key, target: null, icon: 'post', where: e.title, what };
          // A gallery's photo or a list's row opens its entry; `n` names a picture in the text, which neither is.
          if (e.field === 'gallery' || e.field === 'list')
            return { key, target: null, icon: 'post', where: e.title, what, post: { collectionId: e.collectionId, entryId: e.entryId } };
          return {
            key,
            target: null,
            icon: 'post',
            where: e.title,
            what,
            post: { collectionId: e.collectionId, entryId: e.entryId, ...(e.n ? { n: e.n } : {}) }
          };
        }
        if (!u.place) {
          // The site's sample shop (#5045), which shows in the editor's shop components only.
          if (u.shop) return { key, target: null, icon: 'site', where: 'Site', what: 'Sample shop' };
          if (t?.kind === 'pageSharing')
            return {
              key,
              target: t,
              icon: 'page',
              where: state.pages[t.pageId].title,
              what: 'Sharing image',
              setting: { pageId: t.pageId }
            };
          // An author's portrait (#4325): no editor shows the author directory yet, so there is nowhere to open.
          if (t?.kind === 'authorAvatar')
            return { key, target: t, icon: 'site', where: projectAuthors(state)[t.authorId]?.name || 'Author', what: 'Author portrait' };
          const what =
            t?.kind === 'site' && t.field === 'favicon'
              ? 'Browser tab icon'
              : t?.kind === 'site' && t.field === 'logo'
                ? 'Publisher logo'
                : 'Sharing image';
          return { key, target: t, icon: 'site', where: 'Site', what, setting: 'site' };
        }
        const label = describePlace(state, u.place, trees) ?? { icon: 'component' as const, where: 'Site', what: 'Image' };
        // A background image describes nothing, so it has no description to show or check; nor does an icon.
        if (u.background) return { ...label, key, target: t, background: true };
        if (u.icon) return { ...label, key, target: t, asIcon: true };
        return {
          ...label,
          key,
          target: t,
          alt: typeof u.value.alt === 'string' ? u.value.alt : '',
          ...(u.value.decorative ? { decorative: true } : {})
        };
      })
    )
  );
}

/** Two pages with one title (an About in each language) are told apart by their addresses: "About (/de/about/)". */
function apartPages<T extends { where: string; at?: { owner: OwnerRef }; setting?: { pageId: string } | 'site' }>(
  state: ProjectState,
  rows: T[]
): T[] {
  // The page a row is on: a placement's owner, or the page whose own setting (its sharing image) it is.
  const pageOf = (r: T) => (r.at?.owner.kind === 'page' ? r.at.owner.id : r.setting && r.setting !== 'site' ? r.setting.pageId : undefined);
  const pagesNamed = new Map<string, Set<string>>();
  for (const r of rows) {
    const id = pageOf(r);
    if (id) pagesNamed.set(r.where, (pagesNamed.get(r.where) ?? new Set()).add(id));
  }
  return rows.map((r) => {
    const id = pageOf(r);
    const route = id && (pagesNamed.get(r.where)?.size ?? 0) > 1 ? state.pages[id]?.route : undefined;
    return route ? { ...r, where: `${r.where} (${route})` } : r;
  });
}

/**
 * Rows that would read the same (one picture three times in a section on one page) say which use each is, in order:
 * "Split hero (use 2 of 3)", or inside a qualifier already there, "Gallery (Image 2, use 2 of 3)".
 */
function numberAlike<T extends { where: string; what: string }>(rows: T[]): T[] {
  const key = (r: T) => `${r.where}\u0000${r.what}`;
  const total = new Map<string, number>();
  for (const r of rows) total.set(key(r), (total.get(key(r)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const n = total.get(key(r))!;
    if (n < 2) return r;
    const i = (seen.get(key(r)) ?? 0) + 1;
    seen.set(key(r), i);
    const what = r.what.endsWith(')') ? `${r.what.slice(0, -1)}, use ${i} of ${n})` : `${r.what} (use ${i} of ${n})`;
    return { ...r, what };
  });
}
