import { isDraftPage } from '@engine/published-state';
import { entryByline } from '@shared/authors';
import './PostsPanel.css';
import {
  memo,
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Bold,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleHelp,
  Ellipsis,
  Clock,
  Code,
  Eye,
  FileCheck,
  FileText,
  HardDriveDownload,
  LoaderCircle,
  FileX,
  ImageOff,
  PenLine,
  ImagePlus,
  Italic,
  Link,
  List,
  ListChecks,
  ListIndentDecrease,
  ListIndentIncrease,
  LayoutTemplate,
  Library,
  ListOrdered,
  Newspaper,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Search,
  Settings2,
  Table,
  Tags,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  TriangleAlert,
  Unlink,
  Upload
} from 'lucide-react';
import type { Collection, EntryDoc, FormerPage, ImageValue, LinkCount, LinkRel, LinkValue, ProjectState, RichText } from '@shared/types';
import { copiesWrong, type ProjectSnapshot } from '@shared/api';
import type { SeoSubject } from '@shared/seo';
import {
  collectionHasBody,
  collectionKind,
  entryRoute,
  entrySlugFollowsTitle,
  hasDetailPages,
  isScheduledEntry,
  isSyncedCollection,
  orderedEntries
} from '@shared/collections';
import { collectionLanguage, entryTranslationMembers, languageKey, translationGroup } from '@shared/languages';
import { languageName } from './VisitorText';
import { formatCalendarDate, instantMs, isCalendarDate, todayDate } from '@shared/dates';
import { useScheduleTick, useTickAt } from '../lib/schedule-tick';
import { linkRoutes } from '@shared/archives';
import {
  AUTHOR_LINK_FOLDER,
  COLLECTION_LINK_PREFIX,
  DOCUMENT_LINK_PREFIX,
  DOCUMENT_OPEN_FOLDER,
  documentMode,
  documentText,
  ENTRY_LINK_PREFIX,
  STOREFRONT_LINK_PREFIX,
  entryTarget,
  linkFromTarget,
  linkToTarget,
  richTextToPlain,
  sameRichText
} from '@shared/richtext';
import { formerPage, pageAtAddress } from '@shared/former-pages';
import { isLinkedFile } from '../lib/documents';
import { linkIndexes } from '../lib/link-indexes';
import { OPEN_FILE_LABEL, withScheme } from '../lib/article-links';
import { linkableDue, linkableEntries as linkablePosts, linkableLabel } from '../lib/linkable-entries';
import { relsFromAttribute } from '@shared/link-rel';
import { newId } from '@shared/ids';
import { normalizeRichText, withoutUnheldLinks } from '@engine/values';
import { EngineError } from '@engine/tree';
import { assetLabels, sortAssets } from '@shared/asset-order';
import { matchesSearch, searchTerms } from '@shared/asset-search';
import { backFromContent, backLabel } from '../lib/collection-jumps';
import {
  api,
  applyOps,
  applyWith,
  claimRefusals,
  commitDraft,
  commitIfUnchanged,
  commitOps,
  confirmDialog,
  getConfirm,
  onConfirmChange,
  tentativeCommit,
  getState,
  leaveContent,
  markDraft,
  projectHistory,
  historyInterruptions,
  setState,
  toast,
  copyTextAction,
  toggleFocusWriting,
  useStore,
  type CheckedOutcome,
  type PendingEdit,
  type PostRef
} from '../store';
import { focusWritingShown } from '../lib/focus-writing';
import { holdingWriterPlace } from '../lib/writer-place';
import { commandHeld } from './canvas/shortcut-text';
import { Tooltip, untruncated } from '../components/Tooltip';
import {
  AutosaveFields,
  ChoiceField,
  DraftInput,
  Facts,
  Field,
  LockedFields,
  Modal,
  NoDraftCopies,
  lastInputWasKey,
  Section,
  Segmented,
  Spinner,
  SwitchRow,
  useLockedFields,
  useMenu,
  WorkspaceClose,
  type MenuItem
} from '../components/ui';
import { guestHeld, guestReadsPost, viewRole } from '../lib/remote-session';
import { noteRights } from '../lib/notes';
import {
  canSetPublishPostsLive,
  liveBinding,
  publishPostsLive,
  PUBLISH_POSTS_LIVE_CUE,
  updateLiveAfterPublish
} from '../lib/publish-posts-live';
import { copyEditableField } from '@shared/live/copy-editor';
import { PostLiveFrame, type LiveHandle, type LiveWriting } from './PostLiveFrame';
import {
  LIVE_FIELD_NAMES,
  liveBodyProblem,
  liveExcerptProblem,
  liveFieldNodes,
  liveHiddenFields,
  liveUnavailable,
  type LiveField
} from '../lib/post-live';
import { RevisionDateField } from '../components/SeoFields';
import { seoSlugUnsaved } from '../lib/post-seo';
import { LinkRelControls } from '../components/LinkRelControls';
import { LinkCountControls } from '../components/LinkCountControls';
import { LINK_EVENT_ATTR, countProblem } from '@shared/link-count';
import { composingInLink, endRetype, retypeInput, retypeKey, retypeWords } from '../lib/link-retype';
import { anchorCount, clearLostLink, coveredText, heldLink, linkedWords, linkParts } from '../lib/post-dom';
import { entrySeoSummary } from '../lib/sharing';
import { shortcutLabel } from '../lib/shortcut-keys';
import { AssetImage } from '../components/AssetImage';
import { PictureFit, FramedThumb, fitNote, ratioOf } from '../components/PictureFit';
import { fitFor } from '../components/AssetPicture';
import { missingKey } from './ImagesPicker';
import { SiteImageField } from './PropEditors';
import { TEXT_LIMITS } from '@shared/text-limits';
import { libraryAlt } from '@shared/asset-alt';
import { isImeComposing } from '../lib/ime';
import { assetArrived, reviewImport } from '../lib/import-review';
import { appliesLanded, registerFlush, registerUnsent, trackApply, type ApplyOutcome } from '../lib/pending';
import { provideJournaledDraft } from '../lib/leave';
import {
  PostDraft,
  setOpenWriter,
  setWriterHistory,
  setWriterShownStep,
  type DraftProblem,
  type WriterShownStep,
  type DraftSaveOutcome
} from '../lib/post-draft';
import { perfOn, perfWork } from '../lib/perf';
import { setTypedAheadField } from '../lib/typed-ahead';
import { setPlainPaste } from '../lib/plain-paste';
import { wordCountLabel } from '../lib/word-count';
import {
  articleProblem,
  articleWords,
  blockAtCaret,
  blockAtPoint,
  caretIn,
  codeAtCaret,
  backtickShortcut,
  codeEnter,
  codeTyping,
  enterShortcut,
  headingEnter,
  quoteEnter,
  marksAtCaret,
  toggleItalic,
  toggleBold,
  inlineShortcut,
  composingAfter,
  figureElement,
  fillFigure,
  indentItem,
  canIndentItem,
  canOutdentItem,
  insertFigure,
  insertRule,
  insertTable,
  outdentItem,
  pasteCells,
  pasteClipboard,
  placeCaret,
  readArticle,
  readyHeading,
  renderArticle,
  replaceInput,
  settleListStarts,
  wrapLooseLines,
  revealWords,
  scrollToSelection,
  setBlock,
  spaceShortcut,
  editTable,
  tableEdits,
  tableTab,
  toggleCode,
  toggleList,
  watchBlankArticle,
  watchWordCount,
  type ArticleBlockTag,
  type ArticleCaret,
  type ArticleListKind,
  type TableEdit
} from '../lib/post-dom';
import {
  MAX_POST_TITLE,
  POST_LIVE_WORDS,
  futureDateWarning,
  futureDraftNote,
  futurePublishChoice,
  formatScheduledTime,
  listedCollection,
  localTimeValue,
  postAt,
  postLive,
  postStandingWord,
  hostOwnsWhy,
  postLiveDetail,
  postsExport,
  publishReview,
  scheduledTimeOf,
  websiteUpdate,
  type PostLive
} from '../lib/posts';
import { boundSite, carriedByRun, liveUpdateTarget, sayWebsiteChange } from '../lib/publish-changes';
import { useNewEntryFormShown } from '../lib/new-entry';
import { PostTermFields, TermsManager, postTaxonomies, termsManagerTitle } from './PostTerms';
import { cardPicture, entryTermLabels, type TextLength } from '@shared/entry-fields';
import type { EditOperation } from '@shared/ops';
import {
  claimWriterPane,
  closeOpenEntry,
  collectionDesignOffered,
  contentChoiceCount,
  importIntoSite,
  noteContentChoice,
  openCollectionList,
  openLayout,
  openSeoView,
  ownsWriterPane,
  setMode,
  showContentIndex
} from '../lib/actions';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { visitAddress } from './Canvas';
import { SeoInlineActions, subjectKey, useDocumentPreview, useTypedSeo } from './SeoPreview';
import { Hideable, RevealPanel, useShownValue } from '../lib/hideable';
import { PostSearchFields } from './PostSearchFields';
import { MAX_CAPTION, PostPicturesDialog, placeablePictures, unsaidPictures, type BatchPicture } from './PostPicturesDialog';
import { EntryValueFields, usePartialInput } from './EntryValueFields';
import { entryStep } from '../lib/entry-table';
import { Header, LEVEL } from './inspector/chrome';
import { claimPostInspector, usePostInspectorHost } from '../lib/post-inspector';
import { ImagePlaceContext, useAltWriter, type ImagePlace } from '../components/AltWriter';
import { entryRequest } from '../lib/image-placement';
import { AddCollection } from './AddCollection';
import { entriesInSentence, entryNoun, entryNounLower, isReadOnlyCollection, pluralNoun } from '@shared/content';
import { PostByline } from './PostByline';
import { EntryList } from './EntryList';
import { EMPTY_LIST_ACTIONS } from '../lib/entry-list';

const MAX_EXCERPT = 320;
/** How long before an action a field's refusal still stops it: the blur its button press caused. */
const REFUSAL_WINDOW_MS = 1500;
/** The field types typed into in the entry's details: a press on one where Live shows it lands in its text. */
const TYPED_VALUES: ReadonlySet<string> = new Set(['string', 'richtext', 'number', 'enum', 'date']);

/** A checked write's outcome, as the draft hears it. */
/** "Nov 12, 2026": a date short enough to keep its room in a closed section's one-line summary. */
/**
 * When a post goes on the website (#5504, `publishAt`): a date and time on this computer's clock, stored as the moment
 * it names. Cleared, the post is on the website as soon as it is out of drafts.
 */
function PublishAtField({
  value,
  hint,
  onSet,
  onClear,
  refuse
}: {
  value: string | undefined;
  hint: string;
  onSet: (publishAt: string) => unknown;
  onClear: () => unknown;
  refuse: () => unknown;
}) {
  const id = useId();
  const locked = useLockedFields();
  const shown = localTimeValue(value);
  // A date typed only in part reads as '' to the browser: it must never read as clearing the saved schedule.
  const field = usePartialInput(undefined);
  const error = field.partial
    ? `Finish the date and time or clear it.${shown ? ` ${shown.replace('T', ' ')} is still saved.` : ''}`
    : undefined;
  return (
    <Field label="Publish at" hint={hint} controlId={id} error={error}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <DraftInput
          id={id}
          type="datetime-local"
          className={shown ? 'input' : 'input date-empty'}
          aria-describedby={`${id}-note`}
          data-testid="post-publish-at"
          inputRef={field.input}
          onDirty={field.redrawn}
          aria-invalid={field.partial || undefined}
          value={shown}
          onCommit={(v) => {
            if (field.unfinished()) return (field.setPartial(true), refuse());
            field.setPartial(false);
            if (!v) return value ? onClear() : undefined;
            const at = scheduledTimeOf(v);
            if (!at) return refuse();
            return v !== shown ? onSet(at) : undefined;
          }}
        />
        {value && !locked && (
          <button
            type="button"
            className="link-btn"
            aria-label="Clear publish at"
            // Pressing it must not first blur a half-typed field: the note that raises moves the button from under the pointer.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              // Setting '' also drops any segments left half-typed, so none of the old date stays on show.
              if (field.input.current) field.input.current.value = '';
              field.setPartial(false);
              void onClear();
            }}
          >
            Clear
          </button>
        )}
      </div>
    </Field>
  );
}

function shortDate(date: string, language: string | undefined): string {
  if (!isCalendarDate(date)) return date;
  try {
    return new Intl.DateTimeFormat([language?.trim() || 'en', 'en'], {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(new Date(`${date}T00:00:00Z`));
  } catch {
    return formatCalendarDate(date, language);
  }
}

function draftOutcome(o: CheckedOutcome): DraftSaveOutcome {
  switch (o.kind) {
    case 'applied':
    case 'unchanged':
      return { kind: o.kind };
    case 'busy':
      return { kind: 'busy', message: o.message };
    case 'changed':
      return { kind: 'changed' };
    case 'gone':
      return { kind: 'gone' };
    case 'closed':
      return { kind: 'closed' };
    default:
      return {
        kind: 'failed',
        message: 'message' in o ? o.message : undefined,
        ...(o.kind === 'failed' && o.refused ? { refused: true } : {}),
        ...(o.kind === 'failed' && o.journal !== undefined ? { journal: o.journal } : {})
      };
  }
}

/** What the problem note says about text that is not saved, of the entry called `noun` ("post", "case study"). */
function problemText(p: DraftProblem, noun = 'post'): string {
  switch (p.kind) {
    case 'busy':
      return 'The AI is making changes. Your text is saved once it finishes.';
    case 'changed':
      return `This ${noun}’s text was changed somewhere else while you were writing. Review it before you replace it with yours.`;
    case 'gone':
      return `This ${noun} is no longer in the project. Your text is still here: copy it to keep it, or let it go.`;
    default:
      return `Your text could not be saved${p.message ? `: ${p.message}` : '.'} Try again now, or keep writing: it is tried again after your next change.`;
  }
}

/** A picture in the text the Picture command edits: one chosen whole, or holding the selection. */
function heldFigure(root: HTMLElement, range: Range | null): HTMLElement | null {
  if (!range) return null;
  const picked =
    !range.collapsed && range.startContainer === range.endContainer && range.endOffset === range.startOffset + 1
      ? range.startContainer.childNodes[range.startOffset]
      : null;
  if (picked instanceof HTMLElement && picked.matches('figure.post-figure')) return root.contains(picked) ? picked : null;
  const held =
    range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const fig = held?.closest<HTMLElement>('figure.post-figure') ?? null;
  return fig && root.contains(fig) ? fig : null;
}

/** Whether chosen words are there to put a link on: a caret, or only spaces chosen, takes words typed in the dialog. */
const hasWords = (range: Range | null) => !!range && !range.collapsed && !!range.toString().trim();

/** The selection's range, if there is one. */
const selRange = () => {
  const sel = document.getSelection();
  return sel?.rangeCount ? sel.getRangeAt(0) : null;
};

/** Whether Remove link has a link to take off: the one holding the caret, or one with some of the chosen text in it. */
function linkAtCaret(root: HTMLElement): boolean {
  const range = selRange();
  if (!range) return false;
  if (range.collapsed) return !!heldLink(root, range);
  // A selection that only reaches a link's edge holds none of it, and unlinks nothing.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) if (coveredText(range, t) && t.parentElement?.closest('a[href]')) return true;
  return false;
}

/**
 * Remove link, from the toolbar: chosen words are unlinked as they are. The browser leaves a link alone around a bare
 * caret, so the link holding it comes off all its words, as in Edit link, and the caret stays where it was.
 */
function unlinkSelection(root: HTMLElement): void {
  const sel = document.getSelection();
  const range = selRange();
  if (!sel || !range?.collapsed) return void document.execCommand('unlink');
  const a = heldLink(root, range);
  if (!a) return;
  const { startContainer: at, startOffset: offset } = range;
  // A caret in the link element itself is between two of its children, which move out of it.
  const next = at === a ? a.childNodes[offset] : undefined;
  const last = a.lastChild;
  sel.selectAllChildren(a);
  document.execCommand('unlink');
  const back = document.createRange();
  if (next && root.contains(next)) back.setStartBefore(next);
  else if (at === a && last && root.contains(last)) back.setStartAfter(last);
  else if (at !== a && root.contains(at)) back.setStart(at, offset);
  else return;
  back.collapse(true);
  sel.removeAllRanges();
  sel.addRange(back);
}

/**
 * The Posts workspace's main area: the post chosen in the Posts panel, written on a page of its own, centred and
 * comfortably wide. Stays mounted while hidden (another panel, the preview), so nothing typed, and no caret, is lost.
 */
/**
 * Where the writer is in Content, as a breadcrumb at the start of its bar: Content, then the collection, then the open
 * entry. Content goes up to the project's collections and the collection to its entries, each closing the entry open
 * here once it is saved (it stays open when it could not be). The last is where the writer is, and is not a link.
 */
/**
 * The mark beside the post's status, in the toolbar's marks for the site's (#2649) where they mean the same (live,
 * changes waiting, going out) and its own where they don't: a post in the next publish has the mark of the action
 * that put it there (Add to next publish), apart from a site never published (the toolbar's dashed circle).
 */
function PostLiveMark({ at }: { at: PostLive }) {
  if (at === 'draft') return <PenLine aria-hidden="true" />;
  if (at === 'live') return <CircleCheck aria-hidden="true" className="is-live" />;
  if (at === 'publishing' || at === 'removing') return <LoaderCircle aria-hidden="true" className="spin" />;
  if (at === 'published') return <Check aria-hidden="true" />;
  if (at === 'exported') return <HardDriveDownload aria-hidden="true" />;
  if (at === 'queued') return <FileCheck aria-hidden="true" />;
  if (at === 'unknown' || at === 'draft-unknown') return <CircleHelp aria-hidden="true" />;
  return <CircleDot aria-hidden="true" />;
}

function ContentCrumbs({ collection, entryTitle, noun }: { collection?: Collection; entryTitle?: string; noun?: string }) {
  const name = collection?.settings.name;
  const sep = <ChevronRight className="post-crumb-sep" aria-hidden="true" />;
  return (
    <nav className="post-crumbs" aria-label="Breadcrumb">
      <ol>
        <li>
          {collection ? (
            <Tooltip state={entryTitle !== undefined ? `Close this ${noun} and show all collections` : 'Show all collections'}>
              <button className="post-crumb" onClick={() => void showContentIndex(entryTitle !== undefined)}>
                Content
              </button>
            </Tooltip>
          ) : (
            <span className="post-crumb current" aria-current="page">
              Content
            </span>
          )}
        </li>
        {collection && (
          <li>
            {sep}
            {entryTitle !== undefined ? (
              <Tooltip state={`Close this ${noun} and show ${name}`}>
                <button className="post-crumb" onClick={() => void closeOpenEntry()}>
                  <span className="ellipsis">{name}</span>
                </button>
              </Tooltip>
            ) : (
              <span className="post-crumb current ellipsis" aria-current="page">
                {name}
              </span>
            )}
          </li>
        )}
        {entryTitle !== undefined && (
          <li className="post-crumb-entry">
            {sep}
            <span className="post-crumb current ellipsis" aria-current="page">
              {entryTitle.trim() || 'Untitled'}
            </span>
          </li>
        )}
      </ol>
    </nav>
  );
}

/**
 * Content's way back to the page, at the top end of every state it has, as the SEO view and Site settings have (#4932).
 * Escape leaves the same way only with no entry open (one open closes to its list first), so only then is its key shown.
 */
function ContentClose() {
  const escape = useStore((s) => !s.post);
  return (
    <WorkspaceClose
      name="Content"
      destination="Back to the page"
      escape={escape}
      className="post-leave"
      wordsClassName="post-leave-words"
      onClose={() => {
        // A crumb or another way into Content still waiting for a save gives way to this.
        noteContentChoice();
        leaveContent();
        // Focus lands on the rail's button, where Content opens from, not on the page.
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail [data-rail="posts"]')?.focus());
      }}
    />
  );
}

/** The bar over a state with no collection or entry of its own to name: where it is, and the way out. */
function ContentBar() {
  return (
    <div className="post-bar" role="group" aria-label="Content">
      <ContentCrumbs />
      <ContentClose />
    </div>
  );
}

/** The post writer saves its text as the author pauses (AutosaveFields), and keeps no copies of it for a crash (#3838:
 *  its own issue): none of its fields, its search settings and rich text included, keeps one. */
export const PostWriter = memo(function PostWriter({ hidden }: { hidden: boolean }) {
  return (
    <NoDraftCopies>
      <PostWriterBody hidden={hidden} />
    </NoDraftCopies>
  );
});

function PostWriterBody({ hidden }: { hidden: boolean }) {
  const snap = useStore((s) => s.snapshot);
  const state = snap?.state;
  const workspaceKey = snap?.workspaceKey;
  const readOnly = snap?.readOnly ?? null;
  const guest = useStore(viewRole) !== null;
  const post = useStore((s) => s.post);
  // With nothing open: the collection the sidebar shows, whose entries are listed here (EntryList).
  const listed = useStore((s) => (s.snapshot ? listedCollection(s.snapshot.state, s.contentCollection, s.post) : undefined));
  /** The sidebar shows Content's collections rather than one collection's entries. */
  const atIndex = useStore((s) => s.contentIndex);
  /** A collection's settings, from the bar over its entries. */
  const [schema, setSchema] = useState<string | null>(null);
  /** A collection's categories and tags (its groupings), from the bar over its entries. */
  const [terms, setTerms] = useState<string | null>(null);
  const canDesign = useStore(collectionDesignOffered);
  /**
   * Add a collection, opened from the Content level's head (#5231): here, in the wide pane, in place of the level's
   * placeholder. Its opening's number, while it still shows: it goes with the level, with the writer put away (another
   * workspace, the preview), with an entry opened, and once the project can no longer be changed here.
   */
  const addOpening = useStore((s) => s.contentAdding);
  const adding = addOpening !== 0 && atIndex && !!listed && canDesign && !hidden && !post;
  useEffect(() => {
    if (addOpening && !adding && getState().contentAdding === addOpening) setState({ contentAdding: 0 });
  }, [addOpening, adding]);
  const addRef = useRef<HTMLDivElement>(null);
  // Opened: focus goes to its first starter, from the button that opened it (or from nowhere, the entry it closed).
  useEffect(() => {
    if (!adding) return;
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest('.posts-head-add')) return;
    addRef.current?.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
  }, [adding, addOpening]);
  // Its groupings' terms are managed from its list as from the sidebar's options (#4078): the host's, over a project
  // open to change. A synced collection's too (#6183): a sync files its entries only under terms it has, so the terms
  // its source names are added here, while its entries stay read-only.
  const canTerms = canDesign && !!listed && postTaxonomies(listed).length > 0;
  // Who can add an entry, as the list's New does: the host, and a live session's writing guests while not paused.
  const role = useStore(viewRole);
  const paused = useStore(guestHeld);
  // A copy editor's read-only state carries its grant, which still adds entries; a paused one is `paused`.
  const canAdd = !(readOnly && !readOnly.copyOnly) && !paused && (role === null || role === 'collaborator' || role === 'copy-editor');
  const exists = useStore((s) => !!(s.snapshot && postAt(s.snapshot.state, s.post)));
  // A writer already open stays while the post is gone from the project (the AI, an Undo): it may hold unsaved text,
  // which it offers to keep. It lets go of the post itself once nothing is left unsaved.
  const shown = useRef<string | null>(null);
  const key = post ? `${post.collectionId}/${post.entryId}` : null;
  const keep = key !== null && (exists || shown.current === key);
  shown.current = keep ? key : null;
  // The terms dialog is let go of once its collection's list is no longer on screen (Content left, an entry opened, the
  // collections shown), another is listed, or its terms are no longer this author's to change: never shown again later.
  const termsFor = canTerms && !hidden && !(post && keep) && !atIndex ? listed.settings.id : null;
  useEffect(() => {
    if (terms && terms !== termsFor) setTerms(null);
  }, [terms, termsFor]);
  // After creating the first collection from the centre chooser, hand focus to its first action once the new collection
  // renders (the main list's, which owns an empty collection's actions, else the sidebar's), if focus dropped to body
  // and we are still in the same opening and workspace.
  const [handoff, setHandoff] = useState<{ workspaceKey: string | undefined; seq: number } | null>(null);
  useEffect(() => {
    if (!handoff) return;
    if (handoff.workspaceKey !== workspaceKey || hidden) {
      setHandoff(null);
      return;
    }
    if (!listed) return;
    setHandoff(null);
    if (getState().leftTab !== 'posts' || document.activeElement !== document.body) return;
    const target =
      document.querySelector<HTMLElement>(`${EMPTY_LIST_ACTIONS}.btn-primary`) ??
      document.querySelector<HTMLElement>('.posts-panel .posts-empty .btn-primary') ??
      document.querySelector<HTMLElement>('.posts-panel .posts-head-add');
    target?.focus();
  }, [handoff, listed?.settings.id, workspaceKey, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  // An entry the Content panel is making or copying (#1394): until it opens, the one shown takes nothing typed, and the
  // writer says what it is waiting for. A new entry's text can be typed meanwhile, in a field of its own (lib/typed-ahead),
  // focused at once and where a click on the writer goes.
  const opening = useStore((s) => s.postOpening);
  // The page or layout a jump from a section to its collection began on (#3018): Back saves what is open and returns there.
  const back = useStore(backLabel);
  const ahead = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ahead.current;
    if (!el) return;
    const off = setTypedAheadField(el);
    el.focus({ preventScroll: true });
    // Words typed there are a change not made yet: Save and leaving the project say so, as for the form's title.
    const key = 'post-typed-ahead';
    const typed = () => markDraft(key, !!el.value.trim());
    el.addEventListener('input', typed);
    return () => {
      el.removeEventListener('input', typed);
      markDraft(key, false);
      off();
    };
  }, [opening]);
  const onCollectionMade = (id: string, ctx: { workspaceKey: string | undefined; staleChoice: boolean }) => {
    const cur = getState();
    if (ctx.staleChoice || cur.snapshot?.workspaceKey !== ctx.workspaceKey) return;
    if (!cur.post) {
      setHandoff((prev) => ({ workspaceKey: ctx.workspaceKey, seq: (prev?.seq ?? 0) + 1 }));
      setState({ contentCollection: id });
    }
  };
  /** Cancel or Escape: the level's own Add collection, which opened it, takes focus back (the writer, with the sidebar hidden). */
  const leaveAdding = () => {
    setState({ contentAdding: 0 });
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now && now !== document.body) return;
      const add = document.querySelector<HTMLElement>('.posts-index .posts-head-add');
      add?.focus();
      if (document.activeElement !== add) document.querySelector<HTMLElement>('.post-writer-holder')?.focus();
    });
  };
  /**
   * A collection made from the Content level: its entries are listed, as choosing it there does (the open entry saved and
   * let go first, staying when it could not be), and focus goes on to its first-entry action once it renders.
   */
  const madeFrom = addOpening;
  const onIndexCollectionMade = (id: string, ctx: { workspaceKey: string | undefined; staleChoice: boolean }) => {
    // Closed, or opened again, since: that stands, and the collection is simply in the list.
    if (getState().contentAdding !== madeFrom) return;
    setState({ contentAdding: 0 });
    if (ctx.staleChoice || getState().snapshot?.workspaceKey !== ctx.workspaceKey) return;
    noteContentChoice();
    const choice = contentChoiceCount();
    const still = () => choice === contentChoiceCount() && getState().snapshot?.workspaceKey === ctx.workspaceKey;
    void openCollectionList(id, still).then((shown) => {
      if (!shown) return;
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        (
          document.querySelector<HTMLElement>('.posts-panel .posts-empty .btn-primary') ??
          document.querySelector<HTMLElement>(`${EMPTY_LIST_ACTIONS}.btn-primary`) ??
          document.querySelector<HTMLElement>('.posts-panel .posts-head-add')
        )?.focus();
      });
    });
  };
  const addChooser =
    adding && state ? (
      <>
        <ContentBar />
        <div className="post-scroll content-start-scroll" ref={addRef}>
          <div className="content-start">
            <div className="content-start-head">
              <h2>Add a collection</h2>
              <p>Choose a starter to create and open a collection, with the fields it needs.</p>
            </div>
            <AddCollection state={state} onMade={onIndexCollectionMade} onCancel={leaveAdding} />
          </div>
        </div>
      </>
    ) : null;
  return (
    <div
      className="post-writer"
      hidden={hidden}
      // A click on the writer still showing goes to the field (never a dialog of its own, whose events bubble here).
      onMouseDown={(e) => {
        const el = ahead.current;
        if (el && e.currentTarget.contains(e.target as Node) && !el.contains(e.target as Node))
          (e.preventDefault(), el.focus({ preventScroll: true }));
      }}
    >
      {back && (
        <div className="post-back">
          <button type="button" className="btn btn-sm btn-ghost" disabled={!!opening} onClick={() => void backFromContent()}>
            <ArrowLeft aria-hidden="true" /> {back}
          </button>
        </div>
      )}
      <div className="post-hold" inert={!!opening} aria-busy={opening ? true : undefined}>
        {post && keep ? (
          <PostEditor key={`${post.collectionId}/${post.entryId}`} post={post} hidden={hidden} />
        ) : listed && atIndex ? (
          // Content itself.
          (addChooser ?? (
            <>
              <ContentBar />
              <div className="post-none">
                <Library aria-hidden="true" />
                <p>Choose a collection to see its entries.</p>
              </div>
            </>
          ))
        ) : listed ? (
          <>
            {/* The collection's own place: where it is in Content, and its settings and layout. */}
            <div className="post-bar" role="group" aria-label={listed.settings.name}>
              <ContentCrumbs collection={listed} />
              {canDesign && (
                <div className="post-bar-actions">
                  <button className="btn btn-sm btn-ghost" onClick={() => setSchema(listed.settings.id)}>
                    <Settings2 aria-hidden="true" /> Collection settings
                  </button>
                  {canTerms && (
                    <Tooltip
                      state={
                        isReadOnlyCollection(listed)
                          ? `Add the ${termsManagerTitle(listed).toLowerCase()} its source names`
                          : `Add, rename or delete ${termsManagerTitle(listed).toLowerCase()}`
                      }
                    >
                      <button className="btn btn-sm btn-ghost" onClick={() => setTerms(listed.settings.id)}>
                        <Tags aria-hidden="true" /> {termsManagerTitle(listed)}…
                      </button>
                    </Tooltip>
                  )}
                  {hasDetailPages(listed.settings) && (
                    <Tooltip state={`The layout every ${entryNounLower(listed)}’s page is shown with`}>
                      <button className="btn btn-sm btn-ghost" onClick={() => openLayout(listed.settings.id)}>
                        <LayoutTemplate aria-hidden="true" /> Edit entry layout
                      </button>
                    </Tooltip>
                  )}
                </div>
              )}
              <ContentClose />
            </div>
            {/* Built only while it shows (the writer stays mounted under other workspaces); keyed, so another
                collection starts unfiltered. */}
            {!hidden && <EntryList key={listed.settings.id} collection={listed} canAdd={canAdd} />}
            {schema && <CollectionSchemaDialog collectionId={schema} onClose={() => setSchema(null)} />}
            {/* Only for the collection it was opened for, while its terms are still this author's to change. */}
            {terms !== null && terms === termsFor && <TermsManager collectionId={terms} onClose={() => setTerms(null)} />}
          </>
        ) : state ? (
          <>
            <ContentBar />
            {guest ? (
              <div className="post-none">
                <Library aria-hidden="true" />
                <p>The host’s project has no collections yet. Only the host can add one.</p>
              </div>
            ) : readOnly ? (
              <div className="post-none">
                <Library aria-hidden="true" />
                <p>{readOnly.reason}</p>
              </div>
            ) : !canDesign ? (
              <div className="post-none">
                <Library aria-hidden="true" />
                <p>This project has no collections yet. Unlock design editing to add one.</p>
              </div>
            ) : (
              <div className="post-scroll content-start-scroll">
                <div className="content-start">
                  <div className="content-start-head">
                    <h2>Add a collection</h2>
                    <p>
                      A collection is a list of entries your site shows, such as posts, people or projects. Choose a starter to create and
                      open one, with the fields it needs.
                    </p>
                  </div>
                  <AddCollection state={state} onMade={onCollectionMade} />
                  <div className="content-start-import" role="group" aria-label="Import content">
                    <p>
                      Already have a site? Bring its posts and pages in from a WordPress export, database dump or backup, or a folder of
                      Markdown posts.
                    </p>
                    <div className="content-start-import-actions">
                      {/* Import (#3695) tells the export and the folder apart by what they hold. */}
                      <button className="btn btn-sm" data-testid="content-import" onClick={() => void importIntoSite()}>
                        Import…
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
      {opening && (
        <div className="post-opening">
          <p className="post-opening-note" role="status">
            <Spinner decorative /> <span className="ellipsis">{opening.label}</span>
          </p>
          {opening.field && (
            <textarea
              ref={ahead}
              className="input post-opening-text"
              aria-label={opening.field}
              placeholder="Keep typing: it goes into the text as it opens"
              rows={3}
              spellCheck
            />
          )}
        </div>
      )}
    </div>
  );
}

/** A selection in the text as it was made: where it started and where it ended, which may be before its start. */
type SavedSelection = { anchorNode: Node; anchorOffset: number; focusNode: Node; focusOffset: number };
/** The selection in the text now, if it is in the text. */
function savedSelection(root: HTMLElement | null): SavedSelection | null {
  const sel = document.getSelection();
  if (!root || !sel?.anchorNode || !sel.focusNode || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null;
  return { anchorNode: sel.anchorNode, anchorOffset: sel.anchorOffset, focusNode: sel.focusNode, focusOffset: sel.focusOffset };
}

/** What is wrong with a link the author asked to apply, and the field it is about. */
type LinkError = { text?: string; dest?: string };
type Dialog =
  | null
  | {
      kind: 'image';
      fig: HTMLElement | null;
      value: ImageValue;
      caption: string;
      at: HTMLElement | null;
      /** A new picture goes in before `at` rather than after it: dropped above the first block. */
      before?: boolean;
      /** Where `at` is among the text's blocks: the block in its place takes the picture once the text is drawn again. */
      index?: number;
      /** The selection as it was, put back on Cancel. */
      caret: SavedSelection | null;
      /** Add or Update was pressed with no description and not decorative. */
      altError?: boolean;
      /** How many times it was, so each attempt takes focus to the description. */
      tried?: number;
      /** The picture being edited left the text while the dialog was open. */
      stale?: boolean;
      /** The picture arrived in Assets from several files dropped at once: Cancel says it stays there. */
      dropped?: string[];
    }
  | {
      /** Several pictures dropped at once (#3033), each described before they all go in, in the order dropped. */
      kind: 'images';
      pictures: BatchPicture[];
      /** The pictures the drop added to Assets, said to stay there when none of them go into the text. */
      dropped: string[];
      at: HTMLElement | null;
      before?: boolean;
      index?: number;
      caret: SavedSelection | null;
      /** The pictures Add found neither described nor decorative. */
      unsaid?: string[];
      /** How many times it did, so each attempt takes focus to the first of them. */
      tried?: number;
    }
  | {
      kind: 'link';
      /** The words the link goes on (a link's own words when the caret was in it); null or collapsed: words typed here. */
      range: Range | null;
      /** The selection as it was when the dialog opened, put back on Cancel. */
      caret: SavedSelection | null;
      /** Whether the dialog changes a link already in the text. */
      editing: boolean;
      text: string;
      to: 'page' | 'post' | 'index' | 'url';
      page: string;
      /** The section of `page` an edited link went to, kept while it still goes to that page. */
      section: { page: string; id: string } | null;
      /** The query an edited link had after `page`'s address (#6257), kept while it still goes to that page. */
      pageQuery: { page: string; text: string } | null;
      /** Where the link went before a redesign that left it with nowhere to go (#5933). */
      lost?: FormerPage;
      entry: string;
      /** The query an edited link had after `entry`'s address, kept while it still goes to that post. */
      query: { entry: string; text: string } | null;
      /** The place in `entry`'s text an edited link went to (#6187), kept while it still goes to that post. */
      place: { entry: string; id: string } | null;
      index: string;
      /** The term's archive an edited link went to, kept while it still goes to that collection (#2278). */
      term: { index: string; taxonomy: string; id: string } | null;
      /** The author's archive an edited link went to, kept as a term's is (#4339). */
      author?: { index: string; id: string } | null;
      url: string;
      rel: LinkRel[];
      newTab: boolean;
      /** How a web address's clicks are counted (none: they are not), as its anchor says (LINK_EVENT_ATTR). */
      count?: LinkCount;
      error?: LinkError;
    };

function PostEditor({ post, hidden }: { post: PostRef; hidden: boolean }) {
  const snap = useStore((s) => s.snapshot)!;
  const runtime = useStore((s) => s.runtime);
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  /** A save did not finish, so the project saves nothing more until Project health (or reopening) finishes it. */
  const unfinished = useStore((s) => s.snapshot?.saveFailure?.kind === 'unfinished');
  const reveal = useStore((s) => s.postReveal);
  /** The reveal last shown in Write (each asked for anew is a new one, whatever its `seq`). */
  const revealShown = useRef<typeof reveal>(null);
  const state = snap.state;
  const live = postAt(state, post);
  /** The post as last seen in the project, shown while it is gone and the writer still holds its unsaved text. */
  const last = useRef({ entry: live!, collection: state.collections[post.collectionId], snap });
  if (live) last.current = { entry: live, collection: state.collections[post.collectionId], snap };
  const { entry, collection } = last.current;
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const root = useRef<HTMLDivElement>(null);
  /**
   * A Decorative change not made, said under the switch with Try again and Leave it until it lands or is left: `stale`,
   * the picture changed meanwhile (to be looked at before it is marked); otherwise the project refused it.
   */
  const [decorativeRefused, setDecorativeRefused] = useState<{ on: boolean; stale: boolean } | null>(null);
  /** Decorative tried again: its note stays, its Try again unavailable, until the project answers. */
  const [decorativeRetrying, setDecorativeRetrying] = useState(false);
  /** The page: the title, the fields and the text. */
  const pageRef = useRef<HTMLElement>(null);
  // The entry's details, drawn into the Inspector (#5309), and the element holding them there.
  const metaHost = usePostInspectorHost();
  const metaRef = useRef<HTMLDivElement>(null);
  useEffect(() => (metaHost ? claimPostInspector() : undefined), [metaHost]);
  /** Show the dock on the Inspector, where the details are (#5309). */
  const showDetailsDock = () => setState({ rightTab: 'inspect', dockOpen: true });
  /**
   * The same, for a field of the details gone back to (Keep editing, Not saved), once the writer has been shown: read
   * from the store as it is then, since showing the writer can itself take the dock's place (a one-panel window).
   */
  const revealDetails = () => {
    const s = getState();
    if (!s.dockOpen || s.rightTab !== 'inspect' || focusWritingShown(s)) showDetailsDock();
  };
  const postOpening = useStore((s) => s.postOpening);
  /** The editable element, kept after React lets go of it: a writer going away still saves what it held. */
  const rootEl = useRef<HTMLDivElement | null>(null);
  /** The project this writer was opened in. */
  const opening = useRef(snap.workspaceKey);
  /** This writer, among every one opened for the post: its undo steps never join another's. */
  const instance = useRef(newId('w'));
  /** The changes to the post's fields (title, date, address…) on their way, and when one was last refused. */
  const fieldCommits = useRef(new Set<Promise<unknown>>());
  const fieldRefusedAt = useRef(-Infinity);
  /** This post in the SEO view, where its search settings can be typed in too. */
  const inView = `.seo-view [data-seo-doc="${CSS.escape(subjectKey({ kind: 'entry', collectionId: post.collectionId, entryId: post.entryId }))}"]`;
  /** The latest saveAll, for the toolbar's Preview (see setOpenWriter). */
  const saveAllRef = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  /** The latest `command`, for the editor's own input listener. */
  const commandRef = useRef<(run: () => void) => void>(() => {});
  /** A formatting command is running: what it types is not read as Markdown (Paste and Match Style keeps its marks). */
  const commanding = useRef(false);
  const onTypedRef = useRef<(e: InputEvent) => void>(() => {});
  /** Where the words being composed go once they are (composingAfter). */
  const composed = useRef<((data: string) => boolean) | null>(null);
  /** The latest `start`, for the Content panel opening the post it has just made (see setOpenWriter). */
  const startRef = useRef<(typed: string) => boolean>(() => false);
  /** Why the stored text cannot be edited here, if it cannot. */
  const unreadable = articleProblem(entry.body);
  /** The text the writer and the project last agreed on: what it showed from the project, or what it saved. */
  const agreed = useRef<RichText>(Array.isArray(entry.body) ? entry.body : []);
  /** The revision the writer's latest save of its text landed at. */
  const savedAt = useRef<number | null>(null);
  /** The writer's own text saves, each a change started (it drops Undo and Redo presses waiting): an Undo pressed here
   *  saves the typing first, and that save is no reason to drop the press itself (#4058). */
  const ownSaves = useRef(0);
  /** Where the caret was when Undo or Redo was asked for, to put it back once the text is shown again. */
  const caretAfterHistory = useRef<ArticleCaret | null>(null);
  const [status, setStatus] = useState<{ dirty: boolean; saving: boolean; problem: DraftProblem | null }>({
    dirty: false,
    saving: false,
    problem: null
  });
  const [dialog, setDialog] = useState<Dialog>(null);
  /** The dialog session an import was started in (see importIntoDialog); the dialog now open, whatever it is, is the latest one. */
  const [importing, setImporting] = useState<number | null>(null);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const dialogSession = useRef(0);
  const dialogOpen = dialog !== null;
  useEffect(() => {
    dialogSession.current++;
  }, [dialogOpen]);
  const readOnlyRef = useRef(false);
  // A live session's guest (#2187): it writes and saves drafts, but publishing, dates and addresses are the host's, and
  // a copy editor writes only words; nothing while its editing is paused, nor as a viewer, nor of a published entry
  // (#4323), on which it leaves a note instead, where it can.
  const role = useStore(viewRole);
  const guestHolds = useStore(guestHeld);
  // A project open to read only takes no text (a copy editor's does): the empty text then invites none.
  const projectLocked = useStore((s) => !!s.snapshot?.readOnly && !s.snapshot.readOnly.copyOnly);
  const notesOn = useStore((s) => noteRights(s).add);
  // The site the project publishes to in one click, if any (#3068): what the bar and its notices say a change reaches.
  const site = useStore(boundSite);
  const liveRunning = useStore((s) => !!s.hostingRun?.busy && s.hostingRun.opening === s.snapshot?.workspaceKey);
  // Focus writing mode (#3028): the rails and side panels out of sight while this article is written.
  const focusing = useStore(focusWritingShown);
  const focusToggle = useRef<HTMLButtonElement>(null);
  // The bound site Publish and Move to drafts go on to update (#3069), while the project's setting says to.
  // Not while a publish of the project is under way: the post then goes in the next one, and the bar says so.
  const liveSite = useStore((s) =>
    liveBinding(s) && !(s.hostingRun?.busy && s.hostingRun.opening === s.snapshot?.workspaceKey)
      ? s.snapshot?.publishStatus?.hostTarget?.site || 'the live site'
      : null
  );
  // Off, with a live site this computer's own project can update: Publish's tooltip says how to have it update the site
  // too, never on a save. Its notice's action is Update live site (#3068), so the cue is not there.
  const offerSetting = useStore((s) => !!liveUpdateTarget(s) && !publishPostsLive(s.snapshot) && canSetPublishPostsLive(s.snapshot));
  /** The latest drop of image files, and whether this writer is still mounted: a late import is checked against both. */
  const dropRun = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Whether the writer is put away, and the dialog open in it, as they are now (for an import finishing later). */
  /** The text saved elsewhere, shown to read before the author chooses it over theirs. */
  const [reviewing, setReviewing] = useState(false);
  // The saved text is shown while there is a conflict to settle (see SavedTextDialog below).
  const shownRef = useRef({ hidden, dialog, reviewing });
  shownRef.current = { hidden, dialog, reviewing: reviewing && status.problem?.kind === 'changed' };
  /**
   * The drop whose files are being copied into Assets, and whether the author has moved on meanwhile (#3033): the writer
   * put away, or a dialog opened over it, even one closed again before the copying finished.
   */
  const copying = useRef<{ run: number; interrupted: boolean; modal: unknown } | null>(null);
  const awayNow = !!hidden || dialog !== null || shownRef.current.reviewing;
  useEffect(() => {
    if (awayNow && copying.current) copying.current.interrupted = true;
  }, [awayNow]);
  useEffect(() => {
    // Any dialog of the app's opened meanwhile (one already up as the copying began aside), and any question asked.
    const offStore = useStore.subscribe((s) => {
      if (copying.current && (s.leaving || (s.modal && s.modal !== copying.current.modal))) copying.current.interrupted = true;
    });
    const offConfirm = onConfirmChange(() => {
      if (copying.current && getConfirm()) copying.current.interrupted = true;
    });
    return () => {
      offStore();
      offConfirm();
    };
  }, []);
  /** Where a picture being dragged in from the desktop would go: the line drawn there, from the top of the text. */
  const [dropLine, setDropLine] = useState<{ top: number; left: number; width: number } | null>(null);
  /**
   * Whether the text editor shows: while the collection's entries have text (#675), and while it holds text not saved
   * yet, so entry text turned off meanwhile never takes away what was typed. Turned on again, it shows the saved text.
   */
  const bodyOn = collectionHasBody(collection.settings) || status.dirty || !!status.problem;
  const styleMenu = useMenu();
  const barMenu = useMenu();
  const moreToolsMenu = useMenu();
  const tableMenu = useMenu();
  const [pressed, setPressed] = useState<{
    bold: boolean;
    italic: boolean;
    code: boolean;
    block: string;
    lang: string;
    link: boolean;
    held: boolean;
    figure: boolean;
    indent: boolean;
    outdent: boolean;
  }>({
    bold: false,
    italic: false,
    code: false,
    block: 'p',
    lang: '',
    link: false,
    held: false,
    figure: false,
    indent: false,
    outdent: false
  });
  /** Whether a field of the post holds text it could not save (marked invalid beside it), for the bar and the note. */
  const [fieldHeld, setFieldHeld] = useState(false);
  /** The post's fields save what is typed as the author pauses, as its text does (#2223): one saved with the caret
   *  still in it has nothing left to commit. */
  // Their commits never skip text that looks like what the post holds: a field that saves as the author pauses can be
  // left while that save is on its way, when the post shown here is behind it (text typed back to what it held before
  // is a change then). Nothing changed is no step in History.
  const autosaveFields = useMemo(() => ({}), []);
  /** The formatting button that takes Tab into the toolbar: one stop, the arrow keys move between them (roving). */
  const [toolAt, setToolAt] = useState('p');
  const draftKey = `post-text:${post.entryId}`;

  /** The History label of the text save on its way, which keeps the title the post had when it went (see entryStep):
   *  the unsent text is offered under it, so a rename meanwhile never offers the same words twice (sameUnsent). */
  const savingAs = useRef<string | null>(null);
  const draft = useMemo(
    () =>
      new PostDraft({
        read: () => {
          const el = root.current ?? rootEl.current;
          if (!el) return agreed.current;
          const now = getState().snapshot?.state ?? state;
          return withoutUnheldLinks(readArticle(el, now), now, postAt(now, post)?.body as RichText | undefined);
        },
        save: async (steps) => {
          const from = checkedBase();
          if (!from) return { kind: 'closed' };
          // Sent as the project stores it (a link's address trimmed, say), so the writer's own save never later looks
          // like a change made somewhere else; text the project would refuse is said here, and kept. Several steps go
          // together or not at all: the draft then saves them one at a time, to say which was refused.
          const bodies: RichText[] = [];
          const held = postAt(from.state, post)?.body as RichText | undefined;
          try {
            for (const { body } of steps)
              bodies.push(normalizeRichText(body, from.state, 'The post’s text', undefined, { article: true, held }));
          } catch (e) {
            return {
              kind: 'failed',
              message: e instanceof EngineError ? e.message.replace(/^The post’s text: /, '') : undefined,
              refused: true
            };
          }
          const body = bodies.at(-1)!;
          let committed: Promise<unknown> = Promise.resolve();
          // One writer's steps are its own: a post opened again starts steps no earlier writer's typing joins. Each step
          // is one of the project's History, all saved at once (#2222).
          const operations = bodies.map((b) => ({
            type: 'entry.update' as const,
            collectionId: post.collectionId,
            entryId: post.entryId,
            body: b
          }));
          const keys = steps.map(({ step }) => `post-text:${post.entryId}:${instance.current}:${step}`);
          const label = entryStep(
            `Edit ${entryNounLower(from.state.collections[post.collectionId])} text`,
            postAt(from.state, post)?.title
          );
          // Waits its turn behind the post's fields saving (#3138): a live session ended meanwhile offers the text back.
          const unsent = { key: draftKey, label, text: richTextToPlain(body) };
          savingAs.current = label;
          const outcome = commitIfUnchanged(
            from,
            () => (committed = commitOps(operations, label, keys[0], undefined, keys.length > 1 ? { steps: keys } : {})),
            { unsent }
          );
          // Followed as a save in flight: Save and leaving the project wait for it. Several steps refused together are
          // saved again one at a time, which says which one could not be.
          ownSaves.current++;
          trackApply(
            outcome.then((o) =>
              o.kind === 'applied' || o.kind === 'unchanged' || (o.kind === 'failed' && o.refused && steps.length > 1)
                ? { ok: true }
                : { ok: false, message: o.kind === 'failed' ? o.message : undefined }
            )
          );
          const o = await outcome;
          if (savingAs.current === label) savingAs.current = null;
          const landed = (await committed.catch(() => undefined)) as { ok?: boolean; revision?: number } | null | undefined;
          if (o.kind === 'applied') agreed.current = body;
          // Where the project's History is once this save shows (see shownStep).
          if (landed?.ok && typeof landed.revision === 'number') savedAt.current = landed.revision;
          // A save left for Project health to finish lands later: the text it sent is how it is known then. One refused
          // behind it (nothing more is saved until then) never lands, and is never taken for it.
          return o.kind === 'failed' && o.finishable ? { kind: 'failed', message: o.message, sent: body } : draftOutcome(o);
        },
        // Every key tells the draft is unsaved: only a change of what it says draws the writer again.
        onChange: (s) => setStatus((was) => (was.dirty === s.dirty && was.saving === s.saving && was.problem === s.problem ? was : s))
      }),
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  /**
   * Live writing (#5505): the post written on its own page, where its collection's layout shows it (PostLiveFrame), or in the
   * writer's own page (Write). Each post opens in Write. Both are the same draft: Live's text goes into the writer's
   * own article as the page hands it back, so whatever is unsaved in one is there in the other.
   */
  const [surface, setSurface] = useState<'write' | 'live'>('write');
  const liveRef = useRef<LiveHandle>(null);
  /** The field being typed in on the page, its edit still open there. */
  const [liveTyping, setLiveTyping] = useState<LiveField | null>(null);
  /** The entry's other field last pressed on the page (#6932), by name: the strip says where it is written. */
  const [liveDetail, setLiveDetail] = useState<string | null>(null);
  /**
   * Counts what was last pressed on the page: a field brought forward in the details is focused only while nothing was
   * pressed since, so a caret placed on the page meanwhile is never taken from it.
   */
  const livePressed = useRef(0);
  /**
   * The formatting toolbar, watched as the paper's width changes (#5916): a tool that goes into More formatting while it
   * has the keyboard hands it to More formatting, and More formatting, gone as the paper widens, to the first tool it held.
   */
  const toolsWatch = useRef<ResizeObserver | null>(null);
  const toolsBox = useCallback((box: HTMLDivElement | null) => {
    toolsWatch.current?.disconnect();
    toolsWatch.current = null;
    if (!box) return;
    toolsWatch.current = new ResizeObserver(() => {
      const at = document.activeElement;
      if (!(at instanceof HTMLElement) || !box.contains(at) || at.offsetParent !== null) return;
      const to =
        at.dataset.tool === 'more'
          ? box.querySelector<HTMLElement>('.post-tool-extra')
          : box.querySelector<HTMLElement>('[data-tool="more"]');
      to?.focus();
    });
    toolsWatch.current.observe(box);
  }, []);
  // The field last typed in on the page: Enter or Escape there hands the keyboard back to its link in the strip.
  const liveLast = useRef<LiveField | null>(null);
  // The strip's height before the caret landed, kept while it is typed in so the page below never moves under a press.
  const liveNoteBox = useRef<HTMLDivElement>(null);
  const liveNoteHeight = useRef(0);
  /**
   * Text typed on the page goes into the writer's article as it is typed (unsaved), saved once its edit there ends: a
   * save would show the page again under the caret. Held meanwhile as a composition is (lib/post-draft), so it is
   * neither saved nor shown again from the project until the page hands it back.
   */
  const liveHolding = useRef(false);
  /** Ask the page to hand back the text being typed there: true once it has, or nothing was open. */
  const handBackLive = () => liveRef.current?.handBack() ?? Promise.resolve(true);
  /** The text typed on the page is the writer's now (handed back, or let go): saved as any text is again. */
  const releaseLive = () => {
    if (!liveHolding.current) return;
    liveHolding.current = false;
    draft.compositionEnd();
  };

  /**
   * What a save is checked against: the project as it is now, with the post's text as the writer and the project last
   * agreed on. A change to the text made anywhere else since then makes the save stop and ask (it would be replaced);
   * the writer's own earlier saves never do. A post no longer in the project is checked against the last project that
   * had it, so the save says it has gone. Null once the project has closed.
   */
  const checkedBase = (): ProjectSnapshot | null => {
    const now = getState().snapshot;
    if (!now || now.workspaceKey !== opening.current) return null;
    const agreedIn = (s: ProjectSnapshot): ProjectSnapshot | null => {
      const c = s.state.collections[post.collectionId];
      const e = c && Object.hasOwn(c.entries, post.entryId) ? c.entries[post.entryId] : undefined;
      return c && e
        ? {
            ...s,
            state: {
              ...s.state,
              collections: {
                ...s.state.collections,
                [c.settings.id]: { ...c, entries: { ...c.entries, [e.id]: { ...e, body: agreed.current } } }
              }
            }
          }
        : null;
    };
    return agreedIn(now) ?? agreedIn(last.current.snap);
  };

  // Show the post's text once the editor shows, then only when it changes in the project while nothing here is unsaved
  // (an Undo). Edit → Undo and Redo reach the text as the browser's own history: they are the project's here too.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    rootEl.current = el;
    const onBeforeInput = (e: InputEvent) => {
      // Words typed where code was just started or left go into it or after it, typed as ever (one undo step with the
      // typing after them).
      // So are words typed over a link's label: they stay on the link.
      const typing = draft.isComposing || !el.isContentEditable ? null : (codeTyping(el, e) ?? retypeInput(el, e));
      if (typing) {
        e.preventDefault();
        typing();
        // No `input` follows: a closing marker typed here is read as any other.
        onTypedRef.current(e);
        return;
      }
      // A space typed after `##`, `-` and the like at the start of a paragraph makes it a heading or a list, and a
      // closing backtick makes code of the words since the opening one.
      const shortcut = draft.isComposing ? null : (backtickShortcut(el, e) ?? spaceShortcut(el, e));
      if (shortcut) {
        e.preventDefault();
        commandRef.current(() => void shortcut());
        return;
      }
      // Everything deleted leaves an empty paragraph, and words over a whole heading and more start one. What
      // was typed before is a step of its own, so one Undo brings back the text as it was replaced.
      const clear = draft.isComposing || !el.isContentEditable ? null : replaceInput(el, e, () => draft.newStep());
      if (clear) {
        e.preventDefault();
        clear();
        onTypedRef.current(e);
        return;
      }
      if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') return;
      e.preventDefault();
      // It cannot say whether a key held down sent it: taken as a repeat may be, dropped while a step is on its way.
      void history(e.inputType === 'historyRedo' ? 'redo' : 'undo', true);
    };
    el.addEventListener('beforeinput', onBeforeInput);
    if (!unreadable) {
      // Enter starts a paragraph, as the site's text has them.
      document.execCommand('defaultParagraphSeparator', false, 'p');
      renderArticle(el, entry.body, state, devUrl);
      agreed.current = entry.body;
    }
    const stopMarkingBlank = watchBlankArticle(el);
    return () => {
      stopMarkingBlank();
      shownStepRef.current.end();
      el.removeEventListener('beforeinput', onBeforeInput);
    };
  }, [bodyOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // A save of the writer's own that did not finish has landed after all (Project health finished it, #6352): its text is
  // what the writer and the project agree on now, never a change made somewhere else. The article already holds it, or
  // what was typed after it, which is saved from here as usual. Checked again as its failure is heard, since the project
  // can hold its text before the save answers. Before the effect below, which would otherwise take it as the project's.
  useEffect(() => {
    if (!root.current || !live || unreadable || sameRichText(entry.body, agreed.current)) return;
    if (!draft.recovered((sent) => sameRichText(sent, entry.body))) return;
    agreed.current = entry.body;
    setReviewing(false);
    void draft.flush();
  }, [entry.body, status.problem]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = root.current;
    if (!el || !live || unreadable || sameRichText(entry.body, agreed.current)) return;
    if (draft.dirty || draft.isComposing) return;
    const focused = el.contains(document.activeElement) || document.activeElement === el;
    const caret = caretAfterHistory.current ?? (focused ? caretIn(el) : null);
    caretAfterHistory.current = null;
    endShown();
    renderArticle(el, entry.body, state, devUrl);
    agreed.current = entry.body;
    if (focused) placeCaret(el, caret);
  }, [entry.body]); // eslint-disable-line react-hooks/exhaustive-deps
  // The text's length, counted as the site counts it for its reading time: once the writer shows, then as the text rests
  // after a change (typing, a paste, a picture, an undo, the saved text shown). Not for text the writer cannot show, nor
  // while it is put away. Placed after the effects that show the text, so the first count reads it.
  const countWords = collectionHasBody(collection.settings) && !unreadable;
  const [words, setWords] = useState<TextLength | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !countWords || hidden) return;
    // The same length again keeps the shown one, so text that rests unchanged draws nothing anew.
    const show = (next: TextLength) =>
      setWords((prev) => (prev && prev.words === next.words && prev.characters === next.characters ? prev : next));
    return watchWordCount(el, () => articleWords(el, getState().snapshot?.state ?? state), show);
  }, [bodyOn, countWords, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  // Gone from the project: unsaved text stays, with a way to copy it or let it go; with nothing unsaved, the writer lets
  // go of the post. Back again (an Undo of its removal): its text is saved as usual.
  // A save that answered 'gone' for a post that is here (it came back meanwhile) is saved again too.
  useEffect(() => {
    if (live) {
      if (draft.problem?.kind === 'gone') void draft.back();
      return;
    }
    if (draft.dirty) {
      if (draft.problem?.kind !== 'gone') draft.markGone();
    } else setState({ post: null, postView: 'write' });
  }, [!!live, status.dirty, status.problem?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pictures follow the library and the preview server (a file replaced, the preview started).
  useEffect(() => {
    root.current?.querySelectorAll<HTMLElement>('figure.post-figure').forEach((f) => fillFigure(f, state, devUrl));
  }, [devUrl, state.assets]); // eslint-disable-line react-hooks/exhaustive-deps

  // Unsaved text is a draft the whole editor knows of: Save and leaving the project wait for it, and say so if it is left.
  useEffect(
    () => markDraft(draftKey, status.dirty, status.problem ? problemText(status.problem, entryNounLower(collection)) : null),
    [draftKey, status.dirty, status.problem]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Text the page never handed back is not saved: said as a flush that could not save everything is.
    const offFlush = registerFlush(() => handBackLive().then(async (back) => (await draft.flush()) && back));
    // A live session the host ends reads the text the host never had, to offer it back (#1462): one the writer could not
    // save (the host published the post meanwhile, #4323) as well as one waiting to be. Named and worded as its saves
    // are, with no key of its own, so the same text on its way is counted once (sameUnsent).
    const offUnsent = registerUnsent(() => {
      const el = root.current ?? rootEl.current;
      const now = getState().snapshot?.state;
      if (!draft.dirty || !el || !now) return null;
      const noun = entryNounLower(
        Object.hasOwn(now.collections ?? {}, post.collectionId) ? now.collections[post.collectionId] : collection
      );
      const label = savingAs.current ?? entryStep(`Edit ${noun} text`, postAt(now, post)?.title);
      // Read as the session ends: text that will not read as the project's is still offered, as it shows.
      let text: string;
      try {
        text = richTextToPlain(readArticle(el, now));
      } catch {
        text = el.innerText;
      }
      return { label, text };
    });
    const offOpen = setOpenWriter(
      // Text being typed on the page in Live is handed back first, so it is saved with the rest.
      () => handBackLive().then(async (back) => (await draft.flush()) && back),
      () => saveAllRef.current(),
      { collectionId: post.collectionId, entryId: post.entryId },
      // A change to the post's fields made in the SEO view is followed as one of the writer's own.
      (change) => void follow(change),
      (typed) => startRef.current(typed)
    );
    const offHistory = setWriterHistory(
      (action, repeat) => void history(action, repeat),
      () => draft.dirty || !!liveRef.current?.editing()
    );
    // Unsaved text a save that stopped with its journal on disk holds: leaving says what becomes of it (#6489).
    const offJournaled = provideJournaledDraft(() => (draft.dirty ? draft.journaled : null));
    return () => {
      offFlush();
      offUnsent();
      offOpen();
      offHistory();
      offJournaled();
      // Gone without being saved first (the project closed): what it held is read now, from the element kept for it.
      if (draft.dirty) void draft.flush().finally(() => draft.close());
      else draft.close();
      markDraft(draftKey, false);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Hidden (another panel, the preview): saved now. Each time is counted, so a preview asked for before the writer was put
  // away (and perhaps shown again) never starts after it (#700).
  const putAway = useRef(0);
  useEffect(() => {
    // Put away, its step of what its text shows is not what the app's Undo takes; shown again, it is once more.
    shownStepRef.current.publish();
    if (!hidden) return;
    putAway.current++;
    void handBackLive().then(() => draft.flush());
  }, [hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  // Text held back while the AI worked is saved once it stops.
  useEffect(() => {
    if (!aiBusy && draft.problem?.kind === 'busy') void draft.retry();
  }, [aiBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  // Text refused while an earlier save was unfinished is saved once Project health finishes it (#6352): the Retry its
  // note sent the author to has gone by then.
  useEffect(() => {
    if (!unfinished && draft.problem?.kind === 'failed') void draft.retry();
  }, [unfinished]); // eslint-disable-line react-hooks/exhaustive-deps
  // Show in Assets: the picture asked for, in view. A Find and Replace match: its words, selected and in view.
  useEffect(() => {
    if (!reveal || reveal.entryId !== post.entryId || hidden) return;
    // Shown in Write: Live's page is handed back first, and the reveal follows once Write shows. Once: a picture's
    // reveal stays asked for after it flashes, and choosing Live again afterwards stays in Live.
    if (surface === 'live') {
      if (revealShown.current !== reveal) void chooseSurface('write');
      return;
    }
    revealShown.current = reveal;
    if (reveal.text) {
      const el = root.current;
      if (!el) return;
      // Once: coming back to the writer later leaves the caret where the author put it.
      setState({ postReveal: null });
      el.focus({ preventScroll: true });
      const at = revealWords(el, reveal.text);
      if (at) scrollToSelection(at);
      return;
    }
    if (!reveal.picture) return;
    const fig = root.current?.querySelectorAll<HTMLElement>('figure.post-figure')[reveal.picture - 1];
    if (!fig) return;
    fig.scrollIntoView({ block: 'center' });
    // A Find and Replace match in its alt text: the picture opens at its description, once (#4140).
    if (reveal.alt) {
      setState({ postReveal: null });
      openImage(fig);
      let frames = 0;
      const focus = () => {
        const el = document.querySelector<HTMLElement>('textarea.post-picture-alt');
        if (el) el.focus();
        else if (++frames < 30) requestAnimationFrame(focus);
      };
      requestAnimationFrame(focus);
      return;
    }
    fig.classList.add('flash');
    const t = setTimeout(() => fig.classList.remove('flash'), 1600);
    return () => clearTimeout(t);
  }, [reveal?.seq, hidden, surface]); // eslint-disable-line react-hooks/exhaustive-deps
  // The toolbar follows the caret.
  const showPressed = () => {
    const el = root.current;
    const sel = document.getSelection();
    if (!el || !sel?.anchorNode || !el.contains(sel.anchorNode)) return;
    const block = blockAtCaret(el);
    const tag = block?.tagName.toLowerCase() ?? 'p';
    // A plain heading is drawn bold and a plain quote in italics: neither lights its button without a mark of its own.
    const { bold, italic } = marksAtCaret(el);
    const now = {
      bold,
      italic,
      code: codeAtCaret(el),
      block: tag === 'ul' && block?.classList.contains('so-rich--check') ? 'check' : tag,
      lang: tag === 'pre' ? (block?.dataset.lang ?? '') : '',
      link: linkAtCaret(el),
      held: !!heldLink(el, selRange()),
      figure: !!heldFigure(el, selRange()),
      indent: canIndentItem(el),
      outdent: canOutdentItem(el)
    };
    // The caret moves with every key: the toolbar is drawn again only when what it shows changes.
    setPressed((was) => ((Object.keys(now) as Array<keyof typeof now>).every((k) => was[k] === now[k]) ? was : now));
  };
  const showPressedRef = useRef(showPressed);
  showPressedRef.current = showPressed;
  useEffect(() => {
    const onSel = () => showPressedRef.current();
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, []);
  /** Code within a line, started or left at the caret too: the button says so before anything is typed, the caret unmoved. */
  const codeCommand = () => command(() => (toggleCode(root.current!), showPressedRef.current()));
  // A field holding text it could not save (too long, an address another page has) marks itself invalid beside it:
  // the bar says so too, wherever the author has scrolled. A link marking its saved destination gone is not counted.
  // The details in the Inspector (#5309) are watched with the page, once they are drawn there.
  useEffect(() => {
    const roots = [pageRef.current, metaHost && metaRef.current].filter((r): r is HTMLElement => !!r);
    if (!roots.length) return;
    const check = () =>
      setFieldHeld(roots.some((r) => [...r.querySelectorAll('[aria-invalid="true"]')].some((el) => !el.closest(SAVED_DESTINATION))));
    check();
    const watch = new MutationObserver(check);
    for (const r of roots) watch.observe(r, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-invalid'] });
    return () => watch.disconnect();
  }, [metaHost]);
  /**
   * Show the Inspector, which holds the entry's details (#5309), then hand `then` what `find` picks in them once they are
   * drawn there: the Inspector is built the first time it shows. Nothing when it never does, or another entry opens.
   */
  const showInInspector = <T,>(find: (meta: HTMLElement) => T | null | undefined, then: (found: T) => void) => {
    // Asked for even when the dock is open: focus writing puts it out of sight, and asking for a panel ends that mode.
    showDetailsDock();
    const opened = `${post.collectionId}:${post.entryId}`;
    const opening = getState().snapshot?.workspaceKey;
    let frames = 0;
    const step = () => {
      if (!mounted.current || getState().snapshot?.workspaceKey !== opening) return;
      const meta = metaRef.current;
      const found = meta?.dataset.entry === opened && meta.getClientRects().length > 0 ? find(meta) : null;
      if (found) return then(found);
      if (++frames < 30) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /** Follow a change to the post on its way, so Publish and Save draft wait for it. */
  const track = <T,>(p: Promise<T>): Promise<T> => {
    fieldCommits.current.add(p);
    void p.finally(() => fieldCommits.current.delete(p));
    return p;
  };
  /**
   * Follow a change to the post's fields on its way (the writer's own, or one made in the SEO view), so Publish and Save
   * draft know whether it was saved: one the project refuses stops them. `held`: see update.
   */
  const follow = <T,>(change: Promise<T>, held = false): Promise<T> =>
    track(
      change.then((r) => {
        if (!r && !held) fieldRefusedAt.current = performance.now();
        return r;
      })
    );
  /**
   * Change fields of the post, followed so Publish and Save draft know whether it was saved. `held`: the change asks
   * for what the post had when it began (only an image imported again, which is checked and never written), so
   * having nothing to write is no refusal. The check writes nothing either way: when it fails (the field edited
   * meanwhile, the post or project gone, the AI busy) the post keeps what it has, and the import says itself why.
   */
  // A save made as the author pauses that is not written (a conflict, a value the project refuses) is no refusal: the
  // field still holds the text, and sends it again as it is left, when a refusal stops what a button does.
  const update = (fields: Record<string, unknown>, label: string, held = false) =>
    follow(
      applyOps([{ type: 'entry.update', collectionId: post.collectionId, entryId: post.entryId, ...fields } as never], label),
      held || tentativeCommit()
    );
  /**
   * Change what the post is filed under, worked out from the project at `revision`: an answer that the project has
   * moved on since comes back (not ok) to be worked out again, so no other change to the post is written over.
   */
  // A refusal is said beside the box or name it was about (the note the bar above points to), never only in a toast:
  // the project's own words, claimed from its toast. One said in a toast all the same (the AI working, with its Stop
  // AI; a save main never answered) is said beside it too, in the toast's words.
  const sendAt = (ops: EditOperation[], label: string, revision: number) => {
    let why: string | undefined;
    const before = Math.max(0, ...getState().toasts.map((t) => t.id));
    return claimRefusals(
      (error) => ((why = error.message), true),
      () => commitOps(ops, label, undefined, revision, { replanStale: true })
    ).then((r) => {
      if (r) return r;
      fieldRefusedAt.current = performance.now();
      why ??= getState().toasts.findLast((t) => t.id > before && t.kind === 'error')?.text;
      return {
        ok: false,
        revision: getState().snapshot?.revision ?? revision,
        error: { code: 'REFUSED', message: why ?? 'It was not saved.' }
      };
    });
  };
  const refused = () => void (fieldRefusedAt.current = performance.now());
  /** A field's text the writer refuses itself (an empty title, a date that is not one): said, and counted. */
  const refuse = () => {
    fieldRefusedAt.current = performance.now();
    return false;
  };

  /** Undo or Redo the project, with what was typed saved first as its own step. `repeat` as projectHistory's. */
  async function history(action: 'undo' | 'redo', repeat = false) {
    // Text being typed on the page in Live is handed back first: then it is typing like any other, saved as its own step.
    if (liveRef.current?.editing() && !(await handBackLive())) return;
    // Saving typed text makes it the newest step, which ends what Redo could bring back.
    if (draft.isComposing || (action === 'redo' && draft.dirty)) return;
    const el = root.current;
    caretAfterHistory.current = el ? caretIn(el) : null;
    const typed = draft.changes;
    // Changes started anywhere but in this writer's own saves of its text.
    const elsewhere = () => historyInterruptions() - ownSaves.current;
    const before = elsewhere();
    const saved = await draft.flush();
    if (!saved && draft.dirty) return;
    // A change made after the press (typing saved with what came before it, a change started elsewhere, the project
    // being left) is never what the press takes back (#4058).
    if (draft.changes !== typed || elsewhere() !== before) return;
    draft.newStep();
    // What the text shows and the post does not keep (an empty table, #6301) is taken back here while it is the newest
    // change, before anything of the project's.
    if (action === 'undo' && shownStepRef.current.take()) return void (caretAfterHistory.current = null);
    projectHistory(action, repeat);
  }

  /**
   * Run a formatting command where the caret is: one undo step of its own, between the typing before it and the typing
   * after it.
   */
  const command = (run: () => void, label = 'Change formatting') => {
    const el = root.current;
    // A deleted entry's text is only kept to copy, and read-only text (synced, held, a guest's published entry) is only
    // read: nothing changes it.
    if (
      !el ||
      draft.isComposing ||
      unreadable ||
      readOnlyRef.current ||
      draft.problem?.kind === 'gone' ||
      isReadOnlyCollection(getState().snapshot?.state.collections[post.collectionId] ?? collection)
    )
      return;
    if (!el.contains(document.getSelection()?.anchorNode ?? null)) el.focus();
    const was = { html: el.innerHTML, caret: caretIn(el), text: keptText(el) };
    // The typing before it is saved with the command's own step, in one save (#2222).
    draft.checkpoint(false, false);
    endRetype();
    commanding.current = true;
    try {
      run();
    } finally {
      commanding.current = false;
      // A paste can leave words loose under the root: they get their paragraph before the step is taken.
      wrapLooseLines(el);
      settleListStarts(el);
      draft.checkpoint(true);
    }
    noteShown(el, was, label);
  };
  commandRef.current = command;

  /**
   * Formatting that changed what the text shows but not what the post keeps (#6301): a table with nothing typed in it,
   * or an empty row Tab added to one, changes no word of the post, so its save is no step of the project's History, and
   * an Undo that reached the project would take back some earlier change (the site's settings) and leave the table.
   * Such a step is the writer's own: Undo takes it back first by showing the post's saved text again, which holds
   * everything the writer shows that the post keeps, with the caret where it was before the first such command.
   *
   * It goes in History's order: it is the newest change only while the project's newest step is the one that was
   * newest once the command's save settled (`after`), so a change saved since (the post's title, a field in Live) is
   * undone first, and the table's step is next once it has been. Only while the text the writer shows still reads as
   * the saved text, else the press is the project's and nothing shown is drawn over. Typing, a redraw of the text, or
   * a change of the text that the post keeps ends it.
   */
  const shownStep = useRef<{
    label: string;
    caret: ArticleCaret | null;
    /** The project's newest step once the command's save shows; until then, the revision that save landed at. */
    after?: string;
    at?: number;
    published: WriterShownStep;
  } | null>(null);
  const hiddenNow = useRef(hidden);
  hiddenNow.current = hidden;
  /** The project's newest step in History: its entry's ID, '' with none. */
  const newestStep = () => getState().snapshot?.history?.entries?.findLast((x) => x.applied)?.id ?? '';
  /** Whether the step of what the text shows is the newest change: no project step has been taken since it was. */
  const shownNewest = () => {
    const step = shownStep.current;
    if (!step) return false;
    // The mark is taken once the project shows the command's save (which holds the typing before it).
    if (step.after === undefined && step.at !== undefined && (getState().snapshot?.revision ?? -1) >= step.at) step.after = newestStep();
    if (step.after === undefined) return true;
    // No step of the project's taken since: one joined to that step, or steps undone back past it, leave it the newest.
    const entries = getState().snapshot?.history?.entries ?? [];
    return !entries.slice(entries.findIndex((x) => x.id === step.after) + 1).some((x) => x.applied);
  };
  /** Say what Undo takes first to the app's Undo, while the writer is in front. */
  const publishShown = () => setWriterShownStep(hiddenNow.current ? null : (shownStep.current?.published ?? null));
  const endShown = () => {
    if (!shownStep.current) return;
    shownStep.current = null;
    publishShown();
  };
  /** The text as the post keeps it, read from what the writer shows: null when the post would not take it as it is. */
  const keptText = (el: HTMLElement): RichText | null => {
    const now = getState().snapshot?.state ?? state;
    const held = postAt(now, post)?.body as RichText | undefined;
    try {
      return normalizeRichText(withoutUnheldLinks(readArticle(el, now), now, held), now, 'The post’s text', undefined, {
        article: true,
        held
      });
    } catch {
      return null;
    }
  };
  /** A command ran: a step of what the text shows when it changed only that, else the end of one before it. */
  const noteShown = (el: HTMLElement, was: { html: string; caret: ArticleCaret | null; text: RichText | null }, label: string) => {
    if (el.innerHTML === was.html) return;
    const text = keptText(el);
    if (!was.text || !text || !sameRichText(was.text, text)) return endShown();
    // A step standing still goes on, from where its first command left the caret.
    const step = {
      label,
      caret: shownNewest() ? (shownStep.current?.caret ?? was.caret) : was.caret,
      after: undefined as string | undefined,
      at: undefined as number | undefined,
      published: { label, stands: () => shownNewest() }
    };
    shownStep.current = step;
    publishShown();
    // The typing before the command is saved with it, a step of the project's: the mark is taken once that shows. A
    // save that changed nothing landed nowhere, and the project as it is now is the mark.
    const saves = savedAt.current;
    void draft.flush().then(() => {
      if (shownStep.current !== step || draft.dirty) return;
      if (savedAt.current !== saves) step.at = savedAt.current ?? undefined;
      else step.after = newestStep();
      shownNewest();
    });
  };
  /** The post's saved text, when the step of what the text shows is the newest change and the text reads as it. */
  const shownOver = () => {
    const el = root.current;
    const now = getState().snapshot?.state;
    const body = now ? postAt(now, post)?.body : undefined;
    if (!shownNewest() || !el || !now) return null;
    const kept = Array.isArray(body) && !articleProblem(body) ? keptText(el) : null;
    if (kept && sameRichText(kept, body as RichText)) return { el, now, body: body as RichText };
    // The text shows something else than what is saved: drawing the saved text would lose it.
    endShown();
    return null;
  };
  /** Undo the step of what the text shows: the saved text shown again, the caret back. False when it isn't newest. */
  const takeShown = (): boolean => {
    const caret = shownStep.current?.caret ?? null;
    const over = shownOver();
    if (!over) return false;
    endShown();
    const { el, now, body } = over;
    const focused = el.contains(document.activeElement) || document.activeElement === el;
    renderArticle(el, body, now, devUrl);
    agreed.current = body;
    if (focused) placeCaret(el, caret);
    return true;
  };
  // Read by history, which the app's Undo and Redo reach as it was first drawn.
  const shownStepRef = useRef<{ take: () => boolean; end: () => void; publish: () => void }>({
    take: () => false,
    end: () => {},
    publish: () => {}
  });
  shownStepRef.current = { take: takeShown, end: endShown, publish: publishShown };
  /**
   * The text changed under the author's hands. A character that completes Markdown within a line (`**bold**`, a link)
   * formats it, as a step of its own after the typing, so one Undo brings the characters back.
   */
  const onTyped = (e: InputEvent) => {
    const el = root.current;
    if (el) settleListStarts(el);
    // A command puts its own lines in paragraphs once it has run, and words being composed once they are.
    if (el && !commanding.current && !draft.isComposing && !e.isComposing) wrapLooseLines(el);
    endShown();
    draft.input();
    if (!el || commanding.current || draft.isComposing) return;
    const shortcut = inlineShortcut(el, e, getState().snapshot?.state ?? state);
    if (shortcut) command(() => void shortcut());
  };
  onTypedRef.current = onTyped;
  const boldCommand = () => void (root.current && toggleBold(root.current));
  /** Italic, by the marks on the words: a quote's own slant neither presses it nor keeps it from making words italic. */
  const italicCommand = () => void (root.current && toggleItalic(root.current));
  /**
   * Paste and Match Style: the clipboard's words as written, Markdown marks and all, where the selection was. Nothing
   * goes in when the text lost the focus or the selection moved while the clipboard was read.
   */
  const pastePlain = () => {
    const el = root.current;
    const sel = document.getSelection();
    if (!el || !el.contains(document.activeElement) || !sel?.rangeCount) return false;
    const was = sel.getRangeAt(0).cloneRange();
    void api.edit.plainText().then(
      (text) => {
        const now = document.getSelection();
        const at = now?.rangeCount ? now.getRangeAt(0) : null;
        const same =
          at &&
          at.startContainer === was.startContainer &&
          at.startOffset === was.startOffset &&
          at.endContainer === was.endContainer &&
          at.endOffset === was.endOffset;
        if (!text || !same || root.current !== el || !el.contains(document.activeElement)) return;
        if (!pasteCells(el, text, getState().snapshot?.state ?? state, command, (message) => toast(message, 'info'))) {
          const into = retypeWords(el, text);
          command(into ?? (() => (readyHeading(el), document.execCommand('insertText', false, text))));
        }
      },
      () => undefined
    );
    return true;
  };
  const pastePlainRef = useRef(pastePlain);
  pastePlainRef.current = pastePlain;
  useEffect(() => setPlainPaste(() => pastePlainRef.current()), []);
  /**
   * Just made, and opened (#1394): straight into the text, or the first field of a record without any (the title is
   * already written), where what was typed while it was made goes in, as typed (a record with both opens at its first field). False when it had nowhere to go.
   */
  const start = (typed: string): boolean => {
    const el = root.current?.isContentEditable ? root.current : null;
    // A record's own fields, not a box that only finds something to choose; words go into the first that takes words.
    const fields = [
      ...(pageRef.current?.querySelectorAll<HTMLElement>('.post-record .entry-value :is(input, textarea, select):not(:disabled)') ?? [])
    ].filter((f) => !f.closest('.entry-ref-find'));
    const words = fields.find((f) =>
      f.matches('textarea, input:is(:not([type]), [type="text"], [type="url"], [type="email"], [type="tel"])')
    );
    // An entry with fields of its own and text opens at the top of its form, its first field (a button such as an image's
    // included) in view (#4226). Nothing typed: the focus goes there. Words typed while it was made go into its text, which
    // keeps the focus so that typing on carries on there, and the form is brought into view above it.
    const first = el
      ? ([
          ...(pageRef.current?.querySelectorAll<HTMLElement>(
            '.post-record .entry-value :is(input, textarea, select, button:not(.info-tip)):not(:disabled)'
          ) ?? [])
        ].find((f) => !f.closest('.entry-ref-find')) ?? null)
      : null;
    const record = !!el && !!pageRef.current?.querySelector('.post-record .entry-value');
    const top = () => void (record && pageRef.current?.closest<HTMLElement>('.post-scroll')?.scrollTo({ top: 0 }));
    const at = el ?? words ?? fields[0];
    if (!at) return !typed;
    if (first && !typed) {
      first.focus({ preventScroll: true });
      top();
      return true;
    }
    at.focus({ preventScroll: !!first });
    if (!typed) return true;
    // Focus that could not come here (the writer put away, a dialog over it) types nothing anywhere else.
    if (document.activeElement !== at || (at !== el && at !== words)) return false;
    // One line, in a field of one line.
    const done = document.execCommand('insertText', false, at.matches('input') ? typed.replace(/\s*\n\s*/g, ' ') : typed);
    top();
    return done;
  };
  startRef.current = start;
  // Blocks and lists change in the DOM directly: the browser's own commands can nest a list in a paragraph.
  const block = (tag: ArticleBlockTag) => command(() => void setBlock(root.current!, tag));
  const list = (kind: ArticleListKind) => command(() => void toggleList(root.current!, kind));
  /**
   * Run what a dialog chose once it has gone: while it is open the editor cannot take focus. The caret goes back to
   * where it was (`range`), or stays wherever `run` puts it.
   */
  const afterDialog = (range: Range | null, run: () => void) => {
    setDialog(null);
    requestAnimationFrame(() => {
      const el = root.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const sel = document.getSelection();
      if (range && sel && el.contains(range.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      command(run);
    });
  };

  const openLink = () => {
    if (draft.problem?.kind === 'gone' || isReadOnlyCollection(getState().snapshot?.state.collections[post.collectionId] ?? collection))
      return;
    const sel = document.getSelection();
    let range = sel?.rangeCount && root.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    const caret = savedSelection(root.current);
    const a = root.current ? heldLink(root.current, range) : null;
    // The caret, or some of the words, in a link edits that whole link, every part of it: its words are chosen, so
    // applying changes it in place, formatting kept.
    if (range && a) {
      const [first, last] = linkParts(a);
      range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.childNodes.length);
      sel!.removeAllRanges();
      sel!.addRange(range.cloneRange());
    }
    const href = a && root.current?.contains(a) ? (a.getAttribute('href') ?? '') : '';
    // The destination the link keeps, while its address is the one shown with it (see post-dom).
    let kept: LinkValue | null = null;
    try {
      kept = a?.dataset.link && a.dataset.href === href ? (JSON.parse(a.dataset.link) as LinkValue) : null;
    } catch {
      kept = null;
    }
    // A page link stays one though its page is gone: the dialog says so, and offers another (#5934).
    const pageLink = kept?.type === 'page' ? kept : href && !kept ? linkFromTarget(href, state.pages) : null;
    // One whose page a redesign left behind (#5933): another is chosen, starting at the page now at its address if any.
    const lost = kept?.type === 'page' ? formerPage(state, kept.target) : undefined;
    const toEntry =
      kept?.type === 'entry' ? kept : href.startsWith(ENTRY_LINK_PREFIX) ? entryTarget(href.slice(ENTRY_LINK_PREFIX.length)) : null;
    const entryLink = toEntry?.target ?? '';
    const lostTo = lost && pageAtAddress(state, lost.route);
    const indexes = linkIndexes(state);
    const indexLink =
      kept?.type === 'collection'
        ? kept.target
        : href.startsWith(COLLECTION_LINK_PREFIX)
          ? href.slice(COLLECTION_LINK_PREFIX.length).split('/')[0]
          : '';
    const termLink =
      kept?.type === 'collection'
        ? kept.term
        : href.startsWith(COLLECTION_LINK_PREFIX)
          ? linkFromTarget(href, state.pages)?.term
          : undefined;
    const authorLink =
      kept?.type === 'collection'
        ? kept.authorId
        : href.startsWith(COLLECTION_LINK_PREFIX)
          ? linkFromTarget(href, state.pages)?.authorId
          : undefined;
    const firstPage = state.site.pageOrder[0] ?? Object.keys(state.pages)[0] ?? '';
    const posts = linkablePosts(state, post.entryId);
    setDialog({
      kind: 'link',
      range,
      caret,
      editing: !!a,
      text: hasWords(range) ? range!.toString() : '',
      to: entryLink
        ? 'post'
        : indexLink
          ? 'index'
          : pageLink?.type === 'page'
            ? 'page'
            : pageLink?.type === 'collection'
              ? 'index'
              : href && !lost
                ? 'url'
                : 'page',
      page: lost
        ? lostTo && !isDraftPage(state, state.pages[lostTo])
          ? lostTo
          : ''
        : pageLink?.type === 'page'
          ? pageLink.target
          : firstPage,
      lost,
      section: !lost && pageLink?.type === 'page' && pageLink.anchor ? { page: pageLink.target, id: pageLink.anchor } : null,
      pageQuery: !lost && pageLink?.type === 'page' && pageLink.query ? { page: pageLink.target, text: pageLink.query } : null,
      // An entry of the collection being written in first, as the list shows them.
      entry: entryLink || (posts.find((p) => p.collectionId === post.collectionId) ?? posts[0])?.id || '',
      query: toEntry?.query ? { entry: entryLink, text: toEntry.query } : null,
      place: toEntry?.anchor ? { entry: entryLink, id: toEntry.anchor } : null,
      index: indexLink || (pageLink?.type === 'collection' ? pageLink.target : '') || indexes[0]?.id || '',
      term: indexLink && termLink ? { index: indexLink, ...termLink } : null,
      author: indexLink && authorLink && !termLink ? { index: indexLink, id: authorLink } : null,
      // A web, email or phone link keeps its address in the field; only a page, an entry or an index is chosen from a list.
      url:
        (pageLink && (pageLink.type === 'page' || pageLink.type === 'collection')) || entryLink || indexLink || lost
          ? ''
          : kept
            ? linkToTarget(kept, state.pages)
            : href,
      // The anchor's own rel, which is what the post keeps (see post-dom), and whether it opens a new tab, which the
      // browser's new link for the words would otherwise lose.
      rel: a && root.current?.contains(a) ? relsFromAttribute(a.getAttribute('rel')) : [],
      newTab: range && root.current ? opensNewTab(root.current, range) : false,
      // Whether its clicks are counted is its anchor's to say too.
      count: a && root.current?.contains(a) && a.hasAttribute(LINK_EVENT_ATTR) ? anchorCount(a) : undefined
    });
  };
  const applyLink = (d: Extract<Dialog, { kind: 'link' }>) => {
    let href = '';
    let rels: LinkRel[] = [];
    let count: LinkCount | undefined;
    let dest: string | undefined;
    // A query and a section the link went to stay while it still goes to that page.
    if (d.to === 'page')
      href = Object.hasOwn(state.pages, d.page)
        ? state.pages[d.page].route +
          (d.pageQuery?.page === d.page ? d.pageQuery.text : '') +
          (d.section?.page === d.page ? `#${d.section.id}` : '')
        : '';
    else if (d.to === 'post')
      href = linkablePosts(state, post.entryId).some((p) => p.id === d.entry)
        ? `${ENTRY_LINK_PREFIX}${d.entry}${d.query?.entry === d.entry ? d.query.text : ''}${d.place?.entry === d.entry ? `#${d.place.id}` : ''}`
        : '';
    else if (d.to === 'index')
      href = linkIndexes(state).some((x) => x.id === d.index)
        ? `${COLLECTION_LINK_PREFIX}${d.index}${
            d.term?.index === d.index
              ? `/${d.term.taxonomy}/${d.term.id}`
              : d.author?.index === d.index
                ? `/${AUTHOR_LINK_FOLDER}/${d.author.id}`
                : ''
          }`
        : '';
    else {
      const t = d.url.trim();
      const link: LinkValue | null = linkFromTarget(withScheme(t), state.pages, false, undefined, {}, linkRoutes(state));
      if (!link || link.type === 'page' || link.type === 'collection' || link.type === 'entry' || link.type === 'anchor')
        dest = t
          ? 'Enter a full web address, such as https://example.com. An email (mailto:) or phone (tel:) address works too.'
          : 'Enter the web address the link goes to.';
      // A download of a file in the library (#3876), as an imported post's link is, or by the address the site shows it at.
      else if (link.type === 'document') {
        // Opening it or downloading it, at the page it names (#6192), as its text form says.
        if (isLinkedFile(state.assets.assets[link.target])) href = documentText(link);
        else dest = 'That file is not in the library.';
        // A download's clicks are counted as a web address's are.
        count = d.count;
        if (countProblem(count)) return;
      } else {
        // The site's RSS feed stays at its address on this site (#3139).
        href =
          link.type === 'storefront'
            ? `${STOREFRONT_LINK_PREFIX}${link.target}`
            : link.type === 'feed'
              ? t
              : /^https?:/i.test(t) || t.startsWith('mailto:') || t.startsWith('tel:')
                ? t
                : `https://${t}`;
        if (link.type === 'url') {
          rels = d.rel;
          count = d.count;
        }
        // An event name that cannot be used is said beside it, and applies nothing until it is fixed.
        if (countProblem(count)) return;
      }
    }
    if (!href && !dest) dest = 'Choose where the link goes.';
    const words = hasWords(d.range) ? '' : d.text.trim();
    // Everything wrong is said at once, each under its own field.
    const text = !hasWords(d.range) && !words ? 'Type the words readers click to follow the link.' : undefined;
    if (text || dest) return setDialog({ ...d, error: { text, dest } });
    // The words chosen left the text while the dialog was open (it was changed somewhere else).
    if (d.range && !root.current?.contains(d.range.startContainer))
      return setDialog({
        ...d,
        error: {
          [hasWords(d.range) || d.editing ? 'dest' : 'text']: 'The text changed while this was open. Cancel, then choose the words again.'
        }
      });
    // A link that opened a new tab still does, to a page, a post or a web address: an email or a call opens its app.
    const newTab =
      d.newTab &&
      !/^(mailto|tel):/i.test(href) &&
      (!href.startsWith(DOCUMENT_LINK_PREFIX) || href.startsWith(`${DOCUMENT_LINK_PREFIX}${DOCUMENT_OPEN_FOLDER}`));
    afterDialog(d.range, () => {
      if (words) {
        const a = document.createElement('a');
        a.setAttribute('href', href);
        if (rels.length) a.setAttribute('rel', rels.join(' '));
        if (newTab) a.setAttribute('target', '_blank');
        if (count) a.setAttribute(LINK_EVENT_ATTR, count.event ?? '');
        a.textContent = words;
        document.execCommand('insertHTML', false, a.outerHTML);
        return;
      }
      document.execCommand('createLink', false, href);
      // The browser makes new links for the words, with nothing but the address: the ticked relationships, the new
      // tab and the count go on each of them, and a count the link no longer has comes off one it re-pointed.
      // A new link the browser joined to a neighbour going to the same place gives the neighbour's words back first: they
      // keep the tab they opened in, and their own count.
      const sel = document.getSelection();
      const now = sel?.rangeCount ? sel.getRangeAt(0) : null;
      if (!now || !root.current) return;
      for (const a of linkedWords(root.current, now, href)) {
        clearLostLink(a);
        if (rels.length) a.setAttribute('rel', rels.join(' '));
        if (newTab) a.setAttribute('target', '_blank');
        if (count) a.setAttribute(LINK_EVENT_ATTR, count.event ?? '');
        else a.removeAttribute(LINK_EVENT_ATTR);
      }
    });
  };

  /** The link the caret was in, taken off its words; their formatting stays. */
  const removeLink = (d: Extract<Dialog, { kind: 'link' }>) => afterDialog(d.range, () => document.execCommand('unlink'));
  /** Closed without a change: back to the text, with the caret or the words chosen as they were. */
  const cancelDialog = (d: NonNullable<Dialog>) => {
    setDialog(null);
    requestAnimationFrame(() => {
      const el = root.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const c = d.caret;
      // Put back the way it was made, so Shift and an arrow go on extending it from the same end.
      if (c && el.contains(c.anchorNode) && el.contains(c.focusNode))
        document.getSelection()?.setBaseAndExtent(c.anchorNode, c.anchorOffset, c.focusNode, c.focusOffset);
    });
  };

  /** Whether a picture can be put in the text now: it is shown, editable, and the entry is still in the project. */
  const picturesOn = () =>
    !unreadable &&
    draft.problem?.kind !== 'gone' &&
    !readOnlyRef.current &&
    !isReadOnlyCollection(getState().snapshot?.state.collections[post.collectionId] ?? collection);
  /** Where `at` is among the text's blocks, if it is one. */
  const blockIndex = (el: HTMLElement, at: HTMLElement | null) => (at ? (Array.prototype.indexOf.call(el.children, at) as number) : -1);
  /** The block a new picture goes by: the one chosen, or the one in its place once the text has been drawn again. */
  const anchorIn = (el: HTMLElement, at: HTMLElement | null, index?: number): HTMLElement | null => {
    if (at && el.contains(at)) return at;
    if (index === undefined || index < 0 || !el.children.length) return null;
    return el.children[Math.min(index, el.children.length - 1)] as HTMLElement;
  };
  const openImage = (clicked: HTMLElement | null) => {
    const el = root.current;
    if (!el || !picturesOn()) return;
    const sel = document.getSelection();
    const range = sel?.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
    // From the toolbar, a picture chosen in the text (selected whole, or holding the selection) is the one edited.
    const fig = clicked ?? heldFigure(el, range);
    const at = fig ? null : blockAtCaret(el);
    const d = fig?.dataset;
    setDialog({
      kind: 'image',
      fig: fig && el.contains(fig) ? fig : null,
      at,
      index: blockIndex(el, at),
      caret: savedSelection(el),
      value: { assetId: d?.assetId ?? null, alt: d?.alt ?? '', ...(d?.decorative ? { decorative: true } : {}) },
      caption: d?.caption ?? ''
    });
  };
  const applyImage = (d: Extract<Dialog, { kind: 'image' }>) => {
    const el = root.current;
    if (!el || !d.value.assetId) return;
    // A picture that says something needs it said in words: described, or marked decorative.
    if (!d.value.decorative && !d.value.alt.trim()) return setDialog({ ...d, altError: true, tried: (d.tried ?? 0) + 1 });
    // The text was replaced while the dialog was open (changed somewhere else): the picture being edited is not in it
    // now, and updating must never add a second one.
    if (d.fig && !el.contains(d.fig)) return setDialog({ ...d, stale: true });
    afterDialog(null, () => {
      const data = {
        type: 'image' as const,
        assetId: d.value.assetId!,
        alt: d.value.alt ?? '',
        ...(d.caption.trim() ? { caption: d.caption.trim() } : {}),
        ...(d.value.decorative ? { decorative: true as const } : {})
      };
      if (d.fig && el.contains(d.fig)) {
        d.fig.dataset.assetId = data.assetId;
        d.fig.dataset.alt = data.alt;
        if (data.caption) d.fig.dataset.caption = data.caption;
        else delete d.fig.dataset.caption;
        if (data.decorative) d.fig.dataset.decorative = 'true';
        else delete d.fig.dataset.decorative;
        fillFigure(d.fig, getState().snapshot?.state ?? state, devUrl);
      } else {
        const at = anchorIn(el, d.at, d.index);
        const fig = insertFigure(el, at, figureElement(data, getState().snapshot?.state ?? state, devUrl), !!at && !!d.before);
        // On to the line after it.
        const next = fig.nextElementSibling as HTMLElement | null;
        if (next) placeCaret(el, { block: Array.prototype.indexOf.call(el.childNodes, next), offset: 0 });
      }
    });
  };
  /**
   * Image files dropped on the text from the desktop (#1117): imported into Assets (through the import review, for a
   * HEIC or large photo), then the first picture that arrived is offered in the picture dialog, to describe and
   * caption, going in at the block it was dropped on (`before` it: above the first block). Nothing reaches the text
   * until Add. A drop that finishes after the author has moved on (another post, a later drop, another dialog, the
   * writer put away, the entry gone or synced) leaves its picture in Assets, and says so.
   */
  const dropImages = async (paths: string[], at: HTMLElement | null, before: boolean) => {
    const el = root.current;
    const opening = getState().snapshot?.workspaceKey;
    if (!el || !opening) return;
    const run = ++dropRun.current;
    const index = blockIndex(el, at);
    // Until the files have been read, a drop the author has moved on from asks nothing and imports nothing; once a
    // review is confirmed, the files are imported as asked, whatever has happened to the writer meanwhile.
    const wanted = () => run === dropRun.current && mounted.current && getState().snapshot?.workspaceKey === opening;
    const plan = await reviewImport(paths, 'image', wanted).catch(
      (e: Error) => (toast(`The image couldn’t be added: ${e.message}`, 'error'), null)
    );
    if (!plan) return;
    // From here on, the author moving away is remembered, even when they are back before the copying finishes.
    const away = () =>
      !!shownRef.current.hidden || shownRef.current.dialog !== null || shownRef.current.reviewing || !!getConfirm() || getState().leaving;
    // An app dialog already up counts too, unless it is this drop's own import review closing.
    const modal = getState().modal;
    const watch = { run, interrupted: away() || (!!modal && modal.kind !== 'import-review'), modal };
    copying.current = watch;
    // The copying counts as a save in flight: closing the project waits for it, and the bar never says Saved before it.
    let landed!: (o: ApplyOutcome) => void;
    trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
    setState({ pendingSave: getState().pendingSave + 1 });
    let r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = {
      ok: false,
      assetIds: [],
      message: 'The image couldn’t be added.'
    };
    try {
      r = await api.project
        .importAssets(plan.paths, 'image', plan.choices)
        .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The image couldn’t be added: ${e.message}` }));
    } finally {
      setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
      landed(!r.assetIds.length && r.message ? { ok: false, message: r.message } : { ok: true });
    }
    if (r.note) toast(r.note, 'info');
    if (r.message) toast(r.message, 'error');
    if (!r.assetIds.length) return;
    // The new records reach this window with the next snapshot: the dialog lists the pictures once they have. Each is
    // waited for, since a file already in the library is listed before the new ones arrive.
    const ids = [...new Set(r.assetIds)];
    const arrived = await Promise.all(ids.map((id) => assetArrived(id, opening)));
    if (copying.current === watch) copying.current = null;
    const snap = getState().snapshot;
    if (!arrived.some(Boolean) || snap?.workspaceKey !== opening) return;
    const assets = snap.state.assets.assets;
    // Every picture that arrived, once each, in the order the files were dropped.
    const pictures = ids.flatMap((id) => (Object.hasOwn(assets, id) && assets[id].kind === 'image' ? [assets[id]] : []));
    if (!pictures.length) return;
    const now = shownRef.current;
    if (
      watch.interrupted ||
      !wanted() ||
      now.hidden ||
      now.dialog ||
      now.reviewing ||
      getState().modal ||
      getState().leaving ||
      root.current !== el ||
      !picturesOn()
    ) {
      toast(addedNote(pictures), 'info');
      return;
    }
    const still = anchorIn(el, at, index);
    const place = { at: still, index: blockIndex(el, still), before: !!still && before, caret: savedSelection(el) };
    // One picture is offered in the picture dialog; several are described together, then go in together (#3033).
    // The one picture that arrived of several dropped says, if it is not put in, that it stays in Assets.
    if (pictures.length === 1)
      setDialog({
        kind: 'image',
        fig: null,
        ...place,
        value: { assetId: pictures[0].id, alt: pictures[0].altSuggestion ?? '' },
        caption: '',
        ...(paths.length > 1 ? { dropped: [pictures[0].id] } : {})
      });
    else
      setDialog({
        kind: 'images',
        ...place,
        dropped: ids.filter((id) => pictures.some((a) => a.id === id)),
        pictures: pictures.map((a) => ({ assetId: a.id, name: a.name, alt: a.altSuggestion ?? '', caption: '' }))
      });
  };
  /** What a drop added to Assets, said when it goes no further. */
  const addedNote = (pictures: Array<{ name: string }>) =>
    pictures.length === 1 ? `“${pictures[0].name}” was added to Assets.` : `${pictures.length} pictures were added to Assets.`;
  /**
   * Several dropped pictures put in together (#3033): each described or decorative, consecutive figures at the block
   * they were dropped on, as one change of the text (one undo step). A picture taken out of the library meanwhile is
   * left out.
   */
  const applyImages = (d: Extract<Dialog, { kind: 'images' }>) => {
    const el = root.current;
    if (!el || !picturesOn()) return;
    const snap = getState().snapshot;
    const pictures = placeablePictures(d.pictures, snap?.state ?? state, snap?.missingAssets ?? []);
    // A picture no longer in the library, or missing its file, is left out by the author first, never silently.
    if (!pictures.length || pictures.length !== d.pictures.length) return;
    const unsaid = unsaidPictures(pictures);
    if (unsaid.length) return setDialog({ ...d, unsaid, tried: (d.tried ?? 0) + 1 });
    afterDialog(null, () => {
      // A picture taken away in the frame since Add is not put in: a figure of nothing would refuse the whole save.
      const fresh = getState().snapshot;
      const now = fresh?.state ?? state;
      const placed = placeablePictures(pictures, now, fresh?.missingAssets ?? []);
      if (placed.length !== pictures.length)
        toast(
          placed.length
            ? 'A picture was taken out of Assets meanwhile, so it was left out.'
            : 'The pictures were taken out of Assets meanwhile, so none were added.',
          'error'
        );
      let last: HTMLElement | null = null;
      for (const p of placed) {
        const data = {
          type: 'image' as const,
          assetId: p.assetId,
          alt: p.alt,
          ...(p.caption.trim() ? { caption: p.caption.trim() } : {}),
          ...(p.decorative ? { decorative: true as const } : {})
        };
        const fig = figureElement(data, now, devUrl);
        // The first by the block dropped on, each of the rest after the one before it.
        if (last) insertFigure(el, last, fig);
        else {
          const at = anchorIn(el, d.at, d.index);
          insertFigure(el, at, fig, !!at && !!d.before);
        }
        last = fig;
      }
      const next = last?.nextElementSibling as HTMLElement | null | undefined;
      if (next) placeCaret(el, { block: Array.prototype.indexOf.call(el.childNodes, next), offset: 0 });
    });
  };
  /** Dropped pictures not put in: the text stays as it was, and the pictures (those still there) in Assets, which a note says. */
  const cancelDropped = (d: NonNullable<Dialog>) => {
    cancelDialog(d);
    const dropped = d.kind === 'images' || d.kind === 'image' ? (d.dropped ?? []) : [];
    const assets = getState().snapshot?.state.assets.assets ?? {};
    const kept = dropped.filter((id) => Object.hasOwn(assets, id));
    if (kept.length)
      toast(
        kept.length === 1
          ? `“${assets[kept[0]].name}” was added to Assets, not to the text.`
          : `The ${kept.length} pictures were added to Assets, not to the text.`,
        'info'
      );
  };
  /**
   * Import from inside the picture dialog (#1375): through the file chooser (no paths) or files dropped on it, the
   * first picture that arrived chosen, ready for its description and caption. A description written for the picture
   * it replaces is not the new one's: the new picture's suggestion, else none. If the dialog was closed meanwhile,
   * the picture stays in Assets and a note says so.
   */
  const importIntoDialog = async (paths?: string[]) => {
    const opening = getState().snapshot?.workspaceKey;
    const session = dialogSession.current;
    const began = dialogRef.current;
    if (!opening || importing !== null || readOnlyRef.current || began?.kind !== 'image') return;
    setImporting(session);
    // The import still counts for the dialog it began in: closed, another one opened, or another picture chosen
    // (or described) meanwhile, it is not applied, and the picture waits in Assets with a note.
    const same = () =>
      mounted.current &&
      !getState().leaving &&
      !readOnlyRef.current &&
      session === dialogSession.current &&
      dialogRef.current?.kind === 'image' &&
      dialogRef.current.value === began.value;
    try {
      const plan = await reviewImport(paths, 'image', () => mounted.current && getState().snapshot?.workspaceKey === opening).catch(
        (e: Error) => (toast(`The image couldn’t be added: ${e.message}`, 'error'), null)
      );
      if (!plan || !mounted.current) return;
      // A collection that turned read-only while the files were read takes nothing in.
      if (readOnlyRef.current) return;
      let landed!: (o: ApplyOutcome) => void;
      trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
      setState({ pendingSave: getState().pendingSave + 1 });
      let r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = {
        ok: false,
        assetIds: [],
        message: 'The image couldn’t be added.'
      };
      try {
        r = await api.project
          .importAssets(plan.paths, 'image', plan.choices)
          .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The image couldn’t be added: ${e.message}` }));
      } finally {
        setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
        landed(!r.assetIds.length && r.message ? { ok: false, message: r.message } : { ok: true });
      }
      if (r.note) toast(r.note, 'info');
      if (r.message) toast(r.message, 'error');
      if (!r.assetIds.length) return;
      const arrived = await assetArrived(r.assetIds[r.assetIds.length - 1], opening);
      const snap = getState().snapshot;
      if (!arrived || snap?.workspaceKey !== opening) return;
      const assets = snap.state.assets.assets;
      const asset = r.assetIds.map((id) => (Object.hasOwn(assets, id) ? assets[id] : undefined)).find((a) => a?.kind === 'image');
      if (!asset) return;
      // The same file again changes nothing: its choice and description stand.
      if (asset.id === began.value.assetId && same()) return;
      if (!same()) {
        toast(`“${asset.name}” was added to Assets.`, 'info');
        return;
      }
      setDialog((d) =>
        d?.kind === 'image'
          ? {
              ...d,
              value: { assetId: asset.id, alt: asset.altSuggestion ?? '', ...(d.value.decorative ? { decorative: true } : {}) },
              altError: false
            }
          : d
      );
    } finally {
      if (mounted.current) setImporting(null);
    }
  };
  /**
   * The line where a picture dragged in from the desktop would go, and the block it goes by. Over a picture already in
   * the text too, which the browser would not take a file on by itself.
   */
  const dropPoint = (el: HTMLElement, y: number) => {
    const hit = blockAtPoint(el, y);
    const at = hit ?? (el.firstElementChild as HTMLElement | null);
    // Drawn over the text's own box (its parent holds the line while it shows: see PostsPanel.css).
    const box = el.getBoundingClientRect();
    const frame = el.parentElement!.getBoundingClientRect();
    let edge = box.top + 4;
    if (at) {
      const b = at.getBoundingClientRect();
      const next = at.nextElementSibling?.getBoundingClientRect();
      edge = !hit ? b.top - 6 : next ? (b.bottom + next.top) / 2 : b.bottom + 6;
    }
    return {
      at,
      before: !hit,
      line: { top: Math.round(edge - frame.top), left: Math.round(box.left - frame.left), width: Math.round(box.width) }
    };
  };
  const removeImage = (d: Extract<Dialog, { kind: 'image' }>) =>
    afterDialog(null, () => void (d.fig && root.current?.contains(d.fig) && d.fig.remove()));

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return;
    retypeKey(e.key);
    const mod = commandHeld(e);
    // A Mac's Control keys are the text's own (end of line, delete to it), left to the browser.
    if (!mod && (e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    // Undo and Redo are the project's: each saved change of the text is a step, kept with the project.
    if (mod && !e.altKey && (k === 'z' || k === 'y')) {
      e.preventDefault();
      e.stopPropagation();
      void history(k === 'y' || e.shiftKey ? 'redo' : 'undo', e.repeat);
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && k === 'b') return void (e.preventDefault(), command(boldCommand));
    if (mod && !e.shiftKey && !e.altKey && k === 'i') return void (e.preventDefault(), command(italicCommand));
    if (mod && !e.shiftKey && !e.altKey && k === 'k') return void (e.preventDefault(), e.stopPropagation(), openLink());
    if (mod && e.shiftKey && !e.altKey && k === 'c') return void (e.preventDefault(), codeCommand());
    // Paste and Match Style by its keys (Shift+Cmd+V, Ctrl+Shift+V off macOS); the Edit menu's Option+Shift+Cmd+V comes
    // here through the menu (lib/plain-paste.ts).
    if (mod && e.shiftKey && !e.altKey && k === 'v') return void (e.preventDefault(), e.stopPropagation(), pastePlain());
    const el = root.current;
    // Alt+F10 moves to the formatting toolbar with the caret left where it is: from a table's cell, where Tab moves between
    // cells, it is how the keyboard reaches the Table menu for that cell (#5836).
    if (el && e.altKey && !mod && !e.shiftKey && e.key === 'F10') {
      const stop = [...(pageRef.current?.querySelectorAll<HTMLElement>('.post-tools button[tabindex="0"]') ?? [])].find(
        (b) => b.offsetParent
      );
      if (stop) return void (e.preventDefault(), stop.focus());
    }
    if (!el || mod || e.altKey) return;
    // Enter in a block of code is a new line (or, on its empty last line, a paragraph after it); in a paragraph of only
    // "```" or "---", it makes a block of code or a rule; at the end of a heading, it starts a plain paragraph; on a
    // quote's empty last line, it ends the quote with a plain paragraph.
    if (e.key === 'Enter' && !e.shiftKey) {
      const run = codeEnter(el) ?? enterShortcut(el) ?? headingEnter(el) ?? quoteEnter(el);
      if (run) return void (e.preventDefault(), command(() => void run()));
    }
    // Tab moves between a table's cells and puts a list item inside the one before it; Shift+Tab takes it out again.
    // Anywhere else, or when there is nowhere to go, Tab moves on as it always does.
    const where = blockAtCaret(el)?.tagName;
    if (e.key === 'Tab' && (where === 'TABLE' || where === 'UL' || where === 'OL')) {
      let done = false;
      command(
        () => void (done = e.shiftKey ? tableTab(el, true) || outdentItem(el) : tableTab(el, false) || indentItem(el)),
        // Tab in a table's last cell adds a row: the only change it makes there.
        where === 'TABLE' && !e.shiftKey ? 'Add table row' : undefined
      );
      if (done) e.preventDefault();
    }
  };

  /**
   * Everything typed in the post saved: its text, and the field being typed in (its title, excerpt…), which commits as
   * it loses focus. False, said beside the field or above the text, when any of it could not be.
   */
  const saveAll = async (): Promise<boolean> => {
    // Text being typed on the page in Live is handed back first, to be saved with the rest.
    if (!(await handBackLive())) return false;
    // A synced entry holds nothing typed here: a saved value its controls mark (a link to a section gone) is not unsaved.
    if (isReadOnlyCollection(getState().snapshot?.state.collections[post.collectionId] ?? collection)) return draft.flush();
    // Nor does one the host published while a guest wrote it (#4323), whose fields no longer take anything: text one of
    // them holds goes with it, offered to copy as it goes, rather than keep the guest on this post for good. The text's
    // own is the band's to copy or let go.
    if (guestReadsPost(getState(), post)) return draft.flush();
    // The button pressed takes focus from the field being typed in, which commits it just before this runs: a refusal
    // from that moment on (an address another page has, an empty title) stops what the button does.
    const since = performance.now() - REFUSAL_WINDOW_MS;
    const at = document.activeElement;
    // A field of its details in the Inspector (#5309) the same.
    if (at instanceof HTMLElement && ((at.closest('.post-page') && !at.closest('.post-body')) || (metaRef.current?.contains(at) ?? false)))
      at.blur();
    // Or this post's search settings being typed in the SEO view, should anything save it from there.
    else if (at instanceof HTMLElement && at.closest(inView)) at.blur();
    const saved = await draft.flush();
    await Promise.allSettled([...fieldCommits.current]);
    await appliesLanded();
    // Or text kept for being too long, here or in the SEO view, or a name typed in the byline and not chosen (#5747).
    return saved && fieldRefusedAt.current < since && !unsavedMark() && !heldInView() && !bylineTyped();
  };
  saveAllRef.current = saveAll;
  /**
   * Whether the SEO view holds text typed for this post that it could not save (too long, an address that is not one):
   * still the post's, so Publish and Save draft wait for it as for the writer's own.
   */
  /**
   * Whether a field of the post marks text it holds and could not save. A link's section picker marks the saved
   * destination instead (a section gone), which nothing typed here would change, so it is not counted.
   */
  const unsavedMark = () =>
    [
      ...document.querySelectorAll('.post-page [aria-invalid="true"]'),
      ...(metaRef.current?.querySelectorAll('[aria-invalid="true"]') ?? [])
    ].some((el) => !el.closest(SAVED_DESTINATION));
  /** Whether the byline holds a name typed and not chosen: no credit yet, even while focus is back in it. */
  const bylineTyped = () =>
    [
      ...document.querySelectorAll<HTMLInputElement>('.post-page .post-byline [role="combobox"]'),
      ...(metaRef.current?.querySelectorAll<HTMLInputElement>('.post-byline [role="combobox"]') ?? [])
    ].some((el) => !el.disabled && !!el.value.trim());
  // Not the view's Address, which slugHeld asks after: the writer could show no note for it.
  const heldInView = () => !!document.querySelector(`${inView} [aria-invalid="true"]:not(#seo-view-address)`);
  /**
   * The view's slug field is not the writer's own, so what it keeps is asked after even once the view shows something
   * else. Only Publish and Save draft wait for it: going to something else leaves the text where it is.
   */
  const slugHeld = () => {
    const now = getState().snapshot;
    const saved = now ? postAt(now.state, post) : undefined;
    return !!saved && seoSlugUnsaved(now?.workspaceKey, post, saved.slug);
  };
  /** Say that part of the post is not saved, and where to see why: beside it here, or in the SEO view. */
  const notSaved = (what: string) => {
    const inView = (heldInView() || slugHeld()) && !unsavedMark();
    toast(
      `${what} ${inView ? 'See its search settings in the SEO view.' : 'See the note beside it.'}`,
      'error',
      inView
        ? {
            label: 'Open SEO view',
            opening: getState().snapshot?.workspaceKey,
            run: () => void openSeoView({ kind: 'entry', collectionId: post.collectionId, entryId: post.entryId })
          }
        : undefined
    );
  };
  const publish = async (draftOn: boolean) => {
    const noun = entryNounLower(collection);
    // Pressed as Schedule (#5504), or saved with a time still ahead (its field landing with the click) and reviewed so:
    // nothing is published now, even once that time has come meanwhile.
    let scheduling = !draftOn && waitsForTime;
    // The project it is published in: a reply landing once another is open says nothing there, nor offers its site.
    const opening = getState().snapshot?.workspaceKey;
    // The site the bar said its action would publish too, as it was clicked (#3069): only that one is published after it.
    const clicked = getState();
    // Moved back to drafts before it ever went out: the website has nothing of it to take down, so nothing is published.
    const queuedOnly = draftOn && standing === 'queued';
    // Only ever exported from this computer (#5709): there is no website to take it off.
    const exportedOnly = draftOn && (standing === 'exported' || standing === 'export-changed');
    const bound =
      queuedOnly || (clicked.hostingRun?.busy && clicked.hostingRun.opening === clicked.snapshot?.workspaceKey)
        ? null
        : liveBinding(clicked);
    // Pressed from the bar's own button, which goes once the post is added: focus stays in the bar, on its … button,
    // never on the site's Publish, where a second Enter would publish everything.
    const fromButton = !draftOn && (document.activeElement as HTMLElement | null)?.dataset?.testid === 'post-publish';
    if (!(await saveAll()) || slugHeld())
      return notSaved(
        draftOn
          ? `Part of the ${noun} is not saved yet, so it stays as it is.`
          : `Part of the ${noun} is not saved yet, so it was not added to the next publish.`
      );
    // Another project open now: nothing of this one is changed, nor anything of that one.
    if (getState().snapshot?.workspaceKey !== opening) return;
    // Publishing is written at the revision whose date was checked: a date changed since (here, in another window, or
    // in the file itself) refuses it, so a post never goes on the website on a date it was not checked at (#1115).
    let revision: number | undefined;
    if (!draftOn) {
      // What the post is missing (pictures with no description, no excerpt…) and a date after today, which goes on the
      // website at the next site publish all the same, are asked about once, before it is published (#1115, #3032), as saved
      // (the field being typed in committed during saveAll). Nothing to say publishes at once.
      const now = getState().snapshot;
      const saved = now ? postAt(now.state, post) : undefined;
      const from = now && Object.hasOwn(now.state.collections, post.collectionId) ? now.state.collections[post.collectionId] : undefined;
      if (!now || !saved || !from || saved.draft === false) return;
      revision = now.revision;
      if (isScheduledEntry({ draft: false, publishAt: saved.publishAt })) scheduling = true;
      const question = publishReview(
        now.state,
        from,
        saved,
        entryNounLower(from),
        now.state.site.language,
        todayDate(),
        boundSite(getState()),
        !!bound
      );
      if (question) {
        const choice = futurePublishChoice(await confirmDialog(question));
        if (choice === 'stay') return;
        // Only the post asked about, as it was reviewed: the project and the post unchanged meanwhile. Publishing is
        // written at the revision reviewed, so a change landing after this check refuses it too (#3032).
        const after = getState().snapshot;
        const fresh = after ? postAt(after.state, post) : undefined;
        // Another project open now: nothing of this one is published, and there is nothing of it to say there.
        if (!after || after.workspaceKey !== now.workspaceKey) return;
        if (choice === 'keep-draft') {
          if (fresh && fresh.draft !== false) toast(`Kept as a draft.`, 'success');
          return;
        }
        if (!fresh) return toast(`The ${noun} was deleted meanwhile, so it was not added to the next publish.`, 'error');
        if (fresh.draft === false) return toast(`The ${noun} was taken out of drafts meanwhile.`, 'info');
        if (fresh.publishedAt !== saved.publishedAt)
          return toast(`The ${noun}’s date changed meanwhile, so it stays a draft. Add it again to check the new date.`, 'error');
        if (after.revision !== now.revision)
          return toast(`The project changed meanwhile, so the ${noun} stays a draft. Add it again to check it as it is now.`, 'error');
      }
    }
    // Moved to drafts with the live setting on publishes the whole site, not just the post, so it is asked first.
    if (draftOn && bound) {
      const site = getState().snapshot?.publishStatus?.hostTarget?.site || 'the live site';
      const ok = await confirmDialog({
        title: `Move this ${noun} to drafts and publish the site?`,
        body: `It comes off ${site} now. Publishing the site sends every other saved change too.`,
        confirmLabel: 'Move and publish',
        cancelLabel: 'Cancel',
        tone: 'neutral',
        icon: 'publish-site'
      });
      if (ok !== true || getState().snapshot?.workspaceKey !== opening) return;
    }
    // Taken out of drafts for a time still ahead (#5504), it is scheduled: nothing goes on the website now, so the live
    // setting publishes nothing for it either.
    const atNow = getState().snapshot;
    const savedNow = atNow ? postAt(atNow.state, post) : undefined;
    const waits = scheduling || (!draftOn && !!savedNow && isScheduledEntry({ draft: false, publishAt: savedNow.publishAt }));
    // Tracked so Save and leaving wait for it, but not counted as a field's refusal: a stale revision says so itself.
    const op = { type: 'entry.update', collectionId: post.collectionId, entryId: post.entryId, draft: draftOn } as never;
    const r = await track(
      commitOps(
        [op],
        draftOn ? `Move ${noun} to drafts` : waits ? `Schedule ${noun}` : bound ? `Publish ${noun}` : `Add ${noun} to next publish`,
        undefined,
        revision
      )
    );
    if (!r) return;
    if (fromButton)
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (!at || at === document.body) document.querySelector<HTMLElement>('.post-bar .post-bar-more')?.focus();
      });
    // The project's setting on (#3069): the site is published at once, its progress, any blocker and the result in the
    // toolbar's popover as for Publish changes. The entry's change is saved whatever that publish comes to.
    if (waits && opening && r.workspaceKey === opening) {
      const when = formatScheduledTime(savedNow?.publishAt, getState().snapshot?.state.site.language);
      return sayWebsiteChange(
        `Scheduled for ${when}: the website leaves it out until then, and the first publish after that includes it.`,
        opening
      );
    }
    if (bound && opening && r.workspaceKey === opening) {
      const site = getState().snapshot?.publishStatus?.hostTarget?.site || 'the live site';
      const went = await updateLiveAfterPublish(opening, bound, r.revision, clicked.snapshot?.designPuts);
      if (went === 'started')
        return toast(
          draftOn ? `Moved to drafts: publishing the site to ${site}.` : `Publishing the site to ${site}, with this ${noun}.`,
          'success'
        );
      if (went === 'review')
        return toast(
          `${draftOn ? 'Moved to drafts' : 'Taken out of drafts'}. The site isn’t published to ${site} yet: see what the Publish dialog asks first.`,
          'info'
        );
      if (went === 'busy')
        return toast(
          `${draftOn ? 'Moved to drafts' : 'Taken out of drafts'}. A publish to ${site} is already under way without this change: publish again once it finishes.`,
          'info'
        );
    }
    // A record without a page of its own is on the website wherever a list of its collection shows it. With a host the
    // project publishes to in one click, it gets there once the live site is updated, which the notice offers (#3068).
    if (!opening || getState().snapshot?.workspaceKey !== opening) return;
    if (queuedOnly) return toast(`Moved to drafts: it is no longer in the next publish.`, 'success');
    if (exportedOnly) return toast(`Moved to drafts: the next export leaves it out. Files already exported still have it.`, 'success');
    const when = websiteUpdate(boundSite(getState()));
    const where = hasDetailPages(collection.settings)
      ? `It ${when.lands}, with every other saved change.`
      : `Lists of ${entriesInSentence(collection)} show it ${when.from}, with every other saved change.`;
    sayWebsiteChange(
      draftOn
        ? `Moved to drafts: it comes off the website ${when.at}, with every other saved change.`
        : `Added to the next publish. ${where}`,
      opening
    );
  };
  const saveDraft = async () => {
    if ((await saveAll()) && !slugHeld()) toast(entry.draft === false ? 'Saved.' : 'Saved as a draft.', 'success');
    else notSaved(`Part of the ${entryNounLower(collection)} is not saved yet.`);
  };
  const preview = async () => {
    const key = getState().snapshot?.workspaceKey;
    const from = document.activeElement;
    const away = putAway.current;
    const claim = claimWriterPane();
    // The preview shows what is saved: text that could not be saved stays in view with its note. A guest's published
    // post saves nothing, so it previews as it is, for a note on it (#4323), whatever was typed before it was published.
    if (!guestReadsPost(getState(), post) && !(await saveAll()))
      return notSaved(`Part of the ${entryNounLower(collection)} is not saved yet, so the preview would not show it.`);
    // Another post (or project) opened while this one saved: the preview was this post's, so it does not start (#578).
    // Nor once the writer was put away meanwhile (another panel, the SEO view), even if it is back: the author went
    // elsewhere (#700).
    const now = getState();
    if (
      now.snapshot?.workspaceKey !== key ||
      now.post?.collectionId !== post.collectionId ||
      now.post?.entryId !== post.entryId ||
      putAway.current !== away ||
      // Add a collection asked for since: the later click wins.
      !ownsWriterPane(claim) ||
      now.workspace !== 'posts' ||
      now.postView !== 'write'
    )
      return;
    setState({ postView: 'preview' });
    setMode('preview');
    // Once the canvas shows again; a preview still starting opens the post once it is ready.
    requestAnimationFrame(() => {
      // The writer (and the button pressed) is hidden now: focus goes to the sidebar's way back to it, or the Previewing
      // bar's while Preview has the sidebar put away (#4051).
      const now = document.activeElement;
      if (!now || now === document.body || now === from || now.closest('[hidden]'))
        [...document.querySelectorAll<HTMLElement>('.posts-panel .posts-previewing .btn, .preview-pill > button:last-child')]
          .find((b) => b.offsetParent !== null)
          ?.focus();
      // The preview ended before it began (a page chosen): the canvas stays on the page the editor names (#578).
      if (getState().postView !== 'preview' || getState().post?.entryId !== post.entryId) return;
      const c = getState().snapshot?.state.collections[post.collectionId];
      const e = c && Object.hasOwn(c.entries, post.entryId) ? c.entries[post.entryId] : undefined;
      const route = c && e ? entryRoute(c, e) : undefined;
      if (route !== undefined && !visitAddress(route))
        toast(`The preview is starting: the ${entryNounLower(c)} opens in it once it is ready.`, 'info');
    });
  };

  /** The author keeps their text over the one saved elsewhere: the next save replaces it, checked from here on. */
  const keepMine = () => {
    const e = getState().snapshot && postAt(getState().snapshot!.state, post);
    if (e) agreed.current = e.body;
    void draft.retry();
  };
  /** The author takes the text saved elsewhere: the writer shows it, and what they typed goes. */
  const showSaved = () => {
    const el = root.current;
    const now = getState().snapshot;
    const e = now && postAt(now.state, post);
    if (!el || !e || !now) return;
    // Text the writer cannot show is never put in its place: the author keeps theirs.
    const problem = articleProblem(e.body);
    if (problem) return toast(problem, 'error');
    endShown();
    renderArticle(el, e.body, now.state, devUrl);
    agreed.current = e.body;
    draft.reset();
  };
  /** The post is gone and the author lets its unsaved text go too: asked first, since nothing could bring it back. */
  const discard = async () => {
    const ok = await confirmDialog({
      title: 'Discard your text?',
      body: `This ${entryNounLower(collection)} is no longer in the project, so what you typed is the only copy. Copy it first if you want to keep it.`,
      confirmLabel: 'Discard text',
      stayLabel: 'Keep my text',
      danger: true,
      icon: 'discard'
    });
    if (ok) draft.reset();
  };
  /**
   * The post was published while a guest wrote it (#4323), so only the host can change it: the guest lets its text go,
   * asked first, and the writer shows the published text.
   */
  const letGo = async () => {
    const ok = await confirmDialog({
      title: 'Discard your text?',
      body: `This ${entryNounLower(collection)} ${hostOwnsWhy(standing)}, so only the host can change it, and what you typed is the only copy. Copy it first if you want to keep it.`,
      confirmLabel: 'Discard text',
      stayLabel: 'Keep my text',
      danger: true,
      icon: 'discard'
    });
    if (ok) showSaved();
  };
  /**
   * Text that can't be saved here (the post gone, or published while a guest wrote it): copied, said either way, so a
   * copy that failed is never taken for one made.
   */
  const copyText = () =>
    void (
      navigator.clipboard?.writeText(
        `${pageRef.current?.querySelector<HTMLTextAreaElement>('.post-title-input')?.value ?? entry.title}\n\n${root.current?.innerText ?? ''}`
      ) ?? Promise.reject(new Error('no clipboard'))
    ).then(
      () => toast('Copied your text. Paste it somewhere to keep it.', 'success'),
      () => toast('Your text could not be copied. Select it and copy it yourself.', 'error')
    );
  /** The field holding text it could not save, in view and focused, its section opened first (the Inspector shown first). */
  const showHeld = () => {
    const held = (root: HTMLElement | null) =>
      [...(root?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [])].find((x) => !x.closest(SAVED_DESTINATION));
    const inPage = held(pageRef.current);
    if (!inPage) return void showInInspector(held, revealHeld);
    revealHeld(inPage);
  };
  const revealHeld = (el: HTMLElement, still: () => boolean = () => true) => {
    if (!still()) return;
    const body = el.closest<HTMLElement>('.section-body[hidden]');
    if (body?.id) document.querySelector<HTMLButtonElement>(`.section-head[aria-controls="${CSS.escape(body.id)}"]`)?.click();
    requestAnimationFrame(() => {
      if (!still()) return;
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
    });
  };

  const route = entryRoute(collection, entry) ?? '';
  const filedUnder = collection ? entryTermLabels(collection, entry, 'categories') : [];
  const published = entry.draft === false;
  // What the collection is (#675): records get a form of their fields, articles the writer with their fields beside it;
  // a collection without entry pages has no address, preview or search settings; a synced one is only read here.
  const structured = collectionKind(collection.settings) === 'structured';
  const paged = hasDetailPages(collection.settings);
  // A record without a featured image is pictured on its cards by its first filled picture field (#4124): said where
  // the featured image is chosen, naming the field that stands in now.
  const pictureFields = structured
    ? Object.entries(collection.settings.fields ?? {}).filter(([, f]) => f && typeof f === 'object' && f.type === 'image')
    : [];
  const standIn = pictureFields.length ? cardPicture(state, collection, entry).field : undefined;
  const standInLabel = standIn ? collection.settings.fields?.[standIn]?.label?.trim() || standIn : '';
  const pictureFallback = !pictureFields.length
    ? ''
    : standInLabel
      ? ` With no featured image, its ${standInLabel} stands in on index pages and in lists that show the card picture.`
      : ' With no featured image, the first Image field filled in stands in on index pages and in lists that show the card picture.';
  const synced = isReadOnlyCollection(collection);
  const guest = role !== null;
  // What visitors read is the host's to change (#4323): published, a writing guest's entry is only read here, however
  // it got there (opened published, or published by the host while it was being written). A viewer writes nothing.
  const hostsOwn = (role === 'collaborator' || role === 'copy-editor') && published;
  // A project open to read only (not a copy editor's) takes nothing either: its text, title, fields, formatting and
  // publishing are only read, so nothing is written that its save would refuse. Text already written stays on screen.
  const readOnly = synced || guestHolds || hostsOwn || projectLocked;
  readOnlyRef.current = readOnly;
  const copyOnly = role === 'copy-editor';
  // Deleted, its unsaved text kept to copy.
  const gone = status.problem?.kind === 'gone';
  // Where this post stands against the website visitors get (#3261 follow-up): a draft, waiting for the next site
  // publish, going out in one, or live as it is, read from what the host was last sent, entry by entry.
  const publishStatus = useStore((s) => s.snapshot?.publishStatus);
  const unexported = useStore((s) => postsExport(s.snapshot));
  // A publish under way carries the post as it was when it started: edited since (added, changed, moved to drafts), it
  // waits for the next one, and says so rather than Publishing….
  const carried = useStore((s) => carriedByRun(s, post.collectionId, post.entryId, entry));
  // Out of drafts but scheduled for later (#5504): left out of the website until its time, and said so. Drawn again
  // once that time comes, a draft's too, whose action then publishes rather than schedules.
  useTickAt(instantMs(entry.publishAt));
  const scheduled = isScheduledEntry(entry);
  // A draft whose time is still ahead: taking it out of drafts schedules it.
  const waitsForTime = entry.draft !== false && isScheduledEntry({ draft: false, publishAt: entry.publishAt });
  const scheduledFor = formatScheduledTime(entry.publishAt, state.site.language);
  const standing = postLive(entry.id, entry.draft !== false, publishStatus, unexported, carried, scheduled);
  // Said to a screen reader when it changes for the post open (not when another is opened): added, going out, live.
  const [liveSaid, setLiveSaid] = useState('');
  const liveWas = useRef<{ id: string; at: PostLive } | null>(null);
  const nounWord = entryNounLower(collection);
  useEffect(() => {
    const was = liveWas.current;
    liveWas.current = { id: entry.id, at: standing };
    // Said once when it changes; kept (not cleared) while nothing about the post's standing does.
    if (was && was.id !== entry.id) setLiveSaid('');
    else if (was && was.at !== standing)
      setLiveSaid(`${POST_LIVE_WORDS[standing]}. ${postLiveDetail(standing, nounWord, site, !!liveSite, scheduledFor)}`);
  }, [entry.id, standing, nounWord, site, liveSite, scheduledFor]);
  // The bar's own filled action, to take before the site's (Add to next publish on a draft, reviewing text saved
  // elsewhere, or copying the text of a post deleted meanwhile): the toolbar's Publish shows outlined meanwhile, so one
  // action is filled at a time. A draft the live site still shows was just moved there: publishing the site is the next
  // step, not adding it again, so the toolbar keeps its fill; so does a publish under way, as its progress.
  const postPrimary =
    !gone &&
    entry.draft !== false &&
    standing !== 'still-live' &&
    standing !== 'removing' &&
    !readOnly &&
    !guest &&
    status.problem?.kind !== 'changed';
  const writerPrimary = !hidden && (gone || status.problem?.kind === 'changed' || postPrimary);
  // A new entry's form on screen has the one filled action, Create draft: the bar's own show outlined until it goes.
  const naming = useNewEntryFormShown();
  useEffect(() => {
    if (getState().writerPrimary !== writerPrimary) setState({ writerPrimary });
  }, [writerPrimary]);
  useEffect(() => () => void (getState().writerPrimary && setState({ writerPrimary: false })), []);
  // The fieldsets stop the buttons; the lock also stops the picker the thumbnail opens.
  const pictureLocked = copyOnly || readOnly || gone;
  const noun = entryNoun(collection);
  const nounLower = entryNounLower(collection);
  // What its entries are called together ("lists of posts" for a Blog, "case studies"), an acronym ("FAQs") kept as it is.
  const pluralLower = entriesInSentence(collection);
  // Names the form's groups and what describes their fields.
  const groupId = useId();

  // Live writing (#5505): offered while the post has a page of its own made from a layout that shows a field Live writes.
  const liveOff = liveUnavailable(collection, entry);
  const liveRoute = entryRoute(collection, entry);
  // Out of Live, the field last pressed there is no longer said.
  useEffect(() => {
    if (surface !== 'live') setLiveDetail(null);
  }, [surface]);
  // The collection no longer gives the post such a page: Write again, with whatever the page last handed back.
  useEffect(() => {
    if (liveOff && surface === 'live') setSurface('write');
  }, [!!liveOff]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Why nothing of the post can be changed here now, in its own words, or null. */
  const liveLocked = (): string | null => {
    if (gone) return `This ${nounLower} is no longer in the project.`;
    if (synced) return `This ${nounLower} is synced from an external source, so it is changed there.`;
    if (hostsOwn) return `This ${nounLower} ${hostOwnsWhy(standing)}, so only the host can change it.`;
    if (readOnly || projectLocked) return getState().snapshot?.readOnly?.reason ?? `This ${nounLower} can’t be changed now.`;
    return null;
  };
  /** Why a field cannot be written on the page, though the post can be changed: it is written in Write instead. */
  const liveFieldProblem = (field: LiveField): string | null => {
    if (field === 'body') {
      if (!bodyOn) return `This collection’s ${entriesInSentence(collection)} have no text of their own`;
      if (unreadable) return unreadable;
      if (status.problem) return `The ${nounLower}’s text has something to settle first, shown in Write`;
      const why = liveBodyProblem(agreed.current);
      if (why) return `The ${nounLower}’s text can’t be written on the page because ${why}`;
    }
    if (field === 'excerpt') {
      const why = liveExcerptProblem(entry.excerpt);
      if (why) return `The excerpt can’t be written on the page because ${why}`;
    }
    return null;
  };
  const liveWriting: LiveWriting = {
    started: (field) => {
      liveLast.current = field;
      setLiveTyping(field);
    },
    pressed: () => {
      livePressed.current++;
      setLiveDetail(null);
    },
    leftByKey: () =>
      requestAnimationFrame(() => {
        const strip = liveNoteBox.current;
        const to =
          strip?.querySelector<HTMLElement>(`[data-live-field="${liveLast.current}"]`) ??
          strip?.querySelector<HTMLElement>('[data-live-field]') ??
          document.querySelector<HTMLElement>('.post-bar-modes [role="radio"][aria-checked="true"]');
        to?.focus();
      }),
    refuse: (field) => liveLocked() ?? liveFieldProblem(field),
    refused: (field, reason) =>
      toast(
        `${reason.replace(/[.]$/, '')}.`,
        'info',
        // Written in Write instead, where it can be: not while nothing of the post can be changed, nor text it has none of.
        liveLocked() || (field === 'body' && !bodyOn)
          ? undefined
          : { label: `Write the ${LIVE_FIELD_NAMES[field]}`, run: () => void chooseSurface('write') }
      ),
    // The text's last change is still on its way: an edit begun now would be checked against text it replaces.
    busy: (field) => field === 'body' && draft.dirty && !liveHolding.current,
    typing: (field, value) => {
      setLiveTyping(field);
      const el = root.current;
      if (field !== 'body' || !el) return;
      if (!liveHolding.current) {
        // One undo step of its own, as coming back to the text in Write starts one.
        draft.newStep();
        draft.compositionStart();
        liveHolding.current = true;
      }
      // Words alone (too long to copy whole) or typed back to as it was: the article keeps what it had last.
      if (value === null) return;
      endShown();
      renderArticle(el, value as RichText, getState().snapshot?.state ?? state, devUrl);
      draft.input();
    },
    commit: (field, value, before, start, base, control) => {
      setLiveTyping(null);
      if (field === 'title' || field === 'excerpt') {
        const v = (value as string).trim();
        const now = field === 'title' ? entry.title : (entry.excerpt ?? '');
        // Not saved: the page puts the saved text back, and what was typed there is offered to copy.
        const keptBack = (text: string) =>
          void toast(text, 'error', copyTextAction(v, field === 'title' ? `Rename ${nounLower}` : `Change ${nounLower} excerpt`), true);
        // Changed somewhere else (Details, a collaborator, the AI) while it was typed on the page: that change is kept.
        if (start !== null && now.trim() !== start.trim()) {
          keptBack(`The ${LIVE_FIELD_NAMES[field]} was changed somewhere else while you typed it on the page, so that change is kept.`);
          return false;
        }
        if (v === now.trim()) return false;
        if (field === 'title') {
          if (!v) {
            toast(`Every ${nounLower} needs a title, so the saved one is kept.`, 'error');
            return false;
          }
          if (v.length > MAX_POST_TITLE) {
            keptBack(`A title can be up to ${MAX_POST_TITLE} characters, so the saved one is kept.`);
            return false;
          }
          // Checked against the project as the edit began, as a title typed in Write is: a change made since is asked about.
          return commitDraft(base, () => update({ title: v }, `Rename ${nounLower}`), v, { control }).then((r) => !!r);
        }
        if (v.length > MAX_EXCERPT) {
          keptBack(`An excerpt can be up to ${MAX_EXCERPT} characters, so the saved one is kept.`);
          return false;
        }
        return commitDraft(base, () => update({ excerpt: v || null }, `Change ${nounLower} excerpt`), v, { control }).then((r) => !!r);
      }
      const el = root.current;
      const held = liveHolding.current;
      if (!el || (!held && sameRichText(value as RichText, before))) {
        if (held) liveWriting.ended('body');
        return false;
      }
      endShown();
      renderArticle(el, value as RichText, getState().snapshot?.state ?? state, devUrl);
      // Checked against the text the edit began on: text saved somewhere else meanwhile is asked about, never written over.
      agreed.current = before;
      if (!held) draft.newStep();
      draft.input();
      releaseLive();
      void draft.flush();
      return true;
    },
    ended: (field, reason, before) => {
      setLiveTyping(null);
      if (field !== 'body' || !liveHolding.current) return;
      const el = root.current;
      if (reason) {
        // Checked against the text the edit began on, as a commit is: text saved somewhere else since is asked about.
        if (before) agreed.current = before;
        // The page put back its text (too much to hand back) or loaded anew, but the article still holds what was typed
        // up to its last report: kept, and saved as text typed in Write is. Too long for the page, it is written on in Write.
        releaseLive();
        void draft.flush();
        if (reason === 'too-large') setSurface('write');
        return;
      }
      // Nothing to save (Escape, or typed back to as it was): the article shows the saved text again, as the page does.
      endShown();
      if (el) renderArticle(el, agreed.current, getState().snapshot?.state ?? state, devUrl);
      releaseLive();
      draft.reset();
    },
    picture: () => {
      const locked = liveLocked() ?? (pictureLocked ? `The featured image is the host’s to change.` : null);
      if (locked) return void toast(locked, 'info');
      showInInspector((meta) => meta.querySelector<HTMLElement>('[data-entry-field="featuredImage"] button:not([disabled])'), revealHeld);
    },
    detail: (name) => showDetailField(name)
  };
  /**
   * One of the entry's other fields, pressed where the page shows it (#6932): brought forward where it is written, its
   * group opened, in view and its control focused, and named in the strip. An article's are in its details in the
   * Inspector, beside the page; a record's are its own form, in Write, so Live's page is handed back first, as for a
   * match shown in Write. A field this person can't change (a synced entry, a copy editor's locked field) is shown and
   * not focused.
   */
  const showDetailField = (name: string) => {
    const pressed = ++livePressed.current;
    const still = () => pressed === livePressed.current;
    const schema = Object.hasOwn(collection.settings.fields ?? {}, name) ? collection.settings.fields[name] : undefined;
    if (!schema) return;
    const find = (box: HTMLElement | null | undefined): HTMLElement | null => {
      const wrap = box?.querySelector<HTMLElement>(`[data-entry-value="${CSS.escape(name)}"]`);
      if (!wrap) return null;
      // Its own control: a picture's Choose or Change, else the words, number, choice or date typed in (past a rich
      // text's formatting), else a reference's picker. None enabled: its place, brought into view.
      const control =
        schema.type === 'image'
          ? 'button[aria-haspopup="dialog"]:enabled'
          : TYPED_VALUES.has(schema.type)
            ? 'textarea:enabled, input:enabled, select:enabled'
            : 'select:enabled, input:enabled, textarea:enabled, button:enabled';
      return wrap.querySelector<HTMLElement>(control) ?? wrap;
    };
    const reveal = (el: HTMLElement) => revealHeld(el, still);
    if (structured) {
      setLiveDetail(null);
      void chooseSurface('write', still).then((shown) => {
        // Still in Live (the page has not handed back what was typed there): nothing is shown later.
        if (!shown) return;
        let frames = 0;
        const step = () => {
          if (!mounted.current || !still()) return;
          const page = pageRef.current;
          const el = page && page.getClientRects().length > 0 ? find(page) : null;
          if (el) return reveal(el);
          if (++frames < 30) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      return;
    }
    setLiveDetail(name);
    showInInspector(find, reveal);
  };
  /**
   * Write or Live. Into Live, the text typed in Write is saved first (the page shows what is saved), or stays in Write
   * with its note; out of it, the text typed on the page is handed back first. Nothing typed is left behind either way.
   * `still`: whether a switch to Write is still wanted once the page has handed back (a press on the page that asked for
   * it, not followed by another). True once the chosen one shows.
   */
  const chooseSurface = async (to: 'write' | 'live', still: () => boolean = () => true): Promise<boolean> => {
    if (to === surface) return true;
    if (to === 'write') {
      if (!(await handBackLive())) {
        toast('The page hasn’t handed back what you typed there yet. Try again in a moment.', 'error');
        return false;
      }
      // Asked for by a press on the page that another has followed while the page handed back: Live stays.
      if (!still()) return false;
      releaseLive();
      setSurface('write');
      return true;
    }
    if (liveOff) return (toast(liveOff, 'info'), false);
    if (draft.isComposing) return false;
    if (!(await saveAll())) return (notSaved(`Part of the ${nounLower} is not saved yet, so its page would not show it.`), false);
    setSurface('live');
    return true;
  };
  // The fields the layout leaves off the page while they are empty, and where each is written instead.
  const liveMissing = surface === 'live' ? liveHiddenFields(collection, entry) : [];
  const detailsMissing = liveMissing.filter((f) => f === 'excerpt' || f === 'featuredImage');
  /**
   * Show Details on the live note: the dock shown on the Inspector, the group holding the first missing field opened, and
   * that field in view and focused (the excerpt's text box, else the featured image's button).
   */
  const showMissingDetails = () =>
    showInInspector((meta) => {
      // The control to focus, else (a field locked or read-only) its place, so its group still opens and is brought into view.
      for (const f of detailsMissing) {
        const field = `[data-entry-field="${f}"]`;
        const control = meta.querySelector<HTMLElement>(
          f === 'excerpt' ? `${field} textarea:enabled, ${field} input:enabled` : `${field} button:enabled`
        );
        if (control) return control;
      }
      return detailsMissing.map((f) => meta.querySelector<HTMLElement>(`[data-entry-field="${f}"]`)).find((el) => !!el) ?? null;
    }, revealHeld);
  // What Live writes on this post's page: the fields its layout shows, named as the strip under the bar names them.
  const liveShown = surface === 'live' ? new Set(liveFieldNodes(collection).values()) : new Set<LiveField>();
  const liveFields = (['title', 'excerpt', 'body'] as const).filter((f) => liveShown.has(f) && !liveMissing.includes(f));
  const liveLockedNow = surface === 'live' ? liveLocked() : null;
  // What the page leaves off while it is empty and this person can add: a picture locked to them is not asked for.
  const detailsAsk = detailsMissing.filter((f) => f !== 'featuredImage' || !pictureLocked);
  // Shown, but written in Write instead (text the page would not hand back whole): said, not offered.
  const liveProblems = liveLockedNow ? [] : liveFields.map((f) => liveFieldProblem(f)).filter((why): why is string => !!why);
  const liveOpen = liveLockedNow ? [] : liveFields.filter((f) => !liveFieldProblem(f));
  // The entry's other field last pressed on the page, named as its details name it: while it is still one of its own.
  const liveDetailLabel =
    surface === 'live' && liveDetail !== null && !structured && Object.hasOwn(collection.settings.fields ?? {}, liveDetail)
      ? collection.settings.fields[liveDetail].label
      : null;
  const liveKeep = (field: LiveField) =>
    `Click away or press ${field === 'body' ? shortcutLabel('⌘Enter', api.platform) : 'Enter'} to keep it, or Esc to cancel.`;
  useLayoutEffect(() => {
    if (!liveTyping && liveNoteBox.current) liveNoteHeight.current = liveNoteBox.current.offsetHeight;
  });
  /**
   * Live writing's strip (#5916), under the bar for as long as Live is on: the page below is the site's own, so this says
   * that it is being written rather than visited, and what on it takes typing, each named as a link that puts the caret
   * there (the keyboard's way in); once the caret lands, which field it is in and how it is kept. What the layout leaves
   * off while it is empty is said here too, with where it is written instead. It keeps its height while a field is typed
   * in, so the page under it never moves as it is pressed.
   */
  const liveNote =
    surface === 'live' ? (
      <div
        ref={liveNoteBox}
        className="post-live-note scope-note post-live-strip"
        role="note"
        data-testid="post-live-note"
        data-typing={liveTyping ?? undefined}
        style={liveTyping && liveNoteHeight.current ? { minHeight: liveNoteHeight.current } : undefined}
      >
        <PenLine aria-hidden="true" />
        <p>
          {liveTyping ? (
            <>
              <strong>Typing in the {LIVE_FIELD_NAMES[liveTyping]}.</strong> {liveKeep(liveTyping)}
            </>
          ) : (
            <>
              {liveDetailLabel ? (
                <strong>
                  {liveDetailLabel} is in {noun} details, beside the page.
                </strong>
              ) : (
                <strong>Live writing.</strong>
              )}{' '}
              {liveLockedNow ? (
                `${liveLockedNow} `
              ) : liveOpen.length ? (
                <>
                  Click{' '}
                  {liveOpen.map((f, i) => (
                    <Fragment key={f}>
                      {i === 0 ? '' : i === liveOpen.length - 1 ? ' or ' : ', '}
                      <button
                        type="button"
                        className="link"
                        data-live-field={f}
                        aria-label={`Write the ${LIVE_FIELD_NAMES[f]} on the page`}
                        onClick={() => void liveRef.current?.editField(f)}
                      >
                        the {LIVE_FIELD_NAMES[f]}
                      </button>
                    </Fragment>
                  ))}{' '}
                  on the page to change it.{' '}
                </>
              ) : null}
              {liveProblems.map((why) => `${why.replace(/[.]$/, '')}. `)}
              {!liveLockedNow && detailsAsk.length > 0 && (
                <>
                  Add the {detailsAsk.map((f) => LIVE_FIELD_NAMES[f]).join(' and ')} in{' '}
                  <button type="button" className="link" onClick={showMissingDetails}>
                    {structured ? 'Cards and lists' : `${noun} details`}
                  </button>{' '}
                  to show {detailsAsk.length > 1 ? 'them' : 'it'} on the page.{' '}
                </>
              )}
              {!liveLockedNow && liveMissing.includes('body') && (
                <>
                  Start the text in{' '}
                  <button type="button" className="link" onClick={() => void chooseSurface('write')}>
                    Write
                  </button>{' '}
                  to show it on the page.
                </>
              )}
            </>
          )}
        </p>
      </div>
    ) : null;
  // The name emptied while it is being typed: never saved (left empty, the saved one comes back), said under it until
  // it has text again or is left. Not an error: a rename that starts by clearing the name is not a mistake.
  const [titleBlank, setTitleBlank] = useState(false);
  // Said only of where it shows: an entry with no page of its own is never in search results. In a record's form the
  // group above it says the rest; an article's details say it all here.
  const excerptHint = structured
    ? paged
      ? 'A sentence or two. Search engines may use it too.'
      : 'A sentence or two.'
    : `A sentence or two for lists of ${pluralLower} and for search engines.`;
  // One field's value; a link to a section without an anchor comes with the change that gives it one, sent together.
  // An "On this page" link is the entry's own page, which the picker does not know: a section it gives an anchor is the
  // canvas's page, so only the link is kept.
  const setValue = (name: string, value: unknown, label: string, edit?: PendingEdit) =>
    edit && (value as { type?: unknown } | null)?.type !== 'anchor'
      ? follow(
          applyWith(
            edit,
            [{ type: 'entry.update', collectionId: post.collectionId, entryId: post.entryId, values: { [name]: value } } as never],
            label
          ),
          tentativeCommit()
        )
      : update({ values: { [name]: value } }, label);
  // A published entry dated ahead is still on the website: said under its date, and in the bar, which shows with the
  // details closed. Read from the saved entry, so it follows a change made anywhere (#1317).
  const futureDate = futureDateWarning(entry, nounLower, state.site.language, todayDate(), site);
  // What Publish at means for this post now (#5504): unset, set for later, or come (the next publish includes it).
  const publishAtHint = !entry.publishAt
    ? entry.draft !== false
      ? `Leave empty to include this ${nounLower} in the next publish once it’s ready.`
      : `Leave empty to include this ${nounLower} in the next publish.`
    : !scheduledFor
      ? 'This time can’t be read, so the website leaves it out. Set it again, or clear it.'
      : scheduled || entry.draft !== false
        ? `Left out of the website until ${scheduledFor} (your computer’s time), then in the first publish after that${entry.draft !== false ? ', once it is out of drafts' : ''}.`
        : 'Its time has come, so the website includes it.';
  // A draft dated ahead stays a draft: the date schedules nothing, said under it in place of the backdating note (#2808).
  const futureDraft = futureDraftNote(entry, nounLower, todayDate());
  // What cards and entry pages are made of: in a record's own form, in view (#2745), and in an article's details.
  const excerptField = (
    <div data-entry-field="excerpt" className="post-field-wide">
      <Field label="Excerpt" hint={excerptHint}>
        <DraftInput
          autosave
          multiline
          rows={2}
          quietCount
          value={entry.excerpt ?? ''}
          limit={MAX_EXCERPT}
          onCommit={(v) => update({ excerpt: v.trim() || null }, `Change ${nounLower} excerpt`)}
        />
      </Field>
    </div>
  );
  // Words of the entry's own for its featured image, rather than the library's (a hand-edited value that isn't text has none).
  const ownFeaturedAlt = typeof entry.featuredImageAlt === 'string' && !!entry.featuredImageAlt.trim();
  // The picture's own words in Assets, shown in the field while the entry has none of its own.
  const assetAlt = entry.featuredImage
    ? libraryAlt(Object.hasOwn(state.assets.assets, entry.featuredImage) ? state.assets.assets[entry.featuredImage] : undefined)
    : '';
  /**
   * Mark the picture shown decorative, or not. Only the picture shown: one chosen meanwhile (in another window, by a
   * guest) is never marked unseen, but said under the switch to be looked at first. An edit to another field meanwhile is
   * no reason to refuse it, and one held for the AI is checked the same way.
   */
  const setDecorative = (on: boolean, again = false) => {
    const now = getState().snapshot;
    if (!now || now.workspaceKey !== snap.workspaceKey || postAt(now.state, post)?.featuredImage !== entry.featuredImage)
      return void (refused(), setDecorativeRetrying(false), setDecorativeRefused({ on, stale: true }));
    if (!again) setDecorativeRefused(null);
    featuredAi.drop();
    void update({ featuredImageDecorative: on }, on ? 'Mark featured image decorative' : 'Describe featured image').then((r) => {
      setDecorativeRetrying(false);
      if (!r) return setDecorativeRefused({ on, stale: false });
      // Tried again and saved: the note goes, the caret back on the switch.
      if (again) {
        // The caret back on the switch only if it was still on the note: an author who moved on keeps their place.
        const back = !!document.getElementById(`${groupId}-decorative-note`)?.contains(document.activeElement);
        setDecorativeRefused(null);
        if (back) requestAnimationFrame(() => document.getElementById(`${groupId}-decorative`)?.focus());
      }
    });
  };
  /** The caret in the text, wherever a record's form above it has taken the author. */
  const toText = () => {
    requestAnimationFrame(() => {
      const body = root.current;
      if (!body) return;
      body.focus({ preventScroll: true });
      // Its start in view below the formatting bar (which sticks to the pane's top), unless it already is.
      const start = body.closest('.post-fieldset')?.querySelector<HTMLElement>('.post-tools') ?? body;
      const top = body.getBoundingClientRect().top;
      const under = start === body ? 48 : start.getBoundingClientRect().bottom;
      if (top >= under - 1 && top <= window.innerHeight - 120) return;
      start.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  };
  // A record's fields stay in view above its text; this skips past them, for an author who came to write. At the head
  // of each group, so it is near wherever the author finishes with the fields.
  const goToText = structured && bodyOn && (
    <button type="button" className="link-btn post-to-text" onClick={() => toText()}>
      Go to text
    </button>
  );
  // Write with AI on the featured image's alt text (#4268), from the entry's words and in its collection's language. The
  // library's text the field shows in its place counts as text already there: a description never silently replaces it.
  const featuredTyping = useRef(false);
  const featuredNow = () => {
    const now = getState().snapshot;
    return now && now.workspaceKey === snap.workspaceKey ? postAt(now.state, post) : undefined;
  };
  // The entry's image fields (an image value, a Gallery's rows) describe their pictures for the entry too.
  // An empty description of theirs publishes the library's suggested alt text (shared/entry-fields.ts).
  const entryPlace: ImagePlace = {
    request: (item) => {
      const e = featuredNow();
      return e ? entryRequest(post.collectionId, e, item?.text) : null;
    },
    inheritsLibraryAlt: true
  };
  const featuredAi = useAltWriter({
    now: () => {
      const e = featuredNow();
      const assets = getState().snapshot?.state.assets.assets ?? {};
      const asset = e?.featuredImage && Object.hasOwn(assets, e.featuredImage) ? assets[e.featuredImage] : undefined;
      return {
        assetId: e?.featuredImage ?? null,
        hash: asset?.hash,
        alt: (typeof e?.featuredImageAlt === 'string' && e.featuredImageAlt.trim()) || libraryAlt(asset) || '',
        decorative: e?.featuredImageDecorative === true,
        typing: featuredTyping.current
      };
    },
    write: (alt) => void update({ featuredImageAlt: alt }, 'Change featured image alt text'),
    decorate: () => void update({ featuredImageDecorative: true }, 'Mark featured image decorative'),
    request: () => entryPlace.request(),
    field: `${post.collectionId}\u0000${post.entryId}\u0000featured\u0000${entry.featuredImage ?? ''}`,
    name: 'Featured image alt text',
    hidden: !entry.featuredImage || entry.featuredImageDecorative === true || readOnly || copyOnly || gone
  });
  // The picture, then what belongs to it hung under it, as the Inspector's image field has it: its alt text, saying whose
  // words it shows, and Decorative. The picture and Decorative are a collaborator's and the host's (#2187); words are a
  // copy editor's to write too, so the alt text sits outside the picture's lock. The alt text is the entry's own words,
  // which Replace everywhere and Locate file list for checking against a new picture (#3115); left empty, the picture's
  // suggested alt text in Assets shows, as the placeholder and the line under it say.
  const featuredImageField = (
    <div
      className="post-image-field"
      data-entry-field="featuredImage"
      data-decorative={entry.featuredImageDecorative === true || undefined}
    >
      <fieldset className="post-fields-lock" disabled={pictureLocked} style={{ display: 'contents' }}>
        <LockedFields value={pictureLocked}>
          <SiteImageField
            title="Featured image"
            plain="featured"
            state={state}
            value={entry.featuredImage}
            describedBy={entry.featuredImageDecorative ? `${groupId}-featured` : undefined}
            onChange={(id) => {
              // A description being written or offered was of the picture this replaces.
              featuredAi.drop();
              void update({ featuredImage: id }, entryStep('Change featured image', entry.title), id === (entry.featuredImage ?? null));
            }}
          />
        </LockedFields>
      </fieldset>
      {entry.featuredImage && !entry.featuredImageDecorative && (
        <div data-entry-field="featuredImageAlt" className="post-image-alt">
          <Field
            label="Alt text"
            action={featuredAi.action}
            hint={
              <span className="post-image-hint">
                {ownFeaturedAlt
                  ? `Described in this ${nounLower}’s own words.`
                  : assetAlt
                    ? 'Described as it is in Assets.'
                    : 'Assets has no description for it. Describe it here, or mark it decorative.'}
              </span>
            }
          >
            <DraftInput
              autosave
              wrap
              quietCount
              onDirty={(dirty) => {
                featuredTyping.current = dirty;
              }}
              className="input input-wrap"
              value={entry.featuredImageAlt ?? ''}
              limit={TEXT_LIMITS.imageAlt}
              placeholder={assetAlt || undefined}
              onCommit={(v) => update({ featuredImageAlt: v.trim() || null }, 'Change featured image alt text')}
            />
          </Field>
          {featuredAi.panel}
        </div>
      )}
      {/* Wherever the post shows it, a decorative picture is described as nothing, never with the library's words (#2786). */}
      {entry.featuredImage && entry.featuredImageDecorative && (
        <p className="field-hint post-image-hint" id={`${groupId}-featured`}>
          Screen readers skip it.
        </p>
      )}
      {entry.featuredImage && (
        <fieldset className="post-fields-lock" disabled={pictureLocked} style={{ display: 'contents' }}>
          <LockedFields value={pictureLocked}>
            <SwitchRow
              id={`${groupId}-decorative`}
              checked={entry.featuredImageDecorative === true}
              onChange={setDecorative}
              invalid={!!decorativeRefused}
              errorId={decorativeRefused ? `${groupId}-decorative-note` : undefined}
              label="Decorative featured image"
              hint={
                entry.featuredImageDecorative
                  ? ownFeaturedAlt
                    ? `Turn this off to describe it in this ${nounLower}’s own words again.`
                    : 'Turn this off to describe it as it is in Assets.'
                  : undefined
              }
            />
          </LockedFields>
        </fieldset>
      )}
      {/* Said beside the switch it is about, not in a toast that goes, and counted as not saved until tried again or left. */}
      {/* Kept while the picture is removed meanwhile too (with Leave it alone): it says why the switch went. */}
      {decorativeRefused && (
        <p id={`${groupId}-decorative-note`} className="field-error post-terms-failed post-image-note" role="alert">
          <span>
            {!entry.featuredImage
              ? 'The featured image was removed meanwhile, so it was not marked.'
              : decorativeRefused.stale
                ? 'The featured image changed meanwhile. Check the one above, then try again.'
                : 'This change to Decorative was not saved.'}
          </span>
          <span className="post-terms-failed-actions">
            {entry.featuredImage && (
              <button
                type="button"
                className="link-btn"
                aria-disabled={decorativeRetrying || undefined}
                onClick={() => !decorativeRetrying && (setDecorativeRetrying(true), setDecorative(decorativeRefused.on, true))}
              >
                Try again
              </button>
            )}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setDecorativeRefused(null);
                setDecorativeRetrying(false);
                // The switch, or (the picture gone) the picker's own button, in whichever group holds the picture.
                (
                  document.getElementById(`${groupId}-decorative`) ??
                  metaRef.current?.querySelector<HTMLElement>('.post-image-field button:not(:disabled)')
                )?.focus();
              }}
            >
              Leave it
            </button>
          </span>
        </p>
      )}
    </div>
  );
  // The details, most asked-for first: when and by whom on one row, the address, what the entry is filed under, then how
  // it shows in lists (its excerpt and picture), so filing is checked without scrolling past the picture.
  const details = (
    <div className="post-fields post-details-fields">
      {/* Its date, revision date and address are the host's in a live session (#2187). */}
      <fieldset disabled={guest} style={{ display: 'contents' }}>
        <LockedFields value={guest}>
          <Field
            label="Publication date"
            hint={
              futureDate ? (
                <>
                  <span className="field-warning">{futureDate}</span>
                  {websiteUpdate(site).schedule}
                </>
              ) : (
                (futureDraft ?? (structured && !paged ? 'Lists can be sorted by it.' : 'A past date backdates it.'))
              )
            }
          >
            <DraftInput
              type="date"
              value={entry.publishedAt}
              onCommit={(v) =>
                isCalendarDate(v)
                  ? v !== entry.publishedAt
                    ? update({ publishedAt: v }, `Change ${nounLower} date`)
                    : undefined
                  : refuse()
              }
            />
          </Field>
          <div data-entry-field="updatedAt" style={{ display: 'contents' }}>
            <RevisionDateField
              label="Last updated"
              hint="Leave empty until revised."
              value={entry.updatedAt}
              onSet={(v) => update({ updatedAt: v }, `Change ${nounLower} revision date`)}
              onClear={() => update({ updatedAt: null }, `Clear ${nounLower} revision date`)}
              refuse={refuse}
            />
          </div>
          {/* When it goes on the website (#5504): until then, out of drafts, it is left out as a draft is. */}
          <div data-entry-field="publishAt" style={{ display: 'contents' }}>
            <PublishAtField
              value={entry.publishAt}
              hint={publishAtHint}
              onSet={(v) => update({ publishAt: v }, `Schedule ${nounLower}`)}
              onClear={() => update({ publishAt: null }, `Clear ${nounLower} schedule`)}
              refuse={refuse}
            />
          </div>
        </LockedFields>
      </fieldset>
      {/* data-entry-field: where Go to form lands, for a layout's form that reads this field (see open-destination). */}
      <PostByline
        state={state}
        collection={collection}
        entry={entry}
        noun={nounLower}
        pluralNoun={pluralNoun(nounLower)}
        guest={guest}
        locked={readOnly || gone}
        sendAt={sendAt}
        track={track}
        refused={refused}
      />
      {paged && (
        <fieldset disabled={guest} style={{ display: 'contents' }}>
          <LockedFields value={guest}>
            <div className="post-field-wide">
              <Field
                label="Address"
                hint={
                  // A new title moves an address no export has delivered (#6936), as Add page's follows the title. Not a
                  // guest's: their rename leaves the address to the host.
                  !guest && entrySlugFollowsTitle(state, collection, entry)
                    ? `The last part of ${route}. It follows the title until the ${nounLower} is first published.`
                    : `The last part of ${route}`
                }
              >
                <DraftInput
                  value={entry.slug}
                  onCommit={(v) =>
                    v.trim() ? (v.trim() !== entry.slug ? update({ slug: v.trim() }, `Change ${nounLower} address`) : undefined) : refuse()
                  }
                />
              </Field>
            </div>
          </LockedFields>
        </fieldset>
      )}
      {/* A copy editor writes words: the picture and the groupings are a collaborator's and the host's (#2187). */}
      {!structured && (
        <fieldset className="post-fields-lock" disabled={pictureLocked} style={{ display: 'contents' }}>
          <LockedFields value={pictureLocked}>
            <PostTermFields
              post={post}
              collection={collection}
              entry={entry}
              sendAt={sendAt}
              track={track}
              refused={refused}
              canAddTerms={!guest}
            />
          </LockedFields>
        </fieldset>
      )}
      {!structured && excerptField}
      {/* The image editor's picker: a thumbnail of the one chosen, the library to browse, import or drop, and Remove. */}
      {!structured && featuredImageField}
    </div>
  );
  const values = (
    <EntryValueFields
      state={state}
      collection={collection}
      entry={entry}
      readOnly={readOnly}
      writable={copyOnly ? copyEditableField : undefined}
      set={setValue}
      refuse={refuse}
    />
  );
  const blockLabel = {
    p: 'Paragraph',
    div: 'Paragraph',
    h2: 'Heading 2',
    h3: 'Heading 3',
    h4: 'Heading 4',
    blockquote: 'Quote',
    pre: 'Code block',
    ul: 'Bulleted list',
    ol: 'Numbered list',
    check: 'Check list',
    table: 'Table'
  } as Record<string, string>;
  // The text styles a block can take, chosen from one menu that names the block at the caret: one control in place of
  // six, so the toolbar keeps one row, and what the caret is in is said where it is changed.
  const textStyles: Array<{ id: ArticleBlockTag; label: string }> = [
    { id: 'p', label: 'Paragraph' },
    { id: 'h2', label: 'Heading 2' },
    { id: 'h3', label: 'Heading 3' },
    { id: 'h4', label: 'Heading 4' },
    { id: 'blockquote', label: 'Quote' },
    { id: 'pre', label: 'Code block' }
  ];
  const styleName = `${blockLabel[pressed.block] ?? 'Paragraph'}${pressed.lang ? ` (${pressed.lang})` : ''}`;
  /**
   * Open the text styles under their button. A style chosen with a click gives the text its focus back, with the writing
   * selection, so the author carries on typing; a menu dismissed (Escape, a click away) or anything chosen from the
   * keyboard returns focus to the button, as an APG menu button does, so the next arrow key moves along the toolbar
   * rather than the caret. What counts is how the style was chosen, not how the menu was opened.
   */
  const openStyles = () => {
    const btn = pageRef.current?.querySelector<HTMLElement>('.post-tools [data-tool="style"]');
    if (!btn) return;
    let chosen = false;
    styleMenu.openAt(
      btn,
      () =>
        textStyles.map((t) => ({
          id: t.id,
          label: t.label,
          checked: pressed.block === t.id || (t.id === 'p' && pressed.block === 'div'),
          onSelect: () => {
            chosen = !lastInputWasKey();
            block(t.id);
          }
        })),
      'Text style',
      { returnTo: () => (chosen && root.current ? root.current : btn) }
    );
  };
  /**
   * What can be done to the rows and columns of the table the caret is in (#5836), as menu items: in the Table menu,
   * and in More formatting while the paper is narrow. Each is one undo step, and one that can't be made there is shown
   * unavailable. `chosen` hears whether the pointer chose it, so the text can take its focus back.
   */
  const tableItems = (chosen: (byPointer: boolean) => void): MenuItem[] => {
    const can = root.current ? tableEdits(root.current) : null;
    const item = (id: TableEdit, label: string, undo: string, icon?: React.ReactNode, danger?: boolean): MenuItem => ({
      id: `table-${id}`,
      label,
      icon,
      danger,
      disabled: !can?.[id],
      onSelect: () => {
        chosen(!lastInputWasKey());
        command(() => void editTable(root.current!, id), undo);
      }
    });
    return [
      item('rowAbove', 'Insert row above', 'Insert table row', <BetweenHorizontalStart />),
      item('rowBelow', 'Insert row below', 'Insert table row', <BetweenHorizontalEnd />),
      item('columnLeft', 'Insert column left', 'Insert table column', <BetweenVerticalStart />),
      item('columnRight', 'Insert column right', 'Insert table column', <BetweenVerticalEnd />),
      { separator: true },
      item('deleteRow', 'Delete row', 'Delete table row', undefined, true),
      item('deleteColumn', 'Delete column', 'Delete table column', undefined, true),
      item('deleteTable', 'Delete table', 'Delete table', undefined, true)
    ];
  };
  /** The Table menu, under the Table button while the caret is in a table: its rows and columns, as openStyles. */
  const openTable = (focusLast = false) => {
    const btn = pageRef.current?.querySelector<HTMLElement>('.post-tools [data-tool="table"]');
    if (!btn || !caretInTable()) return;
    let chosen = false;
    tableMenu.openAt(
      btn,
      () =>
        tableItems((byPointer) => {
          chosen = byPointer;
        }),
      'Table',
      { focusLast, returnTo: () => (chosen && root.current ? root.current : btn) }
    );
  };
  const inTable = pressed.block === 'table';
  // Where the caret is now, not as the toolbar last drew it: a selection that just moved may not have reached `pressed`.
  const caretInTable = () => !!root.current && !!tableEdits(root.current);
  // Undo and Redo are the app's, in its header: while the writer is in front they run as the writer's own (they save what
  // was typed first, lib/post-draft), so the toolbar does not repeat them.
  const tools: Array<{
    id: string;
    label: string;
    keys?: string;
    icon: React.ReactNode;
    on?: boolean;
    off?: boolean;
    run: () => void;
    gap?: boolean;
    /** Kept in More formatting while the paper is narrow (#5916), so the toolbar stays one row. */
    more?: boolean;
  }> = [
    { id: 'style', label: 'Text style', icon: null, run: () => openStyles() },
    {
      id: 'bold',
      label: 'Bold',
      keys: '⌘B',
      icon: <Bold />,
      on: pressed.bold,
      run: () => command(boldCommand),
      gap: true
    },
    {
      id: 'italic',
      label: 'Italic',
      keys: '⌘I',
      icon: <Italic />,
      on: pressed.italic,
      run: () => command(italicCommand)
    },
    { id: 'code', label: 'Code', keys: '⇧⌘C', icon: <Code />, on: pressed.code, run: codeCommand },
    { id: 'ul', label: 'Bulleted list', icon: <List />, on: pressed.block === 'ul', run: () => list('ul'), gap: true },
    { id: 'ol', label: 'Numbered list', icon: <ListOrdered />, on: pressed.block === 'ol', run: () => list('ol') },
    { id: 'check', label: 'Check list', icon: <ListChecks />, on: pressed.block === 'check', run: () => list('check') },
    {
      id: 'outdent',
      label: 'Outdent list item',
      keys: '⇧Tab',
      icon: <ListIndentDecrease />,
      off: !pressed.outdent,
      more: true,
      run: () => command(() => void outdentItem(root.current!))
    },
    {
      id: 'indent',
      label: 'Indent list item',
      keys: 'Tab',
      icon: <ListIndentIncrease />,
      off: !pressed.indent,
      more: true,
      run: () => command(() => void indentItem(root.current!))
    },
    // Its name stays Link (APG: a toggle keeps its name); the tooltip says when it edits the link held. Remove link
    // takes any link holding chosen text.
    { id: 'link', label: 'Link', keys: '⌘K', icon: <Link />, on: pressed.held, run: openLink, gap: true },
    { id: 'unlink', label: 'Remove link', icon: <Unlink />, off: !pressed.link, run: () => command(() => unlinkSelection(root.current!)) },
    { id: 'image', label: 'Picture', icon: <ImagePlus />, run: () => openImage(null), gap: true, more: true },
    // In a table, Table opens what can be done to its rows and columns (#5836): a table never goes inside another.
    {
      id: 'table',
      label: 'Table',
      icon: <Table />,
      run: () => (caretInTable() ? openTable() : command(() => void insertTable(root.current!), 'Insert table')),
      more: true
    },
    {
      id: 'hr',
      label: 'Horizontal rule',
      icon: <Minus />,
      run: () => command(() => void insertRule(root.current!)),
      more: true
    }
  ];
  // Text that cannot be changed here (read only, deleted, unreadable) leaves every tool unavailable, still reachable.
  const editable = !unreadable && !readOnly && !gone;
  if (!editable) for (const t of tools) Object.assign(t, { off: true }, t.on === undefined ? {} : { on: false });
  // Groups break together when the toolbar wraps, so Link never sits a row away from Remove link.
  const groups = tools.reduce<Array<typeof tools>>(
    (all, t) => (t.gap || !all.length ? [...all, [t]] : (all[all.length - 1].push(t), all)),
    []
  );
  // The toolbar is one stop for Tab: the button last moved to, or the first, takes it (WAI-ARIA APG toolbar). While the
  // paper is narrow, a tool kept in More formatting hands its stop to More formatting (only one of the two shows).
  const rovingAt = tools.some((t) => t.id === toolAt) || toolAt === 'more' ? toolAt : tools[0].id;
  const moreHeld = rovingAt === 'more' || tools.some((t) => t.more && t.id === rovingAt);
  // The stop More formatting held, once the paper is wide again: its first tool.
  const firstMore = tools.find((t) => t.more)?.id;
  /**
   * More formatting (#5916): the list item and insert tools while the paper is too narrow for one row of every tool. Each
   * keeps its name, its key and whether it can be used now; one chosen with a click gives the text its focus back.
   */
  const openMoreTools = () => {
    const btn = pageRef.current?.querySelector<HTMLElement>('.post-tools [data-tool="more"]');
    if (!btn) return;
    let chosen = false;
    moreToolsMenu.openAt(
      btn,
      () =>
        tools
          .filter((t) => t.more)
          .flatMap((t, i, all) => [
            ...(i > 0 && t.gap && !all[i - 1].gap ? [{ separator: true } as MenuItem] : []),
            // In a table, what the Table menu holds stands in for Table (#5836): one menu never opens another.
            ...(t.id === 'table' && caretInTable() && !t.off
              ? tableItems((byPointer) => {
                  chosen = byPointer;
                })
              : [
                  {
                    id: t.id,
                    label: t.label,
                    icon: t.icon,
                    shortcut: t.keys && shortcutLabel(t.keys, api.platform),
                    disabled: t.off,
                    onSelect: () => {
                      chosen = !lastInputWasKey();
                      t.run();
                    }
                  }
                ])
          ]),
      'More formatting',
      {
        // Back to More formatting, or, when the paper widened while the menu was open and it went, to the first tool it held.
        returnTo: () =>
          chosen && root.current
            ? root.current
            : btn.getClientRects().length
              ? btn
              : (btn.closest('.post-tools')?.querySelector<HTMLElement>('.post-tool-extra') ?? btn)
      }
    );
  };
  const onToolsKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Only the tools that show: the paper's width decides which of a tool and More formatting does.
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-tool]')].filter((b) => b.offsetParent !== null);
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    // The text style button and More formatting open their menus with Down or Up too (APG menu button).
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && buttons[from].dataset.tool === 'style') {
      e.preventDefault();
      return void (editable && openStyles());
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && buttons[from].dataset.tool === 'more') {
      e.preventDefault();
      return void openMoreTools();
    }
    // So does Table, while it is the menu of the table the caret is in.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && buttons[from].dataset.tool === 'table' && caretInTable() && editable) {
      e.preventDefault();
      return void openTable(e.key === 'ArrowUp');
    }
    const to =
      e.key === 'ArrowRight'
        ? (from + 1) % buttons.length
        : e.key === 'ArrowLeft'
          ? (from - 1 + buttons.length) % buttons.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    setToolAt(buttons[to].dataset.tool!);
    buttons[to].focus();
  };

  // What holds the text from saving, said in the band below the bar; a wait that resolves itself (the AI working) is not a failure.
  const problem = status.problem;
  // What needs everything saved first (Publish, Save draft, Move to drafts, Preview) is off while something cannot be,
  // or is not yet (the AI working: the text saves once it finishes).
  const held = !!problem || fieldHeld;
  // A short scope for the closed details: when, by whom, and what it is filed under. The address is inside.
  // Closed, the details say when, by whom and what it is filed under in one line: the date (short, and kept whole), the
  // author, the first two categories, the first two tags, each with how many more. Each part shortens on its own, its
  // count kept whole, so a long name never pushes the others out.
  const byline = entryByline(state, entry);
  const tagNames = collection ? entryTermLabels(collection, entry, 'tags') : [];
  const when = isCalendarDate(entry.publishedAt) ? shortDate(entry.publishedAt, collectionLanguage(state, collection.settings)) : '';
  const scopePart = (key: string, names: string[], lead = '') =>
    names.length > 0 && (
      <span key={key} className="scope-part">
        <span className="scope-names">
          {lead}
          {names.slice(0, 2).join(', ')}
        </span>
        {names.length > 2 && <span className="scope-counts">{` +${names.length - 2}`}</span>}
      </span>
    );
  const detailsParts = [
    when && (
      <span key="when" className="scope-part scope-date">
        {when}
      </span>
    ),
    byline && scopePart('author', [byline]),
    scopePart('categories', filedUnder),
    scopePart('tags', tagNames, 'Tags: ')
  ].filter((p) => !!p);
  const detailsScope = detailsParts.length
    ? detailsParts.flatMap((p, i) =>
        i
          ? [
              // Told apart by spacing, and by a comma for a screen reader (docs/ui-copy.md).
              <span key={`sep${i}`} className="scope-sep">
                <span className="sr-only">, </span>
              </span>,
              p
            ]
          : [p]
      )
    : undefined;
  const hasFields = Object.keys(collection.settings.fields ?? {}).length > 0;
  // From anywhere in a long article to its details, in the Inspector (#5309): the dock shown on the Inspector, the
  // details opened if closed, brought into view and their heading focused.
  const showDetails = () =>
    showInInspector(
      (meta) => meta.querySelector<HTMLElement>('[data-section="post-details"]'),
      // Opened, brought into view under the Inspector's header, and its heading focused (Section's own landing).
      () => window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'post-details' } }))
    );

  // What the bar does less often, behind its … button: saving the draft by hand (it saves as it is typed), going to the
  // details from deep in a long article, and taking a published entry off the website.
  const barItems: MenuItem[] = [
    ...(!readOnly && !published && !guest ? [{ label: 'Save draft', disabled: held, onSelect: () => void saveDraft() }] : []),
    ...(!structured ? [{ label: `Go to ${nounLower} details`, onSelect: showDetails }] : []),
    ...(!readOnly && !guest && published
      ? [
          { separator: true },
          {
            label: 'Move to drafts',
            description:
              standing === 'queued'
                ? `Takes the ${nounLower} out of the next publish`
                : standing === 'exported' || standing === 'export-changed'
                  ? `Leaves the ${nounLower} out of the next export`
                  : liveSite
                    ? `Takes the ${nounLower} off the website and publishes the site to ${liveSite} now`
                    : `Takes the ${nounLower} off the website ${websiteUpdate(site).at}`,
            disabled: held,
            onSelect: () => void publish(true)
          }
        ]
      : [])
  ];
  // The entry's details, beside the writer in the Inspector (#5309): drawn there from here, so each field's draft, save and
  // refusal are the writer's own, and Publish and Preview wait for them as for the text. Its sections stay operable on a
  // synced or deleted entry, so what they hold can be read; the fields in them are off. They are drawn outside the writer's
  // page, so what holds the writer (an entry opening over it) holds them too.
  const terms = structured && postTaxonomies(collection).length > 0;
  const inspected =
    metaHost &&
    createPortal(
      // A field here holding text it refused is gone back to with the writer shown, then the Inspector (Keep editing, Not
      // saved), so a closed dock is opened for it.
      <RevealPanel hidden show={revealDetails}>
        <div
          className="post-entry-details"
          ref={metaRef}
          inert={!!postOpening}
          aria-busy={postOpening ? true : undefined}
          data-entry={`${post.collectionId}:${post.entryId}`}
        >
          <Header
            title={entry.title || 'Untitled'}
            // Named by where it stands against the website, as the post bar's badge says it: Published only once the
            // website has it.
            kind={gone ? `Deleted ${nounLower}` : `${postStandingWord(standing)} ${nounLower}`}
            icon={structured ? <FileText /> : <Newspaper />}
          />
          {(synced || hostsOwn) && !gone && (
            <p className="insp-note muted post-entry-details-note" role="note">
              {synced
                ? `Read-only: this ${nounLower} is synced from an external source.`
                : `Read-only: this ${nounLower} ${hostOwnsWhy(standing)}, so only the host can change it.`}
            </p>
          )}
          {structured && (
            <Section id="post-record-cards" title="Cards and lists" level={LEVEL} defaultOpen remember={false} keepMounted>
              <fieldset className="post-fieldset" disabled={readOnly || gone} aria-label="Cards and lists">
                <p className="post-group-hint">
                  {paged
                    ? `The summary and picture shown in lists, and when the ${nounLower}’s page is shared.`
                    : `The summary and picture a section shows for each ${nounLower}.`}
                  {pictureFallback}
                </p>
                <div className="post-fields">
                  {excerptField}
                  {/* A copy editor writes words, not the picture (#2187): the picture locks itself, its alt text stays open. */}
                  {featuredImageField}
                </div>
              </fieldset>
            </Section>
          )}
          {terms && (
            <Section id="post-record-terms" title={termsManagerTitle(collection)} level={LEVEL} defaultOpen remember={false} keepMounted>
              <fieldset className="post-fieldset" disabled={readOnly || gone || copyOnly} aria-label={termsManagerTitle(collection)}>
                <div className="post-fields">
                  <PostTermFields
                    post={post}
                    collection={collection}
                    entry={entry}
                    sendAt={sendAt}
                    track={track}
                    refused={refused}
                    canAddTerms={!guest}
                  />
                </div>
              </fieldset>
            </Section>
          )}
          <div className="post-details">
            <Section
              id={structured ? 'post-record-publishing' : 'post-details'}
              title={structured ? 'Publishing' : `${noun} details`}
              scope={
                structured ? (
                  <Facts>
                    {shortDate(entry.publishedAt, collectionLanguage(state, collection.settings))}
                    {entryByline(state, entry)}
                    {paged ? route : ''}
                  </Facts>
                ) : (
                  detailsScope
                )
              }
              level={LEVEL}
              // Closed for each entry it opens on, its heading saying what it holds.
              defaultOpen={false}
              remember={false}
              keepMounted
            >
              <fieldset className="post-fieldset" disabled={readOnly || gone} aria-label={structured ? 'Publishing' : `${noun} details`}>
                {!structured && hasFields && <div className="post-custom">{values}</div>}
                {details}
              </fieldset>
            </Section>
          </div>
          {paged && (
            <PostSearchSettings
              state={state}
              post={post}
              collection={collection}
              entry={entry}
              update={update}
              off={readOnly || gone}
              hidden={hidden}
            />
          )}
          {paged && <PostTranslations state={state} collection={collection} entry={entry} off={readOnly || gone} />}
        </div>
      </RevealPanel>,
      metaHost
    );
  return (
    <ImagePlaceContext.Provider value={entryPlace}>
      <div className="post-bar" role="group" aria-label={`${noun} status and actions`}>
        <ContentCrumbs collection={collection} entryTitle={entry.title} noun={nounLower} />
        {/* Where the post stands against the website visitors get, in the toolbar's marks for the site (#2649): a draft,
            in the next publish, live with changes waiting, going out, or live. A deleted entry is none: the band says
            what it is. Hovering it, and a screen reader, says what it means and what makes it live. */}
        {!gone && (
          <Tooltip state={postLiveDetail(standing, nounLower, site, !!liveSite, scheduledFor)}>
            <span className="badge post-live" data-live={standing} data-testid="post-live">
              <PostLiveMark at={standing} />
              {POST_LIVE_WORDS[standing]}
              <span className="sr-only">. {postLiveDetail(standing, nounLower, site, !!liveSite, scheduledFor)}</span>
            </span>
          </Tooltip>
        )}
        {!gone && futureDate && (
          <Tooltip state={`${futureDate} ${websiteUpdate(site).schedule}`}>
            <span className="badge amber">
              <Clock aria-hidden="true" />
              Future date
            </span>
          </Tooltip>
        )}
        {/* Always there, so a date moved ahead is announced, however it was changed. */}
        <span className="sr-only" role="status">
          {!gone && futureDate ? `${futureDate} ${websiteUpdate(site).schedule}` : ''}
        </span>
        <span className="sr-only" role="status" data-testid="post-live-said">
          {gone ? '' : liveSaid}
        </span>
        {synced && (
          <span className="badge" data-testid="entry-read-only">
            Read-only
          </span>
        )}
        {/* Saved, Saving… and Not saved are the app header's to show and announce, once; a problem has its band below.
            What only this entry has to say (read only) shows here. */}
        {readOnly && !synced && <span className="post-save-state quiet">Read-only</span>}
        {/* The open entry's tools, in two groups: how it is being written (Write or Live, and Focus), and what can be done
            with it (Preview in site, its own publish step, more). Wide, one row after the crumb and status; narrow, a row of
            their own under them, the modes at its start and the actions at its end, both rows ending at the same edge
            (#5916), so a draft (its publish step shown) and a post already in the next publish (none) keep one shape. */}
        {!gone && (
          <div className="post-bar-tools">
            <div className="post-bar-modes">
              {/* Live (#5505): the post written on its own page as the site shows it; Write, its own page in the writer.
                  One choice of two, named in words at every width (#5916): which one is on is never left to a glyph. */}
              {paged && !liveOff && (
                <Segmented
                  radio
                  label="Writing mode"
                  value={surface}
                  onChange={(v) => void chooseSurface(v)}
                  options={[
                    {
                      value: 'write',
                      label: 'Write',
                      tip: `Write the ${nounLower} on its own, with every formatting tool`
                    },
                    {
                      value: 'live',
                      label: 'Live writing',
                      tip: `Write the ${nounLower} on its page, in the layout and type the site shows it with`
                    }
                  ]}
                />
              )}
              {!structured && (
                <Tooltip
                  label="Focus writing"
                  state={
                    focusing
                      ? 'Show the rails and panels again. Esc in the writer does the same.'
                      : `Hide the rails and panels while you write the ${nounLower}`
                  }
                >
                  <button
                    ref={focusToggle}
                    type="button"
                    className="btn btn-sm btn-ghost post-focus-btn"
                    aria-label="Focus writing"
                    aria-pressed={focusing}
                    aria-keyshortcuts={focusing ? 'Escape' : undefined}
                    // A press from the text keeps its caret and selection, and the field its unsaved words: no blur.
                    onMouseDown={(e) => {
                      if (document.activeElement?.closest('.post-writer-holder')) e.preventDefault();
                    }}
                    onClick={() => {
                      let on = false;
                      holdingWriterPlace(() => (on = toggleFocusWriting()));
                      // Focus in a panel that goes out of sight comes here, never left inside a hidden pane.
                      if (on && !document.activeElement?.closest('.post-writer-holder')) focusToggle.current?.focus();
                    }}
                  >
                    {focusing ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
                    <span className="post-focus-words">Focus</span>
                  </button>
                </Tooltip>
              )}
            </div>
            <div className="post-bar-actions">
              {paged && (
                <Tooltip state={`See the ${nounLower} on the canvas as visitors will, in the site’s header and footer`}>
                  {/* A guest's published post saves nothing, so its unsaved text never holds Preview, the way to a note (#4323). */}
                  <button
                    className="btn btn-sm post-preview-btn"
                    aria-label="Preview in site"
                    disabled={held && !hostsOwn}
                    onClick={() => void preview()}
                  >
                    <Eye aria-hidden="true" />
                    <span>
                      Preview<span className="post-preview-where"> in site</span>
                    </span>
                  </button>
                </Tooltip>
              )}
              {/* A guest can't publish: saving the draft is theirs to press. */}
              {!readOnly && !published && guest && (
                <button className="btn btn-sm" disabled={held} onClick={() => void saveDraft()}>
                  Save draft
                </button>
              )}
              {!readOnly && !published && !guest && (
                // The post's own step, named apart from the site's Publish above it: it takes the post out of drafts, and it
                // goes live with the next site publish. With the project's live setting on (#3069) it publishes the site
                // too, and says so, with the site's own glyph.
                <Tooltip
                  state={
                    waitsForTime
                      ? `Takes the ${nounLower} out of drafts, scheduled: the website leaves it out until ${scheduledFor}, and the first publish after that includes it`
                      : liveSite
                        ? `Publishes the site to ${liveSite} now, with this ${nounLower} and every other saved change`
                        : `Takes the ${nounLower} out of drafts. It ${websiteUpdate(site).lands}, with every other saved change${offerSetting ? `. ${PUBLISH_POSTS_LIVE_CUE}` : ''}`
                  }
                >
                  <button
                    className={`btn btn-sm${postPrimary && !liveRunning && !naming ? ' btn-primary' : ''}`}
                    data-testid="post-publish"
                    disabled={held}
                    onClick={() => void publish(false)}
                  >
                    {waitsForTime ? (
                      <Clock aria-hidden="true" />
                    ) : liveSite ? (
                      <Upload aria-hidden="true" />
                    ) : (
                      <FileCheck aria-hidden="true" />
                    )}{' '}
                    {waitsForTime ? 'Schedule' : liveSite ? `Publish ${nounLower} and site` : 'Add to next publish'}
                  </button>
                </Tooltip>
              )}
              {barItems.length > 0 && (
                <Tooltip label={`More ${nounLower} actions`}>
                  <button
                    className="icon-btn post-bar-more"
                    aria-label={`More ${nounLower} actions`}
                    {...barMenu.triggerProps('bar')}
                    onClick={(e) => barMenu.openAt(e.currentTarget, barItems, `${noun} actions`)}
                  >
                    <Ellipsis />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        )}
        <ContentClose />
      </div>
      {/* What is not saved stays in view above the page, wherever the author has scrolled, with what to do about it. */}
      {problem && (
        <div
          className={`post-problem scope-note ${problem.kind === 'busy' ? 'info' : 'danger'}`}
          role={problem.kind === 'busy' ? undefined : 'alert'}
          data-problem={problem.kind}
        >
          {problem.kind === 'busy' ? (
            <Clock aria-hidden="true" />
          ) : problem.kind === 'gone' ? (
            <FileX aria-hidden="true" />
          ) : (
            <TriangleAlert aria-hidden="true" />
          )}
          <p>
            {hostsOwn && (problem.kind === 'failed' || problem.kind === 'changed')
              ? `This ${nounLower} ${hostOwnsWhy(standing, true)}, so only the host can change it. Your text is still here: copy it to keep it, or let it go.`
              : problemText(problem, nounLower)}
          </p>
          {hostsOwn && (problem.kind === 'failed' || problem.kind === 'changed') ? (
            <div className="post-problem-actions">
              <button className={`btn btn-sm${liveRunning || naming ? '' : ' btn-primary'}`} onClick={copyText}>
                Copy text
              </button>
              <button className="btn btn-sm btn-danger" onClick={() => void letGo()}>
                Discard my text
              </button>
            </div>
          ) : null}
          {!hostsOwn && problem.kind === 'changed' && (
            <div className="post-problem-actions">
              {/* Keeping the author's text replaces the one saved elsewhere: reading that one first is the way offered. */}
              <button className={`btn btn-sm${liveRunning || naming ? '' : ' btn-primary'}`} onClick={() => setReviewing(true)}>
                Review the saved text
              </button>
              <button className="btn btn-sm" onClick={keepMine}>
                Replace saved text
              </button>
            </div>
          )}
          {!hostsOwn && problem.kind === 'failed' && (
            <div className="post-problem-actions">
              <button className="btn btn-sm" onClick={() => void draft.retry()}>
                Try again
              </button>
            </div>
          )}
          {problem.kind === 'gone' && (
            <div className="post-problem-actions">
              <button className={`btn btn-sm${liveRunning || naming ? '' : ' btn-primary'}`} onClick={copyText}>
                Copy text
              </button>
              <button className="btn btn-sm btn-danger" onClick={() => void discard()}>
                Discard my text
              </button>
            </div>
          )}
        </div>
      )}
      {fieldHeld && (!problem || problem.kind === 'busy') && (
        <div className="post-problem scope-note danger" role="alert" data-problem="field">
          <TriangleAlert aria-hidden="true" />
          <p>Part of this {nounLower} could not be saved. The note beside it says why.</p>
          <div className="post-problem-actions">
            <button className="btn btn-sm" onClick={showHeld}>
              Show the field
            </button>
          </div>
        </div>
      )}
      {unreadable && (
        <div className="post-problem scope-note danger" role="alert" data-problem="unreadable">
          <TriangleAlert aria-hidden="true" />
          <p>{unreadable}</p>
        </div>
      )}
      <div className="post-scroll" hidden={surface === 'live'}>
        <article
          className="post-page"
          ref={pageRef}
          // A field commits as it loses focus (or Escape puts its saved text back): nothing is being edited any more.
          onBlur={(e) => {
            const t = e.target as HTMLElement;
            if (t.matches('.post-title-input')) setTitleBlank(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && (e.target as HTMLElement).matches('.post-title-input')) setTitleBlank(false);
          }}
          // Nothing dropped on a synced or deleted entry is imported either: it would be refused once it was.
          onDropCapture={readOnly || gone ? (e) => (e.preventDefault(), e.stopPropagation()) : undefined}
          onDragOverCapture={readOnly || gone ? (e) => e.stopPropagation() : undefined}
        >
          <AutosaveFields value={autosaveFields}>
            {/* A synced entry is read here and changed in its source, and a deleted one has nothing to save its fields to:
              every field is off. The sections still open, so what they hold can be read. */}
            <fieldset className="post-fieldset" disabled={readOnly || gone}>
              {synced && (
                <p className="post-readonly" role="note">
                  Read-only: this {nounLower} is synced from an external source. Change it there, or detach the collection to edit it here.
                </p>
              )}
              {hostsOwn && !synced && (
                <p className="post-readonly" role="note" data-testid="post-host-published">
                  Read-only: this {nounLower} {hostOwnsWhy(standing)}, so only the host can change it.
                  {paged && notesOn ? ' Preview it in the site and leave a note on it to suggest a change.' : ''}
                </p>
              )}
              {/* A title is one line that wraps: all of it stays readable, and Enter saves it instead of adding a line. */}
              <DraftInput
                wrap
                autosave={(v) => !!v.trim()}
                onLive={(t) => setTitleBlank(!t.trim())}
                onRevert={() => setTitleBlank(false)}
                aria-describedby={titleBlank ? `${groupId}-title-note` : undefined}
                className="input post-title-input"
                ariaLabel={`${noun} title`}
                value={entry.title}
                limit={MAX_POST_TITLE}
                placeholder={structured ? 'Name or title' : 'Title'}
                onCommit={(v) => (v.trim() ? update({ title: v.trim() }, `Rename ${nounLower}`) : refuse())}
              />
              {titleBlank && (
                <p className="field-hint post-title-note" id={`${groupId}-title-note`}>
                  {structured
                    ? `Every ${nounLower} needs a name. Leave this empty and the saved one comes back.`
                    : `Every ${nounLower} needs a title. Leave this empty and the saved one comes back.`}
                </p>
              )}
              {/* A record's own fields stay under its name, the form it is (#675): some records have neither text nor a page.
              How it is filed, shows in cards and lists, and is published is beside the writer, in the Inspector (#5309). */}
              {structured && hasFields ? (
                <div className="post-record">
                  <section className="post-group" aria-labelledby={`${groupId}-own`}>
                    <div className="post-group-head">
                      <h2 className="post-group-title" id={`${groupId}-own`}>
                        {noun} details
                      </h2>
                      {goToText}
                    </div>
                    {values}
                  </section>
                </div>
              ) : null}
            </fieldset>
            {inspected}
            {/* Not a disabled fieldset: that would take the toolbar out of the Tab order. Its tools say unavailable themselves
              (aria-disabled, still reachable), and the text is not editable, when it cannot change. */}
            <fieldset className="post-fieldset">
              {bodyOn && structured && (
                <h2 className="post-group-title post-record-section" id={`${groupId}-text`}>
                  Text
                </h2>
              )}
              {bodyOn && (
                <>
                  {/* Put away, the formatting toolbar is held as it was (lib/hideable), and drawn again as the writer shows. The bar
              above stays live: its buttons may be pressed as the writer shows, before it is drawn again (Publish from the
              SEO view). */}
                  <Hideable hidden={hidden}>
                    <div ref={toolsBox} className="post-tools" role="toolbar" aria-label="Formatting" onKeyDown={onToolsKey}>
                      {groups.map((g, i) => (
                        <span key={i} className={`post-tools-group${g.every((t) => t.more) ? ' post-tools-extra' : ''}`}>
                          {g.map((t) =>
                            t.id === 'style' ? (
                              // Tooltips open above the toolbar, never over the line being written.
                              <Tooltip
                                key={t.id}
                                label="Text style"
                                state={t.off ? 'Unavailable here' : pressed.lang ? styleName : undefined}
                                side="top"
                              >
                                <button
                                  type="button"
                                  data-tool="style"
                                  className="btn btn-sm btn-ghost post-style-btn"
                                  {...styleMenu.triggerProps('style')}
                                  aria-disabled={t.off || undefined}
                                  tabIndex={t.id === rovingAt ? 0 : -1}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onFocus={() => setToolAt(t.id)}
                                  onClick={() => !t.off && openStyles()}
                                >
                                  <span className="sr-only">Text style: </span>
                                  <span className="post-style-name">{styleName}</span>
                                  <ChevronDown aria-hidden="true" />
                                </button>
                              </Tooltip>
                            ) : (
                              <Tooltip
                                key={t.id}
                                label={
                                  t.id === 'link' && pressed.held
                                    ? 'Edit link'
                                    : t.id === 'image' && pressed.figure
                                      ? 'Edit picture'
                                      : t.id === 'table' && inTable && !t.off
                                        ? 'Table rows and columns'
                                        : t.label
                                }
                                keys={t.keys && shortcutLabel(t.keys, api.platform)}
                                state={t.off ? 'Unavailable here' : undefined}
                                side="top"
                              >
                                <button
                                  type="button"
                                  data-tool={t.id}
                                  className={`icon-btn${t.more ? ' post-tool-extra' : ''}`}
                                  aria-label={t.label}
                                  aria-pressed={t.on === undefined ? undefined : t.on}
                                  // Table is a menu button while the caret is in a table (#5836).
                                  {...(t.id === 'table' && inTable && !t.off ? tableMenu.triggerProps('table') : {})}
                                  // Off, but still reachable with the arrow keys, so the toolbar never loses its one stop.
                                  aria-disabled={t.off || undefined}
                                  tabIndex={t.id === rovingAt || (rovingAt === 'more' && t.id === firstMore) ? 0 : -1}
                                  // Keeps the caret and the selection in the text.
                                  onMouseDown={(e) => e.preventDefault()}
                                  onFocus={() => setToolAt(t.id)}
                                  onClick={() => !t.off && t.run()}
                                >
                                  {t.icon}
                                </button>
                              </Tooltip>
                            )
                          )}
                        </span>
                      ))}
                      {/* Shown only while the paper is too narrow for every tool in one row (PostsPanel.css). */}
                      <span className="post-tools-group post-tools-overflow">
                        <Tooltip label="More formatting" side="top">
                          <button
                            type="button"
                            data-tool="more"
                            className="icon-btn"
                            aria-label="More formatting"
                            {...moreToolsMenu.triggerProps('more')}
                            tabIndex={moreHeld ? 0 : -1}
                            onMouseDown={(e) => e.preventDefault()}
                            onFocus={() => setToolAt('more')}
                            onClick={openMoreTools}
                          >
                            <Ellipsis />
                          </button>
                        </Tooltip>
                      </span>
                    </div>
                  </Hideable>
                  <div
                    ref={root}
                    className="post-body"
                    contentEditable={!unreadable && !readOnly && !gone}
                    suppressContentEditableWarning
                    role="textbox"
                    aria-multiline="true"
                    // Alt+F10 moves to the formatting toolbar, the caret left where it is (#5836).
                    aria-keyshortcuts="Alt+F10"
                    // The prompt over an empty text that can be written in, drawn while it is blank (watchBlankArticle).
                    aria-placeholder={editable && !projectLocked ? 'Start writing…' : undefined}
                    // Read only (a deleted entry's text, kept to copy): still reached with Tab and selectable.
                    aria-readonly={readOnly || gone || undefined}
                    tabIndex={gone ? 0 : undefined}
                    aria-label={structured ? undefined : `${noun} text`}
                    aria-labelledby={structured ? `${groupId}-text` : undefined}
                    spellCheck
                    onInput={(e) => {
                      const input = e.nativeEvent as InputEvent;
                      if (perfOn) perfWork('post.keystroke', () => onTyped(input));
                      else onTyped(input);
                    }}
                    onCompositionStart={(e) => {
                      // The browser deletes what is selected once this has run, and puts the composed words there.
                      if (e.currentTarget.isContentEditable) readyHeading(e.currentTarget, () => draft.newStep());
                      composed.current = composingAfter(e.currentTarget) ?? composingInLink(e.currentTarget);
                      draft.compositionStart();
                    }}
                    onCompositionEnd={(e) => {
                      draft.compositionEnd();
                      if (composed.current?.(e.data)) draft.input();
                      composed.current = null;
                      wrapLooseLines(e.currentTarget);
                    }}
                    // Coming back to the text starts an undo step of its own; leaving it saves.
                    onFocus={() => draft.newStep()}
                    onBlur={() => void draft.flush()}
                    onKeyDown={onKeyDown}
                    // A click or a drag puts the caret where the author means it.
                    onPointerDown={endRetype}
                    onPaste={(e) => {
                      // Formatting the text can hold comes in with the words (headings, quotes, lists, bold, italic, links);
                      // anything else keeps only its words, and pictures come from the library. One undo step, either way.
                      e.preventDefault();
                      const now = getState().snapshot?.state ?? state;
                      const { clipboardData } = e;
                      if (root.current)
                        pasteClipboard(
                          root.current,
                          clipboardData.getData('text/html'),
                          clipboardData.getData('text/plain'),
                          now,
                          devUrl,
                          command,
                          (message) => toast(message, 'info'),
                          (words) => (root.current ? retypeWords(root.current, words) : null)
                        );
                    }}
                    // Image files from the desktop are imported and offered in the picture dialog, to go in where they were dropped,
                    // shown by a line between the blocks as they are dragged over the text. Words dragged keep the browser's own.
                    onDragOver={(e) => {
                      const el = root.current;
                      if (!el || !e.dataTransfer.types.includes('Files') || dialog || !picturesOn()) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      const { line } = dropPoint(el, e.clientY);
                      setDropLine((was) =>
                        was && was.top === line.top && was.left === line.left && was.width === line.width ? was : line
                      );
                    }}
                    onDragLeave={(e) => {
                      if (!root.current?.contains(e.relatedTarget as Node | null)) setDropLine(null);
                    }}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes('Files')) return;
                      setDropLine(null);
                      const el = root.current;
                      // Files the text can't take now (as its drag-over said) are the window's: it opens a folder (#4563).
                      if (!el || dialog || !picturesOn()) return;
                      e.preventDefault();
                      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
                      if (!paths.length) return;
                      const { at, before } = dropPoint(el, e.clientY);
                      void dropImages(paths, at, before);
                    }}
                    onClick={(e) => {
                      const fig = (e.target as HTMLElement).closest<HTMLElement>('figure.post-figure');
                      if (fig && root.current?.contains(fig)) openImage(fig);
                    }}
                  />
                  {dropLine && <div className="post-drop-line" aria-hidden="true" data-testid="post-drop-line" style={dropLine} />}
                  {/* The text's length, at the foot of the paper: read when reached, never announced as it changes. */}
                  {countWords && words !== null && <p className="post-word-count">{wordCountLabel(words)}</p>}
                </>
              )}
            </fieldset>
          </AutosaveFields>
        </article>
      </div>
      {surface === 'live' && liveRoute !== undefined && (
        <>
          {liveNote}
          <PostLiveFrame
            ref={liveRef}
            collection={collection}
            entry={entry}
            route={liveRoute}
            devUrl={devUrl}
            title={entry.title || `Untitled ${nounLower}`}
            hidden={hidden}
            writing={liveWriting}
          />
          {/* What is being typed on the page is not saved until it is left: said where a screen reader hears it. */}
          <span className="sr-only" role="status">
            {liveTyping
              ? `Typing in the ${LIVE_FIELD_NAMES[liveTyping]}. ${liveKeep(liveTyping)}`
              : liveDetailLabel
                ? `${liveDetailLabel} is in ${noun} details, beside the page.`
                : ''}
          </span>
        </>
      )}
      {reviewing && problem?.kind === 'changed' && (
        <SavedTextDialog
          noun={nounLower}
          body={postAt(state, post)?.body}
          state={state}
          devUrl={devUrl}
          onClose={() => setReviewing(false)}
          onKeepMine={() => (setReviewing(false), keepMine())}
          onUseSaved={() => (setReviewing(false), showSaved())}
        />
      )}
      {dialog?.kind === 'image' &&
        (() => {
          const images = Object.values(state.assets.assets).some((a) => a.kind === 'image');
          const lost = !!dialog.value.assetId && snap.missingAssets.some((m) => m.assetId === dialog.value.assetId && m.original);
          // Only a library picture can be placed: a figure pointing at a font or a document (assets.json edited by hand) is none.
          const ready =
            !!dialog.value.assetId &&
            Object.hasOwn(state.assets.assets, dialog.value.assetId) &&
            state.assets.assets[dialog.value.assetId]?.kind === 'image' &&
            !lost;
          return (
            <Modal
              title={dialog.fig ? 'Edit picture' : 'Add picture'}
              // The library and the picture chosen side by side (#6782), at one size whatever is chosen.
              wide={images}
              onClose={() => cancelDropped(dialog)}
              // Over a choice and words not yet in the text: only Cancel, Escape or the close button end it.
              dismissOnBackdrop={false}
              footer={
                <>
                  {dialog.fig && (
                    <button className="btn btn-danger" disabled={dialog.stale} onClick={() => removeImage(dialog)}>
                      Remove picture
                    </button>
                  )}
                  <span className="grow" />
                  <button className="btn" onClick={() => cancelDropped(dialog)}>
                    Cancel
                  </button>
                  {images && (
                    <button className="btn btn-primary" disabled={!ready || dialog.stale} onClick={() => applyImage(dialog)}>
                      {dialog.fig ? 'Update picture' : 'Add picture'}
                    </button>
                  )}
                </>
              }
            >
              {dialog.stale && (
                <p className="field-error post-dialog-stale" role="alert">
                  The {nounLower}’s text changed while this was open, and this picture is no longer in it. Cancel, then open the picture
                  again.
                </p>
              )}
              <PicturePicker
                state={state}
                devUrl={devUrl}
                missing={snap.missingAssets}
                value={dialog.value}
                altError={dialog.altError}
                tried={dialog.tried ?? 0}
                importing={importing !== null}
                onImport={(paths) => void importIntoDialog(paths)}
                // A description written, decorative turned on or another picture chosen settles what was asked.
                onChange={(value) =>
                  setDialog({
                    ...dialog,
                    value,
                    altError: dialog.altError && !value.decorative && !value.alt.trim() && value.assetId === dialog.value.assetId
                  })
                }
                onOpenAssets={() => {
                  setDialog(null);
                  setState({ leftTab: 'assets' });
                }}
                was={dialog.fig?.dataset.assetId ?? null}
                // What the picture is called under it waits, with its description, for a picture.
                caption={
                  <Field label="Caption" hint="Shown under the picture. Optional.">
                    <input
                      className="input"
                      value={dialog.caption}
                      maxLength={MAX_CAPTION}
                      onChange={(e) => setDialog({ ...dialog, caption: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' || isImeComposing(e)) return;
                        e.preventDefault();
                        if (ready) applyImage(dialog);
                      }}
                    />
                  </Field>
                }
              />
            </Modal>
          );
        })()}
      {dialog?.kind === 'images' && (
        <PostPicturesDialog
          pictures={dialog.pictures}
          unsaid={dialog.unsaid ?? []}
          tried={dialog.tried ?? 0}
          state={state}
          devUrl={devUrl}
          missing={snap.missingAssets}
          onChange={(pictures) => setDialog({ ...dialog, pictures })}
          onApply={() => applyImages(dialog)}
          onCancel={() => cancelDropped(dialog)}
        />
      )}
      {styleMenu.node}
      {moreToolsMenu.node}
      {tableMenu.node}
      {barMenu.node}
      {dialog?.kind === 'link' && (
        <LinkDialog
          dialog={dialog}
          state={state}
          self={post.entryId}
          home={post.collectionId}
          onChange={setDialog}
          onApply={applyLink}
          onCancel={cancelDialog}
          onRemove={removeLink}
        />
      )}
    </ImagePlaceContext.Provider>
  );
}

/** The text saved elsewhere, read only, to compare with the author's before choosing one (a conflict's note). */
function SavedTextDialog({
  noun,
  body,
  state,
  devUrl,
  onClose,
  onKeepMine,
  onUseSaved
}: {
  noun: string;
  body: RichText | undefined;
  state: ProjectState;
  devUrl: string | null;
  onClose: () => void;
  onKeepMine: () => void;
  onUseSaved: () => void;
}) {
  const uid = useId();
  const shown = useRef<HTMLDivElement>(null);
  const problem = articleProblem(body);
  useEffect(() => {
    if (shown.current && !problem && Array.isArray(body)) renderArticle(shown.current, body, state, devUrl);
  }, [body]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal
      title="The saved text"
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onUseSaved} disabled={!!problem}>
            Use the saved text
          </button>
          <button className="btn btn-primary" onClick={onKeepMine}>
            Replace with my text
          </button>
        </>
      }
    >
      <p className="post-review-note" id={`${uid}-note`}>
        This is the {noun}’s text as it was saved somewhere else. Use it instead of what you typed here, or replace it with yours.
      </p>
      {/* Focus opens on the text, to read, never on the button that replaces the author's: choosing is a deliberate Tab away. */}
      {problem ? (
        <p className="field-error" tabIndex={-1} data-autofocus>
          {problem}
        </p>
      ) : (
        <div
          ref={shown}
          className="post-body post-review"
          aria-label="The saved text"
          aria-describedby={`${uid}-note`}
          role="document"
          tabIndex={-1}
          data-autofocus
        />
      )}
    </Modal>
  );
}

/**
 * A picture from the library for the text, with what it shows for people who cannot see it. Nothing reaches the project
 * until the dialog's Add or Update: new pictures are added in Assets. The tiles are the other pickers' (Inspector.css
 * `.insp-pick-*`): the name under each picture, the chosen one raised, a picture whose file is gone an empty frame
 * marked Missing, and logos shown whole.
 */
/** Said of a picture taller than it is wide, which the post shows whole across its width. */
const TALL_NOTE = 'Shown whole across the post, so a picture this tall takes more of the page.';

function PicturePicker({
  state,
  devUrl,
  missing,
  value,
  altError,
  tried,
  importing,
  onChange,
  onOpenAssets,
  onImport,
  was,
  caption
}: {
  state: ProjectState;
  devUrl: string | null;
  missing: ProjectSnapshot['missingAssets'];
  value: ImageValue;
  /** The picture in the text now, when one is being changed: shown beside another chosen, to compare. */
  was?: string | null;
  /** The caption's field, under the picture's description. */
  caption?: React.ReactNode;
  altError?: boolean;
  tried: number;
  importing: boolean;
  onChange: (v: ImageValue) => void;
  onOpenAssets: () => void;
  onImport: (paths?: string[]) => void;
}) {
  const uid = useId();
  const [q, setQ] = useState('');
  const images = useMemo(
    () =>
      sortAssets(
        Object.values(state.assets.assets).filter((a) => a.kind === 'image'),
        'name'
      ),
    [state.assets]
  );
  const labels = useMemo(() => assetLabels(images), [images]);
  const terms = searchTerms(q);
  const needle = terms.join(' ');
  // The ID a same-named picture shows is searchable too.
  const shown = needle ? images.filter((a) => matchesSearch(a, terms, a.id)) : images;
  // The grid's one Tab stop: the tile moved to last, else the chosen one, else the first.
  const [active, setActive] = useState<string | null>(null);
  // The picture pointed at, and the one moved to with the keys: each previewed while it lasts, the pointer's first.
  const [point, setPoint] = useState<string | null>(null);
  const [keyed, setKeyed] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // Escape with words in the search clears it, from anywhere in the dialog, and keeps the choice; the next one closes.
  const typed = useRef(q);
  typed.current = q;
  useEffect(() => {
    const dialog = root.current?.closest<HTMLElement>('.modal');
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !typed.current || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      setQ('');
      search.current?.focus();
    };
    dialog.addEventListener('keydown', onKey, true);
    return () => dialog.removeEventListener('keydown', onKey, true);
  }, []);
  // Add or Update pressed with nothing said about the picture: to the description, each time.
  useEffect(() => {
    if (altError) document.getElementById(`${uid}-alt`)?.focus();
  }, [tried]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // A picture already in the text opens with its tile in view.
    grid.current?.querySelector<HTMLElement>('.insp-pick-tile.current')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const [over, setOver] = useState(false);
  const isFileDrag = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      // One import at a time: a file let go meanwhile is not taken, and the cursor says so.
      e.dataTransfer.dropEffect = importing ? 'none' : 'copy';
      if (!over) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      if (importing) return;
      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
      if (paths.length) onImport(paths);
    }
  };
  const importButton = (
    <button
      type="button"
      className="btn btn-sm post-picker-import"
      aria-disabled={importing || undefined}
      onClick={() => !importing && onImport()}
    >
      <Plus aria-hidden="true" /> {importing ? 'Adding…' : 'Import…'}
    </button>
  );
  if (!images.length)
    return (
      <div className={`post-picker-empty${over ? ' drop-over' : ''}`} ref={root} {...dropProps}>
        <ImageOff aria-hidden="true" />
        <p>No pictures in the library yet. Import one, or drop an image file here.</p>
        {importButton}
        <button className="btn btn-sm" onClick={onOpenAssets}>
          Open Assets
        </button>
      </div>
    );
  const damage = (id: string) => missing.find((m) => m.assetId === id);
  const chosen =
    value.assetId && Object.hasOwn(state.assets.assets, value.assetId) && state.assets.assets[value.assetId]?.kind === 'image'
      ? state.assets.assets[value.assetId]
      : undefined;
  const nameOf = (id: string) => labels.get(id)?.label ?? state.assets.assets[id]?.name ?? 'Picture';
  const pick = (id: string) => {
    // A picture whose file is gone can't go into the text; repaired in Assets, it can.
    if (id === value.assetId || damage(id)?.original) return;
    const a = state.assets.assets[id];
    // A description written for another picture is not this one's: the new picture's suggestion, else none.
    onChange({ assetId: id, alt: a.altSuggestion ?? '', ...(value.decorative ? { decorative: true } : {}) });
  };
  const roving = shown.some((a) => a.id === active)
    ? active
    : shown.some((a) => a.id === value.assetId)
      ? value.assetId
      : (shown[0]?.id ?? null);
  const chosenLost = !!chosen && !!damage(chosen.id)?.original;
  // The picture shown large beside the library (#6782): the one pointed at or moved to while the pointer or focus is in
  // the library, else the one chosen. Looking chooses nothing.
  const look = point ?? keyed;
  // Only a picture the search still shows, so a search that hides it puts the chosen one back.
  // Nor one whose file is missing, which the large preview could only show as a blank.
  const looked = look && look !== value.assetId && !damage(look) ? shown.find((a) => a.id === look) : undefined;
  const big = looked ?? chosen;
  const before = was && was !== value.assetId && Object.hasOwn(state.assets.assets, was) ? state.assets.assets[was] : undefined;
  const tall = !!big && (ratioOf(big) ?? 1) < 0.9;
  return (
    <div
      className={`post-picker split${over ? ' drop-over' : ''}`}
      ref={root}
      {...dropProps}
      // The pointer gone from the picker, the large picture goes back to the one the keys are on, else the one chosen;
      // crossing to the large one keeps it, so it can be looked at closely.
      onPointerLeave={() => setPoint(null)}
    >
      <div className="post-picker-library">
        <div className="post-picker-find">
          {(images.length > 6 || q) && (
            <>
              <Search aria-hidden="true" />
              <input
                ref={search}
                type="search"
                className="input with-icon"
                placeholder={`Search ${images.length} pictures`}
                aria-label="Search pictures"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </>
          )}
          {importButton}
        </div>
        {shown.length > 0 ? (
          <div
            ref={grid}
            className="post-picker-grid"
            role="listbox"
            aria-label="Library pictures"
            aria-invalid={chosenLost || undefined}
            aria-describedby={chosenLost ? `${uid}-lost` : undefined}
            // One stop for Tab. The arrow keys move, Up and Down by a row of the grid; Enter, Space or a click chooses, so
            // looking through the pictures never replaces a description already written.
            onKeyDown={(e) => {
              const tiles = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
              const from = tiles.indexOf(document.activeElement as HTMLButtonElement);
              if (from < 0 || e.altKey || e.metaKey || e.ctrlKey) return;
              const across = getComputedStyle(e.currentTarget).gridTemplateColumns.split(' ').length || 1;
              const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across }[e.key];
              // Up from the first row and Down from the last stay put; Down into a shorter last row lands on its last picture.
              const edge =
                (e.key === 'ArrowUp' && from < across) ||
                (e.key === 'ArrowDown' && Math.floor(from / across) === Math.floor((tiles.length - 1) / across));
              const to =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? tiles.length - 1
                    : step === undefined
                      ? -1
                      : edge
                        ? from
                        : Math.min(tiles.length - 1, Math.max(0, from + step));
              if (to < 0) return;
              e.preventDefault();
              setActive(shown[to].id);
              tiles[to].focus();
            }}
            // Coming back with Tab lands on the chosen picture again, not the last one looked at.
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) (setActive(null), setKeyed(null));
            }}
          >
            {shown.map((a) => {
              const hurt = damage(a.id);
              const current = a.id === value.assetId;
              const blocked = !!hurt?.original && !current;
              const label = nameOf(a.id);
              const why = hurt
                ? hurt.original
                  ? 'its file is missing, so repair it in Assets first'
                  : `some of its smaller copies are ${copiesWrong(hurt)}`
                : '';
              const whole = fitFor(a).contain;
              return (
                <Tooltip
                  key={a.id}
                  label={label}
                  state={why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}` : undefined}
                  skip={why ? undefined : untruncated}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={current}
                    aria-disabled={blocked || (current && !!hurt?.original) || undefined}
                    aria-label={label}
                    tabIndex={a.id === roving ? 0 : -1}
                    data-autofocus={current || undefined}
                    className={`insp-pick-tile${current ? ' current' : ''}${hurt ? ' missing' : ''}`}
                    // A key press takes the preview over from a pointer resting on another picture: Enter uses this one.
                    onFocus={() => (setActive(a.id), setKeyed(a.id), setPoint(null))}
                    onPointerEnter={() => setPoint(a.id)}
                    // A tall picture takes more of the post than its tile suggests: said as the tile is reached.
                    aria-description={(ratioOf(a) ?? 1) < 0.9 ? TALL_NOTE : undefined}
                    onClick={() => pick(a.id)}
                  >
                    {/* A picture whose file is gone is an empty frame, as in Assets, never a faded memory of it. */}
                    {hurt?.original || !devUrl ? (
                      <span className="insp-pick-frame" aria-hidden="true">
                        <ImageOff />
                      </span>
                    ) : (
                      <AssetImage
                        key={missingKey({ missingAssets: missing }, a.id)}
                        asset={a}
                        devUrl={devUrl}
                        cover={!whole}
                        className={whole ? 'contain' : undefined}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    <span className="insp-pick-name" aria-hidden="true">
                      {labels.get(a.id)?.name ?? a.name}
                    </span>
                    {/* Another picture has this name: its ID tells them apart. */}
                    {labels.get(a.id)?.label !== labels.get(a.id)?.name && (
                      <span className="ellipsis insp-pick-id" aria-hidden="true">
                        {a.id}
                      </span>
                    )}
                    {hurt && (
                      <span className="insp-pick-gone" aria-hidden="true">
                        <TriangleAlert /> {hurt.original ? 'Missing' : `Copy ${copiesWrong(hurt)}`}
                      </span>
                    )}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ) : (
          <div className="post-picker-nomatch">
            <p>No pictures match “{q.trim()}”.</p>
            <button
              className="btn btn-sm"
              onClick={() => {
                setQ('');
                search.current?.focus();
              }}
            >
              Clear search
            </button>
          </div>
        )}
        <p className="post-picker-drop-hint">
          <Upload aria-hidden="true" /> Or drop an image file here to use it.
        </p>
      </div>
      <p className="sr-only" role="status">
        {needle ? `${shown.length} of ${images.length} pictures` : ''}
      </p>
      {/* Going to the fields to write about the chosen picture puts it back in the preview. */}
      <div className="post-picker-detail" onFocus={() => setPoint(null)}>
        <p className="post-picker-detail-label">{looked ? 'Looking at' : chosen ? 'Chosen' : 'No picture chosen yet'}</p>
        {big ? (
          <>
            <PictureFit asset={big} devUrl={devUrl} frame={null} />
            <p className="post-picker-detail-name">
              <span>{nameOf(big.id)}</span>
              {big.width && big.height ? <span className="post-picker-detail-size">{`${big.width} × ${big.height} pixels`}</span> : null}
            </p>
            <p className="post-picker-detail-note">{tall ? TALL_NOTE : fitNote(big, null, false)}</p>
          </>
        ) : (
          <div className="post-picker-detail-empty">Choose a picture to see it as the post will show it.</div>
        )}
        {/* Kept while a picture is chosen, so looking moves nothing: while another is looked at, the one chosen, whose
            description the fields below hold; while one replaces the picture in the post, that one, to compare. */}
        {chosen && (
          <div className="insp-fit-now post-picker-compare">
            {looked || before ? (
              <>
                <FramedThumb asset={looked ? chosen : before!} devUrl={devUrl} frame={null} />
                <span className="insp-fit-now-text">
                  <span className="insp-fit-now-label">{looked ? 'Chosen for the post' : 'In the post now'}</span>
                  <span className="insp-fit-now-name">{nameOf((looked ? chosen : before!).id)}</span>
                </span>
              </>
            ) : (
              <span className="insp-fit-now-hint">
                Point at another picture, or move to one with the arrow keys, to compare it with this one.
              </span>
            )}
          </div>
        )}
        {chosenLost && (
          <div className="post-picker-lost">
            <p className="field-error" id={`${uid}-lost`}>
              {nameOf(chosen.id)} is missing its file. Repair it in Assets, or choose another picture.
            </p>
            <button className="btn btn-sm" onClick={onOpenAssets}>
              Open Assets
            </button>
          </div>
        )}
        {/* What the picture shows belongs to a chosen picture: the fields wait for one. */}
        {chosen && !value.decorative && (
          <Field
            label="Alt text"
            controlId={`${uid}-alt`}
            error={altError ? 'Describe what the picture shows, or turn on Decorative image.' : undefined}
            hint={
              value.alt.trim()
                ? 'What the picture shows, for people who cannot see it.'
                : 'Describe what the picture shows for people who cannot see it, or turn on Decorative image.'
            }
          >
            <textarea
              id={`${uid}-alt`}
              className="textarea post-picture-alt"
              rows={2}
              maxLength={TEXT_LIMITS.imageAlt}
              value={value.alt}
              onChange={(e) => onChange({ ...value, alt: e.target.value })}
            />
          </Field>
        )}
        {chosen && (
          <SwitchRow
            checked={!!value.decorative}
            // The description is kept while decorative is on, so turning it off brings it back (see richtext).
            onChange={(on) => onChange({ ...value, ...(on ? { decorative: true } : { decorative: undefined }) })}
            label="Decorative image"
            hint={
              value.decorative
                ? 'Screen readers skip it. Turn this off to use its alt text again.'
                : 'Turn on if the picture is just decoration, or only repeats what the text says.'
            }
          />
        )}
        {chosen && caption}
      </div>
    </div>
  );
}

/**
 * A link control marking its saved destination gone (a section, an entry, a collection's index): nothing typed in the
 * post would change it, so it never counts as text the post could not save.
 */
const SAVED_DESTINATION = '.insp-link-row, [data-link-gone]';

/**
 * Whether the words chosen for a link are all in links that open a new tab (the one at the caret, with none chosen):
 * words beside such a link, or in one that does not, keep a new link to the tab it opens in.
 */
function opensNewTab(root: HTMLElement, range: Range): boolean {
  if (range.collapsed) {
    const at = range.startContainer;
    const a = (at instanceof Element ? at : at.parentElement)?.closest('a[href]');
    return !!a && root.contains(a) && a.getAttribute('target') === '_blank';
  }
  let linked = false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!coveredText(range, t).trim()) continue;
    const a = t.parentElement?.closest('a[href]');
    if (!a || !root.contains(a) || a.getAttribute('target') !== '_blank') return false;
    linked = true;
  }
  return linked;
}

/** Words shown inside a sentence: the start of a long run, ellipsised. */
const quoteWords = (text: string, max = 48) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/**
 * Where a link in the text goes: a page, another entry, a collection's index or a web address (an email or phone
 * address typed there too), named as the Inspector's link editor names them. What is wrong is said under the field it
 * is about, and Cancel puts the caret back where it was.
 */
function LinkDialog({
  dialog,
  state,
  self,
  home,
  onChange,
  onApply,
  onCancel,
  onRemove
}: {
  dialog: Extract<Dialog, { kind: 'link' }>;
  state: ProjectState;
  self: string;
  home: string;
  onChange: (d: Dialog) => void;
  onApply: (d: Extract<Dialog, { kind: 'link' }>) => void;
  onCancel: (d: Extract<Dialog, { kind: 'link' }>) => void;
  onRemove: (d: Extract<Dialog, { kind: 'link' }>) => void;
}) {
  const uid = useId();
  const form = useRef<HTMLDivElement>(null);
  const posts = linkablePosts(state, self);
  // A scheduled entry is marked until its time (#6021).
  useScheduleTick();
  // Entries by collection, the one being written in first, then by name: a title alone can belong to either.
  const groups = [...new Set(posts.map((p) => p.collectionId))]
    .sort((a, b) =>
      a === home ? -1 : b === home ? 1 : state.collections[a].settings.name.localeCompare(state.collections[b].settings.name)
    )
    .map((id) => ({ id, name: state.collections[id].settings.name, posts: posts.filter((p) => p.collectionId === id) }));
  const indexes = linkIndexes(state);
  // A change clears only what it could have put right: the words their error, a destination its own; the new tab and
  // what the link tells search engines neither.
  const set = (p: Partial<typeof dialog>, clears: Array<keyof LinkError> = []) => {
    const error = dialog.error && { ...dialog.error };
    for (const k of clears) if (error) delete error[k];
    onChange({ ...dialog, ...p, error: error && (error.text || error.dest) ? error : undefined });
  };
  const needsWords = !hasWords(dialog.range);
  const words = needsWords ? '' : quoteWords(dialog.range!.toString());
  const err = (at: keyof LinkError) => dialog.error?.[at];
  const entry = posts.find((p) => p.id === dialog.entry);
  // A page a redesign left behind is said as such, under a choice still to make (dialog.lost).
  const pageGone = !dialog.lost && !!dialog.page && !Object.hasOwn(state.pages, dialog.page);
  const due = entry && linkableDue(entry, state.site.language);
  // A kind with nothing to choose (no other entry, no index on the website) has no link to apply.
  const nothing = (dialog.to === 'post' && !posts.length) || (dialog.to === 'index' && !indexes.length);
  const mailOrPhone = dialog.to === 'url' && /^(mailto|tel):/i.test(dialog.url.trim());
  // Only a web address or a download is counted: an address the site has a page for (its RSS feed, the store) is not, as applying says.
  const typed =
    dialog.to === 'url' && dialog.url.trim()
      ? linkFromTarget(
          /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]\S*)?$/i.test(dialog.url.trim()) ? `https://${dialog.url.trim()}` : dialog.url.trim(),
          state.pages,
          false,
          undefined,
          {},
          linkRoutes(state)
        )
      : null;
  const counts = !dialog.url.trim() || typed?.type === 'url' || typed?.type === 'document';
  // A download is saved by the browser, never opened in a tab; a file opened in the browser (#6192) may open one.
  const file = typed?.type === 'document' ? typed : null;
  const download = !!file && !file.open;
  // A failed Apply puts focus on the field that says what is wrong.
  const tried = useRef(0);
  const apply = () => {
    tried.current++;
    onApply(dialog);
  };
  // A failed Apply, and only that, puts focus on the first field that says what is wrong.
  const focused = useRef(0);
  useEffect(() => {
    if (!dialog.error || focused.current === tried.current) return;
    focused.current = tried.current;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [dialog.error]);
  const kinds: Array<{ value: typeof dialog.to; label: string }> = [
    { value: 'page', label: 'Page' },
    { value: 'post', label: 'Entry' },
    // Offered with no index to link to, so the note under it can say how to make one.
    { value: 'index', label: 'Collection index' },
    { value: 'url', label: 'Web address' }
  ];
  return (
    <Modal
      title={dialog.editing ? 'Edit link' : 'Add link'}
      onClose={() => onCancel(dialog)}
      // Over a link not yet in the text: only Cancel, Escape or the close button end it.
      dismissOnBackdrop={false}
      footer={
        <>
          {dialog.editing && (
            <button className="btn btn-danger" onClick={() => onRemove(dialog)}>
              <Unlink aria-hidden="true" />
              Remove link
            </button>
          )}
          <span className="grow" />
          <button className="btn" onClick={() => onCancel(dialog)}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={nothing} onClick={apply}>
            {dialog.editing ? 'Update link' : 'Add link'}
          </button>
        </>
      }
    >
      {/* Not a form: its switch and segments are buttons, and a button in a form submits it. Enter is handled here. */}
      <div
        ref={form}
        className="post-link-form"
        // Enter in a field applies, as the footer's button does; Space still ticks a box.
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          if (e.key !== 'Enter' || isImeComposing(e) || !(t instanceof HTMLInputElement) || t.type === 'checkbox') return;
          e.preventDefault();
          if (!nothing) apply();
        }}
      >
        {needsWords && (
          <Field label="Link text" controlId={`${uid}-text`} error={err('text')}>
            <input
              id={`${uid}-text`}
              className="input"
              data-autofocus
              value={dialog.text}
              onChange={(e) => set({ text: e.target.value }, ['text'])}
            />
          </Field>
        )}
        <ChoiceField
          label={words ? <>Link “{words}” to</> : 'Link to'}
          full
          value={dialog.to}
          options={kinds}
          onChange={(to) => to !== dialog.to && set({ to }, ['dest'])}
        />
        {dialog.to === 'page' && (
          <Field
            label="Page"
            controlId={`${uid}-page`}
            error={
              pageGone ? `This page no longer exists. Choose another page${dialog.editing ? ', or remove the link' : ''}.` : err('dest')
            }
            hint={
              dialog.section?.page === dialog.page
                ? `Goes to its #${dialog.section.id} section.`
                : dialog.lost
                  ? `This link went to “${dialog.lost.title}” at ${dialog.lost.route} before the redesign. The website shows its words without a link until you choose a page.`
                  : undefined
            }
            extra={
              !pageGone && dialog.section?.page === dialog.page ? (
                <button type="button" className="btn btn-sm btn-ghost post-link-top" onClick={() => set({ section: null })}>
                  Go to the top instead
                </button>
              ) : undefined
            }
          >
            <select
              id={`${uid}-page`}
              className="select"
              value={pageGone ? '' : dialog.page}
              onChange={(e) => set({ page: e.target.value, ...(e.target.value !== dialog.page ? { section: null } : {}) }, ['dest'])}
            >
              {pageGone ? (
                <option value="" disabled>
                  Missing page
                </option>
              ) : (
                !Object.hasOwn(state.pages, dialog.page) && <option value="">Choose a page…</option>
              )}
              {state.site.pageOrder
                .filter((id) => Object.hasOwn(state.pages, id))
                .map((id) => (
                  <option key={id} value={id}>
                    {isDraftPage(state, state.pages[id]) ? 'Draft: ' : ''}
                    {state.pages[id].title} ({state.pages[id].route})
                  </option>
                ))}
            </select>
          </Field>
        )}
        {dialog.to === 'post' &&
          (posts.length ? (
            <Field
              label="Entry"
              controlId={`${uid}-post`}
              error={err('dest')}
              hint={entry ? (due ? `In ${entry.collection}. ${due}` : `In ${entry.collection}`) : undefined}
            >
              <select
                id={`${uid}-post`}
                className="select"
                value={entry ? dialog.entry : ''}
                onChange={(e) => set({ entry: e.target.value }, ['dest'])}
              >
                {/* A linked entry that is gone, or has no page now, is not shown as another title. */}
                {!entry && (
                  <option value="" disabled>
                    Choose an entry…
                  </option>
                )}
                {groups.map((g) => (
                  <optgroup key={g.id} label={g.name}>
                    {g.posts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {linkableLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
          ) : (
            <p className="post-link-none">There is no other entry to link to yet. Link to a page or a web address instead.</p>
          ))}
        {dialog.to === 'index' &&
          (indexes.length ? (
            <Field label="Collection" controlId={`${uid}-index`} error={err('dest')}>
              <select
                id={`${uid}-index`}
                className="select"
                value={indexes.some((x) => x.id === dialog.index) ? dialog.index : ''}
                onChange={(e) => set({ index: e.target.value }, ['dest'])}
              >
                {!indexes.some((x) => x.id === dialog.index) && (
                  <option value="" disabled>
                    Choose a collection…
                  </option>
                )}
                {indexes.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.route})
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p className="post-link-none">
              No collection has an index on the website to link to. Turn one on in its collection’s settings, or link to a page.
            </p>
          ))}
        {dialog.to === 'url' && (
          <Field label="Web address" controlId={`${uid}-url`} error={err('dest')} hint="Or an email (mailto:) or phone (tel:) address.">
            <input
              id={`${uid}-url`}
              className="input"
              placeholder="https://example.com"
              spellCheck={false}
              value={dialog.url}
              onChange={(e) => set({ url: e.target.value }, ['dest'])}
            />
          </Field>
        )}
        {dialog.to === 'url' && file && (
          <SwitchRow
            checked={!!file.open}
            onChange={(open) => set({ url: linkToTarget(documentMode(file, open), state.pages) }, ['dest'])}
            label={OPEN_FILE_LABEL}
          />
        )}
        {/* An email or a call opens its own app, and goes to no site to say anything about. */}
        {!nothing && !mailOrPhone && !download && (
          <SwitchRow checked={dialog.newTab} onChange={(newTab) => set({ newTab })} label="Open in a new tab" />
        )}
        {dialog.to === 'url' && !mailOrPhone && <LinkRelControls value={dialog.rel} onChange={(rel) => set({ rel })} />}
        {dialog.to === 'url' && !mailOrPhone && counts && (
          <LinkCountControls value={dialog.count} live site={state.site} words={dialog.text} onChange={(count) => set({ count })} />
        )}
      </div>
    </Modal>
  );
}

/**
 * A post's Search & sharing settings, under Open in SEO view, where its previews are (#708), with Write or Improve
 * with AI on its search title and description (#3109). The title and description meters, and those actions, follow
 * what is typed before it is saved. Its own component, so typing re-renders only this, not the writer.
 */
function PostSearchSettings({
  state,
  post,
  collection,
  entry,
  update,
  off,
  hidden
}: {
  state: ProjectState;
  post: PostRef;
  collection: Collection;
  entry: EntryDoc;
  update: (fields: Record<string, unknown>, label: string) => unknown;
  off?: boolean;
  hidden: boolean;
}) {
  const seoScope = entrySeoSummary(state, post.collectionId, entry);
  const seoSubject = useMemo<SeoSubject>(
    () => ({ kind: 'entry', collectionId: post.collectionId, entryId: post.entryId }),
    [post.collectionId, post.entryId]
  );
  const { typed: seoTyped, on: seoOn } = useTypedSeo(subjectKey(seoSubject));
  // Put away, what the meters read is worked out from the project as the writer last showed it (lib/hideable): where
  // the post is published is read from the whole website. The fields stay live (the SEO view and Publish read what they
  // hold), without their AI actions, which act on the writer in front.
  const seen = useShownValue(state, hidden);
  const { doc: seoDoc } = useDocumentPreview(seen, seoSubject, seoTyped);
  const ai = useMemo(() => (hidden || off ? undefined : { typed: seoTyped, from: 'inline' as const }), [hidden, off, seoTyped]);
  return (
    <div className="post-details post-seo">
      <Section id="post-seo" title="Search & sharing" scope={seoScope} level={LEVEL} defaultOpen={false} remember={false} keepMounted>
        <fieldset className="post-fieldset" disabled={off}>
          <div className="post-fields">
            <Hideable hidden={hidden}>
              <SeoInlineActions subject={seoSubject} />
            </Hideable>
            <PostSearchFields
              state={state}
              collection={collection}
              entry={entry}
              doc={seoDoc}
              on={seoOn}
              save={(edit) => update(edit.fields, edit.label)}
              ai={ai}
            />
          </div>
        </fieldset>
      </Section>
    </div>
  );
}

/**
 * The language an entry is in (its collection's) and its versions in other languages (#2126): entries of collections in
 * other languages, linked so each page names the others for search engines and the language switcher leads between them.
 */
function PostTranslations({
  state,
  collection,
  entry,
  off
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  off?: boolean;
}) {
  const uid = useId();
  const own = collectionLanguage(state, collection.settings);
  const group = translationGroup(entry);
  const peers = group ? entryTranslationMembers(state, group).filter((m) => m.entry.id !== entry.id) : [];
  const languageOf = (c: Collection) => languageName(collectionLanguage(state, c.settings));
  // Entries with pages of their own in another language than this one's and its versions': one version a language.
  const taken = new Set([languageKey(own), ...peers.map((p) => languageKey(collectionLanguage(state, p.collection.settings)))]);
  const candidates = Object.keys(state.collections)
    .sort()
    .map((id) => state.collections[id])
    // A synced entry is its source's: nothing here links it.
    .filter(
      (c) =>
        c.settings.id !== collection.settings.id &&
        hasDetailPages(c.settings) &&
        !isSyncedCollection(c.settings) &&
        !taken.has(languageKey(collectionLanguage(state, c.settings)))
    )
    .flatMap((c) => orderedEntries(c).map((e) => ({ collection: c, entry: e })));
  const link = (to: string | null, collectionId: string, entryId: string, label: string) =>
    void applyOps([{ type: 'entry.update', collectionId, entryId, linkTranslationTo: to }], label);
  const scope = peers.length ? `${languageName(own)} with ${peers.length} translation${peers.length === 1 ? '' : 's'}` : languageName(own);
  // A site in one language has nothing to link here (no versions, no entry in another language): the heading would
  // only repeat its collection's language, a row of chrome above the text with nothing behind it.
  if (!peers.length && !candidates.length) return null;
  return (
    <div className="post-details post-translations">
      <Section id="post-translations" title="Language" scope={scope} level={LEVEL} defaultOpen={false}>
        <fieldset className="post-fieldset" disabled={off}>
          <div className="post-fields">
            <p className="field-hint">
              In {languageName(own)}, as the {collection.settings.name} collection is. Its settings change the language.
            </p>
            {peers.map((p) => (
              <div key={p.entry.id} className="post-translation">
                <span>
                  {p.entry.title} in {languageOf(p.collection)} ({p.collection.settings.name})
                </span>
                {/* A synced version is its source's: this entry leaves the set instead. */}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    isSyncedCollection(p.collection.settings)
                      ? link(null, collection.settings.id, entry.id, 'Unlink its translations')
                      : link(null, p.collection.settings.id, p.entry.id, `Unlink “${p.entry.title}”`)
                  }
                >
                  {isSyncedCollection(p.collection.settings) ? `Unlink this ${entryNounLower(collection)} from all` : 'Unlink'}
                </button>
              </div>
            ))}
            {candidates.length > 0 && (
              <Field label={peers.length ? 'Link another translation' : 'Translation of'} controlId={`${uid}-translation`}>
                <select
                  id={`${uid}-translation`}
                  className="select"
                  value=""
                  onChange={(e) => e.target.value && link(e.target.value, collection.settings.id, entry.id, 'Link a translation')}
                >
                  <option value="">Choose an entry…</option>
                  {candidates.map((c) => (
                    <option key={c.entry.id} value={c.entry.id}>
                      {c.entry.title} in {languageOf(c.collection)} ({c.collection.settings.name})
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        </fieldset>
      </Section>
    </div>
  );
}
