import type {
  BackgroundImageValue,
  ComponentDefinition,
  GraphNode,
  ImageUseTarget,
  ImageValue,
  OwnerRef,
  ProjectState,
  PropSchema,
  ValuePlace
} from '@shared/types';
import { parseAssetIcon } from '@shared/asset-icons';
import { allTrees, subtreeIds } from './tree';
import { orderedEntries } from '@shared/collections';
import { galleryRows } from '@shared/gallery-field';
import { listCellDefaults, listFieldCells } from '@shared/list-field';
import { projectAuthors } from '@shared/authors';
import { backgroundAssetIds, isBackgroundImageValue } from '@shared/background-image';
import { shopSampleImageUses } from '@shared/shop-samples';

/**
 * A use in a collection entry: its featured image, the image it is shared with, the `n`th picture in its text
 * (counted from 1, as the Posts writer shows them), or the `n`th photo of one of its galleries.
 */
export interface EntryImagePlace {
  collectionId: string;
  /** Empty for a collection's own default of a picture field, which no one entry holds. */
  entryId: string;
  title: string;
  field: 'featured' | 'sharing' | 'body' | 'value' | 'default' | 'gallery' | 'list';
  n?: number;
  /** A picture or gallery field's label (`value`, `default`, `gallery`), or a list's picture cell's (`list`, `default`). */
  label?: string;
  /**
   * A gallery's or list's field name and the photo's or row's own ID (`gallery`, `list`), which stay its own however
   * the list is reordered; for a list, the picture cell's name too.
   */
  name?: string;
  photo?: string;
  cell?: string;
}

/**
 * One use of a library image: an image value (`value`, at `place`), a setting that names the image by ID (a page's
 * sharing image, the site's tab icon or sharing image), or a use in a collection entry (`entry`). `target` names it
 * for a replacement in some places; a value reached through a list item with no ID, or one whose ID another item of
 * its list shares, has none, and changes only with every other use, as an entry's uses do.
 */
export type ImageUse = {
  target: ImageUseTarget | null;
  /** A picture of the site's sample shop (#5045): changed only with every other use. */
  shop?: true;
  entry?: EntryImagePlace;
  /** A style rule's background image, and the rule that holds it, where a replacement writes its new value. */
  background?: true;
  holder?: Record<string, unknown>;
} & (
  | { place: ValuePlace; value: ImageValue; icon?: undefined }
  | { place?: undefined; value?: undefined; icon?: undefined }
  /** An SVG shown as an icon (#2112): the `asset:<id>` string at `key` of `in`, where a replacement writes the new one. */
  | { place: ValuePlace; value?: undefined; icon: { in: Record<string, unknown> | unknown[]; key: string | number } }
);

/** Each string in `v`, at any depth, that reads as a library SVG named as an icon (`asset:<id>`, #2112), with what holds it. */
export function iconTokens(
  v: unknown,
  visit: (assetId: string, holder: Record<string, unknown> | unknown[], key: string | number) => void
): void {
  if (Array.isArray(v)) {
    v.forEach((x, i) => {
      const id = parseAssetIcon(x);
      if (id !== undefined) visit(id, v, i);
      else iconTokens(x, visit);
    });
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const id = parseAssetIcon(x);
      if (id !== undefined) visit(id, v as Record<string, unknown>, k);
      else iconTokens(x, visit);
    }
  }
}

type IconVisit = (assetId: string, holder: Record<string, unknown> | unknown[], key: string | number) => void;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * What of a component's properties its design passes on to an icon (#2112), whatever their own type: a design may
 * show a text or choice property, or a list item's text field, as an icon. By property, then (`fields`) by the field of a
 * list or object property: a node's icon bound to it, or a nested placement's icon property given it.
 */
interface IconFed {
  props: Set<string>;
  fields: Map<string, Set<string>>;
}

function iconFed(state: ProjectState, def: ComponentDefinition | undefined): IconFed {
  const out: IconFed = { props: new Set(), fields: new Map() };
  const nodes = def?.tree?.nodes;
  if (!nodes) return out;
  const add = (prop: unknown, field?: unknown) => {
    if (typeof prop !== 'string') return;
    if (typeof field !== 'string') out.props.add(prop);
    else (out.fields.get(prop) ?? out.fields.set(prop, new Set()).get(prop)!).add(field);
  };
  // The list property each node inside a repeat shows an item of.
  const itemOf = new Map<string, string>();
  for (const n of Object.values(nodes))
    if (n?.kind === 'repeat' && typeof n.list === 'string')
      for (const id of subtreeIds(def!.tree!, n.id)) if (id !== n.id) itemOf.set(id, n.list);
  const fed = (v: unknown, at: string) => {
    if (!record(v)) return;
    if (typeof v.$prop === 'string') add(v.$prop, v.field);
    else if (typeof v.$item === 'string') add(itemOf.get(at), v.$item);
  };
  for (const n of Object.values(nodes)) {
    if (!n) continue;
    fed((n as { icon?: unknown }).icon, n.id);
    if (n.kind !== 'instance' || !record(n.props)) continue;
    const nested = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    for (const [k, v] of Object.entries(n.props))
      if (nested && Object.hasOwn(nested.properties, k) && nested.properties[k]?.type === 'icon') fed(v, n.id);
  }
  return out;
}

/** The fields of a list or object property that are icons, of their own type or as its design shows them. */
const iconFieldNames = (schema: PropSchema | undefined, fed?: ReadonlySet<string>): string[] =>
  schema && (schema.type === 'list' || schema.type === 'object')
    ? Object.entries(schema.fields ?? {}).flatMap(([f, fs]) => (record(fs) && (fs.type === 'icon' || fed?.has(f)) ? [f] : []))
    : [];

/** Whether a property is an icon, of its own type or as its design shows it. */
const isIconProp = (schema: PropSchema | undefined, prop: string, fed: IconFed) =>
  !!schema && (schema.type === 'icon' || ((schema.type === 'string' || schema.type === 'enum') && fed.props.has(prop)));

/** Each library SVG a property's value shows as an icon: the value of an icon property, or of a list item's or an object's icon field. */
function valueIconTokens(
  schema: PropSchema | undefined,
  prop: string,
  fed: IconFed,
  holder: Record<string, unknown> | unknown[],
  key: string | number,
  visit: IconVisit
): void {
  const v = (holder as Record<string | number, unknown>)[key];
  if (isIconProp(schema, prop, fed)) {
    const id = parseAssetIcon(v);
    if (id !== undefined) visit(id, holder, key);
    return;
  }
  const fields = iconFieldNames(schema, fed.fields.get(prop));
  if (!fields.length) return;
  const one = (o: unknown) => {
    if (!record(o)) return;
    for (const f of fields) {
      const id = parseAssetIcon(o[f]);
      if (id !== undefined) visit(id, o, f);
    }
  };
  if (schema!.type === 'list' && Array.isArray(v)) v.forEach(one);
  else if (schema!.type === 'object') one(v);
}

/** Each library SVG a component's property starts with as an icon (#2112): its default, and its icon fields' defaults. */
export function schemaIconTokens(
  state: ProjectState,
  def: ComponentDefinition,
  prop: string,
  visit: IconVisit,
  fed: IconFed = iconFed(state, def)
): void {
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (!schema) return;
  valueIconTokens(schema, prop, fed, schema as unknown as Record<string, unknown>, 'default', visit);
  for (const f of iconFieldNames(schema, fed.fields.get(prop))) {
    const fs = (schema as unknown as { fields: Record<string, Record<string, unknown>> }).fields[f];
    const id = parseAssetIcon(fs.default);
    if (id !== undefined) visit(id, fs, 'default');
  }
}

/** Each library SVG a component's properties start with as icons (schemaIconTokens). */
export function definitionIconTokens(state: ProjectState, def: ComponentDefinition, visit: IconVisit): void {
  const fed = iconFed(state, def);
  for (const prop of Object.keys(def.properties ?? {})) schemaIconTokens(state, def, prop, visit, fed);
}

/**
 * The library SVGs a node shows as icons (#2112): its own icon (an icon, a button, a divider), and the values a
 * placement gives its component's icons. Text that happens to read alike is no icon. Without `state`, any value a
 * placement is given that reads as one, for a package, which carries what its components name whatever they are.
 */
export function iconTokenPlaces(n: GraphNode, visit: IconVisit, state?: ProjectState): void {
  const own = parseAssetIcon((n as { icon?: unknown }).icon);
  if (own !== undefined) visit(own, n as unknown as Record<string, unknown>, 'icon');
  if (n.kind !== 'instance' || !record(n.props)) return;
  if (!state) return iconTokens(n.props, visit);
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  const fed = iconFed(state, def);
  for (const prop of Object.keys(n.props))
    valueIconTokens(def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined, prop, fed, n.props, prop, visit);
}

/** Whether a placement's value at `path` (['props', prop, …]) is one of its component's icons. */
function iconFieldAt(
  state: ProjectState,
  node: GraphNode,
  path: ReadonlyArray<string | number>,
  fedOf: (def: ComponentDefinition | undefined) => IconFed
): boolean {
  if (node.kind !== 'instance' || path[0] !== 'props' || typeof path[1] !== 'string') return false;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const schema = def && Object.hasOwn(def.properties, path[1]) ? def.properties[path[1]] : undefined;
  const fed = fedOf(def);
  if (path.length === 2) return isIconProp(schema, path[1], fed);
  const fields = iconFieldNames(schema, fed.fields.get(path[1]));
  if (schema?.type === 'list') return path.length === 4 && fields.includes(String(path[3]));
  return schema?.type === 'object' && path.length === 3 && fields.includes(String(path[2]));
}

/** Whether a path within a component's property ([prop, …]) is where an icon starts (schemaIconTokens). */
function iconDefaultAt(
  state: ProjectState,
  definitionId: string,
  path: ReadonlyArray<string | number>,
  fedOf: (def: ComponentDefinition | undefined) => IconFed
): boolean {
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  const prop = typeof path[0] === 'string' ? path[0] : '';
  const schema = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (!schema) return false;
  const fed = fedOf(def);
  const rest = path.slice(1);
  if (rest.length === 1 && rest[0] === 'default') return isIconProp(schema, prop, fed);
  const fields = iconFieldNames(schema, fed.fields.get(prop));
  if (rest.length === 3 && rest[0] === 'fields' && rest[2] === 'default') return fields.includes(String(rest[1]));
  if (schema.type === 'list') return rest.length === 3 && rest[0] === 'default' && fields.includes(String(rest[2]));
  return schema.type === 'object' && rest.length === 2 && rest[0] === 'default' && fields.includes(String(rest[1]));
}

/**
 * Whether a path from an element reaches a style rule's background image (`styles.base.backgroundImage`, a part's
 * `overrides.card.phone.backgroundImage`, one item's `itemOverrides.card.items.i1.base.backgroundImage`), rather than
 * an image the element shows as content (a property that happens to be called backgroundImage, say).
 */
export function isBackgroundPath(path: ReadonlyArray<string | number>): boolean {
  const last = path.length - 1;
  if (path[last] !== 'backgroundImage') return false;
  if (path[0] === 'styles') return last === 2;
  if (path[0] === 'overrides') return last === 3;
  if (path[0] === 'itemOverrides') return last === 5 && path[2] === 'items';
  // A variant option's rules (see imageUses): ['variant', axis, option, scope, 'backgroundImage'].
  return path[0] === 'variant' && last === 4;
}

/** Names a use in any revision of the project: the same place gives the same key, whatever its label or row number. */
export function useKey(t: ImageUseTarget): string {
  switch (t.kind) {
    case 'node':
      return JSON.stringify(['node', t.owner.kind, t.owner.id, t.nodeId, t.path]);
    case 'default':
      return JSON.stringify(['default', t.definitionId, t.path]);
    case 'pageSharing':
      return JSON.stringify(['pageSharing', t.pageId]);
    case 'site':
      return JSON.stringify(['site', t.field]);
    case 'authorAvatar':
      return JSON.stringify(['authorAvatar', t.authorId]);
  }
}

/** The target for an image value's place, or null when its path steps through a list item by position. */
function targetOf(place: ValuePlace): ImageUseTarget | null {
  if (!place.path.every((s): s is string => typeof s === 'string' && s !== '')) return null;
  const path = place.path as string[];
  return 'definitionId' in place
    ? { kind: 'default', definitionId: place.definitionId, path }
    : { kind: 'node', owner: place.owner, nodeId: place.nodeId, path };
}

/**
 * Every use of a library image, in the order a replacement changes them: the image values in the site's trees (pages,
 * shared header and footer, component designs), then in components' starting values, then each page's sharing image
 * and the site's own. The values are the project's own objects, so a replacement changes them in place.
 */
export function imageUses(state: ProjectState, assetId: string): ImageUse[] {
  const out: ImageUse[] = [];
  const idOf = (x: unknown) =>
    x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' ? (x as { id: string }).id : undefined;
  const token = `asset:${assetId}`;
  // What each component's design passes on to an icon, worked out once per component for this look.
  const fed = new Map<ComponentDefinition | undefined, IconFed>();
  const fedOf = (def: ComponentDefinition | undefined) => fed.get(def) ?? fed.set(def, iconFed(state, def)).get(def)!;
  // An SVG shown as an icon (#2112): a string in a place an icon comes from, which is the use's own value.
  const iconAt = (
    x: unknown,
    at: { owner: OwnerRef; nodeId: string; node: GraphNode } | { definitionId: string },
    path: Array<string | number>,
    parent: Record<string, unknown> | unknown[],
    key: string | number
  ) => {
    if (x !== token) return false;
    if (
      'node' in at
        ? !((path.length === 1 && path[0] === 'icon') || iconFieldAt(state, at.node, path, fedOf))
        : !iconDefaultAt(state, at.definitionId, path, fedOf)
    )
      return true;
    const where = 'node' in at ? { owner: at.owner, nodeId: at.nodeId } : at;
    const place: ValuePlace = { ...where, path };
    out.push({ place, target: targetOf(place), icon: { in: parent, key } });
    return true;
  };
  const walk = (
    v: unknown,
    at: { owner: OwnerRef; nodeId: string; node: GraphNode } | { definitionId: string },
    path: Array<string | number>,
    holder?: Record<string, unknown>
  ) => {
    if (Array.isArray(v)) {
      // A list item is reached by its ID only when no other item of the list has it; otherwise by position, so it
      // is never mistaken for the other one.
      const ids = v.map(idOf);
      const seen = new Map<string, number>();
      for (const id of ids) if (id !== undefined) seen.set(id, (seen.get(id) ?? 0) + 1);
      v.forEach((x, i) => {
        const id = ids[i];
        const step = [...path, id && seen.get(id) === 1 ? id : i];
        if (!iconAt(x, at, step, v, i)) walk(x, at, step);
      });
    } else if (v && typeof v === 'object') {
      // An element's own style rule's background layers are one use, however many of its layers show the picture: a
      // replacement changes each of them, in the rule as it is then (see assetReplace), so no layer is reached by position.
      if ('nodeId' in at && holder && isBackgroundPath(path) && isBackgroundImageValue(v)) {
        if (backgroundAssetIds(v).includes(assetId)) {
          const place: ValuePlace = { owner: at.owner, nodeId: at.nodeId, path };
          out.push({ place, value: v as unknown as ImageValue, target: targetOf(place), background: true, holder });
        }
        return;
      }
      if ((v as { assetId?: unknown }).assetId === assetId) {
        const place: ValuePlace = 'node' in at ? { owner: at.owner, nodeId: at.nodeId, path } : { ...at, path };
        out.push({ place, value: v as ImageValue, target: targetOf(place) });
      }
      for (const [k, x] of Object.entries(v))
        if (!iconAt(x, at, [...path, k], v as Record<string, unknown>, k)) walk(x, at, [...path, k], v as Record<string, unknown>);
    }
  };
  for (const t of allTrees(state)) for (const n of Object.values(t.tree.nodes)) walk(n, { owner: t.owner, nodeId: n.id, node: n }, []);
  for (const d of Object.values(state.components))
    for (const [prop, schema] of Object.entries(d.properties)) walk(schema, { definitionId: d.id }, [prop]);
  // A design's variant options hold background images for its elements (only those: a variant styles, never fills in
  // content). Each is placed at its element, but has no target: one changes only with every other use.
  for (const u of variantBackgrounds(state, assetId))
    out.push({
      place: {
        owner: { kind: 'component', id: u.definitionId },
        nodeId: u.nodeId,
        path: ['variant', u.axis, u.option, u.scope, 'backgroundImage']
      },
      value: u.value as unknown as ImageValue,
      target: null,
      background: true,
      holder: u.holder
    });
  for (const pg of Object.values(state.pages))
    if (pg.seo.socialImage === assetId) out.push({ target: { kind: 'pageSharing', pageId: pg.id } });
  if (state.site.favicon === assetId) out.push({ target: { kind: 'site', field: 'favicon' } });
  if (state.site.socialImage === assetId) out.push({ target: { kind: 'site', field: 'socialImage' } });
  if (state.site.identity?.logo === assetId) out.push({ target: { kind: 'site', field: 'logo' } });
  // Each author's portrait (#4325), retired authors' too.
  for (const a of Object.values(projectAuthors(state)))
    if (a.avatar === assetId) out.push({ target: { kind: 'authorAvatar', authorId: a.id } });
  out.push(...entryImageUses(state, assetId));
  for (const id of shopSampleImageUses(state)) if (id === assetId) out.push({ target: null, shop: true });
  return out;
}

/** One background image a design's variant option sets on one of its elements. */
export interface VariantBackground {
  definitionId: string;
  axis: string;
  option: string;
  nodeId: string;
  scope: string;
  value: BackgroundImageValue;
  /** The rule holding it. */
  holder: Record<string, unknown>;
}

/**
 * The background images designs' variant options set (every option, chosen by a placement or not), each for an
 * element the design still has; `assetId` keeps only those showing that image.
 */
export function variantBackgrounds(state: ProjectState, assetId?: string): VariantBackground[] {
  const out: VariantBackground[] = [];
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const d of Object.values(state.components)) {
    if (!obj(d?.variantAxes)) continue;
    for (const [axis, a] of Object.entries(d.variantAxes))
      for (const [option, o] of Object.entries(obj(a?.options) ? a.options : {}))
        for (const [nodeId, rules] of Object.entries(obj(o?.styles) ? o.styles : {}))
          for (const [scope, props] of Object.entries(obj(rules) ? rules : {})) {
            const value: unknown = obj(props) ? props.backgroundImage : undefined;
            const shown = backgroundAssetIds(value);
            if (shown.length && (assetId === undefined || shown.includes(assetId)))
              out.push({
                definitionId: d.id,
                axis,
                option,
                nodeId,
                scope,
                value: value as BackgroundImageValue,
                holder: props as Record<string, unknown>
              });
          }
  }
  return out;
}

/**
 * The uses of a library image in collection entries, drafts included: each entry's featured image, the image it is
 * shared with, the pictures in its text, its picture fields, its galleries' photos and its lists' picture cells, in the
 * collections' and entries' own order. They are changed only with every other use.
 */
export function entryImageUses(state: ProjectState, assetId: string): ImageUse[] {
  const out: ImageUse[] = [];
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const c = state.collections[id];
    if (!c?.entries || typeof c.entries !== 'object') continue;
    // Picture fields: each one's default, and each entry's own value below, change with every other use too.
    const pictures = Object.entries(c.settings?.fields ?? {}).filter(([, f]) => f?.type === 'image');
    const galleries = Object.entries(c.settings?.fields ?? {}).filter(([, f]) => f?.type === 'gallery');
    // A list's picture cells (#2935): each one's default, and each row's own below.
    const lists = Object.entries(c.settings?.fields ?? {}).flatMap(([name, f]) => (f?.type === 'list' ? [[name, f] as const] : []));
    for (const [, f] of pictures)
      if ((f.default as { assetId?: unknown } | undefined)?.assetId === assetId)
        out.push({ target: null, entry: { collectionId: id, entryId: '', title: c.settings.name, field: 'default', label: f.label } });
    for (const [name, f] of lists)
      for (const [key, cell] of listCellDefaults(f, ['image']))
        if ((cell.default as { assetId?: unknown } | undefined)?.assetId === assetId)
          out.push({
            target: null,
            entry: {
              collectionId: id,
              entryId: '',
              title: c.settings.name,
              field: 'default',
              label: `${f.label} › ${cell.label || key}`,
              name,
              cell: key
            }
          });
    for (const e of orderedEntries(c)) {
      if (!e || typeof e !== 'object') continue;
      const at = { collectionId: id, entryId: e.id, title: typeof e.title === 'string' ? e.title : e.id };
      if (e.featuredImage === assetId) out.push({ target: null, entry: { ...at, field: 'featured' } });
      if (e.seo && typeof e.seo === 'object' && e.seo.socialImage === assetId)
        out.push({ target: null, entry: { ...at, field: 'sharing' } });
      for (const [name, f] of pictures)
        if ((e.values?.[name] as { assetId?: unknown } | undefined)?.assetId === assetId)
          out.push({ target: null, entry: { ...at, field: 'value', label: f.label } });
      // Each photo of a gallery showing it, by its place in the gallery.
      for (const [name, f] of galleries)
        galleryRows(e.values?.[name]).forEach(
          (row, i) =>
            row.image.assetId === assetId &&
            out.push({ target: null, entry: { ...at, field: 'gallery', label: f.label, name, photo: row.id, n: i + 1 } })
        );
      // Each row of a list showing it in a picture cell, by its place in the list.
      for (const [name, f] of lists)
        for (const c of listFieldCells(f, e.values && Object.hasOwn(e.values, name) ? e.values[name] : undefined, ['image']))
          if ((c.value as { assetId?: unknown }).assetId === assetId)
            out.push({
              target: null,
              entry: {
                ...at,
                field: 'list',
                label: `${f.label} › ${c.cell.label || c.key}`,
                name,
                photo: c.rowId,
                cell: c.key,
                n: c.index + 1
              }
            });
      let n = 0;
      for (const b of Array.isArray(e.body) ? e.body : []) {
        if (!b || typeof b !== 'object' || b.type !== 'image') continue;
        n++;
        if (b.assetId === assetId) out.push({ target: null, entry: { ...at, field: 'body', n } });
      }
    }
  }
  return out;
}

/**
 * The uses `targets` name, each matched to exactly one use the image has now. A target named twice, or one that no
 * longer shows the image (removed, given another image, or a list item whose ID is no longer unique), is an error:
 * nothing is chosen for it, and the caller replaces nothing.
 */
export function chosenUses(uses: readonly ImageUse[], targets: readonly ImageUseTarget[]): { uses: ImageUse[] } | { error: string } {
  const byKey = new Map<string, ImageUse[]>();
  for (const u of uses) if (u.target) byKey.set(useKey(u.target), [...(byKey.get(useKey(u.target)) ?? []), u]);
  const chosen = new Set<ImageUse>();
  for (const t of targets) {
    const found = byKey.get(useKey(t)) ?? [];
    if (found.length !== 1) return { error: 'One of the chosen places no longer shows the image.' };
    if (chosen.has(found[0])) return { error: 'The same place is named twice.' };
    chosen.add(found[0]);
  }
  // In the order of the uses, whatever order they were named in.
  return { uses: uses.filter((u) => chosen.has(u)) };
}
