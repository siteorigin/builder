/**
 * One of the theme catalogue's covers for a picker (#5062): asked of the main process by its SHA-256, which alone
 * fetches, checks and keeps it (main/packs/catalogue-images.ts), and drawn from a blob URL this hook owns. It is
 * `loading` until the answer comes, then `ready`, `offline` or `failed` with why; `retry` asks again, as a picker's
 * offline state offers once the connection is back.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../store';
import { catalogueImageShown, type CatalogueImageState, type HeldCatalogueImage } from './catalogue-image-shown';

export type { CatalogueImageState } from './catalogue-image-shown';

/** The cover with SHA-256 `sha256` (null for none), and a way to ask for it again. */
export function useCatalogueImage(sha256: string | null): CatalogueImageState & { retry: () => void } {
  const [held, setHeld] = useState<HeldCatalogueImage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = useRef<string | null>(null);

  useEffect(() => {
    if (!sha256) return;
    let gone = false;
    void Promise.resolve()
      .then(() => api.app.catalogueImage(sha256))
      .catch((e: unknown) => ({ state: 'failed' as const, reason: (e as Error).message || 'The picture could not be read.' }))
      .then((answer) => {
        if (gone) return;
        if (answer.state !== 'ready') return void setHeld({ sha256, attempt, image: answer });
        const made = URL.createObjectURL(new Blob([answer.bytes as Uint8Array<ArrayBuffer>], { type: answer.type }));
        url.current = made;
        setHeld({ sha256, attempt, image: { state: 'ready', url: made } });
      });
    return () => {
      gone = true;
      // Runs once the render for the next ask (or none) is drawn, which no longer shows this URL.
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      // And it is let go of, so asking for this digest again (A, then B, then A) never shows the revoked URL.
      setHeld((was) => (was?.sha256 === sha256 && was.attempt === attempt ? null : was));
    };
  }, [sha256, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...catalogueImageShown(held, sha256, attempt), retry };
}
