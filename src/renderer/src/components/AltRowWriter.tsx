import { useRef, type ReactElement, type ReactNode } from 'react';
import { planAltText, type ContentField } from '@shared/find-content';
import type { ProjectState } from '@shared/types';
import { commitOps, getState, useStore } from '../store';
import { useAltWriter, type AltNow } from './AltWriter';
import { altFieldHeld } from '../lib/alt-targets';
import { entryRequest, placementRequest, type PlacementRequest } from '../lib/image-placement';
import { savePostIfOpen } from '../lib/post-draft';

/** What a row offers for its image: Write with AI and what it says under the row, or why the alt text can't be changed. */
export interface RowAltWriter {
  action: ReactNode;
  panel: ReactNode;
  /** Why the image's alt text can't be changed from here, when it can't: the row offers nothing then. */
  held?: string;
}

const NOTHING: AltNow = { assetId: null, alt: '', decorative: false, typing: false };

/**
 * Write with AI for an image listed in a row away from its field (#4270): a Project health warning, or a use an image
 * replacement left to check. `find` reads the image's alt text field from the project as it is now; the description is
 * written for where the picture sits, as the Inspector's (#4268), and saved as one edit of its own, as the alt text
 * list's Edit saves it. A field that changed while it was written (given words, another picture, a picture in a
 * post's text that may have moved) is shown as it is now rather than written over.
 */
export function useRowAltWriter(find: (state: ProjectState) => ContentField | null, name: (f: ContentField) => string): RowAltWriter {
  const state = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const finder = useRef(find);
  finder.current = find;
  const f = state ? find(state) : null;
  const held = state && f ? altFieldHeld(state, f) : undefined;
  const shownId = typeof f?.alt?.image?.assetId === 'string' ? f.alt.image.assetId : null;
  const shownHash = state && shownId && Object.hasOwn(state.assets.assets, shownId) ? state.assets.assets[shownId].hash : undefined;
  const live = () => {
    const snap = getState().snapshot;
    const field = snap ? finder.current(snap.state) : null;
    return snap && field ? { snap, field } : null;
  };
  const read = (): AltNow => {
    const l = live();
    if (!l) return NOTHING;
    const image = l.field.alt?.image;
    const assetId = typeof image?.assetId === 'string' ? image.assetId : null;
    const assets = l.snap.state.assets.assets;
    const a = assetId && Object.hasOwn(assets, assetId) ? assets[assetId] : undefined;
    // A picture in a post's text is known by its place among the text's pictures, which any edit there can move: the
    // description is for the picture there when it was asked for, and only while nothing has changed since.
    const positional = l.field.entry?.field === 'pictureAlt';
    return {
      assetId,
      hash: positional ? `${a?.hash ?? ''}@${l.snap.revision}` : a?.hash,
      alt: typeof l.field.value === 'string' ? l.field.value : '',
      decorative: !!l.field.alt?.decorative,
      typing: false
    };
  };
  const request = (): PlacementRequest | null => {
    const l = live();
    if (!l) return null;
    const { field: fl, snap } = l;
    if (fl.entry) {
      const c = Object.hasOwn(snap.state.collections ?? {}, fl.entry.collectionId)
        ? snap.state.collections[fl.entry.collectionId]
        : undefined;
      const entry = c?.entries && Object.hasOwn(c.entries, fl.entry.entryId) ? c.entries[fl.entry.entryId] : undefined;
      return entry ? entryRequest(fl.entry.collectionId, entry) : null;
    }
    const d = fl.destination;
    return d?.kind === 'prop' ? placementRequest(snap.state, d.owner, d.nodeId, d.itemId, getState().pageId) : null;
  };
  const write = async (alt: string): Promise<string | void> => {
    const was = read();
    const first = live();
    if (!first) return 'That image is no longer on the site.';
    // A post open in the writer is saved first, so its words and this change don't overtake each other.
    const entry = first.field.entry;
    if (entry && !(await savePostIfOpen({ collectionId: entry.collectionId, entryId: entry.entryId }).catch(() => false)))
      return 'The post open in the writer could not be saved, so the description was not written. Try again.';
    const l = live();
    const now = read();
    if (!l || now.assetId !== was.assetId || now.alt.trim() || now.decorative || (entry && l.snap.revision !== first.snap.revision))
      return 'The image changed meanwhile, so the description wasn’t used.';
    const plan = planAltText(l.snap.state, l.field, alt);
    if (plan.error) return plan.error;
    if (!plan.operations.length) return;
    const done = await commitOps(plan.operations, `Write the alt text of ${name(l.field)}`, undefined, l.snap.revision);
    if (!done) return 'The description could not be saved. Try again.';
  };
  const writer = useAltWriter({
    now: read,
    write,
    request,
    // Its picture as it is now: another one (or the same file changed) is another description.
    field: f ? `${f.key}\u0000${shownId ?? ''}\u0000${shownHash ?? ''}` : '',
    name: f ? name(f) : 'Alt text',
    hidden: !f || !!held || readOnly || !!f.alt?.decorative,
    decorativeNote:
      'This picture looks decorative. If it says nothing a visitor needs, open it and mark it decorative; otherwise describe it yourself.'
  });
  return { action: writer.action, panel: writer.panel, ...(held ? { held } : {}) };
}

/** A row with Write with AI for its image (see useRowAltWriter): `children` lays the row out with what it offers. */
export function AltRowWriter({
  find,
  name,
  children
}: {
  find: (state: ProjectState) => ContentField | null;
  name: (f: ContentField) => string;
  children: (ai: RowAltWriter) => ReactElement;
}) {
  return children(useRowAltWriter(find, name));
}
