import { useRef, type ReactElement, type ReactNode } from 'react';
import type { ContentField } from '@shared/find-content';
import { pageShowing } from '@shared/page-shell';
import type { ProjectState } from '@shared/types';
import { commitOps, getState, useStore } from '../store';
import { useAltWriter, type AltNow } from './AltWriter';
import { altFieldHeld, planRowAlt, rowPictureWords } from '../lib/alt-targets';
import { contentModeRefusal } from '@pipeline/content-mode';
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

/** Once opening `workspaceKey` is at `revision` or later (or a few seconds on, when it never is, or it closed). */
function reached(workspaceKey: string, revision: number): Promise<void> {
  const there = () => {
    const snap = getState().snapshot;
    return !snap || snap.workspaceKey !== workspaceKey || snap.revision >= revision;
  };
  return new Promise((done) => {
    if (there()) return done();
    const stop = useStore.subscribe(() => {
      if (!there()) return;
      stop();
      clearTimeout(timer);
      done();
    });
    const timer = setTimeout(() => {
      stop();
      done();
    }, 5000);
  });
}

/** An image's file as a row reads it: a picture in a post's text also carries the revision it was read at. */
const fileOf = (hash: string | undefined) => hash?.replace(/@\d+$/, '');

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
      // A gallery's photo or a list row's picture: its row's own words (a caption) first.
      return entry ? entryRequest(fl.entry.collectionId, entry, rowPictureWords(snap.state, fl)) : null;
    }
    const d = fl.destination;
    if (d?.kind !== 'prop') return null;
    // A shared header's or footer's picture is described on a page that shows it: the one open when it does.
    const pageId =
      d.owner.kind === 'shell' ? (pageShowing(snap.state, d.owner.id, getState().pageId, d.nodeId) ?? null) : getState().pageId;
    return placementRequest(snap.state, d.owner, d.nodeId, d.itemId, pageId);
  };
  const write = async (alt: string): Promise<string | void> => {
    const was = read();
    const first = live();
    if (!first) return 'That image is no longer on the site.';
    const opening = first.snap.workspaceKey;
    const key = first.field.key;
    // A post open in the writer is saved first, so its words and this change don't overtake each other.
    const entry = first.field.entry;
    const positional = entry?.field === 'pictureAlt';
    if (entry && !(await savePostIfOpen({ collectionId: entry.collectionId, entryId: entry.entryId }).catch(() => false)))
      return 'The post open in the writer could not be saved, so the description was not written. Try again.';
    // Saved against the project it was planned on. Another row's description saved just before moves the project on:
    // once that has come back, it is planned again, as long as this is still the image described, its file the same,
    // and still without alt text.
    for (let attempt = 0; ; attempt++) {
      const l = live();
      const now = read();
      if (!l || l.snap.workspaceKey !== opening || l.field.key !== key) return 'That image is no longer on the site.';
      if (now.assetId !== was.assetId || fileOf(now.hash) !== fileOf(was.hash) || now.alt.trim() || now.decorative)
        return 'The image changed meanwhile, so the description wasn’t used.';
      // A picture in a post's text is known only by its place, which any change to the post since may have moved.
      if (positional && l.snap.revision !== first.snap.revision)
        return 'The post changed while the description was written, so it wasn’t used. Write it again.';
      const plan = planRowAlt(l.snap.state, l.field, alt);
      if (plan.error) return plan.error;
      if (!plan.operations.length) return;
      const refused = contentModeRefusal(l.snap.state, plan.operations);
      if (refused) return refused.message;
      const done = await commitOps(plan.operations, `Write the alt text of ${name(l.field)}`, undefined, l.snap.revision, {
        replanStale: true
      });
      if (done?.ok) return;
      if (!done || done.error?.code !== 'STALE_REVISION' || positional || attempt >= 2)
        return 'The description could not be saved. Try again.';
      await reached(opening, done.revision);
    }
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
