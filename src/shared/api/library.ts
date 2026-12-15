/** Importing images and fonts, component packages and the personal library. Part of `@shared/api`. */
import type { ComponentLineage } from '../component-lineage';
import type { FontCoverage } from '../font-scripts';
import type { ComponentCategory, OwnerRef } from '../types';

/** The most pictures imported by their web address at once (#3283). */
export const MAX_URL_IMAGES = 20;

/** What came of downloading one picture by its address: its file, for importAssets to read, or why there is none. */
export type UrlImage = { url: string; path: string } | { url: string; problem: string };

/** One file in an import review: what it is, and what importing it would add to Assets. */
export interface ImportReviewRow {
  path: string;
  name: string;
  bytes: number;
  /** The SHA-256 of the content a convert, offer or refuse row describes: a file that changes before the author confirms is skipped. */
  fingerprint?: string;
  /**
   * import: added as it is. convert: a picture browsers can't show (HEIC, TIFF), always added as a web-sized copy.
   * offer: a large photo that can be added as a web-sized copy instead. refuse: can't be added here (`reason`).
   */
  action: 'import' | 'convert' | 'offer' | 'refuse';
  /** The file's format ("HEIC", "JPEG", "PNG") and displayed size, when they could be read. */
  format?: string;
  width?: number;
  height?: number;
  /** What a convert or offer produces: its format and displayed size. */
  copy?: { format: 'JPEG' | 'PNG' | 'JPEG or PNG'; width: number; height: number };
  /** offer: the original is too large to add as it is, so only the copy can be. */
  copyOnly?: boolean;
  /** refuse: why, and what to do instead. */
  reason?: string;
}

/**
 * The most files one drop onto Assets brings in (#4640). A larger drop, such as a folder's contents dropped by accident,
 * is refused before any of its files is read, so it never holds up the import queue in main.
 */
export const MAX_DROPPED_FILES = 100;

export interface ImportReview {
  /** Every file chosen, in order; rows say what each one would be. */
  paths: string[];
  rows: ImportReviewRow[];
}

/** What the author confirmed in an import review. */
/** An imported font file, for the editor's samples. */
export interface FontFileData {
  bytes: Uint8Array;
  /** What it covers, from its character map; null when that can't be read. */
  coverage: FontCoverage | null;
}

/** A component saved as a package file (see exportComponent, exportSavedComponent). */
export interface ComponentExportResult {
  ok: boolean;
  path?: string;
  notes?: string[];
  message?: string;
  /** A saved component's export: the library no longer has the copy listed, so Insert lists it again. */
  changed?: boolean;
}

/** A component package imported (see importComponent), with the history entry that undoes it. */
export interface ComponentImportResult {
  ok: boolean;
  definitionId?: string;
  name?: string;
  entryId?: string;
  /** The project's revision once it landed. */
  revision?: number;
  /** What landed differently from the project it came from: a dark colour this site's own style keeps, or a font it uses that this project doesn't have. */
  notes?: string[];
  /** The package updated a component the project had, in place, rather than landing as a new one (#2204). */
  updated?: boolean;
  /** The project already had the package's component, unchanged on either side, and nothing was added (#3468). */
  reused?: boolean;
  message?: string;
}

/** A component in the personal library (#372), kept on this computer for every project (see savedComponents). */
export interface SavedComponent {
  id: string;
  /** The saved copy listed: inserting or removing names it, so a copy saved since is never the one acted on. */
  digest: string;
  name: string;
  description?: string;
  /** How it goes into a page: as one of the page's sections, or as an element inside a layout. */
  role: 'section' | 'element';
  /** Its category and tags, as the project it was saved from had them (#3469). Absent on a card saved without them. */
  category?: ComponentCategory;
  tags?: string[];
  /** Its own kind, as it was saved: a managed design can still bring code components with it (`code`). */
  kind: 'managed' | 'code';
  /** Where it came from, as the project it was saved from knew it (#3460). Absent: nothing known. */
  lineage?: ComponentLineage;
  /**
   * It would bring code components into the project it was listed for (code that project's theme doesn't already
   * have): listed only in Developer mode, and inserted only after the author says the code may come in.
   */
  code: boolean;
  savedAt: string;
  /** The name of the project it was saved from. */
  from?: string;
  /** Its picture's token (see savedComponentThumb), once it has one: a new one with each save. */
  thumb?: string;
  /**
   * The component of the project it was listed for that it was saved from, when that project is the one it came from
   * and still has it: Update in library saves that component over this copy.
   */
  source?: string;
}

/** Site styles saved to the personal style library (#5312; see saveStyleToLibrary). */
export interface SaveStyleResult {
  ok: boolean;
  id?: string;
  name?: string;
  /** A saved style of that name was there, and these replaced it. */
  replaced?: boolean;
  message?: string;
}

/** A saved style renamed in the library (see renameSavedStyle). */
export interface SavedStyleRenameResult {
  ok: boolean;
  name?: string;
  message?: string;
}

/** A saved component renamed in the library (see renameSavedComponent). */
export interface SavedRenameResult {
  ok: boolean;
  name?: string;
  /** The library no longer has the copy listed: Insert lists it again. */
  changed?: boolean;
  message?: string;
}

/** A component saved to the personal library (see saveComponentToLibrary). */
export interface SaveToLibraryResult {
  ok: boolean;
  id?: string;
  name?: string;
  /** It replaced the copy saved from the same component before. */
  replaced?: boolean;
  /** An update of a listed copy the library no longer has (removed, or saved again): nothing was saved. */
  changed?: boolean;
  /** What the saved copy leaves out (links to this site's pages, say). */
  notes?: string[];
  message?: string;
}

/** Where a saved component is inserted: the place Insert worked out for its role (see InsertAt). */
export interface SavedInsertPlace {
  owner: OwnerRef;
  parentId: string | null;
  slot?: string;
  index?: number;
}

/** A saved component inserted (see insertSavedComponent): imported and placed as one change. */
export interface SavedInsertResult extends ComponentImportResult {
  /** The placement made, to select. */
  nodeId?: string;
  /** The saved component is no longer in the library, or was saved again: the list is out of date. */
  gone?: boolean;
}
