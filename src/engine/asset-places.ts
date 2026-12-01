import type { ProjectState } from '@shared/types';
import { orderedEntries } from '@shared/collections';
import { collectionAssetValues, isDocumentLink } from './apply';
import { definitionIconTokens, iconTokenPlaces } from './image-uses';
import { allTrees, displayName } from './tree';

/** One place a library file is used, in words an author recognises: where it is, and what there holds it. */
export interface AssetPlace {
  /** The same place gives the same key in any revision of the project. */
  key: string;
  where: string;
  what?: string;
  /**
   * Each use there, by a key of its own that stays the same in any revision (a list's row by its ID): one going while
   * another like it is added elsewhere in the place is still one gone.
   */
  uses: string[];
}

/**
 * Every place a library image, video, recording or document is used, in the order Assets lists them: the site's trees
 * (shared header and footer, pages, collection layouts, component designs), components' starting values, pages'
 * sharing images, collection entries and fields, then the site's own images. A library SVG counts where the engine
 * counts it, as an icon; text that only reads like one does not.
 */
export function assetPlaces(state: ProjectState, assetId: string): AssetPlace[] {
  /** The uses in a value, each by its path, a list's item by its ID when no other item of the list has it. */
  const usesIn = (v: unknown, at: string, out: string[] = []): string[] => {
    if (Array.isArray(v)) {
      const ids = v.map((x) => (x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' ? (x as { id: string }).id : undefined));
      v.forEach((x, i) => usesIn(x, `${at}/${ids[i] !== undefined && ids.indexOf(ids[i]) === ids.lastIndexOf(ids[i]) ? ids[i] : i}`, out));
      return out;
    }
    if (!v || typeof v !== 'object') return out;
    if ((v as { assetId?: unknown }).assetId === assetId || (isDocumentLink(v) && v.target === assetId)) out.push(at);
    for (const [k, x] of Object.entries(v)) usesIn(x, `${at}/${k}`, out);
    return out;
  };
  const out: AssetPlace[] = [];
  const add = (key: string, where: string, what: string | undefined, uses: string[]) => {
    if (uses.length) out.push({ key, where, ...(what ? { what } : {}), uses });
  };
  for (const t of allTrees(state)) {
    const where = t.owner.kind === 'page' ? `the "${t.label}" page (${state.pages[t.owner.id].route})` : t.owner.kind === 'shell' ? `the shared ${t.label.toLowerCase()}` : t.owner.kind === 'component' ? `the "${t.label}" component's design` : `the ${t.label}`;
    for (const n of Object.values(t.tree.nodes)) {
      const key = `${t.owner.kind}/${t.owner.id}/${n.id}`;
      const uses = usesIn(n, key);
      let icons = 0;
      iconTokenPlaces(n, (id) => id === assetId && uses.push(`${key}/icon:${icons++}`), state);
      add(key, where, displayName(state, n), uses);
    }
  }
  for (const d of Object.values(state.components)) {
    const key = `default/${d.id}`;
    const uses = [...usesIn(d.properties, `${key}/properties`), ...usesIn(d.variantAxes, `${key}/variants`)];
    let icons = 0;
    definitionIconTokens(state, d, (id) => id === assetId && uses.push(`${key}/icon:${icons++}`));
    add(key, `the "${d.name}" component`, 'its starting values', uses);
  }
  for (const id of state.site.pageOrder) {
    const p = state.pages[id];
    if (!p) continue;
    const key = `seo/${p.id}`;
    add(key, `the "${p.title}" page (${p.route})`, 'its sharing image', [...usesIn(p.seo, key), ...(p.seo.socialImage === assetId ? [`${key}/socialImage`] : [])]);
  }
  for (const collectionId of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[collectionId];
    const entries = orderedEntries(collection);
    for (const e of entries) {
      const where = `"${e.title || e.id}" in ${collection.settings.name}`;
      if (e.featuredImage === assetId) add(`featured/${collectionId}/${e.id}`, where, 'its featured image', [`featured/${collectionId}/${e.id}`]);
      if (e.seo?.socialImage === assetId) add(`sharing/${collectionId}/${e.id}`, where, 'its sharing image', [`sharing/${collectionId}/${e.id}`]);
    }
    for (const v of collectionAssetValues(collection, entries)) {
      if (!v.entry) {
        const key = `field/${collectionId}/${v.name}`;
        add(key, `the ${collection.settings.name} collection`, `the starting value of ${v.field.label}`, usesIn(v.value, key));
      } else {
        const key = `entry/${collectionId}/${v.entry.id}/${v.name ?? ''}`;
        add(key, `"${v.entry.title || v.entry.id}" in ${collection.settings.name}`, v.field?.label ?? 'its text', usesIn(v.value, key));
      }
    }
  }
  if (state.site.favicon === assetId) add('favicon', 'the site', 'its browser tab icon', ['favicon']);
  if (state.site.socialImage === assetId) add('social', 'the site', 'its sharing image', ['social']);
  if (state.site.identity?.logo === assetId) add('logo', 'the site', 'its publisher logo', ['logo']);
  return out;
}

/** A place as one line: `the "Archive 2024" page (/archive/2024/): Gallery (2 times)`. */
export function assetPlaceLabel(p: AssetPlace): string {
  return `${p.where}${p.what ? `: ${p.what}` : ''}${p.uses.length > 1 ? ` (${p.uses.length} times)` : ''}`;
}
