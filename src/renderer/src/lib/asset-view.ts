/**
 * How the Assets panel lays out the project's images (#4637): Grid (thumbnails with their names), List (a row each, with
 * its size, file size and format) or Compact (smaller thumbnails, pictures only). Kept for this viewer and project, so a
 * project opens in the view it was left in; a convenience, so it may be lost.
 */
import { activeWorkspace, canvasCovered } from './workspace';

export type AssetView = 'grid' | 'list' | 'compact';

export const ASSET_VIEWS: ReadonlyArray<{ value: AssetView; label: string }> = [
  { value: 'grid', label: 'Grid' },
  { value: 'list', label: 'List' },
  { value: 'compact', label: 'Compact' }
];

const isAssetView = (v: unknown): v is AssetView => v === 'grid' || v === 'list' || v === 'compact';

const VIEW_KEY = (projectId: string) => `siteorigin.assets.view.${projectId}`;

/** The view Assets last showed the project's images in; Grid when none was kept. */
export function rememberedAssetView(projectId: string): AssetView {
  if (!projectId) return 'grid';
  try {
    const v = globalThis.localStorage?.getItem(VIEW_KEY(projectId));
    return isAssetView(v) ? v : 'grid';
  } catch {
    return 'grid';
  }
}

/** Keep the view Assets shows the project's images in, for the next time it opens. */
export function rememberAssetView(projectId: string, view: AssetView): void {
  if (!projectId) return;
  try {
    if (view === 'grid') globalThis.localStorage?.removeItem(VIEW_KEY(projectId));
    else globalThis.localStorage?.setItem(VIEW_KEY(projectId), view);
  } catch {
    // Not kept: the project opens in Grid next time.
  }
}

/**
 * The name a List row shows for an image, as a file name: the author's name for it, then its stored file's extension
 * (once, when the name does not already end with it). The two parts are drawn apart, so a long name is cut in the middle
 * and its extension always shows. `ext` is empty for a file without one.
 */
export function listFileName(name: string, file: string): { stem: string; ext: string } {
  const base = file.slice(file.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
  if (!ext) return { stem: name, ext: '' };
  const stem = name.toLowerCase().endsWith(ext) && name.length > ext.length ? name.slice(0, -ext.length) : name;
  return { stem, ext };
}

/**
 * A List row's name split for middle truncation: the head, which is cut short with an ellipsis where the row has no room,
 * and the tail, kept whole: the extension and a few characters before it, so two names alike but for their endings
 * ("photo 01", "photo 02") still differ where they are cut.
 */
export function middleParts(stem: string, ext: string, keep = 6): { head: string; tail: string } {
  // By character, so a pair of code units (an emoji) is never split between the two.
  const chars = Array.from(stem);
  if (chars.length <= keep) return { head: '', tail: stem + ext };
  return { head: chars.slice(0, -keep).join(''), tail: chars.slice(-keep).join('') + ext };
}

/**
 * Whether the Assets panel is widened over the canvas now (#4637): asked for in this opening, with the Assets tab open.
 * The canvas under it is out of sight, so the editor treats it as covered (no key changes what is selected there).
 */
export const assetsExpandedShown = (s: {
  assetsExpanded: string | null;
  leftTab: string | null;
  snapshot: { workspaceKey: string } | null;
}): boolean => !!s.assetsExpanded && s.leftTab === 'assets' && s.assetsExpanded === s.snapshot?.workspaceKey;

/**
 * Whether the page's canvas is out of sight (#5228): a workspace covers it (the SEO view, Site settings, the post writer)
 * or Assets is widened over it. Its own controls (width, zoom, Edit and Preview, comment pins), the path to what is
 * selected on it and the dock that inspects it go while it is, and come back with it.
 */
export const pageCanvasCovered = (
  s: Parameters<typeof activeWorkspace>[0] & Parameters<typeof assetsExpandedShown>[0]
): boolean => canvasCovered(activeWorkspace(s)) || assetsExpandedShown(s);

/** What runs as the panel is put back in the sidebar from outside it (Escape): the Assets panel keeps its picture in view. */
const collapsing = new Set<() => void>();
export function beforeAssetsCollapse(run: () => void): () => void {
  collapsing.add(run);
  return () => void collapsing.delete(run);
}
/** Ask the Assets panel to keep the picture in view, before the editor puts it back in the sidebar. */
export const assetsCollapsing = (): void => collapsing.forEach((run) => run());
