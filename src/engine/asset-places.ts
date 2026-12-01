import type { ProjectState } from "@shared/types";
import { orderedEntries } from "@shared/collections";
import { collectionAssetValues, isDocumentLink } from "./apply";
import { allTrees, displayName } from "./tree";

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
 * sharing images, collection entries and fields, then the site's own images.
 */
export function assetPlaces(
  state: ProjectState,
  assetId: string,
): AssetPlace[] {
  const token = `asset:${assetId}`;
  const count = (v: unknown): number => {
    if (v === token) return 1;
    if (Array.isArray(v)) return v.reduce<number>((n, x) => n + count(x), 0);
    if (!v || typeof v !== "object") return 0;
    let n =
      (v as { assetId?: unknown }).assetId === assetId ||
      (isDocumentLink(v) && v.target === assetId)
        ? 1
        : 0;
    for (const x of Object.values(v)) n += count(x);
    return n;
  };
  const out: AssetPlace[] = [];
  for (const t of allTrees(state)) {
    const where =
      t.owner.kind === "page"
        ? `the "${t.label}" page (${state.pages[t.owner.id].route})`
        : t.owner.kind === "shell"
          ? `the shared ${t.label.toLowerCase()}`
          : t.owner.kind === "component"
            ? `the "${t.label}" component's design`
            : `the ${t.label}`;
    for (const n of Object.values(t.tree.nodes)) {
      const c = count(n);
      if (c)
        out.push({
          key: `${t.owner.kind}/${t.owner.id}/${n.id}`,
          where,
          what: displayName(state, n),
          count: c,
        });
    }
  }
  for (const d of Object.values(state.components)) {
    const c = count(d.properties) + count(d.variantAxes);
    if (c)
      out.push({
        key: `default/${d.id}`,
        where: `the "${d.name}" component`,
        what: "its starting values",
        count: c,
      });
  }
  for (const id of state.site.pageOrder) {
    const p = state.pages[id];
    const c = p ? count(p.seo) + (p.seo.socialImage === assetId ? 1 : 0) : 0;
    if (c)
      out.push({
        key: `seo/${p.id}`,
        where: `the "${p.title}" page (${p.route})`,
        what: "its sharing image",
        count: c,
      });
  }
  for (const collectionId of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[collectionId];
    const entries = orderedEntries(collection);
    for (const e of entries) {
      const where = `"${e.title || e.id}" in ${collection.settings.name}`;
      if (e.featuredImage === assetId)
        out.push({
          key: `featured/${collectionId}/${e.id}`,
          where,
          what: "its featured image",
          count: 1,
        });
      if (e.seo?.socialImage === assetId)
        out.push({
          key: `sharing/${collectionId}/${e.id}`,
          where,
          what: "its sharing image",
          count: 1,
        });
    }
    for (const v of collectionAssetValues(collection, entries)) {
      const c = count(v.value);
      if (!c) continue;
      if (!v.entry)
        out.push({
          key: `field/${collectionId}/${v.name}`,
          where: `the ${collection.settings.name} collection`,
          what: `the starting value of ${v.field.label}`,
          count: c,
        });
      else
        out.push({
          key: `entry/${collectionId}/${v.entry.id}/${v.name ?? ""}`,
          where: `"${v.entry.title || v.entry.id}" in ${collection.settings.name}`,
          what: v.field?.label ?? "its text",
          count: c,
        });
    }
  }
  if (state.site.favicon === assetId)
    out.push({
      key: "favicon",
      where: "the site",
      what: "its browser tab icon",
      count: 1,
    });
  if (state.site.socialImage === assetId)
    out.push({
      key: "social",
      where: "the site",
      what: "its sharing image",
      count: 1,
    });
  if (state.site.identity?.logo === assetId)
    out.push({
      key: "logo",
      where: "the site",
      what: "its publisher logo",
      count: 1,
    });
  return out;
}

/** A place as one line: `the "Archive 2024" page (/archive/2024/): Gallery (2 times)`. */
export function assetPlaceLabel(p: AssetPlace): string {
  return `${p.where}${p.what ? `: ${p.what}` : ""}${p.count > 1 ? ` (${p.count} times)` : ""}`;
}
