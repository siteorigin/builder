/**
 * One of the theme catalogue's covers for a picker (#5062): asked of the main process by its SHA-256, which alone
 * fetches, checks and keeps it (main/packs/catalogue-images.ts), and drawn from a blob URL this hook owns. It is
 * `loading` until the answer comes, then `ready`, `offline` or `failed` with why; `retry` asks again, as a picker's
 * offline state offers once the connection is back.
 *
 * A picture the editor was already given is drawn again from its cache (catalogue-image-cache.ts, #5143), before the
 * frame is painted, without asking main. A gallery card passes `active` as whether it is on screen or about to be, so a
 * large gallery loads as it is scrolled: `true` draws the picture and asks for it if it isn't kept, `false` draws
 * nothing and asks for nothing (a card scrolled away drops its ask, and lets go of its URL, so only the cards near the
 * screen hold one), and `null`, before the card has been placed, draws a kept picture without asking for one.
 *
 * The open design's covers are asked for as `open`, so they are fetched ahead of the gallery cards' (#5144).
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { CatalogueImagePriority } from '@catalogue/theme-catalogue';
import { api } from '../store';
import { createCatalogueImageCache, type CachedCatalogueImage } from './catalogue-image-cache';
import { catalogueImageShown, type CatalogueImageState, type HeldCatalogueImage } from './catalogue-image-shown';

export type { CatalogueImageState } from './catalogue-image-shown';

/** The editor's one cache of covers, for as long as it runs. */
const covers = createCatalogueImageCache({ load: (sha256, priority) => api.app.catalogueImage(sha256, priority) });

/**
 * Fetch the picture with SHA-256 `sha256` into the editor's cache without drawing it (#5147): a design's stage warms
 * the first screen of each of its pages, so another page chosen is drawn from the cache at once. It asks as a gallery
 * card does, so the pictures on show go ahead of it, and one asked for to be drawn meanwhile moves up and is fetched
 * once. Nothing is asked when the picture is kept already. The returned function lets go of the ask: one not yet sent
 * is never sent, and one sent is let finish and kept.
 */
export function prefetchCatalogueImage(sha256: string): () => void {
  if (covers.has(sha256)) return () => undefined;
  return covers.ask(sha256, () => undefined, 'gallery');
}

/** A card showing the whole page needs the bytes to draw a small bitmap. Share the stage's cache and any
 * request already in flight, so opening the design doesn't download the page a second time. */
export function requestCataloguePicture(sha256: string, draw: (picture: Blob) => void): () => void {
  const kept = covers.take(sha256);
  if (kept) {
    draw(kept);
    return () => undefined;
  }
  return covers.ask(
    sha256,
    (answer) => {
      if (answer.state === 'ready') draw(answer.blob);
    },
    'open'
  );
}

/**
 * The cover with SHA-256 `sha256` (null for none), drawn and asked for as `active` says (true when not given), at
 * `priority` (a gallery card's unless said), and a way to ask for it again.
 */
export function useCatalogueImage(
  sha256: string | null,
  active: boolean | null = true,
  priority: CatalogueImagePriority = 'gallery'
): CatalogueImageState & { retry: () => void } {
  const [held, setHeld] = useState<HeldCatalogueImage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = useRef<string | null>(null);
  // Drawn when near the screen, or kept already before the card is placed: that costs main nothing.
  const drawn = !!sha256 && (active === true || (active === null && covers.has(sha256)));
  /** The drawing under way: whether it has a picture or an ask, and how to show an answer. */
  const run = useRef<{ show: (answer: CachedCatalogueImage) => void; shown: boolean; cancel?: () => void } | null>(null);

  useLayoutEffect(() => {
    if (!sha256 || !drawn) return;
    let gone = false;
    const now: NonNullable<typeof run.current> = {
      shown: false,
      show: (answer) => {
        if (gone) return;
        if (answer.state !== 'ready') return void setHeld({ sha256, attempt, image: answer });
        const made = URL.createObjectURL(answer.blob);
        url.current = made;
        now.shown = true;
        setHeld({ sha256, attempt, image: { state: 'ready', url: made } });
      }
    };
    run.current = now;
    const blob = covers.take(sha256);
    // A kept picture is shown in this same commit, before the frame is painted empty.
    if (blob) now.show({ state: 'ready', blob });
    return () => {
      gone = true;
      now.cancel?.();
      if (run.current === now) run.current = null;
      // Runs once the render for the next ask (or none) is drawn, which no longer shows this URL.
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      // And it is let go of, so asking for this digest again (A, then B, then A) never shows the revoked URL.
      setHeld((was) => (was?.sha256 === sha256 && was.attempt === attempt ? null : was));
    };
  }, [sha256, attempt, drawn]);

  // Near the screen with no picture kept: asked for. This is its own step, so a card placed after a kept picture was
  // drawn goes on drawing it, and one whose kept picture was let go of before it could be drawn asks once it is near.
  useLayoutEffect(() => {
    const now = run.current;
    if (!sha256 || active !== true || !now || now.shown || now.cancel) return;
    now.cancel = covers.ask(sha256, now.show, priority);
  }, [sha256, attempt, drawn, active, priority]);

  const retry = useCallback(() => {
    // Asked again because it couldn't be drawn, or wasn't given: the next answer is read afresh.
    if (sha256) covers.forget(sha256);
    setAttempt((n) => n + 1);
  }, [sha256]);
  // Not asked for yet (off screen), or let go of: nothing to draw, and nothing that was drawn is kept on screen.
  const shown: CatalogueImageState = sha256 && !drawn ? { state: 'loading' } : catalogueImageShown(held, sha256, attempt);
  return { ...shown, retry };
}
