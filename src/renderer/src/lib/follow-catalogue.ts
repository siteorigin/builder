/**
 * The theme catalogue the editor reads, followed for the window's life (#5060): the first one asked for, then every one
 * the main process sends as a theme is installed or removed (the first and the last among them) or the development
 * themes are reloaded. An empty catalogue is one like any other: a fresh install has no theme. The changes are listened
 * for before the first is asked for, so one that lands while that answer is on its way is never lost, and the older
 * answer never takes its place, nor its failure.
 */
import type { PackCatalogue } from '@shared/api';

export interface CatalogueSource {
  current(): Promise<PackCatalogue>;
  changed(cb: (catalogue: PackCatalogue) => void): () => void;
}

/** Follow the catalogue: `adopt` gets each one, in order, and `failed` the first one's failure when nothing came since. */
export function followCatalogue(
  source: CatalogueSource,
  adopt: (catalogue: PackCatalogue) => void,
  failed: (e: unknown) => void
): () => void {
  let changed = false;
  let stopped = false;
  const off = source.changed((c) => {
    if (stopped || !c) return;
    changed = true;
    adopt(c);
  });
  source.current().then(
    (c) => {
      if (!stopped && !changed) adopt(c);
    },
    (e: unknown) => {
      if (!stopped && !changed) failed(e);
    }
  );
  return () => {
    stopped = true;
    off();
  };
}
