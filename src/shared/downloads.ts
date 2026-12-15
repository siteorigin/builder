/** App settings › Downloads. The main process resolves these names to files, never a path or URL from the editor. */
export type AppDownload = { kind: 'tools' } | { kind: 'previews'; digest: string } | { kind: 'font'; id: string };

export const downloadKey = (item: AppDownload) =>
  item.kind === 'tools' ? 'tools' : item.kind === 'font' ? `font:${item.id}` : `previews:${item.digest}`;

export type DownloadProgress = { item: AppDownload; done: number; total: number };
export type DownloadResult = { ok: true } | { ok: false; message: string; canceled?: true };

/**
 * An installed release's extra catalogue pictures, for each release the catalogue offers some of or that has some saved.
 * Only the ones explicitly saved count as saved, never the gallery's temporary cache.
 */
export interface SavedPreviews {
  digest: string;
  /** What is saved of them, and still reads back. */
  bytes: number;
  /** Someone saved them, all still there or not. */
  saved: boolean;
  /** All the pictures offered for this release now are saved. */
  complete: boolean;
  /** What all those offered now take: 0 for none, null when the list of them (#5877) couldn't be read. */
  total: number | null;
}

export interface SavedFont {
  id: string;
  family: string;
  category: string;
  subsets: string[];
  bytes: number;
  damaged?: true;
}
