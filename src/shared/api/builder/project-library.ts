/** Part of BuilderApi's `project` namespace: assets, the personal library, content import and fonts. Part of `@shared/api`. */
import type { FamilyTypography } from '../../font-features';
import type { StockQuery, StockSearchResult } from '../../stock-photos';
import type { SavedStyle } from '../../style-preset';
import type { AssetRecord } from '../../types';
import type {
  CollectionCsvResult,
  ContentImportResult,
  ContentImportSource,
  ContentImportTarget,
  ImportAssetsResult,
  ImportChoices,
  RecordImportRequest,
  RecordImportResult
} from '../content-import';
import type {
  ComponentExportResult,
  ComponentImportResult,
  FontFileData,
  ImportReview,
  SaveStyleResult,
  SaveToLibraryResult,
  SavedComponent,
  SavedInsertPlace,
  SavedInsertResult,
  SavedRenameResult,
  SavedStyleRenameResult,
  UrlImage
} from '../library';
import type { FontsourceListing, LibraryFontRef } from '../outside';
import type {
  PostImportChoices,
  PostImportComparison,
  PostImportExisting,
  PostImportIntoHome,
  PostImportKeepResult,
  PostImportResult,
  PostImportReviewResult
} from '../post-import';

/** `window.builder.project`: assets, the personal library, content import and fonts. */
export type BuilderProjectLibraryApi = {
  /**
   * Choose files to import (the file chooser, unless `paths` are given) and say what importing each would produce,
   * without writing anything. Null when the chooser was closed or no project is open.
   */
  /** `single`: the chooser takes one file (an image answering the AI's question, #1968). */
  reviewImport(paths?: string[], only?: AssetRecord['kind'], single?: boolean): Promise<ImportReview | null>;
  /**
   * Import files (the file chooser, unless `paths` are given). `choices` carries what the author confirmed in a
   * review: which photos become web-sized copies, and the opening the review was made in. `note` says what was
   * done differently from what was asked (a copy that would be no smaller), without anything having failed.
   */
  importAssets(paths?: string[], only?: AssetRecord['kind'], choices?: ImportChoices): Promise<ImportAssetsResult>;
  /**
   * Write images pasted with no file of their own (a screenshot on the clipboard) where importAssets can read them
   * (#1410): PNG, JPEG, GIF, WebP or AVIF, at most four for a message (`into` 'chat', the default) and MAX_URL_IMAGES
   * pasted straight into Assets (#4641). Release the batch once the import is done with its paths.
   */
  stagePastedImages(
    files: Array<{ type: string; bytes: Uint8Array }>,
    into?: 'chat' | 'assets'
  ): Promise<{ ok: true; batch: string; paths: string[] } | { ok: false; message: string }>;
  /** Remove what stagePastedImages or downloadImages wrote for one batch, calling off a download under way. */
  releasePastedImages(batch: string): Promise<void>;
  /**
   * Download the pictures at public web addresses where importAssets can read them (#3283), at most MAX_URL_IMAGES:
   * for each, in order, its file or why there is none. `batch` is a name of the caller's own for them, released
   * (releasePastedImages) once the import is done with the files. Null when too many batches are still being added.
   */
  downloadImages(batch: string, urls: string[]): Promise<UrlImage[] | null>;
  /**
   * One page of royalty-free photos on Openverse for a search (#5205), with their credits and licences, or why there
   * are none (`offline` when Openverse couldn't be reached at all). A later search, or cancelStockPhotos, calls one
   * still under way off.
   */
  searchStockPhotos(query: StockQuery): Promise<StockSearchResult>;
  /** A photo the last searches found, as a small picture to show (a data URL), or null when it couldn't be had. */
  stockPhotoThumbnail(id: string): Promise<string | null>;
  /** Call off every stock photo search and thumbnail under way: the search was closed. */
  cancelStockPhotos(): Promise<void>;
  /**
   * Download a photo the last searches found where importAssets can read it, as downloadImages does: its file, which
   * the import adds with its credit and suggested alt text, or why there is none. Null when too many batches are
   * still being added.
   */
  downloadStockPhoto(batch: string, id: string): Promise<UrlImage | null>;
  /**
   * Save a project component as a package file another project can import, where the author chooses. `notes` says
   * what the package leaves out. Neither `ok` nor a message: the chooser was closed.
   */
  exportComponent(definitionId: string): Promise<ComponentExportResult>;
  /** Import a component package the author chooses, as one change: the component, what it needs, its styles and images. */
  importComponent(): Promise<ComponentImportResult>;
  /**
   * The personal component library (#372), for the project open as `opening`: whether each would bring code into it
   * is worked out for that project. Empty when that project is no longer open.
   */
  savedComponents(opening: string): Promise<SavedComponent[]>;
  /**
   * Save a project component of the project open as `opening` to the personal library, replacing its earlier copy.
   * With `replaces` (Update in library), only while the library still has that copy (`changed` otherwise).
   */
  saveComponentToLibrary(definitionId: string, opening: string, replaces?: string): Promise<SaveToLibraryResult>;
  /** Take the saved copy `digest` of a component out of the personal library: `changed` when it was saved again since. */
  removeSavedComponent(id: string, digest: string): Promise<'removed' | 'changed' | 'gone'>;
  /**
   * Put back the saved copy `digest` removed since the app started, as it was: `changed` when the library has the
   * component again, saved since, and `gone` when that copy can no longer be put back.
   */
  restoreSavedComponent(id: string, digest: string): Promise<'restored' | 'changed' | 'gone'>;
  /** A saved component's picture `thumb` (see SavedComponent), as a data URL, or null when there is none. */
  savedComponentThumb(id: string, thumb: string): Promise<string | null>;
  /** Rename the saved copy `digest` of a component in the personal library: `changed` when the library has another now. */
  renameSavedComponent(id: string, digest: string, name: string): Promise<SavedRenameResult>;
  /** Save the saved copy `digest` as a package file where the author chooses. Neither `ok` nor a message: the chooser was closed. */
  exportSavedComponent(id: string, digest: string): Promise<ComponentExportResult>;
  /**
   * Insert a saved component into the project open as `opening`, still at `revision`, at `place`, going in as its
   * role: its package is imported and placed as one change, after the author says any code it brings may come in.
   */
  insertSavedComponent(id: string, digest: string, place: SavedInsertPlace, opening: string, revision: number): Promise<SavedInsertResult>;
  /** The personal style library (#5312): Site styles saved on this computer for every project, by name. */
  savedStyles(): Promise<SavedStyle[]>;
  /**
   * Save the Site styles of the project open as `opening` to the personal style library as `name`, replacing a saved
   * style of the same name.
   */
  saveStyleToLibrary(name: string, opening: string): Promise<SaveStyleResult>;
  /**
   * Add the colors of the project open as `opening` to the personal style library as a color scheme called `name`
   * (#5601), shown among its theme's style variations. A name the library already has, or a project no longer at
   * `revision` (the colors shown), is refused.
   */
  saveColorSchemeToLibrary(name: string, opening: string, revision: number): Promise<SaveStyleResult>;
  /** Give color scheme `id` the colors the project open as `opening` has at `revision`, keeping its ID and name. */
  updateSavedColorScheme(id: string, opening: string, revision: number): Promise<SaveStyleResult>;
  /** Rename a saved style. A name another saved style has is refused. */
  renameSavedStyle(id: string, name: string): Promise<SavedStyleRenameResult>;
  /** Take a saved style out of the personal style library. */
  removeSavedStyle(id: string): Promise<'removed' | 'gone'>;
  /**
   * Import (#3695): read the file or folder at `source` (dropped, or chosen in the chooser for one) for the project
   * open as `opening`, telling what it is from what it holds, writing nothing. A WordPress export or a folder of
   * Markdown posts is reviewed for import into `target`; a spreadsheet or JSON file of records is read as a table for
   * the collection to map; anything else says what it looks like. A web page's address (`source.url`, only for the
   * site's pages) is fetched and reviewed as one new draft page, its pictures downloaded for the review (#5395). A review of posts holds until it is imported,
   * cancelled, or another takes its place. With `requestId`, the read of posts sends its progress as
   * `posts:readProgress` events carrying it, and stopPostRead(requestId) cancels it (#3691).
   */
  reviewContentImport(
    opening: string,
    target: ContentImportTarget,
    source: ContentImportSource,
    requestId?: string
  ): Promise<ContentImportResult>;
  /**
   * Review site `siteId` of the WordPress network backup or dump (#4438) Import offered as choice `choiceId` (#3710),
   * as a backup of that site alone would be reviewed, for the same place Import was opened for: its posts' review takes
   * the choice's place once it is ready. A site that can't be read says why, and the choice stays, for another. With `requestId`,
   * the read's progress comes as `posts:readProgress` events carrying it, and stopPostRead(requestId) cancels it.
   */
  chooseImportSite(opening: string, choiceId: string, siteId: string, requestId?: string): Promise<ContentImportResult>;
  /**
   * Read the backup reviewContentImport asked a password for (`id`, #3709) with `password`, as it would have been read,
   * for the same project and destination. A wrong one asks again (`password.wrong`), for the same backup. The password
   * is held, in memory alone, for the review this makes, and forgotten when the review closes. `requestId` names the
   * read's progress, as reviewContentImport's does.
   */
  unlockBackup(opening: string, id: string, password: string, requestId?: string): Promise<ContentImportResult>;
  /** Let go of backup `id` that asked for a password (#3709): it can't be unlocked after. */
  forgetBackupPassword(id: string): Promise<void>;
  /**
   * Read review `id`'s WordPress export again, bringing post types `postTypes` (#2132), into the same collection: a new
   * review takes its place once it is ready. Refused, with review `id` still the one to import, when it can't be read.
   * With `download`, the pictures review `id` offered to download for that way of importing the posts already here
   * are downloaded from the old site first (#2131): the only way an import asks the web for anything. The read's
   * progress comes as `posts:readProgress` events carrying `id`, and cancelPostImport(id) stops it (#3691).
   * `customFields` are the custom fields to bring by meta key (#3879), among those review `id` offers; left out,
   * those it brings.
   */
  refreshPostImport(
    id: string,
    opening: string,
    postTypes: string[],
    download?: PostImportExisting,
    intoHome?: PostImportIntoHome,
    replaceStarter?: string[],
    customFields?: string[],
    choices?: PostImportChoices
  ): Promise<PostImportReviewResult>;
  /**
   * Import the posts of review `id`, as one change, while the project is still as it was reviewed. `choices.menus`
   * puts the old site's menus in the header and footer (#3706); its other choices are the review's own.
   */
  commitPostImport(
    id: string,
    opening: string,
    addToNavigation: boolean,
    existing?: PostImportExisting,
    choices?: PostImportChoices
  ): Promise<PostImportResult>;
  /**
   * What review `id` brings when the posts already here are updated but those of `keepPosts` (#5708), as its `update`
   * says it for updating them all: the counts, what stops it, and the menus as it leaves them. Nothing changes.
   */
  reviewPostImportKeep(id: string, opening: string, keepPosts: string[], keepPages?: string[]): Promise<PostImportKeepResult>;
  /**
   * Post `key` of review `id`, already here, beside the source's version of it in full (#5708), as updating it writes
   * it with the posts `keepPosts` kept as they are: the review itself carries only the first pages of a long one. Null
   * once the review is gone or the project has changed.
   */
  comparePostImport(id: string, opening: string, key: string, keepPosts: string[]): Promise<PostImportComparison | null>;
  /**
   * Page `pageId` of review `id`, already here, beside the source's version of it in full (#6213), as updating it
   * writes it with the posts `keepPosts` kept as they are. Null once the review is gone or the project has changed.
   */
  comparePageImport(id: string, opening: string, pageId: string, keepPosts: string[]): Promise<PostImportComparison | null>;
  /**
   * Forget review `id`, or a network backup's choice of site by its id (#3710): nothing of it is imported, and a read
   * of it in progress is stopped.
   */
  cancelPostImport(id: string): Promise<void>;
  /**
   * Cancel read `requestId` asked for with reviewContentImport (#3691): its reader is ended, and the review answers
   * `{ ok: false }` with nothing to say. A read already over, or another's, is left alone.
   */
  stopPostRead(requestId: string): Promise<void>;
  /** Save collection `collectionId` as a spreadsheet (.csv) outside the project, chosen in a save dialog. */
  exportCollectionCsv(opening: string, collectionId: string): Promise<CollectionCsvResult>;
  /**
   * Import records whose pictures are given by their web addresses into a collection (#5394), as the review planned
   * them: the pictures downloaded into the library, then everything landed as one change the author undoes in one step.
   * Nothing changes when a picture can't be downloaded, which `problems` names by record and column.
   */
  importRecords(request: RecordImportRequest): Promise<RecordImportResult>;
  /** Call off import `requestId` (importRecords) while its pictures download: nothing of it lands. */
  cancelRecordImport(requestId: string): Promise<void>;
  /**
   * An imported font file's bytes and the alphabets it covers, for samples drawn in the file itself. Null once the
   * project (`opening`, its workspace key) has closed, or when the file can't be read.
   */
  fontFile(assetId: string, opening: string): Promise<FontFileData | null>;
  /**
   * One face of a font of the open project's theme, by its CSS family, for Site styles to draw it in itself (#4528):
   * its upright file for basic Latin, drawing the normal weight where it can. Null when the project has moved on
   * (`opening`), the theme has no such font, or its file can't be read.
   * `on` names the theme release the editor shows, whose file is read.
   */
  themeFontFace(
    family: string,
    opening: string,
    on: { site: { themeId: string }; themeLock?: { theme?: { id: string; version: string; digest?: string } } }
  ): Promise<{ bytes: Uint8Array; weight: string } | null>;
  /**
   * What a font family's files offer (#4527): each face's OpenType features and variable axes, the project's own
   * files and the theme's. Null when the family has no files the site loads (a system font), or the project in
   * `opening` has closed.
   */
  fontTypography(family: string, opening: string): Promise<FamilyTypography | null>;
  /**
   * Add a family from the font library (#1916) to the project in `opening`: one the app ships, or a variable family
   * from Fontsource, downloaded. All its files land together, as the project's own fonts, or none do. Answers with
   * the family the project now has and the font stack that uses it.
   */
  addLibraryFont(
    ref: LibraryFontRef,
    opening: string
  ): Promise<{ ok: boolean; family?: string; stack?: string; assetIds?: string[]; message?: string; note?: string }>;
  /** A file of a font library family to draw its preview with, and the words to draw. */
  fontLibraryPreview(
    ref: LibraryFontRef,
    /** The author's own words, whose characters' files come too. */ text?: string
  ): Promise<
    | {
        ok: true;
        /** The files to draw it with, each for its own characters. */ files: Array<{
          file: string;
          bytes: Uint8Array;
          unicodeRange?: string;
          /** "300 700" for a variable file. */ weight: string;
        }>;
        sample: string;
        /** The family's weights ("100 900"), each of them when its files are one weight each, whether it has italics, and its licence. */ facts: {
          weights: string;
          steps?: number[];
          italic: boolean;
          license: string;
        };
        /** The characters of `text` the family has no file for. */ missing: string;
        /** Whether a file it needed could not be fetched. */ partial: boolean;
      }
    | { ok: false; message: string }
  >;
  /** Fontsource's variable families the font library can add, for its search. */
  fontsourceFamilies(): Promise<{ ok: true; families: FontsourceListing[] } | { ok: false; message: string }>;
};
