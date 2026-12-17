/** A user-selected page brief. Paths are for the verified importer in this opening only.
 * The conversation only ever sees basenames, relative picture names and project asset IDs. */
export interface PageFolder {
  files: Array<{ name: string; text: string }>;
  /** The individual originals for signing a training fixture, only when grouped. Kept out of IPC. */
  sources?: PageFolder['files'];
  pictures: Array<{ name: string; path: string }>;
}

export type PageFolderChoice = PageFolder | { error: string; importer?: 'wordpress' | 'website' };
/** Candidate names only. Import checks the contents before offering a particular route. */
export const isSiteExport = (name: string) => /\.(?:xml|wxr|zip|wpress|daf|sql(?:\.gz)?)$/i.test(name);

export const MAX_CHAT_IMAGES = 4;
export const MAX_PAGE_PICTURES = 64;

/** An ordinary, visible text attachment. Preserve the correspondence even when
 * two files matched one record in Assets, or its display name has changed. */
export function pictureIndex(entries: { name: string; assetId: string }[]) {
  return {
    name: 'Page pictures.json',
    text: JSON.stringify(
      entries.map(({ name, assetId }) => ({ name, assetId })),
      null,
      2
    )
  };
}

/** Reserve space for each asset ID before starting a potentially expensive import. */
export const pictureListEstimate = (pictures: PageFolder['pictures']) =>
  pictures.length ? [pictureIndex(pictures.map(({ name }) => ({ name, assetId: 'a'.repeat(80) })))] : [];
