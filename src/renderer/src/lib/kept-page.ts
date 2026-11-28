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
import type { KeptPageInfo } from '@shared/kept-page';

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
