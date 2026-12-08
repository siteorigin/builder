/**
 * The image a Project health finding or an image replacement's alt text check is about, as the alt text list knows it
 * (#4270): its alt text field, which Write with AI describes and changes from the row as one edit, as the list's Edit
 * does. Plain functions, tested without a renderer.
 */
import type { Diagnostic } from '@shared/api';
import { contentFields, fieldHeld, planAltText, type ContentField, type ReplacePlan } from '@shared/find-content';
import { treeFor } from '@shared/model';
import { validateOperation } from '@shared/ops';
import { contentModeOn } from '@shared/content-mode';
import type { AltReview, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { lockableOwner, lockedAt } from '@engine/locks';
import { displayName } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { contentModeChecker, contentModeRefusal } from '@pipeline/content-mode';
import { THEME_HELD } from './alt-text-list';
import { rowWords } from './image-placement';

/** Every image's alt text field, once per revision of the project. */
const listed = new WeakMap<ProjectState, ContentField[]>();
function altFields(state: ProjectState): ContentField[] {
  let out = listed.get(state);
  if (!out) {
    out = contentFields(state, { alts: 'all' }).filter((f) => !!f.alt);
    listed.set(state, out);
  }
  return out;
}

/** A field of an element on a page, in the header or footer or in a layout, as the inspector names it (Diagnostic.at). */
interface ElementField {
  owner: { kind: string; id: string };
  nodeId: string;
  prop: string;
  itemId?: string;
  field?: string;
}

function elementAlt(state: ProjectState, at: ElementField): ContentField | null {
  return (
    altFields(state).find((f) => {
      const d = f.destination;
      return (
        d?.kind === 'prop' &&
        d.owner.kind === at.owner.kind &&
        d.owner.id === at.owner.id &&
        d.nodeId === at.nodeId &&
        d.prop === at.prop &&
        d.itemId === at.itemId &&
        d.field === at.field
      );
    }) ?? null
  );
}

/** An entry's picture: in its text by its number among the text's pictures (`picture`) or its block (`block`), or a field's. */
function entryAlt(
  state: ProjectState,
  entryId: string,
  at: { picture?: number; block?: number; featured?: true; valueName?: string; item?: string }
): ContentField | null {
  return (
    altFields(state).find((f) => {
      const e = f.entry;
      if (!e || e.entryId !== entryId) return false;
      if (at.picture !== undefined) return e.field === 'pictureAlt' && f.alt?.picture === at.picture;
      if (at.block !== undefined) return e.field === 'pictureAlt' && f.alt?.block === at.block;
      if (at.featured) return e.field === 'featuredImageAlt';
      return e.field === 'value' && e.valueName === at.valueName && f.alt?.item === at.item;
    }) ?? null
  );
}

/**
 * The alt text field of the image an ALT_MISSING finding is about: one placed on a page, in the header or footer or in
 * a layout (the field the finding names), or one in an entry (a picture in its text, a list row's picture). None for
 * a finding that names no field, such as a card showing its page's sharing image (its image is opened instead).
 */
export function diagnosticAltField(state: ProjectState, d: Diagnostic): ContentField | null {
  if (d.code !== 'ALT_MISSING' || !d.owner) return null;
  if (d.owner.kind === 'entry') {
    const site = d.site?.split('|') ?? [];
    if (site.length === 3 && site[0] === 'body' && site[1] === 'alt' && /^\d+$/.test(site[2]))
      return entryAlt(state, d.owner.id, { picture: Number(site[2]) });
    if (site.length === 5 && site[0] === 'values' && site[4] === 'alt')
      return entryAlt(state, d.owner.id, { valueName: site[1], item: `${site[2]}|${site[3]}` });
    return null;
  }
  if (!d.at || !d.nodeId) return null;
  return elementAlt(state, { owner: d.owner, nodeId: d.nodeId, ...d.at });
}

/**
 * The alt text field of a use an image replacement left to check (AltReview): an element's image, by the path to it,
 * or an entry's picture. None for a component's starting image, which no page shows as a field of its own.
 */
export function reviewAltField(state: ProjectState, r: AltReview): ContentField | null {
  const p = r.path;
  if ('collectionId' in r) {
    if (p[0] === 'body' && typeof p[1] === 'number' && p.length === 2) return entryAlt(state, r.entryId, { block: p[1] });
    if (p[0] === 'featuredImage' && p.length === 1) return entryAlt(state, r.entryId, { featured: true });
    if (p[0] === 'values' && typeof p[1] === 'string') {
      if (p.length === 2) return entryAlt(state, r.entryId, { valueName: p[1] });
      // A list row's picture is known by its row and cell, a gallery's photo by its row.
      const row = String(p[2]);
      return (
        entryAlt(state, r.entryId, { valueName: p[1], item: `${row}|${String(p[3])}` }) ??
        entryAlt(state, r.entryId, { valueName: p[1], item: row })
      );
    }
    return null;
  }
  if ('definitionId' in r) return null;
  if (p.length === 1 && p[0] === 'image') return elementAlt(state, { owner: r.owner, nodeId: r.nodeId, prop: 'image' });
  if (p[0] !== 'props' || typeof p[1] !== 'string') return null;
  const rest = p.slice(2).map(String);
  const at =
    rest.length === 0 ? {} : rest.length === 1 ? { field: rest[0] } : rest.length === 2 ? { itemId: rest[0], field: rest[1] } : null;
  return at ? elementAlt(state, { owner: r.owner, nodeId: r.nodeId, prop: p[1], ...at }) : null;
}

/** A gallery's photo or a list row's picture in an entry that isn't synced: written by its row, in the entry's field. */
const rowPicture = (f: ContentField) => f.alt?.item !== undefined && !!f.entry && !f.entry.synced && !!f.entry.valueName;

/**
 * One edit giving an entry's gallery photo or list row picture `words`: the field's rows as stored, that row's picture
 * alone given the words. The alt text list leaves these to the entry's field, where the row is seen; a row about the
 * picture names it already.
 */
function planRowPicture(state: ProjectState, f: ContentField, words: string): ReplacePlan {
  const fail = (error: string): ReplacePlan => ({ operations: [], changes: [], error, skipped: 0 });
  const e = f.entry!;
  const name = e.valueName!;
  const c = Object.hasOwn(state.collections ?? {}, e.collectionId) ? state.collections[e.collectionId] : undefined;
  const entry = c?.entries && Object.hasOwn(c.entries, e.entryId) ? c.entries[e.entryId] : undefined;
  const schema = c && Object.hasOwn(c.settings.fields ?? {}, name) ? c.settings.fields[name] : undefined;
  if (!entry || !schema || (schema.type !== 'gallery' && schema.type !== 'list')) return fail('That image is no longer on the site.');
  const next = words.replace(/\s+/g, ' ').trim();
  if (!next) return fail('Write what the picture shows, or open it to mark it decorative.');
  const stored: unknown = Object.hasOwn(entry.values ?? {}, name) ? entry.values[name] : schema.default;
  const rows = Array.isArray(stored) ? (structuredClone(stored) as Array<Record<string, unknown>>) : [];
  const [rowId, cell] = schema.type === 'gallery' ? [f.alt!.item!, 'image'] : f.alt!.item!.split('|');
  const row = rows.find((r) => !!r && typeof r === 'object' && r.id === rowId);
  const cellDefault = schema.type === 'list' && Object.hasOwn(schema.fields, cell) ? schema.fields[cell].default : undefined;
  const picture = row && (Object.hasOwn(row, cell) ? row[cell] : cellDefault);
  if (!row || !picture || typeof picture !== 'object') return fail('That image is no longer on the site.');
  row[cell] = { ...(picture as Record<string, unknown>), alt: next };
  const v = validateOperation({ type: 'entry.update', collectionId: e.collectionId, entryId: e.entryId, values: { [name]: rows } });
  if (!v.ok) return fail(v.message);
  try {
    applyOperations(state, [v.op]);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  return { operations: [v.op], changes: [{ field: f, kind: 'text', before: String(f.value ?? ''), after: next }], skipped: 0 };
}

/** The one edit giving an image's alt text `words`, as the alt text list plans it, or an entry row's picture by its row. */
export function planRowAlt(state: ProjectState, f: ContentField, words: string): ReplacePlan {
  return rowPicture(f) ? planRowPicture(state, f, words) : planAltText(state, f, words);
}

/**
 * Why an image's alt text can't be changed from a row, when it can't: part of a theme's design, in a locked element, an
 * entry synced from a source, a layout while the project is in Content mode, and the rest the alt text list holds.
 */
export function altFieldHeld(state: ProjectState, f: ContentField): string | undefined {
  if (!f.entry && f.owner.kind !== 'site' && f.owner.kind !== 'entry') {
    const owner = f.owner as OwnerRef;
    const tree = treeFor(state, owner);
    const node = tree && Object.hasOwn(tree.nodes, f.nodeId) ? tree.nodes[f.nodeId] : undefined;
    if (node?.kind === 'instance' && state.components[node.definitionId]?.owner === 'theme' && !f.source) return THEME_HELD;
    const lock = tree && lockableOwner(owner) ? lockedAt(tree, f.nodeId) : undefined;
    if (lock) return `It is in “${displayName(state, lock)}”, which is locked. Unlock it to change its alt text.`;
  }
  const held = rowPicture(f) ? undefined : fieldHeld(state, f);
  // Content mode always lets an entry's words and pictures change; an element's image is checked with the edit itself,
  // as the project would check it.
  if (held || !contentModeOn(state) || f.entry || f.owner.kind === 'entry') return held;
  return contentModeHeld(state, f);
}

/**
 * What Content mode says of the edit giving an element's image alt text, asked as each row shows: the one operation the
 * edit comes to, checked against the project as it is, with no plan or trial run of it. A field of another shape (a
 * site setting's) is checked with its planned edit. A repeated picture inside a component's design is still written to
 * its placement's property, as the edit plans it. The save is checked again with the edit it plans.
 */
function contentModeHeld(state: ProjectState, f: ContentField): string | undefined {
  let check = contentCheckers.get(state);
  if (!check) contentCheckers.set(state, (check = contentModeChecker(state)));
  const s = f.source;
  const owner = f.owner as OwnerRef;
  const value = { ...(f.alt?.image ?? {}), alt: 'Alt text' };
  const op: EditOperation | undefined =
    s?.kind === 'node' && s.field === 'image'
      ? { type: 'node.setContent', owner, nodeId: f.nodeId, field: 'image', value }
      : s?.kind === 'prop'
        ? {
            type: 'instance.setProp',
            owner,
            nodeId: f.nodeId,
            prop: s.prop,
            ...(s.itemId !== undefined ? { itemId: s.itemId } : {}),
            ...(s.field !== undefined ? { field: s.field } : {}),
            value
          }
        : undefined;
  if (op) return check(op) ?? undefined;
  return contentModeRefusal(state, planRowAlt(state, f, 'Alt text').operations)?.message;
}

/** Content mode's checker for each revision of the project. */
const contentCheckers = new WeakMap<ProjectState, (op: EditOperation) => string | null>();

/** The words of the row an entry's gallery photo or list row picture is in (a caption), to describe it with. */
export function rowPictureWords(state: ProjectState, f: ContentField): string | undefined {
  if (f.alt?.item === undefined || !f.entry?.valueName) return undefined;
  const c = Object.hasOwn(state.collections ?? {}, f.entry.collectionId) ? state.collections[f.entry.collectionId] : undefined;
  const entry = c?.entries && Object.hasOwn(c.entries, f.entry.entryId) ? c.entries[f.entry.entryId] : undefined;
  const name = f.entry.valueName;
  const stored: unknown = entry && Object.hasOwn(entry.values ?? {}, name) ? entry.values[name] : c?.settings.fields?.[name]?.default;
  const [rowId, cell = 'image'] = f.alt.item.split('|');
  const row = Array.isArray(stored) ? (stored as Array<Record<string, unknown>>).find((r) => !!r && r.id === rowId) : undefined;
  return (row && rowWords(row, cell)) || undefined;
}

/**
 * Why a use a replacement left with no alt text has no field to write it in from its row, when the place is a
 * component's own: its design, or a starting image every copy without one of its own shows. A theme's says so already.
 */
export function reviewAltHeld(state: ProjectState, r: AltReview): string | undefined {
  const id = 'definitionId' in r ? r.definitionId : !('collectionId' in r) && r.owner.kind === 'component' ? r.owner.id : null;
  const def = id && Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  if (!def || def.owner === 'theme') return undefined;
  return 'definitionId' in r
    ? `The starting image of the “${def.name}” component: change its alt text in Component Studio.`
    : `Part of the “${def.name}” component’s design: change its alt text in Component Studio.`;
}
