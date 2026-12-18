/** Everything the editor's store holds, field by field, and what each is for. */
import type { CanvasConversation } from '../lib/canvas-branch';
import type { OpenRetry } from '../lib/damaged-project';
import type { ContentPicked, ContentScope } from '../lib/content-scope';
import type { HostingProviderId } from '@shared/hosting';
import type { PostSort } from '../lib/posts';
import type {
  AppSettings,
  SiteSettingsGroup,
  DamagedProject,
  ChatContext,
  ChatCopiedComponent,
  ChatEditScope,
  ChatMode,
  Conversation,
  LiveHostState,
  LivePresence,
  PostImportKind,
  PostReadProgress,
  PackRefusal,
  ProjectSnapshot,
  ProviderStatus,
  RemoteAi,
  RemotePresence,
  RemoteState,
  RunState,
  RunStatus,
  RuntimeState
} from '@shared/api';
import type { LiveNotes } from '@shared/live/notes';
import type { HostThemeInstall, HostThemes } from '../lib/host-themes';
import type { ChosenDesign } from '../lib/design-gallery-state';
import type { CommentPinsState } from '@shared/comment-pins';
import type { FirstStepsRecord } from '@shared/first-steps';
import type { PersonalizeRecord } from '@shared/personalize';
import type { ElementRef, OwnerRef, StyleScope, StyleState } from '@shared/types';
import type { SeoFilter, SeoViewSubject } from '../lib/seo-view';
import type { ViewAs } from '../lib/view-as-snapshot';
import type { CentreWorkspace } from '../lib/workspace';
import type { AssetSort } from '@shared/asset-order';
import type { SerpView } from '../lib/serp-page';
import type { ColumnGridSettings, SiteGrid } from '../lib/column-grid';
import type { ChatDraftSettings, ChatDrafts, ChatImages, ChatScreenshots, ChatTextFiles } from '../lib/chatDrafts';
import type { ChatQueue } from '../lib/chat-queue-state';
import type { ChatModel } from '../lib/chatModel';
import type { RevealedItem, TypedText } from '../lib/reveal';
import type { AltReviewRecord } from '../lib/alt-review-saved';
import type { CarriedAlt } from '../lib/carried-alts';
import type { StyleCopy } from '../lib/style-copy';
import type { LayerSet } from '../lib/layer-set';
import type { ElementLockClaim } from '../lib/element-lock';
import type { SlotTarget } from '@shared/slot-target';
import type { PostRef } from '../lib/posts';
import type { CanvasDraftOffer } from '../lib/canvas-drafts';
import type { PreviewPanels } from '../lib/preview-panels';
import type { PageRoom } from '../lib/page-room';
import type { FocusWriting } from '../lib/focus-writing';
import type { ContentRequest, ContentReturn } from '../lib/entry-source';
import type { ImportPlatformId } from '@shared/import-routes';
import type { PendingConnect } from '../lib/connect-pending';
import type { NewEntryDraft } from '../lib/new-entry';
import type { HostingRunView } from '../lib/hosting-run';
import type { DestinationRunView } from '../lib/destination-run';
import type { PagePlaces } from '../lib/page-place';
import type { TemplateMode } from '@shared/template-view';
import type { DefinitionMode } from '@shared/studio';
import type { ChatFocusRequest } from '../lib/page-start';
import type { ChatCodeAdd, ChatCodeFocus } from '../lib/chatCodeHandoff';
import type { RelayClock } from '../lib/live-session';
import type { ShopView } from '@shared/shop-view';
import type { CompletedResponsiveCheck } from '@shared/responsive-check';
import type {
  ComparisonList,
  PostTextAt,
  ImportToolRequest,
  PreviewScheme,
  LeftTab,
  RightTab,
  Modal,
  Toast,
  LiveNotice,
  NotesFocusRequest,
  RemoteAiDraft,
  RunEnd,
  CanvasRecordingState,
  SampleSpot,
  InspectorFocus,
  HeldEdit,
  UnsentCard,
  AiOutcome,
  RenameOffer,
  DetailDepartureOffer
} from './types';

export interface State {
  screen: 'welcome' | 'editor';
  /** A recent project being opened straight from Welcome: the window shows the editor's outline from the click until the
   *  project's snapshot arrives (or the open is refused, needs trust or fails, and Welcome comes back). `id` tells one
   *  attempt from the next, so a late answer to one never ends another. */
  openingProject: { id: number; name: string } | null;
  /**
   * A project that was not opened because one of its files is damaged (#2151), said in its own dialog, with how to open
   * it again once it is restored from a saved version (#3837): as the request that found it damaged opens projects.
   */
  damagedProject: (DamagedProject & { reopen?: (dir: string) => void; retry?: OpenRetry }) | null;
  /** A project restored from a saved version (#3837) after the editor that asked for it was closed for the repair: Welcome opens it. */
  repairedOpen: { dir: string; retry?: OpenRetry } | null;
  /**
   * A WordPress site a new project was made from on Welcome (#3698), whose import review opens once that project is open:
   * its file, and the opening the creation made, the only one that takes it; `reading` while it is read.
   */
  wordpressImport: { path: string; opening: string; reading?: true; kind?: 'static-site' } | null;
  /**
   * A project made from Welcome's guide to other platforms (#5458): it opens on Import at that platform, its ways in
   * shown, once its editor is free (lib/wordpress-start.ts usePlatformStart).
   */
  platformStart: { opening: string; platform: ImportPlatformId } | null;
  /**
   * The service Import chose to connect before a collection could take it (#6235): the next connection opened in Content
   * starts at it (lib/connect-pending.ts).
   */
  pendingConnect: PendingConnect | null;
  /** The Recent projects entry that dialog last removed, for Welcome to read its list again. */
  removedRecent: { dir: string } | null;
  /** When the opening on its way began (performance.now()): the click on a recent project, or the project's arrival for
   *  any other open. The one loading sign shows only once the wait has run past a moment (EditorSkeleton). */
  openingSince: number | null;
  /** The canvas is outlining this opening's first page while its preview starts and the page loads (Canvas): the
   *  opening's one loading sign, which the status bar and the announcements leave to it. */
  openingPage: boolean;
  /** The canvas shows the project's first page as it last rendered, kept from its last opening, in the outline's place (#1766). */
  keptPageShown: boolean;
  /** Whether the theme catalogue has arrived and is registered; theme packs found at startup but refused, and where a
   *  person installs packs. */
  /** The theme catalogue's state: loaded, what was refused, where themes are installed, and the development folders (#3781). */
  packs: { ready: boolean; refused: PackRefusal[]; userDir: string; devDirs: string[] };
  snapshot: ProjectSnapshot | null;
  /**
   * View as (#5206): the role the author views the editor as, for one opening of the project, on this computer only and
   * never saved; null for the author's own editor. `snapshot` is then the project as that role's editor shows it
   * (lib/view-as-snapshot.ts), made again from the author's own as each change lands.
   */
  viewAs: ViewAs | null;
  runtime: RuntimeState;
  settings: AppSettings | null;
  /** Settings changes still being saved. A message sent meanwhile would name the model from before (#954). */
  settingsSaving: number;
  /**
   * Settings changes sent that turn AI features off, counted as they are sent: main stops AI work at once, before the
   * editor's settings say so, and an off and on again saved together may both answer on.
   */
  aiTurnedOff: number;
  providers: ProviderStatus[];
  pageId: string | null;
  /**
   * A page just gone to, for Pages to bring out of any collapsed page it is under, then clear: asked even when that page
   * is the one already open, and kept until Pages is there to answer. `opening` is the project's (its workspaceKey).
   */
  /** `find`: a page just made, whose row a find in Pages would hide, clears it (#4164). */
  pageReveal: { opening: string; pageId: string; find?: true } | null;
  /**
   * A version of a page opened from another's Translation review to compare (#5927): `from` is the page under review,
   * `source` the version opened. While the source is open, Page settings offers the way back to the review; choosing
   * any other page ends it. `arriving` until Page settings has handed the way back focus, once. `list` is where its row
   * was, on the page under review, for focus to return to (#6091).
   */
  translationCompare: { from: string; source: string; list: ComparisonList; arriving?: true } | null;
  /** Bring these index settings into view in Pages, even when a find or a fold hid them. */
  indexReveal: { opening: string; collectionId: string } | null;
  /** The listing just chosen, while its route is getting ready. The old page is still where Edit returns. */
  openingIndex: { route: string } | null;
  /** The post open in the Posts workspace (shown while the Posts panel is), kept while other panels are. */
  post: PostRef | null;
  /**
   * The collection the Content list was last turned to, kept while other panels are; null until it is. An open entry's
   * collection is shown before it, and with neither, the blog or else the first. Everything that names the collection
   * shown reads it through lib/posts listedCollection, so the toolbar, Inspector, composer and writer agree with the
   * list's head.
   */
  contentCollection: string | null;
  /**
   * Whether the Content sidebar shows its top level, the project's collections, rather than one collection's entries
   * (lib/actions showContentIndex). An entry may stay open in the writer beside it.
   */
  contentIndex: boolean;
  /**
   * Add a collection, opened from the Content level's head (#5231), in the writer's wide pane: the opening's number, or 0
   * while it is closed (lib/actions toggleAddCollection). It belongs to that level, and the writer lets it go once the
   * level goes, the writer is put away, an entry opens, or the project can no longer be changed here.
   */
  contentAdding: number;
  /** Whether the Posts workspace shows its writer, or the post on the canvas as visitors see it. */
  postView: 'write' | 'preview';
  /**
   * While the open post is previewed: the address the canvas last reported, a page or another post when a visitor's
   * link went on from the post; null until it reports (the post is on its way). Never saved (see lib/posts postShown).
   */
  postPreviewAt: string | null;
  /**
   * While the site is previewed on the canvas: the address a visitor's link took the frame to when it is no page or
   * entry of the editor's (a collection's index, a category's archive), for the toolbar and Pages to name in place of
   * the page under it (lib/preview-place). Null on a page or layout, and once the editor asks for one. Never saved.
   */
  sitePreviewAt: string | null;
  /**
   * What of the open post's text to bring into view once the writer shows it: a picture (Show in Assets, counted from
   * 1), or words of a paragraph or list item to select (a Find and Replace match, see lib/find-content entryTextAt).
   */
  /** `alt`: picture `picture` opens at its description (a Find and Replace match in its alt text, #4140). */
  postReveal: { entryId: string; seq: number; picture?: number; text?: PostTextAt; alt?: boolean } | null;
  /**
   * An entry the Content panel is making or copying, to open in the writer once it is (#1394). Until then the writer
   * still shows the entry open before it: that one takes nothing typed, and the writer says what it is waiting for
   * (`label`). With `field`, the new entry's text can be typed meanwhile, in a field of that name (lib/typed-ahead).
   */
  postOpening: { label: string; field?: string } | null;
  /**
   * Where a jump from a section to its collection or one of its entries began (#3018), for Content's Back to return
   * to: kept while Content shows, let go once it is left (lib/collection-jumps).
   */
  contentReturn: ContentReturn | null;
  /**
   * What a jump asks of Content's list once it shows the collection (#3018): its drafts. The Posts panel takes it once,
   * in the opening it was asked in. A jump's new entry is begun as one (newEntry) instead.
   */
  contentRequest: ContentRequest | null;
  /**
   * A narrower import tool asked for from Import or the command menu (#5458): Insert's Import from Figma, Assets' Import
   * from URL, or Site styles' Import tokens. The panel that has the tool opens it once it shows, in the opening it was
   * asked in, and lets the request go.
   */
  toolRequest: ImportToolRequest | null;
  /**
   * The result Find in Insert asked for (#6051), by its key: Insert highlights that one while its search still holds
   * `query`, however late it is listed, until the author highlights another or leaves Insert.
   */
  insertAim: { key: string; query: string } | null;
  /**
   * A new entry being named in Content (#4078), whichever of its forms shows it, the sidebar's or the main list's
   * (lib/new-entry). Kept while Content is left, so its title is never lost; never saved.
   */
  newEntry: NewEntryDraft | null;
  /** The opening whose Content shows its main list of a collection now: a new entry begun in that list shows there. */
  entryListShown: string | null;
  /**
   * The opening whose Content shows a collection's entries as a table now (#5308): the sidebar, which would list the same
   * entries again, gives the table its width while it does (lib/entry-table entryTableTakesSidebar).
   */
  entryTableShown: string | null;
  /**
   * Content's working set for the collection it lists (#5910): the words found, the status and the category or tag its
   * entries are narrowed to, shared by the sidebar and the main list (lib/content-scope). Never saved.
   */
  contentScope: ContentScope | null;
  /** The entries picked from that working set to change together, shared by both lists (lib/content-scope). */
  contentPicked: ContentPicked | null;
  /** The order Content lists a collection's entries in, the sidebar's and the main list's alike, kept for the window. */
  contentSort: PostSort;
  /** The order under the Scheduled filter, its own so a sort chosen for the whole list never buries the next release (#6009). */
  contentScheduledSort: PostSort;
  /**
   * The page, post or archive the SEO view has chosen (shown while the SEO panel is), kept while other panels are. Null with none
   * chosen, and once the project no longer has it (see App). Never saved: each opening starts with none.
   */
  seoSubject: SeoViewSubject | null;
  /** What the SEO view's list and overview are narrowed to, for the opening it was typed in. */
  seoFilter: SeoFilter | null;
  selection: ElementRef | null;
  /** Sibling layers selected in Layers together with `selection`, which is always one of them (lib/layer-set). */
  layerSet: LayerSet | null;
  /** A slot of a placed component picked as where Insert puts things, while nothing is selected (lib/slot-target). */
  slotTarget: SlotTarget | null;
  /** The element last selected on each page, resumed when the page is opened again (lib/page-place). Never in the site. */
  pagePlaces: PagePlaces;
  /**
   * What was selected when Preview was entered, on which page, at which revision and in which component edited
   * everywhere: Edit selects it again when the visitor stayed where they were. A visitor's link, Back or Forward lets
   * it go (see Canvas), and so does opening a page.
   */
  previewReturn: { pageId: string; ref: ElementRef; revision: number; definitionId: string | null; layers?: LayerSet } | null;
  /**
   * The card last chosen in the Components tab (#3469), in the opening it was chosen in, by its library key: drawn
   * pressed there, and what leaving Component Studio entered from it gives focus back to (#3470).
   */
  componentsPicked: { opening: string; key: string } | null;
  /** The Components tab's card Component Studio was entered from (#3470): what leaving that studio gives focus back to. */
  componentsStudio: { opening: string; definitionId: string; key: string } | null;
  /**
   * A theme component opened from the Components tab (#3470), shown on its own over the canvas, read-only: by its
   * definition ID (the same before and after the project installs it), in the opening it was opened in, with the
   * variant options chosen. Let go of as another card opens, the tab closes or the project changes (lib/component-open).
   */
  /** `compare`: a design of the author's own made from it (#3478), shown beside it. */
  /** `start`: the placement Make it my own was asked from, which Switch placements chooses first (#3479). */
  /**
   * The Assets panel widened over the canvas (#4637), by the opening it was widened in: let go of as the Assets tab
   * closes or the project changes, and by the panel itself when it leaves the project's images (lib/asset-view).
   */
  assetsExpanded: string | null;
  /**
   * Design Variations open over the centre (#5175), by the opening it was opened in and the family of conversations it
   * compares (lib/design-variations familyOf): let go of as the project changes, the chat moves to another family, or
   * another workspace or Assets widened covers the canvas. `select`: the branches it was asked to show (Compare all
   * directions, #5179), shown in place of its own first choice each time it is asked.
   */
  designVariations: { opening: string; family: string; select?: string[] } | null;
  /**
   * The branches Design Variations showed when it was last closed (#5434), by the opening and each family they belong to:
   * put back as the stage opens again for that family, so a branch compared isn't dropped off the stage by closing it.
   */
  designVariationsKept: { opening: string; families: Record<string, string[]> } | null;
  /**
   * Counts the changes made in the editor to the project's list of conversations (a rename, a delete): what keeps its
   * own copy of the list (Design Variations, its toggle in the chat) reads it again as it moves.
   */
  conversationsEdited: number;
  /**
   * The project's conversations as last listed in an opening, for naming the design branch on the canvas (#5406,
   * lib/canvas-branch): read again as whose design the site holds, the list, or the requests going change.
   */
  canvasConversations: { opening: string; list: CanvasConversation[] } | null;
  /** Why the chat's conversation can't be left now (a message on its way, its history being cleared), or null (#5406). */
  chatSwitchBlocked: string | null;
  /**
   * The composer's message is tried as variations (#5176) when sent, as a selection's Try variations… asks: each in a
   * conversation of its own, tried on drafts of the open one's design. Asked in one conversation of one opening of the
   * project (variationsKey), and only there (variationsArmed): another conversation, or project, sends as usual.
   */
  chatVariations: string | null;
  componentPreview: {
    opening: string;
    id: string;
    variants?: Record<string, string>;
    compare?: string;
    start?: { owner: OwnerRef; nodeId: string };
  } | null;
  viewport: number;
  /**
   * The palette the canvas previews on a site with a dark one: the one this computer's setting would show a visitor
   * (`system`), or the light or dark palette. Never the editor's own Appearance, and never saved: each opening starts
   * from `system`.
   */
  previewScheme: PreviewScheme;
  /**
   * The canvas shows the site as a visitor who asks for reduced motion sees it (#3491), whatever this computer's setting;
   * off, as that setting says. Never saved: each opening starts off.
   */
  previewReducedMotion: boolean;
  /**
   * The canvas's column grid is on (#4514): drawn over the page in Edit, hidden in Preview. Never saved: each opening
   * starts with it off.
   */
  columnGridShown: boolean;
  /**
   * Compare sizes (#5380): the canvas's page shown at Desktop, Tablet and Phone beside it, each in a passive frame of its
   * own (panels/SizeCompare). For this opening only: each opening starts with it off.
   */
  compareSizes: boolean;
  /**
   * Where the canvas's own frame last said it arrived (a page it reported as ready or navigated to, never one that
   * answered an error or a component preview), on which preview server, in which opening: the page Compare sizes shows.
   * Null until it reports.
   */
  canvasAt: { opening: string; url: string; path: string; error: boolean } | null;
  /** The column grid's settings popover is open under the toolbar (#4895). */
  columnGridOpen: boolean;
  /** How the column grid is drawn, kept on this computer across projects (see setColumnGrid). */
  columnGrid: ColumnGridSettings;
  /** The site's own grid sizes as the page last measured them for the column grid, at the width it was measured at;
   *  null while the grid is hidden. Its settings popover shows them in the fields that follow the site. */
  columnGridSite: (SiteGrid & { width: number }) | null;
  /** Whether the canvas shows the page with reduced motion, as its page last said: the Inspector's Replay is off then. */
  canvasReducedMotion: boolean;
  zoom: number | 'fit';
  /** The scale Fit to window draws the page at, in whole percent (from the canvas's width), so Zoom can name it. */
  fitScale: number | null;
  mode: 'edit' | 'preview';
  /** The sidebar's list, or null while the sidebar is hidden. */
  leftTab: LeftTab | null;
  /**
   * The workspace held in the centre (#2886): the SEO view, Site settings (#2894) or the Posts workspace, apart from
   * whether the sidebar shows.
   * Kept in step with `leftTab` by every write (see withWorkspace): hiding the sidebar keeps it, another list leaves it.
   */
  workspace: CentreWorkspace | null;
  /** The group Site settings shows (#2896): its sidebar list's choice, which a way into one of its sections sets too. */
  siteSettingsGroup: SiteSettingsGroup;
  /** What the Layers panel shows for a page: its layers, or the outline of the headings it renders. */
  layersView: 'layers' | 'outline';
  rightTab: RightTab;
  /** The preview page itself has loaded and connected (not just the website tools). */
  frameReady: boolean;
  /** The document the frame last connected is a component on its own (Component Studio), not a page of the site. */
  frameStudio: boolean;
  /** Fields holding typed text that is not committed yet (the toolbar says "Editing…" rather than "Saved"). */
  drafting: number;
  /** Of those, fields whose text was refused as too long to save: kept for the author to shorten. */
  refusedDrafts: number;
  /** What the first of those says about why it is still open (its field's words, or the post writer's note). */
  refusedNote: string | undefined;
  /** Why the first field keeping text its check refused can't save it (lib/pending heldRefusal): the toolbar says Not saved
   *  for it rather than Unsaved change, since clicking away saves nothing. Undefined while no field keeps any. */
  checkRefusal: string | undefined;
  /** Whether that text can be gone back to (its field, in a panel that is closed too, or its place): the toolbar's Not
   *  saved leads there. */
  checkRefusalShown: boolean;
  /** Bumped when text refused somewhere else (an inline rename) is handed to a page's settings: they show it afresh. */
  keptHandoff: number;
  /** The project is about to close (pending edits are saved): the editor takes no more input. */
  leaving: boolean;
  /** The openings in which main is opening another conversation, whose design the site may take (#5403): the canvas and
   *  the views that edit the site take no input until it has (see holdSite). The chat stays as it is. */
  siteHeld: readonly string[];
  /** The openings in which main is opening another conversation whose design the editor may not show yet (switchingIn). */
  conversationsOpening: readonly string[];
  /** A problem the preview page itself reported (a component that failed to render), in plain words. */
  previewIssue: string | null;
  /** The shop view asked of the preview in the opening `workspaceKey` and not shown yet (#6474, lib/shop-view.ts). */
  shopViewSwitch: { workspaceKey: string; view: ShopView } | null;
  /** Whether the right dock (Inspector / Site styles) is shown. Never together with the AI column (oneRightPanel). */
  dockOpen: boolean;
  /**
   * The right panel was left hidden as the project opened in a narrow window, and the first element picked on the canvas
   * brings it forward on the Inspector (#3765, lib/layout dockWaitsAtOpening). Gone once the right side is shown or hidden
   * by anything else.
   */
  dockAwaitsPick: boolean;
  /** Whether the AI column at the window's right edge is shown (#2895). Never together with the dock (oneRightPanel). */
  aiOpen: boolean;
  /**
   * Focus writing mode (#3028), entered for this article in this opening: the rails and the side panels are out of sight
   * while the writer shows it (lib/focus-writing). Never saved, and never a change to the panels themselves.
   */
  focusWriting: FocusWriting | null;
  /**
   * The dock was put away for the SEO view or Site settings (#2899), which have nothing for it to inspect: leaving
   * them brings it back, on the tab it showed. The author showing or hiding it inside them makes it theirs again.
   */
  dockSteppedAside: boolean;
  /**
   * The panels site Preview put away to give the canvas the window's width (#4051), while it shows: leaving it gives
   * them back (lib/preview-panels). Never saved.
   */
  previewPanels: PreviewPanels | null;
  /**
   * Hide sidebar and fit page (#6781, lib/page-room): the sidebar's list and the zoom it put away to fit the page beside the
   * Inspector, while it shows. Never saved.
   */
  pageRoom: PageRoom | null;
  /** The Inspector stepped aside as Insert opened in a window too narrow for the page beside both (#6781, lib/page-room). */
  insertTookDock: boolean;
  /**
   * The widths the sidebar and the right side were given (lib/layout fits them to the window when it is too small for
   * both). The right side has one width, whichever of the AI, the Inspector and Site styles shows (#3021).
   */
  leftWidth: number;
  rightWidth: number;
  /**
   * Where the Style section's changes go: every size, one screen size, or one width range of the container around it.
   * One screen size is always the size the canvas shows (#4139): choosing it shows the canvas at that size, and the
   * canvas changing size takes it along (see follow.ts). All sizes and the container widths are edited from any preview.
   */
  styleScope: StyleScope;
  /**
   * The interactive state the Style section edits (hover, keyboard focus, pressed), or null for the resting style.
   * While one is chosen in Edit mode the canvas shows the selected element in it. Selecting something else, or
   * another page or component, goes back to the resting style.
   */
  styleState: StyleState | null;
  /** The part of the selected element that `styleState` styles, when not its whole self (a code component's part). */
  styleStatePart: string | null;
  /**
   * A style property whose control the Style section focuses once it shows (#4605): where a provenance row went, in
   * this layer or another one opened for it. Cleared once focused; a request no Style section takes within a couple of
   * seconds (its row is not offered there) is let go.
   */
  styleFocus: { prop: string; at: number; owner?: string } | null;
  /**
   * A part whose picture's focus is chosen while its placement is selected (the placement's Style → Part, #4219): the
   * canvas measures where it shows (see framedRatio), since the box it outlines is the whole placement's. Never saved.
   */
  framedPart: ElementRef | null;
  /**
   * The part of the selected code placement its Style → Part edits, when not the whole placement (#4179): the canvas
   * marks every element of it, apart from the selection's outline, while the Inspector shows that selection. Never saved.
   */
  stylePart: { selection: ElementRef; part: string } | null;
  /** The list item open in the inspector, revealed on the page while it is edited. Never saved. */
  revealedItem: RevealedItem | null;
  /** A row of an entry's list field to open in the writer (#6407), until the field's editor has. */
  openRow: { seq: number; entryId: string; field: string; itemId: string } | null;
  /** A code placement's text being typed in the Inspector, shown on the page before it is saved. Never saved. */
  typedText: TypedText | null;
  /** Bumped when a Layers row asks for its layer to be shown on the page, even one already selected (see showLayer). */
  showSelection: number;
  /**
   * The selection a move just put somewhere else on the page, to be shown there once the page has the move's
   * `revision` (issue #902), and followed in Layers (#4169), one place up (`dir` -1) or down (1): the selection itself
   * is the same, so nothing else asks the page or the tree to scroll to it.
   */
  showMoved: { ref: ElementRef; revision: number; dir: -1 | 1 } | null;
  /**
   * The elements an Undo or Redo just changed on the page the canvas shows (#4060, lib/history-change), to be brought
   * into view once the page has the step's `revision`, unless the first that shows is in sight already. `asked` is
   * when the step was sent (Date.now()): the author scrolling the page since keeps it where it is. `picked` is what was
   * selected once the step showed: another pick before the canvas asks the page has the last word. Taken once by the
   * canvas.
   */
  showChange: {
    workspaceKey: string;
    pageId: string;
    revision: number;
    refs: ElementRef[];
    asked: number;
    picked: Pick<State, 'selection' | 'layerSet' | 'slotTarget' | 'showSelection'>;
  } | null;
  /** Bumped when the personal component library changes (#372), so Insert lists it again. */
  libraryVersion: number;
  pendingSave: number;
  modal: Modal;
  toasts: Toast[];
  /** History notices up to this ID are gone, one the notice stack still holds after its time ran out included. */
  historyRetired: number;
  /** The same for notices of guests' notes: replaced, or what they said has been seen or left behind. */
  guestNotesRetired: number;
  /** The live session the open project is hosting, as the main process last said (lib/live-session.ts). */
  live: LiveHostState;
  /** The relay's clock as the latest state with a room read it (lib/live-session.ts), or null while there is no room. */
  liveClock: RelayClock | null;
  /**
   * What screen readers were last told about guests asking to join, or what became of them; `id` changes with each
   * telling. It belongs to `run`, and a request's telling names `guestIds`: it is taken back (`text` emptied) once any
   * of them stops waiting or the session ends, so the status never names a guest who is no longer asking (#5855).
   */
  liveNotice: LiveNotice;
  /**
   * Where the collaborators of the session this app hosts are, with each guest's latest spotlight and each
   * collaborator's latest edit while they are shown (#768), as the main process last said; null with no session.
   */
  livePresence: LivePresence | null;
  /**
   * This editor's claim on editing what it selected, in a live session it hosts or collaborates in (#4647,
   * lib/element-lock.ts), and the host's answer about it once it has come; null with no claim.
   */
  elementLock: ElementLockClaim | null;
  /** The Share popover is open. */
  shareOpen: boolean;
  /** Why the last live session started from the open Share popover did not start (#4207), until Share closes or starts again. */
  shareStartFailure: string | null;
  /** The publish to a host under way, or the last one's outcome until it is seen (lib/hosting-run.ts, #2650). */
  hostingRun: HostingRunView | null;
  /** The publish to a named destination under way, or the last one's outcome until it is seen (lib/destination-run.ts, #4559). */
  destinationRun: DestinationRunView | null;
  /** The external source syncing now, in the project opening it was asked in (lib/source-sync.ts, #3064). */
  sourceSyncing: { opening: string; collectionId: string; sourceId: string } | null;
  /**
   * When each source may be synced from the editor again (lib/source-sync.ts, #4558), by source ID: in the project
   * opening it was synced in, as milliseconds since the epoch.
   */
  sourceSyncCooldowns: Record<string, { opening: string; until: number }>;
  /**
   * The posts import being read for a review, in the project opening it was asked in (lib/post-read.ts, #3691): what it
   * reads, and how far it has got (null: read, and its review being prepared). Set once the reader first reports.
   */
  postRead: { opening: string; requestId: string; kind: PostImportKind; name: string; progress: PostReadProgress | null } | null;
  /**
   * The toolbar's Publish changes popover (#2650): open and taking focus, open without taking it (a result that came
   * after it was put away), open on the site as it stands without publishing (`inspect`, from the state beside the
   * button or Published, #2898), or closed.
   */
  publishOpen: false | 'focus' | 'quiet' | 'inspect';
  /**
   * Counts the times the Publish dialog was asked for while already open (#4729): its variables section reads the host
   * again each time, as a dialog opened afresh does.
   */
  publishAskedAgain: number;
  /**
   * The post writer in front with a filled action of its own for the author to take first (#3261 follow-up): Add to next
   * publish on a draft, or the review of text saved elsewhere. The toolbar's Publish then shows outlined, so one action
   * is filled at a time and the order reads: the post first, then the site.
   */
  writerPrimary: boolean;
  /**
   * Assets showing an image whose placing is the filled action (Place on page, Add as new section): the toolbar's Publish
   * then shows outlined too, as for the post writer, since the author is deciding where the picture goes.
   */
  assetPrimary: boolean;
  /**
   * The shown project's pinned notes (#770), for the opening they were read in (its snapshot's workspaceKey): this
   * computer's own, or the host's in the remote shell. Null until read, or while no project is shown.
   */
  notes: (LiveNotes & { opening: string }) | null;
  /** The Notes & tasks popover is open. */
  notesOpen: boolean;
  /** Where focus (and scroll) should land inside the Notes & tasks popover once it is shown (#2890). */
  notesFocusRequest: NotesFocusRequest | null;
  /**
   * This app as a guest in another computer's live session (lib/remote-session.ts), as the main process last said.
   * While it is admitted the editor shows the host's project, and `snapshot` is that project's.
   */
  remote: RemoteState;
  /** Where the host and the other collaborators are, for the join shown, as each last said. */
  remotePresence: RemotePresence | null;
  /** This app's own requests to the host's AI in the join shown (#769), as the main process last said. */
  remoteAi: RemoteAi | null;
  /**
   * The request to the host's AI this guest is writing in the join shown (#1841): kept here rather than in the AI
   * panel, so a role without the panel (a viewer) and back again finds it where it was. Null once the join ends.
   */
  remoteAiDraft: RemoteAiDraft | null;
  /**
   * The host's preview changed and the canvas loads its page again: `seq` counts the reloads asked for, and
   * `revision` is the project revision a page loaded now shows (null when the host has not said).
   */
  remoteReload: { seq: number; revision: number | null };
  /**
   * The theme releases the host of the join shown names for its sections (#4995, lib/host-themes.ts), while this guest
   * reads its project: what the guest's app is offered when it lacks one. `declined` holds the offers answered Not now
   * in this join, and `problems` why an install of one did not go in, each by release (hostThemeKey).
   */
  hostThemes: HostThemes | null;
  /** The install of a host's theme release under way (#4995), from Install on its offer until it ends, join or none. */
  hostThemeInstall: HostThemeInstall | null;
  /** The Join live session dialog is open. */
  joinOpen: boolean;
  /** The Themes view is open (#5145): every design to browse, over Welcome or the open project (ThemesView.tsx). */
  themesOpen: boolean;
  /** What the Themes view returns focus to when it closes, when what opened it went as it opened (Settings, #5148). */
  themesOpener: HTMLElement | null;
  /**
   * The design the Themes view opens on, its preview, when it was opened from one (Welcome's showcase, #5151, or a
   * recommendation of the startup assistant, #5340, in its style and release, with a name for the site).
   */
  themesDesign: ChosenDesign | null;
  /**
   * The designs Home showed, by key, when the view was opened from a first run's counted way to the rest: the gallery
   * opens with the first design after them in sight and focused, every design and filter as ever.
   */
  themesAfter: readonly string[] | null;
  /** The newest notice there was when a draft last began: no "saved" notice up to it is kept on screen. */
  savedRetired: number;
  /** Definition editing mode: the project-owned definition being edited, and in Component Studio how it is shown. */
  definitionMode: DefinitionMode;
  /**
   * A collection's layout being edited on the canvas, shown on one of its entries (lib/template-view). The page that
   * was open stays `pageId`, shown again when the layout is closed; opening a page closes it.
   */
  templateMode: TemplateMode | null;
  /**
   * While editing a component everywhere: the variant option its Style section styles, across the layers the author
   * selects; the base design when null or when it names another component or an option that no longer exists.
   */
  variantStyle: { definitionId: string; axis: string; variant: string } | null;
  /**
   * The option Style was styling when the preview showed another option of its choice, which takes Style back to the
   * base design (#6873): the Inspector says so, and offers it again, until Style styles something else. Never saved.
   */
  variantStyleLeft: { definitionId: string; axis: string; variant: string } | null;
  conversation: Conversation | null;
  /**
   * The requests going in the open project, by run ID (#5167), each with the conversation it was filed in ('' once its
   * project closed). The run fields below show the one of them that holds the app (projectRuns), which every reader of
   * `runStatus` reads.
   */
  aiRuns: Record<string, RunState>;
  /**
   * How the last request filed in each conversation ended in this opening of the project (#5402), by conversation ID,
   * until another is filed there: what a Design Variations artboard says of its branch once its request has gone from
   * `aiRuns`, so one that failed or was stopped never passes for one that finished.
   */
  aiRunEnds: Record<string, RunEnd>;
  runStatus: RunStatus | null;
  activeRunId: string | null;
  /** What kind of request is running, while `runStatus` is set: a question never holds the project. */
  runMode: ChatMode | null;
  /**
   * The conversation the running request was filed in, which need not be the one on screen (see shownRun). The run
   * holds the app whichever thread it is in; '' once its project closed and it belongs to none.
   */
  runConversationId: string | null;
  /**
   * The running request waits for an answer its held edits can be saved beside, without stopping it (#1281): a
   * question the AI asked, not the app's own about where forms send.
   */
  runSaveable: boolean;
  /** The request running is capturing the client review edition it asked for, its changes kept (#1984): Stop undoes nothing. */
  runCapturing: boolean;
  /** The request running was stopped, and what it finished is being checked and kept (#6943): only Stop and undo is left to press. */
  runKeeping: boolean;
  /** Unsent messages per conversation of the open project (see lib/chatDrafts). */
  chatDrafts: ChatDrafts;
  /** A question left unsent stays read-only even after another chat has edited the site. */
  chatDraftSettings: ChatDraftSettings;
  /** Scope choices held for other drafts on this canvas target only. Never saved as grants. */
  chatDraftScopes: Record<string, State['chatContextEnabled']>;
  /** Library images attached to those unsent messages, by asset ID (see lib/chatDrafts). */
  chatImages: ChatImages;
  /** Text files attached to those unsent messages as source copy (#1925), kept whole (see lib/chatDrafts). */
  chatTextFiles: ChatTextFiles;
  /** Canvas screenshots attached to those unsent messages (#4538), what each shows (see lib/chatDrafts). */
  chatScreenshots: ChatScreenshots;
  /**
   * The canvas region being chosen for a screenshot (#4538), for the conversation and opening it was asked in: the
   * selector covers the window until it is taken or cancelled.
   */
  regionCapture: { conversationId: string; workspaceKey: string } | null;
  /**
   * A recording of a canvas region (#4539, lib/canvas-recording), for the conversation and opening it was started in:
   * taking frames while the author works the page (`recording`), then the Pick frames sheet (`picking`, and `keeping`
   * while the picked frames are kept). The frames themselves are lib/canvas-recording's, never the store's.
   */
  canvasRecording: CanvasRecordingState | null;
  /** The comment pins dropped on the open project's canvas and not yet sent (#4547, lib/comment-pins), kept in its workspace state. */
  commentPins: CommentPinsState;
  /** Comment pin mode (#4547): on for the opening it was turned on in, while the canvas edits a page there. */
  commentMode: { workspaceKey: string } | null;
  /** The pin whose editor is open beside it, by ID. */
  openPin: string | null;
  /** The pins whose crop is being taken, by ID. */
  pinCrops: Record<string, true>;
  /** The copied component attached to each conversation's unsent message (#3476), by conversation ID. Never saved. */
  chatCopiedComponent: Record<string, ChatCopiedComponent>;
  /** The answer being typed to the waiting question (by its run and question), so leaving the project can keep it. */
  chatAnswer: { key: string; text: string };
  /**
   * Answers typed to other questions still waiting (#5169), by their key: a question in one thread and another in the
   * next can wait at once, and moving to one keeps what was typed to the other until the author comes back to it.
   */
  chatAnswersAside: Record<string, string>;
  /**
   * A request another part of the editor asked the chat to send (Create component's Build with AI). `held` once it
   * waits for the author to send it from the chat, or while it is being sent.
   */
  chatRequest: {
    id: string;
    text: string;
    context: ChatContext;
    workspaceKey: string;
    held?: boolean;
    /** A Send of comment pins (#4547): each pin it sends, as it was sent, which leaves the canvas once the request is sent. */
    pins?: Array<{ id: string; key: string }>;
  } | null;
  /** Follow-ups written while a request ran, sent one at a time after it (#1998, #4540): a queue per conversation, this opening's alone. */
  chatQueue: ChatQueue;
  /**
   * Conversations whose request ended while another one was on screen, not yet looked at (#4546): this opening's alone,
   * and gone once the conversation shows.
   */
  chatUnread: Record<string, true>;
  /** What the next message is about: the open page (or Home), and how far an edit may reach (see chatTarget.editScope). */
  chatContextEnabled: { page: boolean; scope: ChatEditScope };
  /**
   * The open post, collection layout or component design (by chatTarget.targetKey) for which the author chose Whole
   * site in the composer (#1961). Only while that one is what a message is about: an edit there otherwise keeps to it.
   * Let go whenever what the editor shows changes (targetSiteFollows), so it is never the default.
   */
  chatTargetSite: string | null;
  /**
   * The open project's conversations in which the author allowed the AI to change the whole site, by conversation ID
   * (#1412): their later edits start from the whole site (chatTarget.grantedScope) until the page is chosen by hand.
   * Kept with the project's workspace state, so a conversation reopened later keeps it.
   */
  chatSiteGrants: Record<string, true>;
  /**
   * The canvas selection standing when each conversation allowed the whole site (#2787), by conversation, as
   * `canvasTarget` names it: it does not narrow that conversation's next edits. Let go once something else is
   * selected, or the selection is chosen again from the composer (setAsideFollows). Never saved.
   */
  chatSetAside: Record<string, string>;
  /**
   * The model picked from a conversation's own model menu this session, by conversation ID (#3393): it sends there,
   * whatever the default model in Settings is. Each pick is also kept on this computer (`storePick`), so it outlasts a
   * restart.
   */
  chatModels: Record<string, ChatModel>;
  /** What the next message is: a change for the AI to make, or a read-only question. */
  chatMode: ChatMode;
  /**
   * Write with AI asked for the message box, for the page it was asked on in this opening of the project: Chat puts
   * focus there once it shows (a provider that is still loading can swap the box in late), then lets the request go.
   */
  chatFocus: ChatFocusRequest | null;
  /** A local Command menu action, taken once Chat shows in this project. */
  chatCommand: { kind: 'new' | 'manage' | 'guide' | 'chats' | 'compare'; workspaceKey: string; at: number } | null;
  /** Code from the code editor for the composer to take at its caret (#4545), taken once by Chat (see lib/chatCodeHandoff). */
  chatCodeAdd: ChatCodeAdd | null;
  /** The composer's focus after code was added from a dialog that has since closed (#4545), taken once by Chat. */
  chatCodeFocus: ChatCodeFocus | null;
  /**
   * A request to show the turn of run `runId` in conversation `conversationId` (a sent comment pin's, #4548), taken once
   * Chat shows that conversation with the turn in it (see Chat).
   */
  chatReveal: { conversationId: string; runId: string; workspaceKey: string; at: number } | null;
  /** Sample contact details the author chose to publish as they are, so the export stops reviewing them. */
  keptSamples: string[];
  /** A Public URL the author keeps though the site is published at another address (LocalWorkspaceState.keptPublicUrl). */
  keptPublicUrl: { url: string; live: string } | null;
  /**
   * The destination chosen in Publish while the project `workspaceKey` has nowhere to publish yet (#6835), so going to
   * change something (the Public URL, say) and back shows the same one.
   */
  publishChoice: { workspaceKey: string; destination: HostingProviderId | 'git' } | null;
  /** Sample content Project health named that the author chose to keep as it is (LocalWorkspaceState.keptSampleContent). */
  keptSampleContent: string[];
  /** The image replacements whose alt text checks are unfinished, oldest first (LocalWorkspaceState.altReviews, lib/alt-review). */
  altReviews: AltReviewRecord[];
  /** Pictures whose kept description is still to be checked, by field (LocalWorkspaceState.carriedAlts, lib/carried-alts). */
  carriedAlts: CarriedAlt[];
  /**
   * The last time sample content was kept in Project health, for its Undo: the keys that keep added (none it already
   * had), what it says it did, and the opening it was in. Kept until undone, replaced by the next keep, or the project
   * closes, so reopening Project health still offers it.
   */
  sampleKeep: { keys: string[]; text: string; workspaceKey: string; back?: SampleSpot; undone?: string } | null;
  /**
   * The last change to Project health's rules made while it was open (#4553), or a page or a collection's entries
   * retired from its sample content (#6940), for the Undo its footer offers in place of a notice's, which can't be
   * reached past the dialog: what it says, the History step its Undo takes back (none once an Undo was refused, when the
   * text says why), and the opening it was made in.
   */
  healthRuleReceipt: { text: string; entryId?: string; revision?: number; workspaceKey: string } | null;
  /**
   * Where the author is in Project health's sample content, so leaving it to rewrite a field and coming back carries
   * on there: the places they opened, and the item they last went to (its place, its key, its position in the place).
   */
  sampleReview: {
    workspaceKey: string;
    open: string[];
    /** `retired`: its place's page was deleted or made a draft from a dialog (#6940), so the review carries on past it. */
    at: (SampleSpot & { placeIndex?: number; retired?: true }) | null;
  } | null;
  /**
   * Where the author left Project health to fix something (#6777), so reopening it offers to carry on from there: the
   * section, the item's place among its rows, what it is known by (to tell whether it is still listed), and its words and
   * the place it is listed under, to say. Gone once Project health is closed on purpose, or carried on from.
   */
  healthResume: {
    workspaceKey: string;
    group: string;
    index: number;
    text: string;
    words: string;
    place?: string;
    /** The way out it was left by, by its label: one page of several the finding is on. */
    via?: string;
  } | null;
  /** The last responsive layout check completed in this opening (#6983), for Project health to list again when reopened. */
  responsiveCheck: CompletedResponsiveCheck | null;
  /** This project's Get started list (shared/first-steps), or null for a project that has none. */
  firstSteps: FirstStepsRecord | null;
  /** This project's Personalize with AI card (#4996): closed for good, and the answers kept for a retry. */
  personalize: PersonalizeRecord | null;
  /** The opening whose Personalize with AI brief the author asked to see (#6816), until the card takes the request. */
  personalizeAsked: string | null;
  /** A field to bring into view and focus once its component shows in the Inspector ("Open in inspector"). */
  inspectorFocus: InspectorFocus | null;
  /** Typed edits made while the AI was working (see HeldEdit). */
  heldEdits: HeldEdit[];
  /** Text a guest typed that a live session ended before the host had it (see UnsentCard): kept to copy until discarded. */
  unsentTexts: UnsentCard[];
  /**
   * Where that text shows (#5831): `cards` over a screen with no status bar (Welcome, a viewer's window); in the editor
   * `away`, only counted in its status bar, so nothing of it lies over the document, or `open`, its cards shown from there
   * until the author goes back to anything else. Kept by the status bar's own button (panels/KeptTextStatus).
   */
  keptTextView: 'cards' | 'away' | 'open';
  /** Text typed on the canvas that a crash of the editor or its preview ended before it was saved (#3839): offered back. */
  canvasDrafts: CanvasDraftOffer[];
  /** A kept canvas draft being put back on its element (lib/canvas-drafts): the canvas begins its edit once it shows it. */
  canvasRestore: { id: string; opening: string; seen: string } | null;
  aiOutcome: AiOutcome | null;
  /** How library images are listed, in Assets and in every image picker (see setAssetSort). */
  assetSort: AssetSort;
  /** How search results are previewed, wherever they show (see setSerpView). */
  serpView: SerpView;
  /** What Copy style took, for Paste style in the same opening of the project (`opening`). Never saved. */
  styleCopy: (StyleCopy & { opening: string }) | null;
  /** The labels a rename left behind, offered until the author updates or keeps them. Never saved. */
  renameOffer: RenameOffer | null;
  /** The contact details changed in one place only, at most one of each, until the author answers (DetailOffers). Never saved. */
  detailDepartures: DetailDepartureOffer[];
  /**
   * What Copy last took, for the menus that offer Paste (kept by lib/clipboard). Never saved. Content copied from a page
   * (`element`) pastes in the opening it was copied in (`opening`); a component (#3467) in the project it was copied in
   * (`dir` and `projectId`, as the app's clipboard names it), opened again or not, and one that `travels` (#3475) in
   * any other project too.
   */
  copyNote:
    | { kind: 'element'; opening: string; label: string; count: number }
    | { kind: 'component'; dir: string; projectId: string; definitionId: string; label: string; count: 1; travels: boolean }
    | null;
  setState: (p: Partial<State>) => void;
}
