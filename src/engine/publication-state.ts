/**
 * The project as a Git publication carries it (#1154), worked out from the project alone: kept apart from the main
 * process, so the script a publication runs to publish its scheduled entries (#5510) works it out as the app does.
 */
import type { ProjectState } from '@shared/types';
import { keptPublishedAddresses } from '@shared/collections';
import { withoutShopSamples } from '@shared/shop-samples';
import { creditedAuthorsOnly, publishedState } from './published-state';
import { handedStarterEntries } from '@shared/starter-entries';
import { atScheduleMoment } from '@shared/generation-day';

/**
 * The project as it is published: the published pages and entries alone (publishedState), every collection detached
 * from its external source as Detach does it (no `sourceId`, no entry's `source`), so its entries read as the site's
 * own and nothing names a connector the publication does not carry; no sources, no brief; the author directory as
 * its published entries credit it, with no collection's default author for new posts (#4327); and the library without
 * the records `omitted` names (asset IDs none of whose files the website uses).
 */
export function publicationState(state: ProjectState): ProjectState {
  // The author's own name for this copy, and the addresses earlier exports delivered, are the project's, not the site's.
  // So is how this working copy opens for editing (Content mode, #2403), and whether its writer publishes the site (#3069).
  const { workingCopyName: _workingCopyName, editingMode: _editingMode, publishPostsLive: _publishPostsLive, ...manifest } = state.manifest;
  void _workingCopyName;
  void _editingMode;
  void _publishPostsLive;
  // The author directory as the published site credits it (#4327), the rest staying in the project.
  const live = creditedAuthorsOnly(publishedState(state));
  // A reference field naming an entry kept back names none: the entry is not in the publication.
  const shown = new Set(Object.values(live.collections ?? {}).flatMap((c) => Object.keys(c.entries)));
  const withheld = new Set(
    Object.values(state.collections ?? {}).flatMap((c) => Object.keys(c.entries ?? {}).filter((id) => !shown.has(id)))
  );
  const named = (v: unknown) => (typeof v === 'string' ? withheld.has(v) : Array.isArray(v) && v.some((x) => withheld.has(x)));
  const unnamed = <T>(v: T): T => (typeof v === 'string' ? ('' as T) : ((v as unknown[]).filter((x) => !withheld.has(x as string)) as T));
  const collections = Object.fromEntries(
    Object.entries(live.collections ?? {}).map(([id, c]) => {
      // Nor who new posts are credited to (#4327): a setting of the editor's, naming an author no post may credit.
      const { sourceId: _sourceId, defaultAuthorId: _defaultAuthorId, ...settings } = c.settings;
      void _sourceId;
      void _defaultAuthorId;
      const refs = Object.entries(settings.fields ?? {}).flatMap(([k, f]) => (f?.type === 'reference' ? [k] : []));
      if (refs.some((k) => named((settings.fields[k] as { default: unknown }).default)))
        settings.fields = Object.fromEntries(
          Object.entries(settings.fields).map(([k, f]) => [
            k,
            refs.includes(k) && named((f as { default: unknown }).default)
              ? { ...f, default: unnamed((f as { default: string | string[] }).default) }
              : f
          ])
        ) as typeof settings.fields;
      const entries = Object.fromEntries(
        Object.entries(c.entries).map(([eid, e]) => {
          const { source: _source, ...entry } = e;
          void _source;
          if (refs.some((k) => named(entry.values?.[k])))
            entry.values = Object.fromEntries(
              Object.entries(entry.values).map(([k, v]) => [k, refs.includes(k) && named(v) ? unnamed(v) : v])
            );
          return [eid, entry];
        })
      );
      return [id, { settings, entries }];
    })
  );
  // An old address publishedState kept as it was is the very redirect the project has, so its document reads the same.
  const kept = new Map((state.site.redirects ?? []).map((r) => [r.from, r]));
  const same = (a: object, b: object) => JSON.stringify({ ...a, custom: undefined }) === JSON.stringify({ ...b, custom: undefined });
  // The addresses earlier exports delivered that the site keeps working only by its record (see shared/published) are
  // the publication's redirects, since it carries no record; which ones the author dropped is the project's.
  // Nor the password's hash (#2618), kept for the next time the site is protected: a public repository would let anyone
  // guess at it.
  // Nor its sample shop (#5045), which only the editor shows.
  const { droppedAddresses: _dropped, password: _password, ...shownSite } = withoutShopSamples(live).site;
  void _dropped;
  void _password;
  const redirects = [
    ...(live.site.redirects ?? []).map((r) => (kept.has(r.from) && same(kept.get(r.from)!, r) ? kept.get(r.from)! : r)),
    ...keptPublishedAddresses(live)
  ];
  const site = redirects.length ? { ...shownSite, redirects } : shownSite;
  // Nor the handover note (#2406), which is for whoever edits the project, never for visitors.
  // Nor what a WordPress import found (#5770), the project's evidence of the move.
  const {
    brief: _brief,
    tasks: _tasks,
    handover: _handover,
    sources: _sources,
    published: _published,
    wordpressMigration: _migration,
    ...rest
  } = live;
  void _migration;
  void _handover;
  void _brief;
  void _tasks;
  void _sources;
  void _published;
  // The marks of the kit's entries it carries (#6443), each as it reads here: none names an entry kept back.
  const starterEntries = handedStarterEntries(state, { ...live, collections });
  if (Object.keys(starterEntries).length) manifest.starterEntries = starterEntries;
  else delete manifest.starterEntries;
  return { ...rest, manifest, site, collections };
}

/**
 * The website a publication that publishes its scheduled entries itself (#5510) shows at `at`, worked out from its own
 * documents `docs` (publicationState's, the scheduled entries kept) as the app and the publication's script both make
 * it: publicationState with the scheduled entries whose time has come by then, each synced entry given back the ID its
 * source has for it (`externalIds`, by entry ID), which a template can show though the documents carry no source.
 */
export function scheduledSiteAt(docs: ProjectState, at: number, externalIds: Readonly<Record<string, string>> = {}): ProjectState {
  const site = atScheduleMoment(at, () => publicationState(docs));
  if (!Object.keys(externalIds).length) return site;
  const collections = Object.fromEntries(
    Object.entries(site.collections ?? {}).map(([id, c]) => [
      id,
      {
        ...c,
        entries: Object.fromEntries(
          Object.entries(c.entries).map(([eid, e]) => [
            eid,
            Object.hasOwn(externalIds, eid)
              ? { ...e, source: { sourceId: '', externalId: externalIds[eid], syncedAt: '', contentHash: '' } }
              : e
          ])
        )
      }
    ])
  );
  return { ...site, collections };
}
