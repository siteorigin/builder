/**
 * The project as the SEO audit and the editor's SEO view read it (pipeline/seo-audit.ts, the renderer's lib/seo-view.ts):
 * plain data with no editing code, so the editor's first page can load it without the engine's.
 */
import type { ProjectState } from '@shared/types';

/**
 * The project without the records too damaged to read (a page with no address, an entry that is not one), which
 * Project health reports: one of them never stops the audit of the rest. The project itself when it has none.
 */
export function readableState(state: ProjectState): ProjectState {
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
  const pages = Object.entries(state.pages ?? {});
  const keptPages = pages.filter(([, p]) => isRecord(p) && typeof p.route === 'string');
  const collections = Object.entries(state.collections ?? {});
  const keptCollections = collections.filter(([, c]) => isRecord(c) && isRecord(c.settings) && isRecord(c.entries));
  const damagedEntries = keptCollections.some(([, c]) => Object.values(c.entries).some((e) => !isRecord(e)));
  if (keptPages.length === pages.length && keptCollections.length === collections.length && !damagedEntries && state.collections)
    return state;
  return {
    ...state,
    pages: Object.fromEntries(keptPages),
    collections: Object.fromEntries(
      keptCollections.map(([id, c]) => [
        id,
        { ...c, entries: Object.fromEntries(Object.entries(c.entries).filter(([, e]) => isRecord(e))) }
      ])
    )
  };
}
