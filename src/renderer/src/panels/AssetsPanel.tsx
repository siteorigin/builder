import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowLeft,
  AudioLines,
  BookType,
  Check,
  ChevronRight,
  Component,
  Crop,
  FileDown,
  FileSearch,
  FileText,
  FileType,
  FileUp,
  FileVideo,
  FolderCheck,
  Globe,
  Grid3x3,
  ImageDown,
  ImageIcon,
  ImageOff,
  ImagePlus,
  Images,
  Info,
  Link,
  LayoutGrid,
  List as ListRows,
  ListChecks,
  Maximize2,
  Minimize2,
  MapPin,
  Newspaper,
  PanelTop,
  Plus,
  RefreshCw,
  Replace,
  Search,
  Sparkles,
  Trash2,
  TriangleAlert,
  Upload,
  X
} from 'lucide-react';
import { allTrees, childLists, displayName } from '@engine/tree';
import { collectionAssetValues, documentRedirects, isDocumentLink, mediaUseCounts } from '@pipeline/apply';
import { orderedEntries } from '@shared/collections';
import { articleProblem } from '@shared/richtext';
import type { AltReview, AssetRecord, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import {
  api,
  applyOps,
  attachToChat,
  commitOps,
  dropAltReview,
  getState,
  inspectorFocusRequest,
  keepAltReview,
  setState,
  toast,
  undoAction,
  useStore,
  type Toast
} from '../store';
import { Disclosure, DisclosureMark, Facts, Field, DraftInput, Segmented, Spinner, Tabs, openSection, useMenu } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { TEXT_LIMITS } from '@shared/text-limits';
import { altUnchecked, libraryAlt } from '@shared/asset-alt';
import { useAltWriter } from '../components/AltWriter';
import { setOpenAsset } from '../lib/open-asset';
import { scrollbarGutter } from '../lib/scrollbar-gutter';
import { isValidFontAsset } from '@shared/fonts';
import { FontList } from './FontFiles';
import { FontLibraryDialog } from './FontLibraryDialog';
import { UrlImportDialog, type UrlImportDraft } from './UrlImportDialog';
import { StockPhotoDialog } from './StockPhotoDialog';
import { stockLicenseName, stockSourceName } from '@shared/stock-photos';
import { editsText, readAssetsPaste } from '../lib/assets-paste';
import { newId } from '@shared/ids';
import { inSeries, sortAssets } from '@shared/asset-order';
import { imageFormatWords, inImageFormat, matchesSearch, searchTerms, type ImageFormat } from '@shared/asset-search';
import { FILE_VIEW, FileFind, NoFiles, type FileView } from '../components/FileFind';
import { groupKey, inGroup } from '@shared/asset-groups';
import { AssetSortFilter, narrowedTo, shortName, useAssetGroup, useAssetSeries } from '../components/AssetOrder';
import { GroupEditor, GroupTools, ImageGroups } from '../components/AssetGroups';
import { AssetPrimary } from '../components/AssetPrimary';
import { Picture, Thumb } from '../components/AssetPicture';
import { AudioPlayer, VideoPlayer, VideoThumb } from '../components/VideoPreview';
import { gridMeasures, WindowedGrid, type WindowedGridApi } from '../components/WindowedGrid';
import { openSiteSettings } from '../lib/site-settings';
import { isSiteDetailsField } from '@shared/site-settings';
import { openEntryField } from '../lib/open-destination';
import {
  assetDropRefusal,
  goToShellPart,
  imagePlacement,
  openComponentStudio,
  openPost,
  openSiteStyles,
  showArchiveLayout,
  placeAsset,
  selectPage,
  openLayout
} from '../lib/actions';
import { beginAssetDrag } from '../lib/asset-drag';
import { SHOW_ASSET_EVENT, takeShowAsset } from '../lib/place';
import { formatBytes, plural, unusedImagesNote } from '../lib/storage';
import { sameNameLabels } from '../lib/same-name';
import { FreeSpaceDialog, StorageSummary, useProjectStorage } from './AssetStorage';
import { assetArrived, reviewImport } from '../lib/import-review';
import { perfMark } from '../lib/perf';
import { isReadOnlyCollection } from '@shared/content';
import { hasArchivePages } from '@shared/collections';
import { audioAssetId } from '@shared/audio';
import { documentFacts, documentFileName, documentLabels, documentName, libraryDocuments } from '../lib/documents';
import { libraryVideos, videoFacts, videoName, type VideoSize } from '../lib/videos';
import { audioFacts, audioName, libraryAudio } from '../lib/audio';
import { assetUrl } from '@shared/model';
import { altNotes } from '../lib/alt-review';
import { linksNow, mediaUsesPhrase, type MediaUses } from '@shared/media-uses';
import { imageUseRows, type ImageUseRow, type PlaceLabel, type UseField } from '../lib/asset-uses';
import { reviewAltField, reviewAltHeld } from '../lib/alt-targets';
import { AltRowWriter, type RowAltWriter } from '../components/AltRowWriter';
import { defaultEditorNode } from '../lib/design-content';
import {
  copiesWrong,
  filesKey,
  filesWrong,
  MAX_DROPPED_FILES,
  originalUnusable,
  type MissingAssetFiles,
  type WebCopyPlan
} from '@shared/api';
import { editSourceOf, sameEdit, type ImageEdit } from '@shared/image-edit';
import { CONVERT_LABELS, convertTargets, isCopyMime, type ConvertMime } from '@shared/picture-formats';
import { currentEdit, CropRotateDialog } from './CropRotateDialog';
import { ConvertFormatDialog, convertPlan } from './ConvertFormatDialog';
import { aiFeaturesOn } from '../lib/ai-features';
import { rowStep } from '../lib/row-keys';
import { contentMode } from '../lib/content-mode';
import './AssetsPanel.css';
import { AltRunStrip } from './AltRunDialog';
import { isRemoteShell } from '../lib/remote-session';
import { changeMediaHosts, loadMediaHosts, rememberedSource, rememberSource, useMediaHosts } from '../lib/media-hosts';
import { PROJECT_SOURCE, sourceShown } from '../lib/media-host-rules';
import { SourceSwitcher } from './media-hosts/SourceSwitcher';
import { HostedMedia } from './media-hosts/HostedMedia';
import { ConnectorDialog } from './media-hosts/ConnectorDialog';
import {
  ASSET_VIEWS,
  assetsExpandedShown,
  beforeAssetsCollapse,
  listFileName,
  middleParts,
  rememberAssetView,
  rememberedAssetView,
  type AssetView
} from '../lib/asset-view';

/** Whether a library file is still in the project, for text kept for its fields (see DraftInput's keepWhile). */
const assetAlive = (id: string) => () => Object.hasOwn(getState().snapshot?.state.assets.assets ?? {}, id);

/** Above this an image is worth flagging: pages load smaller copies, but the original still ships with the site. */
const LARGE = 1_500_000;

function formatType(mime: string): string {
  if (mime === 'image/svg+xml') return 'SVG';
  return mime.replace(/^image\//, '').toUpperCase();
}

const nameOf = (a: AssetRecord) => a.name.trim() || 'Untitled image';
/** How far a pressed image tile moves before it is dragged onto the canvas rather than clicked (as Insert's tiles). */
const DRAG_START = 5;

/** The library's kinds, each shown on its own: a long image grid never buries videos, fonts, documents or recordings. */
type Section = 'images' | 'videos' | 'audio' | 'documents' | 'fonts';
/** Each view's glyph, on its menu item and on the button that opens the menu. */
const VIEW_ICONS: Record<AssetView, React.ReactNode> = { grid: <LayoutGrid />, list: <ListRows />, compact: <Grid3x3 /> };

/**
 * What is wrong with an image's files: every file gone (nothing can show it), only the original gone (its
 * smaller copies still show, but the site is built from the original), the original there but damaged or another
 * picture (#6386), or some smaller copies gone.
 */
function damage(a: AssetRecord, gone: MissingAssetFiles | undefined): 'all' | ReturnType<typeof filesWrong> | null {
  if (!gone) return null;
  if (!gone.original) return filesWrong(gone);
  return (a.variants?.length ?? 0) <= gone.variants.length ? 'all' : 'original';
}

/** Whether an image's original and its smaller copies leave nothing to show: all gone, or a damaged original with no copy left. */
const nothingShows = (a: AssetRecord, hurt: ReturnType<typeof damage>, copies: number) =>
  hurt === 'all' || (hurt === 'damaged' && (a.variants?.length ?? 0) <= copies);

/** What a tile shows of its image: every field of the record but those only search reads, by value. */
function sameTileRecord(a: AssetRecord, b: AssetRecord): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.file !== b.file ||
    a.mime !== b.mime ||
    a.bytes !== b.bytes ||
    a.width !== b.width ||
    a.height !== b.height
  )
    return false;
  const x = a.variants ?? [];
  const y = b.variants ?? [];
  return x.length === y.length && x.every((v, i) => v.file === y[i].file && v.width === y[i].width);
}

interface TileProps {
  a: AssetRecord;
  /** Why it can't be picked here, or null. */
  reason: string | null;
  hurt: ReturnType<typeof damage>;
  /** Smaller copies missing or damaged, whether every one of them is damaged, and the picture's key, which starts it
   *  again when its files come back, go or are damaged. */
  copies: number;
  broken: boolean;
  thumbKey: string;
  gone: boolean;
  /** What tells it apart from images of the same name. */
  apart: string | undefined;
  /** Chosen so far (true or false) where picking is not yet acting on it; undefined elsewhere. */
  picked: boolean | undefined;
  /** Selecting images (#4636): an unpicked tile shows the empty box a click would fill. */
  selectable: boolean;
  /** The group being built while selecting, when this image is in it already (#5984). */
  member: string | null;
  tabbable: boolean;
  /** Grid, List or Compact (#4637). */
  view: AssetView;
  devUrl: string | null;
  /** In the library, where a damaged tile says where its repair is. */
  drag: boolean;
  /** Its details show beside the grid (Assets widened, #5229). */
  current: boolean;
}

/**
 * One image of the grid. It draws only from its props: values, and a record the grid hands on as the same object while
 * what a tile shows of it is unchanged (every snapshot brings new objects), so a snapshot that leaves the image as it
 * was leaves its tile alone. Clicks, focus and drags are handled by the grid around it, from the render that is current.
 */
const AssetTile = memo(function AssetTile({
  a,
  reason,
  hurt,
  copies,
  broken,
  thumbKey,
  gone,
  apart,
  picked,
  selectable,
  member,
  tabbable,
  view,
  devUrl,
  drag,
  current
}: TileProps) {
  const compact = view === 'compact';
  const factsId = useId();
  const big = a.bytes > LARGE && !gone;
  // Two imports can share a name ("hero"): their size, the day they were added or their uses tell them apart.
  const name = apart ? `${nameOf(a)} (${apart})` : nameOf(a);
  // The chip's words, and the shorter ones a narrow tile (compact, or the sidebar at its narrowest) shows instead: the
  // alert glyph already says something is wrong, so the short form only names what. Never cut to an ellipsis.
  const wrong = broken ? 'damaged' : 'missing';
  // An original that is there but not the picture recorded (#6386): the size recorded is not its own.
  const unlike = hurt === 'damaged' || hurt === 'changed';
  const chip =
    hurt === 'all'
      ? 'Missing'
      : hurt === 'original'
        ? 'No original'
        : unlike
          ? `Original ${hurt}`
          : copies === 1
            ? `Copy ${wrong}`
            : `Copies ${wrong}`;
  const chipShort = hurt === 'all' ? 'Missing' : hurt === 'original' || unlike ? 'Original' : copies === 1 ? 'Copy' : 'Copies';
  const blank = nothingShows(a, hurt, copies);
  const missingLabel =
    hurt === 'all'
      ? 'file missing'
      : hurt === 'original'
        ? 'original file missing, smaller copies still show'
        : unlike
          ? `original file ${hurt}${blank || !a.variants?.length ? '' : hurt === 'changed' ? ', smaller copies show the picture it was added as' : ', smaller copies still show'}`
          : copies === 1
            ? `a smaller copy ${wrong}`
            : `smaller copies ${wrong}`;
  // In the library, a damaged tile says where its repair is: opening it shows the details, which hold it.
  const repair =
    gone && !reason && drag
      ? hurt === 'copies'
        ? 'Open it to make the copies again.'
        : unlike
          ? 'Open it to choose which picture to keep.'
          : 'Open it to locate the file.'
      : '';
  const said = gone ? `${name}, ${missingLabel}` : big ? `${name}, large file, ${formatBytes(a.bytes)}` : name;
  const label = member ? `${said}, in ${member}` : said;
  const thumb = blank ? (
    // Nothing is left to show: a picture still on screen would only be the browser's memory of it.
    <span className="asset-thumb asset-thumb-gone">
      <ImageOff aria-hidden="true" />
      {repair && view === 'grid' && (
        <span className="asset-thumb-repair" aria-hidden="true">
          Open to repair
        </span>
      )}
    </span>
  ) : (
    <Thumb key={thumbKey} a={a} devUrl={devUrl} />
  );
  // Selecting, every tile shows its box: filled with the check once picked, empty until then, so what a click does shows
  // before it is made.
  const check = picked ? (
    <span className="asset-picked" aria-hidden="true">
      <Check />
    </span>
  ) : (
    selectable && !reason && <span className="asset-picked off" aria-hidden="true" />
  );
  // In the group being built (#5984): a mark on the picture itself, so the set reads from the images.
  const memberMark = member && (
    <span className="asset-member" aria-hidden="true">
      <FolderCheck />
      <span>In group</span>
    </span>
  );
  const goneChip = gone && (
    <span className={`asset-size asset-gone${hurt === 'copies' ? (copies === 1 ? ' copy' : ' copies') : ''}`} aria-hidden="true">
      <TriangleAlert />
      {chipShort === chip ? (
        <span>{chip}</span>
      ) : (
        <>
          <span className="asset-chip-long">{chip}</span>
          <span className="asset-chip-short">{chipShort}</span>
        </>
      )}
    </span>
  );
  if (view === 'list') {
    // A row: the picture, its name as a file name (cut in the middle, so its ending and extension always show), and its
    // facts on a line of their own, there from the first frame whatever the record holds, so no row ever changes height.
    const { stem, ext } = listFileName(nameOf(a), a.file);
    const { head, tail } = middleParts(stem, ext);
    return (
      <Tooltip label={name} state={reason || repair || undefined} side="right">
        <button
          data-asset={a.id}
          className={`asset-tile asset-row${reason ? ' blocked' : ''}${picked ? ' picked' : ''}${selectable && !reason ? ' selectable' : ''}${current ? ' current' : ''}`}
          tabIndex={tabbable ? 0 : -1}
          aria-pressed={picked}
          aria-current={current || undefined}
          aria-disabled={reason ? true : undefined}
          aria-label={label}
          aria-describedby={factsId}
        >
          {thumb}
          {check}
          <span className="asset-row-text" aria-hidden="true">
            <span className="asset-row-line">
              <span className="asset-row-name">
                {head && <span className="asset-row-head">{head}</span>}
                <span className="asset-row-tail">{tail}</span>
              </span>
              {memberMark}
            </span>
            {/* Spoken as the row's description: what a sighted author reads here without opening the image. */}
            <Facts className="asset-row-facts" id={factsId}>
              {a.width && a.height ? `${a.width} × ${a.height}` : ''}
              {big ? <span className="asset-row-large">{formatBytes(a.bytes)}</span> : unlike ? '' : formatBytes(a.bytes)}
              {formatType(a.mime)}
              {apart ?? ''}
            </Facts>
          </span>
          {/* A row has room for the chip's short words only: the alert glyph says something is wrong, the spoken name what. */}
          {gone && (
            <span className="asset-size asset-gone" aria-hidden="true">
              <TriangleAlert />
              <span>{chipShort}</span>
            </span>
          )}
        </button>
      </Tooltip>
    );
  }
  // Its name where the tile has no room for it whole: a compact tile shows none, a long name is cut short, in words or by the box.
  return (
    <Tooltip
      label={name}
      clipped={!(compact || apart || shortName(nameOf(a)) !== nameOf(a))}
      state={reason || repair || undefined}
      side="right"
    >
      <button
        data-asset={a.id}
        className={`asset-tile${reason ? ' blocked' : ''}${picked ? ' picked' : ''}${selectable && !reason ? ' selectable' : ''}${current ? ' current' : ''}`}
        tabIndex={tabbable ? 0 : -1}
        aria-pressed={picked}
        aria-current={current || undefined}
        aria-disabled={reason ? true : undefined}
        aria-label={label}
      >
        {thumb}
        {check}
        {memberMark}
        {goneChip}
        {big && (
          <span className="asset-size" aria-hidden="true">
            <Info />
            <span>{formatBytes(a.bytes)}</span>
          </span>
        )}
        {/* Smaller thumbnails are for scanning by eye: the name is in the tile's tooltip and its spoken name. */}
        {!compact && (
          <span className="asset-name" data-name={shortName(nameOf(a))}>
            <span>{shortName(nameOf(a))}</span>
          </span>
        )}
        {apart && !compact && <span className="asset-tile-id">{apart}</span>}
      </button>
    </Tooltip>
  );
});

/** Fonts sort by family, weight and style, and then file: two files of one face (say, two alphabets) sit together. */
const fontLabel = (a: AssetRecord) => `${a.font?.family ?? a.name} ${a.font?.weight ?? ''} ${a.font?.style ?? ''} ${a.file}`;

/** "Not linked" from "not linked". */
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "1 time", "2 times". */
const timesUsed = (n: number) => `${n} time${n === 1 ? '' : 's'}`;

/** A video's or a recording's uses as its own: "its player", "its players and link" (#5986). */
function itsUses({ players, links }: MediaUses): string {
  const played = players ? `player${players === 1 ? '' : 's'}` : '';
  const linked = links ? `link${links === 1 ? '' : 's'}` : '';
  return `its ${played && linked ? `${played} and ${linked}` : played || linked}`;
}

/** "its player", "both players", "all 3 players": every one of a file's uses of one kind, by how many there are. */
function every(n: number, one: string, many: string): string {
  return n === 1 ? `its ${one}` : n === 2 ? `both ${many}` : `all ${n} ${many}`;
}

/** "the player", "both players", "all 3 players": the same uses, as what a switch changes and a heading lists. */
function the(n: number, one: string, many: string): string {
  return n === 1 ? `the ${one}` : n === 2 ? `both ${many}` : `all ${n} ${many}`;
}

/** The sentence under Replace file…: a file from the computer takes this one's place, and where. */
const newFile = (after: string) => `A new file from your computer takes this one’s place${after}.`;

/**
 * What a video's or a recording's row says (#1899). It plays in players and can be linked to (#5986), and each use is
 * named for what it is: "both players", "its link", "its player and link". Videos and recordings say the same things,
 * each with its own noun.
 */
function mediaWords(noun: 'video' | 'recording') {
  // Every use, as what a switch changes: "the player", "both players", "the player and link", "the 2 players and 1 link".
  const scope = (u: MediaUses) =>
    u.players && u.links
      ? u.players === 1 && u.links === 1
        ? 'the player and link'
        : `the ${mediaUsesPhrase(u)}`
      : u.players
        ? the(u.players, 'player', 'players')
        : the(u.links, 'link', 'links');
  // The same uses as this file's own, for what a new file of its own changes: "its player", "both players".
  const its = (u: MediaUses) =>
    u.players && u.links ? itsUses(u) : u.players ? every(u.players, 'player', 'players') : every(u.links, 'link', 'links');
  // What nothing may do any more before the file can be removed.
  const uses = (u: MediaUses) => (u.players && u.links ? 'plays or links to' : u.players ? 'plays' : 'links to');
  return {
    used: 'used',
    unused: 'not used',
    file: 'Added from',
    places: ({ links }: MediaUses) => (links ? 'Used in' : 'Plays in'),
    nowhere: 'Nothing on the site plays or links to it.',
    howOften: (u: MediaUses) => (u.links ? `in ${mediaUsesPhrase(u)}` : timesUsed(u.players)),
    inPlace: (u: MediaUses, file: MediaUses) => placeUses(u, file),
    restore: (u: MediaUses) => `restore ${its(u)}`,
    replaced: (u: MediaUses) => newFile(u.players ? ` in ${its(u)}` : `, and ${its(u)} ${u.links === 1 ? 'goes' : 'go'} to it`),
    switchOpen: `Switch to another ${noun}…`,
    switchHint: (u: MediaUses) => `Choose another ${noun} in Assets for ${scope(u)}. This one stays.`,
    legend: (u: MediaUses) => (u.players ? (u.links ? 'Use instead' : 'Play instead') : 'Link to instead'),
    choose: (u: MediaUses) => `Choose the ${noun} for ${scope(u)}.`,
    willUse: (u: MediaUses, to: ReactNode) => (
      <>
        {capitalize(scope(u))} will {u.players ? (u.links ? 'use' : 'play') : 'go to'} <b>{to}</b>.
      </>
    ),
    switching: ({ players, links }: MediaUses) =>
      players && links
        ? `${players === 1 ? 'Player' : 'Players'} and ${links === 1 ? 'link' : 'links'} that switch`
        : players
          ? players === 1
            ? 'Player that switches'
            : 'Players that switch'
          : links === 1
            ? 'Link that switches'
            : 'Links that switch',
    commit: (u: MediaUses) => `Switch ${scope(u)}`,
    moveStep: (name: string) => `Switch from ${name}`,
    moved: (u: MediaUses, from: string, to: string) =>
      u.players
        ? `${capitalize(scope(u))} now ${u.links ? 'use' : u.players === 1 ? 'plays' : 'play'} ${to}.`
        : linksNow(u.links, from, to),
    noMove: (name: string, u: MediaUses) => `${name} has a missing file, so it can’t ${u.players ? 'play there' : 'be linked to'} instead.`,
    keep: (u: MediaUses, others: boolean, editable: boolean) => {
      // With Switch to another… just above it, the fact alone: that button is the way to free it.
      if (others) return `This ${noun} can be removed once nothing ${uses(u)} it.`;
      return editable
        ? `To remove this ${noun}, change ${itsUses(u)} above first.`
        : `To remove this ${noun}, add another and ${u.players ? 'play it there' : 'link to it'} instead first.`;
    }
  };
}

/** More files than this to choose from in Switch to another… and a field narrows them by name. */
const FIND_AFTER = 6;

/**
 * What the list of library files says, for documents (linked to) and videos and recordings (played, #1899, and
 * linked to, #5986). A document's uses are all links.
 *
 * Two changes are offered for a used file, and they are told apart in words and in where they sit (#6872): Replace
 * file… (with the file, under its player) brings a new file from the computer in to take this one's place, so every
 * use follows and this file is gone; Switch to another… (with its uses, under where it plays) moves every use to
 * another file already in Assets, and this one stays.
 */
export const FILE_WORDS = {
  document: {
    list: 'Documents',
    noun: 'document',
    add: 'Add documents',
    formats: 'PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP',
    intro: 'Files visitors download from your site, such as a price list or a menu. To offer one, choose Document as a button’s link.',
    used: 'linked',
    unused: 'not linked',
    file: 'Downloads as',
    places: (_uses: MediaUses) => 'Linked from',
    nowhere: 'Nothing on the site links to it.',
    howOften: ({ links }: MediaUses) => timesUsed(links),
    inPlace: ({ links }: MediaUses, _file: MediaUses) => (links > 1 ? `${links} links` : ''),
    restore: ({ links }: MediaUses) => (links === 1 ? 'restore its link' : 'restore its links'),
    replaced: ({ links }: MediaUses) => newFile(`, and ${every(links, 'link', 'links')} ${links === 1 ? 'goes' : 'go'} to it`),
    switchOpen: 'Move to another document…',
    switchHint: ({ links }: MediaUses) => `Choose another document in Assets for ${the(links, 'link', 'links')}. This one stays.`,
    legend: (_uses: MediaUses) => 'Link to instead',
    choose: ({ links }: MediaUses) => `Choose the document for ${the(links, 'link', 'links')}.`,
    willUse: ({ links }: MediaUses, to: ReactNode) => (
      <>
        {capitalize(the(links, 'link', 'links'))} will go to <b>{to}</b>.
      </>
    ),
    switching: ({ links }: MediaUses) => (links === 1 ? 'Link that moves' : 'Links that move'),
    commit: ({ links }: MediaUses) => `Move ${the(links, 'link', 'links')}`,
    moveStep: (name: string) => `Move links from ${name}`,
    moved: ({ links }: MediaUses, from: string, to: string) => linksNow(links, from, to),
    noMove: (name: string, _uses: MediaUses) => `${name} has a missing file, so links can’t move to it.`,
    keep: ({ links }: MediaUses, others: boolean, editable: boolean) => {
      if (others) return 'This document can be removed once nothing links to it.';
      return editable
        ? `To remove this document, change ${links === 1 ? 'the link' : 'the links'} above first.`
        : `To remove this document, add another and move ${links === 1 ? 'its link' : 'its links'} to it first.`;
    }
  },
  video: {
    list: 'Videos',
    noun: 'video',
    add: 'Add videos',
    formats: 'MP4 or WebM, up to 25 MB',
    intro:
      'Clips your site plays in its own player, such as a product demo or a looping showcase. To show one, choose it as a Video section’s video.',
    ...mediaWords('video')
  },
  audio: {
    list: 'Audio',
    noun: 'recording',
    add: 'Add audio',
    formats: 'MP3, M4A, Ogg, Opus or WAV, up to 25 MB',
    intro:
      'Recordings visitors play on your site, such as a podcast episode or a song preview. To play one, add an Audio player section and choose it there.',
    ...mediaWords('recording')
  }
} as const;

/**
 * What one row of a video's or a recording's places says it holds: once a link goes to the file, each row says
 * whether it is a player or a link; while only players use it, how many times when more than one.
 */
function placeUses(place: MediaUses, file: MediaUses): string {
  if (!file.links) return place.players > 1 ? timesUsed(place.players) : '';
  if (place.players + place.links === 1) return place.links ? 'Link' : 'Player';
  return mediaUsesPhrase(place);
}

/** A spot in the image grid: how far down it is scrolled, and which of its tiles is the first in view there. */
interface GridSpot {
  top: number;
  first: number;
}

/**
 * Library files shown as a list (#1899): downloadable documents, videos and recordings (#1945). Each one's name, its
 * file, where the site links to it (a document) or plays it (a video or a recording), and what can be done with it. A
 * new version of the file goes in with Replace file, and every use follows; the uses can also move to another file of
 * the same kind. A file stays while anything uses it, so no link is ever left going nowhere and nothing is left playing
 * nothing.
 */
function FileList({
  kind,
  state,
  docs,
  usage,
  missingOf,
  reveal,
  onRevealed,
  onAdd,
  adding,
  over = false,
  devUrl = null,
  view,
  onView
}: {
  /** The tab's search and order. */
  view: FileView;
  onView: (view: FileView) => void;
  kind: 'document' | 'video' | 'audio';
  state: ProjectState;
  docs: AssetRecord[];
  usage: Record<string, number>;
  missingOf: Map<string, MissingAssetFiles>;
  reveal: string | null;
  onRevealed: () => void;
  onAdd: () => void;
  adding: boolean;
  over?: boolean;
  devUrl?: string | null;
}) {
  const words = FILE_WORDS[kind];
  const video = kind === 'video';
  const nameOf = video ? videoName : kind === 'audio' ? audioName : documentName;
  const labels = documentLabels(docs, nameOf);
  // The open row switching its uses to another file (Switch to another…): which row, the file chosen, the words
  // narrowing a long list of files to choose from, and a chosen file that went missing meanwhile. Closing the row or
  // cancelling drops the choice.
  const [switching, setSwitching] = useState<{ id: string; to: string; find: string; toName?: string; lost?: string } | null>(null);
  // The rows shown. Labels, move targets and everything done to a file go by every file of the kind. A row switching its
  // uses stays while the tab's search changes, so the decision under way never vanishes.
  const terms = searchTerms(view.q);
  const listed = sortAssets(
    docs.filter((d) => d.id === switching?.id || matchesSearch(d, terms)),
    view.sort
  );
  // Each video's picture size, once its file has been read, by the file it was read from: a new version is read anew.
  const [sizes, setSizes] = useState<Record<string, VideoSize>>({});
  const versionOf = (a: AssetRecord) => `${a.file}\n${a.hash}`;
  const sized = (key: string) => (size: VideoSize) =>
    setSizes((all) =>
      all[key]?.width === size.width && all[key].height === size.height && all[key].duration === size.duration
        ? all
        : { ...all, [key]: size }
    );
  // Each fact whole: a narrow row wraps between "640 × 360" and "1014 KB", never inside one (docs/ui-copy.md).
  const facts = (a: AssetRecord) =>
    (video ? videoFacts(a, sizes[versionOf(a)]) : kind === 'audio' ? audioFacts(a) : documentFacts(a))
      .split(', ')
      .map((f) => f.replace(/ /g, '\u00a0'))
      .join(', ');
  const Icon = kind === 'audio' ? AudioLines : FileDown;
  // Each empty kind has its own file glyph, so the empty tabs are told apart at a glance.
  const EmptyIcon = video ? FileVideo : kind === 'audio' ? AudioLines : FileText;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Which of a video's or a recording's uses are players and which links: a document is only ever linked.
  const counts = useMemo(() => (kind === 'document' ? null : mediaUseCounts(state)), [kind, state]);
  const usesOf = (id: string): MediaUses => (counts ? (counts.get(id) ?? { players: 0, links: 0 }) : { players: 0, links: usage[id] ?? 0 });
  const toggles = useRef(new Map<string, HTMLButtonElement>());
  /**
   * "Used 2 times", "Not used": the last line of a file's row, and of each file offered in its place. Each count stays
   * with its noun when the line wraps: "1 player", never "1" above "player".
   */
  const useLine = (d: AssetRecord) => {
    const n = usage[d.id] ?? 0;
    return n ? `${capitalize(words.used)} ${words.howOften(usesOf(d.id))}`.replace(/(\d) /g, '$1\u00a0') : capitalize(words.unused);
  };
  const toggleRow = (id: string, expanded: boolean) => {
    setSwitching(null);
    setOpen(expanded ? null : id);
  };
  /**
   * Shows the whole switching row when the list has room for it, so nothing of the decision hides under its foot.
   * Otherwise it shows `fallback` (the chosen file, kept clear of the foot by its scroll margin). Says whether it fit.
   */
  const showSwitch = (id: string, fallback?: Element | null) => {
    const row = document.querySelector<HTMLElement>(`[data-document="${id}"]`);
    const list = row?.closest('.panel-body');
    if (!row || !list) return false;
    // The foot as it is now, not as last measured: choosing rewrites its sentence, which can wrap to more lines, and
    // the observer that keeps the measure only hears of it after this frame.
    const foot = row.querySelector<HTMLElement>('.doc-switch-foot');
    if (foot) row.style.setProperty('--doc-foot', `${foot.offsetHeight}px`);
    const fits = row.offsetHeight <= list.clientHeight;
    if (fits) row.scrollIntoView({ block: 'nearest' });
    else fallback?.scrollIntoView({ block: 'nearest' });
    return fits;
  };
  const startSwitch = (a: AssetRecord) => {
    setSwitching({ id: a.id, to: '', find: '' });
    // The button that opened the choice goes with it: focus lands on the field that narrows a long list, or the first file.
    requestAnimationFrame(() => {
      const row = document.querySelector(`[data-document="${a.id}"]`);
      const first =
        row?.querySelector<HTMLElement>('.doc-choices-find input') ?? row?.querySelector<HTMLElement>(".doc-choices input[type='radio']");
      first?.focus({ preventScroll: showSwitch(a.id) });
    });
  };
  const choose = (a: AssetRecord, to: string) => {
    setSwitching((s) => s && { id: s.id, to, find: s.find, toName: labels.get(to) });
    // The chosen file opens its player, then the row is shown whole if it fits, or the chosen file above the foot.
    requestAnimationFrame(() => showSwitch(a.id, document.querySelector(`[data-document="${a.id}"] .doc-choice.on`)));
  };
  // The foot's height, kept on the row as it changes (a narrower sidebar wraps it taller), so a file brought into view
  // by choosing it, or by moving focus to it, stops clear of the foot.
  useLayoutEffect(() => {
    const id = switching?.id;
    const row = id ? document.querySelector<HTMLElement>(`[data-document="${id}"]`) : null;
    const foot = row?.querySelector<HTMLElement>('.doc-switch-foot');
    if (!row || !foot) return;
    const measure = () => row.style.setProperty('--doc-foot', `${foot.offsetHeight}px`);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(foot);
    return () => seen.disconnect();
  }, [switching?.id, open]);
  // A chosen file whose own file goes missing, or that is removed, is no longer the choice: the foot says so (the row
  // itself, when it was the last file to switch to), and focus that went with its card goes to the first file still
  // offered, else the row.
  useEffect(() => {
    if (!switching?.to) return;
    const gone = missingOf.get(switching.to)?.original || !docs.some((d) => d.id === switching.to);
    if (!gone) return;
    const name = switching.toName ?? `That ${words.noun}`;
    const why = docs.some((d) => d.id === switching.to)
      ? `${name} can’t be used now: its file is missing.`
      : `${name} is no longer in Assets.`;
    setSwitching({ id: switching.id, to: '', find: switching.find, lost: why });
    requestAnimationFrame(() => {
      if (!lost()) return;
      const row = document.querySelector(`[data-document="${switching.id}"]`);
      (
        row?.querySelector<HTMLElement>('.doc-choices-find input') ??
        row?.querySelector<HTMLElement>(".doc-choices input[type='radio']") ??
        row?.querySelector<HTMLElement>('.doc-toggle')
      )?.focus();
    });
  }, [switching, missingOf, docs, words.noun]);
  // Focus goes back to the button that opened the choice, or to the tab's search when that hides the row now.
  const stopSwitch = (a: AssetRecord) => {
    setSwitching(null);
    requestAnimationFrame(() =>
      (
        document.querySelector<HTMLElement>(`[data-document="${a.id}"] .doc-switch-open`) ??
        document.querySelector<HTMLElement>('.file-find input')
      )?.focus()
    );
  };
  // A row opened for the author (a switch followed there or back) is shown once it has its open height.
  const showOpened = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = showOpened.current;
    if (!id || open !== id) return;
    showOpened.current = null;
    toggles.current.get(id)?.closest('li')?.scrollIntoView({ block: 'nearest' });
  }, [open, listed.length]);
  // A switch is followed to the file that has its uses now (#6872), and back again when it is undone, from the toast
  // or with Cmd+Z: once both files are used as they were before the switch, while the target's row is still the open
  // one, the source's row opens again (a search hiding it is cleared, as on the way there).
  const followed = useRef<{ from: string; to: string; before: [number, number]; moved: boolean } | null>(null);
  useEffect(() => {
    const f = followed.current;
    if (!f) return;
    if (open !== f.to) {
      followed.current = null;
      return;
    }
    const back = (usage[f.from] ?? 0) === f.before[0] && (usage[f.to] ?? 0) === f.before[1];
    if (!f.moved) {
      f.moved = !back;
      return;
    }
    if (!back) return;
    followed.current = null;
    const was = document.activeElement;
    const source = docs.find((d) => d.id === f.from);
    if (source && view.q && !matchesSearch(source, terms)) onView({ ...view, q: '' });
    showOpened.current = f.from;
    setOpen(f.from);
    requestAnimationFrame(() => {
      if (lost() || was === toggles.current.get(f.to)) toggles.current.get(f.from)?.focus({ preventScroll: true });
    });
  }, [usage, open]);
  // "Open in Assets" for a document opens its row once: the request is used up here. Focus follows on the next
  // frame, which only leaving the list cancels (using up the request re-renders before then).
  const focusFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(focusFrame.current), []);
  useEffect(() => {
    if (!reveal) return;
    setSwitching(null);
    setOpen(reveal);
    onRevealed();
    cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => toggles.current.get(reveal)?.focus());
  }, [reveal, onRevealed]);
  // Two successes take away the focused control: a located file takes its note (and Locate file) away, and the first
  // documents take the empty tab's Add away. Focus then goes to the document's row, so its new state is read.
  const repaired = useRef<string | null>(null);
  const known = useRef<Set<string> | null>(null);
  const lost = () => !document.activeElement || document.activeElement === document.body;
  useEffect(() => {
    const id = repaired.current;
    if (id && !missingOf.get(id)?.original) {
      repaired.current = null;
      if (lost()) toggles.current.get(id)?.focus();
    }
  }, [missingOf]);
  useEffect(() => {
    const before = known.current;
    known.current = new Set(docs.map((d) => d.id));
    if (before?.size === 0 && docs.length && lost()) toggles.current.get((docs.find((d) => !before.has(d.id)) ?? docs[0]).id)?.focus();
  }, [docs]);
  const replaceFile = async (a: AssetRecord) => {
    if (busy) return;
    setBusy(true);
    // Noted before the chooser opens: the file can come back before its reply does.
    if (missingOf.get(a.id)?.original) repaired.current = a.id;
    // The button is disabled while the chooser is open, which drops its focus: it gets it back once enabled, if it is still there.
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const workspaceKey = getState().snapshot?.workspaceKey;
    try {
      const r = await api.project
        .locateAsset(a.id)
        .catch((e: Error): { ok: boolean; message?: string; entryId?: string; revision?: number } => ({ ok: false, message: e.message }));
      if (!r.ok && repaired.current === a.id) repaired.current = null;
      // A new file in this one's place is one step to undo, from its toast as on images.
      const undo =
        r.ok && r.entryId && r.revision !== undefined && workspaceKey
          ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey })
          : undefined;
      if (r.message) toast(r.message, r.ok ? 'info' : 'error', undo);
    } finally {
      setBusy(false);
      requestAnimationFrame(() => {
        if (from?.isConnected && lost()) from.focus();
      });
    }
  };
  const moveLinks = async (a: AssetRecord, to: string) => {
    const target = state.assets.assets[to];
    const uses = usesOf(a.id);
    // Named as the list names them, so two files with one name stay told apart here too.
    const from = labels.get(a.id) ?? nameOf(a);
    const into = target ? (labels.get(to) ?? nameOf(target)) : null;
    if (missingOf.get(to)?.original) return toast(words.noMove(into ?? `That ${words.noun}`, uses), 'error');
    const r = await commitOps([{ type: 'asset.replace', assetId: a.id, withAssetId: to }], words.moveStep(from));
    if (r) {
      setSwitching(null);
      // The uses are followed to the file that has them now (#6872): its row opens in their place, showing where it
      // plays, and takes focus. A search that would hide it is cleared first. This file's row closes to Not used.
      if (!listed.some((d) => d.id === to) && view.q) onView({ ...view, q: '' });
      showOpened.current = to;
      setOpen(to);
      followed.current = { from: a.id, to, before: [usage[a.id] ?? 0, usage[to] ?? 0], moved: false };
      toast(words.moved(uses, from, into ?? `the other ${words.noun}`), 'info', undoAction(r));
      requestAnimationFrame(() => toggles.current.get(to)?.focus({ preventScroll: true }));
    }
  };
  const remove = async (a: AssetRecord) => {
    const at = listed.findIndex((d) => d.id === a.id);
    const next = listed[at + 1] ?? listed[at - 1];
    const r = await commitOps([{ type: 'asset.remove', assetId: a.id }], `Remove ${nameOf(a)}`);
    if (r) {
      toast(`Removed ${nameOf(a)}.`, 'info', undoAction(r));
      // Focus moves to the next document (the one before, for the last), else to the empty tab's Add documents.
      requestAnimationFrame(() =>
        (
          (next && toggles.current.get(next.id)) ||
          document.querySelector<HTMLElement>('.doc-empty .asset-drop') ||
          document.querySelector<HTMLElement>('.file-find input') ||
          document.querySelector<HTMLElement>('.asset-add')
        )?.focus()
      );
    }
  };
  return (
    <section className="doc-list" aria-label={words.list}>
      {docs.length === 0 ? (
        // As every empty kind: a drop target that is also the chooser, under the head's own Add.
        <div className="asset-empty doc-empty">
          <button className={`asset-drop${over ? ' over' : ''}`} onClick={onAdd} disabled={adding}>
            <span className="asset-drop-icon">
              <EmptyIcon aria-hidden="true" />
            </span>
            <b>{words.add}</b>
            <span>Drop files here, or click to choose</span>
            <small>{words.formats}</small>
          </button>
          <p>{words.intro}</p>
        </div>
      ) : !listed.length ? (
        <NoFiles noun={`${words.noun}s`} view={view} onView={onView} />
      ) : (
        <ul>
          {listed.map((a) => {
            const used = usage[a.id] ?? 0;
            const uses = usesOf(a.id);
            const gone = missingOf.get(a.id)?.original;
            const expanded = open === a.id;
            // A video's file on the preview server, while there is one to show.
            const clip = video && !gone && typeof a.file === 'string' ? assetUrl(devUrl, a.file) : null;
            // Uses never move to a file whose own file is missing: they would play or go nowhere too. Offered in the
            // list's own order, searched for or not.
            const others = expanded
              ? sortAssets(
                  docs.filter((d) => d.id !== a.id && !missingOf.get(d.id)?.original),
                  view.sort
                )
              : [];
            const { editable, synced } = linkChanges(expanded && used > 0 ? placesOf(state, a.id) : []);
            const canSwitch = used > 0 && others.length > 0 && !synced;
            const inSwitch = expanded && canSwitch && switching?.id === a.id;
            const chosen = inSwitch ? others.find((d) => d.id === switching.to) : undefined;
            // A long list of files to choose from can be narrowed by name; the chosen one stays in it.
            const findable = inSwitch && others.length > FIND_AFTER;
            const findTerms = findable ? searchTerms(switching.find) : [];
            // What the words find; the chosen file stays listed first when they don't find it, as the choice it still is.
            const found = findTerms.length ? others.filter((d) => matchesSearch(d, findTerms)) : others;
            const offered = chosen && !found.includes(chosen) ? [chosen, ...found] : found;
            const total = uses.players + uses.links;
            return (
              <li key={a.id} className={`doc-item${expanded ? ' open' : ''}`} data-document={a.id}>
                <button
                  className="doc-toggle"
                  ref={(el) => {
                    if (el) toggles.current.set(a.id, el);
                    else toggles.current.delete(a.id);
                  }}
                  aria-expanded={expanded}
                  onClick={() => toggleRow(a.id, expanded)}
                >
                  <DisclosureMark />
                  {video ? (
                    <VideoThumb key={`${versionOf(a)}\n${clip}`} src={clip} onSize={sized(versionOf(a))} />
                  ) : (
                    <Icon aria-hidden="true" />
                  )}
                  <span className="doc-title">
                    <b>{labels.get(a.id)}</b>
                    <span className="doc-meta">{facts(a)}</span>
                    {/* Every row ends on whether the site links to it; a missing file leads that line, in words and the alert glyph. */}
                    <span className={`doc-state${gone ? ' gone' : used ? '' : ' unlinked'}`}>
                      {gone ? (
                        <>
                          <TriangleAlert aria-hidden="true" />
                          {/* A comma, not a dot: a narrow row breaks after it, and no line starts or ends on a separator. */}
                          <span className="doc-state-alert">File missing</span>,{' '}
                          {used ? `${words.used} ${words.howOften(uses)}`.replace(/(\d) /g, '$1\u00a0') : words.unused}
                        </>
                      ) : (
                        useLine(a)
                      )}
                    </span>
                  </span>
                </button>
                {expanded && !inSwitch && (
                  <div className="doc-body">
                    {gone && (
                      <div className="asset-note asset-missing" role="note">
                        <TriangleAlert aria-hidden="true" />
                        <div>
                          <span>
                            <b>File missing.</b> Choose the original file or a replacement to{' '}
                            {used ? words.restore(uses) : 'make it available again'}.
                          </span>
                          <div className="asset-missing-actions">
                            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void replaceFile(a)}>
                              <FileSearch /> Locate file…
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                    {/* The file itself: its name, a listen or a look, and a new file in its place. */}
                    <Field
                      label="Name"
                      hint={
                        <>
                          {words.file} <span className="doc-file">{documentFileName(a)}</span>
                        </>
                      }
                    >
                      <DraftInput
                        className="input sm"
                        value={typeof a.name === 'string' ? a.name : ''}
                        ariaLabel={`Name of ${nameOf(a)}`}
                        onCommit={(v) => {
                          const name = v.trim().slice(0, 120);
                          if (!name) return false;
                          if (name !== a.name) void applyOps([{ type: 'asset.update', assetId: a.id, name }], `Rename ${words.noun}`);
                        }}
                      />
                    </Field>
                    {clip && (
                      <VideoPlayer
                        key={`${versionOf(a)}\n${clip}`}
                        src={clip}
                        name={nameOf(a)}
                        away={busy || adding}
                        onSize={sized(versionOf(a))}
                      />
                    )}
                    {/* A recording can be heard before it is placed, from the preview's own copy of the site's files. */}
                    {kind === 'audio' && !gone && devUrl && typeof a.file === 'string' && (
                      <AudioPlayer
                        key={assetUrl(devUrl, a.file)}
                        src={assetUrl(devUrl, a.file) ?? ''}
                        name={nameOf(a)}
                        away={busy || adding}
                      />
                    )}
                    {/* A missing file is located from its note; a present one gets a new version here, and every use follows. */}
                    {!gone && (
                      <div className="doc-action">
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => void replaceFile(a)}
                          aria-describedby={used ? `doc-replace-${a.id}` : undefined}
                        >
                          <FileUp /> Replace file…
                        </button>
                        {used > 0 && (
                          <p className="asset-why" id={`doc-replace-${a.id}`}>
                            {words.replaced(uses)}
                          </p>
                        )}
                      </div>
                    )}
                    {/* Its uses, past a divider: where it plays, another file to play there instead, and taking it away. */}
                    <div className="doc-uses">
                      <DocumentPlaces state={state} assetId={a.id} headingId={`doc-places-${a.id}`} words={words} />
                      {/* The file chosen to switch to went missing or was removed, and it was the last one there was. */}
                      {!canSwitch && switching?.id === a.id && switching.lost && (
                        <p className="asset-why" role="status">
                          {switching.lost} There’s no other {words.noun} in Assets to switch to.
                        </p>
                      )}
                      {canSwitch && (
                        <div className="doc-action">
                          <button
                            className="btn btn-sm doc-switch-open"
                            onClick={() => startSwitch(a)}
                            aria-describedby={`doc-switch-hint-${a.id}`}
                          >
                            <Replace /> {words.switchOpen}
                          </button>
                          <p className="asset-why" id={`doc-switch-hint-${a.id}`}>
                            {words.switchHint(uses)}
                          </p>
                        </div>
                      )}
                      {/* Taking the file away, apart from the rest past its own divider. A used file is never removed, so
                          nothing is left playing or going nowhere: no dead button there, just when it can be. */}
                      <div className="doc-remove">
                        {used ? (
                          <p className="asset-why">
                            {synced
                              ? `A synced entry uses this ${words.noun}. To remove it, change that entry at its source, or detach the collection first.`
                              : words.keep(uses, canSwitch, editable)}
                          </p>
                        ) : (
                          <button className="btn btn-sm btn-danger" onClick={() => void remove(a)}>
                            <Trash2 /> Remove {words.noun}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {inSwitch && (
                  // One decision (#6872): the places that switch, the file to use there instead, heard or seen before it
                  // is chosen, and the switch itself. The row's own line above says which file they switch from.
                  <div
                    className="doc-body doc-switch"
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape') return;
                      // Escape in the Find field with words in it clears them first, as a search field does.
                      if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return;
                      e.stopPropagation();
                      stopSwitch(a);
                    }}
                  >
                    {/* First what switches: the uses of the file named just above, and how to change only one of them
                        (the images' Choose places…, here a place at a time). Then what they switch to. */}
                    <div className="doc-switch-scope">
                      <DocumentPlaces
                        state={state}
                        assetId={a.id}
                        headingId={`doc-switch-places-${a.id}`}
                        words={words}
                        heading={words.switching(uses)}
                      />
                      {total > 1 && editable && (
                        <p className="asset-why">
                          {total === 2 ? 'Both' : `All ${total}`} {kind === 'document' ? 'move' : 'switch'} together. To change only one,
                          open it from this list.
                        </p>
                      )}
                    </div>
                    <fieldset className="doc-choices">
                      <legend>
                        {words.legend(uses)}
                        <span className="sr-only"> of {nameOf(a)}</span>
                      </legend>
                      {findable && (
                        <div className={`search doc-choices-find${switching.find ? ' has-query' : ''}`}>
                          <Search />
                          <input
                            className="input"
                            type="search"
                            placeholder={`Find a ${words.noun}`}
                            value={switching.find}
                            onChange={(e) => {
                              const find = e.target.value;
                              setSwitching((sw) => sw && { ...sw, find });
                            }}
                            aria-label={`Find a ${words.noun} by name or file name`}
                          />
                        </div>
                      )}
                      {findTerms.length > 0 && found.length === 0 && (
                        <p className="asset-why" role="status">
                          No {chosen ? `other ${words.noun}` : words.noun} matches “{switching.find.trim()}”.
                        </p>
                      )}
                      <ul>
                        {offered.map((d) => {
                          const on = chosen?.id === d.id;
                          const src = kind !== 'document' && typeof d.file === 'string' ? assetUrl(devUrl, d.file) : null;
                          return (
                            <li key={d.id} className={`doc-choice${on ? ' on' : ''}`}>
                              <label>
                                <input
                                  type="radio"
                                  name={`doc-switch-${a.id}`}
                                  value={d.id}
                                  checked={on}
                                  onChange={() => choose(a, d.id)}
                                />
                                {video ? (
                                  <VideoThumb key={`${versionOf(d)}\n${src}`} src={src} onSize={sized(versionOf(d))} />
                                ) : (
                                  <Icon aria-hidden="true" />
                                )}
                                <span className="doc-title">
                                  <b>{labels.get(d.id)}</b>
                                  <span className="doc-meta">{facts(d)}</span>
                                  <span className={`doc-state${usage[d.id] ? '' : ' unlinked'}`}>{useLine(d)}</span>
                                </span>
                              </label>
                              {/* The chosen one plays here, so it is heard or seen before anything switches. */}
                              {on && video && src && (
                                <VideoPlayer
                                  key={`${versionOf(d)}\n${src}`}
                                  src={src}
                                  name={nameOf(d)}
                                  away={busy || adding}
                                  onSize={sized(versionOf(d))}
                                />
                              )}
                              {on && kind === 'audio' && src && <AudioPlayer key={src} src={src} name={nameOf(d)} away={busy || adding} />}
                            </li>
                          );
                        })}
                      </ul>
                    </fieldset>
                    {/* What will happen and the switch stay in view at the bottom however long the list above, as the image
                        picker's foot does: both files named, the one that plays now and the one that stays. */}
                    <div className="doc-switch-foot">
                      <p className="asset-why doc-switch-sum" id={`doc-switch-sum-${a.id}`} role="status">
                        {chosen ? (
                          <>
                            {words.willUse(uses, labels.get(chosen.id))} <span className="doc-from">{labels.get(a.id)}</span> stays in
                            Assets.
                          </>
                        ) : switching.lost ? (
                          `${switching.lost} ${words.choose(uses)}`
                        ) : (
                          words.choose(uses)
                        )}
                      </p>
                      <div className="doc-switch-actions">
                        <button
                          className="btn btn-sm btn-primary"
                          disabled={!chosen}
                          aria-describedby={`doc-switch-sum-${a.id}`}
                          onClick={() => chosen && void moveLinks(a, chosen.id)}
                        >
                          <Replace /> {words.commit(uses)}
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => stopSwitch(a)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Where the site links to a document or plays a video or a recording, under a heading: each place a row that goes there, as the image
 * details list theirs.
 */
function DocumentPlaces({
  state,
  assetId,
  headingId,
  words,
  heading
}: {
  state: ProjectState;
  assetId: string;
  headingId: string;
  words: (typeof FILE_WORDS)[keyof typeof FILE_WORDS];
  /** Its own heading in place of where the file is used, as the places that will switch to another file. */
  heading?: string;
}) {
  const places = placesOf(state, assetId);
  const file = places.reduce((n, p) => ({ players: n.players + p.count - p.links, links: n.links + p.links }), { players: 0, links: 0 });
  return (
    <section className="doc-places" aria-labelledby={headingId}>
      <h5 id={headingId}>{heading ?? words.places(file)}</h5>
      {places.length ? (
        <ul>
          {places.map((p) => {
            const Icon = PLACE_ICON[p.icon];
            const holds = words.inPlace({ players: p.count - p.links, links: p.links }, file);
            const inner = (
              <>
                <Icon aria-hidden="true" />
                {/* One run of text, so a narrow sidebar wraps it between words, never inside one. */}
                <span className="doc-place">
                  <span className="where">{p.where}</span>
                  {p.what && (
                    <>
                      <span className="sr-only">,</span> <span className="what">{p.what}</span>
                    </>
                  )}
                </span>
                {holds && (
                  <>
                    <span className="sr-only">,</span> <span className="times">{holds}</span>
                  </>
                )}
                {p.go && <ChevronRight className="go" aria-hidden="true" />}
              </>
            );
            return (
              <li key={p.key}>
                {p.go ? (
                  <button className="asset-use" onClick={p.go}>
                    {inner}
                  </button>
                ) : (
                  <span className="asset-use static">{inner}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="asset-why">{words.nowhere}</p>
      )}
    </section>
  );
}

interface Place {
  key: string;
  icon: 'page' | 'shell' | 'component' | 'post' | 'site';
  where: string;
  what?: string;
  count: number;
  /** How many of those are links to the file; the rest show or play it. */
  links: number;
  go?: () => void;
  /** It can be opened, but its link can't be changed there. */
  fixed?: true;
  /** In a synced entry: no change made here, a move of every link included, is accepted. */
  synced?: true;
}

/**
 * What the places a file is used allow: whether every one of them can be changed from its row (a theme component's own
 * link is shown but not opened), and whether a synced entry holds one, which keeps every link from being moved.
 */
export function linkChanges(places: readonly Place[]): { editable: boolean; synced: boolean } {
  return { editable: places.length > 0 && places.every((p) => p.go && !p.fixed), synced: places.some((p) => p.synced) };
}

/** Said when a component's design was to be shown and it can no longer be changed here (removed meanwhile). */
const GONE = 'That component can no longer be changed here.';

/**
 * Selects an element where an image is used: on its page, in the shared part that shows it, or in a component's
 * design, opened in Component Studio. For a placed component's image, the inspector opens the field it is in: in a
 * gallery or team, that row, opened.
 */
const revealUse =
  (owner: OwnerRef, nodeId: string, field?: UseField, label = 'That image') =>
  () => {
    if (owner.kind === 'page') selectPage(owner.id);
    else if (owner.kind === 'template') openLayout(owner.id);
    // A role that can't open the layout has been told why.
    else if (owner.kind === 'archive' && !showArchiveLayout(owner.id)) return;
    else if (owner.kind === 'component' && !openComponentStudio(owner.id)) return toast(GONE, 'info');
    else if (owner.kind === 'shell' && !goToShellPart(owner.id, nodeId)) return toast(`No page shows the shared ${owner.id}.`, 'info');
    const opening = getState().snapshot?.workspaceKey;
    setState({
      selection: { owner, instancePath: [], nodeId },
      rightTab: 'inspect',
      dockOpen: true,
      ...(field && opening ? { inspectorFocus: inspectorFocusRequest({ opening, owner, nodeId, ...field, label }) } : {})
    });
  };

/** Frames to wait for the Inspector to show what a component's starting value opened, before giving up quietly. */
const OVERVIEW_FRAMES = 60;

/**
 * Names for elements that share one in a place: "Audio player 1", "Audio player 2", by their order on the page (#6872).
 * The number is counted over every element there, not only those using one file, so a player keeps it before and after
 * its recording is switched, and two players listed for one file are told apart. An element is numbered only when
 * another on its page goes by the same name, its own or its kind's.
 */
function sameNamedApart(state: ProjectState, tree: NodeTree): Map<string, string> {
  const order = new Set<string>();
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n || order.has(id)) return;
    order.add(id);
    for (const list of childLists(n)) list.ids.forEach(walk);
  };
  tree.rootIds.forEach(walk);
  const named = [...order].map((id) => ({ id, name: displayName(state, tree.nodes[id]) }));
  const counts = new Map<string, number>();
  for (const { name } of named) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const { id, name } of named) {
    if ((counts.get(name) ?? 0) < 2) continue;
    const k = (seen.get(name) ?? 0) + 1;
    seen.set(name, k);
    out.set(id, `${name} ${k}`);
  }
  return out;
}

/**
 * Where a component's starting image or link is changed, in Component Studio: the element of its design whose image
 * (or link, for a document) shows the property, with that field in its Content focused. When no one element shows it
 * that way (a list's starting rows, a property nothing shows, several properties at once), the component with nothing
 * selected and, for a managed one, its Properties opened.
 */
const openComponentDefaults =
  (definitionId: string, prop?: string, content: 'image' | 'link' = 'image', part?: string) =>
  () => {
    if (!openComponentStudio(definitionId)) return toast(GONE, 'info');
    const s = getState();
    const def = s.snapshot?.state.components[definitionId];
    const nodeId = def && prop ? defaultEditorNode(def, prop, content, part) : null;
    setState({ selection: nodeId ? { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId } : null });
    if (def?.kind !== 'managed') return;
    const opening = s.snapshot!.workspaceKey;
    const field = prop ? `[data-field="${CSS.escape(prop)}"][data-content="${content}"]` : '';
    let frames = 0;
    const step = () => {
      const now = getState();
      // Gone elsewhere meanwhile (another component, another part selected, another project): nothing more opens.
      if (
        now.snapshot?.workspaceKey !== opening ||
        now.definitionMode?.definitionId !== definitionId ||
        (now.selection?.nodeId ?? null) !== nodeId
      )
        return;
      if (nodeId) {
        if (document.querySelector(`#dock-panel-inspect ${field}`))
          return openSection('def-content', { focus: `${field} :is(input, select, textarea, button)` });
        // Content shows its fields only while open: opened on the way.
        openSection('def-content', { scroll: false });
      } else if (document.querySelector('#dock-panel-inspect .insp-part-list')) return openSection('def-properties');
      if (++frames < OVERVIEW_FRAMES) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

/** Whether a component's design and starting values can be changed in Component Studio: the project's own. */
const editable = (state: ProjectState, definitionId: string) => state.components[definitionId]?.owner === 'project';

/** Where a use in an element or a component goes: that element (in Component Studio for a design), or where the
 *  component's starting value is changed. None for a theme component's, which can't be changed. */
function goToPlace(
  state: ProjectState,
  p: Pick<PlaceLabel, 'at' | 'field' | 'what' | 'definitionId' | 'prop' | 'part' | 'post'>
): (() => void) | undefined {
  if (p.at) return revealUse(p.at.owner, p.at.nodeId, p.field, p.what);
  const post = p.post;
  // An alt text check of an entry's featured image or picture field opens the entry at the control for its words (#3115).
  if (post?.field || post?.value)
    return () => void openEntryField(post.collectionId, post.entryId, post.field ?? 'title', undefined, undefined, post.value);
  if (post) return () => void openPost(post.collectionId, post.entryId, post.n);
  return p.definitionId && editable(state, p.definitionId) ? openComponentDefaults(p.definitionId, p.prop, 'image', p.part) : undefined;
}

/**
 * Where Show goes for one use of an image: its element and field (in Component Studio for a component's design), where
 * a component's starting image is changed, its page's settings, or Site settings at the site's own picture.
 */
export function showUse(state: ProjectState, u: ImageUseRow): (() => void) | undefined {
  if (u.at || u.definitionId || u.post) return goToPlace(state, u);
  if (u.setting === 'site')
    return () => void openSiteSettings(u.target?.kind === 'site' && isSiteDetailsField(u.target.field) ? u.target.field : 'socialImage');
  const pageId = u.setting?.pageId;
  return pageId ? () => showPageSettings(pageId) : undefined;
}

/** A page's sharing image is changed in its settings: the page is selected with the Inspector open, whichever view
 *  was showing (the AI is the right panel's default, #696), in Preview as in Edit. */
function showPageSettings(pageId: string) {
  selectPage(pageId, null);
  setState({ rightTab: 'inspect', dockOpen: true });
}

/** For a use in a theme component, whose design and starting values can't be changed: how it is changed instead. */
function changeHint(state: ProjectState, u: ImageUseRow): string | undefined {
  return u.definitionId && !editable(state, u.definitionId) ? 'Part of the theme: change it with Replace everywhere' : undefined;
}

/** What a use's button says it does: shows the element, or opens the component its starting image belongs to. */
const showLabel = (state: ProjectState, u: Pick<PlaceLabel, 'at' | 'definitionId' | 'what' | 'where'>) =>
  !u.at && u.definitionId
    ? `Open ${state.components[u.definitionId]?.name ?? u.where} in Component Studio`
    : `Show ${u.what} on ${u.where}`;

/** Every place a document is linked from, or a video plays, by the same rules as the engine's usage count. */
export function placesOf(state: ProjectState, assetId: string): Place[] {
  const kind = state.assets.assets[assetId]?.kind;
  // A video or a recording is played by an ID alone, the value a replacement moves: with other keys it is no player.
  const holds =
    kind === 'video' || kind === 'audio'
      ? (v: object) => audioAssetId(v) === assetId
      : (v: object) => (v as { assetId?: unknown }).assetId === assetId;
  const count = (v: unknown): number => {
    if (Array.isArray(v)) return v.reduce<number>((n, x) => n + count(x), 0);
    if (!v || typeof v !== 'object') return 0;
    let n = holds(v) || (isDocumentLink(v) && v.target === assetId) ? 1 : 0;
    for (const x of Object.values(v)) n += count(x);
    return n;
  };
  const linksIn = (v: unknown): number => {
    if (!v || typeof v !== 'object') return 0;
    let n = isDocumentLink(v) && v.target === assetId ? 1 : 0;
    for (const x of Object.values(v)) n += linksIn(x);
    return n;
  };
  const word = kind === 'document' ? 'link' : kind === 'video' ? 'video' : kind === 'audio' ? 'recording' : 'image';
  const out: Place[] = [];
  for (const t of allTrees(state)) {
    // Read once a tree uses the file: the names that tell its same-named elements apart.
    let apart: Map<string, string> | null = null;
    for (const n of Object.values(t.tree.nodes)) {
      const c = count(n);
      if (!c) continue;
      apart ??= sameNamedApart(state, t.tree);
      const what = apart.get(n.id) ?? displayName(state, n);
      const links = linksIn(n);
      const key = `${t.owner.kind}/${t.owner.id}/${n.id}`;
      if (t.owner.kind === 'page') out.push({ key, icon: 'page', where: t.label, what, count: c, links, go: revealUse(t.owner, n.id) });
      else if (t.owner.kind === 'shell')
        out.push({ key, icon: 'shell', where: `Shared ${t.label.toLowerCase()}`, what, count: c, links, go: revealUse(t.owner, n.id) });
      else if (t.owner.kind === 'archive')
        out.push({
          key,
          icon: 'page',
          where: t.label,
          what,
          count: c,
          links,
          // With its archive pages turned off, the layout has nowhere to be shown.
          ...(hasArchivePages(state.collections[t.owner.id].settings) ? { go: revealUse(t.owner, n.id) } : {})
        });
      else if (t.owner.kind === 'template')
        out.push({ key, icon: 'page', where: t.label, what, count: c, links, go: revealUse(t.owner, n.id) });
      else
        out.push({
          key,
          icon: 'component',
          where: `${t.label} design`,
          what,
          count: c,
          links,
          ...(editable(state, t.owner.id) ? { go: revealUse(t.owner, n.id) } : {})
        });
    }
  }
  for (const d of Object.values(state.components)) {
    const c = count(d.properties);
    // One property's starting value opens where that is changed (for an object property, the one field holding it);
    // several, the component's Properties.
    const props = Object.keys(d.properties).filter((k) => count(d.properties[k]));
    const one = props.length === 1 ? d.properties[props[0]] : undefined;
    const parts = one?.type === 'object' ? Object.keys(one.fields).filter((f) => count(one.default?.[f]) + count(one.fields[f])) : [];
    const go = openComponentDefaults(d.id, one ? props[0] : undefined, 'link', parts.length === 1 ? parts[0] : undefined);
    if (c)
      out.push({
        key: `default/${d.id}`,
        icon: 'component',
        where: `${d.name} default`,
        what: `Starting ${word} for new copies`,
        count: c,
        links: linksIn(d.properties),
        ...(editable(state, d.id) ? { go } : {})
      });
  }
  for (const p of Object.values(state.pages)) {
    const c = count(p.seo) + (p.seo.socialImage === assetId ? 1 : 0);
    if (c)
      out.push({
        key: `seo/${p.id}`,
        icon: 'page',
        where: p.title,
        what: 'Sharing image',
        count: c,
        links: 0,
        go: () => showPageSettings(p.id)
      });
  }
  for (const collectionId of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[collectionId];
    for (const v of collectionAssetValues(collection, orderedEntries(collection))) {
      const c = count(v.value);
      if (!c) continue;
      const { entry } = v;
      // A field's default is in no one entry, and Collection settings has no editor for it: it is listed only.
      if (!entry) {
        out.push({
          key: `field/${collectionId}/${v.name}`,
          icon: 'post',
          where: `${collection.settings.name} default`,
          what: `${v.field.label}: starting ${word} for new entries`,
          count: c,
          links: linksIn(v.value)
        });
        continue;
      }
      // A synced entry is changed at its source, and the writer shows, but can't edit, text holding a download.
      const synced = isReadOnlyCollection(collection);
      const fixed = synced || (!v.field && articleProblem(entry.body) !== null);
      out.push({
        key: `entry/${collectionId}/${entry.id}/${v.name ?? ''}`,
        icon: 'post',
        where: entry.title || entry.id,
        what: v.field?.label ?? 'In the text',
        count: c,
        links: linksIn(v.value),
        go: () => void openPost(collectionId, entry.id),
        ...(fixed ? { fixed: true as const } : {}),
        ...(synced ? { synced: true as const } : {})
      });
    }
  }
  // The site's own pictures are in Site settings' Site details, each at its field (#2894).
  if (state.site.favicon === assetId)
    out.push({
      key: 'favicon',
      icon: 'site',
      where: 'Site',
      what: 'Browser tab icon',
      count: 1,
      links: 0,
      go: () => void openSiteSettings('favicon')
    });
  if (state.site.socialImage === assetId)
    out.push({
      key: 'social',
      icon: 'site',
      where: 'Site',
      what: 'Sharing image',
      count: 1,
      links: 0,
      go: () => void openSiteSettings('socialImage')
    });
  if (state.site.identity?.logo === assetId)
    out.push({
      key: 'logo',
      icon: 'site',
      where: 'Site',
      what: 'Publisher logo',
      count: 1,
      links: 0,
      go: () => void openSiteSettings('logo')
    });
  // The redirects that lead to a document (#6465), each opened at its row in Site settings.
  for (const r of documentRedirects(state, assetId))
    out.push({
      key: `redirect/${r.from}`,
      icon: 'site',
      where: 'Redirect',
      what: `From ${r.from}`,
      count: 1,
      links: 1,
      go: () => void openSiteSettings(null, { section: 'site-redirects', control: `[data-from="${CSS.escape(r.from)}"] .so-redirect-edit` })
    });
  return out;
}

const PLACE_ICON = { page: FileText, shell: PanelTop, component: Component, site: Globe, post: Newspaper };

/**
 * Whether the photo shown records where it was taken, asked for each time a photo is shown or its file changes.
 * An answer that arrives after another photo is shown is dropped.
 */
function useRecordsLocation(a: AssetRecord | null): boolean {
  const [answer, setAnswer] = useState<{ key: string; location: boolean } | null>(null);
  const id = a?.kind === 'image' ? a.id : null;
  const key = id && `${id}:${a!.file}`;
  useEffect(() => {
    if (!id || !key) return;
    let live = true;
    api.project
      .photoMetadata(id)
      .then((r) => live && setAnswer({ key, location: !!r?.location }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, key]);
  return !!key && answer?.key === key && answer.location;
}

/**
 * What a web-sized copy of a large JPEG or PNG would be (see WebCopyPlan), asked for each time such a picture is
 * shown or its file changes. Undefined while unknown.
 */
function useWebCopyPlan(a: AssetRecord | null, opening: string, originalMissing: boolean): WebCopyPlan | undefined {
  const [answer, setAnswer] = useState<{ key: string; plan: WebCopyPlan } | null>(null);
  const eligible = a?.kind === 'image' && a.bytes > LARGE && (a.mime === 'image/jpeg' || a.mime === 'image/png');
  const id = eligible ? a.id : null;
  // Asked again when the original comes back (Locate file) or the project is opened again.
  const key = id && `${opening}:${id}:${a!.file}:${a!.hash}:${originalMissing ? 'missing' : 'here'}`;
  useEffect(() => {
    if (!id || !key) return;
    let live = true;
    api.project
      .webCopyPlan(id)
      .then((plan) => live && setAnswer({ key, plan }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, key]);
  // Undefined while the answer is on its way, so the details never flash the advice for when no copy can be made.
  if (!key) return null;
  return answer?.key === key ? answer.plan : undefined;
}

/** Words as a field holds them, compared: line breaks as a textarea gives them, without the spaces around them. */
const lineText = (t: string) => t.replace(/\r\n?/g, '\n').trim();

/** The most images selected at once (#4636): Select all, Convert… and Remove each work on up to this many. */
const BATCH_CAP = 100;

/** `narrow`: the sidebar is drawn under 240px wide, so the header drops the image count. */
export function AssetsPanel({ narrow }: { narrow: boolean }) {
  const snap = useStore((s) => s.snapshot);
  // Use in AI chat, only while AI features are on (#3385).
  const aiOn = useStore(aiFeaturesOn);
  const runtime = useStore((s) => s.runtime);
  // Where Place on page puts the image follows the page, its selection and the editing mode.
  useStore((s) => s.selection);
  useStore((s) => s.pageId);
  useStore((s) => s.mode);
  useStore((s) => s.definitionMode);
  const assetSort = useStore((s) => s.assetSort);
  const [placing, setPlacing] = useState(false);
  // A second click while the first placement is on its way places nothing more.
  const placingNow = useRef(false);
  const [over, setOver] = useState(false);
  const dragDepth = useRef(0);
  const [selected, setSelected] = useState<string | null>(null);
  // Images selected to put in a group or take out of one (#4223), by ID, in the order they were picked; null while a
  // click on an image opens its details.
  const [picking, setPicking] = useState<string[] | null>(null);
  // The group the images selected are being put in (#5984): held here, so a search or a filter changing which images
  // show never changes it. It starts as the group shown, if any, each time selecting starts.
  const [dest, setDest] = useState('');
  // Said in place of the count for a moment: why a click selected nothing more (#4636).
  const [pickNote, setPickNote] = useState<string | null>(null);
  // What a toast's Add to a group runs: set on every render, so it acts on the panel as it is then.
  const selectImported = useRef<(ids: string[], opening: string) => void>(() => {});
  const [replacing, setReplacing] = useState(false);
  // Where the files shown come from (#4644): the project's library, or a connected media host by its ID. Kept per
  // project when the author chooses it; a request to show a library file shows the library without changing what is kept.
  const projectId = snap?.state.manifest.projectId ?? '';
  const remoteShell = useStore(isRemoteShell);
  const mediaHosts = useMediaHosts(remoteShell ? undefined : snap?.workspaceKey);
  const [source, setSource] = useState(() => rememberedSource(projectId));
  const sourceNow = useRef(source);
  sourceNow.current = source;
  useEffect(() => setSource(rememberedSource(projectId)), [projectId]);
  const [connecting, setConnecting] = useState<string | null>(null);
  const chooseSource = (to: string) => {
    if (projectId) rememberSource(projectId, to);
    // A project image's details (open beside the widened grid) give way to the source chosen, which is then shown.
    setSelected(null);
    setSource(to);
  };
  // A connection kept as the source but no longer listed (removed elsewhere) gives way to the library, for good.
  const shownSource = sourceShown(source, mediaHosts.connections);
  useEffect(() => {
    if (source !== shownSource && projectId) {
      rememberSource(projectId, PROJECT_SOURCE);
      setSource(PROJECT_SOURCE);
    }
  }, [source, shownSource, projectId]);
  // A drag over one source never carries over to the other.
  useEffect(() => {
    dragDepth.current = 0;
    setOver(false);
  }, [shownSource]);
  const replaceSession = useRef(0);
  const replacingNow = useRef(false);
  const [q, setQ] = useState('');
  const [pickQ, setPickQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'unused' | 'missing' | 'unchecked'>('all');
  // The kind of picture shown while browsing. Picking a replacement shows every kind.
  const [format, setFormat] = useState<ImageFormat>('all');
  // Each file tab's own search and order.
  const [fileViews, setFileViews] = useState<Partial<Record<Section, FileView>>>({});
  const viewOf = (s: Section) => fileViews[s] ?? FILE_VIEW;
  const setView = (s: Section) => (view: FileView) => setFileViews((all) => ({ ...all, [s]: view }));
  // Where the grid was when a search began (the first tile in view there is its Tab stop on return), to go back to
  // once it is cleared, while the grid would otherwise be the same (`key`); and the place the clearing now being drawn
  // goes back to.
  const beforeSearch = useRef<Partial<Record<'browse' | 'pick', GridSpot & { key: string }>>>({});
  const resumeAt = useRef<GridSpot | null>(null);
  const [importing, setImporting] = useState(false);
  // As drawn now, for a menu opened before an import began (a file dropped on it).
  const importingNow = useRef(importing);
  importingNow.current = importing;
  const [fontLibrary, setFontLibrary] = useState(false);
  // Import from URL, with the addresses it opens on (#3283).
  const [urlImport, setUrlImport] = useState<{ opening: string; draft: UrlImportDraft } | null>(null);
  // The addresses in it when it was last closed, for this project: it opens on them again, so closing loses nothing.
  const urlKept = useRef<{ opening: string; text: string } | null>(null);
  // Stock photos (#5205), open for the project opening it was opened in.
  const [stock, setStock] = useState<string | null>(null);
  const openStock = () => {
    const snapNow = getState().snapshot;
    const opening = snapNow?.workspaceKey;
    // Nothing to download a photo for: the project takes no images now.
    if (snapNow?.readOnly) return toast(`Images can’t be added: ${snapNow.readOnly.reason.replace(/\.$/, '')}.`, 'error');
    if (pasting.current) return toast('Pasted images are still being added. Try again once they’re in Assets.', 'info');
    if (opening) setStock(opening);
  };
  /** The download or staging under way for a paste (#4641), released if the project goes meanwhile. */
  const pasting = useRef<{ batch: string | null; opening: string } | null>(null);
  const openUrlImport = () => {
    const opening = getState().snapshot?.workspaceKey;
    const kept = urlKept.current;
    const text = kept && kept.opening === opening ? kept.text : '';
    // A paste is an import of its own, from its download to its review: the dialog waits for it (#4641).
    if (pasting.current) return toast('Pasted images are still being added. Try again once they’re in Assets.', 'info');
    if (opening) setUrlImport({ opening, draft: { text, problems: [] } });
  };
  // Import from URL asked for from Import or the command menu (#5458): opened once Assets shows, in its own project.
  const urlAsk = useStore((s) => (s.toolRequest?.tool === 'picture-url' ? s.toolRequest : null));
  useEffect(() => {
    if (!urlAsk) return;
    setState({ toolRequest: null });
    if (urlAsk.opening === getState().snapshot?.workspaceKey && !importingNow.current) openUrlImport();
  }, [urlAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  // Files are being written: only once the author has confirmed what comes in, never while they review it.
  const [adding, setAdding] = useState(false);
  const [section, setSection] = useState<Section>('images');
  // Grid, List or Compact (#4637), kept for each project: a project opened in this panel shows its own from the first
  // frame drawn for it, never the last project's.
  const [viewKept, setViewKept] = useState(() => ({ projectId, view: rememberedAssetView(projectId) }));
  let view = viewKept.view;
  if (viewKept.projectId !== projectId) {
    view = rememberedAssetView(projectId);
    setViewKept({ projectId, view });
  }
  const viewMenu = useMenu();
  // Stock photos and Import from URL, from the head's one button for images from the web.
  const webMenu = useMenu();
  // Widened over the canvas (#4637): the editor lays the panel out from the left rail to the right side.
  const wide = useStore(assetsExpandedShown);
  // The grid's one Tab stop: the tile focused last, while it is still shown.
  const [activeTile, setActiveTile] = useState<string | null>(null);
  // Each image's record as its tile last drew it, handed on again while what the tile shows of it is unchanged.
  const tileRecords = useRef(new Map<string, AssetRecord>());
  // Where the grid was scrolled when an image's details opened, so Back returns to the same view; and the frame that
  // starts the details at their top.
  const browseScroll = useRef(0);
  const detailsTop = useRef(0);
  // The images view's scroll container, in browsing and in Replace everywhere alike.
  const bodyRef = useRef<HTMLDivElement>(null);
  // Widened, an image's details scroll on their own beside the grid (#5229).
  const detailsRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  // Where the fields were in the details pane as the author stepped to another image, while they were in view.
  const fieldsAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = fieldsAt.current;
    fieldsAt.current = null;
    const pane = detailsRef.current;
    const fields = pane?.querySelector('.asset-fields');
    if (at === null || !pane || !fields) return;
    pane.scrollTop += fields.getBoundingClientRect().top - pane.getBoundingClientRect().top - at;
  }, [selected]);
  // The grid draws only the rows in and near its view (#973): it puts a tile out of view in the page when asked, and
  // keeps the rows it measured for each of its two uses, so the grid drawn again on Back starts from them.
  const gridApi = useRef<WindowedGridApi | null>(null);
  const browseMeasures = useRef(gridMeasures());
  const pickMeasures = useRef(gridMeasures());
  // A search's rows are measured apart, so the ones measured without it still say how far down the grid goes.
  const searchMeasures = useRef(gridMeasures());
  // The images the grid shows, as last drawn: what a tile wanted after a later frame is looked up in.
  const shownNow = useRef<AssetRecord[]>([]);
  /**
   * An image's tile, put in the page first when it is out of view; `scrollTop` moves the grid there before. Null when
   * the grid does not show it.
   */
  const tileFor = (id: string, scrollTop?: number): HTMLElement | null => {
    const find = () => document.querySelector<HTMLElement>(`[data-asset="${CSS.escape(id)}"]`);
    const i = shownNow.current.findIndex((a) => a.id === id);
    if (scrollTop === undefined && (find() || i < 0)) return find();
    if (i >= 0 && gridApi.current) gridApi.current.reveal(i, scrollTop === undefined ? undefined : { scrollTop });
    else if (scrollTop !== undefined && bodyRef.current) bodyRef.current.scrollTop = scrollTop;
    return find();
  };
  // The tile to keep in view when the view or the panel's width changes: once the grid has been drawn the new way.
  const densityAnchor = useRef<string | null>(null);
  // Escape puts a widened panel back in the sidebar from the editor's keys (Editor.tsx): the picture in view stays in view.
  const keepNow = useRef<() => void>(() => {});
  useEffect(() => beforeAssetsCollapse(() => keepNow.current()), []);
  useEffect(() => {
    const id = densityAnchor.current;
    densityAnchor.current = null;
    if (!id) return;
    const frame = requestAnimationFrame(() => tileFor(id)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [view, wide]); // eslint-disable-line react-hooks/exhaustive-deps
  // Widened, the image whose details show stays in view beside them: as they open (the grid narrows to make room) and as
  // the panel widens with them open.
  useEffect(() => {
    if (!wide || !selected) return;
    const frame = requestAnimationFrame(() => tileFor(selected)?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [wide, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  // With too little room for both, the details take the grid's place (AssetsPanel.css): the focus goes with them to
  // Close, as they open there or as the room narrows under them, rather than staying on a tile no longer drawn.
  useEffect(() => {
    const split = splitRef.current;
    if (!wide || !selected || !split) return;
    const observer = new ResizeObserver(() => {
      const main = split.querySelector<HTMLElement>('.asset-split-main');
      const at = document.activeElement;
      if (main && !main.getClientRects().length && (!at || at === document.body || main.contains(at)))
        split.querySelector<HTMLElement>('.asset-close')?.focus();
    });
    observer.observe(split);
    return () => observer.disconnect();
  }, [wide, selected]);
  const [nameError, setNameError] = useState<string | null>(null);
  const [allPlaces, setAllPlaces] = useState(false);
  // Replacing in some places: the uses ticked (by key) and the image picked for them. Null: every place, as picked.
  const [choosing, setChoosing] = useState<{ chosen: string[]; pick: string | null } | null>(null);
  // The replacements whose alt text checks are unfinished, shown with both images while each change stands (#1864).
  const altReviews = useStore((s) => s.altReviews);
  const searchRef = useRef<HTMLInputElement>(null);
  const [fixing, setFixing] = useState(false);
  const storage = useProjectStorage();
  const [freeing, setFreeing] = useState(false);
  // Free up space belongs to the project it was opened for.
  const opening = snap?.workspaceKey;
  useEffect(() => setFreeing(false), [opening]);
  useEffect(() => {
    setFormat('all');
    setFileViews({});
    beforeSearch.current = {};
  }, [opening]);
  const assetsDoc = snap?.state.assets.assets;
  // Images whose files are not in the project folder: their uses stay, and the details offer to bring the files back.
  const missingAssets = snap?.missingAssets;
  const missingOf = useMemo(() => new Map((missingAssets ?? []).map((m) => [m.assetId, m])), [missingAssets]);
  // Images whose original file is missing: nothing can be converted from them.
  const noOriginal = useMemo(() => new Set((missingAssets ?? []).filter((m) => m.original).map((m) => m.assetId)), [missingAssets]);
  // Images and fonts are listed apart: a font is never shown, picked or replaced as a picture.
  const assets = useMemo(
    () =>
      sortAssets(
        Object.values(assetsDoc ?? {}).filter((a) => a?.kind === 'image'),
        assetSort
      ),
    [assetsDoc, assetSort]
  );
  // The series shown while browsing, and while picking a replacement: the picker opens on every series, so a
  // series chosen to browse never hides the image wanted in its place.
  const browseSeries = useAssetSeries(assets, opening);
  const pickSeries = useAssetSeries(assets, opening);
  // The author's group shown (#4223), the same way: picking a replacement starts with every group.
  const browseGroup = useAssetGroup(assets, opening);
  const pickGroup = useAssetGroup(assets, opening);
  // Selecting belongs to the project it began in; an image removed meanwhile (undone, deleted elsewhere) drops out.
  useEffect(() => setPicking(null), [opening]);
  useEffect(() => {
    setPicking((p) =>
      p && assetsDoc && p.some((id) => !Object.hasOwn(assetsDoc, id)) ? p.filter((id) => Object.hasOwn(assetsDoc, id)) : p
    );
  }, [assetsDoc]);
  // A new search, sort, series or filter shows its results from the first one, never from partway down, and Tab
  // enters them at the first result too. A search cleared goes back to where the grid was before it.
  const browseWords = searchTerms(q).join(' ');
  const pickWords = searchTerms(pickQ).join(' ');
  useEffect(() => {
    const at = resumeAt.current;
    resumeAt.current = null;
    // The image in that place now: one renamed during the search may have moved away, and Tab must not follow it.
    setActiveTile((at && shownNow.current[at.first]?.id) || null);
    const body = bodyRef.current;
    if (!body) return;
    const top = at?.top ?? 0;
    body.scrollTop = top;
    if (!at) return;
    // The whole grid is laid out again by the next frame, tall enough to go that far down.
    const frame = requestAnimationFrame(() => {
      body.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [browseWords, pickWords, filter, format, browseSeries.key, pickSeries.key, browseGroup.key, pickGroup.key, assetSort]);
  const assetUsage = snap?.assetUsage;
  /** What tells apart each image whose name another image has, compared as the AI chat compares names. */
  const sameNames = useMemo(() => sameNameLabels(assets, assetUsage ?? {}, (a) => nameOf(a).toLowerCase()), [assets, assetUsage]);
  const fonts = useMemo(
    () =>
      Object.values(assetsDoc ?? {})
        .filter(isValidFontAsset)
        .sort((a, b) => fontLabel(a).localeCompare(fontLabel(b))),
    [assetsDoc]
  );
  const documents = useMemo(() => (snap ? libraryDocuments(snap.state) : []), [snap]);
  const recordings = useMemo(() => (snap ? libraryAudio(snap.state) : []), [snap]);
  // The document "Open in Assets" asked for, until the list has opened it.
  const [shownDocument, setShownDocument] = useState<string | null>(null);
  const revealed = useCallback(() => setShownDocument(null), []);
  const videos = useMemo(() => (snap ? libraryVideos(snap.state) : []), [snap]);
  // A tab emptied of files has no search box to show its search in, so the next file added is not hidden by it.
  const emptied = [!videos.length && 'videos', !fonts.length && 'fonts', !documents.length && 'documents', !recordings.length && 'audio']
    .filter(Boolean)
    .join(' ');
  useEffect(() => {
    setFileViews((all) => {
      const stale = (emptied.split(' ') as Section[]).filter((s) => all[s]?.q);
      return stale.length ? { ...all, ...Object.fromEntries(stale.map((s) => [s, { ...all[s]!, q: '' }])) } : all;
    });
  }, [emptied]);
  // The video "Open in Assets" asked for, until the list has opened it.
  const [shownVideo, setShownVideo] = useState<string | null>(null);
  const videoRevealed = useCallback(() => setShownVideo(null), []);
  // The recording "Open in Assets" asked for, until the list has opened it.
  const [shownAudio, setShownAudio] = useState<string | null>(null);
  const audioRevealed = useCallback(() => setShownAudio(null), []);
  // The font "Open in Assets" asked for (a missing file in Project health or an export), until its family has opened.
  const [shownFont, setShownFont] = useState<string | null>(null);
  const fontRevealed = useCallback(() => setShownFont(null), []);
  const sel = selected && assetsDoc ? (assetsDoc[selected] ?? null) : null;
  // Widening is for the project's images, and an image's details open beside them there (#5229). Replace, choosing
  // places, another kind's tab or a media host's files go back to the sidebar, and offer no Expand.
  const hostShown =
    !remoteShell && !choosing && !picking && shownSource !== PROJECT_SOURCE && !!mediaHosts.connections?.some((c) => c.id === shownSource);
  const widens = !replacing && !choosing && section === 'images' && !hostShown;
  // The project's file open here is offered first in an image field's chooser while its details stay open, and no
  // longer once they close or the panel goes (lib/open-asset).
  const openId = sel && !hostShown && !picking ? sel.id : null;
  useEffect(() => {
    setOpenAsset(openId);
    return () => setOpenAsset(null);
  }, [openId]);
  useEffect(() => {
    if (wide && !widens) setState({ assetsExpanded: null });
  }, [wide, widens]);
  const recordsLocation = useRecordsLocation(sel);
  const webPlan = useWebCopyPlan(sel, snap?.workspaceKey ?? '', originalUnusable(sel ? missingOf.get(sel.id) : undefined));
  const [copying, setCopying] = useState(false);
  // The image Crop and rotate is open on, as it was when the dialog opened, and the project it is in (#1932).
  const [cropping, setCropping] = useState<{ asset: AssetRecord; opening: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState<{ asset: AssetRecord; opening: string } | null>(null);
  const [convertBusy, setConvertBusy] = useState(false);
  /** Why the last conversion left the image as it was, shown in the dialog until another format is chosen or it closes. */
  const [convertError, setConvertError] = useState<string | null>(null);
  // The dialog is for the picture it opened on: one that has changed since (relinked, undone, removed, another opening)
  // closes it, so it never offers to convert what is no longer there.
  const convertingNow = converting && snap?.state.assets.assets[converting.asset.id];
  const convertingGone =
    !!converting &&
    (snap?.workspaceKey !== converting.opening ||
      convertingNow?.file !== converting.asset.file ||
      convertingNow?.hash !== converting.asset.hash);
  useEffect(() => {
    if (convertingGone && !convertBusy) setConverting(null);
  }, [convertingGone, convertBusy]);
  useEffect(() => setConvertError(null), [converting]);
  // Convert… for the images selected (#4636): the images as they were when it opened, and the project then. `batchRun`
  // names the run going on: Stop, another project and the panel going away each start a new one, which the run going
  // on reads before each image and after each answer, so it stops there and says nothing more.
  const [batchConvert, setBatchConvert] = useState<{ assets: AssetRecord[]; opening: string } | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ at: number; total: number } | null>(null);
  const batchRun = useRef(0);
  // The run Stop was pressed in: it ends after the image on its way, and says what it converted.
  const batchStop = useRef(0);
  // Remove for the images selected, while its one change is on its way.
  const [removingPicks, setRemovingPicks] = useState(false);
  useEffect(() => {
    batchRun.current++;
    setBatchConvert(null);
    setBatchProgress(null);
  }, [snap?.workspaceKey]);
  useEffect(() => () => void batchRun.current++, []);
  // A project closed or opened again meanwhile closes the dialog: its image is no longer this one.
  useEffect(() => {
    if (cropping && snap?.workspaceKey !== cropping.opening) setCropping(null);
  }, [cropping, snap?.workspaceKey]);
  // The image shown now, and the latest Add images: an answer that arrives later only changes the view still showing.
  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  const importRun = useRef(0);
  const places = useMemo(() => (snap && sel?.kind === 'image' ? imageUseRows(snap.state, sel.id) : []), [snap, sel]);
  useEffect(() => {
    setNameError(null);
    setAllPlaces(false);
    setChoosing(null);
  }, [selected]);
  // A pending "Import a replacement" never applies after the panel has gone.
  useEffect(() => () => void replaceSession.current++, []);
  // An image removed elsewhere (undo, the AI) closes its details rather than leaving them blank.
  useEffect(() => {
    if (selected && assetsDoc && !assetsDoc[selected]) {
      replaceSession.current++;
      const hadFocus = document.activeElement === document.body || !!document.activeElement?.closest('.asset-host');
      setSelected(null);
      setReplacing(false);
      if (hadFocus)
        requestAnimationFrame(() =>
          (document.querySelector<HTMLElement>('.asset-tools input') ?? document.querySelector<HTMLElement>('.asset-drop'))?.focus()
        );
    }
  }, [selected, assetsDoc]);
  // "Show image" (an import kept here rather than placed) opens that image's details.
  useEffect(() => {
    let frame = 0;
    const show = ({ opening, assetId }: { opening?: string; assetId?: string }) => {
      const s = getState().snapshot;
      if (!s || s.workspaceKey !== opening) return;
      // A library file is shown in the library, whatever source the panel was showing.
      setSource(PROJECT_SOURCE);
      // The library itself: whatever file's details were open close, so the library shows.
      if (!assetId) {
        replaceSession.current++;
        setReplacing(false);
        setSelected(null);
        setShownDocument(null);
        setShownVideo(null);
        setShownAudio(null);
        setShownFont(null);
        return;
      }
      const kind = Object.hasOwn(s.state.assets.assets, assetId) ? s.state.assets.assets[assetId]?.kind : undefined;
      if (kind !== 'image' && kind !== 'document' && kind !== 'video' && kind !== 'audio' && kind !== 'font') return;
      replaceSession.current++;
      setReplacing(false);
      if (kind === 'font') {
        setSelected(null);
        setSection('fonts');
        setFileViews((all) => ({ ...all, fonts: { ...(all.fonts ?? FILE_VIEW), q: '' } }));
        setShownFont(assetId);
        return;
      }
      if (kind === 'document') {
        setSelected(null);
        setSection('documents');
        setFileViews((all) => ({ ...all, documents: { ...(all.documents ?? FILE_VIEW), q: '' } }));
        setShownDocument(assetId);
        return;
      }
      if (kind === 'video') {
        setSelected(null);
        setSection('videos');
        setFileViews((all) => ({ ...all, videos: { ...(all.videos ?? FILE_VIEW), q: '' } }));
        setShownVideo(assetId);
        return;
      }
      if (kind === 'audio') {
        setSelected(null);
        setSection('audio');
        setFileViews((all) => ({ ...all, audio: { ...(all.audio ?? FILE_VIEW), q: '' } }));
        setShownAudio(assetId);
        return;
      }
      setSection('images');
      setSelected(assetId);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
    };
    const onShow = (e: Event) => {
      takeShowAsset();
      show(((e as CustomEvent).detail ?? {}) as { opening?: string; assetId?: string });
    };
    window.addEventListener(SHOW_ASSET_EVENT, onShow);
    // Asked for before this panel was built (the asking built it): taken now, as it mounts.
    const asked = takeShowAsset();
    if (asked) show(asked);
    return () => {
      window.removeEventListener(SHOW_ASSET_EVENT, onShow);
      cancelAnimationFrame(frame);
    };
  }, []);
  // Undone, a replacement has nothing to check; redone, the same uses are listed again. Each waits for the snapshot
  // that has its change: before, a new file's uses still match, but show nothing new yet.
  const altToCheck = useMemo(() => (snap && sel ? altNotes(snap, sel.id, altReviews) : []), [snap, sel, altReviews]);
  // Counts on the tabs only while all five kinds keep a clear gap with them: measured, since the library's numbers
  // decide the width. Otherwise the bar shows the names alone (each kind's count is in its own view).
  const hostRef = useRef<HTMLDivElement>(null);
  // The library's host, as state, so what it needs is set up whenever it is drawn, whichever way Assets got there.
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const hostAt = useCallback((el: HTMLDivElement | null) => {
    hostRef.current = el;
    setHostEl(el);
  }, []);
  const counted = `${assets.length}/${videos.length}/${fonts.length}/${documents.length}/${recordings.length}`;
  useLayoutEffect(() => {
    const bar = hostRef.current?.querySelector<HTMLElement>(':scope > .asset-sections');
    if (!bar) return;
    const fit = () => {
      bar.removeAttribute('data-counts');
      const tabs = [...bar.querySelectorAll<HTMLElement>(':scope > [role="tab"]')];
      const css = getComputedStyle(bar);
      const room = bar.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const need = tabs.reduce((w, t) => w + t.getBoundingClientRect().width, 0) + (tabs.length - 1) * 8;
      if (need > room) bar.setAttribute('data-counts', 'off');
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(bar);
    return () => watch.disconnect();
  }, [counted, !!snap, sel?.id, replacing, shownSource, hostEl]);
  useLayoutEffect(() => {
    if (!hostEl) return;
    // The scrollbar's gutter, which the lists' and the tools' 14px end inset includes (AssetsPanel.css, --asset-end): a
    // list's own, read from a hidden one, since a list showing may be an empty one with no gutter.
    const probe = document.createElement('div');
    probe.className = 'panel-body';
    probe.style.cssText = 'position: absolute; flex: none; width: 100px; height: 20px; visibility: hidden; pointer-events: none';
    hostEl.append(probe);
    hostEl.style.setProperty('--gutter', `${scrollbarGutter(probe)}px`);
    probe.remove();
    // A kind's list scrolled under its search and filter: the divider under them shows (#6827). Scroll events don't
    // bubble, so the host listens for them on the way down. The mark is the list's own, so a list drawn again starts
    // unmarked at its top.
    const mark = (e: Event) => {
      const body = e.target;
      if (body instanceof HTMLElement && body.classList.contains('panel-body')) body.toggleAttribute('data-scrolled', body.scrollTop > 0);
    };
    hostEl.addEventListener('scroll', mark, true);
    return () => hostEl.removeEventListener('scroll', mark, true);
  }, [hostEl]);
  // AI's alt text still to check (#4263): whether the open image's is, and whether any image's is.
  const toCheck = !!sel && altUnchecked(sel);
  const anyToCheck = assets.some(altUnchecked);
  // Confirm had the focus when its note went (checked, or new words saved with Tab onto it): the words keep it.
  const confirmFocused = useRef(false);
  const hadNote = useRef(toCheck);
  useLayoutEffect(() => {
    if (hadNote.current && !toCheck && confirmFocused.current && document.activeElement === document.body)
      document.getElementById('asset-alt-suggestion')?.focus();
    hadNote.current = toCheck;
    if (!toCheck) confirmFocused.current = false;
  }, [toCheck]);
  // With none left to check, the filter is All again, so one added later never hides the rest unasked.
  useEffect(() => {
    if (filter === 'unchecked' && !anyToCheck) setFilter('all');
  }, [filter, anyToCheck]);
  // Write with AI beside the open image's suggested alt text (#4265). No placement gives it context, so it is written in
  // the site's language. Its words arrive unchecked, as the AI's always do (#4263), in an undo step of their own.
  const altTyping = useRef(false);
  const onAltDirty = useCallback((dirty: boolean) => void (altTyping.current = dirty), []);
  const altAi = useAltWriter({
    now: () => {
      const all = getState().snapshot?.state.assets.assets;
      const a = sel && all && Object.hasOwn(all, sel.id) ? all[sel.id] : undefined;
      return {
        assetId: a?.kind === 'image' ? a.id : null,
        hash: a?.hash,
        alt: libraryAlt(a),
        decorative: false,
        typing: altTyping.current
      };
    },
    write: (alt) => {
      if (!sel) return;
      void applyOps(
        [{ type: 'asset.update', assetId: sel.id, altSuggestion: alt, altSuggestionUnchecked: true }],
        'Write alt suggestion with AI'
      );
    },
    request: () => ({}),
    field: `${sel?.id ?? ''}\u0000${sel?.hash ?? ''}`,
    name: 'Suggested alt text',
    hidden: !sel || sel.kind !== 'image' || !!snap?.readOnly,
    decorativeNote:
      'This picture looks decorative. Nothing here changes: if it says nothing a visitor needs, mark it decorative where you place it.'
  });
  // A paste still downloading for a project that is no longer open is called off.
  useEffect(
    () => () => {
      const job = pasting.current;
      if (job?.batch) void api.project.releasePastedImages(job.batch).catch(() => undefined);
      pasting.current = null;
    },
    [snap?.workspaceKey]
  );
  /** This render's addImages, for a paste whose download began renders ago. */
  const addImagesNow = useRef<typeof addImages>(async () => false);
  /**
   * This render's paste handler. A paste is taken where the focus is, not where the event is aimed: with text still
   * selected elsewhere on the page, Chromium aims it at that text, though the focus (and the author) is on Assets.
   */
  const pasteNow = useRef<(e: ClipboardEvent) => void>(() => {});
  useEffect(() => {
    const on = (e: ClipboardEvent) => pasteNow.current(e);
    document.addEventListener('paste', on);
    return () => document.removeEventListener('paste', on);
  }, []);
  if (!snap) return null;
  const usage = snap.assetUsage;
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const unused = assets.filter((a) => !usage[a.id]);
  const query = replacing ? pickQ : q;
  const terms = searchTerms(query);
  const needle = terms.join(' ');
  const series = replacing ? pickSeries : browseSeries;
  const group = replacing ? pickGroup : browseGroup;
  const kindShown = replacing ? 'all' : format;
  const kindWords = imageFormatWords(kindShown);
  const matches = (a: AssetRecord) =>
    (!group.key || inGroup(a, group.key)) &&
    (!series.key || inSeries(a, series.key)) &&
    inImageFormat(a, kindShown) &&
    matchesSearch(a, terms);
  const found = assets.filter((a) => matches(a) && !(replacing && a.id === sel?.id));
  const foundUnused = found.filter((a) => !usage[a.id]);
  // Images with files missing from the project folder, so they can be found without scrolling the whole library.
  const damaged = assets.filter((a) => missingOf.has(a.id));
  // Fonts whose file is missing, flagged on their tab as images are.
  const lostFonts = fonts.filter((a) => missingOf.get(a.id)?.original).length;
  const foundDamaged = found.filter((a) => missingOf.has(a.id));
  // Images whose suggested alt text AI wrote and no one has checked yet (#4263), so they can be checked one after another.
  const unchecked = assets.filter(altUnchecked);
  const foundUnchecked = found.filter(altUnchecked);
  // The filters' counts go under 240px, as the tabs' do, and whenever four filters share the row: they no longer fit.
  const filterCounts = !narrow && [unused, damaged, unchecked].filter((l) => l.length).length < 3;
  const mode = replacing
    ? 'all'
    : filter === 'unused' && unused.length
      ? 'unused'
      : filter === 'missing' && damaged.length
        ? 'missing'
        : filter === 'unchecked' && unchecked.length
          ? 'unchecked'
          : 'all';
  const shown = mode === 'unused' ? foundUnused : mode === 'missing' ? foundDamaged : mode === 'unchecked' ? foundUnchecked : found;
  const missingDocs = documents.filter((d) => missingOf.get(d.id)?.original).length;
  const missingVideos = videos.filter((d) => missingOf.get(d.id)?.original).length;
  const missingAudio = recordings.filter((d) => missingOf.get(d.id)?.original).length;
  const removable = shown.filter((a) => !usage[a.id]);
  // The images selected among those shown (#4636): what the count, Select all and every action work on. An image the
  // results no longer show (another search, a filter it left) stays selected out of view, untouched by the actions, and
  // shows selected again once the results include it; the bar says how many there are (#5984).
  const shownSet = new Set(shown.map((a) => a.id));
  const picks = picking && picking.filter((id) => shownSet.has(id));
  const hiddenPicks = picking && picks ? picking.length - picks.length : 0;
  const pickBusy = !!batchProgress || removingPicks;
  /** Start selecting with `ids` picked, putting them in the group shown unless the author names another. */
  const startPicking = (ids: string[]) => {
    setDest(group.label);
    setPicking(ids);
  };
  // Picking or clearing one image changes that image alone: the ones out of view stay selected.
  const togglePick = (a: AssetRecord) => {
    if (!picks || pickBusy) return;
    if (picks.includes(a.id)) {
      setPickNote(null);
      return setPicking((p) => p && p.filter((id) => id !== a.id));
    }
    if ((picking?.length ?? 0) >= BATCH_CAP) return setPickNote(`Up to ${BATCH_CAP} images can be selected at a time.`);
    setPickNote(null);
    setPicking((p) => p && [...p.filter((id) => id !== a.id), a.id]);
  };
  /** Show every image again, every selected one among them: the search, the filters, the group and series cleared. */
  const showAllPicks = () => {
    search('');
    setFilter('all');
    setFormat('all');
    series.choose('');
    group.choose('');
    // The button goes with the images it hid; focus goes where the other ways out of a search put it.
    searchRef.current?.focus();
  };
  /** Leave selecting (Cancel, Escape): focus goes back to the toggle that started it. */
  const leavePicking = () => {
    if (pickBusy) return;
    setPicking(null);
    setPickNote(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-select')?.focus());
  };
  /** Search typed or cleared: where the grid is when one begins is kept for when it ends. */
  const search = (next: string) => {
    const place = replacing ? 'pick' : 'browse';
    const key = JSON.stringify([opening, replacing ? selected : '', assetSort, mode, kindShown, series.key, group.key, view, wide]);
    const searching = searchTerms(next).length > 0;
    if (!needle && searching) {
      const body = bodyRef.current;
      const edge = body?.getBoundingClientRect().top ?? 0;
      const first = [...(body?.querySelectorAll<HTMLElement>('[data-asset]') ?? [])].find((t) => t.getBoundingClientRect().top >= edge);
      const index = shownNow.current.findIndex((a) => a.id === first?.dataset.asset);
      beforeSearch.current[place] = { key, top: body?.scrollTop ?? 0, first: Math.max(0, index) };
    } else if (needle && !searching) {
      const kept = beforeSearch.current[place];
      resumeAt.current = kept?.key === key ? kept : null;
      delete beforeSearch.current[place];
    }
    (replacing ? setPickQ : setQ)(next);
  };

  /** Focus moves to the tile (when it is still shown), else search, else the empty state's Add images. */
  const focusTile = (id?: string | null) =>
    requestAnimationFrame(() => {
      const el = (id && tileFor(id)) || searchRef.current || document.querySelector<HTMLElement>('.asset-drop');
      el?.focus();
    });
  const gridBody = () => bodyRef.current;
  /** A way to a place on the page (or a workspace): widened Assets goes back to the sidebar first, so it is in view. */
  const onPage = (go: (() => void) | undefined) =>
    go &&
    (() => {
      if (wide) setState({ assetsExpanded: null });
      go();
    });
  /**
   * Open an image's details, remembering where the grid was. Widened, they open beside the grid, which stays as it is
   * with the focus on the tile clicked, so the next image is one click or arrow key away (#5229).
   */
  const openDetails = (id: string) => {
    if (!wide) browseScroll.current = gridBody()?.scrollTop ?? 0;
    // Beside the grid, the next image's fields open where the last one's were, so an author going through alt text image
    // by image finds the field in the same place, whatever lines the picture's facts above it take (layout effect below).
    if (wide && selected) {
      const pane = detailsRef.current;
      const fields = pane?.querySelector('.asset-fields');
      const at = pane && fields ? fields.getBoundingClientRect().top - pane.getBoundingClientRect().top : null;
      fieldsAt.current = at !== null && pane && at < pane.clientHeight ? at : null;
      setSelected(id);
      return;
    }
    setSelected(id);
    // The details start at the picture, whatever depth of the grid they were opened from (unless Back came first).
    cancelAnimationFrame(detailsTop.current);
    detailsTop.current = requestAnimationFrame(() => {
      const scroller = wide ? detailsRef.current : bodyRef.current;
      if (scroller) scroller.scrollTop = 0;
    });
  };
  /**
   * Back to the grid as it was left: the same scroll position, focus on the same tile. The grid is drawn at once, so the
   * tile takes the focus as Back is pressed, never a frame later with nothing focused in between.
   */
  const back = () => {
    const id = selected;
    cancelAnimationFrame(detailsTop.current);
    flushSync(() => {
      setSelected(null);
      setReplacing(false);
    });
    const body = gridBody();
    // Widened, the grid never left: the tile whose details closed takes the focus where it is.
    const tile = id ? tileFor(id, body && !wide ? browseScroll.current : undefined) : null;
    if (body && !tile && !wide) body.scrollTop = browseScroll.current;
    const el = tile || searchRef.current || document.querySelector<HTMLElement>('.asset-drop');
    el?.focus({ preventScroll: !!body });
    if (body && el?.matches('[data-asset]')) el.scrollIntoView({ block: 'nearest' });
  };
  /**
   * Before the view or the width changes: the picture to keep in view after. The focused tile, else the grid's Tab stop
   * while it is in view (the View menu has the focus as a view is chosen), else the first one showing.
   */
  const keepInView = () => {
    const body = gridBody();
    const tiles = [...(body?.querySelectorAll<HTMLElement>('[data-asset]') ?? [])];
    const box = body?.getBoundingClientRect();
    const showing = (t: HTMLElement) =>
      !!box && t.getBoundingClientRect().bottom > box.top + 8 && t.getBoundingClientRect().top < box.bottom - 8;
    const focused = document.activeElement?.closest<HTMLElement>('[data-asset]');
    const stop = tiles.find((t) => t.tabIndex === 0 && showing(t));
    const first = focused ?? stop ?? tiles.find(showing);
    densityAnchor.current = body && body.scrollTop > 0 ? (first?.dataset.asset ?? null) : null;
  };
  keepNow.current = keepInView;
  /** Show the images as a grid, a list or smaller thumbnails, kept for the project; the picture in view stays in view. */
  const chooseView = (next: AssetView) => {
    if (next === view) return;
    keepInView();
    rememberAssetView(projectId, next);
    setViewKept({ projectId, view: next });
  };
  /** Widen the panel over the canvas, or put it back in the sidebar; the picture in view stays in view. */
  const toggleWide = () => {
    keepInView();
    setState({ assetsExpanded: wide ? null : (opening ?? null) });
  };
  const openReplace = () => {
    replaceSession.current++;
    setPickQ('');
    pickSeries.choose('');
    pickGroup.choose('');
    setChoosing(null);
    setReplacing(true);
    // The picker starts at what is being replaced, however far down the details were scrolled.
    requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    });
  };
  const closeReplace = () => {
    replaceSession.current++;
    setReplacing(false);
    setChoosing(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-replace-open')?.focus());
  };

  /**
   * Select images just imported, to put them in a group (#4223): every image shows, so none is hidden by a search,
   * filter, series or group, and the group's name is the next thing to type.
   */
  selectImported.current = (ids, from) => {
    const s = getState().snapshot;
    if (!s || s.workspaceKey !== from || s.readOnly) return;
    const doc = s.state.assets.assets;
    const here = ids.filter((id) => Object.hasOwn(doc, id) && doc[id]?.kind === 'image');
    if (!here.length) return toast('Those images are no longer in Assets.', 'info');
    // The sidebar may show another panel by now: Assets comes back to show them.
    setState({ leftTab: 'assets' });
    setSection('images');
    setSelected(null);
    if (replacing) closeReplace();
    setQ('');
    setFilter('all');
    setFormat('all');
    browseSeries.choose('');
    browseGroup.choose('');
    setDest('');
    // Selecting stops at the cap, and says so, as a click past it does.
    setPicking(here.slice(0, BATCH_CAP));
    setPickNote(here.length > BATCH_CAP ? `Up to ${BATCH_CAP} images can be selected at a time, so the first ${BATCH_CAP} are.` : null);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.asset-select-bar .asset-group-form input')?.focus())
    );
  };
  /**
   * Import through the app's picker (no paths) or dropped files, and say exactly what arrived. HEIC photos, large
   * photos and files that can't be added are shown in the import review first (see reviewImport).
   */
  const importFiles = async (paths?: string[], only?: AssetRecord['kind'], pasted = false) => {
    // A paste still downloading holds every import of the panel's (#4641): it goes on to one of its own.
    if (pasting.current && !pasted) {
      toast('Pasted images are still being added. Try again once they’re in Assets.', 'info');
      return { ids: [] as string[], added: [] as string[], failed: false, reviewed: false, chosen: 0 };
    }
    const before = new Set(Object.keys(getState().snapshot?.state.assets.assets ?? {}));
    setImporting(true);
    try {
      const plan = await reviewImport(paths, only).catch((e: Error) => (toast(`The files couldn’t be added: ${e.message}`, 'error'), null));
      if (!plan) return { ids: [], added: [], failed: false, reviewed: false, chosen: 0 };
      setAdding(true);
      perfMark('import.requested', { files: plan.paths.length, revision: getState().snapshot?.revision ?? null });
      const r: { ok: boolean; assetIds: string[]; restoredAssetIds?: string[]; message?: string; note?: string } = await api.project
        .importAssets(plan.paths, only, plan.choices)
        .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The files couldn’t be added: ${e.message}` }));
      // What arrived is told by kind once the new records reach this window (they come in one snapshot).
      if (r.assetIds.length) await assetArrived(r.assetIds[r.assetIds.length - 1], plan.choices.opening);
      const added = r.assetIds.filter((id) => !before.has(id));
      // A font whose missing file came back was not already here: it was put back.
      const restored = (r.restoredAssetIds ?? []).filter((id) => before.has(id));
      const already = r.assetIds.length - added.length - restored.length;
      const doc = getState().snapshot?.state.assets.assets ?? {};
      const restoredName = restored.length === 1 ? doc[restored[0]]?.name?.trim() : '';
      const addedFonts = added.filter((id) => doc[id]?.kind === 'font').length;
      const addedDocuments = added.filter((id) => doc[id]?.kind === 'document').length;
      const addedVideos = added.filter((id) => doc[id]?.kind === 'video').length;
      const addedAudio = added.filter((id) => doc[id]?.kind === 'audio').length;
      const addedImages = added.length - addedFonts - addedDocuments - addedVideos - addedAudio;
      const parts = [
        addedImages ? `Added ${plural(addedImages, 'image', 'images')}.` : '',
        addedFonts ? `Added ${plural(addedFonts, 'font', 'fonts')}. Use ${addedFonts === 1 ? 'it' : 'them'} in Site styles.` : '',
        addedDocuments
          ? `Added ${plural(addedDocuments, 'document', 'documents')}. Link a button to ${addedDocuments === 1 ? 'it' : 'them'}: choose Document as the link’s destination.`
          : '',
        addedVideos
          ? `Added ${plural(addedVideos, 'video', 'videos')}. Choose ${addedVideos === 1 ? 'it' : 'one'} as a Video section’s video to show ${addedVideos === 1 ? 'it' : 'it on a page'}.`
          : '',
        addedAudio
          ? `Added ${plural(addedAudio, 'recording', 'recordings')}. Play ${addedAudio === 1 ? 'it' : 'them'} with an Audio player section.`
          : '',
        restored.length
          ? restoredName
            ? `Put back the missing file of ${restoredName}.`
            : `Put back the missing files of ${plural(restored.length, 'font', 'fonts')}.`
          : '',
        already ? `${plural(already, 'file was', 'files were')} already here.` : '',
        r.note ?? '',
        r.message ?? ''
      ].filter(Boolean);
      // Images just added can go into a group in one step (#4223): the action selects them, ready to name the group.
      const imageIds = added.filter((id) => doc[id]?.kind === 'image');
      const group =
        imageIds.length && !replacing && !getState().snapshot?.readOnly
          ? { label: 'Add to a group', run: () => selectImported.current(imageIds, plan.choices.opening), opening: plan.choices.opening }
          : undefined;
      // Nothing is said about a project that has been closed or opened again since.
      if (parts.length && getState().snapshot?.workspaceKey === plan.choices.opening)
        toast(parts.join(' '), r.message ? 'error' : 'info', group);
      return { ids: r.assetIds, added, failed: !!r.message, reviewed: plan.reviewed, chosen: plan.chosen };
    } finally {
      setImporting(false);
      setAdding(false);
    }
  };
  /**
   * Adding keeps the view (details, search, filter) as it is; the toast says what arrived. After a review (a photo
   * converted or made web-sized), the first image that arrived opens, so the author sees what was made. False when
   * nothing was to be imported (the chooser or the review was closed).
   */
  const addImages = async (paths?: string[], only?: AssetRecord['kind'], pasted = false): Promise<boolean> => {
    // A paste still downloading holds the panel's import, as one running does (#4641).
    if (importing || (pasting.current && !pasted)) {
      if (pasting.current) toast('Pasted images are still being added. Try again once they’re in Assets.', 'info');
      return false;
    }
    const wasEmpty = assets.length === 0;
    const session = replaceSession.current;
    const run = ++importRun.current;
    const shownBefore = selectedNow.current;
    const opening = getState().snapshot?.workspaceKey;
    // The chooser offers pictures, as every kind's Add offers its own kind (and only pictures come in while choosing a
    // replacement). Files dropped on the panel may be of any kind: each goes to its own tab.
    const { ids, added, reviewed, chosen } = await importFiles(paths, only ?? (replacing || !paths ? 'image' : undefined), pasted);
    if (replacing && replaceSession.current === session) {
      // A file that was already here is a candidate too: the search, series and group make way for the first file given.
      const next = ids.find((id) => id !== sel?.id);
      if (!next) return chosen > 0;
      setPickQ('');
      pickSeries.choose('');
      pickGroup.choose('');
      focusTile(next);
      return true;
    }
    if (reviewed && ids.length && opening && !(await assetArrived(ids[ids.length - 1], opening))) return true;
    // Only while the panel shows what it did when the import began: another import, a replacement, or the panel gone.
    const still =
      run === importRun.current &&
      replaceSession.current === session &&
      selectedNow.current === shownBefore &&
      getState().snapshot?.workspaceKey === opening;
    const image = reviewed && still ? ids.find((id) => getState().snapshot?.state.assets.assets[id]?.kind === 'image') : undefined;
    if (image) {
      // A photo dropped on the Fonts or Documents tab still opens among the images, so Back goes there.
      setSection('images');
      setSelected(image);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
    } else if (added.length && wasEmpty && still && section === 'images')
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-add')?.focus());
    return chosen > 0;
  };

  /**
   * Pictures downloaded by their address go through the ordinary import, as one step. The dialog makes way for its
   * review, and comes back with the addresses that failed, or with all of them when the review was canceled, while the
   * project they were for is still the one open.
   */
  const importDownloaded = async (opening: string, paths: string[], draft: UrlImportDraft, release: () => void) => {
    const here = () => getState().snapshot?.workspaceKey === opening;
    setUrlImport(null);
    let went = false;
    // What the import added, by the records new since, as its own notice counts them: a picture already in the library,
    // or one left out in the review, is not.
    const before = new Set(Object.keys(getState().snapshot?.state.assets.assets ?? {}));
    try {
      if (here()) went = await addImages(paths);
    } finally {
      release();
    }
    // Added up over the goes this dialog has made.
    const added = (draft.added ?? 0) + Object.keys(getState().snapshot?.state.assets.assets ?? {}).filter((id) => !before.has(id)).length;
    const failed = draft.problems;
    // Past the limit, the addresses not sent wait in the dialog for the next go.
    const waiting = draft.waiting ?? [];
    if (went && !failed.length && !waiting.length) {
      urlKept.current = null;
      return;
    }
    // After the import has placed the focus (a frame later), so it stays in the dialog.
    requestAnimationFrame(() => {
      if (!here()) return;
      // Another dialog opened meanwhile keeps its place: what failed is said instead.
      if (!document.querySelector('[role="dialog"]'))
        setUrlImport({
          opening,
          draft: went
            ? { text: [...failed.map((p) => p.url), ...waiting].join('\n'), problems: failed, added, waiting }
            : { ...draft, waiting: [] }
        });
      else {
        // The dialog can't come back now: what is left is kept for the next time it opens.
        const left = went ? [...failed.map((p) => p.url), ...waiting].join('\n') : draft.text;
        urlKept.current = left.trim() ? { opening, text: left } : null;
        // Without what may be private in an address (a sign-in, a query): the notice stays until it is dismissed.
        const plain = (url: string) => (URL.canParse(url) ? new URL(url).host + new URL(url).pathname : 'an address');
        const why = failed.length
          ? `Not imported: ${failed.map((p) => `${plain(p.url)} (${p.problem.replace(/\.$/, '')})`).join(', ')}.`
          : '';
        const later =
          went && waiting.length
            ? `${plural(waiting.length, 'more address was', 'more addresses were')} not imported: import them from URL again.`
            : '';
        toast(
          [went ? '' : 'The images were not imported because another dialog is open. Import them again once it is closed.', why, later]
            .filter(Boolean)
            .join(' '),
          'error'
        );
      }
    });
  };

  /**
   * A stock photo downloaded from the search (#5205) goes through the ordinary import, review and all, as a picture
   * imported by its address does; its credit comes with it from the main process. Once in, its details open, where the
   * credit and the alt text its title suggested show, while the panel is still as it was and the project the same.
   */
  const importStock = async (opening: string, path: string, release: () => void) => {
    const here = () => getState().snapshot?.workspaceKey === opening;
    setStock(null);
    const before = new Set(Object.keys(getState().snapshot?.state.assets.assets ?? {}));
    const shownBefore = selectedNow.current;
    try {
      if (here()) await addImages([path], 'image');
    } finally {
      release();
    }
    const assetsNow = getState().snapshot?.state.assets.assets ?? {};
    const arrived = Object.keys(assetsNow).find((id) => !before.has(id) && assetsNow[id].stockSource);
    if (arrived && here() && selectedNow.current === shownBefore && !shownBefore) {
      setSection('images');
      setSelected(arrived);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
    }
  };

  /**
   * Add a web-sized copy of the large image shown, and when it is used, show the copy in all its places (one step
   * that can be undone). The original stays in Assets; the copy's details open.
   */
  const makeWebCopy = async () => {
    const opening = getState().snapshot?.workspaceKey;
    if (!sel || copying || !opening) return;
    const replace = (usage[sel.id] ?? 0) > 0;
    const n = places.length || usage[sel.id] || 0;
    const name = nameOf(sel);
    const from = sel.id;
    const session = replaceSession.current;
    setCopying(true);
    try {
      const r = await api.project
        .makeWebCopy(from, { replace, opening })
        .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.makeWebCopy>>);
      // Nothing is said about a project that has been closed or opened again since.
      if (getState().snapshot?.workspaceKey !== opening) return;
      if (!r.ok || !r.assetId) {
        if (r.message) toast(r.message, r.ok ? 'info' : 'error');
        return;
      }
      const undo =
        r.entryId && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: opening }) : undefined;
      toast(
        replace
          ? `A web-sized copy now shows in ${n === 1 ? 'its place' : `all ${n} places`} instead of ${name}. The original is still in Assets.`
          : (r.message ?? `Added a web-sized copy of ${name}.`),
        'info',
        undo
      );
      // The copy opens only while the author is still looking at the image it was made from.
      if ((await assetArrived(r.assetId, opening)) && selectedNow.current === from && replaceSession.current === session) {
        replaceSession.current++;
        setReplacing(false);
        setSelected(r.assetId);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
      }
    } finally {
      setCopying(false);
    }
  };

  /**
   * Crop and turn an image, made from the picture it was added as, or with `edit` null show it as it was (#1932): one
   * step that can be undone, which every use follows. `at` is the image as the author saw it, and the project then: one
   * that has changed since is left as it is. The dialog closes once it is done, or once its image has changed; any
   * other refusal leaves it open, to try again or cancel.
   */
  const applyEdit = async (at: { asset: AssetRecord; opening: string }, edit: ImageEdit | null) => {
    if (editing) return;
    const name = nameOf(at.asset);
    setEditing(true);
    try {
      const r = await api.project
        .editImage(at.asset.id, {
          edit,
          expected: { hash: at.asset.hash, edit: currentEdit(at.asset), source: editSourceOf(at.asset).hash },
          opening: at.opening
        })
        .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.editImage>>);
      // Nothing is said about a project that has been closed or opened again since.
      if (getState().snapshot?.workspaceKey !== at.opening) return;
      if (!r.ok) {
        toast(r.message ?? `${name} could not be changed.`, 'error');
        const now = getState().snapshot?.state.assets.assets[at.asset.id];
        if (!now || now.hash !== at.asset.hash || !sameEdit(now.edit, at.asset.edit)) setCropping(null);
        return;
      }
      setCropping(null);
      // Already that picture: nothing changed, nothing to say.
      if (!r.entryId) return;
      const undo =
        r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: at.opening }) : undefined;
      const what = !edit ? null : edit.crop && edit.rotate ? 'Cropped and rotated' : edit.crop ? 'Cropped' : 'Rotated';
      toast(
        what
          ? `${what} ${name}. Every place it’s used shows the change, and the original is kept.`
          : `${name} shows as it was added, everywhere it’s used.`,
        'info',
        undo
      );
    } finally {
      setEditing(false);
    }
  };

  /**
   * Convert an image in place to AVIF or WebP (#4635): one step that can be undone, which every use follows. `at` is the
   * image as the author saw it, and the project then: one that has changed since is left as it is. The dialog closes once
   * it is done, or once its image has changed; any other refusal leaves it open, to try the other format or cancel.
   */
  const applyConvert = async (at: { asset: AssetRecord; opening: string }, target: ConvertMime) => {
    if (convertBusy) return;
    const name = nameOf(at.asset);
    setConvertBusy(true);
    try {
      const r = await api.project
        .convertImage(at.asset.id, { target, expected: { file: at.asset.file, hash: at.asset.hash }, opening: at.opening })
        .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.convertImage>>);
      // Nothing is said about a project that has been closed or opened again since.
      if (getState().snapshot?.workspaceKey !== at.opening) return;
      if (!r.ok) {
        const message = r.message ?? `${name} could not be converted.`;
        const now = getState().snapshot?.state.assets.assets[at.asset.id];
        // The image changed: the dialog closes, and says why where it can still be read. Otherwise it stays open with
        // the reason, so the other format can be tried.
        if (!now || now.hash !== at.asset.hash || now.file !== at.asset.file) {
          setConverting(null);
          toast(message, 'error');
        } else setConvertError(message);
        return;
      }
      setConverting(null);
      if (!r.entryId) {
        if (r.message) toast(r.message, 'info');
        return;
      }
      const undo =
        r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: at.opening }) : undefined;
      const saved = r.before !== undefined && r.after !== undefined ? ` It’s ${formatBytes(r.before - r.after)} lighter.` : '';
      toast(`Converted ${name} to ${CONVERT_LABELS[target]}, everywhere it’s used.${saved}`, 'info', undo);
    } finally {
      setConvertBusy(false);
    }
  };

  /**
   * Convert the images selected (#4636) to `target`, one after another, each its own step that can be undone. Which
   * images was settled as the dialog was confirmed: results that change meanwhile (a format filter the converted image
   * no longer matches) change nothing here. Each image converted leaves the selection; the first one refused stops the
   * run, keeping those already converted, and the rest stay selected. Stop, a project switch or the panel closing stops it
   * after the image on its way, and says nothing about it.
   */
  const applyBatchConvert = async (at: { assets: AssetRecord[]; opening: string }, target: ConvertMime) => {
    if (batchProgress) return;
    // Only the images still selected as it is confirmed: one that has left the results meanwhile stays as it is.
    const still = new Set(picks ?? []);
    const { eligible } = convertPlan(
      at.assets.filter((a) => still.has(a.id)),
      target,
      noOriginal
    );
    const run = ++batchRun.current;
    const live = () => batchRun.current === run && getState().snapshot?.workspaceKey === at.opening;
    let done = 0;
    let lighter = 0;
    let stopped: { name: string; message: string } | null = null;
    setBatchProgress({ at: 1, total: eligible.length });
    try {
      for (const [i, a] of eligible.entries()) {
        if (!live()) return;
        setBatchProgress({ at: i + 1, total: eligible.length });
        const r = await api.project
          .convertImage(a.id, { target, expected: { file: a.file, hash: a.hash }, opening: at.opening })
          .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.convertImage>>);
        if (getState().snapshot?.workspaceKey !== at.opening) return;
        if (!r.ok) {
          stopped = { name: nameOf(a), message: r.message ?? `${nameOf(a)} could not be converted.` };
          break;
        }
        // Converted (or found in the format already): it leaves the selection, whatever the run does next.
        setPicking((p) => p && p.filter((id) => id !== a.id));
        if (r.entryId) {
          done++;
          if (r.before !== undefined && r.after !== undefined) lighter += r.before - r.after;
        }
        if (batchStop.current === run) break;
      }
      if (!live()) return;
      const label = CONVERT_LABELS[target];
      const saved =
        done > 1 && lighter > 0
          ? ` They’re ${formatBytes(lighter)} lighter in all.`
          : done && lighter > 0
            ? ` It’s ${formatBytes(lighter)} lighter.`
            : '';
      setBatchConvert(null);
      if (stopped)
        toast(
          `${done ? `Converted ${plural(done, 'image', 'images')} to ${label}, then stopped` : 'Stopped'} at ${stopped.name}: ${stopped.message}`,
          'error'
        );
      else if (done)
        toast(
          `Converted ${plural(done, 'image', 'images')} to ${label}, everywhere ${done === 1 ? 'it’s' : 'they’re'} used.${saved} Each can be undone in History.`,
          'info'
        );
    } finally {
      // Only the run that is still going hands the panel back; one stopped by a newer project leaves it as it is.
      if (batchRun.current === run) setBatchProgress(null);
    }
  };
  /** Stop converting the selection after the image on its way. */
  const stopBatch = () => {
    batchStop.current = batchRun.current;
  };

  /** Put back an edited image's original from a file the author locates (#1932): true once it is back. */
  const locateSource = async (a: AssetRecord): Promise<boolean> => {
    const opening = getState().snapshot?.workspaceKey;
    const source = editSourceOf(a);
    // Only the original the dialog shows: one the image no longer has is not put back.
    const r = await api.project
      .locateEditSource(a.id, { file: source.file, hash: source.hash })
      .catch((e: Error) => ({ ok: false, message: e.message }));
    if (getState().snapshot?.workspaceKey !== opening) return false;
    if (r.message) toast(r.message, r.ok ? 'info' : 'error');
    return r.ok;
  };

  const addDocuments = async () => {
    if (importing) return;
    await importFiles(undefined, 'document');
  };
  const addVideos = async () => {
    if (importing) return;
    await importFiles(undefined, 'video');
  };
  const addAudio = async () => {
    if (importing) return;
    await importFiles(undefined, 'audio');
  };
  const addFonts = async () => {
    if (importing) return;
    await importFiles(undefined, 'font');
  };

  /**
   * Show another image in every place this one is used, or only in the places chosen (`only`) as the project was at
   * `revision`, the one their preview showed: a project changed since is refused, to choose again. One step either way.
   */
  const replaceWith = async (withId: string, only?: { uses: ImageUseRow[]; revision: number }) => {
    // A second choice while the first is on its way replaces nothing more.
    if (!sel || withId === sel.id || replacingNow.current || only?.uses.length === 0) return;
    // Checked again on the way in: a picture whose file has gone would carry the problem into every place.
    if (getState().snapshot?.missingAssets.some((m) => m.assetId === withId))
      return toast('That image has missing files, so it can’t replace another image. Repair it in its details first.', 'error');
    const n = only?.uses.length ?? (places.length || usage[sel.id] || 0);
    const target = getState().snapshot?.state.assets.assets[withId];
    const uses = only?.uses.flatMap((u) => (u.target ? [u.target] : []));
    const session = replaceSession.current;
    replacingNow.current = true;
    const r = await commitOps(
      [{ type: 'asset.replace', assetId: sel.id, withAssetId: withId, ...(uses ? { uses } : {}) }],
      only ? `Replace ${nameOf(sel)} in ${plural(n, 'place', 'places')}` : `Replace ${nameOf(sel)}`,
      undefined,
      only?.revision
    ).finally(() => (replacingNow.current = false));
    if (r) {
      // The picker it was chosen in closes; one opened again since stays as it is.
      if (replaceSession.current === session) {
        replaceSession.current++;
        setReplacing(false);
        setChoosing(null);
      }
      // Uses with a description of their own, or none now, are listed with both images for the author to check, also
      // after the project reopens.
      const review = (r.results?.[0]?.altReview ?? []) as AltReview[];
      if (review.length && r.entryId)
        keepAltReview({ entryId: r.entryId, assetId: sel.id, withId, review }, { workspaceKey: r.workspaceKey, revision: r.revision });
      const check = review.length > 0 && !!r.entryId && selectedNow.current === sel.id;
      const more = check ? ` Check the alt text in ${review.length === 1 ? 'one place' : `${review.length} places`} below.` : '';
      const where = only ? (n === 1 ? 'the place you chose' : `the ${n} places you chose`) : n === 1 ? 'its place' : `all ${n} places`;
      toast(`${target ? nameOf(target) : 'The new image'} now shows in ${where} instead of ${nameOf(sel)}.${more}`, 'info', undoAction(r));
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
    }
  };
  /**
   * Locate a missing file, give a present image a new one, or make missing copies again, and say how it went. `stay`:
   * the button stays (Replace file), so focus, dropped while it was disabled, goes back to it.
   */
  const fixFiles = async (run: () => Promise<{ ok: boolean; message?: string; action?: Toast['action'] }>, stay = false) => {
    if (fixing) return;
    setFixing(true);
    const from = stay && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus goes back only to the image the run began on: another opened meanwhile may have taken over its button.
    const shown = selectedNow.current;
    try {
      const r: { ok: boolean; message?: string; action?: Toast['action'] } = await run().catch((e: Error) => ({
        ok: false,
        message: e.message
      }));
      if (r.message) toast(r.message, r.ok ? 'info' : 'error', r.action);
      // The repair buttons go once the files are back: focus stays in the image's details.
      if (r.ok && !from) requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
    } finally {
      setFixing(false);
      if (from)
        requestAnimationFrame(() => {
          if (from.isConnected && selectedNow.current === shown && (!document.activeElement || document.activeElement === document.body))
            from.focus();
        });
    }
  };
  /**
   * Locate a missing original, or (`replace`) give a present image a new file (#4640). A different picture becomes the
   * image's file in one step that can be undone, and every use keeps its alt text: those written for the old picture,
   * and any left empty, are listed to check (#1385).
   */
  const locateFile = (a: AssetRecord, replace = false) =>
    fixFiles(async () => {
      const workspaceKey = getState().snapshot?.workspaceKey;
      const r = await api.project.locateAsset(a.id);
      if (!r.ok || !r.entryId || r.revision === undefined || !workspaceKey || getState().snapshot?.workspaceKey !== workspaceKey) return r;
      const undo = { entryId: r.entryId, workspaceKey, revision: r.revision };
      const review = r.altReview ?? [];
      // With nothing to check, a review still open from replacing this image stays. Main has saved it already, so a
      // project closed before this reply still offers it (controller.locateAsset).
      if (review.length)
        keepAltReview({ entryId: r.entryId, assetId: a.id, withId: a.id, review, ...(r.hash ? { picture: r.hash } : {}) }, undo);
      const check = review.length > 0 && selectedNow.current === a.id;
      const more = check ? ` Check the alt text in ${review.length === 1 ? 'one place' : `${review.length} places`} below.` : '';
      return { ...r, message: `${r.message ?? ''}${more}`, action: undoAction(undo) };
    }, replace);
  const removeOne = async (a: AssetRecord) => {
    const i = shown.findIndex((x) => x.id === a.id);
    const next = shown[i + 1] ?? shown[i - 1];
    const r = await commitOps([{ type: 'asset.remove', assetId: a.id }], `Remove ${nameOf(a)}`);
    if (r) {
      setSelected(null);
      toast(`Removed ${nameOf(a)}.`, 'info', undoAction(r));
      focusTile(next?.id);
    }
  };
  const removeMany = async (list: AssetRecord[]) => {
    const label = list.length === 1 ? `Remove ${nameOf(list[0])}` : `Remove ${list.length} unused images`;
    const r = await commitOps(
      list.map((a) => ({ type: 'asset.remove' as const, assetId: a.id })),
      label
    );
    if (r) {
      toast(`Removed ${plural(list.length, 'unused image', 'unused images')}.`, 'info', undoAction(r));
      if (list.length === unused.length) setFilter('all');
      focusTile(null);
    }
  };

  /**
   * Remove the selected images that nothing uses (#4636), in one step that can be undone; `kept` selected images are in
   * use and stay, which the toast says.
   */
  const removePicks = async (list: AssetRecord[], kept: number) => {
    if (removingPicks || !list.length) return;
    setRemovingPicks(true);
    try {
      const r = await commitOps(
        list.map((a) => ({ type: 'asset.remove' as const, assetId: a.id })),
        list.length === 1 ? `Remove ${nameOf(list[0])}` : `Remove ${list.length} images`
      );
      if (!r) return;
      const keptWords = kept ? ` Kept ${plural(kept, 'selected image', 'selected images')} that ${kept === 1 ? 'is' : 'are'} in use.` : '';
      toast(`Removed ${list.length === 1 ? nameOf(list[0]) : plural(list.length, 'image', 'images')}.${keptWords}`, 'info', undoAction(r));
    } finally {
      setRemovingPicks(false);
    }
  };

  /** Escape leaves the details (or the replace picker), unless it is reverting a field or clearing a search. */
  const onEscape = (fn: () => void) => (e: React.KeyboardEvent) => {
    const t = e.target as HTMLInputElement;
    if (
      e.key !== 'Escape' ||
      t.matches('textarea, input:not([type="search"]):not([type="checkbox"])') ||
      (t.matches('input:not([type="checkbox"])') && t.value)
    )
      return;
    e.stopPropagation();
    fn();
  };

  const isFileDrag = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragEnter: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setOver(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!over) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setOver(false);
      // A drop larger than the limit (a folder's contents, often by accident) is refused before a byte of it is read.
      const count = e.dataTransfer.files.length;
      if (count > MAX_DROPPED_FILES)
        return toast(`Drop up to ${MAX_DROPPED_FILES} files at a time. ${count} files were dropped, so none were added.`, 'error');
      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
      if (paths.length) void addImages(paths);
    }
  };

  addImagesNow.current = addImages;
  /**
   * ⌘V on the library (#4641): pictures on the clipboard, or the web addresses of pictures, go through the ordinary
   * import as a drop and Import from URL do (the review, and the matching of a picture already here). A picture with no
   * file of its own, and each one downloaded, is written to a private folder for the importer, released once the import
   * is done with it. A paste in a text field (the search, a name, alt text) is the field's, and one in a dialog is the
   * dialog's.
   */
  pasteNow.current = (e: ClipboardEvent) => {
    // Only with the focus on the library itself (never a hosted source's, a dialog's or a text field's).
    const at = document.activeElement;
    if (e.defaultPrevented || !e.clipboardData || !at?.closest('[data-assets-paste]') || editsText(at) || editsText(e.target)) return;
    e.preventDefault();
    const snapNow = getState().snapshot;
    if (!snapNow || getState().leaving) return;
    if (snapNow.readOnly) return toast(`Images can’t be added: ${snapNow.readOnly.reason.replace(/\.$/, '')}.`, 'error');
    if (importing || pasting.current) return toast('Images are still being added. Paste again once they’re in Assets.', 'info');
    const read = readAssetsPaste(e.clipboardData, (f: File) => api.pathForFile(f));
    if (read.kind === 'problem') return toast(read.message, 'error');
    void pasteIn(read, snapNow.workspaceKey);
  };
  const pasteIn = async (read: Exclude<ReturnType<typeof readAssetsPaste<File>>, { kind: 'problem' }>, opening: string) => {
    const job: { batch: string | null; opening: string } = { batch: null, opening };
    pasting.current = job;
    const here = () => pasting.current === job && getState().snapshot?.workspaceKey === opening && !getState().leaving;
    let handedOff = false;
    setAdding(true);
    try {
      let paths: string[];
      let failed: Array<{ url: string; problem: string }> = [];
      if (read.kind === 'urls') {
        job.batch = newId('download');
        const got = await api.project.downloadImages(job.batch, read.urls).catch((err: Error) => {
          // Without Electron's wrapping of a failed call, which says nothing to the author.
          const why = err.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
          if (here()) toast(`The images couldn’t be downloaded: ${why}`, 'error');
          return undefined;
        });
        if (got === undefined || !here()) return;
        if (got === null) return toast('Another import is still running. Paste again once it’s done.', 'info');
        paths = got.flatMap((g) => ('path' in g ? [g.path] : []));
        failed = got.flatMap((g) => ('problem' in g ? [g] : []));
      } else {
        const pathless = read.files.filter((f) => !f.path);
        let staged: string[] = [];
        if (pathless.length) {
          // Each is at most MAX_PASTE_BYTES: readAssetsPaste refused a larger one before its bytes were read.
          const pictures = await Promise.all(
            pathless.map(async ({ file }) => ({ type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }))
          ).catch((err: Error) => {
            if (here()) toast(`The pasted image couldn’t be read: ${err.message}`, 'error');
            return null;
          });
          if (!pictures || !here()) return;
          const r = await api.project
            .stagePastedImages(pictures, 'assets')
            .catch((err: Error) => ({ ok: false as const, message: `The pasted image couldn’t be added: ${err.message}` }));
          if (r.ok) job.batch = r.batch;
          if (!here()) return;
          if (!r.ok) return toast(r.message, 'error');
          staged = r.paths;
        }
        // In the order pasted: each copied picture where it is, each written one where it was written.
        let next = 0;
        paths = read.files.map((f) => f.path || staged[next++]).filter(Boolean);
      }
      if (failed.length) {
        // Without what may be private in an address (a sign-in, a query).
        const plain = (url: string) => (URL.canParse(url) ? new URL(url).host + new URL(url).pathname : 'an address');
        toast(
          failed.length === 1 && !paths.length
            ? `The image couldn’t be imported. ${failed[0].problem}`
            : `Not imported: ${failed.map((p) => `${plain(p.url)} (${p.problem.replace(/\.$/, '')})`).join(', ')}.`,
          'error'
        );
      }
      if (!paths.length) return;
      // The import says from here on what it is doing.
      handedOff = true;
      setAdding(false);
      // This render's, which knows what the panel shows now (a replacement chosen meanwhile, say).
      await addImagesNow.current(paths, 'image', true);
    } finally {
      if (job.batch) void api.project.releasePastedImages(job.batch).catch(() => undefined);
      if (pasting.current === job) pasting.current = null;
      if (!handedOff && !pasting.current) setAdding(false);
    }
  };
  const roving = shown.some((a) => a.id === activeTile) ? activeTile : (shown[0]?.id ?? null);
  shownNow.current = shown;
  /** Arrow keys, Home and End move between tiles by row and column, to tiles out of view too. The grid is one Tab stop:
   *  the tile last focused. */
  const gridKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    const at = document.activeElement;
    if (
      !(at instanceof HTMLElement) ||
      !at.matches('[data-asset]') ||
      !e.currentTarget.contains(at) ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey
    )
      return;
    const i = shown.findIndex((a) => a.id === at.dataset.asset);
    if (i < 0) return;
    // Space on an image while browsing starts selecting, with that image selected (#4636); Enter still opens it.
    // Held down, the repeats that follow are not presses: they would arm the button and take the image out again.
    // Widened, an image's details beside the grid close as selecting starts: a click then selects rather than opens.
    const browsingGrid = !sel || wide;
    if (e.key === ' ' && e.repeat && !replacing && browsingGrid) return e.preventDefault();
    if (e.key === ' ' && !picking && !replacing && browsingGrid && !snap.readOnly) {
      e.preventDefault();
      if (!e.repeat) {
        setPickNote(null);
        setSelected(null);
        startPicking([shown[i].id]);
      }
      return;
    }
    const cols = Math.min(gridApi.current?.columns() ?? 1, shown.length);
    // Left and Right follow the grid's reading direction: right to left, the next tile is drawn to the left (#4564).
    const step = rowStep(e.key, e.currentTarget);
    const to = step
      ? i + step
      : ({ ArrowUp: i - cols, ArrowDown: i + cols, Home: 0, End: shown.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    tileFor(shown[Math.max(0, Math.min(shown.length - 1, to))].id)?.focus();
  };
  // An image tile pressed and moved a few pixels is dragged onto the canvas, which outlines the image on the page it
  // would fill or replace (#505); the click that ends a drag opens nothing. A click, Enter or Space still opens it.
  const dragged = useRef(false);
  const dragFrom = (a: AssetRecord) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      dragged.current = false;
      if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
      const from = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
      const stop = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', stop, true);
        window.removeEventListener('pointercancel', stop, true);
        window.removeEventListener('blur', stop);
      };
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== from.pointer || Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_START) return;
        stop();
        // Refused for the reason Place on page gives (Preview, the AI working, the file missing...): said once, as the
        // drag would have started.
        const why = assetDropRefusal(a.id);
        if (why) {
          dragged.current = true;
          return toast(why, 'error');
        }
        if (!beginAssetDrag({ assetId: a.id, name: nameOf(a) }, { x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId })) return;
        dragged.current = true;
        window.getSelection()?.removeAllRanges();
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', stop, true);
      window.addEventListener('pointercancel', stop, true);
      window.addEventListener('blur', stop);
    },
    onDragStart: (e: React.DragEvent<HTMLElement>) => e.preventDefault()
  });
  /** Whether a click ends a drag. A keyboard's click never does. */
  const endsDrag = (e: React.MouseEvent<HTMLElement>) => {
    if (e.detail === 0) return false;
    const was = dragged.current;
    dragged.current = false;
    return was;
  };
  /**
   * `blocked` gives the reason a tile can't be picked here, or null. `picked`: the tile chosen so far, when picking
   * one is not yet acting on it (replacing in some places). `drag`: a tile can be dragged onto the canvas. `chosen`:
   * the images selected to group (#4223), each tile pressed or not. `member`: the group being built while selecting, whose
   * images are marked (#5984).
   */
  const grid = (
    onPick: (a: AssetRecord) => void,
    label: string,
    {
      blocked,
      picked,
      drag,
      chosen,
      member
    }: {
      blocked?: (a: AssetRecord) => string | null;
      picked?: string | null;
      drag?: boolean;
      chosen?: readonly string[];
      member?: { key: string; label: string } | null;
    } = {}
  ) => {
    const pressed = chosen && new Set(chosen);
    // The records the tiles drew last, kept for the images shown now only, so a removed image's goes with it.
    const drawn = tileRecords.current;
    const kept = new Map<string, AssetRecord>();
    tileRecords.current = kept;
    // The tile an event happened in, from the images this render shows: the tiles themselves hold no handlers.
    const tileOf = (e: React.SyntheticEvent) => {
      const id = (e.target as Element).closest?.('[data-asset]')?.getAttribute('data-asset');
      return id ? shown.find((x) => x.id === id) : undefined;
    };
    const tile = (i: number) => {
      const fresh = shown[i];
      const was = drawn.get(fresh.id);
      const a = was && sameTileRecord(was, fresh) ? was : fresh;
      kept.set(a.id, a);
      const gone = missingOf.get(a.id);
      return (
        <AssetTile
          key={a.id}
          a={a}
          reason={blocked?.(a) ?? null}
          hurt={damage(a, gone)}
          copies={gone?.variants.length ?? 0}
          broken={!!gone && copiesWrong(gone) === 'damaged'}
          thumbKey={filesKey(gone)}
          gone={!!gone}
          apart={sameNames.get(a.id)}
          picked={pressed ? pressed.has(a.id) : picked === undefined ? undefined : picked === a.id}
          selectable={!!pressed}
          // From the record as the project has it now: the record the tile keeps ignores its groups.
          member={member && inGroup(fresh, member.key) ? member.label : null}
          tabbable={a.id === roving}
          view={view}
          devUrl={devUrl}
          drag={!!drag}
          current={!!drag && wide && a.id === selected}
        />
      );
    };
    return (
      <>
        <span className="sr-only" id="asset-grid-keys">
          Arrow keys move between images.
          {drag && !snap.readOnly
            ? ' Enter opens an image, and Space selects it.'
            : chosen
              ? ' Space or Enter selects an image or clears it, and Escape stops selecting.'
              : ''}
        </span>
        <WindowedGrid
          className={`asset-grid${view === 'grid' ? '' : ` ${view}`}`}
          role="group"
          aria-label={label}
          aria-describedby="asset-grid-keys"
          count={shown.length}
          tile={tile}
          scroller={bodyRef}
          keep={[shown.findIndex((a) => a.id === roving)]}
          measures={(needle ? searchMeasures : drag || chosen ? browseMeasures : pickMeasures).current}
          // The rows measured hold while the same images are shown the same size.
          layoutKey={JSON.stringify([view, wide, assetSort, needle, series.key, group.key, mode, kindShown])}
          api={gridApi}
          onKeyDown={gridKeys}
          onFocus={(e) => {
            const a = tileOf(e);
            if (a) setActiveTile(a.id);
          }}
          onClick={(e) => {
            const a = tileOf(e);
            if (a && !(drag && endsDrag(e)) && !(blocked?.(a) ?? null)) onPick(a);
          }}
          {...(drag
            ? {
                onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
                  const a = tileOf(e);
                  if (a) dragFrom(a).onPointerDown(e);
                },
                onDragStart: (e: React.DragEvent<HTMLElement>) => {
                  if (tileOf(e)) e.preventDefault();
                }
              }
            : {})}
        />
      </>
    );
  };
  // The group and series shown, as a sentence names them: "Kitchen and Swatch".
  const { short: within, long: withinLong } = narrowedTo(group, series);
  // Whether anything but the search and the status filter is hiding images, and where, as a sentence says it.
  const narrowed = !!within || kindShown !== 'all';
  const where = within ? ` in ${within}` : '';
  const noMatches = (
    <div className="asset-nomatch">
      <p>
        {needle && mode === 'missing' && found.length ? (
          <>
            No {kindWords.many}
            {where} with missing files match “{query.trim()}”.
          </>
        ) : narrowed && mode === 'missing' && !needle ? (
          <>
            No {kindWords.many}
            {where} have missing files.
          </>
        ) : needle && mode === 'unchecked' && found.length ? (
          <>
            No {kindWords.many}
            {where} with alt text to check match “{query.trim()}”.
          </>
        ) : narrowed && mode === 'unchecked' && !needle ? (
          <>
            No {kindWords.many}
            {where} have alt text to check.
          </>
        ) : needle && mode === 'unused' && found.length ? (
          <>
            No unused {kindWords.many}
            {where} match “{query.trim()}”.
          </>
        ) : needle ? (
          <>
            No {kindWords.many}
            {where} match “{query.trim()}”.
          </>
        ) : narrowed && mode === 'unused' && found.length ? (
          <>
            Every {kindWords.one}
            {where} is in use.
          </>
        ) : kindShown !== 'all' ? (
          <>
            There are no {kindWords.many}
            {where || ' in this project'}.
          </>
        ) : within ? (
          <>There are no other images in {within}.</>
        ) : replacing ? (
          'There are no other images in this project yet. Import a replacement to use here.'
        ) : (
          'Every image is in use.'
        )}
      </p>
      {mode !== 'all' && found.length > 0 && (needle || narrowed) && (
        <button
          className="btn btn-sm"
          onClick={() => {
            setFilter('all');
            searchRef.current?.focus();
          }}
        >
          Show all {found.length}
        </button>
      )}
      {kindShown !== 'all' && (
        <button
          className="btn btn-sm"
          onClick={() => {
            setFormat('all');
            searchRef.current?.focus();
          }}
        >
          Show every format
        </button>
      )}
      {group.key && (
        <button
          className="btn btn-sm"
          onClick={() => {
            group.choose('');
            searchRef.current?.focus();
          }}
        >
          Show every group
        </button>
      )}
      {series.key && (
        <button
          className="btn btn-sm"
          onClick={() => {
            series.choose('');
            searchRef.current?.focus();
          }}
        >
          Clear series
        </button>
      )}
      {/* Selecting, with the search the only thing hiding the images, the selection bar's Clear search is already the way back. */}
      {needle && !(picking?.length && !series.key && !group.key && kindShown === 'all' && mode === 'all') && (
        <button
          className="btn btn-sm"
          onClick={() => {
            search('');
            searchRef.current?.focus();
          }}
        >
          Clear search
        </button>
      )}
    </div>
  );
  const filtering = !!(needle || series.key || group.key || kindShown !== 'all');
  // The group shown can be renamed or removed: its images stay either way.
  const groupTools = !replacing && !picking && group.key && !snap.readOnly && (
    <GroupTools key={group.key} group={group.list.find((g) => g.key === group.key)!} follow={group.follow} unfollow={group.unfollow} />
  );
  // While images are selected, the AI's offer steps aside for the selection; a run under way still shows.
  const altStrip = !replacing && <AltRunStrip quiet={!!picking} />;
  const browseTools = (
    <div className="asset-tools browsing">
      <div className="asset-search-row">
        <div className={`search${query ? ' has-query' : ''}`}>
          <Search />
          {/* The tab above already says Images, and one word stays whole beside the buttons at every width. */}
          <input
            ref={searchRef}
            className="input"
            type="search"
            placeholder="Search"
            value={query}
            onChange={(e) => search(e.target.value)}
            aria-label="Search images"
          />
          {query && (
            <Tooltip label="Clear">
              <button
                type="button"
                className="icon-btn sm search-clear"
                aria-label="Clear search"
                onClick={() => {
                  search('');
                  searchRef.current?.focus();
                }}
              >
                <X />
              </button>
            </Tooltip>
          )}
        </div>
        {/* Grid, List or Compact (#4637): the button shows the view chosen, the menu names them all. */}
        <Tooltip side="right" label="View">
          <button
            className="icon-btn asset-view"
            aria-label="View"
            {...viewMenu.triggerProps()}
            onClick={(e) =>
              viewMenu.openAt(
                e.currentTarget,
                ASSET_VIEWS.map((v) => ({
                  label: v.label,
                  icon: VIEW_ICONS[v.value],
                  checked: v.value === view,
                  onSelect: () => chooseView(v.value)
                })),
                'View'
              )
            }
          >
            {VIEW_ICONS[view]}
          </button>
        </Tooltip>
        {viewMenu.node}
        {/* Selecting images to put in a group or take out of one (#4223): a click then selects rather than opens. */}
        {!replacing && !snap.readOnly && (
          <Tooltip side="right" label="Select images">
            <button
              className="icon-btn asset-select"
              aria-pressed={!!picking}
              aria-label="Select images"
              disabled={pickBusy}
              onClick={() => {
                // Widened, an image's details beside the grid close: a click then selects rather than opens.
                if (!picking) {
                  setSelected(null);
                  startPicking([]);
                } else setPicking(null);
              }}
            >
              <ListChecks />
            </button>
          </Tooltip>
        )}
      </div>
      <AssetSortFilter
        series={series.list}
        value={series.key}
        onSeries={series.choose}
        groups={group.list}
        group={group.key}
        onGroup={group.choose}
        format={format}
        onFormat={replacing ? undefined : setFormat}
      />
      {!wide && groupTools}
      {!replacing && (unused.length > 0 || damaged.length > 0 || unchecked.length > 0) && (
        <Segmented
          radio
          full
          label="Filter images"
          value={mode}
          onChange={setFilter}
          options={[
            { value: 'all' as const, label: <>All {filterCounts && <span className="asset-count">{found.length}</span>}</> },
            ...(unused.length
              ? [
                  {
                    value: 'unused' as const,
                    label: <>Unused {filterCounts && <span className="asset-count">{foundUnused.length}</span>}</>
                  }
                ]
              : []),
            ...(damaged.length
              ? [
                  {
                    value: 'missing' as const,
                    label: <>Missing {filterCounts && <span className="asset-count">{foundDamaged.length}</span>}</>
                  }
                ]
              : []),
            ...(unchecked.length
              ? [
                  {
                    value: 'unchecked' as const,
                    label: <>Unchecked {filterCounts && <span className="asset-count">{foundUnchecked.length}</span>}</>
                  }
                ]
              : [])
          ]}
        />
      )}
      {/* Widened, the AI's offer ends the bar's first line, and the rows under it follow it, in the order they are read. */}
      {wide && altStrip}
      {wide && groupTools}
      {!replacing && !picking && mode === 'unused' && removable.length > 0 && (
        <div className="asset-cleanup">
          <p>
            {unusedImagesNote(removable.length, {
              search: !!needle,
              series: within || undefined,
              one: kindWords.one,
              many: kindWords.many
            })}
          </p>
          <button className="btn btn-sm btn-danger" onClick={() => void removeMany(removable)}>
            <Trash2 />{' '}
            {removable.length === 1
              ? 'Remove it'
              : needle || narrowed
                ? `Remove these ${removable.length}`
                : `Remove all ${removable.length}`}
          </button>
        </div>
      )}
      {!wide && altStrip}
      {/* What is selected, said as it changes: there from the first render, so the first pick is announced too. */}
      <p className="sr-only" role="status">
        {picks && picking
          ? `${
              picks.length || !hiddenPicks
                ? `${plural(picks.length, 'image', 'images')} selected${hiddenPicks ? `, and ${hiddenPicks} more out of view` : ''}`
                : `${plural(hiddenPicks, 'selected image is', 'selected images are')} out of view`
            }.${picking.length >= BATCH_CAP && pickNote ? ` ${pickNote}` : ''}`
          : ''}
      </p>
      <p className={filtering && shown.length ? 'asset-result' : 'sr-only'} role="status">
        {filtering
          ? `${within ? `${shown.length}${needle ? ' match' : ''} in ${withinLong}, out of` : `${shown.length} of`} ${mode === 'unused' ? plural(unused.length, 'unused image', 'unused images') : mode === 'missing' ? plural(damaged.length, 'image with missing files', 'images with missing files') : mode === 'unchecked' ? plural(unchecked.length, 'image with alt text to check', 'images with alt text to check') : plural(assets.length - (replacing ? 1 : 0), 'image', 'images')}`
          : mode === 'missing'
            ? `${plural(shown.length, 'image has', 'images have')} missing files`
            : mode === 'unchecked'
              ? `${plural(shown.length, 'image has', 'images have')} AI-written alt text to check`
              : ''}
      </p>
    </div>
  );

  let tools: React.ReactNode = null;
  let body: React.ReactNode;
  // Pinned under the scrolling images, outside them, so nothing the keyboard reaches is ever hidden behind it.
  let foot: React.ReactNode = null;
  if (sel && replacing) {
    const n = places.length || usage[sel.id] || 0;
    // Some places, chosen from the uses still there: one removed meanwhile drops out of the count and the change.
    const chosen = choosing ? places.filter((u) => u.target && choosing.chosen.includes(u.key)) : [];
    const picked = choosing?.pick ? (snap.state.assets.assets[choosing.pick] ?? null) : null;
    const choosable = places.filter((u) => u.target).length;
    const onPick = (a: AssetRecord) => {
      if (!choosing) return void replaceWith(a.id);
      // Nothing changes while a replacement is on its way. Picked here, it wins over one still being imported.
      if (replacingNow.current) return;
      replaceSession.current++;
      setChoosing((c) => c && { ...c, pick: a.id });
    };
    // Ticked places that no longer show this image (removed, or given another since): said, and left out.
    const lost = choosing ? choosing.chosen.filter((k) => !places.some((u) => u.key === k && u.target)).length : 0;
    const startChoosing = () => {
      replaceSession.current++;
      setChoosing({ chosen: places.flatMap((u) => (u.target ? [u.key] : [])), pick: null });
      // The button that opened the list goes with it: focus lands on the first place, inside the labelled group.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-choose input:not(:disabled)')?.focus());
    };
    const stopChoosing = () => {
      replaceSession.current++;
      setChoosing(null);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-choose-open')?.focus());
    };
    const tick = (key: string, on: boolean) =>
      setChoosing((c) => c && { ...c, chosen: on ? [...c.chosen.filter((k) => k !== key), key] : c.chosen.filter((k) => k !== key) });
    const only = places.length === 1 ? places[0] : null;
    // A swap applies at once, and a place chosen gets the picture as it is, so a damaged one can't be picked: its files
    // are repaired first, in its details.
    const unusable = (a: AssetRecord) => {
      const hurt = damage(a, missingOf.get(a.id));
      return hurt === 'copies'
        ? `Some of its smaller copies are ${copiesWrong(missingOf.get(a.id)!)}. Make them again in its details first.`
        : hurt === 'damaged' || hurt === 'changed'
          ? `Its original file is ${hurt}, so it can’t be used here. Open its details to fix it first.`
          : hurt
            ? 'Its file is missing, so it can’t be used here. Locate it first.'
            : null;
    };
    // A picked image whose files went missing since is no longer the pick: the places stay ticked, and the foot asks for another.
    const pick = picked && !unusable(picked) ? picked : null;
    const pickLost = !!picked && !pick;
    // Two pictures can share a name: the foot names the pick the way its tile does.
    const pickName = pick ? (sameNames.get(pick.id) ? `${nameOf(pick)} (${sameNames.get(pick.id)})` : nameOf(pick)) : '';
    const blockedCount = shown.filter((a) => unusable(a)).length;
    // Only Cancel and the search stay put; what is being replaced scrolls away with the images.
    tools = (
      <div className="asset-replace-top">
        <div className="asset-detail-top">
          <button className="btn btn-sm btn-ghost asset-back" autoFocus onClick={closeReplace}>
            <ArrowLeft /> Cancel
          </button>
        </div>
        {browseTools}
      </div>
    );
    const importOffer = (
      <div className="asset-replace-add">
        <button
          className="btn btn-sm"
          disabled={importing}
          onClick={() =>
            void (async () => {
              const session = replaceSession.current;
              const r = await importFiles(undefined, 'image');
              if (replaceSession.current !== session) return;
              // Applied only while the picker is still open for this image, and only for the one file chosen, come in
              // cleanly. Choosing places, it is picked for them, to replace there once the author says so. Otherwise a
              // photo the import review showed (converted or made web-sized) waits here to be picked: that review's button
              // said Add, not Replace.
              if (r.chosen === 1 && r.ids.length === 1 && !r.failed && (choosing || !r.reviewed)) {
                if (choosing) {
                  // A file the library already had as this very image is no replacement for it.
                  if (r.ids[0] !== sel.id) setChoosing((c) => c && { ...c, pick: r.ids[0] });
                } else void replaceWith(r.ids[0]);
              } else {
                const next = r.ids.find((id) => id !== sel.id);
                if (!next) return;
                setPickQ('');
                pickSeries.choose('');
                pickGroup.choose('');
                focusTile(next);
              }
            })()
          }
        >
          <ImagePlus /> Import a replacement…
        </button>
        <p>
          {choosing
            ? 'One file is picked as soon as it’s added. Several wait here for you to pick.'
            : 'One file is used straight away. Several, or a photo that needs a check first, wait here for you to pick.'}
        </p>
      </div>
    );
    if (choosing)
      foot = (
        // What the change will do, and the button that makes it, stay in view below the images being picked from.
        <div className="asset-choose-foot">
          <p className="asset-choose-sum" role="status">
            {lost > 0 &&
              `${lost === 1 ? 'A place you ticked no longer shows' : `${lost} places you ticked no longer show`} ${nameOf(sel)}. `}
            {!chosen.length
              ? 'Tick at least one place.'
              : pick
                ? // In a narrow sidebar the first sentence is enough: the unticked rows above say which places keep it.
                  `${pickName} will show in ${chosen.length === n ? `all ${n} places` : `${chosen.length} of ${n} places`}.${chosen.length < n && !narrow ? ` ${n - chosen.length === 1 ? 'The other place keeps' : `The other ${n - chosen.length} places keep`} ${nameOf(sel)}.` : ''}`
                : pickLost && picked
                  ? `${nameOf(picked)} can’t be used now: its files are missing. Pick another image to show in ${plural(chosen.length, 'place', 'places')}.`
                  : `Pick the image to show in ${plural(chosen.length, 'place', 'places')}.`}
          </p>
          <div className="asset-choose-actions">
            <button
              className="btn btn-sm btn-primary"
              disabled={!pick || !chosen.length}
              onClick={() => pick && void replaceWith(pick.id, { uses: chosen, revision: snap.revision })}
            >
              <Replace /> {chosen.length ? `Replace in ${plural(chosen.length, 'place', 'places')}` : 'Replace'}
            </button>
            <button className="btn btn-sm btn-ghost" onClick={stopChoosing}>
              Every place instead
            </button>
          </div>
        </div>
      );
    body = (
      <div className={`asset-replace${narrow ? ' narrow' : ''}`}>
        <div className="asset-replace-head">
          {damage(sel, missingOf.get(sel.id)) === 'all' ? (
            <span className="asset-thumb asset-thumb-gone">
              <ImageOff aria-hidden="true" />
            </span>
          ) : (
            <Thumb a={sel} devUrl={devUrl} />
          )}
          <div>
            <Tooltip side="right" label={`Replace ${nameOf(sel)}`} clipped>
              <h4>Replace {nameOf(sel)}</h4>
            </Tooltip>
            <p>
              {choosing ? (
                'Tick the places to change, then pick the image to show there.'
              ) : only ? (
                <>
                  Pick the image to show in <b>{only.what ? `${only.what} on ${only.where}` : only.where}</b> instead.
                </>
              ) : n === 1 ? (
                'Pick the image to show in its place instead.'
              ) : (
                `Pick the image to show in all ${n} places instead.`
              )}
              {choosing ? (narrow ? '' : ' You can undo it.') : ' It changes as soon as you pick, and you can undo it.'}
            </p>
            {!choosing && n > 1 && choosable > 0 && (
              <button className="link-btn asset-choose-open" onClick={startChoosing}>
                Choose places…
              </button>
            )}
          </div>
        </div>
        {choosing && (
          <fieldset className="asset-choose">
            <legend>
              Places to change{' '}
              <span className="asset-count">
                {chosen.length} of {n}
              </span>
            </legend>
            <ul>
              {places.map((u) => {
                const Icon = PLACE_ICON[u.icon];
                const go = showUse(snap.state, u);
                return (
                  <li key={u.key}>
                    <label className="asset-use">
                      <input
                        type="checkbox"
                        checked={!!u.target && choosing.chosen.includes(u.key)}
                        disabled={!u.target}
                        onChange={(e) => tick(u.key, e.target.checked)}
                      />
                      <Icon aria-hidden="true" />
                      <span className="asset-choose-place">
                        <span className="where">{u.where}</span>
                        <span className="sr-only">, </span>
                        <span className="what">{u.what}</span>
                      </span>
                      {!u.target && <span className="asset-use-hint">Only Replace everywhere can change this one.</span>}
                    </label>
                    {go && (
                      <Tooltip side="right" label={showLabel(snap.state, u)}>
                        <button className="btn btn-sm btn-ghost asset-choose-show" onClick={go} aria-label={showLabel(snap.state, u)}>
                          <ChevronRight />
                        </button>
                      </Tooltip>
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}
        {!narrow && importOffer}
        {blockedCount > 0 && (
          <p className="asset-blocked-note">
            <TriangleAlert aria-hidden="true" />
            <span>
              {blockedCount === 1 ? 'One image has' : `${blockedCount} images have`} missing files, so{' '}
              {blockedCount === 1 ? 'it can’t' : 'they can’t'} be used here. Repair {blockedCount === 1 ? 'it' : 'them'} in{' '}
              {blockedCount === 1 ? 'its' : 'their'} details first.
            </span>
          </p>
        )}
        {shown.length
          ? grid(onPick, choosing ? 'Image to show in the places ticked' : `Images to use instead of ${nameOf(sel)}`, {
              blocked: unusable,
              picked: choosing ? (pick?.id ?? null) : undefined
            })
          : noMatches}
        {/* In a narrow sidebar the candidates come first, so one shows above the pinned foot; the offer follows them, in
            reading and tab order alike. */}
        {narrow && importOffer}
      </div>
    );
  } else if (sel) {
    const used = usage[sel.id] ?? 0;
    // Two imports can share a name ("hero"): what an author can see of them tells them apart.
    const apart = sameNames.get(sel.id);
    // One place the image is used: a way to it, or how it is changed where it can't be opened.
    const placeRow = (p: (typeof places)[number]) => {
      const Icon = PLACE_ICON[p.icon];
      const go = onPage(showUse(snap.state, p));
      const hint = go ? undefined : changeHint(snap.state, p);
      const inner = (
        <>
          <Icon aria-hidden="true" />
          <span className="where">{p.where}</span>
          <span className="sr-only">, </span>
          <span className="what">{p.what}</span>
          {go && <ChevronRight className="go" aria-hidden="true" />}
        </>
      );
      return (
        <li key={p.key}>
          {go ? (
            <Tooltip side="right" label={showLabel(snap.state, p)}>
              <button className="asset-use" onClick={go}>
                {inner}
              </button>
            </Tooltip>
          ) : (
            // A theme component's design or starting image can't be opened: say how it is changed.
            <Tooltip side="right" label={`${p.what} on ${p.where}`} clipped>
              <span className="asset-use static">
                {inner}
                {hint && <span className="asset-use-hint">{hint}</span>}
              </span>
            </Tooltip>
          )}
        </li>
      );
    };
    const gone = missingOf.get(sel.id);
    const hurt = damage(sel, gone);
    const copies = gone?.variants.length ?? 0;
    // Copies that are there but can't be shown (#1459), named so the author knows which file it is.
    const broken = gone?.damaged ?? [];
    const placement = imagePlacement();
    // Placed straight on the page, the picture comes in a section of its own (elementWhere), and the button says so.
    const newSection = !!placement.at && placement.at.owner.kind === 'page' && !placement.at.parentId;
    const offer = webPlan && 'format' in webPlan ? webPlan : null;
    // Only a picture copies are made of, of a known size, can be cropped or turned (#1932).
    const editSource = editSourceOf(sel);
    const editable = sel.kind === 'image' && isCopyMime(editSource.mime) && editSource.width > 0 && editSource.height > 0;
    const sameSize = !!offer && offer.width === sel.width && offer.height === sel.height;
    const onePlace = (places.length || used) === 1;
    const place = async () => {
      if (placingNow.current || !placement.at) return;
      // Placed, the image shows on the page: widened Assets goes back to the sidebar so the page is in view (#5229).
      if (wide) setState({ assetsExpanded: null });
      placingNow.current = true;
      setPlacing(true);
      try {
        await placeAsset(sel.id, placement.key);
      } finally {
        placingNow.current = false;
        setPlacing(false);
      }
    };
    body = (
      <div className="asset-detail" id="asset-detail">
        {wide ? (
          // Beside the grid, nothing is gone to go back to: the details close, and the focus stays where the author is.
          <div className="asset-detail-top">
            {/* The name stays in view as the details scroll: the pane's one heading, not repeated under the picture. */}
            <h4 className="asset-detail-name">{nameOf(sel)}</h4>
            {/* A search or filter can leave the image open with its tile out of the results: the edit stays open. */}
            {!shown.some((a) => a.id === sel.id) && <span className="asset-detail-outside">Not in these results</span>}
            {/* In a short pane the fields start below the first screen: a way straight to them, as Used in goes to the
                places. The heading takes focus, so the next Tab is Name. */}
            <button
              className="link-btn asset-fields-jump"
              onClick={() => {
                const head = document.getElementById('asset-fields-title');
                head?.setAttribute('tabindex', '-1');
                head?.scrollIntoView({
                  block: 'start',
                  behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
                });
                head?.focus({ preventScroll: true });
              }}
            >
              Edit details
            </button>
            <Tooltip label="Close details" keys="Esc">
              <button className="icon-btn md asset-back asset-close" aria-label="Close details" onClick={back}>
                <X />
              </button>
            </Tooltip>
          </div>
        ) : (
          <div className="asset-detail-top">
            {/* Back goes to the grid as it was left, so it names what that grid shows. */}
            <button className="btn btn-sm btn-ghost asset-back" autoFocus onClick={back}>
              <ArrowLeft />{' '}
              {mode === 'missing'
                ? 'Missing images'
                : mode === 'unused'
                  ? 'Unused images'
                  : mode === 'unchecked'
                    ? 'Unchecked images'
                    : filtering
                      ? 'Back to results'
                      : 'All images'}
            </button>
            <span className="asset-detail-name" aria-hidden="true">
              {nameOf(sel)}
            </span>
          </div>
        )}
        <div className="asset-preview">
          {nothingShows(sel, hurt, copies) ? (
            <span className="asset-preview-off">
              <ImageOff aria-hidden="true" />
              No file left to show.
            </span>
          ) : devUrl ? (
            <Picture
              key={filesKey(gone)}
              a={sel}
              devUrl={devUrl}
              maxHeight={176}
              fallback={
                <span className="asset-preview-off">
                  <ImageOff aria-hidden="true" />
                  This preview couldn’t load.
                </span>
              }
            />
          ) : (
            <span className="asset-preview-off">
              <ImageIcon aria-hidden="true" />
              The picture appears once the site preview is running.
            </span>
          )}
        </div>
        <div className="asset-ident">
          {!wide && <h4>{nameOf(sel)}</h4>}
          <p className="asset-meta">
            {[
              sel.width && sel.height ? `${sel.width} × ${sel.height}` : '',
              // The size recorded is not that of a file damaged or changed since.
              gone?.originalProblem ? '' : formatBytes(sel.bytes),
              formatType(sel.mime)
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
          {typeof sel.originalName === 'string' && sel.originalName.trim() && sel.originalName !== nameOf(sel) && (
            <p className="asset-meta asset-original" data-testid="asset-original-name">
              Original file: <span>{sel.originalName}</span>
            </p>
          )}
          {sel.stockSource && (
            // Who made it and where it came from, each a link to its page, and the licence it is under.
            <p className="asset-meta asset-stock" data-testid="asset-stock-credit">
              {sel.stockSource.creator ? `Photo by ${sel.stockSource.creator} on ` : 'Photo from '}
              <button
                data-external-link
                type="button"
                className="link-btn"
                onClick={() => void api.app.openExternal(sel.stockSource!.landingUrl)}
              >
                {stockSourceName(sel.stockSource.source)}
              </button>
              ,{' '}
              <button
                data-external-link
                type="button"
                className="link-btn"
                onClick={() => void api.app.openExternal(sel.stockSource!.licenseUrl)}
              >
                {stockLicenseName(sel.stockSource.license, sel.stockSource.licenseVersion)}
              </button>
            </p>
          )}
          {apart && (
            <p className="asset-meta" data-testid="asset-same-name">
              Another image has this name. This one: {apart}.
            </p>
          )}
          {/* Where it is used answers on the first screen; the list itself follows the details, so this goes to it. */}
          <p className="asset-meta asset-used-line">
            {used ? (
              <button
                className="link-btn asset-used-jump"
                onClick={() => {
                  // The heading takes focus, so the next Tab is the first place.
                  const head = document.getElementById('asset-uses-title');
                  head?.setAttribute('tabindex', '-1');
                  head?.scrollIntoView({
                    block: 'start',
                    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
                  });
                  head?.focus({ preventScroll: true });
                }}
              >
                Used in {plural(places.length || used, 'place', 'places')}
              </button>
            ) : (
              'Not used anywhere yet'
            )}
          </p>
        </div>
        {gone && (
          <div className="asset-note asset-missing" role="note">
            <TriangleAlert aria-hidden="true" />
            <div>
              {hurt === 'all' ? (
                <span>
                  <b>File missing.</b> This picture{sel.variants?.length ? ' and its smaller copies are' : ' is'} no longer in the project
                  folder, so {!used ? 'it can’t be shown' : onePlace ? 'the place below shows nothing' : 'the places below show nothing'}.{' '}
                  {!used ? '' : onePlace ? 'Its use and alt text are kept. ' : 'Every use and its alt text are kept. '}Locate the file to
                  bring it back{used ? ' (another picture chosen there shows in every place)' : ''}, or{' '}
                  {used ? 'replace it everywhere' : 'remove the image below'}.
                </span>
              ) : hurt === 'original' ? (
                <span>
                  <b>{copies ? 'Original and some smaller copies missing.' : 'Original missing.'}</b>{' '}
                  {used
                    ? `${onePlace ? 'The place below still shows' : 'The places below still show'} ${copies ? 'its other smaller copies, though some screen sizes may show nothing,' : 'its smaller copies,'} but you can’t export the site while it uses this image.`
                    : `${copies ? 'Some smaller copies' : 'Its smaller copies'} are still here, but the original is the file the website is built from.`}{' '}
                  Locate the file to bring it back{used ? ' (another picture chosen there shows in every place)' : ''}, or{' '}
                  {used ? 'replace it everywhere' : 'remove the image below'}.
                </span>
              ) : hurt === 'damaged' || hurt === 'changed' ? (
                <span>
                  <b>{hurt === 'damaged' ? 'Original damaged.' : 'Original changed.'}</b> The file in the project folder (
                  <span className="asset-damaged-files">{sel.file}</span>){' '}
                  {hurt === 'damaged' ? 'is no longer a whole picture.' : 'is not the picture this image was added as.'}{' '}
                  {(sel.variants?.length ?? 0) > copies &&
                    (hurt === 'damaged' ? 'Its smaller copies still show. ' : 'Its smaller copies still show the earlier picture. ')}
                  {used > 0 && 'You can’t export the site while it uses this image. '}
                  {hurt === 'damaged'
                    ? 'Locate the original, restore a saved version from History, or choose another picture.'
                    : 'To keep the new picture, choose that file with Replace file. To go back, restore a saved version from History, or move the file out of the project folder and locate the original.'}
                </span>
              ) : (
                <span>
                  <b>
                    {!broken.length
                      ? copies === 1
                        ? 'A smaller copy is missing.'
                        : `${copies} smaller copies are missing.`
                      : broken.length === copies
                        ? copies === 1
                          ? 'A smaller copy is damaged.'
                          : `${copies} smaller copies are damaged.`
                        : `${copies} smaller copies are missing or damaged.`}
                  </b>{' '}
                  {broken.length > 0 && (
                    <>
                      {broken.length === 1 ? 'Damaged: ' : 'Damaged files: '}
                      <span className="asset-damaged-files">{broken.map((f) => f.split('/').pop()).join(', ')}</span>.{' '}
                    </>
                  )}
                  Some screen sizes may show {broken.length ? 'a broken picture' : 'nothing'} until {copies === 1 ? 'it is' : 'they are'}{' '}
                  made again from the original.
                </span>
              )}
              <div className="asset-missing-actions">
                {originalUnusable(gone) ? (
                  <>
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={fixing || editing || !!snap.readOnly}
                      onClick={() => void locateFile(sel)}
                    >
                      <FileSearch /> Locate file…
                    </button>
                    {used > 0 && (
                      <button className="btn btn-sm asset-replace-open" onClick={openReplace}>
                        <Replace /> Replace everywhere…
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={fixing || editing || !!snap.readOnly}
                    onClick={() => void fixFiles(() => api.project.regenerateAssetCopies(sel.id))}
                  >
                    <RefreshCw /> {copies === 1 ? 'Make the copy again' : 'Make copies again'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        {altToCheck.map(({ review, checks }, n) => {
          // Located with a different picture, the image itself has a new file; otherwise another image took its places,
          // and its check shows with both.
          const relinked = review.withId === review.assetId;
          const replacement = !relinked && sel.id === review.withId;
          const other = snap.state.assets.assets[replacement ? review.assetId : review.withId];
          const one = checks.length === 1;
          const title = `asset-alt-review-title-${n}`;
          return (
            <div
              key={review.entryId}
              className="asset-note asset-alt-review"
              role="note"
              aria-labelledby={title}
              data-testid="asset-alt-review"
            >
              <TriangleAlert aria-hidden="true" />
              <div>
                <span>
                  <b id={title}>Check the alt text in {one ? 'one place' : `${checks.length} places`}.</b>{' '}
                  {relinked ? (
                    <>
                      {one ? 'It now shows' : 'They now show'} the new file, but {one ? 'its' : 'their'} alt text was written for the old
                      picture, or is empty.
                    </>
                  ) : replacement ? (
                    <>
                      {one ? 'It now shows' : 'They now show'} this image, but {one ? 'its' : 'their'} alt text was written for{' '}
                      {other ? <b>{nameOf(other)}</b> : 'the image this one replaced'}, or is empty.
                    </>
                  ) : (
                    <>
                      {one ? 'It now shows' : 'They now show'} <b>{nameOf(other ?? sel)}</b>, but {one ? 'its' : 'their'} alt text was
                      written for this image, or is empty.
                    </>
                  )}
                </span>
                <ul>
                  {checks.map((c, i) => {
                    const Icon = PLACE_ICON[c.icon];
                    // Why the place is listed, read with the row it belongs to.
                    const why = `asset-alt-why-${n}-${i}`;
                    const go = onPage(goToPlace(snap.state, c));
                    const inner = (
                      <>
                        <Icon aria-hidden="true" />
                        <span className="where">{c.where}</span>
                        <span className="sr-only">, </span>
                        <span className="what">{c.what}</span>
                        {go && <ChevronRight className="go" aria-hidden="true" />}
                      </>
                    );
                    const row = (ai?: RowAltWriter) => (
                      <li key={c.key}>
                        {go ? (
                          <Tooltip side="right" label={showLabel(snap.state, c)}>
                            <button className="asset-use" onClick={go} aria-describedby={why}>
                              {inner}
                            </button>
                          </Tooltip>
                        ) : (
                          <span className="asset-use static">
                            {inner}
                            {/* A theme component's starting image can't be opened, so neither can its alt text. */}
                            {c.definitionId && (
                              <span className="asset-use-hint">Part of the theme: its alt text can’t be changed here</span>
                            )}
                          </span>
                        )}
                        <span className="asset-alt-text" id={why}>
                          {c.reason === 'custom' ? `${relinked ? 'Carried over' : 'Kept its own'}: “${c.alt}”` : 'No alt text'}
                          {ai?.held && !(c.definitionId && !go) && <span className="asset-use-hint">{ai.held}</span>}
                        </span>
                        {ai?.action && <span className="asset-alt-ai">{ai.action}</span>}
                        {ai?.panel}
                      </li>
                    );
                    // A use left with no alt text of its own is described here, for where it sits (#4270); one a
                    // component holds says where its alt text is changed instead.
                    if (c.reason !== 'missing') return row();
                    if (!reviewAltField(snap.state, c.use)) {
                      const held = reviewAltHeld(snap.state, c.use);
                      return row(held ? { action: null, panel: null, held } : undefined);
                    }
                    return (
                      // Each image's details are their own: leaving them drops a description under way.
                      <AltRowWriter
                        key={`${sel.id}:${c.key}`}
                        find={(s) => reviewAltField(s, c.use)}
                        name={() => `${c.what} on ${c.where}`}
                      >
                        {(ai) => row(ai)}
                      </AltRowWriter>
                    );
                  })}
                </ul>
                <div className="asset-note-actions">
                  {/* A read-only project saves nothing of its workspace: Done would come back when it reopens. */}
                  <button
                    className="btn btn-sm"
                    disabled={!!snap.readOnly}
                    onClick={() => {
                      dropAltReview(review.entryId);
                      requestAnimationFrame(() => document.querySelector<HTMLElement>('.asset-detail .asset-back')?.focus());
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        <div className="asset-place">
          <AssetPrimary on={!!placement.at && !gone && !altToCheck.length} />
          {/* Placing the picture, with where it goes right under the button. The button says when it makes a section of
              its own, so it is never mistaken for filling a picture field the Inspector shows. It is placed only once its
              files are whole, as Replace everywhere and the gallery picker require; while a missing file or an alt text
              check asks for something, placing it again is not the next step, so it gives up the primary. */}
          <button
            className={`btn btn-sm asset-place-btn${gone || altToCheck.length ? '' : ' btn-primary'}`}
            disabled={!placement.at || !!gone}
            aria-describedby="asset-place-where"
            onClick={() => void place()}
          >
            <ImageDown /> {placing ? 'Placing…' : newSection ? 'Add as new section' : 'Place on page'}
          </button>
          <p className="asset-why" id="asset-place-where" data-testid="asset-place-where">
            {gone?.original ? (
              'Locate the file to place this image or use it in AI chat.'
            ) : gone?.originalProblem ? (
              'Fix the original file to place this image or use it in AI chat.'
            ) : gone ? (
              `Make the missing ${copies === 1 ? 'copy' : 'copies'} again to place this image.`
            ) : placement.at ? (
              <>
                {capitalize(newSection ? placement.where.lead.replace(/^in a new section /, '') : placement.where.lead)}{' '}
                <b>{placement.where.target}</b>
                {placement.where.within ? (
                  <>
                    {' in '}
                    <b>{placement.where.within}</b>
                  </>
                ) : null}
                {placement.where.node ? ` on ${placement.page}` : ''}. Select something on the page to put it elsewhere.
              </>
            ) : (
              placement.reason
            )}
          </p>
          {/* Only the image's ID and name go to the AI; the picture stays on this computer. Apart from placing it, so the
              line above is about the primary alone. */}
          {aiOn && (
            <Tooltip side="right" state={originalUnusable(gone) ? undefined : 'Attaches this image to your next AI message'}>
              <button
                className="btn btn-sm btn-ghost asset-action asset-to-chat"
                disabled={originalUnusable(gone)}
                aria-describedby={originalUnusable(gone) ? 'asset-place-where' : undefined}
                onClick={() => attachToChat(snap.workspaceKey, sel.id)}
              >
                <Sparkles /> Use in AI chat
              </button>
            </Tooltip>
          )}
        </div>
        {(editable || !gone?.original) && (
          <div className="asset-edit-row">
            {/* What the file's tools reach is said where they are, not only in their tooltips: every place it is used. */}
            {used > 0 && (
              <p className="asset-meta asset-edit-scope" data-testid="asset-edit-scope">
                Changes to the file show in {onePlace ? 'the place' : `all ${places.length || used} places`} it is used.
              </p>
            )}
            {/* A missing file is located from its note; a present one gets a new version here, and every use follows. */}
            {!gone?.original && (
              <Tooltip
                side="right"
                state={
                  snap.readOnly
                    ? snap.readOnly.reason
                    : 'Shows a new version of the picture everywhere it is used. Its uses and alt text stay.'
                }
              >
                <button
                  className="btn btn-sm btn-ghost asset-action"
                  data-testid="asset-replace-file"
                  disabled={!!snap.readOnly || fixing || editing}
                  onClick={() => void locateFile(sel, true)}
                >
                  <FileUp /> Replace file…
                </button>
              </Tooltip>
            )}
            {editable && (
              <Tooltip
                side="right"
                state={
                  snap.readOnly
                    ? snap.readOnly.reason
                    : originalUnusable(gone) && !sel.edit
                      ? 'Locate the file to crop or rotate this image'
                      : !devUrl
                        ? 'The picture appears once the site preview is running'
                        : 'Crops or rotates the picture everywhere it is used. The original is kept.'
                }
              >
                <button
                  className="btn btn-sm btn-ghost asset-action"
                  data-testid="asset-crop"
                  // An edited image is made again from its original, so one whose own file has gone can still be cropped.
                  disabled={!devUrl || !!snap.readOnly || (originalUnusable(gone) && !sel.edit) || editing || fixing}
                  onClick={() => setCropping({ asset: sel, opening: snap.workspaceKey })}
                >
                  <Crop /> Crop and rotate…
                </button>
              </Tooltip>
            )}
            {editable && convertTargets(sel).length > 0 && (
              <Tooltip
                side="right"
                state={
                  snap.readOnly
                    ? snap.readOnly.reason
                    : contentMode(snap)
                      ? 'Content mode protects how pictures look: unlock design editing to convert one.'
                      : originalUnusable(gone)
                        ? 'Locate the file to convert this image'
                        : `Makes it ${convertTargets(sel)
                            .map((m) => CONVERT_LABELS[m])
                            .join(' or ')} to load faster, everywhere it is used.`
                }
              >
                <button
                  className="btn btn-sm btn-ghost asset-action"
                  data-testid="asset-convert"
                  disabled={!!snap.readOnly || contentMode(snap) || originalUnusable(gone) || convertBusy || fixing}
                  onClick={() => setConverting({ asset: sel, opening: snap.workspaceKey })}
                >
                  <FileType /> Convert format…
                </button>
              </Tooltip>
            )}
            {editable && sel.edit && (
              <p className="asset-meta" data-testid="asset-edited">
                {sel.edit.crop && sel.edit.rotate ? 'Cropped and rotated' : sel.edit.crop ? 'Cropped' : 'Rotated'} from the{' '}
                {sel.edit.source.width} × {sel.edit.source.height} original.{' '}
                <button
                  className="link-btn"
                  disabled={editing || fixing || !!snap.readOnly}
                  onClick={() => void applyEdit({ asset: sel, opening: snap.workspaceKey }, null)}
                >
                  Restore original
                </button>
              </p>
            )}
          </div>
        )}
        {/* Advice and facts about the file come after its actions, so placing it stays the first (#6805); the notices that
            ask for something first (a missing file, alt text to check) stay above them. */}
        {/* Advice about the original's size means nothing while the original is gone. */}
        {sel.bytes > LARGE && !originalUnusable(gone) && (
          <div className="asset-note" role="note" data-testid="asset-large-note">
            <Info aria-hidden="true" />
            <div>
              <span>
                <b>Large file.</b>{' '}
                {sel.variants?.length
                  ? `Pages load smaller copies, but the ${formatBytes(sel.bytes)} original is still part of the site.`
                  : `At ${formatBytes(sel.bytes)} it will slow pages down.`}{' '}
                {webPlan === undefined
                  ? ''
                  : offer
                    ? `${sameSize ? `A ${offer.format} copy at the same ${offer.width} × ${offer.height} is far lighter.` : `A web-sized copy (${offer.format}, ${offer.width} × ${offer.height}) keeps it light.`} ${used ? `It takes this one’s ${onePlace ? 'place' : 'places'}; the original stays in Assets.` : 'It’s added beside this one, which you can then remove.'}`
                    : webPlan
                      ? 'A web-sized copy would be less than a third lighter, so none is offered.'
                      : used
                        ? 'Save a lighter copy, add it, and use it with Replace everywhere.'
                        : 'Save a lighter copy, add it, then remove this one.'}
              </span>
              {offer && (
                <div className="asset-note-actions">
                  <button className="btn btn-sm" data-testid="asset-web-copy" disabled={copying} onClick={() => void makeWebCopy()}>
                    {copying ? <Spinner /> : <ImagePlus />}{' '}
                    {used
                      ? `Use a ${sameSize ? `lighter ${offer.format}` : 'web-sized'} copy in ${plural(places.length || used, 'place', 'places')}`
                      : sameSize
                        ? `Make a lighter ${offer.format} copy`
                        : 'Make a web-sized copy'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        {recordsLocation && (
          // A fact about the file, not a task: flat, under the notes that ask for something.
          <p className="asset-note asset-fact" role="note" data-testid="asset-location-note">
            <MapPin aria-hidden="true" />
            <span>
              <b>Records where it was taken.</b> Website files leave the location and camera details out; the original and an editable
              project export keep them.
            </span>
          </p>
        )}
        <section className="asset-fields" aria-labelledby="asset-fields-title">
          <h5 id="asset-fields-title">Details</h5>
          <Field label="Name" error={nameError}>
            <DraftInput
              value={sel.name}
              onLive={() => nameError && setNameError(null)}
              onCommit={(v) => {
                if (!v.trim()) {
                  setNameError('An image needs a name, so the old one was kept.');
                  return false;
                }
                setNameError(null);
                if (v.trim() === sel.name) return;
                void applyOps([{ type: 'asset.update', assetId: sel.id, name: v.trim() }], 'Rename image');
              }}
            />
          </Field>
          <Field
            label="Suggested alt text"
            action={altAi.action}
            hint="Filled in when you place it, for people who can’t see it. Say what matters, without “image of”; mark a purely decorative image where you place it."
          >
            <DraftInput
              id="asset-alt-suggestion"
              multiline
              rows={2}
              limit={TEXT_LIMITS.altSuggestion}
              keep={`asset:${sel.id}:altSuggestion`}
              keepWhile={assetAlive(sel.id)}
              aria-describedby={altUnchecked(sel) ? 'asset-alt-unchecked-note' : undefined}
              onDirty={onAltDirty}
              value={sel.altSuggestion ?? ''}
              onCommit={(v) => void applyOps([{ type: 'asset.update', assetId: sel.id, altSuggestion: v }], 'Edit alt suggestion')}
            />
          </Field>
          {altAi.panel}
          {/* AI's words no one has read yet (#4263): new places start with them and sharing cards publish them as they are. */}
          {altUnchecked(sel) && (
            <div className="asset-note asset-alt-unchecked" role="note" data-testid="asset-alt-unchecked">
              <Sparkles aria-hidden="true" />
              <div>
                <span id="asset-alt-unchecked-note">
                  <b>Written by AI, not checked yet.</b> New places start with it and sharing cards show it as it is. Change it, or confirm
                  it if it’s right.
                </span>
                <div className="asset-note-actions">
                  <button
                    className="btn btn-sm"
                    data-testid="asset-alt-confirm"
                    aria-describedby="asset-alt-unchecked-note"
                    disabled={!!snap.readOnly}
                    onFocus={() => (confirmFocused.current = true)}
                    // Focus moved anywhere else; focus lost as the note goes (Confirm out of the page) goes to the words.
                    onBlur={(e) => e.currentTarget.isConnected && (confirmFocused.current = false)}
                    onClick={() => {
                      // Only the words as saved are confirmed: a change still in the field (saved as it was left, held
                      // while the AI works, or refused) is no check of them, and new words clear the mark themselves.
                      const field = document.getElementById('asset-alt-suggestion');
                      if (field instanceof HTMLTextAreaElement && lineText(field.value) !== lineText(sel.altSuggestion ?? '')) return;
                      // And only the words shown: AI's newer words, still on their way here, are never checked unseen.
                      void applyOps(
                        [{ type: 'asset.update', assetId: sel.id, altSuggestionUnchecked: false }],
                        'Confirm alt suggestion',
                        undefined,
                        snap.revision
                      );
                    }}
                  >
                    <Check /> Confirm
                  </button>
                </div>
              </div>
            </div>
          )}
          <Field label="Private note" hint="What’s in it and where it fits. It helps you and the AI pick images.">
            <DraftInput
              multiline
              rows={2}
              limit={TEXT_LIMITS.assetDescription}
              keep={`asset:${sel.id}:description`}
              keepWhile={assetAlive(sel.id)}
              placeholder="For example: team photo outside the studio, summer"
              value={sel.description ?? ''}
              onCommit={(v) => void applyOps([{ type: 'asset.update', assetId: sel.id, description: v }], 'Edit image note')}
            />
          </Field>
          {/* The author's own groups it is in (#4223): only for finding images here and when choosing one. */}
          <Field
            label="Groups"
            hint="Your own groups, for finding images together here and when choosing one. The website never shows them."
          >
            <ImageGroups image={sel} disabled={!!snap.readOnly} />
            {!snap.readOnly && <GroupEditor key={sel.id} ids={[sel.id]} groups={browseGroup.list} />}
          </Field>
        </section>
        <section className="asset-uses" aria-labelledby="asset-uses-title">
          <h5 id="asset-uses-title">{used ? `Used in ${plural(places.length || used, 'place', 'places')}` : 'Not used anywhere yet'}</h5>
          {places.length > 0 && <ul>{places.slice(0, 4).map(placeRow)}</ul>}
          {/* The rest under a fold that stays put: it opens below itself, so the pointer and the next Tab land on them. */}
          {places.length > 4 && (
            <Disclosure
              className="asset-more"
              open={allPlaces}
              onToggle={(e) => setAllPlaces(e.currentTarget.open)}
              summary={`${places.length - 4} more ${places.length - 4 === 1 ? 'place' : 'places'}`}
            >
              <ul>{places.slice(4).map(placeRow)}</ul>
            </Disclosure>
          )}
          <div className="asset-actions">
            {used ? (
              <>
                {/* A missing original offers Replace everywhere in its note, beside Locate file. */}
                {!originalUnusable(gone) && (
                  <button className="btn btn-sm asset-replace-open" onClick={openReplace}>
                    <Replace /> Replace everywhere…
                  </button>
                )}
                <p className="asset-why">
                  To remove this image, replace it or take it out of {places.length === 1 ? 'the place' : 'the places'} above first.
                </p>
              </>
            ) : (
              <button className="btn btn-sm btn-danger" onClick={() => void removeOne(sel)}>
                <Trash2 /> Remove image
              </button>
            )}
          </div>
        </section>
      </div>
    );
  } else if (assets.length === 0) {
    body = (
      <div className="asset-empty">
        <button className={`asset-drop${over ? ' over' : ''}`} onClick={() => void addImages()} disabled={importing}>
          <span className="asset-drop-icon">
            <ImageIcon aria-hidden="true" />
          </span>
          <b>Add images</b>
          <span>Drop files here, or click to choose</span>
          <small>JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF</small>
        </button>
        <p>
          Or{' '}
          <button className="link-btn" onClick={openUrlImport} disabled={importing}>
            import from a URL
          </button>
          , such as an image on your current website
          {remoteShell ? (
            '.'
          ) : (
            <>
              , or{' '}
              <button className="link-btn" onClick={openStock} disabled={importing}>
                search free stock photos
              </button>
              .
            </>
          )}
        </p>
        <p>Images you add are copied into this project, so the site keeps working wherever it goes.</p>
      </div>
    );
  } else ({ tools, body, foot } = browseView(snap.workspaceKey));
  // Widened, an image's details open beside the images rather than in their place (#5229).
  const details = wide && sel && !replacing ? body : null;
  if (details) ({ tools, body, foot } = browseView(snap.workspaceKey));

  /**
   * The images browsed: the search and filters over them, the grid, and, while selecting, the selection bar (#5984): what
   * is selected and what is out of view, the group the images are being put in with Add as its one filled action, then
   * the file actions, apart. Widened it sits over the images, beside the picks the eye has just made; in the sidebar,
   * under them, where the grid keeps the panel's height.
   */
  function browseView(opening: string) {
    let foot: React.ReactNode = null;
    if (picks && picking) {
      const all = picks.length > 0 && picks.length === shown.length;
      const some = picks.length > 0 && !all;
      // Select all adds the images shown to those selected out of view, so it can reach the cap with fewer shown.
      const tooMany = !all && hiddenPicks + shown.length > BATCH_CAP;
      const busy = !!batchProgress || removingPicks;
      const records = picks.map((id) => assetsDoc?.[id]).filter((a): a is AssetRecord => !!a);
      const removablePicks = records.filter((a) => !usage[a.id]);
      const inUse = records.length - removablePicks.length;
      const locked = contentMode(snap);
      const overCap = picks.length > BATCH_CAP;
      // What hides the rest, as the sentence and its way back say it.
      const searched = !!needle;
      const narrowedAlso = !!(series.key || group.key) || kindShown !== 'all' || mode !== 'all';
      const hiddenBy = searched && narrowedAlso ? 'the search and filters' : searched ? 'the search' : 'the filters';
      // Why a file action can't run, said in its tooltip, which stays reachable from the keyboard.
      const convertWhy = locked
        ? 'Content mode protects how pictures look: unlock design editing to convert them.'
        : overCap
          ? `Convert works on up to ${BATCH_CAP} images at a time.`
          : !records.length
            ? 'Select the images to convert first.'
            : undefined;
      const removeWhy =
        records.length && !removablePicks.length
          ? records.length === 1
            ? 'This image is in use, so it can’t be removed.'
            : `All ${records.length} selected images are in use, so none can be removed.`
          : overCap
            ? `Remove works on up to ${BATCH_CAP} images at a time.`
            : !records.length
              ? 'Select the images to remove first.'
              : inUse
                ? `${inUse === 1 ? '1 selected image is' : `${inUse} selected images are`} in use, so Remove keeps ${inUse === 1 ? 'it' : 'them'}.`
                : undefined;
      const canConvert = !!records.length && !busy && !locked && !overCap;
      const canRemove = !!removablePicks.length && !busy && !overCap;
      // The count Remove would take, and when some selected images stay because they are in use, that they do.
      // Counted even for one while some are out of view, so the button says it leaves those alone.
      const counted = hiddenPicks > 0;
      const removeLabel = !canRemove
        ? 'Remove'
        : inUse
          ? `Remove ${removablePicks.length} unused`
          : removablePicks.length === 1 && !counted
            ? 'Remove'
            : `Remove ${removablePicks.length}`;
      const convertLabel = canConvert && (records.length > 1 || counted) ? `Convert ${records.length}…` : 'Convert…';
      const count = shown.length
        ? hiddenPicks
          ? `${picks.length} of ${shown.length} shown selected`
          : `${picks.length} of ${shown.length} selected`
        : 'No images shown';
      foot = (
        <div className={`asset-select-bar${wide ? ' above' : ' asset-choose-foot'}`} role="region" aria-label="Selected images">
          <div className="asset-select-head">
            <Tooltip
              label={
                tooMany
                  ? picking.length >= BATCH_CAP
                    ? `${BATCH_CAP} images are selected, the most at a time. Clear some to select others.`
                    : `Select all works on up to ${BATCH_CAP} images. Search or filter to show fewer, or click them one by one.`
                  : undefined
              }
            >
              <label className={`asset-select-all${tooMany || busy || !shown.length ? ' disabled' : ''}`}>
                {/* Past the cap it stays focusable, so the keyboard reaches the tooltip saying why. */}
                <input
                  type="checkbox"
                  ref={(el) => {
                    if (el) el.indeterminate = some;
                  }}
                  checked={all}
                  aria-disabled={tooMany || undefined}
                  disabled={busy || !shown.length}
                  // Refused before the box toggles, so it keeps its mixed mark.
                  onClick={(e) => tooMany && e.preventDefault()}
                  onChange={() =>
                    !tooMany &&
                    setPicking((p) => {
                      const rest = (p ?? []).filter((id) => !shownSet.has(id));
                      return all ? rest : [...rest, ...shown.map((a) => a.id)];
                    })
                  }
                />
                {hiddenPicks ? 'Select all shown' : 'Select all'}
              </label>
            </Tooltip>
            <div className="asset-select-count">
              <p className="asset-choose-sum">{count}</p>
              {hiddenPicks > 0 && (
                <p className="asset-select-hidden">
                  {`${hiddenPicks}${picks.length ? ' more' : ''} selected ${hiddenPicks === 1 ? 'image is' : 'images are'} hidden by ${hiddenBy} and won’t change.`}{' '}
                  <button type="button" className="link-btn" onClick={showAllPicks}>
                    {searched && narrowedAlso ? 'Clear search and filters' : searched ? 'Clear search' : 'Clear filters'}
                  </button>
                </p>
              )}
              {/* A pick refused at the cap says why, beside the count it would have changed. */}
              {picking.length >= BATCH_CAP && pickNote && <p className="asset-select-hidden asset-select-cap">{pickNote}</p>}
            </div>
            <button className="btn btn-sm btn-ghost asset-select-done" disabled={busy} onClick={leavePicking}>
              Done
            </button>
          </div>
          <div className="asset-select-actions">
            <GroupEditor
              batch
              primary
              counted={counted}
              onLeave={() => (document.querySelector<HTMLElement>('.asset-grid [data-asset][tabindex="0"]') ?? searchRef.current)?.focus()}
              ids={picks}
              groups={group.list}
              name={dest}
              onName={setDest}
              disabled={busy}
            />
            <div className="asset-select-files">
              <Tooltip label={convertWhy}>
                <button
                  className="btn btn-sm"
                  data-testid="asset-batch-convert"
                  aria-disabled={!canConvert || undefined}
                  onClick={() => canConvert && setBatchConvert({ assets: records, opening })}
                >
                  <FileType /> {convertLabel}
                </button>
              </Tooltip>
              <Tooltip label={removeWhy}>
                <button
                  className="btn btn-sm btn-danger"
                  data-testid="asset-batch-remove"
                  aria-disabled={!canRemove || undefined}
                  onClick={() => canRemove && void removePicks(removablePicks, inUse)}
                >
                  <Trash2 /> {removeLabel}
                </button>
              </Tooltip>
            </div>
          </div>
        </div>
      );
    }
    const destKey = picks ? groupKey(dest) : '';
    const member = destKey ? (group.list.find((g) => g.key === destKey) ?? null) : null;
    const body = (
      <>
        {shown.length
          ? picks
            ? grid(togglePick, 'Images to select', { chosen: picks, member: member && { key: member.key, label: member.label } })
            : grid((a) => openDetails(a.id), 'Images', { drag: true })
          : noMatches}
        {!filtering && mode === 'all' && <p className="asset-drop-hint">You can also drop files anywhere on this panel.</p>}
      </>
    );
    return { tools: browseTools, body, foot };
  }

  // The library is browsed, its kinds' tabs and Add over it: always but while an image's details or Replace take the
  // images' place (in the sidebar; widened, the details sit beside them).
  const browsing = !replacing && (!sel || !!details);
  // A media host is shown only while the library is browsed: replacing an image, choosing one for places, or selecting
  // images for a group picks from the library alone, so the switcher and its hosts step aside then.
  const switchable = !remoteShell && browsing && !choosing && !picking;
  const hosted = switchable && shownSource !== PROJECT_SOURCE ? (mediaHosts.connections?.find((c) => c.id === shownSource) ?? null) : null;
  // What every image on the site says to a screen reader, its uses in pages and posts included (#4143). It covers the
  // whole site, as Storage does, so it sits on Storage's line by name (#6805), and keeps that line when Storage has
  // nothing to report.
  const reviewAlt = section === 'images' && !hosted && assets.length > 0 && (
    <button className="btn btn-sm btn-ghost asset-review-alt" onClick={() => setState({ modal: { kind: 'alt-text' } })}>
      Review alt text
    </button>
  );
  /** What takes a paste: the library's head and body, never a hosted source's. */
  const pasteProps = hosted ? {} : { 'data-assets-paste': '' };
  // The images and, widened, an image's details beside them (#5229), under the bar, which spans both so nothing in it moves
  // as the details open. The grid's column is the same element either way, so opening or closing the details never draws
  // the grid again from its top.
  const barAbove = wide && !!picking && !replacing;
  const imagesView = (
    <>
      {tools}
      <div ref={splitRef} className={`asset-split${details ? ' has-details' : ''}${foot ? ' has-foot' : ''}`}>
        <div className="asset-split-main">
          {/* Widened, the selection bar sits over the images it counts; otherwise what is chosen sits under them. */}
          {barAbove && foot}
          <div ref={bodyRef} className={`panel-body${assets.length ? '' : ' asset-body-empty'}`}>
            {body}
          </div>
          {!barAbove && foot}
        </div>
        {details && (
          <section className="asset-inspector" aria-label={`Details of ${nameOf(sel!)}`}>
            <div ref={detailsRef} className="panel-body asset-inspector-body">
              {details}
            </div>
          </section>
        )}
      </div>
    </>
  );
  // One Add in the head for every kind, empty or not, in the same place and form: the kind is in its words.
  const add =
    section === 'fonts'
      ? { label: 'Add fonts', run: () => void addFonts(), title: 'Choose WOFF2, WOFF, TTF or OTF font files' }
      : section === 'documents'
        ? { label: 'Add documents', run: () => void addDocuments(), title: 'Choose PDFs or other files for visitors to download' }
        : section === 'videos'
          ? { label: 'Add videos', run: () => void addVideos(), title: 'Choose MP4 or WebM videos for the site to play' }
          : section === 'audio'
            ? { label: 'Add audio', run: () => void addAudio(), title: 'Choose MP3, M4A, Ogg, Opus or WAV recordings for the site to play' }
            : { label: 'Add images', run: () => void addImages(), title: 'Choose images to add, or drop files anywhere on this panel' };
  // An empty kind needs no count: its tab says so when opened. The bar shows counts only where all five fit (above).
  // A long library reads "99+" so the counts stay bounded; the exact number is in the tab's panel.
  const tabCount = (n: number) => n > 0 && <span className="asset-count">{n > 99 ? '99+' : n}</span>;
  // Missing files: an alert mark in the tab's top corner; its words are the tab's tooltip and description (`hint`).
  const tabWarn = <TriangleAlert className="asset-tab-warn" aria-hidden="true" />;
  /** A file tab's search and order, once it has files to find. */
  const fileFind = (s: Section, files: AssetRecord[], one: string, noun: string) => {
    const words = searchTerms(viewOf(s).q);
    return (
      files.length > 0 && (
        <FileFind
          one={one}
          noun={noun}
          view={viewOf(s)}
          onView={setView(s)}
          found={files.filter((a) => matchesSearch(a, words)).length}
          total={files.length}
        />
      )
    );
  };

  // Escape leaves an image's details (or Replace), or selecting, before anything else: from the head as from the body.
  const escapeKey = sel ? onEscape(replacing ? closeReplace : back) : picking && !replacing ? onEscape(leavePicking) : undefined;
  return (
    <>
      {/* Outside what takes dropped files: one dropped on the dialog is not for the panel. */}
      {urlImport && urlImport.opening === snap.workspaceKey && (
        <UrlImportDialog
          draft={urlImport.draft}
          onClose={(text) => {
            urlKept.current = text.trim() ? { opening: urlImport.opening, text } : null;
            setUrlImport(null);
          }}
          onDownloaded={(...got) => void importDownloaded(urlImport.opening, ...got)}
        />
      )}
      {stock && stock === snap.workspaceKey && (
        <StockPhotoDialog onClose={() => setStock(null)} onDownloaded={(path, release) => void importStock(stock, path, release)} />
      )}
      {/* Files can be dropped on the head too: it is part of the panel the drop overlay covers. Escape there leaves what
          the body has open first, as it does in the body, before the editor's own Escape puts widened Assets back. */}
      <div className="panel-head asset-head" {...(hosted ? {} : dropProps)} {...pasteProps} onKeyDown={hosted ? undefined : escapeKey}>
        {switchable ? (
          <SourceSwitcher
            source={hosted ? hosted.id : PROJECT_SOURCE}
            connections={mediaHosts.connections}
            error={mediaHosts.error}
            readOnly={snap.readOnly?.reason ?? null}
            onChoose={chooseSource}
            onAdd={() => setConnecting(snap.workspaceKey)}
            onRetry={() => loadMediaHosts(snap.workspaceKey)}
          />
        ) : (
          <h3>Assets</h3>
        )}
        {!hosted && browsing && section === 'fonts' && (
          <Tooltip side="right" label="Font library" state="Open-license fonts that come with SiteOrigin Studio, or any from Fontsource">
            <button className="icon-btn md asset-lib" onClick={() => setFontLibrary(true)} disabled={importing} aria-label="Font library">
              <BookType />
            </button>
          </Tooltip>
        )}
        {/* A toggle keeps one name; whether it is on is its pressed state, drawn and spoken. */}
        {widens && (
          <Tooltip side="right" label="Expand" state={wide ? 'Put Assets back in the sidebar' : 'Widen Assets across the editor'}>
            <button className="icon-btn md asset-expand" aria-pressed={wide} aria-label="Expand" onClick={toggleWide}>
              {wide ? <Minimize2 /> : <Maximize2 />}
            </button>
          </Tooltip>
        )}
        {/* Images from the web (#3283, #5205): one button, so the head keeps its one line at every width. */}
        {!hosted && browsing && section === 'images' && (
          <Tooltip
            side="right"
            label="From the web"
            state={remoteShell ? 'Copy images from the web by their address' : 'Search free stock photos, or copy images by their address'}
          >
            <button
              className="icon-btn md asset-lib asset-web"
              disabled={importing}
              aria-label="Add from the web"
              {...webMenu.triggerProps()}
              onClick={(e) =>
                webMenu.openAt(
                  e.currentTarget,
                  [
                    // A live session's guest has no stock photo search: its downloads would be the host's computer's.
                    ...(remoteShell
                      ? []
                      : [{ label: 'Stock photos…', icon: <Images />, onSelect: () => !importingNow.current && openStock() }]),
                    { label: 'Import from URL…', icon: <Link />, onSelect: () => !importingNow.current && openUrlImport() }
                  ],
                  'Add from the web'
                )
              }
            >
              <Globe />
            </button>
          </Tooltip>
        )}
        {webMenu.node}
        {!hosted && browsing && (
          <Tooltip side="right" state={add.title}>
            <button className="btn btn-sm asset-add" onClick={add.run} disabled={importing}>
              <Plus aria-hidden="true" /> {add.label}
            </button>
          </Tooltip>
        )}
        {fontLibrary && <FontLibraryDialog onClose={() => setFontLibrary(false)} />}
      </div>
      {connecting === snap.workspaceKey && (
        <ConnectorDialog
          opening={connecting}
          onClose={() => setConnecting(null)}
          onSaved={(c) => {
            changeMediaHosts(connecting, { saved: c });
            setConnecting(null);
            chooseSource(c.id);
            toast(`${c.label} is connected. Its files show here.`);
          }}
        />
      )}
      {hosted ? (
        <div className="asset-host">
          <HostedMedia
            key={hosted.id}
            opening={snap.workspaceKey}
            connection={hosted}
            readOnly={snap.readOnly?.reason ?? null}
            onRemoved={(removed) => {
              changeMediaHosts(removed.opening, { removed: removed.id });
              // Another source chosen while the removal was on its way stays chosen.
              if (sourceNow.current === removed.id && getState().snapshot?.workspaceKey === removed.opening) chooseSource(PROJECT_SOURCE);
              toast(`${removed.label} was disconnected. Its files are still on the host.`);
            }}
          />
        </div>
      ) : (
        <div className="asset-host" ref={hostAt} {...dropProps} {...pasteProps} onKeyDown={escapeKey}>
          {adding && (
            <p className="asset-importing" role="status">
              <Spinner decorative /> Adding files…
            </p>
          )}
          {browsing ? (
            <Tabs<Section>
              value={section}
              // Widened, an image's details show beside the images: another kind's tab closes them as it goes back to the
              // sidebar, so its own list shows there rather than a picture's details.
              onChange={(next) => {
                if (next !== 'images') setSelected(null);
                setSection(next);
              }}
              label="Kinds of asset"
              idBase="asset-section"
              className="dock-tabs asset-sections"
              panelClassName="asset-section"
              options={[
                {
                  value: 'images',
                  label: <>Images {tabCount(assets.length)}</>,
                  // Images with missing files are flagged on their tab too, seen from any other tab.
                  extra: damaged.length ? tabWarn : undefined,
                  hint: damaged.length ? `${plural(damaged.length, 'image has', 'images have')} missing files` : undefined,
                  panel: () => imagesView
                },
                {
                  value: 'videos',
                  label: <>Videos {tabCount(videos.length)}</>,
                  // A video whose file has gone is flagged on its tab, so it is found without opening the tab.
                  extra: missingVideos ? tabWarn : undefined,
                  hint: missingVideos ? `${plural(missingVideos, 'video has', 'videos have')} a missing file` : undefined,
                  panel: () => (
                    <>
                      {fileFind('videos', videos, 'video', 'videos')}
                      <div className={`panel-body${videos.length ? '' : ' asset-body-empty'}`}>
                        <FileList
                          view={viewOf('videos')}
                          onView={setView('videos')}
                          kind="video"
                          state={snap.state}
                          docs={videos}
                          usage={usage}
                          missingOf={missingOf}
                          reveal={shownVideo}
                          onRevealed={videoRevealed}
                          onAdd={() => void addVideos()}
                          adding={importing}
                          over={over}
                          devUrl={devUrl}
                        />
                      </div>
                    </>
                  )
                },
                {
                  value: 'audio',
                  label: <>Audio {tabCount(recordings.length)}</>,
                  // A recording whose file has gone is flagged on its tab, so it is found without opening the tab.
                  extra: missingAudio ? tabWarn : undefined,
                  hint: missingAudio ? `${plural(missingAudio, 'recording has', 'recordings have')} a missing file` : undefined,
                  panel: () => (
                    <>
                      {fileFind('audio', recordings, 'recording', 'recordings')}
                      <div className={`panel-body${recordings.length ? '' : ' asset-body-empty'}`}>
                        <FileList
                          view={viewOf('audio')}
                          onView={setView('audio')}
                          kind="audio"
                          state={snap.state}
                          docs={recordings}
                          usage={usage}
                          missingOf={missingOf}
                          reveal={shownAudio}
                          onRevealed={audioRevealed}
                          onAdd={() => void addAudio()}
                          adding={importing}
                          over={over}
                          devUrl={devUrl}
                        />
                      </div>
                    </>
                  )
                },
                {
                  value: 'documents',
                  // Five tabs fit the sidebar only with this one's shorter name (CSS swaps it by the bar's width). The form not
                  // drawn is display:none, so the tab's name is always the word on screen (WCAG 2.5.3).
                  label: (
                    <>
                      <span className="asset-tab-long">Documents</span>
                      <span className="asset-tab-short">
                        Docs<span className="sr-only"> (Documents)</span>
                      </span>{' '}
                      {tabCount(documents.length)}
                    </>
                  ),
                  // A document whose file has gone is flagged on its tab, so it is found without opening the tab.
                  extra: missingDocs ? tabWarn : undefined,
                  hint: missingDocs ? `${plural(missingDocs, 'document has', 'documents have')} a missing file` : undefined,
                  panel: () => (
                    <>
                      {fileFind('documents', documents, 'document', 'documents')}
                      <div className={`panel-body${documents.length ? '' : ' asset-body-empty'}`}>
                        <FileList
                          view={viewOf('documents')}
                          onView={setView('documents')}
                          kind="document"
                          state={snap.state}
                          docs={documents}
                          usage={usage}
                          missingOf={missingOf}
                          reveal={shownDocument}
                          onRevealed={revealed}
                          onAdd={() => void addDocuments()}
                          adding={importing}
                          over={over}
                        />
                      </div>
                    </>
                  )
                },
                {
                  value: 'fonts',
                  label: <>Fonts {tabCount(fonts.length)}</>,
                  extra: lostFonts ? tabWarn : undefined,
                  hint: lostFonts
                    ? `${plural(lostFonts, 'font is', 'fonts are')} missing ${lostFonts === 1 ? 'its file' : 'their files'}`
                    : undefined,
                  panel: () => (
                    <>
                      {fileFind('fonts', fonts, 'font file', 'font files')}
                      <div className={`panel-body${fonts.length ? '' : ' asset-body-empty'}`}>
                        {fonts.length > 0 ? (
                          <>
                            {!fonts.some((a) => matchesSearch(a, searchTerms(viewOf('fonts').q))) && (
                              <NoFiles noun="fonts" view={viewOf('fonts')} onView={setView('fonts')} />
                            )}
                            <FontList
                              fonts={fonts}
                              usage={usage}
                              missingOf={missingOf}
                              reveal={shownFont}
                              onRevealed={fontRevealed}
                              terms={searchTerms(viewOf('fonts').q)}
                              sort={viewOf('fonts').sort}
                            />
                          </>
                        ) : (
                          // The empty kinds' one pattern: a drop target that is also the chooser, then where the fonts go next.
                          <div className="asset-empty">
                            <button className={`asset-drop${over ? ' over' : ''}`} onClick={() => void addFonts()} disabled={importing}>
                              <span className="asset-drop-icon">
                                <FileType aria-hidden="true" />
                              </span>
                              <b>Add fonts</b>
                              <span>Drop files here, or click to choose</span>
                              <small>WOFF2, WOFF, TTF or OTF</small>
                            </button>
                            <p>
                              Or add families from the{' '}
                              <button className="link-btn" onClick={() => setFontLibrary(true)}>
                                font library
                              </button>
                              . Then choose them for headings or body text in{' '}
                              <button className="link-btn" onClick={() => openSiteStyles()}>
                                Site styles
                              </button>
                              .
                            </p>
                          </div>
                        )}
                      </div>
                    </>
                  )
                }
              ]}
            />
          ) : (
            imagesView
          )}
          {browsing && (storage.info || reviewAlt) && (
            <StorageSummary
              info={storage.info}
              aside={reviewAlt}
              onFree={() => {
                // The dialog shows the figures as they are when it opens.
                storage.refresh();
                setFreeing(true);
              }}
            />
          )}
          {freeing && storage.info && <FreeSpaceDialog info={storage.info} onClose={() => setFreeing(false)} refresh={storage.refresh} />}
          {cropping && (
            <CropRotateDialog
              asset={cropping.asset}
              devUrl={devUrl}
              busy={editing}
              onApply={(edit) => void applyEdit(cropping, edit)}
              rebuild={originalUnusable(missingOf.get(cropping.asset.id))}
              // Only an edited image has an original of its own to locate; any other's file is located in its details.
              onLocate={cropping.asset.edit ? () => locateSource(cropping.asset) : undefined}
              onClose={() => setCropping(null)}
            />
          )}
          {converting && (
            <ConvertFormatDialog
              assets={[converting.asset]}
              busy={convertBusy}
              error={convertError}
              onChoose={() => setConvertError(null)}
              onConvert={(target) => {
                setConvertError(null);
                void applyConvert(converting, target);
              }}
              onClose={() => setConverting(null)}
            />
          )}
          {batchConvert && (
            <ConvertFormatDialog
              batch
              assets={batchConvert.assets}
              unavailable={noOriginal}
              busy={!!batchProgress}
              progress={batchProgress}
              error={null}
              onChoose={() => {}}
              onConvert={(target) => void applyBatchConvert(batchConvert, target)}
              onStop={stopBatch}
              onClose={() => setBatchConvert(null)}
            />
          )}
          {over && (assets.length > 0 || section !== 'images' || !!sel) && (
            <div className="asset-drop-overlay" aria-hidden="true">
              <div>
                <Upload />
                <b>Drop to add files</b>
                <span>They’re copied into this project</span>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
