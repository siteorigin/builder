/**
 * One of the theme catalogue's covers for a picker (#5062): asked of the main process by its SHA-256, which alone
 * fetches, checks and keeps it (main/packs/catalogue-images.ts), and drawn from a blob URL this hook owns. It is
 * `loading` until the answer comes, then `ready`, `offline` or `failed` with why; `retry` asks again, as a picker's
 * offline state offers once the connection is back.
 *
 * A picture the editor was already given is drawn again from its cache (catalogue-image-cache.ts, #5143) before the
 * first paint, without asking main. One it doesn't have is asked for only while `active`: a gallery card passes whether
 * it is on screen or about to be, so a large gallery loads as it is scrolled. A card scrolled away before its answer
 * came drops its ask, and one whose picture was since let go of from the cache lets go of its own too.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../store';
import { createCatalogueImageCache, type CachedCatalogueImage } from './catalogue-image-cache';
import { catalogueImageShown, type CatalogueImageState, type HeldCatalogueImage } from './catalogue-image-shown';

export type { CatalogueImageState } from './catalogue-image-shown';

/** The editor's one cache of covers, for as long as it runs. */
const covers = createCatalogueImageCache({ load: (sha256) => api.app.catalogueImage(sha256) });

/** The cover with SHA-256 `sha256` (null for none), asked for while `active`, and a way to ask for it again. */
export function useCatalogueImage(sha256: string | null, active = true): CatalogueImageState & { retry: () => void } {
  const [held, setHeld] = useState<HeldCatalogueImage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = useRef<string | null>(null);
  // Kept already, it is drawn whether or not it is in view: that costs main nothing.
  const wanted = !!sha256 && (active || covers.has(sha256));

  useLayoutEffect(() => {
    if (!sha256 || !wanted) return;
    let gone = false;
    const show = (answer: CachedCatalogueImage) => {
      if (gone) return;
      if (answer.state !== 'ready') return void setHeld({ sha256, attempt, image: answer });
      const made = URL.createObjectURL(answer.blob);
      url.current = made;
      setHeld({ sha256, attempt, image: { state: 'ready', url: made } });
    };
    const blob = covers.take(sha256);
    // A kept picture is shown in this same commit, before the frame is painted empty.
    const cancel = blob ? undefined : covers.ask(sha256, show);
    if (blob) show({ state: 'ready', blob });
    return () => {
      gone = true;
      cancel?.();
      // Runs once the render for the next ask (or none) is drawn, which no longer shows this URL.
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      // And it is let go of, so asking for this digest again (A, then B, then A) never shows the revoked URL.
      setHeld((was) => (was?.sha256 === sha256 && was.attempt === attempt ? null : was));
    };
  }, [sha256, attempt, wanted]);

  const retry = useCallback(() => {
    // Asked again because it couldn't be drawn, or wasn't given: the next answer is read afresh.
    if (sha256) covers.forget(sha256);
    setAttempt((n) => n + 1);
  }, [sha256]);
  // Not asked for yet (off screen), or let go of: nothing to draw, and nothing that was drawn is kept on screen.
  const shown: CatalogueImageState = sha256 && !wanted ? { state: 'loading' } : catalogueImageShown(held, sha256, attempt);
  return { ...shown, retry };
}
