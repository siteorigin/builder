/**
 * The editor's requests for what comes into a project: pictures, posts, pages, records, fonts and synced sources.
 */
import { isAbsolute } from 'node:path';
import type { PostImportChoices, RecordImportRequest, SourceSettingsDraft } from '@shared/api';
import { oldTypeBase, POST_IMPORT_SETTING_KEYS, MAX_IMPORT_URL } from '@shared/api';
import type { LibraryFontRef } from '@catalogue/font-library';
import type { OnTheme } from '@catalogue/index';
import { parseImageEdit } from '@shared/image-edit';
import { isConvertMime } from '@shared/picture-formats';
import { menuChoiceOf } from '../../posts-import/menu-choice';
import { draftRequestOf } from '../../sources/draft-editing';
import { downloadUrlImages } from '../../url-images';
import { importChoices } from '../../import-choices';
import { controller, stockPhotos, pastedImages } from '../services';
import { handle } from './handle';

/**
 * A posts review's choices of the old site's settings (#3705): only the settings an import can bring, each once; and
 * the menus it puts in the header and footer (menuChoiceOf). The custom
 * fields changed to the kind the export says (#6144), and those read as links to the posts they name (#6146), are meta
 * keys, each once: any that isn't one is left out.
 * Whether the starter's sample content goes with the import (#6130) is a flag.
 */
function postImportChoices(v: unknown): PostImportChoices {
  if (!v || typeof v !== 'object') return {};
  const {
    settings,
    content,
    menus,
    brandTokens,
    translations,
    editions,
    keepPosts,
    keepPages,
    postsPage,
    convertFields,
    linkFields,
    typeBases,
    archiveFolders,
    removeStarterContent,
    redirections,
    into,
    shownFields
  } = v as {
    settings?: unknown;
    content?: unknown;
    menus?: unknown;
    brandTokens?: unknown;
    translations?: unknown;
    editions?: unknown;
    keepPosts?: unknown;
    keepPages?: unknown;
    postsPage?: unknown;
    convertFields?: unknown;
    linkFields?: unknown;
    typeBases?: unknown;
    archiveFolders?: unknown;
    removeStarterContent?: unknown;
    redirections?: unknown;
    into?: unknown;
    shownFields?: unknown;
  };
  const menuChoice = menuChoiceOf(menus);
  // Custom post types' bases (#6154), each a post type's key and a path from the old site's address, all of them well
  // formed or none taken (an empty map un-confirms every one): the controller takes those the review offered.
  const written = typeBases && typeof typeBases === 'object' && !Array.isArray(typeBases) ? Object.entries(typeBases) : null;
  const read =
    written && written.length <= 100
      ? written.map(
          ([type, base]) => [type, typeof base === 'string' && /^[a-z0-9_-]{1,20}$/.test(type) ? oldTypeBase(base) : null] as const
        )
      : [];
  const kept = read.flatMap(([type, base]) => (base ? [[type, base] as const] : []));
  const bases = written && kept.length === written.length ? Object.fromEntries(kept) : undefined;
  // The folders the site's own taxonomies served their archives from (#6198), each by a taxonomy's key as written, so the
  // review can say why one can't be it: all of them, or none taken. One too long to be a folder is kept as far as it can
  // be refused. The controller takes those the review offered.
  const said =
    archiveFolders && typeof archiveFolders === 'object' && !Array.isArray(archiveFolders) ? Object.entries(archiveFolders) : null;
  const folders =
    said && said.length <= 1000 && said.every(([key, folder]) => /^[a-z0-9_-]{1,32}$/.test(key) && typeof folder === 'string')
      ? Object.fromEntries(said.map(([key, folder]) => [key, (folder as string).slice(0, 1000)]))
      : undefined;
  /** Custom fields by meta key, each once: the controller takes those the review offered. */
  const metaKeys = (keys: unknown[]) =>
    [...new Set(keys.filter((k): k is string => typeof k === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k)))].slice(0, 1000);
  return {
    ...(Array.isArray(settings) ? { settings: POST_IMPORT_SETTING_KEYS.filter((k) => settings.includes(k)) } : {}),
    ...(typeof content === 'boolean' ? { content } : {}),
    ...(typeof brandTokens === 'boolean' ? { brandTokens } : {}),
    ...(typeof removeStarterContent === 'boolean' ? { removeStarterContent } : {}),
    ...(typeof translations === 'boolean' ? { translations } : {}),
    ...(typeof editions === 'boolean' ? { editions } : {}),
    // A WordPress page's ID (#6127), which the controller takes only when the review offered it, or null for none.
    // One too long to be an ID is kept as far as it can be refused, never left out (which keeps the one named before).
    ...(postsPage === null ? { postsPage } : typeof postsPage === 'string' ? { postsPage: postsPage.slice(0, 40) } : {}),
    ...(bases ? { typeBases: bases } : {}),
    ...(folders ? { archiveFolders: folders } : {}),
    ...(menuChoice ? { menus: menuChoice } : {}),
    ...(Array.isArray(keepPosts) ? { keepPosts: keptPosts(keepPosts) } : {}),
    ...(Array.isArray(keepPages) ? { keepPages: keptPosts(keepPages) } : {}),
    ...(Array.isArray(convertFields) ? { convertFields: metaKeys(convertFields) } : {}),
    // The fields whose values are read as links to the posts they name (#6146).
    ...(Array.isArray(linkFields) ? { linkFields: metaKeys(linkFields) } : {}),
    // The old site's Redirection rules the author confirmed (#6157), which the controller takes only as the review offered them.
    ...(Array.isArray(redirections) ? { redirections: keptPosts(redirections) } : {}),
    // A custom post type going into a collection made for it, or null for the review's own (#6142), which the controller
    // takes only when the review offered it: one too long to be a type is kept as far as it can be refused.
    ...(into === null ? { into } : typeof into === 'string' ? { into: into.slice(0, 40) } : {}),
    // And the fields its pages show (#6142).
    ...(Array.isArray(shownFields) ? { shownFields: metaKeys(shownFields) } : {})
  };
}

/**
 * The posts already here an import keeps as they are (#5708), by their entries' IDs, or the pages (#6213) or the old site's
 * Redirection rules (#6157) by theirs: each once, and no more than a review holds.
 */
function keptPosts(v: unknown[]): string[] {
  return [...new Set(v.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200))].slice(0, 100_000);
}

export function registerAssetRequests() {
  const kindOf = (only: unknown) =>
    only === 'image' || only === 'font' || only === 'document' || only === 'video' || only === 'audio' ? only : undefined;
  const pathList = (paths: unknown) => (Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : undefined);
  handle('project:reviewImport', (paths?: unknown, only?: unknown, single?: unknown) =>
    controller.reviewImport(pathList(paths), kindOf(only), single === true)
  );
  handle('project:importAssets', (paths?: unknown, only?: unknown, choices?: unknown) => {
    const files = pathList(paths);
    // A pasted picture being imported stays on disk until the importer has read it, whatever happens to the editor.
    // A photo from the stock photo search keeps the credit kept for its file here (#5205), never one the editor names.
    const stock = stockPhotos.creditsFor(files);
    return pastedImages.reading(files, () => controller.importAssets(files, kindOf(only), importChoices(choices), undefined, stock));
  });
  // Images pasted into the AI composer with no file of their own (#1410): written where the importer reads them.
  handle('project:stagePastedImages', (files: unknown, into: unknown) => pastedImages.stage(files, into));
  handle('project:releasePastedImages', (batch: unknown) => {
    stockPhotos.release(batch);
    return pastedImages.release(batch);
  });
  // Pictures imported by their web address in Assets (#3283): downloaded where the importer reads them, until released.
  handle('project:downloadImages', (batch: unknown, urls: unknown) =>
    pastedImages.fill(batch, (dir, signal) => downloadUrlImages(urls, dir, signal))
  );
  // Stock photo search (#5205): Openverse's royalty-free photos, searched and downloaded here, imported as above.
  handle('project:searchStockPhotos', (query: unknown) => stockPhotos.search(query));
  handle('project:stockPhotoThumbnail', (id: unknown) => stockPhotos.thumbnail(id));
  handle('project:cancelStockPhotos', () => stockPhotos.cancel());
  handle('project:downloadStockPhoto', (batch: unknown, id: unknown) =>
    pastedImages.fill(batch, (dir, signal) => stockPhotos.download(String(batch), id, dir, signal))
  );
  handle('project:webCopyPlan', (assetId: unknown) => (typeof assetId === 'string' ? controller.webCopyPlan(assetId) : null));
  handle('project:makeWebCopy', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { replace?: unknown; opening?: unknown };
    return typeof assetId === 'string' && typeof o.opening === 'string'
      ? controller.makeWebCopy(assetId, { replace: o.replace === true, opening: o.opening })
      : { ok: false };
  });
  handle('project:editImage', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { edit?: unknown; expected?: { hash?: unknown; edit?: unknown; source?: unknown } | null; opening?: unknown };
    const edit = parseImageEdit(o.edit);
    const expected =
      o.expected && typeof o.expected === 'object'
        ? { hash: o.expected.hash, edit: parseImageEdit(o.expected.edit), source: o.expected.source }
        : null;
    if (
      typeof assetId !== 'string' ||
      typeof o.opening !== 'string' ||
      edit === undefined ||
      !expected ||
      typeof expected.hash !== 'string' ||
      expected.edit === undefined ||
      typeof expected.source !== 'string'
    )
      return { ok: false };
    return controller.editImage(assetId, {
      edit,
      expected: { hash: expected.hash, edit: expected.edit, source: expected.source },
      opening: o.opening
    });
  });
  handle('project:convertImage', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { target?: unknown; expected?: { file?: unknown; hash?: unknown } | null; opening?: unknown };
    const e = o.expected && typeof o.expected === 'object' ? o.expected : null;
    return typeof assetId === 'string' &&
      typeof o.opening === 'string' &&
      isConvertMime(o.target) &&
      e &&
      typeof e.file === 'string' &&
      typeof e.hash === 'string'
      ? controller.convertImage(assetId, { target: o.target, expected: { file: e.file, hash: e.hash }, opening: o.opening })
      : { ok: false };
  });
  handle('project:locateEditSource', (assetId: unknown, expected: unknown) => {
    const e = (expected ?? {}) as { file?: unknown; hash?: unknown };
    return typeof assetId === 'string' && typeof e.file === 'string' && typeof e.hash === 'string'
      ? controller.locateEditSource(assetId, { file: e.file, hash: e.hash })
      : { ok: false };
  });
  handle('project:photoMetadata', (assetId: unknown) => (typeof assetId === 'string' ? controller.photoMetadata(assetId) : null));
  handle('project:locateAsset', (assetId: string, path?: string) =>
    controller.locateAsset(String(assetId), typeof path === 'string' && path ? path : undefined)
  );
  handle('project:regenerateAssetCopies', (assetId: string) => controller.regenerateAssetCopies(String(assetId)));
}

export function registerImportRequests() {
  // Import (#3695): a file or folder dropped on it (its path on this computer) or chosen in its chooser for one. A null
  // collection makes Posts when the project has none; anything else names a collection, which must be there. The
  // request's ID names its read's progress events and its cancel (#3691).
  handle('project:reviewContentImport', (opening: unknown, target: unknown, source: unknown, requestId: unknown) => {
    const t = target && typeof target === 'object' ? (target as { collectionId?: unknown; pages?: unknown }) : null;
    const from = source && typeof source === 'object' ? (source as { path?: unknown; choose?: unknown; url?: unknown }) : null;
    const path = typeof from?.path === 'string' && isAbsolute(from.path) && !from.path.includes('\0') ? from.path : null;
    const choose = from?.choose === 'file' || from?.choose === 'folder' ? from.choose : null;
    // A published web page's address (#5395), only ever for the site's pages: the controller checks what it is.
    const url = typeof from?.url === 'string' && from.url.length <= MAX_IMPORT_URL ? from.url : null;
    // One source, never two; the site's pages are no collection's.
    const into =
      !t || (t.collectionId !== null && typeof t.collectionId !== 'string') || (t.pages === true && t.collectionId !== null) ? null : t;
    const given = from ? ['path', 'choose', 'url'].filter((k) => Object.hasOwn(from, k)).length : 0;
    if (into && given === 1 && typeof from?.url === 'string' && url === null)
      return {
        ok: false,
        message: `That address is longer than the ${MAX_IMPORT_URL.toLocaleString('en')} characters a web page’s can be.`
      };
    if (!into || given > 1 || (!path && !choose && !url))
      return { ok: false, message: 'That can’t be imported from here. Drop a file or folder from this computer, or choose one.' };
    if (url !== null && into.pages !== true)
      return { ok: false, message: 'A web page is imported as a page of the site: choose Import… in Pages’ options.' };
    return controller.reviewContentImport(
      String(opening ?? ''),
      { collectionId: into.collectionId as string | null, ...(into.pages === true ? { pages: true } : {}) },
      url !== null ? { url } : path ? { path } : { choose: choose! },
      typeof requestId === 'string' && requestId.length <= 100 ? requestId : undefined
    );
  });
  // A site of a network's backup Import offered (#3710), by the choice's ID and the site's blog ID: the controller takes
  // only one it offered.
  handle('project:chooseImportSite', (opening: unknown, choiceId: unknown, siteId: unknown, requestId: unknown) =>
    typeof siteId !== 'string' || !/^[1-9]\d{0,18}$/.test(siteId)
      ? { ok: false, message: 'That site can’t be imported. Choose Import… again.' }
      : controller.chooseImportSite(
          String(opening ?? ''),
          String(choiceId ?? ''),
          siteId,
          typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 100 ? requestId : undefined
        )
  );
  // A backup's password (#3709), for the backup Import asked about by `id`, and nothing else: never traced or kept.
  handle('project:unlockBackup', (opening: unknown, id: unknown, password: unknown, requestId: unknown) =>
    typeof password !== 'string' || !password || password.length > 4096
      ? { ok: false, message: 'Enter the backup’s password.' }
      : controller.unlockBackup(
          String(opening ?? ''),
          String(id ?? ''),
          password,
          typeof requestId === 'string' && requestId.length <= 100 ? requestId : undefined
        )
  );
  handle('project:forgetBackupPassword', (id: unknown) => controller.forgetBackupPassword(String(id ?? '')));
  handle(
    'project:refreshPostImport',
    (
      id: unknown,
      opening: unknown,
      postTypes: unknown,
      download: unknown,
      intoHome: unknown,
      replaceStarter: unknown,
      customFields: unknown,
      choices: unknown
    ) =>
      // Post types by their WordPress keys only: the controller takes those the review offered. A download names the
      // way of importing whose offer it takes, and nothing else (#2131).
      !(
        Array.isArray(postTypes) &&
        postTypes.length <= 100 &&
        postTypes.every((t) => typeof t === 'string' && /^[a-z0-9_-]{1,20}$/.test(t))
      )
        ? { ok: false, message: 'Those post types can’t be imported.' }
        : // The custom fields ticked (#3879) by their meta keys, all of them well formed, or none given.
          customFields !== undefined &&
            !(
              Array.isArray(customFields) &&
              customFields.length <= 1000 &&
              customFields.every((k) => typeof k === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k))
            )
          ? { ok: false, message: 'Those custom fields can’t be imported.' }
          : controller.refreshPostImport(
              String(id ?? ''),
              String(opening ?? ''),
              [...new Set(postTypes as string[])],
              download === 'skip' || download === 'update' ? download : undefined,
              intoHome === true || intoHome === 'replace' ? intoHome : false,
              // The starter pages imported pages take the place of (#3097), each by the ID the page is imported as and the starter
              // page's: the plan offers no other.
              Array.isArray(replaceStarter)
                ? [
                    ...new Set(
                      replaceStarter.filter((k): k is string => typeof k === 'string' && /^pg_wp[0-9a-f]{24}>[A-Za-z0-9_-]{1,64}$/.test(k))
                    )
                  ].slice(0, 1000)
                : [],
              // The controller takes those the review offered. Left out, the review's own stay chosen.
              Array.isArray(customFields) ? [...new Set(customFields as string[])] : undefined,
              postImportChoices(choices)
            )
  );
  handle('project:commitPostImport', (id: unknown, opening: unknown, addToNavigation: unknown, existing: unknown, choices: unknown) =>
    controller.commitPostImport(
      String(id ?? ''),
      String(opening ?? ''),
      addToNavigation === true,
      existing === 'update' ? 'update' : 'skip',
      postImportChoices(choices)
    )
  );
  handle('project:reviewPostImportKeep', (id: unknown, opening: unknown, keepPosts: unknown, keepPages: unknown) =>
    controller.reviewPostImportKeep(
      String(id ?? ''),
      String(opening ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : [],
      Array.isArray(keepPages) ? keptPosts(keepPages) : []
    )
  );
  handle('project:comparePageImport', (id: unknown, opening: unknown, pageId: unknown, keepPosts: unknown) =>
    controller.comparePageImport(
      String(id ?? ''),
      String(opening ?? ''),
      String(pageId ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : []
    )
  );
  handle('project:comparePostImport', (id: unknown, opening: unknown, key: unknown, keepPosts: unknown) =>
    controller.comparePostImport(
      String(id ?? ''),
      String(opening ?? ''),
      String(key ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : []
    )
  );
  handle('project:cancelPostImport', (id: unknown) => controller.cancelPostImport(String(id ?? '')));
  handle('project:stopPostRead', (requestId: unknown) => controller.stopPostRead(String(requestId ?? '')));
  // A collection out to a spreadsheet (#1917); its records come in through Import.
  handle('project:exportCollectionCsv', (opening: unknown, collectionId: unknown) =>
    typeof opening === 'string' && typeof collectionId === 'string'
      ? controller.exportCollectionCsv(opening, collectionId)
      : { ok: false, message: 'That collection is no longer in the project.' }
  );
  // Records whose pictures are downloaded as they land (#5394), checked against the contract's shape before they arrive.
  handle('project:importRecords', (request: unknown) => controller.importRecords(request as RecordImportRequest));
  handle('project:cancelRecordImport', (requestId: unknown) => controller.cancelRecordImport(String(requestId ?? '')));
  handle('project:themeFontFace', (family: unknown, opening: unknown, on: unknown) =>
    typeof family === 'string' && typeof opening === 'string' && typeof (on as OnTheme | null)?.site?.themeId === 'string'
      ? controller.themeFontFace(family.slice(0, 200), opening, on as OnTheme)
      : null
  );
  handle('project:fontFile', (assetId: unknown, opening: unknown) =>
    typeof assetId === 'string' && typeof opening === 'string' ? controller.fontFile(assetId, opening) : null
  );
  handle('project:fontTypography', (family: unknown, opening: unknown) =>
    typeof family === 'string' && family.length <= 200 && typeof opening === 'string' ? controller.fontTypography(family, opening) : null
  );
  // The font library (#1916): the editor names a family; the main process alone decides which files and hosts that means.
  const libraryRef = (r: unknown): LibraryFontRef | null => {
    const ref = r && typeof r === 'object' ? (r as { source?: unknown; id?: unknown }) : null;
    return ref && (ref.source === 'bundled' || ref.source === 'fontsource' || ref.source === 'saved') && typeof ref.id === 'string'
      ? { source: ref.source, id: ref.id }
      : null;
  };
  handle('project:addLibraryFont', (ref: unknown, opening: unknown) => {
    const r = libraryRef(ref);
    return r && typeof opening === 'string'
      ? controller.addLibraryFont(r, opening)
      : { ok: false, message: 'That font is not in the font library.' };
  });
  handle('project:fontLibraryPreview', (ref: unknown, text: unknown) => {
    const r = libraryRef(ref);
    return r
      ? controller.fontLibraryPreview(r, typeof text === 'string' ? text.slice(0, 200) : '')
      : { ok: false, message: 'That font is not in the font library.' };
  });
  handle('project:fontsourceFamilies', () => controller.fontsourceFamilies());
  // External sources (#678): tested, saved and synced by the main process, with secrets that never reach the editor.
  const sourceDraft = (d: unknown): SourceSettingsDraft | null =>
    d &&
    typeof d === 'object' &&
    !Array.isArray(d) &&
    typeof (d as SourceSettingsDraft).sourceId === 'string' &&
    typeof (d as SourceSettingsDraft).name === 'string'
      ? (d as SourceSettingsDraft)
      : null;
  handle('project:testSource', (draft: unknown, opening: unknown) => {
    const d = sourceDraft(draft);
    return d && typeof opening === 'string'
      ? controller.testSource(d, opening)
      : { ok: false, message: 'Those settings cannot be tested.' };
  });
  handle('project:saveSource', (draft: unknown, opening: unknown, base: unknown) => {
    const d = sourceDraft(draft);
    return d && typeof opening === 'string' && (typeof base === 'string' || base === null || base === undefined)
      ? controller.saveSource(d, opening, base ?? null)
      : { ok: false, message: 'Those settings cannot be saved.' };
  });
  handle('project:syncSource', (sourceId: unknown, opening: unknown, allow: unknown) =>
    typeof sourceId === 'string' && typeof opening === 'string' && (allow === undefined || typeof allow === 'string')
      ? controller.syncSource(sourceId, opening, undefined, allow)
      : { ok: false, message: 'There is no such source.' }
  );
  // Editing a Sanity source's drafts (#4651): only a request of exactly one of its kinds reaches the controller.
  handle('project:sanityDraft', (sourceId: unknown, request: unknown, opening: unknown) => {
    const r = draftRequestOf(request);
    return typeof sourceId === 'string' && r && typeof opening === 'string'
      ? controller.sanityDraft(sourceId, r, opening)
      : { ok: false, code: 'invalid', message: 'That cannot be done to a document.' };
  });
  handle('project:sourceSecretNames', (opening: unknown) => (typeof opening === 'string' ? controller.sourceSecretNames(opening) : []));
  handle('project:setSourceSecret', (name: unknown, value: unknown, opening: unknown) =>
    typeof name === 'string' && (typeof value === 'string' || value === null) && typeof opening === 'string'
      ? controller.setSourceSecret(name, value, opening)
      : { ok: false, message: 'That secret cannot be saved.' }
  );
  handle('project:sourceSecretLinks', (opening: unknown) =>
    typeof opening === 'string' ? controller.sourceSecretLinks(opening) : { links: [], variables: null }
  );
  handle('project:linkSourceSecret', (name: unknown, env: unknown, opening: unknown) =>
    typeof name === 'string' && (typeof env === 'string' || env === null) && typeof opening === 'string'
      ? controller.linkSourceSecret(name, env, opening)
      : { ok: false, message: 'That secret cannot be linked.' }
  );
}
