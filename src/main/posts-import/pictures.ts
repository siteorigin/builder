/**
 * Where an import's pictures come from (#3692): the folder the chosen file is in today, a member of a backup archive
 * later. The import reader looks each picture up there (PictureLookup, in its own process), and the review records
 * where each was found (SourceMedia.path, .stamp) and where the pictures are (ParsedSource.pictures). When the author
 * clicks Import, that record is opened again (openPictures), each picture read from it only when it is the very file
 * the review found, and closed once the import has read them. A review holds nothing open, so letting go of one leaves
 * nothing of its pictures to clean up beyond the downloads it asked for (download.ts).
 */
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { containedFile, oversizeFile, readContained } from './files';
import type { PictureOrigin } from './source';

/** How the review speaks of where pictures were looked for. */
export interface PictureWording {
  /** Where a picture is looked for: "the chosen folder", "the backup". */
  place: string;
  /** How to bring in a picture that is not there and whose old address no download may reach. */
  restore: string;
}

/** A folder's wording: the export or the Markdown posts are in it, and pictures can be copied beside them. */
export const FOLDER_WORDING: PictureWording = {
  place: 'the chosen folder',
  restore: 'copy it beside the export at the path its address names (a WordPress site’s uploads folder can go there whole), or add it in Assets'
};

/** Where the import reader looks for pictures, while it reads the posts that show them. */
export interface PictureLookup extends PictureWording {
  /** The record of where the pictures are, kept with the review. */
  origin: PictureOrigin;
  /**
   * The file at `segments` from the pictures' root, when it is one the import may read (no larger than `maxBytes`):
   * where it is (its last segment its name) and what it was when found, for the import to read only that very file.
   */
  find(segments: string[], maxBytes: number): Promise<{ path: string; stamp?: string } | null>;
  /** The size of the file at `segments` when it is there but larger than `maxBytes` (what `find` refuses for its size), else null (#3651). */
  oversize?(segments: string[], maxBytes: number): Promise<number | null>;
}

/** Pictures looked for under folder `root` (whose real path is `realRoot`), never outside it or through a link. */
export function folderLookup(root: string, realRoot: string): PictureLookup {
  return {
    ...FOLDER_WORDING,
    origin: { kind: 'folder', place: FOLDER_WORDING.place, root, realRoot },
    find: (segments, maxBytes) => containedFile(realRoot, root, segments, maxBytes),
    oversize: (segments, maxBytes) => oversizeFile(realRoot, root, segments, maxBytes)
  };
}

/** A picture's bytes as the import reads them, and its file's name as the source spells it. */
export interface PictureBytes {
  bytes: Buffer;
  name: string;
}

/** The import's pictures, opened again when the author clicks Import. */
export interface PictureReader {
  /**
   * The picture at `path` (SourceMedia.path), refused with a reason the author can read unless it is the one the
   * review found (`stamp`), or when it holds more than `maxBytes`.
   */
  read(path: string, stamp: string | undefined, maxBytes: number): Promise<PictureBytes>;
  /** Let go of whatever opening it held. */
  close(): Promise<void>;
}

/** The files of folder `realRoot` (a real path), each read only when it is a regular file inside it. */
export function folderReader(realRoot: string): PictureReader {
  return {
    async read(path, stamp, maxBytes) {
      const bytes = await readContained(realRoot, path, maxBytes, stamp);
      // As the disk spells it: a post can name loaf.jpg and find Loaf.JPG where names ignore case.
      return { bytes, name: basename(await fs.realpath(path).catch(() => path)) };
    },
    close: async () => undefined
  };
}

/** Open the pictures `origin` records, for an import to read. */
export async function openPictures(origin: PictureOrigin): Promise<PictureReader> {
  switch (origin.kind) {
    case 'folder':
      return folderReader(origin.realRoot);
  }
}
