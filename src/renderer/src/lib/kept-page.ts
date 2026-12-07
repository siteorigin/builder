/**
 * The picture kept of a project's first page from its last opening (#1766), fetched and decoded while the project
 * opens, so the canvas can draw it in the same frame the editor appears in. It is asked for with the click on the
 * project's card (Welcome), before the project is read; it is drawn only once the opening's snapshot names it
 * (`keptPage`), which the main process sends only for a picture made from the files the project holds now.
 *
 * One picture is held at a time, and let go once the first page has shown, the opening has failed, or another
 * project's picture is asked for.
 */
import { useEffect, useReducer } from 'react';
import { api } from '../store';
import type { KeptFrame, KeptPageInfo } from '@shared/kept-page';

interface Held {
  dir: string;
  /** Settles once the picture has been fetched and decoded, or found missing. */
  ready: Promise<void>;
  decoded: { token: string; bitmap: ImageBitmap } | null;
  released: boolean;
}

let held: Held | null = null;

/** Fetch and decode the picture kept for the project at `dir`, unless it is the one held already. */
export function prefetchKeptPage(dir: string): void {
  if (held?.dir === dir && !held.released) return;
  releaseKeptPage();
  const h: Held = { dir, ready: Promise.resolve(), decoded: null, released: false };
  h.ready = (async () => {
    try {
      const found = await api.projects.keptPicture(dir);
      if (!found || h.released) return;
      const bitmap = await createImageBitmap(new Blob([found.bytes as Uint8Array<ArrayBuffer>], { type: found.type }));
      if (h.released) return bitmap.close();
      h.decoded = { token: found.token, bitmap };
    } catch {
      // Nothing to show: the outline is.
    }
  })();
  held = h;
}

/** Let go of the picture held, if any. */
export function releaseKeptPage(): void {
  if (!held) return;
  held.released = true;
  held.decoded?.bitmap.close();
  held.decoded = null;
  held = null;
}

/**
 * The decoded picture of the project at `dir` named by `info`, while `wanted`: at once when it is held already, or
 * once it has been fetched (an opening that did not start from a card asks for it now).
 */
export function useKeptPicture(dir: string | undefined, info: KeptPageInfo | undefined, wanted: boolean): ImageBitmap | null {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const h = held && !held.released && held.dir === dir ? held : null;
  const bitmap = wanted && info && h?.decoded?.token === info.token ? h.decoded.bitmap : null;
  const token = info?.token;
  useEffect(() => {
    if (!wanted || !dir || !token || bitmap) return;
    if (!held || held.released || held.dir !== dir) prefetchKeptPage(dir);
    let live = true;
    void held!.ready.then(() => live && redraw());
    return () => {
      live = false;
    };
  }, [wanted, dir, token, bitmap]);
  return bitmap;
}

/**
 * A new project's first page as its starter made it (#3832), pictured by the main process at the frame the canvas
 * shows it in, while the opening's snapshot says it stands in (`starterPage`). One picture is held at a time: the one
 * for the frame shown now, asked for again when the frame changes, and let go once the first page has shown or the
 * opening has ended.
 */
interface StarterHeld {
  opening: string;
  frame: string;
  /** Settles once the picture has been taken and decoded, or found not to be. */
  ready: Promise<void>;
  decoded: { info: KeptPageInfo; bitmap: ImageBitmap } | null;
  released: boolean;
}

let starterHeld: StarterHeld | null = null;
/** How long the frame must stay as it is before its picture is asked for. */
const STARTER_ASK_MS = 60;

/** Let go of the starter's picture held, if any. */
export function releaseStarterPicture(): void {
  if (!starterHeld) return;
  starterHeld.released = true;
  starterHeld.decoded?.bitmap.close();
  starterHeld.decoded = null;
  starterHeld = null;
}

function askStarterPicture(opening: string, frame: KeptFrame): StarterHeld {
  const key = JSON.stringify(frame);
  if (starterHeld && !starterHeld.released && starterHeld.opening === opening && starterHeld.frame === key) return starterHeld;
  releaseStarterPicture();
  const h: StarterHeld = { opening, frame: key, ready: Promise.resolve(), decoded: null, released: false };
  h.ready = (async () => {
    try {
      const found = await api.project.starterPicture(opening, frame);
      if (!found || h.released) return;
      const bitmap = await createImageBitmap(new Blob([found.bytes as Uint8Array<ArrayBuffer>], { type: found.type }));
      if (h.released) return bitmap.close();
      h.decoded = { info: found.info, bitmap };
    } catch {
      // Nothing to show: the outline is.
    }
  })();
  starterHeld = h;
  return h;
}

/**
 * The starter's page pictured for `opening` at `frame`, decoded, while `wanted`: its description (as a kept picture's)
 * and its bitmap, once the main process has taken it.
 */
export function useStarterPicture(
  opening: string | undefined,
  frame: KeptFrame | null,
  wanted: boolean
): { info: KeptPageInfo; bitmap: ImageBitmap } | null {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const key = frame ? JSON.stringify(frame) : '';
  const h = starterHeld && !starterHeld.released && starterHeld.opening === opening && starterHeld.frame === key ? starterHeld : null;
  const shown = wanted && h?.decoded ? h.decoded : null;
  // One no longer wanted (the stand-in ended, or another project opened) goes, a picture still on its way included.
  useEffect(() => {
    if (starterHeld && (!wanted || starterHeld.opening !== opening)) releaseStarterPicture();
  }, [wanted, opening]);
  useEffect(() => {
    if (!wanted || !opening || !frame || shown) return;
    let live = true;
    // Asked once the frame has stopped changing for a moment (the editor's panels taking their places as it opens), so
    // a picture is taken of the frame the page is shown in, not of each on the way to it.
    const t = setTimeout(() => void askStarterPicture(opening, frame).ready.then(() => live && redraw()), STARTER_ASK_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [wanted, opening, key, !!shown]); // eslint-disable-line react-hooks/exhaustive-deps
  return shown;
}
