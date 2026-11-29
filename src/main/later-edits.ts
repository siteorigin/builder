import { publishedState } from '@generator/index';
import { resolveRedirects } from '@shared/redirects';
import type { AssetRecord, ProjectState, PublishedDoc } from '@shared/types';

/**
 * What a website is built from, as visitors get it, with the export's record of published addresses taken as `record`:
 * the published pages and entries, the shell, components, tokens, theme and the library files they use. Left out is
 * what visitors never get (the private brief, the manifest, a source's settings, which reach the website only as the
 * entries they sync) and what the app keeps for itself: the record an export writes once it is delivered, and the
 * copies made of an image after it was added, which follow its file and content.
 */
function websiteInputs(state: ProjectState, record: PublishedDoc | undefined, library: ReadonlySet<string>) {
  const withRecord = { ...state, published: record };
  const live = publishedState(withRecord);
  const { manifest: _manifest, brief: _brief, sources: _sources, published: _published, assets, site, ...rest } = live;
  void [_manifest, _brief, _sources, _published];
  // Each old address by where it leads in the end, whichever way the site keeps it: publishedState works redirects out
  // only once the site has a draft, so a first draft made meanwhile would otherwise change how the same ones read.
  const entries = new Set(Object.values(live.collections ?? {}).flatMap((c) => Object.keys(c?.entries ?? {})));
  const redirects = resolveRedirects(withRecord, 'website').live.flatMap((r) =>
    r.page ? (Object.hasOwn(live.pages, r.page.id) ? [[r.from, r.to, r.page.id]] : []) : r.entry ? (entries.has(r.entry.entry.id) ? [[r.from, r.to, r.entry.entry.id]] : []) : [[r.from, r.to]]
  );
  const { redirects: _redirects, ...ownSite } = site;
  void _redirects;
  // An image or a document added to the library reaches the website only once something links to or shows it, which is
  // an edit of its own; one removed is taken off what showed it. So only those both projects hold are compared. Every
  // font the library holds is offered by the website's styles (shared/fonts), so a font added or removed counts.
  const files: Record<string, Omit<AssetRecord, 'variants' | 'copiesPending'>> = {};
  for (const [id, asset] of Object.entries(assets.assets)) {
    if (asset.kind !== 'font' && !library.has(id)) continue;
    const { variants: _variants, copiesPending: _pending, ...own } = asset;
    void [_variants, _pending];
    files[id] = own;
  }
  return { ...rest, site: ownSite, redirects, assets: { ...assets, assets: files } };
}

/**
 * Whether two plain values hold the same content: objects compared key by key whatever order their keys are in (a
 * document read back from disk, or put back by Undo, may list them in another), with a key holding `undefined` the same
 * as a missing one; arrays item by item, in order.
 */
function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameContent(v, b[i]));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined);
  const kx = keys(x);
  return kx.length === keys(y).length && kx.every((k) => Object.hasOwn(y, k) && sameContent(x[k], y[k]));
}

/**
 * Whether the open project (`now`) has website content the export of `snapshot` left out: a change committed after the
 * snapshot was taken, by the author or a collaborator, to anything a visitor of the website gets (#1892). A draft edited
 * meanwhile, the export's own bookkeeping and the copies made of an image are not. Files changed with no document
 * changing (a picture replaced in the folder outside the app) are not seen here.
 */
export function laterWebsiteEdits(snapshot: ProjectState, now: ProjectState): boolean {
  if (snapshot === now) return false;
  const library = new Set(Object.keys(snapshot.assets.assets).filter((id) => Object.hasOwn(now.assets.assets, id)));
  return !sameContent(websiteInputs(snapshot, snapshot.published, library), websiteInputs(now, snapshot.published, library));
}
