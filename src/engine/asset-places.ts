import type { ProjectState } from '@shared/types';
import { orderedEntries } from '@shared/collections';
import { projectAuthors } from '@shared/authors';
import { collectionAssetValues, documentRedirects, isDocumentLink } from './apply-helpers';
import { definitionIconTokens, iconTokenPlaces } from './image-uses';
import { allTrees, displayName } from './tree';
import { shopSampleImageUses } from '@shared/shop-samples';

/** One place a library file is used, in words an author recognises: where it is, and what there holds it. */
export interface AssetPlace {
  /** The same place gives the same key in any revision of the project. */
  key: string;
  where: string;
  what?: string;
  count: number;
}

/**
 * Every place a library image, video, recording or document is used, in the order Assets lists them: the site's trees
 * (shared header and footer, pages, collection layouts, component designs), components' starting values, pages'
 * sharing images, collection entries and fields, then the site's own images, its authors' portraits and the redirects to a document. A library SVG counts where the engine
 * counts it, as an icon; text that only reads like one does not.
 */
export function assetPlaces(state: ProjectState, assetId: string): AssetPlace[] {
  const count = (v: unknown): number => {
    if (Array.isArray(v)) return v.reduce<number>((n, x) => n + count(x), 0);
    if (!v || typeof v !== 'object') return 0;
    let n = (v as { assetId?: unknown }).assetId === assetId || (isDocumentLink(v) && v.target === assetId) ? 1 : 0;
    for (const x of Object.values(v)) n += count(x);
    return n;
  };
  const out: AssetPlace[] = [];
  const add = (key: string, where: string, what: string | undefined, c: number) => {
    if (c) out.push({ key, where, ...(what ? { what } : {}), count: c });
  };
  for (const t of allTrees(state)) {
    const where =
      t.owner.kind === 'page'
        ? `the "${t.label}" page (${state.pages[t.owner.id].route})`
        : t.owner.kind === 'shell'
          ? `the shared ${t.label.toLowerCase()}`
          : t.owner.kind === 'component'
            ? `the "${t.label}" component's design`
            : `the ${t.label}`;
    for (const n of Object.values(t.tree.nodes)) {
      let c = count(n);
      iconTokenPlaces(n, (id) => void (id === assetId && c++), state);
      add(`${t.owner.kind}/${t.owner.id}/${n.id}`, where, displayName(state, n), c);
    }
  }
  for (const d of Object.values(state.components)) {
    let c = count(d.properties) + count(d.variantAxes);
    definitionIconTokens(state, d, (id) => void (id === assetId && c++));
    add(`default/${d.id}`, `the "${d.name}" component`, 'its starting values', c);
  }
  for (const id of state.site.pageOrder) {
    const p = state.pages[id];
    if (p)
      add(`seo/${p.id}`, `the "${p.title}" page (${p.route})`, 'its sharing image', count(p.seo) + (p.seo.socialImage === assetId ? 1 : 0));
  }
  for (const collectionId of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[collectionId];
    const entries = orderedEntries(collection);
    for (const e of entries) {
      const where = `"${e.title || e.id}" in ${collection.settings.name}`;
      add(`featured/${collectionId}/${e.id}`, where, 'its featured image', e.featuredImage === assetId ? 1 : 0);
      add(`sharing/${collectionId}/${e.id}`, where, 'its sharing image', e.seo?.socialImage === assetId ? 1 : 0);
    }
    for (const v of collectionAssetValues(collection, entries)) {
      if (!v.entry)
        add(
          `field/${collectionId}/${v.name}`,
          `the ${collection.settings.name} collection`,
          `the starting value of ${v.field.label}`,
          count(v.value)
        );
      else
        add(
          `entry/${collectionId}/${v.entry.id}/${v.name ?? ''}`,
          `"${v.entry.title || v.entry.id}" in ${collection.settings.name}`,
          v.field?.label ?? 'its text',
          count(v.value)
        );
    }
  }
  add('favicon', 'the site', 'its browser tab icon', state.site.favicon === assetId ? 1 : 0);
  add('social', 'the site', 'its sharing image', state.site.socialImage === assetId ? 1 : 0);
  add('logo', 'the site', 'its publisher logo', state.site.identity?.logo === assetId ? 1 : 0);
  add('shop-samples', 'the site', 'its sample shop', shopSampleImageUses(state).filter((id) => id === assetId).length);
  // Each author's portrait (#4325), retired authors' too.
  for (const a of Object.values(projectAuthors(state)))
    add(`author/${a.id}`, `the author "${a.name || a.id}"`, 'their portrait', a.avatar === assetId ? 1 : 0);
  for (const r of documentRedirects(state, assetId)) add(`redirect/${r.from}`, `the redirect from ${r.from}`, undefined, 1);
  return out;
}

/** A place as one line: `the "Archive 2024" page (/archive/2024/): Gallery (2 times)`. */
export function assetPlaceLabel(p: AssetPlace): string {
  return `${p.where}${p.what ? `: ${p.what}` : ''}${p.count > 1 ? ` (${p.count} times)` : ''}`;
}
