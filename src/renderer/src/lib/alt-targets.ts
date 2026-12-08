/**
 * The image a Project health finding or an image replacement's alt text check is about, as the alt text list knows it
 * (#4270): its alt text field, which Write with AI describes and changes from the row as one edit, as the list's Edit
 * does. Plain functions, tested without a renderer.
 */
import type { Diagnostic } from '@shared/api';
import { contentFields, fieldHeld, type ContentField } from '@shared/find-content';
import { treeFor } from '@shared/model';
import type { AltReview, OwnerRef, ProjectState } from '@shared/types';
import { lockableOwner, lockedAt } from '@engine/locks';
import { displayName } from '@engine/tree';
import { THEME_HELD } from './alt-text-list';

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

/**
 * Why an image's alt text can't be changed from a row, when it can't: part of a theme's design, in a locked element, an
 * entry synced from a source, a gallery's photo or a list row's picture (changed in the entry's field), and the rest
 * the alt text list holds.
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
  return fieldHeld(state, f);
}
