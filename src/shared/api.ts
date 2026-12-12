import type { BackupStatus } from './backup';
import type { HostingDestinationChange, HostingDestinationsResult } from './hosting-destinations';
import type { HostingDestinationPublishRequest } from './hosting';
import type { EditorLanguage, EditorLocale } from './i18n/locales';
import type { EditorLanguageState } from './i18n/follow';
import type { ChatScreenshot, FrameKeepRequest, ScreenshotCaptureRequest, ScreenshotRect } from './chat-screenshots';
import type { CommentPinsState, SentCommentPin } from './comment-pins';
import type { ConversationOrganization } from './conversation-organization';
import type { DesignSwatches } from './design-diff';
import type { SavedStyle } from './style-preset';
import type { AdoptVariationResult, VariationReview, VariationSelection, VariationStamp } from './variation-adopt';
import type { DeepLinkAnswer, DeepLinkOutcome, DeepLinkPrompt } from './deep-link';
import type { AiRouting, FrontierProvider } from './ai-routing';
import type { PaletteScheme } from './color-scheme';
import type { DraftCopy } from './draft-copies';
import type { RecentChoice } from './recent-places';
import type { EndpointDelete, EndpointFile, EndpointLanguage, EndpointRequest, EndpointResponse, EndpointWrite } from './endpoints';
import type { EndpointEnvironment, EndpointVariableChange, PublicEnvResult } from './endpoint-env';
import type { ShopifyChange, ShopifyDraft, ShopifyEndpointsChange, ShopifySaved, ShopifyStatus, ShopifyTestOutcome } from './shopify-setup';
import type {
  MediaHostChange,
  MediaHostDiscovered,
  MediaHostDiscoverRequest,
  MediaHostDraft,
  MediaHostList,
  MediaHostListing,
  MediaHostPreview,
  MediaHostSaved,
  MediaHostUploaded
} from './media-hosts';
import type { ShopifyBinding } from './shopify/connection';
import type { KeptFrame, KeptPageInfo, KeptPlace } from './kept-page';
import type { PerformanceStatus } from './performance';
import type { RecordTable } from './record-table';
import type { SanityDraftRequest, SanityDraftResult } from './sanity-drafts';
import type {
  ReviewCaptureProgress,
  ReviewDeleteResult,
  ReviewEditionManifest,
  ReviewEditionResult,
  ReviewPage,
  ReviewSheetResult
} from './review-edition';
import type { ApplyResult, EditBatch, Op } from './ops';
import type { AltReview, AssetRecord, ComponentCategory, ElementDefaultTag, ElementRef, OwnerRef, ProjectState, ValuePlace } from './types';
import type { ResponsiveScope } from './responsive-scopes';
import type { ImageEdit } from './image-edit';
import type { ConvertMime } from './picture-formats';
import type { StockQuery, StockSearchResult } from './stock-photos';
import type {
  AdoptPublishingRequest,
  AdoptPublishingResult,
  DnsManager,
  FormerPublishingResult,
  HostingBindingResult,
  HostingCancelResult,
  HostingCheckLiveResult,
  HostingConnectResult,
  HostingDiscardPreviewRequest,
  HostingDiscardPreviewResult,
  HostingAddDomainRequest,
  HostingDomainDnsResult,
  HostingDomainRequest,
  HostingDomainResult,
  HostingDomainsResult,
  HostingEnvResult,
  HostingRemoveDomainRequest,
  HostingRemoveDomainResult,
  HostingProductionUrlResult,
  HostingProgress,
  HostingProviderId,
  HostingPublishMode,
  HostingPublishRequest,
  HostingPublishResult,
  HostingRestartAppRequest,
  HostingRollbackRequest,
  HostingDeploymentsResult,
  HostingSetEnvRequest,
  HostingSetBindingOptions,
  HostingDetectLinksResult,
  CloudHostingProviderId,
  HostingSetEnvResult,
  HostingPublishScriptsResult,
  HostingSetPublishHooksRequest,
  HostingSetPublishHooksResult,
  HostingRemoveEnvRequest,
  HostingRemoveEnvResult,
  WebServerBindingRequest,
  WebServerBindingResult,
  WebServerBrowseRequest,
  WebServerBrowseResult,
  HostingSignInRequest,
  HostingSignInResult,
  HostingSiteResult,
  HostingSitesResult,
  HostingStatusResult,
  HostingTarget,
  HostingTargetKind,
  HostingVisitorAccessResult,
  HostingPublishOutcome
} from './hosting';
import type {
  GitPublicationAuthor,
  GitPublicationAuthorResult,
  GitRemoteCheckResult,
  GitRemoteConnectRequest,
  GitRemotePublishRequest,
  GitRemotePublishResult,
  GitRemotePullRequest,
  GitRemotePullResult,
  GitRemoteResult,
  GitRemoteScheduledRequest,
  GitSetPublicationAuthorResult
} from './git-publish';
import type { ThemeUpdates } from '@engine/theme-updates';
import type { ComponentLineage } from './component-lineage';
import type { FigmaImages, FigmaNode } from './figma-import';
import type { LocalProviderSettings } from './local';
import type {
  CodeFileChange,
  CodeFileList,
  CodeFileRead,
  CodeFileSave,
  EditorOpenResult,
  EditorTarget,
  ExternalEditor,
  PreviewLogLine,
  ProjectCheckRun,
  ProjectCheckTask
} from './code-workspace';
import type { CodeIntelQuery, CodeIntelReply } from './code-intel';
import type { ShortcutSettings } from './shortcuts';
import type {
  DictationEvent,
  DictationModelChange,
  DictationSettings,
  DictationStart,
  DictationStartOptions,
  DictationStatus,
  DictationTier
} from './dictation';
import type { EditorViewMenuSnapshot, MenuDialogState, ViewMenuAction } from './view-menu';
import type { FirstStepsRecord } from './first-steps';
import type { ComponentPreviewResult, ComponentPreviewStep, PreparedComponentPreview } from './component-preview';
import type { PreviewControlRequest, PreviewControlResult, PreviewSchemeChoice } from './preview-control';
import type { PreviewStartMark } from './preview-start';
import type { ComponentThumb } from './component-thumbs';
import type { ProjectChange } from './project-feed';
import type { ThemePack } from '@catalogue/pack';
import type {
  CatalogueImage,
  CatalogueImagePriority,
  MissingThemeInstallResult,
  MissingThemeOffer,
  ThemeCatalogueView,
  ThemeInstallFailure,
  CatalogueReleaseInfo,
  ThemeInstallProgress,
  ThemeInstallRequest,
  ThemeInstallResult
} from '@catalogue/theme-catalogue';
import type { FontsourceListing, LibraryFontRef } from '@catalogue/font-library';
import type { FontCoverage } from './font-scripts';
import type { FamilyTypography } from './font-features';
import type { Recipient, TurnModel } from './turn-model';
import type { ServiceCheck } from './siteorigin-ai';
import type { Compaction, EarlierSummary } from './earlier-summary';
import type { AutoCompactSetting } from './context-usage';
import type { SessionDuration } from './live/expiry';
import type { GuestRole } from './live/limits';
import type { Cursor, ElementTarget, LiveHistoryState, Participant, Presence, Spotlight } from './live/messages';
import type { LiveEditBatch } from './live/capabilities';
import type { LockChanged, LockCommand, LockView } from './live/element-locks';
import type { LiveApplyResult, LiveProjectSnapshot } from './live/snapshot';
import type { LiveAiAccess, LiveAiContext, LiveAiTurn } from './live/ai';
import type { ContributorsResult, ContributorsView, ContributorTargets, GrantRef, InviteDraft, TrustInput } from './editorial/management';
import type { ReviewDecisionInput, ReviewDecisionResult, ReviewDetail, ReviewInbox, ReviewMedia, ReviewRef } from './editorial/review';
import type { GuestNotes, LiveNoteResult, LiveNotes, NoteDraft, NotesChangedEvent } from './live/notes';
import type { SourceTable } from './csv-source';
import type { FeedChoice } from './feed-source';
import type { BundledModelStatus, PersonalizeProgress, PersonalizeRecord, PersonalizeRequest, PersonalizeResult } from './personalize';
import type { StartupBrief } from './startup-brief';
import type { StartupChatEvent, StartupChatSendRequest, StartupChatSendResult, StartupChatState } from './startup-chat';
import type { ViewAsRole } from './view-as';
import type { ResponsiveCheckResult } from './responsive-check';

export type Appearance = 'system' | 'light' | 'dark';
/** `siteorigin`: the free tier SiteOrigin hosts (#3865), used without a key (shared/siteorigin-ai.ts). */
export type ProviderId = 'siteorigin' | 'openai' | 'anthropic' | 'local';
/** The providers a key can be saved for: the free SiteOrigin tier needs none. */
export type KeyProviderId = Exclude<ProviderId, 'siteorigin'>;

/** What a page measurement in the preview is limited to. */
export interface InspectLayoutOptions {
  /** Measure only these elements of the page and what is inside them (inspect_layout with refs). */
  targets?: ElementRef[];
  /** List only the findings on these elements (validate_project narrowed to them). */
  focus?: string[];
  /**
   * On a site with a dark palette, the palette to measure the page in; omitted, the one the canvas previews (the
   * device's when it follows the device). The report says which it measured (`scheme`). A single-palette site has one.
   */
  scheme?: PaletteScheme;
}

/** What the Inspector's picker asks of the project's Shopify store: never an address, a token or a query of its own. */
export interface ShopifyCatalogueRequest {
  kind: ShopifyBinding['kind'];
  /** Words of the title, or none for everything. */
  search?: string;
  /** Where the page starts: the last one's `cursor`. */
  after?: string | null;
}

export type ShopifyCatalogueResult =
  /** `connectionId` is the store it came from; `cursor` is where the next page starts, or null for the last. */
  | { ok: true; connectionId: string; items: Array<{ id: string; handle: string; title: string }>; cursor: string | null }
  | { ok: false; message: string; /** The asker called it off. */ stopped?: true };

/**
 * How many of the store's products and collections a static website's build would make pages of (#3605): at most 500
 * of each, `more` when the store has more than that. `connectionId` is the store it came from.
 */
export type ShopifyCatalogueCount =
  | { ok: true; connectionId: string; products: { count: number; more: boolean }; collections: { count: number; more: boolean } }
  | { ok: false; message: string; /** The asker called it off. */ stopped?: true };

export interface RecentProject {
  dir: string;
  name: string;
  openedAt: string;
  /**
   * The project's own ID from its manifest, kept so an entry whose folder has gone can be told apart from another
   * project of the same name when the author finds where it went (#217). Absent on entries listed before it was kept.
   */
  projectId?: string;
  /**
   * Pinned by the author (#259): kept on the list however many other projects are opened after it, and shown above
   * the rest. Absent on an entry that is not pinned.
   */
  pinned?: boolean;
  missing?: boolean;
  /**
   * The project brief's description (#518), read from the project's folder when the list is asked for: never kept in
   * the settings. Absent when the project has none, or its folder is missing.
   */
  description?: string;
  /**
   * The site's home-screen icon (static/apple-touch-icon.png, drawn from its favicon or monogram on every save) as a
   * PNG data URL, read from the folder when the list is asked for. Absent when the folder is missing or has none.
   */
  icon?: string;
  /**
   * Where the project's editor draws its panels and page, from its workspace file (.siteorigin/workspace.json), read
   * when the list is asked for: the outline shown from a click on the card is drawn at these sizes, so the project's
   * arrival moves nothing (#1758). Absent when the folder is missing or has no workspace file that can be read.
   */
  layout?: SavedLayout;
  /**
   * The project had edits its publish target didn't have yet as it was last closed here (#5310): what the toolbar said
   * then, Edits waiting. Absent when it had none, or that wasn't known.
   */
  editsWaiting?: true;
  /**
   * The tasks still to do and the notes still open in the project's Notes & tasks (#5310), counted as the toolbar counts
   * them, read from its folder when the list is asked for: never kept in the settings. Absent when there are none, or
   * the folder is missing.
   */
  openTasks?: number;
  openNotes?: number;
}

/** The parts of a project's saved workspace state that set the editor's panels and page (LocalWorkspaceState). */
export type SavedLayout = Pick<LocalWorkspaceState, 'leftTab' | 'leftWidth' | 'rightWidth' | 'aiOpen' | 'viewport' | 'zoom'>;

export interface AppSettings {
  appearance: Appearance;
  /**
   * The language the editor itself is shown in, its menus and dialogs too (#4565): this computer's (`system`, resolved
   * by resolveEditorLocale), or one of the editor's own locales.
   */
  language: EditorLanguage;
  /** Shows code components and source editing. Off by default: most users never need code. */
  developerMode: boolean;
  /**
   * The code editor the code workspace opens files and the project's folder in (#1483): the system's default app for
   * each, or an application chosen with BuilderApi.app.chooseExternalEditor (a patch can only set it back to the default).
   */
  externalEditor: ExternalEditor;
  /**
   * Saved versions are stored as snapshots of the whole site in a Git repository of the project's own
   * (`.siteorigin/versions.git/`), written by the bundled Git. Off by default: versions then use the plain store, and no
   * repository is made. Versions saved either way stay listed and restorable whichever this is.
   */
  gitSnapshots: boolean;
  /**
   * Advanced: the live session relay to use instead of the production one, as a normalized http(s) origin, or null
   * for the default. `SITEORIGIN_LIVE_RELAY_URL` wins over it (see shared/live/relay-url.ts).
   */
  liveRelayUrl: string | null;
  /** Shortcuts the author has reassigned, as `shared/shortcuts.ts` writes them. */
  shortcuts: ShortcutSettings;
  /**
   * On-device dictation (#4535): the quality tier dictation uses, the language spoken ('' detects it), and the
   * author's vocabulary and snippets (#4537).
   */
  dictation: DictationSettings;
  ai: {
    /**
     * AI features, app-wide (#3385): off hides every AI control (the AI column, Edit with AI, the AI commands and the
     * shortcut), and nothing is sent to any provider. The provider, keys, models and servers stay saved for when it is
     * turned back on.
     */
    enabled: boolean;
    /** The provider chat uses while AI features are on. */
    provider: ProviderId;
    models: Record<ProviderId, string>;
    /**
     * How a chat with no model of its own picked chooses one (#3866): `automatic` sends each request to the tier that
     * suits it (a fine-tuned local model, the free SiteOrigin AI tier or the frontier model below) and escalates a
     * failing attempt; `fixed` sends every request to the default model. A chat can pick either for itself.
     */
    routing: AiRouting;
    /**
     * The frontier model automatic routing may send a request to, whole-site, component and code work first and a lower
     * tier's failing attempt after it: this provider's model in `models`. Null: never a frontier model automatically.
     */
    frontier: FrontierProvider | null;
    local: LocalProviderSettings;
    sendOnEnter: boolean;
    setupAcknowledged: boolean;
    /**
     * Ask me to keep AI changes (#4549): each change an AI turn makes waits on its card for the author to Keep or Undo
     * it. Off, the default, a change is shown applied, with Undo beside it. The changes land either way.
     */
    askToKeepChanges: boolean;
    /**
     * The share of the context window, in percent, at which sending a message compacts the conversation first (#4543),
     * as Compact conversation does. 'off': only when the author asks. Null, nothing chosen: a window of SMALL_WINDOW_TOKENS
     * or less compacts at SMALL_WINDOW_AUTO_COMPACT, a larger one only when asked (autoCompactAt, #5306).
     */
    autoCompact: AutoCompactSetting;
    /**
     * Write suggested alt text for every image added to the library from now on (#4269): the model the author turned it
     * on for, which alone is sent their small copies. Absent or null: off, the default.
     */
    autoAltText?: DescriberRoute | null;
  };
}

/**
 * Whether the credentials saved on this computer (API keys, source secrets, and the sign-ins to hosts, web servers and Git
 * repositories) are encrypted with a key the operating system keeps (#3200). Never a credential itself.
 */
export interface CredentialProtection {
  on: boolean;
  /** Whether this launch can change it: an automated one never uses the operating system's keys. */
  available: boolean;
  /** What keeps saved credentials from being read now, or null. */
  problem: string | null;
}

/** What Git the app has for saved versions: the bundled one, which needs nothing installed, and the computer's own. */
export interface GitRuntimeInfo {
  bundled: { engine: 'isomorphic-git'; ready: true; version: string } | { engine: 'isomorphic-git'; ready: false; reason: string };
  system:
    | { status: 'present'; path: string; version: string }
    | { status: 'missing' }
    | { status: 'unusable'; path: string; reason: 'failed' | 'timeout' | 'unrecognised' };
}

/**
 * A change to settings. Only the models named change. A local model given here is chosen for the server the patch
 * leaves saved; `local.modelsByServer` entries are added to the ones already kept.
 */
export type SettingsPatch = Omit<Partial<AppSettings>, 'ai' | 'shortcuts' | 'dictation'> & {
  /**
   * A tier or language that is not one dictation has is refused, keeping the one saved. A vocabulary or snippet list
   * replaces the one saved, its malformed entries left out.
   */
  dictation?: Partial<DictationSettings>;
  ai?: Partial<Omit<AppSettings['ai'], 'local' | 'models'>> & {
    models?: Partial<AppSettings['ai']['models']>;
    local?: Partial<LocalProviderSettings>;
  };
  /** A binding that cannot be used, or that another shortcut has, is refused with the reason. */
  shortcuts?: Partial<ShortcutSettings>;
};

/**
 * A request to describe a library image for its alt text (#4262). Only a small copy of the picture, the language and
 * the context given here are sent to the model; nothing else from the project is. The project is never changed.
 */
/** The most characters of the text around a placement the describer's model is given. */
export const NEARBY_TEXT_LIMIT = 1000;

export interface DescribeImageRequest {
  /** The caller's own ID for the request, which cancelDescribeImage names. */
  requestId: string;
  /** The opening of the project the image is in (its snapshot's workspaceKey); main refuses any other. */
  opening: string;
  /** The library image to describe. */
  assetId: string;
  /** The page the picture is placed on: the description is written in its language (otherwise the site's), and its title is context. */
  pageId?: string;
  /**
   * Instead of a page, the collection the picture is placed in (an entry's image, a collection's layout): the description
   * is written in the collection's language, and the entry's title, when `entryId` names one, is context.
   */
  collectionId?: string;
  entryId?: string;
  /** Context for the model: the title of what the picture is placed in (the page's own when omitted), and the text around it. */
  context?: { pageTitle?: string; nearbyText?: string };
  /**
   * Describe with this model alone (#4266): the one a bulk run named before it started (`DescriberChoice`), on the
   * same local server for a local model, so a picture never goes to a model or server the author wasn't told of.
   * Without it, the next model is tried when one can't take the picture.
   */
  route?: DescriberRoute;
}

/** A model that describes pictures. A local route with no server is always the directly loaded student. */
export interface DescriberRoute {
  provider: ProviderId;
  model: string;
  server?: string;
}

/**
 * The model that would describe a library image now, and its provider (#4266), which a bulk run names before it starts
 * (a local model `model` names as the server reports it); or why none would. `label` is the model's name as the app shows
 * it, `providerName` the provider's (a local server on another computer named as one), and `leaves` whether pictures
 * leave this computer.
 */
export type DescriberChoice =
  | ({ ok: true; label: string; providerName: string; leaves: boolean } & DescriberRoute)
  | { ok: false; unavailable: DescribeImageUnavailable; message: string };

/** What a model made of a picture: alt text, or the verdict that it looks purely decorative, which a caller only ever offers. */
export type ImageDescription = { kind: 'alt'; text: string } | { kind: 'decorative' };

/**
 * Why no model can describe images now (#4262): AI features are off; nothing set up can see pictures (the free tier
 * alone, or automatic routing with no frontier provider); the provider's model is a custom ID not known to see pictures;
 * the provider has no key, or the saved keys can't be read; the local model can't be reached, or can't see pictures.
 */
export type DescribeImageUnavailable =
  'ai-off' | 'no-vision-model' | 'custom-model' | 'no-key' | 'keys-unreadable' | 'local-unavailable' | 'local-no-vision';

/**
 * A description, with the model that wrote it, or why there is none: `unavailable` (nothing was sent; `message` says
 * what would make it available), `cancelled`, `image` (the picture could not be read, or its file has changed since it
 * was added), or `failed` (the model failed, or its answer could not be used).
 */
export type DescribeImageResult =
  | { ok: true; description: ImageDescription; by: { provider: ProviderId; model: string } }
  | { ok: false; reason: 'unavailable'; unavailable: DescribeImageUnavailable; message: string }
  | { ok: false; reason: 'cancelled' | 'image' | 'failed'; message: string };

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  configured: boolean;
  source: 'stored' | 'session' | 'environment' | null;
  /** Keys live in a local file for this user account, encrypted while CredentialProtection is on. */
  storage: 'local-file';
  /** The models it lists, with the context window each takes when the app knows it (#4543). */
  models: Array<{ id: string; label: string; note?: string; contextWindow?: number }>;
  /** Why the saved keys could not be read (encrypted and locked, say): no key is known then, and none can be saved. */
  keysProblem?: string;
  /** Shown wherever the user decides what to send: project content would leave this computer. */
  warning?: string;
  /**
   * Local only: the last thing this app session learned about the saved server and model, from a model list, a
   * connection test or a chat request. Absent until something has been tried, and reset when the server, the
   * model or the key changes.
   */
  check?: LocalCheck;
  /** Hosted only: the last four characters of the key in use, so it can be told apart without being shown. */
  keyHint?: string;
  /**
   * SiteOrigin AI only: what this app session last learned from the service, from a connection test or a chat request
   * (#3865). Absent until something has asked it: the tier is offered to everyone, so `configured` only says it can be
   * chosen, not that it has answered.
   */
  serviceCheck?: ServiceCheck;
  /** Shown wherever the provider can be chosen: what it receives, and what it keeps (SiteOrigin AI). */
  disclosure?: string;
  /**
   * Hosted only: what this app session's last check of the key in use found, with the model in use (Connect, or a
   * test of the saved key). Absent until one has run, and cleared when the key or the model changes (#3387).
   */
  keyCheck?: KeyCheck;
}

/** What a check of a hosted provider's key found (see ProviderStatus.keyCheck). */
export type KeyCheck = Pick<ProviderTestResult, 'ok' | 'message' | 'billing' | 'reason'>;

/** Whether the local model answered the last time it was asked. A failure says where it failed. */
export type LocalCheck = { ok: true } | { ok: false; stage: 'server' | 'chat'; message: string };

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  owner?: { kind: string; id: string };
  nodeId?: string;
  /** Where in its owner the problem is (see the engine's Diagnostic): for a site setting, its field, as `favicon`. */
  site?: string;
  /** For a finding in a collection's layout: the published entry whose page shows it (see the engine's Diagnostic). */
  entryId?: string;
  /** For a finding about what a code component renders: where in its source (see the engine's Diagnostic). */
  codeLocation?: { definitionId: string; line: number; column: number };
  /** For sample content: what holds it within its section or setting, and the words or photo it still shows (see the engine's Diagnostic). */
  sample?: { what: string; words?: string; photo?: true };
  /** For text a placement's design makes hard to read: the placement's property its colour comes from (see the engine's Diagnostic). */
  prop?: string;
  /** The content field holding what it is about (an image, a button's link, a link to a draft): see the engine's Diagnostic. */
  at?: { prop: string; itemId?: string; field?: string };
  /** For a picture with no description that no field holds: the library image to open (see the engine's Diagnostic). */
  assetId?: string;
  /** The severity its check reported, when the project's Project health rules show it as another (shared/health-rules.ts). */
  ruled?: 'warning' | 'info';
}

/**
 * The code of a Diagnostic for a code component's file edited outside the app and not loaded (#1533): the project keeps
 * the version that last loaded, and `site` is the file. An error is code with errors (its message names the first, and
 * its line when the compiler gives one); a warning is edited code that is fine but held back with the rest of the read.
 */
export const EXTERNAL_SOURCE_REFUSED = 'EXTERNAL_SOURCE_REFUSED';

/**
 * What a web-sized copy of a large library image would be, measured by making it: its format and size, `lighter:
 * false` when it would hardly be lighter than the original (so none is offered), or null when none can be made.
 */
export type WebCopyPlan = { format: 'JPEG' | 'PNG'; width: number; height: number } | { lighter: false } | null;

/**
 * A library image whose files are not in the project folder: its original, and which listed copies need making again,
 * whether gone or there but damaged (#1459); `damaged` names those of `variants` that are there but cannot be shown.
 */
export interface MissingAssetFiles {
  assetId: string;
  original: boolean;
  variants: string[];
  damaged: string[];
}

/** How the copies a MissingAssetFiles lists are wrong, for a short label: every one there but damaged, or some gone. */
export const copiesWrong = (m: Pick<MissingAssetFiles, 'variants' | 'damaged'>): 'damaged' | 'missing' =>
  m.variants.length > 0 && m.damaged.length === m.variants.length ? 'damaged' : 'missing';

/** How many steps History keeps: past this, each new step lets the oldest go. */
export const HISTORY_LIMIT = 100;

/**
 * History as the editor showed it when it sent an Undo or Redo pressed while another was on its way (#4058): the
 * opening, the project's revision, and the entry the step takes. The project takes the step only while it still
 * stands so, so a change saved meanwhile (the author's, a guest's, the AI's) is never undone in its place.
 */
export interface HistoryExpectation {
  workspaceKey: string;
  revision: number;
  entryId: string;
  /**
   * Presses made in a row the same way, sent together (#5305): up to this many steps, from `entryId` on, taken in one
   * change as far as separate presses would each take one (ProjectSession.undo). One when absent.
   */
  count?: number;
}

export interface HistoryInfo {
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Which chat turns' designs History keeps (#5168), as a stamp that changes as one is recorded or ages out (#5173):
   * the replies a conversation offers to fork from are read again when it does. Absent while none is kept.
   */
  turnStates?: string;
  undoLabel?: string;
  redoLabel?: string;
  /**
   * Why Undo, or Redo, can't take the step its label names now (#4648): a live-session guest's own edit the host has
   * narrowed its access since, or a guest's editing that waits. Said on the control in place of "Nothing to undo".
   */
  undoBlocked?: string;
  redoBlocked?: string;
  entries: Array<{
    id: string;
    label: string;
    source: string;
    time: string;
    /** The revision the step last changed the project at: a step that later edits joined has a newer one. */
    revision: number;
    applied: boolean;
    runId?: string;
    /** The AI run this step took back on its own, keeping the edits made after it (issue 164). */
    revertsRunId?: string;
    /**
     * The changes of an AI run this step took back on their own (#4549), by their keys (AiTurnRow.key), keeping the
     * run's other changes. The step that takes back the last of them takes back the whole run, and has `revertsRunId` too.
     */
    revertsItems?: { runId: string; keys: string[] };
    /** On an AI run's step, the changes the author chose to keep when asked to review them (#4549), by their keys. */
    kept?: string[];
    /** The live-session guest who made this step, by the name the host let them in under (#765). */
    guestName?: string;
    /** The View as preview this step was made in (#5206): while it is on, only its own steps are undone or redone. */
    preview?: string;
    /** On an AI run's step, how many components it changed in place: each pictured before and after it (#3477). */
    components?: number;
  }>;
  /**
   * AI runs whose step History has let go, and whether it was applied or undone when it went (issue 276): `partly`
   * applied with some of its changes undone on their own (#4549).
   */
  droppedRuns?: Record<string, 'applied' | 'undone' | 'partly'>;
}

/**
 * One thing a History step changed, named the way the editor names it: `owner` is what it is part of (a page by its
 * title, "Site settings", "Header"), `property` what changed there. `before` and `after` are the values as they were
 * and became, absent when there was none (a page added has no `before`); a change with neither has no single value
 * to show, such as a page's content (`detail` then says how much changed).
 */
export interface StepChange {
  owner: string;
  property: string;
  change: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
  detail?: string;
}

/**
 * A change made after an AI turn, and how it stands with taking that turn back on its own: `depends` when it changed
 * something the turn changed or made (a page it added) or relies on it (a link to that page), so it can only go back
 * with the turn; `separate` when it did neither. `reason` says why it depends.
 */
export interface TurnLaterChange {
  entryId: string;
  label: string;
  source: string;
  time: string;
  changes: StepChange[];
  relation: 'depends' | 'separate';
  reason?: string;
}

/** What an AI turn's History step changed, what came after it, and whether it can be taken back on its own (issue 164). */
export interface AiTurnReview {
  entryId: string;
  runId: string;
  label: string;
  /** The revision this was worked out at: a revert passes it back, and a project changed since is refused. */
  revision: number;
  /** History as it stood then, passed back the same way: steps recorded or let go since change what this says. */
  history: string;
  /** The turn's step is applied in History. */
  applied: boolean;
  /** The later step that already took the turn back on its own, while it is applied. */
  revertedBy?: { entryId: string; label: string };
  /** Made in a conversation that doesn't hold the site now (#5170): it is that conversation's to undo on its own. */
  elsewhere?: true;
  /** History can't step back (or forward) to it in one go: that would go through more than one conversation's steps. */
  stepBlocked?: true;
  changes: StepChange[];
  /** History no longer holds the versions the turn's step names, so what it changed can't be shown. */
  detailsLost?: boolean;
  /** The applied changes made after it, oldest first. */
  later: TurnLaterChange[];
  /** Undone changes after History's position, which any new change (a revert too) leaves no longer redoable. */
  redoable: number;
  /** Whether the turn can be taken back on its own, keeping every later change; otherwise why not. */
  revert: { ok: true } | { ok: false; reason: string };
  /** The changes of the turn this review is of (#4549), by their keys and names, when it is of some of them only. */
  items?: Array<{ key: string; name: string }>;
}

/** What one change of an AI turn is, as its card lists it (#4549). */
export type AiTurnRowKind =
  'page' | 'component' | 'code' | 'site' | 'styles' | 'library' | 'collection' | 'entry' | 'source' | 'project' | 'notes' | 'endpoint';

/**
 * One change of an AI turn, as its result card lists it (#4549): one document the turn's History step wrote (a page,
 * the site settings with the header and footer, a component with its code), named the way the editor names it. It is
 * undone on its own as a whole, by its `key`, which stays the same for as long as History holds the step.
 */
export interface AiTurnRow {
  key: string;
  kind: AiTurnRowKind;
  /** What it is: a page by its title, a component by its name, "Site settings". */
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** What changed in it, property by property, with the values it had and was given. */
  changes: StepChange[];
  /** Its code before and after the turn (empty where there was none), compared line by line: code and text files only. */
  text?: { before: string; after: string };
  /** Where it is in the editor, as a change the card can open: absent when there is nowhere to show it. */
  target?: ChatChange;
  /** It goes back only with the whole turn (an API endpoint's files, #1974): with Undo, or from History. */
  wholeTurn?: true;
}

/**
 * The changes of AI turn `entryId` (a History step), one row each (#4549). `wholeOnly` says why all of it goes back
 * only together, when that is so (the turn also changed the site's API endpoints): its other rows can still go on their own. `gone` when History no longer
 * holds the step or what it changed; `unavailable` when the project is not open as asked.
 */
export type AiTurnChanges =
  | { state: 'found'; entryId: string; runId: string; rows: AiTurnRow[]; wholeOnly?: string }
  | { state: 'gone' }
  | { state: 'unavailable'; message: string };

/**
 * The pictures of one component an AI turn changed in place, before and after it (#3466): still being taken, both
 * pictures as PNG data URLs, why they could not be taken, or gone (pruned from the project's cache, or never kept).
 */
export type AiTurnCapture = { definitionId: string; name: string } & (
  { state: 'pending' } | { state: 'ready'; before: string; after: string } | { state: 'failed'; message: string } | { state: 'gone' }
);

/**
 * The pictures of an AI turn's components (#3466): each component its History step changed in place, none when it
 * changed none; `gone` when History no longer holds the step; `unavailable` when the project is not open as asked.
 */
export type AiTurnCaptures =
  | { state: 'found'; entryId: string; runId: string; captures: AiTurnCapture[] }
  | { state: 'gone' }
  | { state: 'unavailable'; message: string };

/** One saved version of the site, as History lists it (issue 260). */
export interface SavedVersionInfo {
  id: string;
  name: string;
  /** When it was saved (ISO time). */
  time: string;
  /** Saved by the app, not the author: before a restore, as the way back to the work it replaced, or after one. */
  auto: boolean;
  /** Saved by the app after a restore, with Git snapshots on: the site as that restore left it (#1155). */
  restored?: boolean;
  /** Protected from being deleted until it is unpinned (#2405). */
  pinned?: boolean;
  /** The project as it was handed over (#2405). */
  handover?: boolean;
  /** How many pages it holds. */
  pages: number;
  /**
   * What deleting it frees: what no other saved version also holds. Null for a version saved with Git snapshots on,
   * whose snapshot stays in the project's version history when it is deleted from the list: at most the few files kept
   * beside the history (an external source's settings) are freed.
   */
  bytes: number | null;
  /** Files its documents name that were missing from the project folder when it was saved. */
  missing: string[];
}

/** The saved versions of the open project. */
export interface VersionsInfo {
  /** Newest first. */
  list: SavedVersionInfo[];
  /** What all saved versions take together, each file counted once. */
  bytes: number;
  /**
   * Of `bytes`, what the project's version history takes (versions saved with Git snapshots on): kept for good, since
   * deleting a version from the list leaves its snapshot there. Absent when the project has none.
   */
  historyBytes?: number;
  /** Why versions can't be saved or deleted (their list could not be read), if so. */
  problem?: string;
  /**
   * What the versions take is still being measured (#4398), a moment after the project opens: until then `bytes`,
   * `historyBytes` and each version's own `bytes` (but for null, a version in Git) say nothing.
   */
  sizesPending?: true;
}

/**
 * Work the saved versions don't hold (#4621): the site matches none of them. `since` is when the oldest of that work was
 * made (ISO time), as History and this opening of the project know it, and `edits` how many History steps it takes.
 */
export interface UnversionedWork {
  since: string;
  edits: number;
}

/** What restoring a saved version would change in the project as it is now. */
export interface VersionReview {
  /** The revision this was worked out at: a restore passes it back, and a project changed since is refused. */
  revision: number;
  /** Why the version can't be restored, if so. */
  problem?: string;
  /** Page titles: pages that come back, pages that go, and pages that change. */
  pages: { back: string[]; gone: string[]; changed: string[] };
  /** Collection entries, named by title: entries that come back, go, and change. */
  entries: { back: string[]; gone: string[]; changed: string[] };
  /** Collection names: collections that come back, go, and whose own settings change. */
  collections: { back: string[]; gone: string[]; changed: string[] };
  /** External data sources, named: sources that come back, go, and whose settings or converter change (#2281). */
  sources: { back: string[]; gone: string[]; changed: string[] };
  /** Site settings (name, header, footer, addresses) change. */
  site: boolean;
  /** Site styles (colors, fonts, spacing, or the theme release they follow) change. */
  styles: boolean;
  /** How many components change, come back or go. */
  components: number;
  /** The image and font library changes. */
  library: boolean;
  /** The project's to-do list changes: the version holds other tasks, or none (#1927). */
  tasks: boolean;
  /** The site's author directory changes: the version holds other author profiles, or none (#4325). */
  authors: boolean;
  /** A document none of the other fields names changes: the review still says so, never an empty list (#2281). */
  other: boolean;
  /** Any of the project's documents change, so the restore is a History step that Undo takes back (#1947); otherwise it puts back files only. */
  documents: boolean;
  /** Files put back in the project folder: missing now, or holding something else. */
  files: string[];
  /** Of those, the files there now holding something else: Undo leaves them as the version has them. */
  replaced: string[];
  /** Files the restore that saved this version put where none were, which restoring it leaves (Undo of that needs them). */
  left: string[];
  /** Files its documents name that were missing when it was saved: restoring can't bring them back. */
  missing: string[];
  /**
   * With Git snapshots on, the other files of the site that differ from its snapshot (hand-written code, setup and
   * public files, as project paths): restoring doesn't copy them from it (#1396).
   */
  others: string[];
  /** Restoring would change nothing: its documents and the media they name already match (`others` may still differ). */
  unchanged: boolean;
  /**
   * Every project path that differs between the site now and the version, one row each, for the review's line-by-line
   * diffs (#4620): documents (a component's document and its code are two rows), media put back and other files.
   */
  items: VersionReviewItem[];
  /**
   * The pages, collection entries and media files the version can put back one at a time (#4619): each one it holds
   * that is gone from the site since, or there now and different. One the version doesn't hold is never listed.
   */
  restorable: VersionRestoreItem[];
}

/** A page, collection entry or media file a saved version can put back on its own, from its review (#4619). */
export interface VersionRestoreItem {
  kind: 'page' | 'entry' | 'media';
  /** Its project path: the page's or entry's document, or the media file. It names the item to restore. */
  path: string;
  /** Its title as the version has it, or a media file's own name. */
  title: string;
  /** Where it is: a page's address, an entry's collection, the folder of a media file. */
  detail: string;
  /** `back`: gone from the site since the version was saved; `changed`: there now and different. */
  status: 'back' | 'changed';
  /**
   * What the site holds there now, as the restore checks it was reviewed: the SHA-256 of the document's text or of the
   * file's bytes, null when there is none.
   */
  current: string | null;
  /** Why it can't be put back on its own, when that is known from the review. */
  problem?: string;
  /** Putting it back changes the site's design, which Content mode refuses (#2403). */
  design: boolean;
}

/** Which item of a saved version to restore on its own (#4619), as its review saw it. */
export interface VersionItemTarget {
  /** VersionRestoreItem.path. */
  path: string;
  /** VersionRestoreItem.current: anything else there now is a change since the review, and nothing is restored. */
  current: string | null;
  /** The author agreed to replace the media file there now with the version's. */
  replace?: boolean;
  /** RestoreReviewed.designOwner. */
  designOwner?: string | null;
}

/** What a saved version's review saw, which a restore of the whole version holds to. */
export interface RestoreReviewed {
  files: string[];
  replaced: string[];
  others?: string[];
  /**
   * The conversation whose design the editor named as the one restoring changes (ProjectSnapshot.designOwner, null for
   * none), as Restore was pressed (#5438): another taking the site since, even with the same documents, is `stale`.
   */
  designOwner?: string | null;
}

export interface RestoreVersionItemResult {
  ok: boolean;
  /** Why it was refused; on success, anything the author should still know (a file the disk couldn't confirm stored). */
  message?: string;
  revision?: number;
  /** The History step that put back a page or entry, for its Undo. */
  entryId?: string;
  /** The saved version that holds the media file the restore replaced: Undo can't bring a file back. */
  backup?: { id: string; name: string };
  /** The item changed since the version was reviewed: review it again. */
  stale?: boolean;
  /** The item already matched the version, so nothing changed. */
  unchanged?: boolean;
}

/** One file that differs between the site now and a saved version, as its review lists it to expand (#4620). */
export interface VersionReviewItem {
  /** Its project path: what `versionDiff` reads. */
  path: string;
  /** What it is, as the review names it: “Page “Home””, “Site settings”, or its path for a file. */
  label: string;
  /** Restoring brings it back, removes it, or changes it; `kept`: an other file (`others`), which restoring leaves as it is. */
  change: 'back' | 'gone' | 'changed' | 'kept';
}

/** A file of a saved version's review on each side, for its diff (#4620): as text, or why it isn't shown as text. */
export type VersionDiff = { ok: true; now: FileText; saved: FileText } | { ok: false; message: string };

/** A page of a saved version, as its view lists the pages to choose from (#4062). */
export interface SavedVersionPageInfo {
  id: string;
  /** Its title as the version has it. */
  title: string;
  /** Its address in the version's site. */
  route: string;
}

/**
 * A page of a saved version prepared for its view on the preview server running now (#4062): released, as a component
 * preview is, with `releaseComponentPreview(key)`.
 */
export type SavedVersionPage =
  | { ok: true; key: string; path: string; pageId: string; pages: SavedVersionPageInfo[] }
  /** With the version's pages (and the one asked for) when it was read and only that page couldn't be shown. */
  | { ok: false; message: string; pages?: SavedVersionPageInfo[]; pageId?: string };

/**
 * The design a live branch preview shows (#5172): a conversation branch's design state, at its head (where its
 * committed changes have reached) or its base (where it was forked), or a state ref (ConversationDesignState) while some
 * branch's head or base is still that state.
 */
export type BranchPreviewSource = { conversationId: string; at: 'head' | 'base' } | { stateRef: string };

/** Which page of a design a branch preview shows: by its ID, by its address, or (null) its Home, else its first page. */
export type BranchPreviewPage = { pageId: string } | { route: string } | null;

/**
 * A live page preview of a conversation branch's design (#5172) asked of the preview server running now. `handle`, as a
 * result gave it, prepares that preview again in its place (its branch's head moved, or another page is wanted); none
 * starts a new one.
 */
export interface BranchPagePreviewRequest {
  source: BranchPreviewSource;
  page: BranchPreviewPage;
  handle?: string;
}

/**
 * Why a branch preview was not prepared (#5172), for the editor to act on: `page-missing`, the design has no such page
 * (choose another of its pages); `not-running`, the preview server isn't running now (ask again once it is);
 * `state-unavailable`, no branch holds that design now, or what it stored can't be read; `preview-gone`, the handle was
 * released, or let go as the preview stopped (prepare a new one); `project-closed`, the opening is no longer the open
 * project; `invalid-request`, the request is not one; `prepare-failed`, the page couldn't be made or written.
 */
export type BranchPreviewRefusal =
  'page-missing' | 'not-running' | 'state-unavailable' | 'preview-gone' | 'project-closed' | 'invalid-request' | 'prepare-failed';

/**
 * A branch preview prepared (#5172): the address the preview server shows it at and the key of its files, the design
 * state and page it shows, and every page that design has. Prepared again under the same handle, it gets a new key and
 * address, and the one before goes. Released with `releaseBranchPagePreview(handle)`.
 */
export type BranchPagePreview =
  | { ok: true; handle: string; key: string; path: string; stateRef: string; pageId: string; pages: SavedVersionPageInfo[] }
  /**
   * The design has no such page: its pages are given to choose from, and the handle shows nothing until it is prepared
   * again.
   */
  | { ok: false; reason: 'page-missing'; message: string; handle: string; stateRef: string; pages: SavedVersionPageInfo[] }
  /** Anything else: the handle, when one is given back, keeps what it showed; none given back is no use any more. */
  | { ok: false; reason: Exclude<BranchPreviewRefusal, 'page-missing'>; message: string; handle?: string };

export interface RestoreVersionResult {
  ok: boolean;
  message?: string;
  revision?: number;
  /** The history entry the restore made, for its Undo. Absent when only files changed. */
  entryId?: string;
  /** The saved version that holds the work the restore replaced. */
  backup?: { id: string; name: string };
  /** The project changed since the version was reviewed: review it again. */
  stale?: boolean;
  /** The project already matched the version, so nothing changed. */
  unchanged?: boolean;
  /** How many files that held something else it put back: Undo leaves them, the saved work from before has them. */
  replaced?: number;
  /** Files an earlier restore put back that this one leaves in the project folder. */
  left?: string[];
  /** The other files of the site that differ from the version, which the restore didn't copy from it (VersionReview.others). */
  others?: string[];
  /**
   * With Git snapshots on: why the site as restored is not, or not yet, a saved version of its own, though the restore
   * itself is done (#1155).
   */
  notice?: string;
}

export type RuntimeState =
  | { state: 'idle' }
  | { state: 'preparing'; message: string }
  /**
   * `attempt` numbers a start its process speaks for (Restart names it, so a click never ends a newer one); `steps`,
   * the steps it has begun, the last one under way (#3264). Neither is there while no process speaks for it yet.
   */
  | { state: 'starting'; attempt?: number; steps?: PreviewStartMark[] }
  | { state: 'ready'; url: string }
  | { state: 'error'; message: string; detail?: string }
  /** No preview can run for this project here (a newer format); nothing to retry. */
  | { state: 'unavailable'; message: string };

/**
 * A copy of one version of a file in conflict, saved when the author chose the other version in Project health, so
 * the version that was not used can still be found, read and taken back.
 */
export interface SavedCopy {
  id: string;
  /** The project file it is a copy of. */
  path: string;
  /** canonical: a project document; generated: a file SiteOrigin Builder makes from the pages. */
  kind: 'canonical' | 'generated';
  /**
   * external: the file as it was edited outside the app; builder: SiteOrigin Builder's version; attempted: the version
   * an AI request tried to save before it was rolled back around the external edit.
   */
  side: 'external' | 'builder' | 'attempted';
  /** When it was saved, in milliseconds since 1970. */
  savedAt: number;
  /** Where the copy is, relative to the project folder. */
  file: string;
  /** The version had no file (an AI request that removed it): nothing was written to `file`. */
  removed?: boolean;
}

/**
 * A cloud drive's conflict copy of a project document found beside it (#3836): `home (conflicted copy).json`,
 * `home-LAPTOP.json`, `home 2.json`. The project opens with the original; the copy stays where it is until the author
 * compares the two and chooses which to keep.
 */
export interface CloudCopy {
  /** The copy, relative to the project folder: a file for a page or an entry, a folder for a component or a collection. */
  path: string;
  /** The project document (a folder, for a component or a collection) it is a copy of. */
  original: string;
  kind: 'page' | 'entry' | 'component' | 'collection';
  /** The original is not there (removed since the drive made the copy): keeping the copy puts it back. */
  originalMissing?: true;
}

/** A version of a file as text to show, or why it is not shown as text. */
export type FileText =
  | { state: 'text'; text: string }
  | { state: 'missing' }
  /** `size`: its bytes, where the reader knows them, so a file not shown as text can still say how it differs. */
  | { state: 'binary'; size?: number }
  | { state: 'too-large'; size?: number }
  | { state: 'unreadable' };

/**
 * How a file conflict is settled: the file on disk kept, Builder's version restored, a design's file made code, a
 * deleted code component's component removed, or (a project document) the two versions merged difference by
 * difference (#4624).
 */
export type ConflictChoice = 'keep' | 'restore' | 'convert' | 'remove' | 'merge';

/**
 * A live session's copy editor's way into the host's project (#1318): the project stays read-only to it but for the
 * words of the text on its pages and the copy and pictures of the components placed there that the host lets a copy
 * editor change. The host checks every edit again (engine/copy-editor.ts).
 */
export interface CopyOnlyGrant {
  /** By design, the properties of a placed component a copy editor may change (engine/copy-editor.ts copyEditableProps). */
  props: Record<string, string[]>;
  /** Editing is paused for now (the host reconnecting, its AI making changes): the read-only reason says why. */
  paused: boolean;
}

/** Which conversation's design the site holds (ProjectSnapshot.canvasBranch, #5398). */
export interface CanvasBranch {
  /** The conversation whose branch the site's saves go to: a branch's design is applied onto it (#5177). */
  conversationId: string;
  /**
   * Whether the site is known to be that conversation's design. Not while it holds what no branch's design is (changed
   * outside the app since the project last saw it), or a design its own couldn't be read in place of: the site is then
   * no branch's to show as on the canvas, though its saves still go to that conversation.
   */
  known: boolean;
}

export interface ProjectSnapshot {
  dir: string;
  state: ProjectState;
  revision: number;
  history: HistoryInfo;
  diagnostics: Diagnostic[];
  runtime: RuntimeState;
  recoveryNotes: string[];
  aiBusy: boolean;
  /** The AI request being worked on, while `aiBusy`. */
  aiRunId?: string | null;
  /**
   * Whose design the site holds (#5170), which is not always the conversation the chat has open (#5398): an open that
   * can't put its design there (a request at work in another, Content mode) leaves the site to the one before, and Undo
   * of a switch gives it back. Null while none holds it; absent for a live session's guest.
   */
  canvasBranch?: CanvasBranch | null;
  assetUsage: Record<string, number>;
  /** Library images whose files are missing from the project folder, as last checked. */
  missingAssets: MissingAssetFiles[];
  /**
   * Files changed outside the app. canonical: a project document (keep or restore); generated: a derived file (restore,
   * or, for a design's own file, `convert` into a code component in the design's place).
   */
  conflicts: Array<{
    path: string;
    reason: string;
    kind: 'canonical' | 'generated';
    builderMissing?: boolean;
    /** The file was deleted outside the app: keeping the file on disk keeps it deleted. */
    diskMissing?: boolean;
    aiRun?: boolean;
    convert?: { definitionId: string };
    deletedCode?: { definitionId: string };
  }>;
  /** Copies of the versions the author chose against when settling conflicts, newest first. */
  savedCopies?: SavedCopy[];
  /** The cloud drives' conflict copies found beside the project's documents (#3836), for the author to settle. */
  cloudCopies?: CloudCopy[];
  /**
   * Route modules of pages served as plain HTML that the project's files on disk keep out (its own route files, or
   * generated code edited outside the app), so those pages load their scripts (see generator/static-pages.ts).
   */
  keptPageModules?: string[];
  /**
   * Set when the project is open for inspection only (a newer format, or another app is editing it), or open to a live
   * session's copy editor, who changes only its words and pictures (`copyOnly`).
   */
  readOnly?: {
    reason: string;
    canUnlock: boolean;
    copyOnly?: CopyOnlyGrant;
    /** Its theme is not installed here (#4993): `project.missingTheme` says what can be downloaded for it. */
    themeMissing?: true;
  } | null;
  /** Installed theme components with a newer version in the theme. */
  themeUpdates?: ThemeUpdates;
  localState: LocalWorkspaceState;
  /** Names this opening of the project; workspace saves carry it, so one meant for another opening is dropped. */
  workspaceKey: string;
  /** What this opening of the project exported, newest first. */
  recentExports: RecentExport[];
  /**
   * Whether the project has a copy off this computer, and its automatic backups (#5514): this computer's own, never a
   * live session guest's. Absent until it is known.
   */
  backup?: BackupStatus;
  /** How each external source's last syncs in the editor went (#1859), by source ID: kept on this computer, never in the project. */
  sourceSyncStatus?: Record<string, SourceSyncStatus>;
  /**
   * What a visitor of the website would get that its last export from this computer left out (#2137), with when and
   * where that export went. Absent before the website's first export; null while nothing has changed since.
   */
  unexported?: UnexportedChanges | null;
  /**
   * Whether the live site is up to date with the project, and when and where it was last published (#2649): of the host
   * and the Git repository the project is bound to. Null with neither; absent while not yet read, or open read-only.
   */
  publishStatus?: PublishStatus | null;
  /** What the last website export measured of each page's first visit (#1488), and whether the project changed since. */
  performance?: PerformanceStatus | null;
  /** Named versions of the site saved in this project. */
  versions?: VersionsInfo;
  /**
   * The saved versions the site matches as it is now (#4216): those whose review would find nothing to restore, by ID.
   * Empty when none does; absent while that is still being worked out for the site as it is now.
   */
  matchingVersions?: string[];
  /**
   * Work no saved version holds yet (#4621), for the toolbar's reminder to save a version. Null while the site matches a
   * saved version, and in a project open read-only or whose versions can't be read.
   */
  unversioned?: UnversionedWork | null;
  /** A save that failed, until a later one succeeds (or, when unfinished, until the project is reopened). */
  saveFailure?: SaveFailure | null;
  /**
   * The picture of the first page kept from the project's last opening, which this opening may show while its preview
   * starts (#1766): only when it was made from the files the project holds now. The editor has its bytes from
   * `projects.keptPicture`, by this token.
   */
  keptPage?: KeptPageInfo;
  /**
   * A new project's first page as its starter made it, which this opening may show while the website tools are set up
   * and the preview starts (#3832): its page and address. The editor asks for its picture at the frame it shows it in
   * (`project.starterPicture`). Gone once the project is not as it was made, or the picture has done its part.
   */
  starterPage?: { pageId: string; route: string };
  /**
   * The AI conversation whose design the site holds now (#5406), as the project's History has it (#5168): what is
   * edited, published and exported is that conversation's branch. Absent when none does, or whose it is isn't known.
   */
  designOwner?: string;
  /** Set when the site holds a design no conversation is known to have (a switch that couldn't read its design, say). */
  designUnknown?: true;
  /**
   * How many times another conversation's design has been put on the site (#5406). An export or a publish sends the
   * count it was asked for on as `designSeen`, and stops if another design landed before the project is captured.
   */
  designPuts?: number;
}

/**
 * A save that did not reach the disk. `failed`: nothing of it was written, so the project is as it was before it and
 * the next save that succeeds clears this. `unfinished`: part of it may have been written, so nothing more is saved
 * until Retry in Project health (#3840), or closing and reopening the project, finishes it.
 */
export interface SaveFailure {
  kind: 'failed' | 'unfinished';
  /** The change that was being saved, as history names it, when known. */
  label?: string;
  /** What went wrong, in the system's words. */
  message: string;
  /** For an unfinished save: why the last Retry of it did not finish it, in plain words, until one does. */
  retryError?: string;
}

/**
 * What became of Retry on a save that did not finish (#3840). `finished`: the journal of the save that stopped was
 * finished, so what it saved is in the project now (or held in Project health, where a file changed outside the app
 * meanwhile); otherwise there was none to finish (or it could not be read and was set aside), and an edit it held is made
 * again. `notes`: what finishing it found to tell, as reopening the project tells of it.
 */
export type RetrySaveResult = { ok: true; finished: boolean; notes: string[] } | { ok: false; message: string };

/** The largest draft kept (its data as JSON, in UTF-8 bytes): room for the longest text a commit takes, as rich text. */
export const KEPT_DRAFT_BYTES = 2 * 1024 * 1024;

/**
 * Text typed in the editor and not yet in its project, as this computer keeps it (#3839): `kind` says what it is for and
 * `data` is that kind's own record. `seq` orders versions of one draft: an older one never replaces a newer one.
 */
export interface KeptDraft {
  id: string;
  kind: string;
  seq: number;
  /** When it was kept (ms since the epoch). */
  at: number;
  data: unknown;
}

export interface LocalWorkspaceState {
  pageId?: string;
  viewport?: number;
  zoom?: number | 'fit';
  leftTab?: string;
  rightTab?: string;
  /**
   * The widths the sidebar and the right side were last given; a small window draws them narrower. The right side has one
   * width, whichever of the AI, the Inspector and Site styles shows (#3021).
   */
  leftWidth?: number;
  rightWidth?: number;
  /** Whether the AI column was showing (#2895). */
  aiOpen?: boolean;
  /** Unsent AI messages, keyed by the conversation they were written in. */
  chatDrafts?: Record<string, string>;
  /** Library images attached to those unsent messages, by asset ID, keyed the same way. */
  chatImages?: Record<string, string[]>;
  /** Text files attached to those unsent messages (#1925), keyed the same way: kept whole, since nothing else holds them. */
  chatTextFiles?: Record<string, ChatTextFile[]>;
  /** Canvas screenshots attached to those unsent messages (#4538), keyed the same way; their pictures are in the chat folder. */
  chatScreenshots?: Record<string, ChatScreenshot[]>;
  /** The comment pins dropped on the canvas and not yet sent (#4547), with the number the next takes; their crops are in the chat folder. */
  commentPins?: CommentPinsState;
  /** The AI conversations in which the author allowed the whole site, by ID (#1412): they keep it when reopened. */
  chatSiteGrants?: Record<string, true>;
  /** The AI conversation that was open, shown again (with its draft) when the project reopens. */
  chatConversation?: string;
  /** Whether the next AI message was set to be a read-only question, so an unsent question stays one. */
  chatMode?: 'edit' | 'ask';
  /** The starter's sample contact details the author chose to keep, which the export no longer reviews. */
  keptSamples?: string[];
  /**
   * The Public URL the author chose to keep while the site is published at another address (#2641), with that address:
   * either changing asks again. Null once the choice is reviewed again.
   */
  keptPublicUrl?: { url: string; live: string } | null;
  /**
   * The sample content Project health names that the author chose to keep as it is, each at its own place with its own
   * value (pipeline/sample-content.ts, keptSampleKey).
   */
  keptSampleContent?: string[];
  /** What the Component showcase placed to show its designs' defaults and photos, which Project health never names. */
  sampleFixtures?: string[];
  /** The element last selected on each page, by page ID, so a page opened again resumes there (lib/page-place). */
  pagePlaces?: Record<string, ElementRef>;
  /** A new Business site's Get started list (shared/first-steps): what the starter made, and how far the author is. */
  firstSteps?: FirstStepsRecord;
  /** The new starter's Personalize with AI card (#4996): whether it is closed for good, and the answers kept for a retry. */
  personalize?: PersonalizeRecord;
  /**
   * What the author told the startup chat on Welcome about the site (#5341), kept for a project made from one of its
   * recommendations until the author's first request to the assistant takes it, or the author removes it. Only main
   * writes it: a save from the editor never carries it.
   */
  startupBrief?: StartupBrief;
  /** The image replacements whose alt text checks the author has not finished (Assets), oldest first (#1864). */
  altReviews?: SavedAltReview[];
}

/**
 * An image replacement whose uses kept alt text written for the old picture, or none, for the author to check in
 * Assets (renderer lib/alt-review). Kept until Done, or until every use has been dealt with.
 */
export interface SavedAltReview {
  /** The replacement's History step: undone, its check is hidden; redone, listed again. */
  entryId: string;
  /** The image replaced, and the one shown in its place: the same image when Locate file gave it a new picture. */
  assetId: string;
  withId: string;
  /** The uses to check, with the alt text each was left with. */
  review: AltReview[];
  /**
   * For Locate file, the picture it gave the image (its hash): the check is of that picture, so it is hidden while
   * another one is the image's file (a later Locate file, or this one undone).
   */
  picture?: string;
}

/**
 * A theme that can't make a starting point (#5142), and the installed releases it was checked under (`releasesKey`,
 * catalogue/index.ts): any change to them, a rebuild under the same version included, has it asked afresh.
 */
export interface StarterRefusal {
  themeId: string;
  releases: string;
}

export interface CreateProjectOptions {
  name: string;
  parentDir: string;
  /** One of the theme's site kits by ID, `blank`, or the dev-only `showcase` (catalogue/starters.ts startersFor). */
  starter: string;
  sampleImages: boolean;
  /** The theme the site starts with; without one, the default theme. Themes of one family can be swapped in Site styles; any other is a redesign. */
  themeId?: string;
  /** One of the theme's style variations, over the kit's own; null: none. */
  variation?: string | null;
  /**
   * A redesign of the open project (engine/redesign.ts): the new site, made from `starter` on `themeId`, takes the open
   * project's site details, collections and entries, and library files. The open project is left as it is.
   */
  redesign?: boolean;
  /**
   * The opening a redesign was asked for in (its snapshot's workspaceKey, #4991): when another project, or another
   * opening of it, is open by the time the creation starts (a theme downloaded first takes a while), nothing is made.
   */
  redesignOpening?: string;
  /** Names this attempt in its progress events, so a dialog follows only its own (another may still be running). */
  attempt?: string;
  /**
   * The folder or file the project starts from (a WordPress site's, or a website's folder, #4562): only read, so the
   * project is never made inside it.
   */
  source?: string;
  /**
   * Made to start from the WordPress site at this path on Welcome (#3698): when that site then can't be read, the project
   * may be deleted again (projects.discardWordPressStart, #4106), if this attempt made its folder.
   */
  wordpressStart?: string;
  /**
   * What the author told the startup chat about the site (#5341), for a project made from one of its recommendations
   * (a site kit, never a redesign or a site started from elsewhere): kept in the new project's workspace state.
   */
  startupBrief?: StartupBrief;
}

/** A copy of the open project, made in `parentDir` in a folder named after `name` (#176). */
export interface DuplicateProjectOptions {
  /**
   * The copy's own name, shown in Recent projects and the toolbar. An exact copy keeps the site's visitor-facing name;
   * a fresh site takes this one.
   */
  name: string;
  parentDir: string;
  /** The snapshot's workspaceKey of the opening Duplicate was chosen in: any other opening refuses it. */
  opening: string;
  /**
   * `copy`: an exact working copy of the site, brief and to-do list included. `fresh`: a new site from this one's
   * structure and styles, with none of its client's details (#2133, engine/fresh-site.ts).
   */
  mode: 'copy' | 'fresh';
}

/**
 * Where a refused Duplicate belongs in its dialog: beside the name (none given, too long, or a folder by that name
 * already there, which another name or folder answers), beside the folder (one that cannot be used, which only
 * another folder answers), or for the whole form.
 */
/**
 * The copy the app holds for the editor's Paste (#3467; main/app-clipboard.ts): the latest Copy, of either kind. Each
 * names the project it was copied in by its folder and its manifest's projectId, together: reopening the project keeps
 * both, Duplicate gives the copy a new projectId, and a copy of the folder made outside the app has another folder.
 * `element`: sections or elements copied from a page; the project that took them holds their content, for that
 * opening only. `component`: a component's design, by its definition ID, pasted as a fresh placement of that same
 * definition; `theme` is set for one installed from a theme (owner 'theme'), with where it came from: the theme's
 * name, and the version the project had and its definitionHash, which a Paste into another project using that theme
 * compares with the version it places there (#3480). One of the project's own is captured as it was copied, with what it places, its styles and its pictures, which the app
 * keeps for a Paste into another project (#3475): `id` names that capture, `role` how Insert places it there, and
 * `origin` where the component first came from (engine/component-package originOf), which a component it lands as there
 * shares. `stays` says why one can't go into another project, when it can't. `inline`: everything it renders is inline,
 * so a Paste into another project puts it inside a selected paragraph or span container, as any other goes beside one.
 */
export type HeldCopy =
  | { kind: 'element'; dir: string; projectId: string }
  | {
      kind: 'component';
      id: string;
      dir: string;
      projectId: string;
      definitionId: string;
      label: string;
      role: 'section' | 'element';
      inline?: true;
      origin?: string;
      stays?: string;
      theme?: ThemeOrigin;
    };
export type ComponentCopy = Extract<HeldCopy, { kind: 'component' }>;

/**
 * A section copied in Webflow's Designer on the system clipboard (#5387), or an HTML snippet copied as text (`kind:
 * 'html'`, #5512), as main reads it for the editor's ⌘V: its payload, or null when there is none or it is too large to
 * paste (`tooLarge`); and its stamp, the same for the same payload left on the clipboard (null when there is none,
 * WEBFLOW_UNREAD when the clipboard couldn't be read), which tells a copy made after a Copy in the editor from the one
 * already there.
 */
export interface WebflowClipboard {
  text: string | null;
  tooLarge?: true;
  kind?: 'html';
  stamp: string | null;
}

/** The theme a copied theme component comes with (#3480): the pack and component, and the version copied. */
export interface ThemeOrigin {
  packId: string;
  /** The theme's name, as the author knows it. */
  packName: string;
  componentId: string;
  /** The theme's version the copied project had the component from. */
  version: string;
  /** definitionHash of the component as the copied project had it. */
  hash: string;
}

export type DuplicateProjectResult =
  { ok: true; dir: string; name: string } | { ok: false; field: 'name' | 'location' | 'form'; message: string };

/**
 * A project to ask about before its website tools run, and why it is asked: Builder has never trusted it in this folder
 * (`new`), trusted it here before its setup files changed (`changed`), or has just unpacked it from a ZIP file into a
 * new folder (`unpacked`).
 */
/**
 * What a project asked about holds (#2406), read before it is trusted (main/project/trust-summary.ts): its page
 * documents, and the code of its own it brings. Each is null when it could not be read, never a guess.
 */
export interface ProjectTrustSummary {
  pages: number | null;
  /** Code components the project owns (a theme's own are not counted). */
  codeComponents: number | null;
  /** API endpoints: +server.js or +server.ts files under src/routes. */
  endpoints: number | null;
  /** External sources with a converter of their own. */
  converters: number | null;
  /** The site's own <head> markup: none, markup without scripts, or scripts. */
  headCode: 'none' | 'markup' | 'scripts' | null;
  /** npm packages beyond the website's own tools. */
  packages: number | null;
}

/** A project to trust before it opens: `summary` says what it holds, when it could be read. */
export type TrustRequest = {
  dir: string;
  name: string;
  reason: 'new' | 'changed' | 'unpacked';
  summary?: ProjectTrustSummary;
  /** The page a siteorigin:// link asked to show (#4578), shown once the project is trusted and open. */
  page?: string;
};

/** A project beside a chosen folder that is not one (the project it is inside, or the one it holds), which Open project offers to open instead (#1433). */
export type NearbyProject = { dir: string; name: string };
/**
 * A project that was not opened because one of its files could not be read (#2151): its folder, the sentence naming the
 * file and why, what Show in folder reveals (the file, or the project's manifest when the file is not there), its
 * entry's folder on Recent projects when it is listed, and the saved versions it could be restored from to open it
 * (#3837), newest first.
 */
export type DamagedProject = { dir: string; reason: string; reveal: string; recent?: string; versions: RepairVersion[] };
/** A saved version a project that won't open could be restored from (#3837): every document it holds reads back and opens. */
export type RepairVersion = { id: string; name: string; time: string };
/**
 * Restoring a project that won't open from one of its saved versions (#3837): the version's name and the folder the
 * project's own documents were kept in, and `closed` when it was the project open here and was closed for it; or why
 * it could not be restored (nothing was changed but what `message` says).
 */
export type RepairProjectResult = { ok: true; name: string; archive: string; closed?: boolean } | { ok: false; message: string };

/**
 * A project ZIP file being unpacked: into a new folder in `dir`, named `folder` unless that name is taken (then a
 * number follows it), with `done` of its `total` files written so far.
 */
export type Unpacking = { name: string; dir: string; folder: string; done: number; total: number };

/**
 * The files of the project in `dir` (its folder named `name`) that a cloud drive left in the cloud only, being
 * downloaded before it opens (#3413): `done` of `total` so far, by the download's `id` (what its Cancel names).
 */
export type Downloading = { id: number; name: string; dir: string; done: number; total: number };

/**
 * What creating a project does about its website tools: install them from copies already on this computer, download
 * some of them, or (without a lock to check) possibly download some.
 */
export type WebsiteTools = 'local' | 'download' | 'unknown';

/** One npm package a project's package.json declares (#1480). */
export interface ProjectPackage {
  name: string;
  /** What package.json asks for: a version (`4.1.0`), a range or a tag. */
  wanted: string;
  section: 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';
  /** The version set up in the project's website tools, or null when it is not set up there. */
  installed: string | null;
  /** One of the website's own tools (Svelte, SvelteKit, Vite), which Packages never changes or removes. */
  tool: boolean;
  /** What the version set up says of itself (#4631), or null when it is not set up or does not say. */
  description: string | null;
  license: string | null;
  /** Its website and its source code, as `https:` addresses, when the version set up names them. */
  homepage: string | null;
  repository: string | null;
  /** Whether the version set up asks npm to run install scripts, which SiteOrigin Builder never runs. */
  installScripts: boolean;
  /** What may stop the version set up working, as far as the project's own files tell (#4631). */
  warnings: PackageWarning[];
}

/**
 * Something about a package set up in the project that may stop it working, found without the network (#4631): a
 * package it needs alongside it (a peer) missing or at a version it doesn't ask for, or a Node.js it doesn't ask for.
 */
export type PackageWarning =
  { kind: 'peer'; peer: string; wants: string; installed: string | null } | { kind: 'engines'; wants: string; node: string };

/** The open project's npm packages, and why they can't be changed now (null when they can). */
export interface ProjectPackages {
  packages: ProjectPackage[];
  locked: string | null;
  /** Whether the author let Packages ask the public npm registry about packages for this project (#4631). */
  registryAllowed: boolean;
  /**
   * Whether the project's npm settings (.npmrc) name a registry of their own, which packages are then added from:
   * it may have other packages and versions than the public registry Packages searches.
   */
  ownRegistry: boolean;
  /** Whether the author let the security check send the project's public packages to npm (#4632), apart from the registry. */
  advisoriesAllowed: boolean;
  /** The last check for updates of this opening of the project (#4632), or null when none ran. */
  updates: PackageUpdatesCheck | null;
  /** The last security check of this opening of the project (#4632), or null when none ran. */
  advisories: PackageAdvisoriesCheck | null;
}

/**
 * How far a package's latest version is from the one set up (#4632): a patch or a minor update keeps its API; a
 * major one (a minor one below 1.0, as npm's carets read it) may break the code using it.
 */
export type PackageUpdateKind = 'patch' | 'minor' | 'major';

/** A newer version of one of the project's own packages on the public npm registry (#4632). */
export interface PackageUpdate {
  name: string;
  /** The version set up. */
  installed: string;
  latest: string;
  kind: PackageUpdateKind;
  /** Where its releases are told of: its source's releases page, else its versions on npm's website. */
  releases: string;
}

/** What a check for updates found (#4632). */
export interface PackageUpdatesCheck {
  /** When it ended (ms since the epoch). */
  checkedAt: number;
  updates: PackageUpdate[];
  /** How many packages are at their latest version. */
  current: number;
  /** Packages whose latest version couldn't be read, each with why. */
  failed: Array<{ name: string; message: string }>;
  /** Packages not checked: not set up, or asked for by something other than a version, range or tag (a folder, Git). */
  skipped: number;
  /** Ran out of time before every package was asked about: those are among `failed`. */
  timedOut: boolean;
}

/** How serious a security advisory is, as npm rates it (#4632). */
export type AdvisorySeverity = 'critical' | 'high' | 'moderate' | 'low' | 'info';

/** A security advisory npm has for a package the project has set up (#4632). */
export interface PackageAdvisory {
  name: string;
  /** The versions set up that it is about. */
  versions: string[];
  severity: AdvisorySeverity;
  title: string;
  /** Its page, as an `https:` address, or null. */
  url: string | null;
  /** The versions it is about, as npm says them (`<4.17.21`), or null. */
  range: string | null;
  id: string | null;
}

/** Packages the security check never names to npm (#4632), counted by where they come from. */
export interface AdvisorySkips {
  /** From a registry other than the public one. */
  private: number;
  /** From a folder or a file on this computer, or linked to one. */
  local: number;
  git: number;
  /** One of the project's own workspaces. */
  workspace: number;
  /** Where it came from can't be told from the lock (no `resolved`, or not the registry's own tarball of it). */
  unverified: number;
}

/** What a security check found (#4632). */
export interface PackageAdvisoriesCheck {
  checkedAt: number;
  advisories: PackageAdvisory[];
  /** How many packages (by name, every version of each) were sent. */
  checked: number;
  skipped: AdvisorySkips;
  /** Public packages past the most one check sends, not checked. */
  over: number;
  /** Advisories npm sent that couldn't be read (no severity or range it knows): the check may be incomplete. */
  unreadable: number;
}

/**
 * A place the project's own files use an npm package (#4633): an import in code (`import`, `export … from`, `import()`,
 * `require()`), a stylesheet's `@import` or `@use`, or a command one of package.json's scripts runs.
 */
export interface PackageSpot {
  /** The package used. */
  name: string;
  /** The part of the package imported (`mini` of `zod/mini`), or null for the package itself. */
  subpath: string | null;
  /** What was written there: the module imported, or the command a script runs. */
  spec: string;
  kind: 'import' | 'dynamic' | 'require' | 'css' | 'script';
  /** The project-relative file, `package.json` for a script, a code component's own path for its code. */
  file: string;
  line: number;
  column: number;
  /** The code component whose code it is, when it is one's. */
  component?: { id: string; name: string };
  /** The script it is in, for a script's command. */
  script?: string;
}

/**
 * Where the project uses one package (#4633), as far as an offline scan of its files read. `complete` is false when
 * the scan stopped at its bounds: no spot then never means the package is unused.
 */
export interface PackageUsage {
  name: string;
  spots: PackageSpot[];
  complete: boolean;
}

/** A package the public npm registry found for a search (#4631), at its latest version. */
export interface PackageSearchHit {
  name: string;
  version: string;
  description: string | null;
}

/**
 * What to know before adding a package from the registry (#4631), none of which stops it being added: its version is
 * deprecated, the package was first published less than 14 days ago, it is downloaded fewer than 500 times a week, or
 * the version runs install scripts (which SiteOrigin Builder never runs).
 */
export type PackageCaution = 'deprecated' | 'very-new' | 'few-downloads' | 'install-scripts';

/** What the public npm registry says of a package (#4631), at its latest version or the one asked about. */
export interface PackageRegistryDetails {
  name: string;
  /** The version described, or null when the registry's record of the package couldn't be read. */
  version: string | null;
  description: string | null;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  /** The registry's reason the version is deprecated, or null when it isn't (or couldn't be read). */
  deprecated: string | null;
  /** When the package was first published (ISO), or null when unknown. */
  created: string | null;
  /** Downloads in the last week, or null when unknown. */
  weeklyDownloads: number | null;
  /** Whether the version runs install scripts, or null when unknown. */
  installScripts: boolean | null;
  cautions: PackageCaution[];
  /**
   * What couldn't be read, so the cautions it would show are unknown: the package's record, its downloads; `retry`
   * when trying again may bring them.
   */
  missing: { record?: string; downloads?: string; retry?: boolean };
}

/** Why the registry couldn't answer (#4631): `retry` when trying again may help (offline, a timeout, the registry busy). */
export type RegistryResult<T> = { ok: true; value: T } | { ok: false; message: string; retry: boolean };

/** A change to a project's npm packages: add or update one (`name` or `name@version`), remove one by name, or update several. */
export type PackageChange =
  | { add: string; remove?: never; update?: never }
  | { remove: string; add?: never; update?: never }
  /** Several of the project's own packages updated together, each to the exact version named (`zod@4.1.0`), in one resolution (#4632). */
  | { update: string[]; add?: never; remove?: never };

/** What reviewPackageChange worked out (#4634): why not, nothing to change (`message`), or a change to review. */
export type PackageReviewResult =
  | { ok: false; message: string; review?: never }
  | { ok: true; message: string; review?: never }
  | { ok: true; review: PackageReview; message?: never };

/** A change to a project's packages as npm worked it out, before anything of the project is changed (#4634). */
export interface PackageReview {
  /** Given to applyPackageChange to make exactly this change. */
  token: string;
  /** What was asked, in words: `Update “zod” to its latest version`. */
  title: string;
  /** Every package whose entry changes, by name. Empty when only packages they depend on change. */
  diff: PackageDiffEntry[];
}

/** A step of package work (#4634), in the order a change takes them; `restoring` puts the files back. */
export type PackageChangePhase = 'resolving' | 'installing' | 'verifying' | 'restoring';

/** Where package work has got to (#4634), sent as `packages:progress` events. */
export interface PackageChangeProgress {
  opening: string;
  /** The work's `id`, as it was asked with. */
  id: string;
  phase: PackageChangePhase;
  /** Its place among the steps (1-based), of `total`. */
  step: number;
  total: number;
  /** npm's output so far, cleaned of secrets, its newest PACKAGE_LOG_LIMIT bytes. */
  log: string;
  /** Older output was let go to keep the log within the limit. */
  trimmed: boolean;
  /** Whether a stop is still taken: not while the files are being put back. */
  cancellable: boolean;
}

/** How applyPackageChange or rollbackPackageChange ended (#4634). */
export interface PackageChangeResult {
  ok: boolean;
  message: string;
  /** The change landed and was checked: give this to rollbackPackageChange to put the files back. */
  undo?: string;
  /** What the check after the change found wrong: each code component import the new packages don't have. */
  problems?: string[];
  /** The files were put back as they were before the change. */
  rolledBack?: boolean;
  /** Putting the files back failed: these still differ from what they were. */
  stillDiffer?: string[];
}

/** One package whose entry a change to the project's packages changes (#4634), as npm worked it out away from the project. */
export interface PackageDiffEntry {
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** Where package.json keeps it (after the change; before it, for one removed). */
  section: 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';
  /** Where package.json kept it before, when the change moves it. */
  fromSection?: PackageDiffEntry['section'];
  /** The version or range package.json asks for, before and after: null where it isn't declared. */
  wantedBefore: string | null;
  wantedAfter: string | null;
  /** The version the lock resolves it to, before and after: null where it has none. */
  resolvedBefore: string | null;
  resolvedAfter: string | null;
  /** Across a major version (a minor one below 1.0): code using it may need changes. */
  major: boolean;
}

export interface ProgressEvent {
  /** `preview`: the project opening in the editor, its website tools then set up behind it (#3830). */
  step: 'files' | 'preview' | 'done' | 'error';
  message: string;
  detail?: string;
  /** The attempt this is about, as its create call named it. */
  attempt?: string;
}

/** Files and bytes on disk. */
export interface StorageSize {
  files: number;
  bytes: number;
}

/**
 * Freeing the space that removed images and fonts take. History is trimmed from its ends only, so every step
 * that stays still undoes and redoes; the files only the dropped steps could bring back are then deleted.
 */
export interface ReclaimPlan {
  /** Names exactly this plan: a reclaim with another key (the project changed since) is refused. */
  key: string;
  /** The removed files deleted, and the history versions only the dropped steps used. */
  files: StorageSize;
  historyBytes: number;
  /** Undo steps that go, oldest first. They are the oldest steps: everything after them stays undoable. */
  undo: string[];
  /** Redo steps that go, nearest first. They are the furthest ones: those before them can still be redone. */
  redo: string[];
  /** Undo and redo steps that stay. */
  keptUndo: number;
  keptRedo: number;
}

/** What the open project's media and undo history take on disk. */
export interface StorageInfo {
  /** Files the project uses now: library images and fonts with their responsive copies, and files code names. */
  media: StorageSize;
  /** Imported files nothing uses now, kept so that Undo, Redo or recovery can still bring them back. */
  kept: StorageSize;
  /** The saved document versions Undo and Redo restore. */
  history: { steps: number; bytes: number };
  /**
   * Named versions saved in History, with the documents and files each holds. Only deleting a version frees them, but
   * for `historyBytes` (as VersionsInfo), which deleting never frees.
   */
  versions: { count: number; bytes: number; historyBytes?: number };
  /** What freeing up space would do; null when there is nothing to free. */
  reclaim: ReclaimPlan | null;
  /** Why space cannot be freed right now, if so. */
  blocked?: string;
}

/** Exports are written as a new folder or a single ZIP file. */
export type ExportFormat = 'folder' | 'zip';
/**
 * How a website export is made: `cloudflarePages` puts the check Cloudflare Pages runs in front of a Password protected
 * static website (#2619, #3101); without it, its files leave the password to the host (#2620).
 */
export interface StaticExportOptions {
  cloudflarePages?: boolean;
  /** The snapshot's designPuts as it was asked for (#5406). */
  designSeen?: number;
}

/** Which of a project's private documents an editable export is asked to carry (#2194). */
export interface ExportNotesChoice {
  brief: boolean;
  tasks: boolean;
}

/** The author's own word to send them: given for one opening (workspaceKey), and only for those the dialog named. */
export interface ExportNotesConsent extends ExportNotesChoice {
  workspaceKey: string;
}

/**
 * Where the author fixes something an export note, Project health or an SEO finding names: a placed contact form's
 * settings (the setting is found when it is opened, since the form's service may have changed since), a field of Site
 * details, a field of a page's Search & sharing settings, a field of a post (its text, at a picture when `picture`
 * numbers one as the writer does, from 1), or an element of a page, the shared header or footer, or a collection's
 * layout (shown on `entryId`'s page).
 */
export type EditorDestination =
  | {
      kind: 'form';
      owner: OwnerRef;
      nodeId: string;
      setting: 'connection' | 'service' | 'turnstile' | 'fieldKeys' | 'fieldChoices' | 'formName';
      itemId?: string;
    }
  // `notFound` is the Not-found page's settings. `from` goes with `redirects`: the old address that needs a redirect.
  | {
      kind: 'site';
      field:
        | 'name'
        | 'description'
        | 'baseUrl'
        | 'favicon'
        | 'socialImage'
        | 'identity'
        | 'language'
        | 'privacyConsent'
        | 'publisherUrl'
        | 'logo'
        | 'sameAs'
        | 'llmsTxt'
        | 'webmcp'
        | 'crawlerPolicy'
        | 'redirects'
        | 'search'
        | 'headCode'
        | 'verification'
        | 'noindex'
        | 'visibility'
        | 'notFound';
      from?: string;
    }
  /**
   * A section of Site settings that shows only with Developer mode (or, for Deployment, a site built as a Node.js server):
   * reached by turning Developer mode on first when it is off (#2141). Or the Shopify store the site sells from (#4224).
   */
  | { kind: 'siteSection'; section: 'site-deployment' | 'site-endpoints' | 'site-shopify' }
  /** An author of the site's directory (#4332), in Content's Authors, at their name, role or bio. */
  | { kind: 'author'; authorId: string; field?: 'name' | 'role' | 'bio' }
  /** A page's own setting, shown when the page itself is selected: Search & sharing, Structured data, Page, Header & footer, or its Translation review. */
  | {
      kind: 'pageSeo';
      pageId: string;
      field:
        | 'title'
        | 'description'
        | 'noindex'
        | 'canonical'
        | 'socialImage'
        | 'structuredData'
        | 'pageTitle'
        | 'route'
        | 'draft'
        | 'showHeader'
        | 'showFooter'
        | 'translationReview';
    }
  | {
      kind: 'entry';
      collectionId: string;
      entryId: string;
      field: 'title' | 'excerpt' | 'seoTitle' | 'seoDescription' | 'canonical' | 'structuredType' | 'body';
      picture?: number;
    }
  /**
   * A collection, listed in Content with its entries, whose options hold its settings (the switch for its index page
   * among them): where an index with nothing on it is put right, by publishing an entry or turning the index off (#4213).
   */
  | { kind: 'collection'; collectionId: string }
  | { kind: 'element'; owner: OwnerRef; nodeId: string; entryId?: string }
  /**
   * Colors in Site styles, showing one of the site's palettes, with a colour's row (`token`) focused when there is one;
   * or, for a colour one of the site's element defaults chose (`element`, #5386), that element's row in Elements.
   */
  | { kind: 'colors'; scheme: 'light' | 'dark'; token?: string; element?: ElementDefaultTag }
  /**
   * One field of a placement's content: a property, one field of an object (`field`), of a list item (`itemId` and
   * `field`), or a table's row (`itemId`), column (`field`) or cell (both); or a basic element's own image, link or
   * text. `control` lands on an image's description (`alt`) rather than its picker, or on rich text's words (`text`) rather
   * than its formatting buttons.
   */
  | { kind: 'prop'; owner: OwnerRef; nodeId: string; prop: string; itemId?: string; field?: string; control?: 'alt' | 'text' | 'replace' }
  /**
   * An element's Style: a placement's part (`partId`, 'root' for the placement itself) or a basic element's own, at
   * the size (`scope`) its colour was set for, with its Text color or Background row focused when one is named.
   */
  | {
      kind: 'style';
      owner: OwnerRef;
      nodeId: string;
      partId?: string;
      /** One item of the list the part repeats over, styled on its own (#4083): its Style opens on that item alone. */
      itemId?: string;
      prop?: 'color' | 'background';
      scope?: ResponsiveScope;
    };

/** One note about an export, in the order the export said it, with where to fix what it describes when it can be fixed. */
export interface ExportNote {
  message: string;
  destination?: EditorDestination;
}

/** A page of a delivered website, at its address on the website (under the base path) and with its title, and why. */
export interface ExportCheckedPage {
  route: string;
  title: string;
  /** Why it was not checked, or what it showed: lower case, with no closing full stop ("the export ran out of time to open it"). */
  detail: string;
}

/**
 * What the browser check of a delivered website left to do (#1890): the pages it could not open, which nobody has
 * yet seen start in a browser, and those a later check found showing the site's error page. Kept with the export it
 * describes, under an id of its own, so checking the pages again updates that delivery and no other.
 */
export interface ExportBrowserCheck {
  id: string;
  /** How many pages the website has to check, all told. */
  total: number;
  /** The site's public address path ('' or "/studio"): where the pages are once it is served. */
  basePath: string;
  /** Built as a Node.js server, which only starting it serves. */
  nodeServer?: boolean;
  unchecked: ExportCheckedPage[];
  failed: ExportCheckedPage[];
  /**
   * Where in `unchecked` the next check begins: just after the pages the last one had time to begin, so pages that
   * keep running out of time never keep the rest from being checked.
   */
  next?: number;
}

/** Checking a delivered website's unchecked pages again: what is left to check now, or why it could not be done. */
export type RecheckExportResult = { ok: true; check: ExportBrowserCheck; passed: number } | { ok: false; message: string };

/** A production build's failure when nothing in its output names where it was: no page, address or component (#1395). */
export const BUILD_FAILED_UNPLACED = 'The production build failed.';
/** What a website export the author called off says (#1891): it delivered nothing, and touched nothing delivered before. */
export const EXPORT_CANCELLED = 'Website export canceled. Nothing was saved, and earlier exports are unchanged.';

export interface ExportResult {
  ok: boolean;
  path?: string;
  message: string;
  warnings: string[];
  /** The warnings again, with where to fix the ones that can be fixed in the editor. Absent from older results. */
  notes?: ExportNote[];
  /** A failed website build: a report of everything it said, for the author to read and copy into a support request. */
  details?: string;
  revision?: number;
  previewUrl?: string;
  /**
   * A finished website's hosting guidance (how its host shows the not-found page): information for the success screen,
   * never one of the warnings, which are what the author may need to fix.
   */
  hosting?: string;
  /** The short form of `hosting` for a website (#4115): shown first, with `hosting` itself one click away. */
  hostingSummary?: string;
  /** The library image the export stopped for, so the author can open it in Assets. */
  assetId?: string;
  /** The page a failed website build was working on, so the author can open it to fix it. */
  pageId?: string;
  /** Where to fix what stopped a failed website build, most direct first, each offered as a button beside the result. */
  fixes?: EditorDestination[];
  /**
   * The collection layout a failed website build was working in, when it was building an entry's page or one of the
   * collection's index pages: an entry's layout shown on that entry, or the index layout. Absent for a page.
   */
  layout?: ExportLayoutTarget;
  /** A review build's base path (the site's subfolder, or ''), from the snapshot it was built from: where to serve it. */
  basePath?: string;
  /** A review build's pages, with their titles, from the snapshot it was built from: what a review edition can capture. */
  pages?: ReviewPage[];
  /** A review build of a website built as a Node.js server (shared/deploy-target.ts): served by starting it. */
  nodeServer?: boolean;
  /** The author called the website export off before its files were put in place (#1891): nothing was delivered or recorded. */
  cancelled?: boolean;
  /**
   * A website export whose project has website content it left out (#1892): an edit committed while it was built, by the
   * author or a collaborator. The export delivers the snapshot `revision` stands for; exporting again includes the edit.
   */
  laterEdits?: true;
  /** A delivered website some of whose pages the browser check could not open: never one of the warnings. */
  browserCheck?: ExportBrowserCheck;
}

/** A collection layout an export failure leads to (ExportResult.layout): an entry's layout on that entry, or the index layout. */
export type ExportLayoutTarget =
  { collectionId: string; entryId: string; archive?: never } | { collectionId: string; archive: true; entryId?: never };

/**
 * Where a website export has got to (#1891): preparing the isolated copy it builds from, building it, checking the built
 * files, opening its pages in a browser (`done` of `total` finished), putting the folder or ZIP file together, and
 * saving it where it goes. It can be called off until it is saving.
 */
export type ExportStage =
  | { phase: 'prepare' }
  | { phase: 'tools' }
  | { phase: 'build' }
  | { phase: 'verify' }
  | { phase: 'browser'; done: number; total: number }
  | { phase: 'package' }
  | { phase: 'save' };
/** An `export:progress` event: a stage of the website export asked for with `id` (BuilderApi.project.exportStatic). */
export type ExportProgress = ExportStage & { id: string };

/** An export the open project made since it was opened, so the author can find and compare what they handed off. */
export interface RecentExport {
  /** The finished website, or the editable project. */
  kind: 'site' | 'source';
  format: ExportFormat;
  /** The folder or ZIP file that was written. */
  path: string;
  /** The project revision the export was made from. */
  revision: number;
  /** When the export finished (ISO 8601). */
  exportedAt: string;
  /** A website folder's loopback preview, while it runs; it stops when the project closes. */
  previewUrl?: string;
  /** What the export said about what it delivered, kept so the author can come back to it after fixing something. */
  notes?: ExportNote[];
  /** An editable project that carries the project brief or to-do list, at its author's word (#2194). */
  privateNotes?: true;
  /** A website that sends forms through Netlify Forms, which its preview cannot deliver (#1875). */
  netlifyForms?: boolean;
  /** Website content edited while it was built is missing from it (#1892, ExportResult.laterEdits). */
  laterEdits?: true;
  /** What the browser check left to do on this website, as ExportResult's, updated as its pages are checked again. */
  browserCheck?: ExportBrowserCheck;
}

/**
 * A part of the website shared by its pages: its header, footer, settings, styles, library, or a component or
 * collection's own settings; or one of the project's own API endpoints, by route (#3052).
 */
export type UnexportedSharedPart =
  | { kind: 'header' | 'footer' | 'site' | 'styles' | 'media' }
  | { kind: 'component' | 'collection'; id: string; name: string }
  | { kind: 'endpoint'; route: string; added?: true; removed?: true };

/** The project's bound publishing target and how the project stands against its last publish there (#2649). */
export interface PublishStatus extends PublishedSince {
  /** Up to date, changes since the last publish (or one that may not have arrived), or nothing published to it yet. */
  state: 'live' | 'changes' | 'never';
  by: 'host' | 'git';
  /** The host as the editor names it, or `Git`. */
  host: string;
  /** Where, in short: the site's address, or the repository's. */
  site: string;
  /** The whole address; before a host's first publish, the name of its site. */
  address: string;
  /** The Git branch it goes to. */
  branch?: string;
  /**
   * The host the project publishes to, whichever target this status speaks of (#2650): Publish changes publishes there,
   * and only while that binding is still the one bound. With its own state and last publish there (#2898), which a Git
   * repository published to since leaves as they were.
   */
  hostTarget?: {
    bindingId: string;
    host: string;
    site: string;
    /** Its whole address, once published there. */
    url?: string;
    provider: HostingProviderId;
    state: 'live' | 'changes' | 'never';
    publishedAt?: string;
    checkFailed?: string;
    /**
     * The entries the site there doesn't have as they are now, by ID: new to it, changed since, or removed from it (a
     * draft again, or deleted). Every other published entry is live as it is. Absent while that can't be known (no
     * record of what was delivered there, or a later delivery it doesn't describe).
     */
    entries?: Record<string, 'new' | 'changed' | 'removed'>;
  } & PublishedSince;
  /** When it was last published there (ISO 8601): absent before the first. */
  publishedAt?: string;
  /**
   * What the check at the host found after the last publish there, when it didn't pass (smoke.ts): the site is live,
   * but didn't answer as it should. Said until the next publish there, edits saved since or not.
   */
  checkFailed?: string;
  /**
   * The saved version holding what the project's publish target has now (#4216): the host's, or the Git repository's
   * while no host is bound, with where that is. Absent while that isn't known: nothing published there with a version
   * listed, a publish since that was never heard to finish, or a delivery there the record doesn't describe.
   */
  liveVersion?: { id: string; by: 'host' | 'git'; site: string };
  /**
   * The project's named destinations (#4559), in the order they are kept, each with its own state, address and last
   * publish there: what Production's state says is never theirs, nor theirs Production's.
   */
  destinations?: PublishDestinationStatus[];
}

/**
 * How the project stands against its last publish to a target, as the toolbar's Edits waiting and History say it
 * (#5310). Each part is absent while it can't be known: nothing published there yet, or a later delivery there that the
 * record doesn't describe, or one never heard to finish.
 */
export interface PublishedSince {
  /** What changed in the website since that publish. Absent when nothing has. */
  changes?: PublishedChanges;
  /**
   * The change History stood at when what was published was taken (its newest applied change, by ID and revision), or
   * null when no change was applied then: History marks it, whatever has been undone or redone since.
   */
  history?: { id: string; revision: number } | null;
}

/** What changed in the website since its last publish to a target (#5310): its parts, and its hand-written files. */
export interface PublishedChanges extends WebsiteChanges {
  /** The website's own files written by hand (its code) changed too. */
  authored?: true;
}

/**
 * What changed in a website between two of its prints: its published pages and entries, by title as they read now (or
 * as they did, once gone from the website), and the parts their pages share. Drafts, the brief and the to-do list are
 * never in it.
 */
export interface WebsiteChanges {
  pages: Array<{ id: string; title: string; added?: true; removed?: true }>;
  entries: Array<{ id: string; title: string; collectionId: string; added?: true; removed?: true }>;
  shared: UnexportedSharedPart[];
}

/** A named destination's state (#4559), as the toolbar's Publish menu lists it after Production. */
export interface PublishDestinationStatus {
  id: string;
  name: string;
  /** The host as the editor names it. */
  host: string;
  /** Where, in short: the address it is served at once published there, else the name of its target. */
  site: string;
  state: 'live' | 'changes' | 'never';
  /** Its whole address, once published there. */
  url?: string;
  /** When it was last published there (ISO 8601): absent before the first. */
  publishedAt?: string;
}

/**
 * What changed in the website since it was last exported from this computer (#2137): the published pages and entries,
 * by title as they read now (or as they did, once gone from the website), and the parts their pages share. Drafts, the
 * brief and the to-do list are never in it.
 */
export interface UnexportedChanges extends WebsiteChanges {
  /** The last website export: when it finished (ISO 8601), the folder or ZIP file it wrote, and which. */
  exportedAt: string;
  path: string;
  format: ExportFormat;
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

export type RunStatus =
  /**
   * Sent and waiting for its turn (#5169): another request holds what it needs (the project, for an edit, or this
   * computer's model). It holds nothing yet, and Stop cancels it before it starts.
   */
  | 'queued'
  | 'preparing'
  | 'running'
  | 'awaiting-input'
  | 'validating'
  | 'repairing'
  | 'stopping'
  | 'completed'
  | 'partial'
  | 'no-changes'
  | 'cancelled'
  | 'failed'
  | 'conflicted';

/** edit: the AI may change the site. ask: a read-only question; the AI reads the site and changes nothing. */
export type ChatMode = 'edit' | 'ask';

/** How far an edit on a page may reach: the selected element, the page, or the whole site. */
export type ChatEditScope = 'selection' | 'page' | 'site';

export const CHAT_EDIT_SCOPES: readonly ChatEditScope[] = ['selection', 'page', 'site'];

/** Why an edit of a code component is not sent: its source changes only with Developer mode (#1410). */
export const codeModeOff = (name: string): string =>
  `The AI can change ${name}’s code only with Developer mode on. Turn it on in Settings, or edit its code yourself.`;

/** What the SEO view had chosen when a request was sent from it with no page or post (see ChatContext.seo). */
export type ChatSeoView =
  { view: 'overview' } | { view: 'archive'; collectionId: string; term?: { taxonomy: string; id: string }; title: string };

/** What an `@` mention in an AI chat message names (#1999). */
/** A copied component attached to an AI chat message (#3476): one of the project's components, by its ID. */
export type ChatCopiedComponent = { definitionId: string; label: string };

export type ChatMentionKind =
  'page' | 'section' | 'component' | 'collection' | 'entry' | 'asset' | 'token' | 'file' | 'code' | 'conversation';
/**
 * One item an AI chat message names with `@`, by the IDs that make it that item and the name it had when it was named.
 * A section is one of a page's top-level sections; a component is one of the project's own; an asset is a library
 * image or document; a token is one of the site's design tokens (Site styles), the theme's or the project's own (#4544).
 * A file is one of the project's code files by its project path, and code is lines of one, as the code editor held
 * them when the author added them to the message (#4545): `code` is their exact text, carried in the message's own
 * words, and absent from the mentions a request lists beside them. A conversation is another of the project's AI
 * conversations, a design branch (#5174): the run is told its lineage, recent requests and what its design changed.
 */
export type ChatMention =
  | { kind: 'page'; pageId: string; label: string }
  | { kind: 'section'; pageId: string; nodeId: string; label: string }
  | { kind: 'component'; definitionId: string; label: string }
  | { kind: 'collection'; collectionId: string; label: string }
  | { kind: 'entry'; collectionId: string; entryId: string; label: string }
  | { kind: 'asset'; assetId: string; label: string }
  | { kind: 'token'; tokenId: string; label: string }
  | { kind: 'file'; path: string; label: string }
  | { kind: 'code'; path: string; startLine: number; endLine: number; label: string; code?: string }
  | { kind: 'conversation'; conversationId: string; label: string };

export interface ChatContext {
  pageId: string;
  pageTitle: string;
  selection: ElementRef | null;
  /** How the selection is named: the element's name, or for several layers selected together, "3 sections". */
  selectionLabel: string | null;
  /**
   * The other layers selected together with `selection` in Layers (#2064), in their list's order: siblings of it in one
   * list of the same page or component design, each a whole layer (never a part, an item or a slot). The request is
   * about all of them, and may change each one and what is inside it. Absent for one element.
   */
  additionalSelections?: ElementRef[];
  /**
   * The component the author was editing everywhere when the request was sent. The request is then about that
   * component's design and every placement of it: `selection` is null for the whole design or one of its own nodes,
   * and `pageId` is only the page the editor showed it on. Absent for a request about the site.
   */
  component?: { id: string; name: string };
  /**
   * What an edit on a page may change, as the author chose it: the selected element, the page (`pageId`, its sections
   * and its own settings), or the whole site. A page or site request is sent without its selection. Absent in
   * questions, in requests about a component edited everywhere, and in requests sent before the scope could be chosen,
   * which were limited to their selection when they had one and could change the whole site otherwise.
   */
  scope?: ChatEditScope;
  /**
   * The entry open in Content when the request was sent (written, or previewed), with its title and collection's entry
   * noun then. The request is about that entry: it may change only it until the author allows more, whatever page lies
   * under the writer, so it is sent with no selection, component or scope. Absent for a request about a page or the site.
   */
  post?: { collectionId: string; entryId: string; title: string; noun?: string };
  /**
   * The collection layout open on the canvas when the request was sent (#679): its entry pages' layout, or with
   * `archive` its index layout, and the entry it was shown with (a sample, never what the request changes). The
   * request may change only that layout, so it is sent with no selection, component, post or scope. `name` is the
   * collection's name then, for the transcript.
   */
  template?: { collectionId: string; archive?: true; entryId?: string; name: string };
  /**
   * The SEO view when the request was sent with no page or post chosen in it (#1962): its Overview, or a collection's
   * index or a category's or tag's archive, with its heading then for the transcript. Such a request reaches the whole
   * site (`scope` "site"), so it carries no selection, component, post or layout; the archive is what it is about.
   */
  seo?: ChatSeoView;
  /** A ready-made collection index in Preview. As in the SEO view, a question is about this listing and the
   * composer shows Whole site for edits. A custom index has its own editable layout (`template`) instead. */
  listing?: { collectionId: string; name: string };
  /**
   * The page the editor showed when the request was sent, when that is not `pageId` (the page's context was left out
   * of the request, so `pageId` names the home page). Only for finding a section the author asks to go to (#1406):
   * the model is never told it.
   */
  shownPageId?: string;
  viewport: number;
  /** Library images the author attached to the request, by asset ID. The AI is told their names and IDs alone, never the pictures or their files (search_assets reads what the library says about them). */
  assetIds?: string[];
  /**
   * Text files the author attached as source copy (#1925), each its name and exact text as it was when attached. The
   * AI is given their names and text like the message's own words; they are never imported into Assets or exported.
   */
  textFiles?: ChatTextFile[];
  /**
   * Regions of the canvas the author captured for the AI (#4538), in the order attached, each with the page, width and
   * region it shows. The pictures are kept in the project's private chat folder, never in Assets or exports; the AI is
   * shown them with this request alone, and told only what they showed after.
   */
  screenshots?: ChatScreenshot[];
  /**
   * The comment pins the author dropped on the canvas and sent together (#4547), in number order: each the element it
   * is on, the width and place it was dropped at, its words, and its crop (one of `screenshots`) and library images (of
   * `assetIds`). The message's text names each by number. Absent from any other message.
   */
  pins?: SentCommentPin[];
  /**
   * The items the message names with `@` (#1999), each once, as its `@[Name](kind:ids)` tokens name them
   * (shared/chat-mentions): the AI is told their IDs and current names, so it never guesses between items that share a
   * name. They say what the message is about, never what it may change. Absent when it names none.
   */
  mentions?: ChatMention[];
  /**
   * The component on the app's clipboard (#3467), attached to the message by the author (#3476): the exact component
   * "this" or "the copied component" means, by its ID and the name it had when attached. The clipboard never reaches
   * the AI otherwise. Absent when none is attached.
   */
  copiedComponent?: ChatCopiedComponent;
  /** Absent in messages sent before questions existed, which were all edits. */
  mode?: ChatMode;
  /**
   * What the request is for, when the editor says: "component" builds a new project component (Create component);
   * "rebuild" builds a managed design of the author's own from the theme component `rebuild` names (Make it my own,
   * #3478), and changes nothing else.
   */
  task?: 'component' | 'rebuild';
  /**
   * With task "rebuild": the theme code component it rebuilds, by its definition ID and the name it had when asked, and
   * the placement it was asked from, when it was (the Inspector), which Switch placements starts with (#3479). The run
   * never reads that placement: it places nothing.
   */
  rebuild?: { definitionId: string; name: string; placement?: { owner: OwnerRef; nodeId: string } };
}

/** What the AI can point an author to while answering a question: a site setting, a colour, a page's setting, an entry's field, or a placement's content field. */
export type LocatedDestination = Extract<EditorDestination, { kind: 'site' | 'colors' | 'pageSeo' | 'entry' | 'prop' }>;

/** A place in the editor the AI located while answering a question, opened from the answer with its own button. */
export interface FieldLocation {
  destination: LocatedDestination;
  /** The labels that led to it when it was located, as the editor shows them: for a placement, page, component, Content, group or list, item, field. */
  path: string[];
}

/**
 * A library image, a downloadable document (#1924) or a font file (#2021) attached to a message, named in a conversation as it was then:
 * its asset ID tells same-named ones apart. A question's choices are only ever images.
 */
export interface ChatImageRef {
  assetId: string;
  name: string;
  /** Absent for an image. */
  kind?: 'document' | 'font';
  /** What a document is ("PDF", "Excel spreadsheet"), or the family a font file belongs to. */
  format?: string;
}

/**
 * A file the assistant made for the author to save (#1926), as its turn names it: its stored copy is kept with the
 * conversation by `id`, and offered under `name`.
 */
export interface ChatGeneratedFile {
  /** `gf_` and a short random ID. */
  id: string;
  /** The name it is offered under, with its format's extension. */
  name: string;
  format: 'md' | 'csv' | 'json' | 'txt';
  /** Its size in bytes. */
  bytes: number;
}

/** What came of saving a generated file: where it went, or why it was not saved (nothing to say when the chooser was closed). */
export type GeneratedFileSaveResult = { ok: true; path: string; message: string } | { ok: false; message?: string };

/** A text file attached to a message as source copy (#1925): its name and its text as read when it was attached. */
export interface ChatTextFile {
  /** `tf_` and a short random ID: two files with the same name are told apart by it. */
  id: string;
  name: string;
  text: string;
}

export interface ChatActivity {
  id: string;
  label: string;
  status: 'running' | 'done' | 'error';
  detail?: string;
  tool?: string;
}

export interface ChatChange {
  /** What changed and where, in plain words. */
  label: string;
  /**
   * The History step the request took for the author (#1405): already in History as the author's own Undo or Redo,
   * so it stays when the turn's own changes are undone or rolled back (#2012).
   */
  historyStep?: 'undo' | 'redo';
  pageId?: string;
  nodeId?: string;
  definitionId?: string;
  /** The collection the change was to: its settings, one of its layouts (with `owner`), or one of its entries (with `entryId`). */
  collectionId?: string;
  /** The entry the change was to, in `collectionId`: opened in the post writer. */
  entryId?: string;
  /** The document the element is in, so header, footer, layout and component elements can be shown too. */
  owner?: OwnerRef;
  /** The raw operation types behind this change: technical detail, shown only in Developer mode. */
  operations?: string[];
  /** Where a change with no element, page or collection to show is seen: a section of Site styles or Site settings, Assets or Site settings' Project group. */
  view?: ChatChangeView;
}

/** The sections of Site styles a change can open at (see SiteStyles): the theme and the design tokens. */
export type SiteStylesSection =
  'tok-basics' | 'tok-color' | 'tok-text' | 'tok-elements' | 'tok-buttons' | 'tok-layout' | 'tok-motion' | 'tok-custom';

/**
 * The groups of the Site settings workspace (#2894, #2896), in the order its list shows them: the website's own, and
 * Project (#2897), the project's private brief, handover note and design lock, which never reach the website.
 */
export type SiteSettingsGroup = 'details' | 'project' | 'visibility' | 'search' | 'redirects' | 'code' | 'commerce' | 'deployment' | 'text';

/** The collapsible sections inside Site settings' groups other than Site details (#2896). */
export type SiteSettingsSection =
  | 'site-visibility'
  | 'site-crawlers'
  | 'site-agents'
  | 'site-verification'
  | 'site-search'
  | 'site-redirects'
  | 'site-integrations'
  | 'site-code'
  | 'site-shopify'
  | 'site-deployment'
  | 'site-endpoints'
  | 'site-visitor-text'
  | 'site-not-found';

/** What Site settings' Project group holds, each reached by its own control there (#2897). */
export type ProjectSettingsField = 'projectName' | 'description' | 'notes' | 'handover' | 'contentMode' | 'publishPostsLive' | 'backups';

/** The site settings in Site settings' Site details group, each reached by its own control there. */
export type SiteDetailsField =
  | 'name'
  | 'description'
  | 'siteText'
  | 'baseUrl'
  | 'language'
  | 'direction'
  | 'languageSwitcher'
  | 'languageSelector'
  | 'favicon'
  | 'socialImage'
  | 'identity'
  | 'publisherUrl'
  | 'logo'
  | 'sameAs';

/**
 * Where a site-level change is seen. Site styles opens at `section`, or at the style `tokenId` (in the `scheme`
 * palette) while it is still in the site; Site settings at its `group`, focused on `field` or opened at `section`; Assets at the file
 * `assetId` while it is still in the library.
 */
export type ChatChangeView =
  | { kind: 'siteStyles'; section: SiteStylesSection; tokenId?: string; scheme?: PaletteScheme }
  | { kind: 'siteSettings'; group: SiteSettingsGroup; field?: SiteDetailsField; section?: SiteSettingsSection }
  | { kind: 'assets'; assetId?: string }
  /** Site settings' Project group (#2897), at `field`: the project summary when none is named. */
  | { kind: 'brief'; field?: ProjectSettingsField }
  /** The project's to-do list (#1928): there whatever the change did, a removed task included. */
  | { kind: 'tasks' };

/** pass: the check ran and found nothing; issue: the site has a problem; unverified: the check itself could not tell. */
export type CheckStatus = 'pass' | 'issue' | 'unverified';
export interface ChatCheck {
  status: CheckStatus;
  text: string;
}

/**
 * Tokens a model request took, as the provider reported them. `inputTokens` is the whole prompt, whatever part of it
 * the provider read from its prompt cache (`cachedInputTokens`) or wrote to it (`cacheWriteTokens`, Anthropic's); each is
 * absent when the provider did not say.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: string;
  context?: ChatContext;
  runId?: string;
  /**
   * The provider and model that received this turn's request, fixed when the run started. Absent on user messages,
   * and on turns that never reached a model; read through `readTurnModel`.
   */
  model?: TurnModel;
  activities?: ChatActivity[];
  result?: {
    status: RunStatus;
    summary: string;
    changes: ChatChange[];
    /** The check lines in plain words: the text of `checks`. */
    validation: string[];
    /** The same checks with their status; `validation` is their text. */
    checks?: ChatCheck[];
    canUndo: boolean;
    /** Versions of the site the request saved when the author asked (#1406), by name: kept however it ended, and no change to Undo. */
    versionsSaved?: string[];
    /**
     * The client review edition the request captured once its changes were kept (#1984): offered on the card as "Save
     * HTML review sheet…", which saves that edition by its ID. Kept however the turn's changes end, as the edition is.
     */
    reviewEdition?: ChatReviewEdition;
    /**
     * Files the turn made for the author to save (#1926): Markdown, CSV, JSON or plain text, kept privately with the
     * conversation. Offered on the turn with "Save…" however it reads, as an answer or a card.
     */
    files?: ChatGeneratedFile[];
    error?: string;
    /** The run's tokens in all, and each answered model turn's in order: null where the provider did not report them. */
    usage?: TokenUsage & { turns?: Array<TokenUsage | null> };
    /**
     * The request is not finished: the run stopped at a budget, or ended with requested work still missing. Set on
     * such a `partial` result, whose valid work is kept as one undoable step, and on a `no-changes` one that made
     * nothing of what was asked. The user can ask either to continue. A `partial` result whose rest needs Developer mode
     * (`needs`) is not set: it waits on the setting, not on another pass (#2049).
     */
    incomplete?: boolean;
    /** Make it my own (#3478): the design the request kept, and the theme component it was made from, to compare them. */
    rebuilt?: { from: string; definitionId: string };
    /**
     * Pages the request tried to create that still do not exist; a "continue" request checks for them again.
     * `existing` lists pages that already had the title, which do not count as the one that was wanted.
     */
    unfinished?: Array<{ title: string; route?: string; existing?: string[] }>;
    /** Links still waiting for a page to take their route; a "continue" request connects them when it does. */
    pendingLinks?: Array<{ route: string; pageId: string; nodeId: string; prop: string; itemId?: string; field?: string }>;
    /** The turn was a read-only question: it read the site and could not change it. */
    ask?: boolean;
    /** Fields the AI located for the answer, each offered as "Open in inspector". */
    locations?: FieldLocation[];
    /**
     * Design directions the reply proposed (#5179), two or three, each a card the author can branch into a variation of
     * its own; read through `storedDirections`. Only on a reply that asked for them: an ordinary one has none.
     */
    directions?: DesignDirection[];
    /**
     * The request failed because of the AI setup, not the request: fixed in AI settings (`settings`), or with a new
     * API key (`key`). Either way the same request can be sent again once it is.
     */
    repair?: 'settings' | 'key' | 'billing';
    /**
     * The request was fine but the provider could not take it (#3974): it could not be reached, was overloaded or was
     * rate limiting. Like `repair`, the same request can be sent again unchanged (Try again), once it is back. Dropped,
     * as `repair` is, when what the run changed could not be put back.
     */
    resend?: true;
    /**
     * What the request still needs that only the user can turn on: `developer-mode`, when the AI answered that what was
     * asked needs custom code while Developer mode was off. The turn offers Settings at that switch (#1329).
     */
    needs?: 'developer-mode';
    /**
     * Code the run wrote that the project does not keep, each version kept in the project's recovery folder (spec
     * 14.3): a source patch the checks refused (`rejected`), or one that landed in a run that was then undone because it
     * failed or was stopped (`reverted`). `path` is relative to the project folder.
     */
    sourceDrafts?: SourceDraft[];
  };
  /** Every question the assistant asked during this turn, in the order asked. */
  questions?: ChatQuestion[];
  /** What the author added to the request while it ran (#4540), in the order they sent it; read through `turnSteers`. */
  steers?: ChatSteer[];
  /** A request's attached library images, as they were when it was sent (its context holds their IDs). */
  images?: ChatImageRef[];
  /**
   * The live-session collaborator the turn was for (#769), on both of its messages: its name as the host let it in, and
   * the admission it came under (a guest's later requests hear that admission's turns alone).
   */
  guest?: { name: string; id: string };
}

/**
 * A design direction a reply proposed (#5179): a distinct look for the site, by its name, why it fits, its colors, its
 * heading and body fonts and the layout or sections it puts weight on. `id` is the card's own, unique in its reply: a
 * conversation branched from the card names it in its lineage (`directionId`).
 */
export interface DesignDirection {
  id: string;
  title: string;
  rationale: string;
  palette: DesignSwatch[];
  headingFont: string;
  bodyFont: string;
  emphasis: string;
}

/** One color of a design direction's palette: a six-digit hex color, with the name the AI gave it when it gave one. */
export interface DesignSwatch {
  color: string;
  name?: string;
}

/** What branching a reply's design directions made (#5179): see ai.branchDirections. */
export interface BranchDirectionsResult {
  ok: boolean;
  message?: string;
  /**
   * Each direction asked for and its branch: one made now (with its request, when it started), or one made before and
   * still there (`existing`), opened rather than made again.
   */
  branches?: Array<{ directionId: string; conversationId: string; runId?: string; existing?: true }>;
}

/** A client review edition an AI request captured (#1984): its ID, when it was made, and how many of its pictures were taken. */
export interface ChatReviewEdition {
  editionId: string;
  createdAt: string;
  captured: number;
  total: number;
}

/** A version of a code component's source that an AI run wrote, kept after the project let it go. */
export interface SourceDraft {
  definitionId: string;
  /** The component's name when the source was written: a run that is undone may take the component with it. */
  name: string;
  path: string;
  reason: 'rejected' | 'reverted';
}

/** One question the assistant asked, and the user's answer once given. */
export interface ChatQuestion {
  /** Names the question an answer is for. Questions stored before it existed have none. */
  id?: string;
  text: string;
  /** The labels offered, as asked; a chosen one is the answer. */
  choices: string[];
  /**
   * One line under each choice on what it entails (#2537), aligned with `choices`: null where a choice has none. Absent
   * when no choice has one. The answer is still the label alone.
   */
  choiceDescriptions?: (string | null)[];
  answered?: string;
  /** Only its choices grant it: a scope-widening question. */
  widen?: boolean;
  /** Library images offered as choices, shown as pictures before the text choices. */
  images?: ChatImageRef[];
  /** The image the user chose, offered or their own; `answered` is then its name. */
  answeredAssetId?: string;
  /**
   * The user's own image that answered, one the question did not offer: picked from Assets, or dropped, pasted or
   * uploaded as the answer (#1968). Absent when an offered image answered.
   */
  answeredImage?: ChatImageRef;
  /**
   * Set only by the app itself, never by the model: the question asks the user to allow an AI batch that changes where
   * contact forms send visitors' messages (#1130), and the editor shows it in its own dialog, each form's destination
   * before and after. `choices` are [keep, allow].
   */
  formRouting?: FormRoutingPrompt;
  /** The app's own question, not the model's: its answer is never a message from the author (#3270). */
  own?: true;
  /**
   * Set only by the app itself, never by the model: what the question asks the user to allow, shown whole under it, as
   * written (#1974): the code an AI save of one of the site's API endpoints would write, or the test request it would
   * send. Shown, never sent anywhere.
   */
  detail?: string;
}

/**
 * What the app shows in its dialog before an AI batch changes where a contact form sends (engine/form-routing): each
 * affected form (or a design's defaults, or its code), and each of its settings that decides it, before and after.
 */
export interface FormRoutingPrompt {
  forms: Array<{
    /** The form and where it is, in the user's words (“Contact form” on “Home”). */
    title: string;
    rows: Array<{ label: string; before: string; after: string }>;
    /** Something the rows cannot say: that code decides where it sends. */
    note?: string;
  }>;
  /**
   * The site's head code, when the batch changes it (#2048, engine/head-code-review.ts): the markup exactly as it is
   * stored before (empty when there was none) and after, which runs on every page of the published website.
   */
  headCode?: { before: string; after: string };
  /**
   * Where the website's Site search sends visitors' searches, when the batch changes it (#2269, engine/search-review.ts):
   * the SearchSocket address before (null when searches went to none) and after, whole.
   */
  search?: { before: string | null; after: string };
  /**
   * The site no longer asking visitors for consent, when the batch switches it off while something would still have
   * waited for it (#3615, engine/consent-review.ts): each thing that then loads for every visitor without asking.
   */
  consent?: { loads: string[] };
  /**
   * Embedded widgets the batch adds (#5511, engine/widgets.ts): each one's script addresses whole, and the sites they
   * load from, which run in every visitor's browser on the published website.
   */
  widgets?: { added: Array<{ hosts: string[]; scripts: string[] }> };
}

/** Plain affirmative answers that grant a scope-widening question (or the app's own) when typed instead of clicked. */
export const TYPED_YES = /^\s*(y|yes|yeah|yep|ok|okay|sure|allow( it)?|go ahead|please do)[\s.!]*$/i;

/** Whether an answer to a scope-widening question allows it: its first choice, or a plain typed yes. */
export function grantsWider(q: Pick<ChatQuestion, 'widen' | 'choices'> | null | undefined, answer: unknown): boolean {
  return !!q?.widen && typeof answer === 'string' && (answer === q.choices?.[0] || TYPED_YES.test(answer));
}

/**
 * The image that answered a question: one it offered, or the user's own (`answeredImage`), by `answeredAssetId`. Null
 * for a text answer, or anything malformed in a transcript read back from disk. `offered` is the question's images as
 * the caller has already read them.
 */
export function answeredImage(
  q: Pick<ChatQuestion, 'answeredAssetId' | 'answeredImage'>,
  offered: readonly ChatImageRef[]
): ChatImageRef | null {
  const id = q.answeredAssetId;
  if (typeof id !== 'string') return null;
  const picked = offered.find((i) => i?.assetId === id);
  if (picked) return picked;
  const own = q.answeredImage;
  return own && typeof own === 'object' && own.assetId === id && typeof own.name === 'string' ? { assetId: id, name: own.name } : null;
}

/** The longest label a model's question may offer, and the longest line it may say under one (#2537). */
export const CHOICE_LABEL_MAX = 80;
export const CHOICE_DESCRIPTION_MAX = 160;

/** A choice's line under its label, when it has one: read back from disk, so anything malformed is none. */
export function choiceDescription(q: Pick<ChatQuestion, 'choiceDescriptions'>, i: number): string | null {
  const d = Array.isArray(q.choiceDescriptions) ? q.choiceDescriptions[i] : null;
  return typeof d === 'string' && d.trim() ? d : null;
}

/** A question's choices as a later request hears them: each label, with what it entails after it when it says. */
export function replayedChoices(q: Pick<ChatQuestion, 'choices' | 'choiceDescriptions'>): string[] {
  if (!Array.isArray(q.choices)) return [];
  return q.choices.flatMap((c, i) => {
    if (typeof c !== 'string') return [];
    const d = choiceDescription(q, i);
    return [d ? `${c} (${d})` : c];
  });
}

/** A turn's questions in order: none when the turn asked none, or its list was read back damaged. */
export function turnQuestions(m: Pick<ChatMessage, 'questions'>): ChatQuestion[] {
  return Array.isArray(m.questions) ? m.questions : [];
}

/**
 * A message the author sent into a request while it ran (#4540): the model hears it at its next step, with the work
 * already done kept.
 */
export interface ChatSteer {
  id: string;
  text: string;
  time: string;
  /** The model was sent it. A turn that ended first never acted on it. */
  heard?: true;
  /** How many questions the turn had asked when the model was sent it: it is replayed after those. */
  asked?: number;
}

/** A turn's steering messages (#4540), in the order they were sent; a transcript read back from disk keeps only well-formed ones. */
export function turnSteers(m: Pick<ChatMessage, 'steers'>): ChatSteer[] {
  return Array.isArray(m.steers)
    ? m.steers.filter((s) => !!s && typeof s === 'object' && typeof s.text === 'string' && !!s.text.trim())
    : [];
}

/** What `ai.steer` says (#4540): the message went into the running request, or why it could not. */
export type SteerResult = { ok: true } | { ok: false; message: string };

export interface Conversation {
  id: string;
  title: string;
  /** The author named it: its title is theirs, and its first request never replaces it. */
  named?: boolean;
  createdAt: string;
  messages: ChatMessage[];
  /**
   * What the assistant hears of the messages before the replayed window, extended as messages leave it (see
   * shared/earlier-summary). Saved with the conversation, so it goes when the conversation is deleted or cleared.
   */
  earlierSummary?: EarlierSummary;
  /**
   * Where the author compacted it (#4543), oldest first: the messages up to each reach the model through the summary
   * from then on, and the transcript shows a marker after the last of them.
   */
  compactions?: Compaction[];
  /** The conversation it was forked from, and where (#5166): absent on one started on its own. */
  lineage?: ConversationLineage;
  /**
   * A fork's design state as main recorded it when it was made (#5168): never in the conversation's file, whose branch
   * main keeps with the project's History.
   */
  designState?: ConversationDesignState;
  /**
   * What opening the conversation did to the site (#5170), as main answered the open: never in the conversation's file.
   * Absent when there was nothing to say.
   */
  checkout?: ConversationCheckout;
}

/**
 * What opening a conversation did to the site's design (#5170). `applied`: the site now holds the design the
 * conversation's own changes left it with, put in place as one History step (Undo takes it back). `unchanged`: the site
 * already held it, or the conversation has none of its own and carries on from the site as it is; `message` says when
 * its design could not be read. `blocked`: the conversation is open to read, but its design could not be loaded now
 * (`message` says why), and nothing sent in it goes until it is.
 */
export type ConversationCheckout =
  { status: 'applied'; revision: number } | { status: 'unchanged'; message?: string } | { status: 'blocked'; message: string };

/**
 * Where a forked conversation's site design starts and stands (#5168), each a ref to a design state main stores with
 * the project's History: the state it was forked at (`baseStateRef`) and the one its committed changes have reached
 * (`headStateRef`). A fork from a turn whose state can no longer be had (`unavailable`: aged out of History, or its
 * stored state unreadable) has neither, so its design can't be rewound to that turn.
 */
export type ConversationDesignState =
  | { baseStateRef: string; headStateRef: string }
  | { baseStateRef: null; headStateRef: null; unavailable: 'history-pruned' | 'state-unreadable' };

/**
 * Where a forked conversation came from (#5166), fixed when it was forked: its messages up to `throughMessageId` are
 * its parent's, IDs and all. Never rewritten, so a parent deleted later leaves it whole; the list says so (see
 * ConversationSummary).
 */
export interface ConversationLineage {
  /** The first conversation of its family: every fork of a fork shares it, so siblings stay grouped. */
  rootId: string;
  /** The conversation it was forked from. */
  parentId: string;
  /** That conversation's title when it was forked: what it is called once it is renamed or deleted. */
  parentTitle: string;
  /** The last of its parent's messages it took: a settled reply. */
  throughMessageId: string;
  /** Which of its parent's settled replies that was, counting from 1. */
  turnNumber: number;
  /** Its parent's ancestors, nearest first, ending with the root: a tree finds the nearest one still there. */
  ancestorIds: string[];
  /**
   * The design direction it was branched for (#5179): a card of its parent's reply `throughMessageId`, by the card's
   * ID. Only on a branch Try this direction or Compare all directions made; that card opens it again.
   */
  directionId?: string;
}

/**
 * The forking a conversation can be asked for (#5166): through which settled reply (the latest without one), and a name.
 * `requireDesign` (#5173): made only when the site's design at that reply can still be had, so the fork can start from
 * it; otherwise refused, saying why, with nothing made.
 */
export interface ForkConversationOptions {
  throughMessageId?: string;
  title?: string;
  requireDesign?: boolean;
}

/**
 * Where a conversation can be forked from with its design (#5173): its latest settled reply (always, from the design
 * it has now; null when it has none yet), and each earlier settled reply by message ID, `available` while the design
 * that reply's turn left is still kept, else why not: aged out of History, or never kept (`history-pruned`).
 */
export interface ConversationForkPoints {
  latestMessageId: string | null;
  replies: Record<string, { available: true } | { available: false; reason: 'history-pruned' }>;
}

/** What compacting a conversation changed (#4543): its compactions and summary as they now stand. */
export interface CompactedConversation {
  id: string;
  compactions: Compaction[];
  earlierSummary?: EarlierSummary;
}

/** A stored conversation as Earlier conversations lists it (see shared/conversations). */
/**
 * A request still going in an opening of the project (#5167), as main and the editor track it: by its own ID and the
 * conversation it was filed in, never as the one request there is. `saveable` and `capturing` as its status event says.
 */
export interface RunState {
  runId: string;
  status: RunStatus;
  mode: ChatMode;
  conversationId: string;
  saveable?: boolean;
  capturing?: boolean;
  /** While `queued` (#5169): its place among the requests waiting, from 1 (the next to go in the lines it waits in). */
  position?: number;
  /**
   * `draft`: an edit of a variation's own draft (#5176), which never holds the project: the author goes on editing the
   * site meanwhile, as beside a question.
   */
  target?: 'draft';
}

/**
 * A conversation as main has it now, read by its ID without opening it: the live thread while a request is filed in it
 * (its newest turn included, saved or not), otherwise its stored file. `runs`: every request still going, each with the
 * conversation it was filed in (`conversationId`), so a window reloaded on another thread still knows which hold the
 * app, and where to answer or stop each (#1125). All main has (#5167): one whose project closed while it ended is filed
 * in none (`conversationId` ''), and one the editor still shows that is not here has ended.
 */
/** What Try variations made (#5176): see ai.tryVariations. */
export interface TryVariationsResult {
  ok: boolean;
  message?: string;
  conversation?: Conversation;
  variations?: Array<{ conversationId: string; runId?: string }>;
}

export interface ConversationState {
  conversation: Conversation;
  runs: RunState[];
  /** A request ended in it while another conversation was open, and it has not been opened since (#5169). */
  unread?: true;
}

/**
 * The request filed in a conversation, as its summary shows it (#5169): working (from when it starts until it has
 * ended, a question it waits on included), or waiting its turn at `position` (see RunState).
 */
export type ConversationRun = { runId: string; status: 'running' } | { runId: string; status: 'queued'; position: number };

export interface ConversationSummary {
  id: string;
  title: string;
  named?: boolean;
  createdAt: string;
  /** Its newest message: the list puts the conversations continued most recently first. */
  updatedAt: string;
  /** Every request the author wrote in it, oldest first: shown to tell it apart, and searched. */
  prompts: string[];
  /**
   * How many of `prompts`, from the first, a fork took from the conversation it was forked from (#5433): its own
   * requests start after them. Absent for none.
   */
  inherited?: number;
  /** The assistant's replies and result summaries in it, oldest first: searched, never shown in the list. */
  replies: string[];
  /** The label of every change the assistant recorded in it: searched, never shown in the list. */
  changes: string[];
  /**
   * Where it was forked from (#5166), for tree and history views: its family is `lineage.rootId` (its own ID without
   * one). `parentDeleted`: its parent is no longer among the conversations, so it is shown by its title snapshot.
   */
  lineage?: ConversationLineage & { parentDeleted?: true };
  /** The request filed in it in this opening of the project, while one is (#5169). */
  run?: ConversationRun;
  /** A request ended in it while another conversation was open, and it has not been opened since (#5169). */
  unread?: true;
  /**
   * Its branch's design at a glance (#5171): the colours and font families its head changed from its base, and how
   * many changes of each kind, worked out from the two design states. Only when the list was asked for with designs,
   * and only for a fork whose states can be compared.
   */
  design?: DesignSwatches;
}

export interface AiEvent {
  runId: string;
  conversationId: string;
  kind: 'status' | 'text' | 'activity' | 'result' | 'question' | 'message' | 'open-page' | 'open-editor' | 'compacted';
  status?: RunStatus;
  /** With a status: what kind of request is running. A question never holds the project, so editing goes on. */
  mode?: ChatMode;
  /**
   * With an `awaiting-input` status: the author's held edits can be saved while it waits, without stopping it
   * (project.saveWhileAsking, #1281). Absent for the app's own question about where forms send.
   */
  saveable?: boolean;
  /** With a status: the request is capturing the client review edition it asked for, its changes kept (#1984), so Stop undoes nothing. */
  capturing?: boolean;
  /** With a `queued` status (#5169): its place among the requests waiting (see RunState). */
  position?: number;
  /** With a status: the request edits a variation's own draft (RunState.target, #5176), never the project. */
  target?: 'draft';
  /**
   * With `text`: the turn's text, whole; or, with `at`, the piece it gained, which follows its first `at` characters
   * (the text sent before). A turn streams as pieces, so what is sent grows with the reply, not with its square.
   */
  text?: string;
  at?: number;
  activity?: ChatActivity;
  message?: ChatMessage;
  /** With `message`: the conversation's title, when that message (its first request with words) gave it one. */
  title?: string;
  /** With `open-page`: the page the author asked the request to go to, for the editor to show (#1357). */
  pageId?: string;
  /** With `open-editor`: the entry, section or editor view the author asked the request to open (#1406). */
  opening?: EditorOpening;
  /** With `compacted`: the conversation's compactions now, the request having compacted it before it went (#4543). */
  compactions?: Compaction[];
}

/**
 * The editor's views the assistant can open when the author asks it to, each needing nothing named (open_in_editor,
 * #1406, #1937): the sidebar's panels, Site styles, Site settings and its Redirects, and the dialogs. The code workspace, and Site settings'
 * API endpoints with their environment variables (#3062), only with Developer mode on.
 */
export const EDITOR_VIEWS = [
  'site_styles',
  'site_settings',
  'seo',
  'content',
  'pages',
  'layers',
  'insert',
  'assets',
  'settings',
  'project_health',
  'history',
  'versions',
  'project_brief',
  'export',
  'client_review',
  'share',
  'redirects',
  'api_endpoints',
  'code_workspace'
] as const;
export type EditorView = (typeof EDITOR_VIEWS)[number];

/**
 * What the assistant opens in the editor for the author (#1406, #1937): an entry in Content's writer, a placed section
 * on a page (selected and brought into view), a page's outline (Layers, Headings; the page on screen when none is
 * named), Find and replace (with what to look for, when the author said), one of the project's components in Component
 * Studio, a collection's entry or index layout on the canvas, a page's own settings or its Search & sharing in the
 * Inspector, a collection's Connect external source (with the settings connect_external_source drafted, for the
 * author to enter a secret it names, #1964), the import of posts from a WordPress export or a Markdown folder, or one of
 * the editor's views. Opening one changes nothing in the site.
 */
export type EditorOpening =
  | { kind: 'entry'; collectionId: string; entryId: string }
  | { kind: 'section'; pageId: string; ref: ElementRef }
  | { kind: 'outline'; pageId?: string }
  | { kind: 'find'; query?: string }
  | { kind: 'component'; definitionId: string }
  | { kind: 'layout'; collectionId: string; archive: boolean }
  | { kind: 'pageSettings'; pageId: string; section: 'settings' | 'seo' }
  | { kind: 'sourceSettings'; collectionId: string; draft?: SourceSettingsDraft }
  /** Import (#3695), for the collection named (none: Posts, which an import makes when the project has none). */
  | { kind: 'import'; collectionId?: string }
  | { kind: 'view'; view: EditorView };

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

/**
 * Where posts are imported from (#399): a WordPress site (its export, .xml, a database dump, or a backup of it:
 * Duplicator's .zip, All-in-One WP Migration's .wpress), a folder of Markdown posts, or a plain static website's
 * folder, whose pages alone are imported (#4562).
 */
export type PostImportKind = 'wordpress' | 'markdown' | 'static-site' | 'web-page';

/**
 * The steps of an import's read, in the order a read takes them (#3691): a reader skips those it has no use for, and
 * never goes back to one. `file`: bytes of the file read; `archive`: bytes of a backup walked past, header by header
 * (#3703); `folder`: files and folders looked through; `parse`: characters of the export's XML read; `database`: bytes
 * of a backup's database read, over both its reads; `files`: post files read; `index`: entries sorted out before their
 * posts are read; `items`: posts and pages read; `pictures`: the pictures the posts show, looked for.
 */
export const POST_READ_PHASES = [
  'file',
  'archive',
  'folder',
  'parse',
  'database',
  'keep',
  'files',
  'index',
  'items',
  'pictures',
  'download'
] as const;
/** How far an import's read has got (#3691): the step it is on, and how much of it is done, out of `total` when known. */
export interface PostReadProgress {
  phase: (typeof POST_READ_PHASES)[number];
  done: number;
  total?: number;
}
/**
 * A `posts:readProgress` event: read `requestId` (the one reviewContentImport was given, or the review being read again)
 * of the file or folder `name` reports how far it has got, or with null that its reading is over and its review is
 * being prepared.
 */
export interface PostReadProgressEvent {
  requestId: string;
  name: string;
  /** What it reads as (absent: what the read was asked for as): Import tells it only once the file is looked at (#3695). */
  kind?: PostImportKind;
  progress: PostReadProgress | null;
}

/** One post as the import's review shows it, before anything is imported. */
export interface PostImportPreviewPost {
  title: string;
  /** Where it came from: its file, or its title in the export. */
  from: string;
  date: string;
  /** The source gave no date: `date` is the day it was reviewed. */
  dateAssigned?: boolean;
  /** For one already here: as updating leaves it (#2276), `draftHere` as it is now, which skipping leaves it. */
  draft: boolean;
  draftHere?: boolean;
  /** Why it arrives as a draft. */
  draftReason?: string;
  /** A WordPress post published on the old site, with or without a password. */
  wasLive?: true;
  route: string;
  /** The slug it had, when it takes a numbered one because its address is taken. */
  wantedSlug?: string;
  /** The old address kept working for it: for one already here, only when it is updated (#2276). */
  redirectFrom?: string;
  /** The old addresses its settings give (a Markdown post's: #2130), sent on to it. */
  addressRedirects?: string[];
  /** It was imported before (#1519): skipped, or updated in place. `unread`: its text could not be read, so it is only ever skipped. */
  existing?: boolean;
  unread?: boolean;
  pictures: number;
  categories: string[];
  tags: string[];
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/** A WordPress page as the import brings it (#1847): a page of the site at `route`. */
export interface PostImportPreviewPage {
  title: string;
  /** Its title in the export. */
  from: string;
  route: string;
  /** For one already here: as updating leaves it (#2276), `draftHere` as it is now, which skipping leaves it. */
  draft: boolean;
  draftHere?: boolean;
  /** Why a page published at the source arrives as a draft. */
  draftReason?: string;
  /** The address it had on the old site. */
  oldPath?: string;
  /** That old address, which `route` is not, kept working: it sends visitors to `route`. */
  redirectFrom?: string;
  /** That old address can't keep working (a note says why). */
  lostAddress?: string;
  /**
   * It was imported before and is still in the project: skipped, or updated in place (#2276). `unread`: its text could
   * not be read, and `kept`: it is the Home page, which the export has as a draft; either way it is only ever skipped.
   */
  existing?: boolean;
  unread?: boolean;
  kept?: boolean;
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/**
 * What a WordPress menu would make of the shared header's or footer's menu (#3706): how many links it puts there, how
 * many of them a menu that holds fewer levels shows a level up (`flattened`), how many labels are shortened to fit,
 * and for the header whether it stops following the Pages order (`ownOrder`); or why it can't go there.
 */
export type PostImportMenuPart = { links: number; flattened?: number; shortened?: number; ownOrder?: true } | { refused: string };

/**
 * A WordPress navigation menu an import can bring (#3706): its name, the theme locations it filled (a database dump
 * says; an export never does), the part of the site those suggest, its links in order with their depth in it, and each
 * left out with why. `header` and `footer` say what replacing that menu with it does.
 */
export interface PostImportMenu {
  id: string;
  name: string;
  locations: string[];
  suggested?: 'header' | 'footer';
  items: Array<{ label: string; depth: number; newTab?: true; left?: string }>;
  header: PostImportMenuPart;
  footer: PostImportMenuPart;
}

/** An old site's address the imported text still links to (see PostImportPreview.oldSiteLinks). */
export interface PostImportOldSiteLink {
  url: string;
  /** How many posts link to it, and how many pages. */
  posts: number;
  pages?: number;
  /** Where the import keeps it working: an old category's or tag's archive, or with `post` a post's new address. */
  to?: string;
  post?: true;
  /** `to` is not there yet: no published post is filed under the term, or the post is a draft. */
  pending?: true;
}

/** A setting of the old site an import can bring (#3705): its name, tagline, language, site icon and logo. */
export type PostImportSettingKey = 'name' | 'tagline' | 'language' | 'icon' | 'logo';
export const POST_IMPORT_SETTING_KEYS: readonly PostImportSettingKey[] = ['name', 'tagline', 'language', 'icon', 'logo'];

/**
 * A setting of the old site the import can bring (#3705): what it would be (`value`; a picture by its file's name) and
 * what the project has now (`now`; empty for none), and whether this review brings it. `same`: the project has it
 * already. `problem`: why it can't come as it is (a picture not found says why, and comes once it is downloaded).
 */
export interface PostImportSetting {
  key: PostImportSettingKey;
  value: string;
  now: string;
  chosen: boolean;
  same?: true;
  problem?: string;
}

/** What importing the chosen posts would do: shown to the author, who imports them or not (see commitPostImport). */
/** A custom field a WordPress import offers to bring (#3879): see PostImportPreview.customFields. */
export interface PostImportCustomField {
  key: string;
  name: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'link';
  count: number;
  chosen: boolean;
  existing?: true;
}

export interface PostImportPreview {
  /** Names this review: only it can be imported, and only once. */
  id: string;
  kind: PostImportKind;
  /** The chosen file or folder's name. */
  source: string;
  /** Read from a backup of the whole site (Duplicator’s, #3704, or All-in-One WP Migration’s, #3703) rather than its export: the review calls it so. */
  backup?: true;
  /** The old site's address, when the export says. */
  site?: string;
  /** The WordPress site was read from a database dump (`.sql`, `.sql.gz`) rather than an export (#3701). */
  dump?: true;
  /** How the source's text was read, when some of its letters may have come out wrong (#5582): shown with where it is from. */
  readNote?: string;
  /**
   * A WordPress export's post types the import can bring as posts (#2132): `post` and the site's custom types, each with
   * how many there are to bring and whether this review brings them. The author chooses again with refreshPostImport.
   */
  postTypes?: Array<{ type: string; count: number; chosen: boolean }>;
  /**
   * A WordPress export's custom fields (#3879): each plain value its posts keep in their meta that is no plugin's or
   * WordPress's own, by its meta `key`, with the collection field it becomes (`name`, `label`, `type`; `existing` when the
   * collection has it already), how many posts have it and whether this review brings it. The author chooses again with
   * refreshPostImport.
   */
  customFields?: PostImportCustomField[];
  /** The collection the posts go into: made by the import when `create`. */
  collection: { id: string; name: string; route: string; create: boolean };
  posts: PostImportPreviewPost[];
  /** A WordPress export's ordinary pages (#1847), each becoming a page of the site; those imported before are skipped or updated with the posts. */
  pages: PostImportPreviewPage[];
  /**
   * The old site's front page, when it can fill the Home page rather than be a page of its own (#2155): whether this
   * review does, and how many sections Home has already, which stay unless its text takes their place (#5311). The
   * author chooses with refreshPostImport.
   */
  frontPage?: PostImportFrontPage;
  /**
   * The imported pages that can take the place of a page the starter made, untouched since, at their old address
   * (#3097): each by `key`, its `title`, that `route`, the starter page's title (`starter`), and whether this review
   * puts it there (`into`) rather than at an address of its own. The author chooses with refreshPostImport.
   */
  starterPages?: Array<{ key: string; title: string; route: string; starter: string; into: boolean }>;
  /**
   * The old site's settings the import can bring, when its source knows them (a database, never an export, #3705), each
   * beside what the project has now. The author chooses with refreshPostImport.
   */
  settings?: PostImportSetting[];
  /**
   * With `settings`: whether the posts and pages come too (they are read either way), or only the settings. The author
   * chooses with refreshPostImport.
   */
  content?: boolean;
  /**
   * The new pages' old addresses: how many keep working (at the page itself, or sending visitors to it), of those how
   * many only once their page is published, and how many can't (each page's note says why).
   */
  pageAddresses: { kept: number; pending: number; lost: number };
  /** How many of the posts are already in the project. The other counts are those of importing with them skipped. */
  existing: number;
  /** Pictures found, to be added to the library. */
  pictures: number;
  /**
   * Of those, the HEIC photos and TIFF images (#5603), going by their names: each comes in as the web-sized JPEG or
   * PNG copy the library makes of it, as adding one to Assets does. Where this computer has no converter for HEIC
   * photos they are in `missing` instead, saying why. Absent when none.
   */
  converted?: number;
  /** Files the posts and pages link to (#3876), a PDF menu or a recording, found and to be added to the library; absent when none. */
  files?: number;
  /**
   * Pictures the posts show that are left out, with why: not in the chosen folder, or not one an import takes; and the
   * files they link to that are not imported (`file`), whose links keep their old addresses.
   */
  /** `notFound`: looked for where the import's pictures are and not there (`problem` says where), rather than left out for another reason. */
  missing: Array<{ post: string; ref: string; problem: string; notFound?: true; file?: true }>;
  /** How many pictures `missing` is of: it has a row for each place one goes. */
  missingCount: number;
  /** How many files `missing` is of (#3876), when any. */
  missingFileCount?: number;
  /** Of those, the ones the old site may still have, and what came of downloading them (#2131). */
  downloads?: PostImportDownloads;
  newTerms: { categories: string[]; tags: string[] };
  /** Old addresses of the posts kept working. */
  redirects: number;
  /** Of those, the ones kept for a post that arrives as a draft: they start working once it is published. */
  redirectsPending: number;
  /** Old addresses of the posts that can't keep working (each post's note says why). */
  redirectsLost?: number;
  /** New posts that bring search settings of their own from the site's SEO plugin (a search title, description, canonical address or noindex). */
  searchSettings: number;
  /** New pages that bring search settings of their own from the site's SEO plugin, the same way (#2775). */
  pageSearchSettings: number;
  /**
   * The old site's category and tag archive addresses (`/category/<slug>/`, `/tag/<slug>/`): how many are kept
   * working, of those how many start working once a post filed under their term is published, and each that can't, with why.
   */
  archiveRedirects: PostImportArchiveRedirects;
  /**
   * The site's author profiles the posts are credited to (#4339): the names of those the import makes, and how many it
   * finds already made by an earlier import of the same site, whose names and slugs stay as they are. Absent for none.
   */
  authors?: PostImportAuthors;
  /** What is not imported at all. */
  skipped: string[];
  /**
   * A plain website's own files (#4562), added to Assets with its pages: its stylesheets (by their paths in the
   * folder), kept together in one ZIP file, since the pages take the theme's design; and how many fonts and pictures
   * they use come on their own.
   */
  siteFiles?: { stylesheets: string[]; fonts: number; pictures: number };
  /**
   * The colors and fonts a plain website's stylesheets declare outright (#5513), as the styles of the site they would
   * set or add: offered with a choice, never applied unless the author asks (PostImportChoices.brandTokens), and then
   * with the import as one change.
   */
  brandTokens?: Array<{ label: string; group: 'color' | 'font'; value: string; theme: boolean }>;
  /**
   * The old site's addresses the posts and new pages still link to, each with how many posts (and pages) link to it,
   * most linked first. `to` is where the import keeps it working: an old category's or tag's archive (`pending` while
   * no published post is filed under it, so the archive is not there yet), or an imported post's new address (`post`;
   * `pending` while that post is a draft).
   */
  oldSiteLinks: PostImportOldSiteLink[];
  /** The old site's navigation menus (#3706), as importing with the posts already here skipped leaves their links. */
  menus?: PostImportMenu[];
  /** What stops the import: nothing can be imported while there is one. */
  problems: string[];
  /** With posts or pages already in the project: what updating them as well brings (`posts` and `pages` of them), and what stops that. */
  update?: {
    posts: number;
    pages: number;
    addresses: { kept: number; pending: number; lost: number };
    pictures: number;
    converted?: number;
    files?: number;
    missing: Array<{ post: string; ref: string; problem: string; notFound?: true; file?: true }>;
    missingCount: number;
    missingFileCount?: number;
    downloads?: PostImportDownloads;
    newTerms: { categories: string[]; tags: string[] };
    oldSiteLinks: PostImportPreview['oldSiteLinks'];
    archiveRedirects: PostImportArchiveRedirects;
    authors?: PostImportAuthors;
    menus?: PostImportMenu[];
    problems: string[];
  };
}

/** The author profiles an import makes, by name, and how many it credits that the site's directory has already (#4339). */
export interface PostImportAuthors {
  created: string[];
  matched: number;
}

/**
 * The old site's front page, when the import can put it on the Home page (#2155): its `title`, whether this review does
 * (`into`), and how many sections Home has already, which stay. `posts`: the old site's front page showed its latest
 * posts (#3705), and Home can show the collection's newest posts above its sections, `title` being the collection's.
 */
export interface PostImportFrontPage {
  title: string;
  into: boolean;
  sections: number;
  posts?: true;
  /** Its text can take the place of Home's `sections` rather than go below them (#5311). */
  replaceable?: true;
  /** With `into`: its text takes the place of Home's sections, which go. */
  replace?: true;
}

/**
 * Where the old site's front page goes (#2155): a page of its own (false), the Home page below its sections (true), or
 * the Home page in place of its sections (`replace`, #5311).
 */
export type PostImportIntoHome = boolean | 'replace';

/**
 * A WordPress export's pictures that are not in the chosen folder but are on the web (#2131): `offered` of them can be
 * downloaded from `hosts` (most pictures first) when the author asks, which nothing does until then; `downloaded` were,
 * and are found pictures now; `failed` could not be, and are among the pictures left out, each with why.
 */
export interface PostImportDownloads {
  offered: number;
  hosts: string[];
  /** What shows the pictures offered: the posts, the pages, or both. */
  from: 'posts' | 'pages' | 'both';
  downloaded: number;
  failed: number;
  /** Of those offered, how many are files the posts link to (#3876) rather than pictures; absent when none. */
  files?: number;
}

/**
 * The old site's category and tag archive addresses an import keeps working (see PostImportPreview.archiveRedirects),
 * and its feed's (#3660): `feed` is the old feed address the import sends to the website's feed, and one that can't
 * keep working is among the `lost`.
 */
export interface PostImportArchiveRedirects {
  kept: number;
  pending: number;
  lost: Array<{ from: string; reason: string }>;
  feed?: string;
}

/** What importing does with posts already in the project: leaves them as they are, or updates each from the source. */
export type PostImportExisting = 'skip' | 'update';

/**
 * What a review of a source that knows its site's settings brings (#3705): the settings chosen, and whether its posts and
 * pages come too. Each is read afresh: one left out is its default (every setting that changes something, and the
 * posts and pages too), so a refresh says them all. `menus` are the old site's menus (#3706) the import puts in place
 * of the header's and footer's own links, by the PostImportMenu ID chosen for each: chosen as it is committed, so a
 * refresh leaves them out.
 */
export interface PostImportChoices {
  settings?: PostImportSettingKey[];
  content?: boolean;
  menus?: { header?: string; footer?: string };
  /** Whether a plain website's declared colors and fonts (PostImportPreview.brandTokens) are applied to the site's styles with the import (#5513). */
  brandTokens?: boolean;
}

/** A review of posts to import, or why there is none. Neither: the chooser was closed. */
export type PostImportReviewResult = { ok: true; preview: PostImportPreview } | { ok: false; message?: string };

/** A file of records read for a collection's import (see reviewContentImport), or why it could not be. */
export type RecordFileResult = { ok: true; table: RecordTable } | { ok: false; message?: string };

/**
 * A collection's import whose records give pictures by their web addresses (#5394), as the review planned it: planned
 * again in the main process against revision `expectedRevision`, its pictures downloaded, then landed with them as one
 * change, or not at all.
 */
export interface RecordImportRequest {
  opening: string;
  /** The editor's name for it, which cancelRecordImport calls it off by. */
  requestId: string;
  collectionId: string;
  table: RecordTable;
  /** Each column's target (RecordTarget), by its place in the file; null leaves it out. */
  mapping: Array<string | null>;
  existing: 'skip' | 'update';
  newStatus: 'draft' | 'published';
  expectedRevision: number;
  label: string;
}

/** What stops an import with pictures (#5394): said as the review says a record's problem, with the column it marks. */
export interface RecordImportProblem {
  message: string;
  column?: number;
}

/** An import with pictures landed, with what it made and updated; or what stopped it (`message` alone: said in a notice). */
export type RecordImportResult =
  | (ApplyResult & { ok: true; workspaceKey: string; creates: number; published: number; updates: number; pictures: number })
  | { ok: false; message?: string; problems?: RecordImportProblem[] };

/**
 * Where Import was opened (#3695), which only suggests where what it reads goes: collection `collectionId` (null: the
 * project's blog, importBlogId #4200: Posts, made by the import when the project has no collection of articles to take
 * them), from Content, or the site's pages from Pages' options, whose WordPress export's posts go into the blog too.
 */
/**
 * A file Import reads as a WordPress site, given to Welcome to start a new project from (#3698): its path, its name, and
 * the site's own name when the file says it (suggested for the project).
 */
export interface WordPressStart {
  path: string;
  file: string;
  siteName: string | null;
}
/**
 * A folder Import reads as a plain static website, given to Welcome to start a new project from (#4562): its path, its
 * name, and the site's own name when its home page's title says it (suggested for the project).
 */
export interface WebsiteStart {
  path: string;
  folder: string;
  siteName: string | null;
}
/**
 * A site found inside a folder that is neither a project nor a website itself (#4563): a SiteOrigin Builder project to
 * open, or a plain static website to start a new project from (#4562), with the name it is shown by.
 */
export interface DiscoveredSite {
  kind: 'project' | 'website';
  dir: string;
  name: string;
}
/**
 * The sites a dropped or handed-off folder holds a level or more down (#4563), and whether only part of the folder was
 * looked through (a limit on how deep, how many folders or how long was reached, or a folder could not be read).
 */
export interface SiteDiscovery {
  folder: string;
  found: DiscoveredSite[];
  partial: boolean;
}
export interface ContentImportTarget {
  collectionId: string | null;
  pages?: boolean;
}
/**
 * What a file or folder is given to Import by: its path (dropped), or the chooser for one; or a published web page's
 * address (#5395), which Import in Pages' options fetches and reads as one new draft page.
 */
export type ContentImportSource = { path: string } | { choose: 'file' | 'folder' } | { url: string };
/** The longest web page address Import fetches (#5395). */
export const MAX_IMPORT_URL = 2048;
/**
 * A site of the WordPress network a backup holds (#3710), as Import offers it to choose: its blog ID, its name and its
 * address as the site gives them (either empty when it names none), and whether it is the network's main site.
 */
export interface ImportSite {
  id: string;
  name: string;
  address: string;
  main?: true;
}

/**
 * A backup or database dump (#4438) of a whole WordPress network that Import read (#3710): the file's name (`source`)
 * and its sites, one of which the author chooses (chooseImportSite) to review as a backup of that site alone. `id` names the choice, which
 * holds until a site's review takes its place, it is cancelled (cancelPostImport), or another import begins.
 */
export interface ImportSiteChoice {
  id: string;
  source: string;
  sites: ImportSite[];
  /** The file is a database dump of the whole network (#4438) rather than a backup of it. */
  dump?: true;
}

/**
 * A backup Import was given that is protected by a password (#3709), asked for before anything else of it is read:
 * unlockBackup(`id`) reads it with the one the author gives, forgetBackupPassword(`id`) lets it go. Every backup with a
 * password is asked about the same way, whatever plugin made it.
 */
export interface BackupPasswordAsk {
  id: string;
  /** The backup's file name, as the prompt names it. */
  name: string;
  /** The password last given isn't the backup's: the author may try again. */
  wrong: boolean;
}

/**
 * What Import made of a file or folder: a review of its posts and pages, a file of records for collection
 * `collectionId` to map and review, a backup of a WordPress network whose site is chosen first (#3710), a backup whose
 * password is asked for first (`password`, #3709), or why it can't be imported. Neither: the chooser was closed.
 */
export type ContentImportResult =
  | { ok: true; kind: 'posts'; preview: PostImportPreview }
  | { ok: true; kind: 'records'; collectionId: string; table: RecordTable }
  | { ok: true; kind: 'sites'; choice: ImportSiteChoice }
  | { ok: false; message?: string; password?: BackupPasswordAsk; elsewhere?: ImportElsewhere; offers?: ImportOffer[] };

/** Another way to bring in what Import was given, here (#5458): a website's folder or ZIP file, or a page's address. */
export type ImportOffer = 'folder' | 'zip';

/**
 * Where what Import read is imported instead, said with its message (#5458): the whole site (a website's pages, a single
 * web page's site) or a collection of records. With `path`, what was read, which Import there reads again as it opens.
 */
export interface ImportElsewhere {
  to: 'site' | 'records';
  path?: string;
}

/** A collection saved as a spreadsheet (see exportCollectionCsv): where, and how many entries it holds. */
export interface CollectionCsvResult {
  ok: boolean;
  path?: string;
  entries?: number;
  message?: string;
}

/** A post (an entry of the import's collection) or page an import made or updated, to open from its result (#3779). */
export interface PostImportDestination {
  kind: 'post' | 'page';
  id: string;
  title: string;
}

/** Posts imported (see commitPostImport), with the history entry that undoes them. */
export interface PostImportResult {
  ok: boolean;
  /** New posts made. */
  imported?: number;
  /** Posts already in the project updated from the source. */
  updated?: number;
  /** Pages already in the project updated from the export (#2276). */
  updatedPages?: number;
  /** New pages made from the export's pages (#1847). */
  importedPages?: number;
  /** The history entry that undoes the import. */
  entryId?: string;
  revision?: number;
  /** The first imported post's entry, to open it. */
  firstEntryId?: string;
  /** The pages the import made or updated, Home or a starter page it filled included (#3779). */
  pages?: PostImportDestination[];
  /** The posts and pages that show without a picture: missing at the review, or one that could not be added (#3779). */
  pictureIssues?: PostImportDestination[];
  /** How many old addresses the import kept working as redirects in Site settings (#3779). */
  redirects?: number;
  /** The WordPress menus put in place of the header's and footer's own links (#3706), by name. */
  menus?: PostImportChoices['menus'];
  /** Whether the new blog's link joined the header menu; absent when none was asked for. */
  addedToNavigation?: boolean;
  /** Whether it joined the footer's links (#1882); absent when none was asked for. */
  addedToFooter?: boolean;
  /**
   * The pictures that did not come through (the library refused them): the file, the posts that show it, and why;
   * `linked` for a file the posts link to (#3876), whose links go to the old site instead.
   */
  notes?: Array<{ file: string; posts: string[]; reason: string; linked?: true }>;
  /**
   * A plain website's own files (#4562): those added to Assets (its stylesheets' ZIP file, and the fonts and pictures
   * they use), by name, and each that could not be, with why.
   */
  siteFiles?: { added: string[]; failed: Array<{ file: string; reason: string }> };
  message?: string;
}

/** What an import of files into Assets did (importAssets). */
export interface ImportAssetsResult {
  ok: boolean;
  /** The records the files are, each once: new ones, and ones already in the library that a file matched. */
  assetIds: string[];
  /**
   * Each file that arrived, by the path it was given as, and the record it is (#5389): a file that matched one already
   * in the library names that one. A file that could not be added is not here.
   */
  files?: Array<{ path: string; assetId: string }>;
  /** Fonts already in the library whose missing file the import put back (#1425). */
  restoredAssetIds?: string[];
  message?: string;
  note?: string;
}

export interface ImportChoices {
  /** The opening of the project the files were reviewed in (its snapshot's workspaceKey); any other refuses the import. */
  opening: string;
  /** The reviewed photos (convert or offer), with the fingerprint of what the review saw: one that has changed since is skipped. */
  files: Array<{ path: string; fingerprint: string; webCopy: boolean }>;
  /**
   * The image is the author's answer to question `questionId` of AI request `runId` (#1968): it is added while that
   * request waits on that question, beside it as an edit saved while it asks is (#1281), and refused once it no longer does.
   */
  answering?: { runId: string; questionId: string };
  /** The View as preview the files are added in (#5206): their History step says so, as the preview's edits' do. */
  preview?: string;
}

/** A theme pack that was found but not loaded, and why. */
export interface PackRefusal {
  dir: string;
  packId?: string;
  reason: string;
  /** Found in a development folder (#3781): rebuilt and reloaded, never reinstalled. */
  dev?: true;
}

/** The theme packs loaded at startup, and those refused. */
export interface PackCatalogue {
  packs: ThemePack[];
  /**
   * Earlier releases of installed themes, kept for the projects that adopted them (#5350): never listed or offered, only
   * found by the exact release a project's theme lock records (catalogue/index.ts themeRelease).
   */
  kept: ThemePack[];
  refused: PackRefusal[];
  /** Where a person installs packs. */
  userDir: string;
  /**
   * The development theme folders this launch named (#3781, main/packs/dev-packs.ts), whose releases are trusted as the
   * app's own: empty for every other launch. The editor says so while there are any, and offers to reload them.
   */
  devDirs: string[];
}

// ---------------------------------------------------------------------------
// Hosting a live session (src/shared/live/ has the wire protocol; src/main/live/ the host)

/**
 * One live session, in the project opening it was started in. Every host command names it, so a command meant for a
 * session that has ended (or for another opening of the project) is refused rather than reaching the next one.
 */
export interface LiveRun {
  /** The snapshot's `workspaceKey` the session was started in. */
  workspaceKey: string;
  /** This session, of the ones started in that opening. */
  runId: string;
}

/** The room as the relay last confirmed it. Times are on the relay's clock, in milliseconds since the epoch. */
export interface LiveRoom {
  roomId: string;
  /** The link guests open, on the relay the session uses: `<relay>/s/<roomId>`. */
  inviteUrl: string;
  /** The project's name as guests are shown it. */
  projectName: string;
  duration: SessionDuration;
  startedAt: number;
  expiresAt: number;
  /** The relay's clock less this computer's, as last measured: the relay's time now is `Date.now() + relayClockOffsetMs`. */
  relayClockOffsetMs: number;
  /** A locked room turns away new join requests. */
  locked: boolean;
  /** Whether guests may leave pinned notes (#770): Allow guest notes, on until the host turns it off. */
  guestNotes: boolean;
  /** Everyone in the room: those waiting to be let in, and those admitted with their role and access. */
  participants: Participant[];
}

/**
 * What the host's live session is doing. `reconnecting`: the relay connection dropped and the host is taking the room
 * back; guests keep their places, but nothing reaches them until it does, and commands other than stop are refused.
 * `lastError`: the latest thing the relay refused, or, when idle, why the last session ended on its own (null when
 * the host ended it).
 */
export type LiveHostState =
  | { phase: 'idle'; lastError: string | null }
  | (LiveRun & { phase: 'starting' | 'stopping' })
  | (LiveRun &
      LiveRoom & { phase: 'active' | 'reconnecting'; previewReady: boolean; lastError: string | null; ai: Record<string, LiveAiGrant> });

/**
 * What the host lets one admitted guest do with its AI (#769), by guest ID in LiveHostState: off for every guest until
 * the host turns it on for a collaborator, and off again whenever it stops being one. `turnLimit` is how many requests
 * it may make while it is in the session (null: no limit), and `turnsUsed` how many it has made.
 */
export interface LiveAiGrant {
  allowed: boolean;
  turnLimit: number | null;
  turnsUsed: number;
}

/** Where a guest just pointed (#768). `seq` tells a new spotlight from one already shown. */
export interface LiveSpotlight {
  seq: number;
  spotlight: Spotlight;
}

/** A collaborator's edit just made (#768): the one element it changed, or null for more or other than one. */
export interface LiveActivity {
  seq: number;
  target: ElementTarget | null;
}

/**
 * Where the live session's collaborators are in the project, as each last said, by guest ID (`live:presence`), with
 * each guest's latest spotlight and each collaborator's latest edit while they are shown: sent whenever any of them
 * changes, and when a guest leaves, drops its connection, or stops being a collaborator.
 */
export interface LivePresence extends LiveRun {
  guests: Record<string, Presence>;
  spotlights: Record<string, LiveSpotlight>;
  activity: Record<string, LiveActivity>;
  /** Where each collaborator's pointer is on its canvas (#4645), while it is moving or has stopped for under CURSOR_IDLE_MS. */
  cursors: Record<string, Cursor>;
}

/**
 * The host's own claim on the element it selected changed without its asking (#4647, `live:element-lock`): a
 * collaborator it waited for let go, so it edits it now, or one took it over from it (`change.takenBy`).
 */
export interface LiveElementLock extends LiveRun {
  change: LockChanged;
}

/** A guest asking to join, sent once when it starts waiting (`live:request`). */
export interface LiveJoinRequest extends LiveRun {
  roomId: string;
  guestId: string;
  displayName: string;
}

/**
 * Why this app's place in another computer's live session ended (#766): it left, the host turned it away or ended
 * the session, its access ran out, or the relay could not keep or find its place.
 */
export type RemoteEnding =
  | 'left'
  | 'declined'
  | 'kicked'
  | 'expired-guest'
  | 'expired-session'
  | 'ended'
  | 'host-gone'
  | 'locked'
  | 'full'
  | 'replaced'
  | 'lost'
  | 'unavailable'
  | 'missing'
  | 'gone'
  | 'refused';

/**
 * Someone admitted to the live session this app is a guest in, as the relay lists them: with their place in the
 * session's palette, and whether their connection is up now.
 */
export interface RemoteParticipant {
  guestId: string;
  displayName: string;
  role: GuestRole;
  colorSlot: number;
  connected: boolean;
}

/** One join of a live session, so a late event from an earlier join never reaches the next. */
export interface RemoteJoin {
  joinId: string;
  /** The relay and room the invite link named. */
  relayUrl: string;
  roomId: string;
  displayName: string;
  /** Whether the host is connected to the relay now: while it is away, edits wait and the preview shows nothing new. */
  hostConnected: boolean;
  /** The connection to the relay dropped and this app is taking its place back. */
  reconnecting: boolean;
}

/**
 * This app as a guest in another computer's live session: the remote shell (#766). `joining`: asking the relay for a
 * place; `waiting`: in the waiting room until the host lets it in; `admitted`: editing (a collaborator) or watching (a
 * viewer) the host's project. `previewUrl` is this computer's own loopback address for the host's preview, once the
 * preview cookie is in place. Times are on the relay's clock: `relayClockOffsetMs` is the relay's less this computer's.
 * `ended` says why the last join ended, until the next.
 */
export type RemoteState =
  | { phase: 'idle'; ended: { reason: RemoteEnding; message: string } | null }
  | (RemoteJoin & { phase: 'joining' | 'waiting' })
  | (RemoteJoin & {
      phase: 'admitted';
      guestId: string;
      role: GuestRole;
      projectName: string;
      guestExpiresAt: number | null;
      sessionExpiresAt: number;
      relayClockOffsetMs: number;
      /** The host's preview, as the host says it is doing. */
      hostRuntime: RuntimeState['state'] | null;
      /** The project revision the host last said its preview serves: a page loaded now shows it or a later one. Null before it said. */
      previewRevision: number | null;
      previewUrl: string | null;
      /** A preview that could not be let in, until it is. */
      previewProblem: string | null;
      /** The host's project is too large to send whole over the relay; the editor shows the last one that fitted. */
      tooLarge: boolean;
      participants: RemoteParticipant[];
      /** What this guest's own Undo and Redo would take in the host's project, as the host last said (#4648). */
      history: LiveHistoryState;
    });

/**
 * Where the others in the live session are, as each last said (`remote:presence`): the host, and collaborators by guest
 * ID, with each other collaborator's latest edit while it is shown (#768).
 */
export interface RemotePresence {
  joinId: string;
  host: Presence | null;
  guests: Record<string, Presence>;
  activity: Record<string, LiveActivity>;
  /** Where the host's pointer is on its canvas (#4645), and each other collaborator's, as LivePresence's `cursors`. */
  hostCursor: Cursor | null;
  cursors: Record<string, Cursor>;
}

export type RemoteJoinResult = { ok: true; state: RemoteState } | { ok: false; message: string };

/**
 * This app's own requests to the host's AI, as a collaborator in its live session (#769): whether the host allows them
 * and how many are left, the requests made in this join (kept on this computer only while it lasts), and the one
 * running now. Every request runs on the host's computer, with its AI provider.
 */
export interface RemoteAi {
  joinId: string;
  access: LiveAiAccess;
  turns: LiveAiTurn[];
  /** This app's request the host's AI is working on, until it ends. */
  activeRunId: string | null;
}

export type RemoteAiSendResult = { ok: true; runId: string } | { ok: false; message: string };

export type LiveStartResult = { ok: true; inviteUrl: string; state: LiveHostState } | { ok: false; message: string };
/** Whether a host command was sent: the relay's next roster or room state shows it taking effect. */
export type LiveCommandResult = { ok: true } | { ok: false; message: string };

/** An external source's settings as the Connect dialog saves them: `source.upsert`, whole. */
export type SourceSettingsDraft = Omit<Op<'source.upsert'>, 'type'>;

/**
 * The links in a source's records whose address an entry cannot keep (script, or a relative one with no page to read it
 * from): their words are kept as plain text. How many, how many records have one, and the titles of the first few of
 * those (none when a converter read them).
 */
export interface SourceDroppedLinks {
  count: number;
  records: number;
  titles: string[];
}

/** The records whose text was longer than an entry holds and was cut to fit (#5577): how many, and the titles of the first few. */
export interface SourceCutText {
  records: number;
  titles: string[];
}

/** What a Test of a source's settings found: the first few records as the source sent them and as entries, and what a sync would do. */
export type SourceSampleResult =
  | {
      ok: true;
      raw: unknown[];
      records: unknown[];
      total: number;
      created: number;
      updated: number;
      unchanged: number;
      unpublished: number;
      removed: number;
      kept: number;
      droppedLinks?: SourceDroppedLinks;
      cutText?: SourceCutText;
      /** A sheet's: the table its records were read from (#4556). */
      table?: SourceTable;
      /** A website's: the feeds its page names, and which was read (#4557). */
      feeds?: FeedChoice;
    }
  /**
   * `raw`: the first few records as the source sent them, when it answered before the Test failed. `reply`: a REST or
   * GraphQL source's reply, when it had no list of records where the settings say. `table`: a sheet's table, when its
   * records were read from one before the Test failed (#4556), so its columns can be chosen. `feeds`: the feeds a
   * website's page names, when it was read before the Test failed (#4557), so another can be chosen.
   */
  | { ok: false; message: string; code?: string; raw?: unknown[]; reply?: SourceReply; table?: SourceTable; feeds?: FeedChoice };

/**
 * A reply a source sent with no list of records where its settings say (#3048), shortened to read (`clipped` when
 * anything was left out) and with every secret taken out, and the paths of the lists of records in it ('' for a reply
 * that is itself one).
 */
export interface SourceReply {
  value: unknown;
  paths: string[];
  clipped: boolean;
}

/**
 * How a source's syncs in the editor last went (#1859): when one last brought its records in, and the failure of any
 * sync since, which a later one that succeeds clears. Times are ISO 8601; `code` is one of SOURCE_SYNC_FAILURES.
 */
export interface SourceSyncStatus {
  lastSuccessAt?: string;
  /** What the last sync that succeeded changed (#3064): its counts only, never what the source sent. */
  lastCounts?: SourceSyncCounts;
  lastFailure?: { at: string; code: string };
  /** How the next sync asks the source whether anything changed (#4558). The main process's alone: never sent to the editor. */
  cache?: SourceSyncCache;
}

/**
 * The validators the last sync that read a source whole got with its one reply (#4558), sent back on the next sync as
 * `If-None-Match` and `If-Modified-Since`, only while `basis` is still the digest of the source's settings, the secrets
 * it signs in with and its collection as that sync left them. `records`: how many records that reply held.
 */
export interface SourceSyncCache {
  etag?: string;
  lastModified?: string;
  basis: string;
  records: number;
}

/** How many entries a sync that succeeded added, changed, made drafts, deleted, kept or left alone, and pictures it added. */
export interface SourceSyncCounts {
  created: number;
  updated: number;
  unchanged: number;
  unpublished: number;
  removed: number;
  kept: number;
  images: number;
}

/** What a sync of a source changed, or why it changed nothing. */
export type SourceSyncResult =
  | (SourceSyncCounts & {
      ok: true;
      revision: number;
      /** The collection's order was written to follow the order the source gave its records in (#2245). */
      reordered?: boolean;
      droppedLinks?: SourceDroppedLinks;
      cutText?: SourceCutText;
      /** The source answered `304 Not Modified` (#4558): it has what the last sync read, so nothing was read or written. */
      notModified?: true;
      /** What the next sync asks the source with (#4558): the main process's alone, never sent to the editor. */
      cache?: SourceSyncCache;
      /** When the source may be synced from the editor again (#4558), as milliseconds since the epoch. */
      cooldownUntil?: number;
    })
  | {
      ok: false;
      message: string;
      code?: string;
      /** When the source may be synced from the editor again (#4558): with `code: 'cooldown'`, the sync was not tried. */
      cooldownUntil?: number;
    };

/**
 * The props a code component's code takes from $props() that a property could set, in the order the code takes them,
 * with the default it writes for each as a literal value (main/codecheck.ts codePropsTaken). `handed` says the code
 * hands the props object on, where a property may be read without the check seeing it.
 */
export interface CodePropsTaken {
  /**
   * `computed` says the code writes a default that is not a literal value (`= format(price)`). `at` is where a default
   * written as one text, number or on/off literal stands in the source checked (start and end offsets).
   */
  props: Array<{ name: string; default?: { value: unknown; at?: [number, number] }; computed?: boolean }>;
  handed: boolean;
  /** The props the component's variant axes arrive in: never properties, whether the code takes them or not. */
  axes: string[];
  /**
   * Where props can be added to the code (#5239): present only when its script takes `$props()` once, destructured
   * with no type written on it. `at` is the destructuring's braces (start and end offsets in the source checked),
   * `last` the end of the last prop it takes by name, `rest` the start of its `...rest`, and `names` every name the
   * script and markup declare or read anywhere, which a new prop's name must not repeat.
   */
  pattern?: { at: [number, number]; last?: number; rest?: number; names: string[] };
}

/** The manifest a code component's source is checked against in the code editor (see BuilderApi.project.validateSource). */
export interface SourceManifest {
  /** The component being edited, for its variant axes and, without `properties`, its stored properties. */
  definitionId?: string;
  /** The properties as edited, not yet saved (the editor's draft, which may not be complete). */
  properties?: Record<string, unknown>;
}

/** A file chosen for its rows: its name and text; or `ok: false`, with why it can't be read (none when nothing was chosen). */
export type ChosenTableFile = { ok: true; name: string; text: string } | { ok: false; message?: string };
/**
 * A design tokens file (#5371) or Figma variables export (#5375) chosen to import into Site styles: its name, its text
 * and its size on disk in bytes, or why it can't be read.
 */
export type ChosenTokenFile = { ok: true; name: string; text: string; bytes: number } | { ok: false; message?: string };

/** Whether a Figma access token is saved on this computer (#5378), never the token itself; or why that can't be said. */
export type FigmaTokenStatus = { ok: true; saved: boolean } | { ok: false; message: string };
/**
 * Why a frame couldn't be fetched from Figma, by what the author fixes: the link, the token, the file or frame it names,
 * Figma's limit on reads, the frame's size, the connection, or a reply that couldn't be read.
 */
export type FigmaFetchProblem = 'link' | 'token' | 'file' | 'frame' | 'busy' | 'large' | 'network' | 'reply';
/**
 * A frame fetched from Figma by its link (#5378): its node as Figma's API gives it, or why there is none. `kept`, for a
 * token typed for the fetch: whether it is now the saved one. `images`, for a frame fetched for an open project: the
 * Asset each of its pictures was downloaded into (#5383), by imageRef, for the importer to place.
 */
export type FigmaFrameFetch = (
  { ok: true; node: FigmaNode; images?: FigmaImages } | { ok: false; problem: FigmaFetchProblem; message: string }
) & {
  kept?: boolean;
};

/**
 * What a connection check found. A hosted check sends the model one short message, so a pass also shows the account
 * can pay for one (#3388, #3387).
 */
export interface ProviderTestResult {
  ok: boolean;
  message: string;
  /** Local only: which part failed. */
  stage?: 'server' | 'chat';
  /** The account has no credit or quota left. */
  billing?: true;
  /**
   * Hosted failures a person can act on: `key`, the provider refused the key; `offline`, it could not be reached;
   * `busy`, it is overloaded or limiting requests; `access`, the key was recognized but isn't allowed to send this
   * request (403); `model`, the model asked for isn't there for this key (404); `save`, the key passed but this
   * computer couldn't save it (Connect). Absent for anything else, which `message` describes.
   */
  reason?: 'key' | 'offline' | 'busy' | 'access' | 'model' | 'save';
}

/** What Connect did: the check's result, and every provider's status once a key that passed is saved. */
export interface ProviderConnectResult {
  result: ProviderTestResult;
  /** Present only when the key was saved. */
  providers?: ProviderStatus[];
}

/** What became of a canvas preview frame that stopped answering (BuilderApi app.endPreviewFrame). */
export type PreviewFrameEnd = 'ended' | 'none' | 'debugging';

export interface BuilderApi {
  platform: string;
  /** The window's zoom factor (the View menu's App zoom): the window pixels one of the editor's CSS pixels spans. */
  zoomFactor(): number;
  app: {
    /**
     * Ends the process of the canvas's preview frame named `frame`, which stopped answering (#4510): a page stuck in a
     * loop of its own keeps its process, and a page loaded again into it would never arrive. Never the editor's own
     * process, and nothing while the window's developer tools are open (`debugging`: a page paused at a breakpoint
     * answers nothing either, and is left as it is). This window's own, a guest's in a live session included. `at` is
     * the address the canvas last knew the stuck page at: a frame that has gone on to another page since is left alone.
     */
    endPreviewFrame(frame: string, at: string | null): Promise<PreviewFrameEnd>;
    info(): Promise<{ version: string; platform: string; dev: boolean }>;
    /**
     * What the app's clipboard holds for the editor's Paste (#3467): the latest Copy, made in any project, with the stamp
     * of the Webflow copy on the system clipboard when it was copied (#5387; null for none).
     */
    heldCopy(): Promise<(HeldCopy & { stamp: string | null }) | null>;
    /** The theme packs loaded at startup. The editor registers them before it first renders. */
    catalogue(): Promise<PackCatalogue>;
    /**
     * The themes the signed theme catalogue offers this app (#4985): the ones it could install or update, each with what
     * its releases offer and its installed state, and whether the catalogue is fresh, a saved copy (stale), expired or
     * unavailable. Never waits for the network; `theme-catalog:changed` brings each change. Search it with
     * searchThemeCatalogue (catalogue/theme-catalogue.ts), locally.
     */
    themeCatalogue(): Promise<ThemeCatalogueView>;
    /**
     * Check the theme catalogue now (#4991), or join the check under way, and answer with the view it left: a picker's
     * Try again, and a picker opened on a catalogue that isn't fresh. A launch that can't fetch one (`canCheck` false)
     * answers at once with the view as it is.
     */
    checkThemeCatalogue(): Promise<ThemeCatalogueView>;
    /**
     * Welcome is on show, uncovered (#5138): the theme catalogue is checked in the background, at once at a launch that
     * opens on Welcome, and afterwards when its last check that worked is a few minutes old. Answers at once, never
     * waiting for the check; `theme-catalog:changed` brings what it finds.
     */
    welcomeShown(): Promise<void>;
    /**
     * One of the catalogue's pictures by its SHA-256, a cover (#5062) or a full-length render (#5139), fetched by the
     * main process and checked against the index, or kept from an earlier fetch: `ready` with its bytes, `offline` or
     * `failed` with why. Only a picture the catalogue offers now. useCatalogueImage (renderer/src/lib/catalogue-image.ts)
     * shows one. The open design's pictures (`open`) are fetched ahead of the gallery's cards (`gallery`, the default)
     * still waiting for a turn (#5144).
     */
    catalogueImage(sha256: string, priority?: CatalogueImagePriority): Promise<CatalogueImage>;
    /**
     * A pack's preview image as a data URL, or null when it has none. `release` is the digest of the release the asker
     * has loaded: another one loaded since answers null.
     */
    packPreview(packId: string, file: string, release?: string): Promise<string | null>;
    /**
     * My themes: choose a .sopack file and install the theme in it (a newer release replaces the installed one). The
     * themes are loaded again at once, and `packs:changed` brings the new catalogue.
     */
    installTheme(): Promise<
      | { ok: true; id: string; name: string; version: string; signed: boolean; replaced: string | null }
      | { ok: false; message: string; reason?: ThemeInstallFailure; canceled?: true }
    >;
    /**
     * Install a release from the theme catalogue (#4987), named as `themeCatalogue()` lists it (its theme, version and
     * manifest digest), or as a project pins it. It waits for the theme changes asked for before it, then is downloaded,
     * checked to be that very release as SiteOrigin signed it, and put in place: `packs:installProgress` says how far it
     * has got, and `packs:changed` brings the new catalogue once it is. Refused, nothing changes, and `reason` says why.
     */
    installCatalogueTheme(request: ThemeInstallRequest): Promise<ThemeInstallResult>;
    /**
     * Whether the theme catalogue can install the release named by its theme, version and manifest digest (#4995), listed
     * or archived, and the size of its download: what a live session's guest is offered of the host's theme. Waits only
     * for the saved catalogue to be read, never for the network.
     */
    catalogueThemeRelease(want: { theme: string; version: string; digest: string }): Promise<CatalogueReleaseInfo>;
    /** Cancel the install `requestId` names, until its release goes in place: it then answers `canceled`. */
    cancelCatalogueThemeInstall(requestId: string): Promise<void>;
    /** Remove an installed theme (never one that ships with the app, nor the open project's). */
    removeTheme(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /**
     * Load the development theme folders this launch named again (#3781), after a theme author rebuilt a release:
     * `packs:changed` brings the new catalogue, and the open project follows its theme as it now is. `loaded` and
     * `refused` count the development releases. Refused, nothing changes: none were named, or a development theme the
     * open project needs did not load this time.
     */
    reloadDevThemes(): Promise<{ ok: true; loaded: number; refused: number } | { ok: false; message: string }>;
    getSettings(): Promise<AppSettings>;
    setSettings(patch: SettingsPatch): Promise<AppSettings>;
    /**
     * The locale the editor reads in now (#4565): the language Settings keeps, with `system` resolved from this computer's
     * languages by the main process, which its menus and dialogs read in too. The `locale` event says each change.
     */
    editorLocale(): Promise<EditorLocale>;
    /** The Git saved versions use (#1153): the bundled one, ready or why not, and the computer's own if it has one. */
    gitRuntime(): Promise<GitRuntimeInfo>;
    /** Whether saved credentials are encrypted with a key the operating system keeps, off until turned on here (#3200). */
    credentialProtection(): Promise<CredentialProtection>;
    /** The address `SITEORIGIN_LIVE_RELAY_URL` sets for the live session relay, as written, or null when it is unset or blank. It wins over `liveRelayUrl`, so Settings says so. */
    liveRelayEnv(): Promise<string | null>;
    /** Encrypt every saved credential, or keep them as plain files again: how they are kept after, and why when it did not work. */
    setCredentialProtection(on: boolean): Promise<CredentialProtection & { failed?: string }>;
    openExternal(url: string): Promise<void>;
    /**
     * The author's answer to the siteorigin:// link asked about as `id` (#4578). Confirm opens the folder's link, or
     * clones the repository's, and says which folder to open then; Cancel calls it off (a clone under way too) and drops
     * every link for a few seconds; dismiss sets it aside unasked. An answer to a link no longer asked about does nothing.
     */
    answerDeepLink(id: number, answer: DeepLinkAnswer): Promise<DeepLinkOutcome>;
    /** Which build this is, as Help > Copy Build Details copies it, to quote in a report. */
    buildDetails(): Promise<string>;
    /** Open the folder a person installs themes in, made if it is not there yet. Resolves with why it could not be
     *  opened, or '' when it was. */
    showThemesFolder(): Promise<string>;
    /** Quit the app, the normal way. */
    quit(): Promise<void>;
    /** While on, the app's menus take no keys, so Settings can record any key press as a shortcut (#750). */
    recordShortcut(on: boolean): Promise<void>;
    /**
     * Choose the code editor the code workspace hands files to (#1483), from the system's chooser: the settings with it
     * chosen, null when the chooser was closed, or why the application chosen cannot be used.
     */
    chooseExternalEditor(): Promise<{ ok: true; settings: AppSettings } | { ok: false; message: string } | null>;
    /**
     * Give back what this window's renderer no longer uses (Electron's webFrame.clearCache: garbage, emptied allocator
     * pages, the page's memory cache), done in the renderer itself; nothing while a project is being opened, made or
     * joined through the bridge. Only for a page that has just let go of a lot it will not need again: refilling the
     * caches costs more than they hold (lib/release-memory.ts, #1941).
     */
    releaseMemory(): void;
  };
  /**
   * On-device dictation (#4535): Whisper and voice activity detection run in a process of the app's own, so audio never
   * leaves this computer. Always this computer's, whichever project is shown (lib/transport.ts).
   */
  dictation: {
    /** The models on this computer, where they are kept, and the system's answer about the microphone. */
    status(): Promise<DictationStatus>;
    /**
     * Download a tier's model, or carry on with what an earlier download left. Answered at once: progress, the end and
     * any failure come as `dictation:models`.
     */
    download(tier: DictationTier): Promise<void>;
    /** Cancel a tier's download, keeping what it has, to Resume. */
    pause(tier: DictationTier): Promise<void>;
    /** Delete a tier's model, a partial download's files too. */
    remove(tier: DictationTier): Promise<void>;
    /** Show the folder the models are kept in, in the system's file manager. */
    revealFolder(): Promise<void>;
    /** Open the system's microphone privacy settings (macOS and Windows). */
    openMicrophoneSettings(): Promise<void>;
    /** Whether the engine can run on this computer: its process starts and loads. */
    check(): Promise<{ ok: true } | { ok: false; message: string }>;
    /**
     * Start dictating with the tier and language in Settings. With a session, open the microphone and send its audio
     * with `audio`; the session's words and its end come as `dictation:event`, and with `previews` what the stretch
     * being spoken says so far too.
     */
    start(options?: DictationStartOptions): Promise<DictationStart>;
    /** A batch of the session's mono 16 kHz audio, up to two seconds of it. */
    audio(session: number, samples: Float32Array): void;
    /** Stop the session: `finish` decodes what was said first, `discard` ends it at once. */
    stop(session: number, mode: 'finish' | 'discard'): Promise<void>;
  };
  /** The focused text field's own history (the browser's Undo and Redo), never the project's. */
  edit: {
    undo(): Promise<void>;
    redo(): Promise<void>;
    /** The clipboard's text alone, as Paste and Match Style puts it in. */
    plainText(): Promise<string>;
    /** The section copied in Webflow's Designer on the system clipboard, for ⌘V on the canvas (#5387). */
    webflowClipboard(): Promise<WebflowClipboard>;
    /**
     * The stamp of the Webflow copy on the system clipboard now, null for none (WEBFLOW_UNREAD when it couldn't be read):
     * taken by each Copy in the editor (#5387).
     */
    webflowStamp(): Promise<string | null>;
    /** The browser's own Paste and Match Style, in the focused field. */
    pasteAndMatchStyle(): Promise<void>;
  };
  dialogs: {
    chooseFolder(title: string, defaultPath?: string): Promise<string | null>;
    chooseImages(): Promise<string[]>;
    /** Choose a file of rows on this computer, for a table to import. */
    chooseTableFile(): Promise<ChosenTableFile>;
    /** Choose a Figma node export (JSON) on this computer, for Insert to place as editable elements (#5377). */
    chooseFigmaFile(): Promise<ChosenTableFile>;
    /** Choose a W3C design tokens (DTCG) file or a saved Figma variables export on this computer, to import into Site styles (#5371, #5375). */
    chooseTokenFile(): Promise<ChosenTokenFile>;
    defaultProjectsFolder(): Promise<string>;
  };
  /**
   * Insert's Import from Figma by link (#5378): this computer's own Figma access token, kept with the app's other saved
   * credentials and never in a project, and the frames fetched with it. The token goes one way, in.
   */
  figma: {
    /** Whether a token is saved. */
    tokenStatus(): Promise<FigmaTokenStatus>;
    /** Save `token` in place of the saved one, or with null remove it; says whether one is saved now. */
    setToken(token: string | null): Promise<FigmaTokenStatus>;
    /**
     * Fetch the frame a pasted link names, one at a time: with `token` when one was just typed (kept once Figma takes
     * it), or the saved token when it is null. With `opening`, the project open as the import began, its pictures are
     * downloaded into that project's Assets too (#5383), to be added with the change that places the frame.
     */
    fetchFrame(link: string, token: string | null, opening?: string): Promise<FigmaFrameFetch>;
    /** Call off the fetch under way, if any. */
    cancelFetch(): Promise<void>;
  };
  projects: {
    recents(): Promise<RecentProject[]>;
    /** The recent projects as the App menu offers them (#4146): names, pins and whether each is still there, nothing more. */
    recentChoices(): Promise<RecentChoice[]>;
    removeRecent(dir: string): Promise<void>;
    /** Pin a listed project so it stays on the list and above the rest, or unpin it (#259); false if it is not listed. */
    pinRecent(dir: string, pinned: boolean): Promise<boolean>;
    /**
     * Make a project and open it; `workspaceKey`: the opening it made, once it is open (#3698). `starterRefused`: the
     * engine can't make the starting point on the installed release it names, as `message` says, and nothing was made
     * (#5142).
     */
    create(opts: CreateProjectOptions): Promise<{ ok: boolean; message?: string; workspaceKey?: string; starterRefused?: StarterRefusal }>;
    /**
     * Why a new project named `name` can't be made in `parentDir`, as Create would say it, or null (#4562): checked while
     * New project is filled in. `about`: the name to change (a folder of it is there), or the folder. `source`: the
     * folder or file it starts from, which the project is never made inside.
     */
    checkCreateDestination(
      name: string,
      parentDir: string,
      source?: string
    ): Promise<{ about: 'name' | 'location'; message: string } | null>;
    /**
     * Cancel the new project being made: the one whose create call named `attempt` (#4991), or without one, the latest
     * begun. An attempt that has ended cancels nothing.
     */
    cancelCreate(attempt?: string): Promise<void>;
    /**
     * Whether creating a project downloads website tools, checked the way setup checks it. `hold`: an id of the New
     * project form's own, which holds the starter's tools being set up ahead of Create from the ones shipped with the
     * app, until releaseWebsiteTools (#4393).
     */
    websiteTools(hold?: string): Promise<WebsiteTools>;
    /** The New project form `hold` has closed: the tools set up for it stop, unless a Create waits on them. */
    releaseWebsiteTools(hold: string): Promise<void>;
    /**
     * Open a project folder or project ZIP file; with no path the author chooses one (`folder`: a folder, on Windows and
     * Linux). `replaces` is a missing recent entry's folder: once the chosen project opens, the entry is dropped if it
     * listed the same project (#217). Pass it on to trustAndOpen when the project asks for trust first. A chosen folder
     * that is not a project comes back with `nearby` when a project beside it is the one most likely meant (#1433).
     * `dropped`: `dir` was dragged onto Welcome (#2406), so it was chosen by hand, and a folder or file that is not a
     * project is answered as one chosen in the picker is, rather than as a listed project that has gone; one Import reads
     * as a WordPress site comes back as `wordpress`, for a new project to start from (#3698). `page`: the address of
     * the page to show once it is open, from a siteorigin:// link (#4578), carried through the trust prompt.
     */
    open(
      dir?: string,
      opts?: { folder?: boolean; replaces?: string; dropped?: boolean; recent?: boolean; page?: string }
    ): Promise<{
      ok: boolean;
      message?: string;
      needsTrust?: TrustRequest;
      nearby?: NearbyProject;
      damaged?: DamagedProject;
      wordpress?: WordPressStart;
      website?: WebsiteStart;
      /** A folder dropped on the window, handed to the app or chosen with Open project… that holds projects or websites
       *  further down (#4563): they are offered to choose from, each opened again as a drop. */
      sites?: SiteDiscovery;
      /** With `recent` (Open Recent, #4146), `dir` holds no project any more: nothing was opened or said, and the screen
       *  looks for it with Find folder… (#217). */
      missing?: true;
    }>;
    /**
     * Start from a WordPress site (#3698): the author chooses a file, which comes back when Import reads it as a WordPress
     * site, for a new project to start from. Otherwise `message` says what it is; neither: the chooser was closed.
     */
    chooseWordPress(): Promise<{ ok: true; wordpress: WordPressStart } | { ok: false; message?: string }>;
    /**
     * Start from a website folder (#4562): the author chooses a folder, which comes back when Import reads it as a plain
     * static website, for a new project to start from. Otherwise `message` says what it is; neither: the chooser was closed.
     */
    chooseWebsiteFolder(): Promise<{ ok: true; website: WebsiteStart } | { ok: false; message?: string }>;
    /**
     * The picture kept of the first page of the project at `dir` (#1766), as it is on disk, to have ready while it
     * opens: shown only once the opening's snapshot names it (`keptPage`). Asking also begins the check of it.
     */
    keptPicture(dir: string): Promise<{ token: string; type: string; bytes: Uint8Array } | null>;
    /**
     * The same picture, for the newest project's card on Welcome: the site's first screen as it was last left on this
     * computer. Null when none is kept (never opened here, let go to make room, or the folder is gone). Asking begins
     * no check of it.
     */
    recentPicture(dir: string): Promise<{ token: string; type: string; bytes: Uint8Array } | null>;
    /**
     * Call off a project ZIP file being unpacked: the open then answers { ok: false } and nothing is left behind. With
     * the `id` of a download of a project's files from a cloud drive (Downloading), call off that open instead, if it
     * is still downloading: it answers { ok: false }, and what was downloaded stays on this computer.
     */
    cancelOpen(download?: number): Promise<void>;
    /**
     * The recent project whose card the pointer or keyboard focus has come to rest on, or null once none is (#1767): its
     * preview starts, for an open of it to take over. Only one is ever started, and only when its open would start it.
     */
    warm(dir: string | null): Promise<void>;
    trustAndOpen(
      dir: string,
      opts?: { replaces?: string; page?: string }
    ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }>;
    /**
     * Restore the project at `dir`, which would not open, from its saved version `version` (#3837), keeping the
     * documents it holds now aside in .siteorigin/recovery/. Nothing is opened: the caller opens it as it opens any
     * project. Refused while another app holds the project, or while it is the project open here.
     */
    repair(dir: string, version: string): Promise<RepairProjectResult>;
    /** ok is false when the author chose to keep editing a change that could not be saved. */
    close(): Promise<{ ok: boolean }>;
    /**
     * Delete the project just made from a WordPress site on Welcome, open as `opening`, whose site couldn't be read
     * (#4106): it is closed and its folder moved to the Trash, as long as this app made that folder for it and it is
     * still the one open. Not ok, with a message, when anything else is asked or the Trash refuses; no message when the
     * author kept editing.
     */
    discardWordPressStart(opening: string): Promise<{ ok: boolean; message?: string }>;
    /** Copy the open project's source to a new folder, which is trusted and listed in Recent projects; the open project stays open. */
    duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult>;
    reveal(path?: string): Promise<void>;
  };
  project: {
    snapshot(): Promise<ProjectSnapshot | null>;
    /**
     * The project whole for an editor page that has just loaded, which the changes `project:changed` brings from then
     * on are made against (shared/project-feed.ts); null when none is open. The editor reads it through its transport.
     */
    feed(): Promise<ProjectChange | null>;
    /** The editor missed a change: the main process sends it the whole project on `project:changed`; false when none is open. */
    resync(): Promise<boolean>;
    /**
     * Read the project documents from disk now, as the file watcher does after a file is saved outside the app, so
     * an edit refused because its file changed on disk can be checked against what is there.
     */
    reloadFromDisk(): Promise<{ ok: boolean; message?: string }>;
    /**
     * Finish a save that did not finish (snapshot.saveFailure `unfinished`) as reopening the project would, without
     * closing it, so saving goes on (#3840). `opening` is the snapshot's workspaceKey: any other refuses it.
     */
    retrySave(opening: string): Promise<RetrySaveResult>;
    /**
     * Ask for the folder the project open as `opening` is backed up to (#5514), and back it up there from now on, the
     * first backup at once. `canceled` when the author closed the chooser.
     */
    chooseBackupFolder(opening: string): Promise<{ ok: true } | { ok: false; message?: string; canceled?: true }>;
    /** How often the project is backed up, in hours (BACKUP_INTERVALS), and how many backups are kept. */
    setBackupSchedule(opening: string, intervalHours: number, keep: number): Promise<{ ok: true } | { ok: false; message: string }>;
    /** Stop the project's automatic backups. The backups already made stay where they are. */
    turnOffBackups(opening: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /** Back the project up now, whatever the interval; resolves once the backup is in its folder, or failed. */
    backUpNow(opening: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /**
     * `opening` is the snapshot's workspaceKey of the project the change was made in: any other refuses it. `steps` saves
     * each operation as a History step of its own, in one save, with one key per operation that joins its step to the
     * one before as `coalesceKey` does (#2222). `viewAs` (#5206): made while the author views the editor as that role,
     * so it is held to the role's rules as well as the project's own (refused with SCOPE_MISMATCH): Content mode's, or a
     * live session copy editor's, checked as a guest's edit is. It only ever refuses more, and changes no setting.
     * `preview` names that preview: its History steps carry it (HistoryInfo entries' `preview`), and join no others.
     */
    apply(
      batch: EditBatch,
      opts?: { label?: string; coalesceKey?: string; steps?: string[]; opening?: string; viewAs?: ViewAsRole; preview?: string }
    ): Promise<ApplyResult>;
    /**
     * Whether the project open as `opening`, still at `revision`, would switch to installed theme `themeId` in place
     * (#4992): checked as the switch itself would be saved, saving nothing. Refused as the switch would be (CONFLICT or
     * VALIDATION_FAILED: the site can't move to that theme), or for the moment only (STALE_REVISION, BUSY, CANCELLED).
     */
    checkThemeSwitch(themeId: string, opening: string, revision: number): Promise<ApplyResult>;
    /** Wait for a generated page to be served by the current preview before opening it. Null while the preview starts. */
    previewRouteReady(route: string, revision: number): Promise<boolean | null>;
    /**
     * Compile the modules of the page at `route` in the running preview, ahead of it being opened (a page pointed at in
     * Pages): nothing of the page runs. Nothing happens while no preview is ready.
     */
    warmPreviewRoute(route: string): Promise<void>;
    /** The canvas's frame shows `frame`, settled, in `opening`: pictured for the project's next opening (#1766). */
    keepPage(opening: string, frame: KeptFrame): Promise<void>;
    /** The page `frame` shows (as it is pictured) has `place` as its remembered element now, as the next opening selects it again (#1766). */
    keepPlace(opening: string, frame: KeptFrame, place: KeptPlace): Promise<void>;
    /**
     * The new project's first page as its starter made it (`starterPage`), pictured as the canvas's `frame` shows it in
     * `opening` (#3832): null when it cannot be, or no longer stands in.
     */
    starterPicture(opening: string, frame: KeptFrame): Promise<{ info: KeptPageInfo; type: string; bytes: Uint8Array } | null>;
    /**
     * Save a held edit while AI request `runId` waits for the author's answer, without stopping it (#1281). `base` is what
     * each field the edit writes held when the author made it: the edit lands only while every one still holds that, in
     * the project and where the request started, so stopping it later keeps the edit. Refused otherwise (CONFLICT, its
     * `details.held` saying why), and BUSY once the request no longer waits. `opening` as for apply.
     */
    saveWhileAsking(batch: EditBatch, opts: { runId: string; base: unknown[]; label?: string; opening?: string }): Promise<ApplyResult>;
    /**
     * Copy page content as it is now, for a later `node.paste` with the returned clipboard ID: one node, or several
     * siblings together. `opening` is the snapshot's workspaceKey of the project it was pressed in: the copy is kept
     * there only, and refused once another project (or another opening of it) is open.
     */
    copy(
      pageId: string,
      nodeId: string | string[],
      expectedRevision: number,
      opening: string
    ): Promise<{ ok: boolean; clipboardId?: string; message?: string }>;
    /**
     * Copy the component `definitionId` itself (its design, not one placement's content) onto the app's clipboard, in
     * place of whatever was copied before (#3467). `opening` as for copy. Refused, leaving the clipboard as it was, once
     * that project is no longer open or the component is not in it.
     */
    copyComponent(definitionId: string, opening: string): Promise<{ ok: true; copy: ComponentCopy } | { ok: false; message: string }>;
    /**
     * Paste the copied component `copyId` into the project open as `opening`, another than the one it was copied in
     * (#3475), still at `revision`: what was captured when it was copied is imported as a package is, reusing a component
     * this project has that matches it, and placed at `place` as its role says, as one change that one Undo takes back.
     * Code it would bring asks first, as an import does. `gone` when the app holds another copy now. `again` is where it
     * goes instead when it lands as the component `again.definitionId` this project has: beside a selected placement of it.
     */
    pasteComponent(
      copyId: string,
      place: SavedInsertPlace,
      opening: string,
      revision: number,
      again?: { definitionId: string; place: SavedInsertPlace }
    ): Promise<SavedInsertResult>;
    /**
     * Undo the latest History step. A live-session guest's step is taken back only with `confirmed`: the opening it
     * was confirmed in, and that step's id and revision as History showed it (#2192). Without it, or once History has
     * moved past it, a guest's step is refused with STALE_REVISION, changing nothing. `expected`: History as the
     * editor showed it for a press that waited behind another (#4058); refused with STALE_REVISION, changing nothing,
     * once the project is not as it was shown. Undefined when no project is open.
     */
    undo(
      confirmed?: { workspaceKey: string; entryId: string; revision: number },
      expected?: HistoryExpectation
    ): Promise<ApplyResult | undefined>;
    /**
     * Undo one history entry (`ApplyResult.entryId`) of the opening `workspaceKey`, for an Undo offered beside that
     * change. The newest entry is undone like Undo; an older one is reversed on its own as a new change when later
     * edits allow it, and refused with CONFLICT otherwise.
     */
    undoEntry(entryId: string, workspaceKey: string): Promise<ApplyResult>;
    /**
     * What an AI turn's History step changed and what came after it (issue 164): of its changes `items` only, by their
     * keys (#4549), or of every one not undone yet. It never writes.
     */
    reviewAiTurn(
      entryId: string,
      workspaceKey: string,
      items?: string[]
    ): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }>;
    /** The pictures of the components AI turn `entryId` (a History step) changed, before and after it (#3466). It starts none. */
    aiTurnCaptures(entryId: string, workspaceKey: string): Promise<AiTurnCaptures>;
    /**
     * Take an AI turn back on its own, keeping every later change, as reviewed at `expected.revision` (issue 164): only
     * its changes `items`, by their keys (#4549), keeping its others, or every one not undone yet.
     */
    revertAiTurn(
      entryId: string,
      expected: { revision: number; history: string },
      workspaceKey: string,
      items?: string[]
    ): Promise<ApplyResult>;
    /** AI turn `entryId`'s changes, one row each, with what changed in each (#4549). It never writes. */
    aiTurnChanges(entryId: string, workspaceKey: string): Promise<AiTurnChanges>;
    /**
     * Record that the author keeps AI turn `entryId`'s changes `items` (#4549), when asked to review them, or with null
     * every one of them not undone, in one write: on the turn's History step, with no change to the project and nothing
     * to undo. `history` is History as the card showed it (as revertAiTurn's): refused once it has moved since, so
     * nothing the card showed as undone is kept.
     */
    keepAiTurnChanges(
      entryId: string,
      items: string[] | null,
      workspaceKey: string,
      history?: string
    ): Promise<{ ok: boolean; message?: string }>;
    /** Redo the next History step. `expected` as for undo. Undefined when no project is open. */
    redo(expected?: HistoryExpectation): Promise<ApplyResult | undefined>;
    /**
     * Step History of the opening `workspaceKey` to an entry chosen in it, in one change: `undo` undoes that entry and
     * every applied one after it, `redo` redoes every undone entry up to and including it. Refused with CONFLICT when
     * the entry has gone or History already stands past it that way, and with STALE_REVISION once History is not as
     * it was shown (`expected`): the project has moved on from its revision, or the step no longer takes `count` changes.
     */
    stepHistory(
      entryId: string,
      direction: 'undo' | 'redo',
      expected: { revision?: number; count?: number },
      workspaceKey: string
    ): Promise<ApplyResult>;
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
    insertSavedComponent(
      id: string,
      digest: string,
      place: SavedInsertPlace,
      opening: string,
      revision: number
    ): Promise<SavedInsertResult>;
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
     */
    themeFontFace(family: string, opening: string): Promise<{ bytes: Uint8Array; weight: string } | null>;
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
    /** Test an external source's settings against what it has now (#678): nothing is written and no picture fetched. */
    testSource(draft: SourceSettingsDraft, opening: string): Promise<SourceSampleResult>;
    /**
     * Save an external source's settings, once a Test of them passes now, over `base` (sourceFingerprint of the settings
     * the dialog was opened on; null for a new source) and nothing later.
     */
    /** A failure from the Test it runs first carries that Test's `raw` and `reply`, as testSource's does. */
    saveSource(
      draft: SourceSettingsDraft,
      opening: string,
      base: string | null
    ): Promise<
      | { ok: true; revision: number; /** Saved, but not all it asked for (editing its drafts, #4651): why, to say. */ warning?: string }
      | { ok: false; message: string; raw?: unknown[]; reply?: SourceReply; table?: SourceTable; feeds?: FeedChoice }
    >;
    /** Sync external source `sourceId` into its collection now. */
    syncSource(sourceId: string, opening: string): Promise<SourceSyncResult>;
    /**
     * Read or change the documents of Sanity source `sourceId`, whose drafts are edited here (#4651): list them, read one,
     * save its draft, publish, discard its draft, unpublish, or read its history. Changes are made in Sanity, guarded by
     * the revisions `base` names; Publish and Unpublish then sync its collection.
     */
    sanityDraft(sourceId: string, request: SanityDraftRequest, opening: string): Promise<SanityDraftResult>;
    /** The names of the secrets the open project's sources can sign in with, never their values. */
    sourceSecretNames(opening: string): Promise<string[]>;
    /**
     * Keep `value` as the open project's source secret `name`, outside the project, or forget it (null). For a secret
     * linked to an endpoint variable, a new value is the variable's, in .env, which needs Developer mode (#3045).
     */
    setSourceSecret(name: string, value: string | null, opening: string): Promise<{ ok: boolean; message?: string }>;
    /**
     * The open project's source secrets linked to an endpoint variable (#3045), each with why it cannot sign in now if it
     * cannot, and the variables .env gives a value that a secret can be linked to (null without Developer mode, or in a
     * project that cannot be changed). Never a value.
     */
    sourceSecretLinks(
      opening: string
    ): Promise<{ links: Array<{ name: string; env: string; problem: string | null }>; variables: string[] | null }>;
    /**
     * Link the open project's source secret `name` to endpoint variable `env`, whose value in .env it then signs in with,
     * or (null) give it a copy of that value as its own again.
     */
    linkSourceSecret(name: string, env: string | null, opening: string): Promise<{ ok: boolean; message?: string }>;
    /** What a web-sized copy of a large library image would be (see WebCopyPlan). */
    webCopyPlan(assetId: string): Promise<WebCopyPlan>;
    /**
     * Add a web-sized copy of a large library image to Assets, and with `replace` show it in every place the image
     * is used, in one change that can be undone. The original stays in Assets. `opening` is the snapshot's
     * workspaceKey the author asked in; any other refuses it.
     */
    makeWebCopy(
      assetId: string,
      opts: { replace: boolean; opening: string }
    ): Promise<{ ok: boolean; assetId?: string; entryId?: string; revision?: number; message?: string }>;
    /**
     * Crop and turn a library image (#1932), made from the picture it was added as, or with `edit` null show it as it
     * was: one step that can be undone. `expected` is the image as the editor showed it when the crop was chosen (its
     * hash, edit and source's hash): one changed since is left as it is. ok without an entry: it already was that picture.
     */
    editImage(
      assetId: string,
      opts: { edit: ImageEdit | null; expected: { hash: string; edit: ImageEdit | null; source: string }; opening: string }
    ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string }>;
    /**
     * Convert a library image in place to AVIF or WebP (#4635): one step that can be undone, every use, name and
     * description kept. `expected` is the image as the editor showed it when the format was chosen (its file and hash):
     * one changed since is left as it is. ok without an entry: it already was that format. `before` and `after` are the
     * file's bytes either side of the conversion.
     */
    convertImage(
      assetId: string,
      opts: { target: ConvertMime; expected: { file: string; hash: string }; opening: string }
    ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string; before?: number; after?: number }>;
    /**
     * Put back the original of a cropped or turned image that has left the project folder, from a file the author
     * locates: only its very bytes, and only while the image's original is still `expected` (its file and hash).
     */
    locateEditSource(assetId: string, expected: { file: string; hash: string }): Promise<{ ok: boolean; message?: string }>;
    /** What private metadata an image asset's original carries, which website exports leave out. Null when it cannot be read. */
    photoMetadata(assetId: string): Promise<{ location: boolean; device: boolean } | null>;
    /**
     * Find the file of a library image whose original is missing (a dialog, unless `path` is given). A different
     * picture is one step (`entryId`, `revision`), with the uses whose alt text it carried over to check (`altReview`)
     * and the new picture's `hash`.
     */
    locateAsset(
      assetId: string,
      path?: string
    ): Promise<{ ok: boolean; message?: string; entryId?: string; revision?: number; altReview?: AltReview[]; hash?: string }>;
    /** Make again the smaller copies a library image is missing. */
    regenerateAssetCopies(assetId: string): Promise<{ ok: boolean; message?: string }>;
    /** The project's own API endpoints (src/routes/**\/+server.js or .ts), by route; Developer mode only (#1481). */
    listEndpoints(opening: string): Promise<{ ok: true; endpoints: EndpointFile[] } | { ok: false; message: string }>;
    /** One endpoint's text, with the hash saving it names. */
    readEndpoint(file: string, opening: string): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }>;
    /** Save an endpoint's text while it still holds what was read (`hash`); a change made meanwhile is a conflict. */
    saveEndpoint(file: string, text: string, hash: string, opening: string): Promise<EndpointWrite>;
    /** Make a new endpoint at an address under /api/, with a starter GET and POST. */
    createEndpoint(route: string, language: EndpointLanguage, opening: string): Promise<EndpointWrite>;
    /** Delete an endpoint while it still holds what was read (`hash`), with the folders it leaves empty under src/routes. */
    deleteEndpoint(file: string, hash: string, opening: string): Promise<EndpointDelete>;
    /**
     * The routes of the project's own endpoints a static website's build would stop at (not always prerendered); with
     * Developer mode off too (#2141). `hook`: the project's own server hook, when it has one (#2798).
     */
    staticExportEndpoints(
      opening: string
    ): Promise<{ ok: true; routes: string[]; complete: boolean; hook?: string } | { ok: false; message: string }>;
    /**
     * The public variables the project declares, and whether .env on this computer gives each a value, for a static
     * website's publish, which has them built in from there (#3041); with Developer mode off too. Never a value.
     */
    publicEnv(opening: string): Promise<PublicEnvResult>;
    /** Send one test request to the project's preview server, calling off any still under way; `id` names it to stop. */
    sendEndpointRequest(req: EndpointRequest, opening: string, id?: string): Promise<EndpointResponse>;
    /** Call off the test request under way: only the one sent with `id`, when given (#3056). */
    stopEndpointRequest(id?: string): Promise<void>;
    /**
     * A page of the open project's own Shopify store's products or collections, for the Inspector's picker (#3220):
     * the connection is the project's, never the caller's. `id` names it to stop.
     */
    shopifyCatalogue(req: ShopifyCatalogueRequest, opening: string, id?: string): Promise<ShopifyCatalogueResult>;
    /** Call off the store's listing asked for with `id`. */
    stopShopifyCatalogue(id: string): Promise<void>;
    /** Count the store's products and collections a static website's build would make pages of (#3605); `id` names it to stop with stopShopifyCatalogue. */
    shopifyCatalogueCount(opening: string, id?: string): Promise<ShopifyCatalogueCount>;
    /** The endpoints' environment variables: their names and whether each has a local value in .env, never a value. */
    endpointEnvironment(opening: string): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
    /** Declare a variable or take it away, and set or remove its local value; the preview starts again after a change. */
    changeEndpointVariable(
      change: EndpointVariableChange,
      opening: string
    ): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
    /** Start the preview again so endpoints read .env as it is now, after it was changed outside the app. */
    reloadEndpointEnvironment(opening: string): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
    /** Site settings > Shopify (#3218): the endpoints on disk (a site with a server, Developer mode) and whether a demo website is allowed. */
    shopifyStatus(opening: string): Promise<{ ok: true; status: ShopifyStatus } | { ok: false; message: string }>;
    /** Test a store the author is setting up (`draft`), or the site's own connection (no draft), with its endpoints' private token. */
    shopifyTest(request: { draft?: ShopifyDraft }, opening: string): Promise<ShopifyTestOutcome>;
    /** End the test under way. */
    shopifyCancel(): Promise<void>;
    /** The project's external media hosts (#4643): R2, Bunny and S3 buckets, never with a secret. */
    mediaHosts(opening: string): Promise<MediaHostList>;
    /** The buckets (R2) or zones (Bunny) a token reaches, each by a candidate ID to connect with: the token is not kept. */
    mediaHostDiscover(request: MediaHostDiscoverRequest, opening: string): Promise<MediaHostDiscovered>;
    /** Call off the media host calls of `kind` under way, or all of them. */
    mediaHostCancel(kind?: 'discover' | 'save' | 'transfer'): Promise<void>;
    /** Connect the project to a bucket or zone, once it has listed its top with the credentials. The keys never come back. */
    mediaHostSave(request: { draft: MediaHostDraft }, opening: string): Promise<MediaHostSaved>;
    /** Disconnect a media host: nothing at the host changes. */
    mediaHostRemove(request: { id: string }, opening: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /** The folders and files in a folder of a media host ("" for the top), and whether the list was cut short. */
    mediaHostList(request: { id: string; folder: string }, opening: string): Promise<MediaHostListing>;
    /** Make a folder named `name` in `folder`. */
    mediaHostCreateFolder(request: { id: string; folder: string; name: string }, opening: string): Promise<MediaHostChange>;
    /** Upload files (at most 100) into `folder`: the ones dropped (`files`), or those chosen in a chooser without them. */
    mediaHostUpload(request: { id: string; folder: string; files?: File[] }, opening: string): Promise<MediaHostUploaded>;
    /** Replace the file at `key` with one of the same type: the one dropped (`file`), or one chosen without it. */
    mediaHostReplace(request: { id: string; key: string; file?: File }, opening: string): Promise<MediaHostChange>;
    /** Rename the file at `key` to `name`, in its folder. */
    mediaHostRename(request: { id: string; key: string; name: string }, opening: string): Promise<MediaHostChange>;
    /** Remove the file at `key`. */
    mediaHostDelete(request: { id: string; key: string }, opening: string): Promise<MediaHostChange>;
    /** Preview the file at `key` (#4644): a loopback address that streams it from its host until `mediaHostPreviewEnd`. */
    mediaHostPreview(request: { id: string; key: string }, opening: string): Promise<MediaHostPreview>;
    /** End a preview: its address stops working. */
    mediaHostPreviewEnd(ticket: string): Promise<void>;
    /**
     * The Contributors dialog's view of the project (#4344): whether it has contributor links, and each link it issued.
     * `refresh` asks the relay how each link stands (claimed, expired).
     */
    editorialContributors(opening: string, refresh?: boolean): Promise<ContributorsResult<ContributorsView>>;
    /** What a new link can give its writer: the collections, entries and pages the project offers, and its authors. */
    editorialTargets(opening: string): Promise<ContributorsResult<ContributorTargets>>;
    /** Turn on contributor links: a mailbox made for the project at the app's relay. */
    editorialEnable(opening: string): Promise<ContributorsResult<null>>;
    /** Receive the project's contributions in the folder it was moved to. */
    editorialRebind(opening: string): Promise<ContributorsResult<null>>;
    /** Make a link (InviteDraft): the grant it is issued under. Copy it with editorialCopyLink. */
    editorialIssue(opening: string, draft: InviteDraft): Promise<ContributorsResult<GrantRef>>;
    /** A fresh link for the same writer and assignments; the one it replaces stops working. */
    editorialReissue(opening: string, ref: GrantRef): Promise<ContributorsResult<GrantRef>>;
    /** Review before applying, Auto-accept, and Auto-deploy to the project's publishing host. */
    editorialSetTrust(opening: string, ref: GrantRef, trust: TrustInput): Promise<ContributorsResult<null>>;
    /** Revoke a link at once: nothing more is taken from it. */
    editorialRevoke(opening: string, ref: GrantRef): Promise<ContributorsResult<null>>;
    /** Put a link on the clipboard, while it can still be claimed. The editor never sees it. */
    editorialCopyLink(opening: string, ref: GrantRef): Promise<ContributorsResult<null>>;
    /** The Review Inbox (#4345): every thread of contributors' work the project kept, and how many wait for the owner. */
    editorialReviewList(opening: string): Promise<ContributorsResult<ReviewInbox>>;
    /** One round of a thread compared with the project, with what the owner may decide of it. */
    editorialReviewDetail(opening: string, ref: ReviewRef): Promise<ContributorsResult<ReviewDetail>>;
    /** An attached photo of a round, as it was sanitized and kept. */
    editorialReviewMedia(opening: string, ref: ReviewRef, attachmentId: string): Promise<ContributorsResult<ReviewMedia>>;
    /** Accept as a draft, approve, reject or ask for changes: landed in the project, and told to the writer. */
    editorialReviewDecide(opening: string, input: ReviewDecisionInput): Promise<ContributorsResult<ReviewDecisionResult>>;
    /** Connect the site to the store `draft` names once a test of it passes; another store gets a new connection ID. */
    shopifySave(request: { draft: ShopifyDraft }, opening: string): Promise<ShopifySaved>;
    /** Disconnect the site from its store, with the endpoints installed for it while they are unchanged. */
    shopifyDisconnect(request: { connectionId: string; endpoints: boolean }, opening: string): Promise<ShopifyChange>;
    /** Install /api/shopify/products, /product and /cart (a site with a server, Developer mode), with the private token tested first. */
    shopifyInstallEndpoints(request: { connectionId: string; privateToken?: string }, opening: string): Promise<ShopifyEndpointsChange>;
    /** Replace the endpoints' private token in .env once a test with it passes; null removes it. Never read back. */
    shopifySetPrivateToken(
      request: { connectionId: string; privateToken: string | null },
      opening: string
    ): Promise<ShopifyEndpointsChange>;
    /** Allow a demo store's website, labelled a demo, to be exported, published and pushed in this opening of the project. */
    shopifyAllowDemo(allow: boolean, opening: string): Promise<{ ok: true; demoAllowed: boolean } | { ok: false; message: string }>;
    /** Choose again, by its exact ID in the connected store, a product or collection a component named from another store. */
    shopifyRemap(
      request: { connectionId: string; place: ValuePlace; from: ShopifyBinding; id: string },
      opening: string
    ): Promise<ShopifyChange>;
    /**
     * What the Endpoints editor marks in an endpoint's text as it is typed (#3050): the syntax error that stops it
     * parsing, or the variables its static imports from $app/env/private read that `declared` leaves out (null: the
     * project's declarations are not the panel's, so none is checked). Line from 1, column from 0.
     */
    checkEndpoint(
      text: string,
      language: EndpointLanguage,
      declared: string[] | null
    ): Promise<{ diagnostics: Array<{ message: string; line: number; column: number; severity: 'error' }> }>;
    /** What the project of the opening `workspaceKey` takes on disk; null once another opening is current. */
    storage(workspaceKey: string): Promise<StorageInfo | null>;
    /** Carry out the reclaim `planKey` (from `storage`) in the opening `workspaceKey`, dropping the undo steps it named. */
    reclaimStorage(planKey: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; freed?: number }>;
    /**
     * Save the site as it is now as a named version, kept until it is deleted (opening `workspaceKey`). `missing`: files
     * its documents name that are not in the folder. `designSeen`: the snapshot's designPuts as Save was pressed (#5438),
     * so nothing is saved if another design was put on the site since.
     */
    saveVersion(
      name: string,
      workspaceKey: string,
      designSeen?: number
    ): Promise<{ ok: boolean; message?: string; id?: string; missing?: string[] }>;
    /** What restoring saved version `id` would change now. */
    reviewVersion(id: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }>;
    /**
     * One file of saved version `id`'s review (VersionReviewItem.path) as the site has it now and as the version holds it,
     * for its line-by-line diff (#4620). Changes nothing.
     */
    versionDiff(id: string, path: string, workspaceKey: string): Promise<VersionDiff>;
    /** Drop the versionDiff reads of the opening `workspaceKey` not yet under way: their review is no longer shown. */
    cancelVersionDiffs(workspaceKey: string): Promise<void>;
    /**
     * Prepare a page of saved version `id` to be looked at as it was saved (#4062), on the preview server running now:
     * `pageId` null for its Home, else its first page. Changes nothing in the project. Release it with
     * releaseComponentPreview once it is no longer shown.
     */
    prepareSavedVersionPage(id: string, pageId: string | null, workspaceKey: string): Promise<SavedVersionPage>;
    /**
     * A live page preview of a conversation branch's design (#5172), from its design state alone, for the preview server
     * running now, in the opening `workspaceKey` only: nothing of the project is changed, and no saved version is made.
     * Several can be shown at once, each with its own stylesheets. Release each with releaseBranchPagePreview once it is no
     * longer shown.
     */
    prepareBranchPagePreview(request: BranchPagePreviewRequest, workspaceKey: string): Promise<BranchPagePreview>;
    /** Remove a branch preview's files (#5172): its handle is no use after. */
    releaseBranchPagePreview(handle: string, workspaceKey: string): Promise<void>;
    /**
     * What applying conversation `conversationId`'s design to the site on the canvas would change (#5177), while
     * conversation `into` is open in the chat, in the opening `workspaceKey` only: the site now compared with the
     * branch's head, stamped for adoptVariation. Nothing is changed.
     */
    reviewVariation(conversationId: string, into: string, workspaceKey: string): Promise<VariationReview>;
    /**
     * Whether what was picked of the variation a review stamped (#5177) can be applied now, and what would come with it:
     * the answer adoptVariation would give, with nothing changed. Asked as the author ticks.
     */
    checkVariation(
      stamp: VariationStamp,
      selection: VariationSelection,
      title: string,
      workspaceKey: string
    ): Promise<AdoptVariationResult>;
    /**
     * Apply the whole design of the variation a review stamped (#5177), or what was picked of it (`title` names it in
     * History), to the site on the canvas as one Undo step of the open conversation's branch, with whatever the picked
     * items need. The branch it came from keeps its head. Anything moved on since the review is `stale`.
     */
    adoptVariation(
      stamp: VariationStamp,
      selection: VariationSelection,
      title: string,
      workspaceKey: string
    ): Promise<AdoptVariationResult>;
    /**
     * Restore saved version `id` as reviewed at `revision`, putting back the files the review listed: one Undo step for
     * the documents, after saving the work it replaces as a version. Anything else changed since is `stale`.
     */
    restoreVersion(id: string, revision: number, reviewed: RestoreReviewed, workspaceKey: string): Promise<RestoreVersionResult>;
    /**
     * Put back one page, collection entry or media file of saved version `id` as reviewed at `revision` (#4619), leaving
     * the rest of the site as it is: a page or entry as one Undo step, a media file after saving the one it replaces as
     * a version. One changed since the review is `stale`.
     */
    restoreVersionItem(id: string, revision: number, target: VersionItemTarget, workspaceKey: string): Promise<RestoreVersionItemResult>;
    /** Give saved version `id` a new name; what it holds and when it was saved stay. */
    renameVersion(id: string, name: string, workspaceKey: string): Promise<{ ok: boolean; message?: string }>;
    /** Pin saved version `id`, which protects it from being deleted, or unpin it (#2405). */
    pinVersion(id: string, pinned: boolean, workspaceKey: string): Promise<{ ok: boolean; message?: string }>;
    /** Delete saved version `id`, freeing what only it held. A pinned one is refused. */
    deleteVersion(id: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; freed?: number }>;
    /** `notes`: its author asked for the brief or to-do list to go too. With `publishedOnly`, only what the website publishes (#2140). */
    exportSource(
      format?: ExportFormat,
      notes?: ExportNotesConsent,
      options?: { publishedOnly?: boolean; designSeen?: number }
    ): Promise<ExportResult>;
    /**
     * Build the website. `published` is the IDs of the pages the author was shown as published: an export whose
     * snapshot would publish other pages stops instead, so a page shown as a draft is never published unseen. With `id`,
     * its stages are sent as `export:progress` events carrying it, and stopExport(id) calls it off (#1891).
     */
    exportStatic(format?: ExportFormat, published?: string[], id?: string, options?: StaticExportOptions): Promise<ExportResult>;
    /**
     * Call off the website export asked for with `id` (#1891), unless its files are already being put in place: it then
     * ends `cancelled`, having delivered and recorded nothing. Any other export, or one already saving, goes on.
     */
    stopExport(id: string): Promise<void>;
    /** Open a delivered website folder's unchecked pages in a browser again, from its preview (RecentExport.browserCheck). */
    recheckExportPages(id: string): Promise<RecheckExportResult>;
    /**
     * Every hosting provider (#2492): whether the app can publish to it yet, whether a token is saved for it, and what it
     * can take, by kind of target (a static site, a full site, its variables: #2522). Never a token.
     */
    hostingStatus(): Promise<HostingStatusResult>;
    /**
     * Check `token` with `provider` and keep it in the user's own credential file once it is accepted, as another account's
     * connection beside any already there (#2653), or in place of the connection `replace` names, for the same account.
     * Never sent back.
     */
    hostingConnect(provider: HostingProviderId, token: string, replace?: string): Promise<HostingConnectResult>;
    /** Forget the connection `connectionId` names at `provider` (left out: its latest); its other accounts stay. Projects keep the sites they publish to. */
    hostingDisconnect(provider: HostingProviderId, connectionId?: string): Promise<HostingConnectResult>;
    /** The recent projects that publish with the connection `connectionId` names at `provider` (#3080), by name: what Disconnect names before it forgets it. */
    hostingConnectionUsers(provider: HostingProviderId, connectionId: string): Promise<string[]>;
    /**
     * Sign in to `provider` through the system browser (#2632), and keep the sign-in once the host's account is listed,
     * as hostingConnect keeps a token. One sign-in at a time; it ends when the browser comes back, it is called off
     * (hostingSignInCancel), or no answer came in a few minutes. `request` (#2637): what the sign-in is for (features,
     * never the host's scopes), and an existing sign-in's connection to allow more on, which the new one replaces.
     */
    hostingSignIn(provider: HostingProviderId, request?: HostingSignInRequest): Promise<HostingSignInResult>;
    /** Call off the sign-in through the browser under way: `too-late` once it is being kept, `not-found` when there is none. */
    hostingSignInCancel(): Promise<HostingCancelResult>;
    /** The accounts the connection `connectionId` (left out: the latest) reaches at `provider`, every one of them, and their sites of every kind. */
    hostingListSites(provider: HostingProviderId, connectionId?: string): Promise<HostingSitesResult>;
    /**
     * Make a target of `kind` named `name` (one the provider chooses when none is given) in account `accountId` at
     * `provider`; `kind` need not be named at a provider with one kind of target alone. No project's target until one
     * chooses it.
     */
    hostingCreateSite(
      provider: HostingProviderId,
      accountId: string,
      name?: string,
      kind?: HostingTargetKind,
      connectionId?: string
    ): Promise<HostingSiteResult>;
    /**
     * The open project's deployment target for publishing the way `mode` says (left out: Site settings › Deployment's),
     * and its last receipt, or null when it has none for that way here. A static site's and a full site's are kept apart.
     */
    hostingBinding(mode?: HostingPublishMode): Promise<HostingBindingResult>;
    /**
     * Choose the site the open project publishes to the way the target names (a static or a full site), leaving the
     * other way's target as it is; or none for either way (null).
     */
    hostingSetBinding(target: HostingTarget | null, options?: HostingSetBindingOptions): Promise<HostingBindingResult>;
    /**
     * The provider link files in the open project's folder (#4561): `.vercel/project.json`, `.netlify/state.json` and
     * `wrangler.toml`/`.json`/`.jsonc`, each checked against the connected accounts' sites, for publishing the way `mode`
     * says. None while that way has a target: a saved one always comes first. With `provider`, only that host's files, so
     * each host's answer is shown as it comes, never held up by another's.
     */
    hostingDetectLinks(mode: HostingPublishMode, provider?: CloudHostingProviderId): Promise<HostingDetectLinksResult>;
    /**
     * The address visitors reach the open project's target at, read from the host without publishing (#2640): null when
     * the host has none for it yet. With `bindingId`, only of that target.
     */
    hostingProductionUrl(bindingId?: string): Promise<HostingProductionUrlResult>;
    /** Who the live address of the open project's target `bindingId`, for the way `mode` publishes, is open to (#2815). */
    hostingVisitorAccess(mode: HostingPublishMode, bindingId: string): Promise<HostingVisitorAccessResult>;
    /**
     * Choose a folder on the author's own web server for the open project's static site (#2659), with the password or
     * private key to sign in with: kept by the main process for that target alone, and never sent back. Test and
     * connect (#3161): it signs in, and checks the folder is there and takes a file, before anything is saved.
     */
    hostingSetWebServer(request: WebServerBindingRequest): Promise<WebServerBindingResult>;
    /**
     * The folders in a folder on the author's own web server (#2660), the account's home when none is named, to choose
     * where the website goes: signed in with the password or key given, or the one kept for the open project's target
     * on that account. A server new to Builder answers `untrusted-server` with its identity; browsing again with that
     * fingerprint accepts it, and saving the target (hostingSetWebServer's `trustedFingerprint`) keeps it.
     */
    hostingBrowseWebServer(request: WebServerBrowseRequest): Promise<WebServerBrowseResult>;
    /**
     * Accept the identity the web server showed when the open project last published to its target (`bindingId`): its
     * SSH host key, or a certificate that does not verify, by the fingerprint the publish said (#2659).
     */
    hostingTrustServer(bindingId: string, fingerprint: string): Promise<HostingBindingResult>;
    /**
     * The author's word that the Node.js app of the open project's full site target on a web server (`bindingId`) is set
     * up in cPanel's Setup Node.js App (#3343), with the values shown for `setup` (webServerAppSetupKey of the target as
     * shown): the next publish goes ahead. A target changed since it was shown answers `not-bound`.
     */
    hostingConfirmWebServerApp(bindingId: string, setup: string): Promise<HostingBindingResult>;
    /**
     * Where the open project published to from the folder it was in before (#2654): moved, renamed or copied outside
     * the app. Null when there is nothing to offer. Nothing is used until the author confirms it (publishingAdopt).
     */
    publishingFormer(): Promise<FormerPublishingResult>;
    /** Keep publishing to the former targets the author was shown, for the project in this folder (#2654). */
    publishingAdopt(request: AdoptPublishingRequest): Promise<AdoptPublishingResult>;
    /**
     * Publish the open project's website straight to the target the author confirmed (`bindingId`), the way they chose
     * (`mode`: a static site, or a full site with its server code, #2522): built and checked as exportStatic builds it,
     * uploaded, and recorded once the provider confirms it. With `id`, its stages are sent as `hosting:progress` events
     * carrying it, and hostingCancel(id) calls it off. `published` is as exportStatic's.
     */
    hostingPublish(request: HostingPublishRequest | HostingDestinationPublishRequest): Promise<HostingPublishOutcome>;
    /** Call off the publish asked for with `id`, unless the provider already confirmed it. */
    hostingCancel(id: string): Promise<HostingCancelResult>;
    /**
     * Discard the static site target's preview (#3882), the one with `deployId`: removed at the host, then no longer kept.
     * One replaced or discarded already is not asked about: the target is said as it is. The live site never changes.
     */
    hostingDiscardPreview(request: HostingDiscardPreviewRequest): Promise<HostingDiscardPreviewResult>;
    /** The open project's named destinations (#4559), as kept: places other than Production it publishes to. */
    hostingDestinations(): Promise<HostingDestinationsResult>;
    /**
     * Add, rename or remove one of the open project's named destinations (#4559). One that would publish where
     * Production, or another destination, publishes is refused (`conflict`). Removing one removes nothing at the host.
     * Publishing to one is hostingPublish with `intent: { kind: 'destination', destinationId }`.
     */
    hostingChangeDestination(change: HostingDestinationChange): Promise<HostingDestinationsResult>;
    /**
     * Restart the Node.js app the site with a server was last published to on a web server, and check it again (#3340):
     * for a receipt whose app didn't answer as the release that publish put there. Nothing is built or sent. Answered as
     * a publish is, its receipt kept with what the check found; its stages and calling it off are a publish's, by `id`.
     */
    hostingRestartApp(request: HostingRestartAppRequest): Promise<HostingPublishResult>;
    /**
     * What the project's target serves now (#2656), as its host says: after an upload whose outcome was unknown, that
     * publish is recorded as the target's receipt when the host serves it, so publishing again never repeats it blindly.
     */
    hostingCheckLive(bindingId: string): Promise<HostingCheckLiveResult>;
    /**
     * The project's target's recent deployments that a rollback can put back live (#3880), newest first, and what it
     * serves now, as its host says: for a target whose host keeps them (its capabilities' `rollback`).
     */
    hostingDeployments(bindingId: string): Promise<HostingDeploymentsResult>;
    /**
     * Put one of the target's earlier deployments back live (#3880), in place of publishing: nothing is built or sent.
     * Only while the target serves what its history said as it was chosen. Answered as a publish is, its receipt the
     * rollback's and its home page checked; its stages and calling it off are a publish's, by `id`.
     */
    hostingRollback(request: HostingRollbackRequest): Promise<HostingPublishResult>;
    /**
     * The variables the open project's endpoints read, and whether each is set on its full site's target (`bindingId`)
     * and in its .env (#2522). Never a value.
     */
    hostingEnv(bindingId: string): Promise<HostingEnvResult>;
    /** Set or replace one variable on the full site's target, to a value entered or the one in .env. Never sent back. */
    hostingSetEnv(request: HostingSetEnvRequest): Promise<HostingSetEnvResult>;
    /** Remove one variable from the full site's target, once the author confirmed it (#3202). */
    hostingRemoveEnv(request: HostingRemoveEnvRequest): Promise<HostingRemoveEnvResult>;
    /** The scripts the open project's package.json declares, for a target's publish scripts (#4560). Developer mode only. */
    hostingPublishScripts(): Promise<HostingPublishScriptsResult>;
    /** Keep the package.json scripts a publish to the target runs before and after it is sent (#4560). Developer mode only. */
    hostingSetPublishHooks(request: HostingSetPublishHooksRequest): Promise<HostingSetPublishHooksResult>;
    /** The author's own domains on the target (`bindingId`) for the way the website goes out now, as its host has them (#2645). */
    hostingDomains(bindingId: string): Promise<HostingDomainsResult>;
    /**
     * Attach a domain to the target, or report it again when it has it: the records the author adds come back, and with
     * `www`, what became of sending its www there (#3328). Records in its way at the host (#3327) are offered
     * (`dns-conflict`), and replaced once the request carries its `confirm`.
     */
    hostingAddDomain(request: HostingAddDomainRequest): Promise<HostingDomainResult>;
    /** One domain on the target, as the host has it now. */
    hostingCheckDomain(request: HostingDomainRequest): Promise<HostingDomainResult>;
    /** What removing a domain would do to its DNS, for the confirmation to say (#3326). Changes nothing. */
    hostingDomainDns(request: HostingDomainRequest): Promise<HostingDomainDnsResult>;
    /** Who runs the DNS of the records named `names`, by their nameservers (#3330); null when that can't be said. */
    hostingDnsManager(names: string[]): Promise<DnsManager | null>;
    /**
     * Take a domain off the target, with the DNS record SiteOrigin Builder made for it. Any other record stays. The
     * records adding it replaced (#3327) are put back when the author asks (`restore`).
     */
    hostingRemoveDomain(request: HostingRemoveDomainRequest): Promise<HostingRemoveDomainResult>;
    /** The Git repository the open project publishes to over HTTPS (#2289), or null: its address and branch, never a credential. */
    gitRemoteStatus(): Promise<GitRemoteResult>;
    /** Connect the open project to a Git repository, in place of any it had. The token is kept in the user's own file and never sent back. */
    gitRemoteConnect(request: GitRemoteConnectRequest): Promise<GitRemoteResult>;
    /** Disconnect the open project from its Git repository, forgetting the credential kept for it. */
    gitRemoteDisconnect(): Promise<GitRemoteResult>;
    /**
     * Turn publishing scheduled entries from the repository on or off for connection `bindingId` (#5510): on, each
     * publication carries the approved scheduled entries and a GitHub Actions workflow that publishes each once its
     * time comes. Takes effect at the next push.
     */
    gitRemoteSetScheduled(request: GitRemoteScheduledRequest): Promise<GitRemoteResult>;
    /**
     * Ask the host what the branch of connection `bindingId` holds against this project's publications. Sends and writes
     * nothing. `background`: a refresh while Git Publish is open (#4622), which gives way to any publication asked for
     * after it (`cancelled`) and gives up after 30 seconds (`timeout`).
     */
    gitRemoteCheck(bindingId: string, options?: { background?: boolean }): Promise<GitRemoteCheckResult>;
    /**
     * Prepare the website's publication and push it to the branch of the connection the author was shown, fast-forward
     * only: a branch holding history of its own is left as it is (`diverged`), unless the author chose to publish over
     * the commit it was shown at (`over`, #3896), which then stays in the branch's history.
     */
    gitRemotePublish(request: GitRemotePublishRequest): Promise<GitRemotePublishResult>;
    /** Bring the publications made elsewhere that the host's branch holds after the last one here into the project (#3896, `ahead`). */
    gitRemotePull(request: GitRemotePullRequest): Promise<GitRemotePullResult>;
    /**
     * Stop the publish to a Git repository under way, unless it was already sent: it then ends `outcome-unknown`. Checks
     * of the branch waiting or under way end `cancelled` (#4623).
     */
    gitRemoteCancel(): Promise<void>;
    /** Who the user's publications are by (#2662): the author saved for every project, or null, and what their Git settings suggest. */
    gitPublicationAuthor(): Promise<GitPublicationAuthorResult>;
    /** Keep who the user's publications are by: each one prepared from now on names them as its author, the app as its committer. */
    gitSetPublicationAuthor(author: GitPublicationAuthor): Promise<GitSetPublicationAuthorResult>;
    /** The project's review editions (#1133), newest first. */
    reviewEditions(): Promise<ReviewEditionManifest[]>;
    /**
     * Build the site for review and picture each page at `routes` at each of `widths` (a desktop and a phone width when
     * none are given), keeping the pictures as a new review edition in the project. Its `review:progress` events carry
     * `id` (#1413). `drafts` names, by their page IDs, the draft pages among `routes` the review shows (#1848), and
     * `draftEntries`, by their IDs, the draft collection entries among them (#2327). `round` and `note` are the round's
     * name and the note to the reviewer, kept with the edition.
     */
    captureReviewEdition(request: {
      routes: string[];
      widths?: Array<{ label: string; width: number }>;
      id?: string;
      drafts?: string[];
      draftEntries?: string[];
      round?: string;
      note?: string;
      /** The snapshot's designPuts as Capture was pressed (#5406). */
      designSeen?: number;
    }): Promise<ReviewEditionResult>;
    /** Stop the review edition being captured with `id`, if it is still being captured (#1413): nothing of it is kept, and its capture answers `stopped`. */
    stopReviewCapture(id: string): Promise<void>;
    /** Save review edition `editionId` as one HTML file that opens from disk with no Builder, server or network (#1134); the chooser says where. */
    exportReviewSheet(editionId: string): Promise<ReviewSheetResult>;
    /** Delete review edition `editionId` from the project for good, if the project open is still the opening the author was asked in (`opening`, the snapshot's workspaceKey). */
    deleteReviewEdition(editionId: string, opening: string): Promise<ReviewDeleteResult>;
    /**
     * Start the preview again (Try again). With `attempt`, restart the start under way that it numbers at once (a slow
     * start's Restart, #3264), rather than after it; a click meant for a start since replaced changes nothing.
     */
    retryPreview(attempt?: number): Promise<void>;
    /**
     * Prepare an isolated preview of one component (a definition of the project, or a component of the theme's
     * catalogue) with chosen variants and sample property values, for the preview server running now. `path` is the
     * address it is shown at; release the key once nothing shows it.
     */
    prepareComponentPreview(spec: unknown): Promise<PreparedComponentPreview>;
    releaseComponentPreview(key: string): Promise<void>;
    /**
     * The thumbnail of a project component in the opening `workspaceKey`, for Insert: from the editor's cache, else
     * photographed from its isolated preview (which can take a few seconds). `have` is the key of the thumbnail shown
     * now: while it is still current, the answer leaves out the picture. `variants` chooses the option shown on each
     * axis, by axis ID: an axis left out (or set to its default) shows its default, and each look has its own picture.
     */
    componentThumb(definitionId: string, workspaceKey: string, have?: string, variants?: Record<string, string>): Promise<ComponentThumb>;
    repairDependencies(): Promise<void>;
    /** The open project's npm packages (#1480), as Project health lists them. */
    packages(): Promise<ProjectPackages>;
    /**
     * Work out a change to the npm packages of the project open as `opening` (its `workspaceKey`, #1480, #4634): add
     * or update (`{ add: 'zod@4.1.0' }`), remove (`{ remove: 'zod' }`) or update every package of the project's own to
     * the version chosen (`{ update: ['zod@4.1.0', 'svelte-check@4.3.1'] }`, #4632). npm works it out away from the project, which nothing changes; the
     * answer is the versions it would change, to show before applyPackageChange makes it. `id` names the work in
     * `packages:progress` events, and cancelPackageChange(opening, id) stops it.
     */
    reviewPackageChange(change: PackageChange, opening: string, id: string): Promise<PackageReviewResult>;
    /**
     * Make the change reviewed as `token` (#4634): its package files are written as reviewed, the website tools set up
     * for them and the code components' imports checked against them. A failed check, or a stop once the files are
     * written, puts the files as they were back. `id` names the work, as for reviewPackageChange.
     */
    applyPackageChange(opening: string, token: string, id: string): Promise<PackageChangeResult>;
    /** Put back the package files as they were before the change that answered with `undo` (#4634), and set the tools up for them. */
    rollbackPackageChange(opening: string, undo: string, id: string): Promise<PackageChangeResult>;
    /**
     * Stop the package work named `id` (#4634): before its files are written nothing changes; after, they are put back
     * as they were. With no `id`, a change waiting for review, or still being worked out, is let go.
     */
    cancelPackageChange(opening: string, id?: string): Promise<void>;
    /**
     * Let Packages ask the public npm registry about packages for the project open as `opening` (#4631), or stop it.
     * Kept in the app's own settings, never in the project. Settles with whether it is allowed now.
     */
    setPackageRegistryConsent(opening: string, allowed: boolean): Promise<{ ok: boolean; allowed: boolean; message?: string }>;
    /** Packages the public npm registry finds for `query`, for the project open as `opening`, once it is allowed (#4631). */
    searchPackages(opening: string, query: string): Promise<RegistryResult<PackageSearchHit[]>>;
    /**
     * What the public npm registry says of `name` (at `version`, else its latest), for the project open as `opening`,
     * once it is allowed (#4631).
     */
    packageDetails(opening: string, name: string, version?: string): Promise<RegistryResult<PackageRegistryDetails>>;
    /** Stop what Packages is asking the registry for the project open as `opening` (#4631): its answers are no longer wanted. */
    cancelPackageLookups(opening: string): Promise<void>;
    /**
     * Check the project open as `opening` for updates of its own packages on the public npm registry (#4632), once
     * looking packages up is allowed for it: at most 4 asked at once, within 90 seconds. A second ask while one runs
     * joins it.
     */
    checkPackageUpdates(opening: string): Promise<RegistryResult<PackageUpdatesCheck>>;
    /**
     * Check the project open as `opening` for security advisories (#4632), once its security check is allowed: only
     * the names and versions its package-lock.json resolves from the public registry are sent to npm, never `npm audit`.
     */
    checkPackageAdvisories(opening: string): Promise<RegistryResult<PackageAdvisoriesCheck>>;
    /** Let the security check run for the project open as `opening` (#4632), or stop it: kept in the app's own settings. */
    setPackageAdvisoryConsent(opening: string, allowed: boolean): Promise<{ ok: boolean; allowed: boolean; message?: string }>;
    /** Stop the checks running for the project open as `opening` (#4632): their answers are no longer wanted. */
    cancelPackageChecks(opening: string): Promise<void>;
    /**
     * Project health's responsive layout check (#5307): measure page `pageId` of the project open as `opening` at
     * phone, tablet and desktop widths, in hidden windows, now. A second check for the project calls the first off.
     */
    checkResponsiveLayout(opening: string, pageId: string): Promise<ResponsiveCheckResult>;
    /** Call off the responsive layout check running for the project open as `opening` (#5307), its windows with it. */
    cancelResponsiveLayout(opening: string): Promise<void>;
    /**
     * Where the project open as `opening` uses the npm package `name` (#4633), found offline in its code components,
     * its own code files and package.json's scripts; or why it can't be told.
     */
    packageUsage(opening: string, name: string): Promise<{ ok: true; usage: PackageUsage } | { ok: false; message: string }>;
    readSource(definitionId: string): Promise<{ source: string; hash: string; path: string; editable: boolean }>;
    generatedSource(kind: 'component' | 'page', id: string): Promise<string>;
    restoreGenerated(path: string): Promise<void>;
    /**
     * Settle a file conflict. `convert` (a design's own file, `conflicts[].convert`) makes the edited file a code
     * component in the design's place; `merge` (a project document) writes `content`, the two versions merged difference
     * by difference (#4624). `expect` is the SHA-256 of the file's bytes as the author compared them (needed by `merge`),
     * and `opening` the snapshot's `workspaceKey` it was chosen in (needed by `merge`). `saved`: the sides settling it
     * kept under Saved copies; `changed`: refused because the file on disk is no longer the one compared.
     */
    resolveConflict(
      path: string,
      choice: ConflictChoice,
      opts?: { expect?: string; opening?: string; content?: string }
    ): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][]; changed?: true }>;
    /**
     * The versions of a file in conflict, to compare before choosing: SiteOrigin Builder's and the one on disk, and
     * for a conflict an AI request's rollback left (`aiRun`), the version that request tried to save.
     */
    compareConflict(path: string): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }>;
    /**
     * A cloud drive's conflict copy (`cloudCopies[].path`) and its original, to compare before choosing (#3836): the
     * original as the project holds it, and the copy as it is on disk.
     */
    compareCloudCopy(path: string): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }>;
    /**
     * Keep the original (`original`) or the copy (`copy`, one step of History) of a cloud drive's conflict copy; either
     * way the copy then goes to the project's recovery folder, `movedTo`, and `saved` original documents it replaced went
     * to Saved copies. `expect` is the `token` of the comparison the author chose against (compareCloudCopy), and
     * `opening` the snapshot's `workspaceKey` it was chosen in.
     */
    resolveCloudCopy(
      path: string,
      choice: 'original' | 'copy',
      opts: { expect?: string; opening: string }
    ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }>;
    /** What a saved copy (`SavedCopy.id`) holds. */
    readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }>;
    /** Take a saved copy off the list in Project health. The file itself stays in the project's recovery folder. */
    dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }>;
    /** Put a saved copy taken off the list in this opening of the project back on it (Undo). */
    restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }>;
    unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }>;
    /**
     * What the project `opening` names, open read-only for want of its theme (`readOnly.themeMissing`, #4993), can do
     * about it: the release the theme catalog offers to download for it, or why none; null for another project. Asked
     * again when `theme-catalog:changed` or `packs:changed` comes. `check` checks the catalog first (Check again).
     */
    missingTheme(opening: string, check?: boolean): Promise<MissingThemeOffer | null>;
    /**
     * Download the release `missingTheme` offered for the project `opening` names, then reopen the project to edit it,
     * its pin checked again. `packs:installProgress` says how far the download has got under `requestId`, and
     * `app.cancelCatalogueThemeInstall(requestId)` cancels it. With `update`, the installed release an `update` offer
     * named (#5350) is recorded in the project's theme lock as it reopens, and nothing is downloaded.
     */
    installMissingTheme(
      opening: string,
      request: { requestId: string; version: string; digest: string; update?: boolean }
    ): Promise<MissingThemeInstallResult>;
    /**
     * Turn Content mode (#2403) on (`content`) or off (`full`) for the project `opening` names (its snapshot's
     * workspaceKey): ProjectManifest.editingMode, saved outside History.
     */
    setEditingMode(opening: string, mode: 'full' | 'content'): Promise<{ ok: boolean; message?: string }>;
    /**
     * Turn on or off updating the live site when publishing posts (#3069) for the project `opening` names:
     * ProjectManifest.publishPostsLive, saved outside History.
     */
    setPublishPostsLive(opening: string, on: boolean): Promise<{ ok: boolean; message?: string }>;
    /**
     * Give the project `opening` names a name of its own (#4144), as Recent projects, the toolbar and the window title
     * show it, without renaming its site: ProjectManifest.workingCopyName, saved outside History. An empty name clears
     * it, and the project follows its site's name again.
     */
    setProjectName(opening: string, name: string): Promise<{ ok: boolean; message?: string }>;
    /**
     * `workspaceKey` is the opening of the project the state belongs to (from its snapshot); any other is dropped. The
     * startup brief is main's alone (#5341), so a save never carries it.
     */
    saveLocalState(state: Omit<LocalWorkspaceState, 'startupBrief'>, workspaceKey: string): Promise<void>;
    /**
     * Remove the startup brief (#5341) the project open in `opening` keeps for the author's first request to the
     * assistant, so it never goes with one. Whether there was one to remove: false once a request has taken it, and for
     * another opening or a read-only one.
     */
    dismissStartupBrief(opening: string): Promise<boolean>;
    /**
     * Text typed and not yet in the project, kept on this computer so a crash loses none of it (#3839): the drafts kept
     * for the project open in `opening` (its snapshot's workspaceKey), oldest first. None for another opening, a
     * read-only one, or a live session's guest.
     */
    keptDrafts(opening: string): Promise<KeptDraft[]>;
    /** Keep a draft for the project open in `opening`, replacing an older version of it: whether it was kept. */
    keepDraft(opening: string, draft: KeptDraft): Promise<boolean>;
    /** Drop a kept draft, up to version `upTo` (all when not given): a newer version kept since stays. */
    dropDraft(opening: string, id: string, upTo?: number): Promise<void>;
    /**
     * Checks a code component's source as saving it would. With `manifest`, the props the code takes are held to the
     * properties given (the editor's draft), or else those of the component `definitionId` names, and to its axes.
     */
    validateSource(
      source: string,
      manifest?: SourceManifest
    ): Promise<{
      ok: boolean;
      errors: string[];
      diagnostics: Array<{ message: string; line?: number; column?: number; severity: 'error' | 'warning' }>;
      props: CodePropsTaken | null;
    }>;
    /** Resolves once the writes queued for the project have finished: whether they all reached the disk, in the
     *  opening given (its snapshot's workspaceKey). */
    flush(opening?: string): Promise<boolean>;
    /**
     * Copies of text typed and not saved yet (#3838, @shared/draft-copies), kept for the project open in `opening` (its
     * snapshot's workspaceKey) in the app's own data folder: the set kept, read back as the editor opens the project, and a
     * token for the writes that follow. Null when `opening` is not the local project open now, or it is read-only.
     */
    draftCopies(opening: string): Promise<{ token: string; copies: DraftCopy[] } | null>;
    /** Replace the copies kept for `opening` with `copies`; false when refused (another opening, an older token or number). */
    keepDraftCopies(opening: string, token: string, seq: number, copies: DraftCopy[]): Promise<boolean>;
    /**
     * The code workspace (#1483), in Developer mode, in the opening `opening` (its snapshot's workspaceKey): the project's
     * own code files (see @shared/code-workspace), read and saved as an outside code editor would, never through the
     * project's documents, History or the AI.
     */
    codeFiles(opening: string): Promise<CodeFileList>;
    readCodeFile(opening: string, path: string): Promise<CodeFileRead>;
    /** Save over a file only while it still holds what was read (`expectedHash`, CodeFileRead.hash). */
    saveCodeFile(opening: string, path: string, text: string, expectedHash: string): Promise<CodeFileSave>;
    /** Create a code file of the project's own at `path`, never over anything there (src/hooks.server.ts and tests start with a starter). */
    createCodeFile(opening: string, path: string): Promise<CodeFileChange>;
    /** Move a file to `to`, never over anything there, only while it still holds what was read (`expectedHash`). */
    renameCodeFile(opening: string, from: string, to: string, expectedHash: string): Promise<CodeFileChange>;
    /** Move a file to the system's Trash, only while it still holds what was read (`expectedHash`). */
    deleteCodeFile(opening: string, path: string, expectedHash: string): Promise<CodeFileChange>;
    /** Hand a file, a code component's file or the project's folder to the code editor chosen in Settings. */
    openInEditor(opening: string, target: EditorTarget): Promise<EditorOpenResult>;
    /**
     * Start a check of the project: compile its Svelte files, or run its own `npm test`. Its progress comes as
     * `project-check:update` events; a check of the same kind already running is given back rather than started again.
     */
    runCheck(opening: string, task: ProjectCheckTask): Promise<{ ok: true; run: ProjectCheckRun } | { ok: false; message: string }>;
    /** Stop a check still running. */
    stopCheck(opening: string, runId: string): Promise<void>;
    /** The checks of this opening, as they last stood, newest first: what a workspace opened again shows. */
    checks(opening: string): Promise<ProjectCheckRun[]>;
    /** What the preview's server logged after line `since` (PreviewLogLine.seq; 0 for all it keeps), secrets masked. */
    previewLog(opening: string, since: number): Promise<PreviewLogLine[]>;
    /**
     * Ask code intelligence (#4627, @shared/code-intel) about one of the project's own JavaScript or TypeScript files, in
     * Developer mode: completions, hover, signature help or diagnostics, from a TypeScript language service the app runs
     * in a process of its own. Never rejects: a question it cannot answer in time is answered `unavailable`.
     */
    codeIntel(opening: string, query: CodeIntelQuery): Promise<CodeIntelReply>;
  };
  ai: {
    providers(): Promise<ProviderStatus[]>;
    setKey(provider: KeyProviderId, key: string | null): Promise<ProviderStatus[]>;
    /**
     * Connect a hosted provider (#3387): check the typed key by sending the model (the typed one when given) one short
     * message, and save the key only if that passes. Nothing is saved on a failure.
     */
    connect(provider: 'openai' | 'anthropic', key: string, model?: string): Promise<ProviderConnectResult>;
    /** Test a key and model; the typed (unsaved) key and model are used when given. */
    /** `stage`, for a local server: whether reaching it and finding the model failed, or the chat request. */
    testProvider(provider: ProviderId, key?: string, model?: string): Promise<ProviderTestResult>;
    /** Models the saved local server reports. */
    /** `server`: the saved address that was asked, which the list belongs to. */
    localModels(): Promise<{ ok: boolean; models: string[]; message?: string; server?: string }>;
    /** The context size the saved local server reports for a model, or null. `server`: the saved address asked. */
    localContext(model: string): Promise<{ server: string; reportedWindow: number | null }>;
    /**
     * The open conversation, every saved one newest first, and how the author organized them (#4546). `opts.design`:
     * each fork's design at a glance too (ConversationSummary.design, #5171).
     */
    conversations(opts?: { design?: boolean }): Promise<{
      active: Conversation;
      list: ConversationSummary[];
      organization: ConversationOrganization;
      revision: number;
      /** The open conversation was picked as the project opened, without being asked for: the editor may restore another. */
      picked?: true;
    }>;
    newConversation(): Promise<Conversation>;
    /**
     * Open conversation `id`, its design with it (#5170): the site takes the design the conversation's own changes left
     * it with (Conversation.checkout says what happened). `adopt`: the conversation open when the project was last used,
     * restored as it opens, takes the site as it is instead. `keepSite` (#5403): an edit made on the site is not saved
     * yet, so the site keeps its design and its saves keep going to the branch they go to; any other conversation is
     * opened to be read, one with a design of its own to put there with it left off (checkout 'blocked', saying why).
     */
    openConversation(id: string, opts?: { adopt?: boolean; keepSite?: boolean }): Promise<Conversation>;
    /**
     * Read a conversation of the opening `workspaceKey` without opening it (see ConversationState): main's open thread
     * stays as it is. Refused once that opening has closed.
     */
    readConversation(id: string, workspaceKey: string): Promise<ConversationState>;
    /**
     * The conversation main shows in the opening `workspaceKey`, once its moves between conversations under way are
     * done: what the chat shows when History put a conversation's design on the site (#5397). Refused once that opening
     * has closed.
     */
    shownConversation(workspaceKey: string): Promise<Conversation>;
    /**
     * Name a stored conversation (or the open one). `workspaceKey` is the opening of the project it was renamed in;
     * main refuses any other. Resolves with its new title.
     */
    renameConversation(id: string, title: string, workspaceKey: string): Promise<{ id: string; title: string }>;
    /**
     * Save how the author organized the conversations (#4546): sections, order, pins and archive, whole. `revision` is
     * the one `conversations()` (or the last save) gave: main refuses an organization made from an older list, as it
     * does one from another opening than `workspaceKey`. Resolves with the organization as saved and its revision.
     */
    organizeConversations(
      organization: ConversationOrganization,
      revision: number,
      workspaceKey: string
    ): Promise<{ organization: ConversationOrganization; revision: number }>;
    /**
     * Delete one stored conversation; the open one is replaced by a new conversation. Resolves with the open one.
     * `designKept`: its question said its own design stays (designsLost didn't name it, #5429); main refuses the delete
     * if that design would go now.
     */
    deleteConversation(id: string, workspaceKey: string, designKept?: boolean): Promise<Conversation>;
    /**
     * What deleting conversation `id` (null: clearing the history) would lose of the designs (#5429), asked as its
     * confirmation is: the IDs of the conversations whose own design is not on the site and no other conversation keeps,
     * which can't be reopened once they go. Only in the opening `workspaceKey`.
     */
    designsLost(id: string | null, workspaceKey: string): Promise<string[]>;
    /**
     * Fork a conversation (#5166): a new one, saved at once, holding its messages up to a settled reply (the latest
     * without `throughMessageId`) exactly, with their compactions, the files they made and where it came from. A
     * request running in it, or anywhere, goes on: its turn is not taken. Nothing is opened. Only in the opening
     * `workspaceKey`, and never in a project open read-only. Resolves with the new conversation.
     */
    forkConversation(id: string, workspaceKey: string, options?: ForkConversationOptions): Promise<Conversation>;
    /**
     * Which settled replies of conversation `id` can be forked from with their design (#5173), read without opening it.
     * Only in the opening `workspaceKey`.
     */
    forkPoints(id: string, workspaceKey: string): Promise<ConversationForkPoints>;
    /**
     * `workspaceKey` is the opening of the project the user confirmed this in; main refuses any other. `designsTold`: the
     * conversations its question said lose their own designs (#5429); main refuses if another's would go now too.
     */
    clearHistory(workspaceKey?: string, designsTold?: string[]): Promise<Conversation>;
    /**
     * Compact the open conversation (#4543): its messages before the newest exchange reach the model through the summary
     * from then on. Refused while a request runs, and when it would leave nothing shorter.
     */
    compactConversation(id: string, workspaceKey: string): Promise<CompactedConversation>;
    /**
     * `conversationId` is the conversation the message was written in; main refuses it if another one is open.
     * `recipient` is the model the composer named for it: a run that would go to another one sends nothing.
     */
    send(
      text: string,
      context: ChatContext,
      conversationId?: string,
      recipient?: Recipient
    ): Promise<{ ok: boolean; runId?: string; message?: string }>;
    /**
     * Try variations (#5176): `count` variations of request `text`, each tried in a conversation of its own forked from
     * the open one (`conversationId`), on a draft of the design it has now, while the site stays as it is. Resolves with
     * the open conversation as it now is (the request and a reply saying where the variations are), and each variation's
     * conversation and request; `message` says what could not be made or started.
     */
    tryVariations(
      text: string,
      context: ChatContext,
      count: 2 | 3,
      conversationId?: string,
      recipient?: Recipient
    ): Promise<TryVariationsResult>;
    /**
     * Branch design directions (#5179): for each card `directionIds` of reply `messageId` in the open conversation
     * `conversationId`, its branch: one made before and still there, or one made now as a fork of that reply, named
     * after the direction and sent its brief as a variation, on a draft of its own design while the site stays as it
     * is. Only in the opening `workspaceKey`. `message` says what could not be made or started.
     */
    branchDirections(
      conversationId: string,
      workspaceKey: string,
      messageId: string,
      directionIds: string[],
      recipient?: Recipient
    ): Promise<BranchDirectionsResult>;
    /**
     * Choose text files to attach to a message (#1925): Markdown, text, CSV, TSV or JSON, each read and checked once.
     * `files` are those that can be attached (without IDs: the message gives them theirs); `refused` says why each
     * other one can't be. Null when nothing was chosen.
     */
    chooseTextFiles(): Promise<{ files: Array<{ name: string; text: string }>; refused: string[] } | null>;
    /**
     * Capture a region of the editor window for an AI message (#4538): the picture is taken as the window shows it now,
     * kept in the project's private chat folder under a new ID, and described by what the editor says it shows.
     * `workspaceKey` is the opening it is for; main refuses any other, and a project open read-only.
     */
    captureScreenshot(
      request: ScreenshotCaptureRequest,
      workspaceKey: string
    ): Promise<{ ok: true; screenshot: ChatScreenshot } | { ok: false; message: string }>;
    /**
     * A frame of a recording of a region of the editor window (#4539): `rect` (in its CSS pixels) as the window shows it
     * now, as a JPEG, and a small one for the picker's timeline. Nothing is kept: the editor holds the recording.
     * Refused outside the opening `workspaceKey` names, and in a project open read-only.
     */
    captureFrame(
      rect: ScreenshotRect,
      workspaceKey: string
    ): Promise<{ ok: true; data: Uint8Array; thumb: Uint8Array; width: number; height: number } | { ok: false; message: string }>;
    /**
     * Keep the frames picked from a recording (#4539) in the project's private chat folder, as screenshots that say
     * which frame each is and when it was taken: all of them or none.
     */
    keepFrames(
      request: FrameKeepRequest,
      workspaceKey: string
    ): Promise<{ ok: true; screenshots: ChatScreenshot[] } | { ok: false; message: string }>;
    /** A screenshot's picture as a data URL, for its chip and preview; null when its file is gone. */
    screenshot(screenshot: Pick<ChatScreenshot, 'id' | 'mediaType'>, workspaceKey: string): Promise<string | null>;
    /**
     * Save a copy of file `fileId`, which a turn of conversation `conversationId` made (#1926), where the author
     * chooses: the chooser offers its name in Documents. `workspaceKey` is the opening of the project it was made in;
     * main refuses any other.
     */
    saveGeneratedFile(conversationId: string, fileId: string, workspaceKey: string): Promise<GeneratedFileSaveResult>;
    /** Stop the AI's request `runId`: resolves once it has ended and its changes are rolled back; `stopped` is false
     *  when it had already ended (or another request is running). */
    stop(runId: string): Promise<{ stopped: boolean; status?: RunStatus }>;
    /**
     * Answer the run's waiting question with text, or with one of the images it offered; false when that question is
     * no longer waiting, the answer is blank, or the image was not offered or is no longer in the project.
     */
    answer(runId: string, questionId: string, answer: string | { assetId: string }): Promise<boolean>;
    /**
     * Send `text` into the running request `runId` (#4540): the model hears it at its next step, and what the request has
     * done so far stays. Refused once the request is ending, while it waits on a question, or for a collaborator's.
     */
    steer(runId: string, text: string): Promise<SteerResult>;
    undoTurn(runId: string): Promise<{ ok: boolean; message?: string }>;
    /** `definitionId`: the component being edited, whose code the repair replaces (absent for a new one). */
    fixCode(
      source: string,
      definitionId?: string
    ): Promise<{ ok: boolean; source?: string; explanation?: string; message?: string; cancelled?: boolean }>;
    /** Cancel an in-flight fixCode request. */
    cancelFix(): Promise<void>;
    /**
     * Describe a library image for its alt text with a lightweight vision model (#4262), changing nothing: the caller
     * writes what it keeps through the usual edits, and only offers a decorative verdict.
     */
    describeImage(request: DescribeImageRequest): Promise<DescribeImageResult>;
    /** Cancel the describeImage request with this ID; false when it is not under way. */
    cancelDescribeImage(requestId: string): Promise<boolean>;
    /** The model and provider that would describe a library image now (#4266), sending nothing; or why none would. */
    describerChoice(): Promise<DescriberChoice>;
    /**
     * The model bundled with the app (#128), as it is now: Personalize with AI (#4996) runs on it alone, never on a
     * provider set up in Settings. Its changes come as `ai:bundledModel`.
     */
    bundledModel(): Promise<BundledModelStatus>;
    /**
     * Draft the home page's lead section from the author's quick brief (#4996) with the bundled model, changing
     * nothing: the editor writes the draft as one edit against the revision the request names.
     */
    personalize(request: PersonalizeRequest): Promise<PersonalizeResult>;
    /** Stop the personalize request with this ID; false when it is not under way. */
    cancelPersonalize(requestId: string): Promise<boolean>;
    /**
     * Send the author's message to the startup chat (#5337), the Welcome screen's assistant for choosing a design to
     * start from, with no project open: answered once its run has started, whose events come as `ai:startupChat`, or
     * with why it was refused. `model` chooses the model for the startup chat alone, never changing Settings.
     */
    startupChatSend(request: StartupChatSendRequest): Promise<StartupChatSendResult>;
    /** Stop the startup chat's run under way (`runId`: only that one); false when none is. */
    startupChatStop(runId?: string): Promise<boolean>;
    /** Start the startup chat again with an empty conversation, stopping any run under way. */
    startupChatReset(): Promise<StartupChatState>;
    /** The startup chat as it is now: its answered exchanges and the run under way. */
    startupChatState(): Promise<StartupChatState>;
  };
  /**
   * The open project's pinned notes (#770): short feedback left on a page or an element, kept in the project's local
   * state (never its documents or export) as a checklist. Guests of a live session leave them too; in the remote shell
   * these reach the host's project, as far as the guest's role allows.
   */
  notes: {
    /** The notes as they are now, newest first, in the opening named (its snapshot's workspaceKey); null when that is not the project open. */
    list(opening: string): Promise<LiveNotes | null>;
    /** Leave a note, on the page and element named. */
    add(opening: string, draft: NoteDraft): Promise<LiveNoteResult>;
    /** Mark a note done, or open it again. */
    resolve(opening: string, id: string, resolved: boolean): Promise<LiveNoteResult>;
    /** Change the text of a note the host wrote (#4036); a guest's note is refused. */
    edit(opening: string, id: string, text: string): Promise<LiveNoteResult>;
    /** Delete a note; `onlyResolved`, only while it is still resolved as the delete is made (Clear resolved, #4033). */
    delete(opening: string, id: string, onlyResolved?: boolean): Promise<LiveNoteResult>;
  };
  /**
   * Host a live session of the open project. It belongs to that opening: closing the project, switching to another or
   * quitting ends it. Times are on the relay's clock (LiveRoom.relayClockOffsetMs).
   */
  live: {
    /** Open a room on the configured relay for the project opening `opening` (its snapshot's workspaceKey). */
    start(opts: { opening: string; duration: SessionDuration }): Promise<LiveStartResult>;
    /** End the session for everyone. */
    stop(run: LiveRun): Promise<LiveCommandResult>;
    /** Let a waiting guest in, with its own end of access if given (null: until the session ends). */
    admit(run: LiveRun, guestId: string, role: GuestRole, guestExpiresAt?: number | null): Promise<LiveCommandResult>;
    decline(run: LiveRun, guestId: string): Promise<LiveCommandResult>;
    setRole(run: LiveRun, guestId: string, role: GuestRole): Promise<LiveCommandResult>;
    setGuestExpiry(run: LiveRun, guestId: string, guestExpiresAt: number | null): Promise<LiveCommandResult>;
    kick(run: LiveRun, guestId: string): Promise<LiveCommandResult>;
    setLocked(run: LiveRun, locked: boolean): Promise<LiveCommandResult>;
    /** Allow guest notes, or stop guests leaving any more; notes already left stay. */
    setGuestNotes(run: LiveRun, allowed: boolean): Promise<LiveCommandResult>;
    /** Move the session's end later, to `expiresAt` on the relay's clock, at most 24 hours after it started. */
    extend(run: LiveRun, expiresAt: number): Promise<LiveCommandResult>;
    /** Where the host is in the editor (its page and preview width), for guests following it. The latest is kept and resent. */
    presence(run: LiveRun, presence: Presence): Promise<LiveCommandResult>;
    /**
     * Where the host's pointer is on its canvas (#4645), or null when it left it, for guests to see: sent at once while
     * the room is held, and never kept or sent again. False when it was not sent.
     */
    cursor(run: LiveRun, cursor: Cursor | null): Promise<boolean>;
    /**
     * Claim the element the host selected (or nothing), or take over the one its claim waits for (#4647): answered with
     * the claim as it stands. Null for a session that has ended.
     */
    elementLock(run: LiveRun, command: LockCommand): Promise<LockView | null>;
    /**
     * Let a collaborator ask this computer's AI to edit (#769), or stop letting it, with a limit on its requests (null:
     * none). Its requests run here, with this computer's provider; turning it off stops the one it has running.
     */
    setAi(run: LiveRun, guestId: string, grant: { allowed: boolean; turnLimit: number | null }): Promise<LiveCommandResult>;
    state(): Promise<LiveHostState>;
  };
  /**
   * This app as a guest in another computer's live session: the remote shell (#766). Joining needs no project open
   * here, and opening one leaves the session. Every call after joining names the join (`RemoteJoin.joinId`), so one
   * meant for a join that has ended reaches no other.
   */
  remote: {
    /** Ask for a place in the session an invite link names; resolves once the relay says where this app stands. */
    join(opts: { inviteLink: string; displayName: string }): Promise<RemoteJoinResult>;
    /** Leave the session; the editor goes back to the Welcome screen. */
    leave(): Promise<void>;
    state(): Promise<RemoteState>;
    /**
     * The host's project as guests are given it: the copy last received, or asked for now (`fresh`: asked again
     * whatever was received). Null when not admitted.
     */
    snapshot(joinId: string, fresh?: boolean): Promise<LiveProjectSnapshot | null>;
    /** Make a collaborator's edit in the host's project, through the host's own pipeline. */
    apply(joinId: string, batch: LiveEditBatch): Promise<LiveApplyResult>;
    /**
     * Undo or redo this guest's own edit in the host's project (#4648): the step the host offered it last
     * (RemoteState's `history`), taken back or put back on its own as a new step of the host's History.
     */
    stepHistory(joinId: string, direction: 'undo' | 'redo', entryId: string): Promise<LiveApplyResult>;
    /**
     * What the guest typed for the host's project that the host does not have yet (#4650): kept for the join named, in
     * the main process's memory only, while the guest may edit, and gone with the join. None for any other join.
     */
    drafts(joinId: string): Promise<KeptDraft[]>;
    /** Keep a draft for the join named, replacing an older version of it: whether it was kept. */
    keepDraft(joinId: string, draft: KeptDraft): Promise<boolean>;
    /** Let a draft kept for the join go, up to version `upTo` (all when not given). */
    dropDraft(joinId: string, id: string, upTo?: number): Promise<void>;
    /** Where this app is in the editor, for the others: shared while a collaborator. False when it could not be. */
    presence(joinId: string, presence: Presence): Promise<boolean>;
    /** Where this app's pointer is on its canvas (#4645), or null: sent at once while a collaborator, never kept. */
    cursor(joinId: string, cursor: Cursor | null): Promise<boolean>;
    /**
     * Claim the element this app selected (or nothing), or take over the one its claim waits for (#4647), while a
     * collaborator: answered with the claim as the host keeps it. Null when the host could not be asked or did not answer.
     */
    elementLock(joinId: string, command: LockCommand): Promise<LockView | null>;
    /** This app's requests to the host's AI in the join named (#769); null when not admitted. */
    ai(joinId: string): Promise<RemoteAi | null>;
    /** Ask the host's AI to edit the page or selection named, when the host allows it. Runs on the host's computer. */
    aiSend(joinId: string, text: string, context: LiveAiContext): Promise<RemoteAiSendResult>;
    /** Stop this app's own request; false when it is no longer running. */
    aiStop(joinId: string, runId: string): Promise<boolean>;
    /** Answer the question this app's request is waiting on, in words or with an image it offered; false when it is no longer waiting. */
    aiAnswer(joinId: string, runId: string, questionId: string, answer: string | { assetId: string }): Promise<boolean>;
    /**
     * The host's pinned notes, with where each is in words (for a viewer, which holds none of the project to name them
     * from): the copy last received, or asked for now. Null when not admitted.
     */
    notes(joinId: string): Promise<GuestNotes | null>;
    /** Leave, resolve or delete a note in the host's project, as far as this guest's role allows. */
    addNote(joinId: string, draft: NoteDraft): Promise<LiveNoteResult>;
    resolveNote(joinId: string, id: string, resolved: boolean): Promise<LiveNoteResult>;
    deleteNote(joinId: string, id: string, onlyResolved?: boolean): Promise<LiveNoteResult>;
  };
  /**
   * The project as it is now. Over IPC (`window.builder`) it comes as a `ProjectChange` from the copy sent before
   * (shared/project-feed.ts); the editor's `api` (lib/transport.ts) hands its listeners the snapshot it makes.
   */
  on(channel: 'project:changed', cb: (snap: ProjectSnapshot) => void): () => void;
  on(channel: 'project:closed', cb: () => void): () => void;
  /** What the Review Inbox lists may have changed (#4345): contributors' work came in, or was decided. */
  on(channel: 'editorial:review-changed', cb: () => void): () => void;
  /** A theme was installed or removed (Settings → Themes): the catalogue as it is now. */
  on(channel: 'packs:changed', cb: (catalogue: PackCatalogue) => void): () => void;
  /** The theme catalogue changed (#4985): a check ended, the installed themes changed, or the index shown expired. */
  on(channel: 'theme-catalog:changed', cb: (view: ThemeCatalogueView) => void): () => void;
  /** An install from the theme catalogue moved on (BuilderApi.app.installCatalogueTheme, #4987). */
  on(channel: 'packs:installProgress', cb: (progress: ThemeInstallProgress) => void): () => void;
  on(channel: 'create:progress', cb: (p: ProgressEvent) => void): () => void;
  /** Where the review edition being captured has got to (#1413): the build, then each picture, then keeping it. */
  on(channel: 'review:progress', cb: (p: ReviewCaptureProgress) => void): () => void;
  /** A website export moved on to another stage (BuilderApi.project.exportStatic, #1891). */
  on(channel: 'export:progress', cb: (p: ExportProgress) => void): () => void;
  /** An import's read moved on (BuilderApi.project.reviewContentImport and refreshPostImport, #3691). */
  on(channel: 'posts:readProgress', cb: (p: PostReadProgressEvent) => void): () => void;
  /** A publish to a hosting provider moved on to another stage (BuilderApi.project.hostingPublish, #2492). */
  on(channel: 'hosting:progress', cb: (p: HostingProgress) => void): () => void;
  /** A project ZIP file is being unpacked, sent as it starts and as its files are written (null: it finished, failed or was called off). */
  on(channel: 'projects:unpacking', cb: (u: Unpacking | null) => void): () => void;
  /** A project's files in the cloud only are being downloaded before it opens, sent as it starts and as they come (null: done, failed or called off). */
  on(channel: 'projects:downloading', cb: (d: Downloading | null) => void): () => void;
  /** A project of this computer's is opening from the folder named, however it was asked for (#1766). */
  on(channel: 'projects:opening', cb: (dir: string) => void): () => void;
  on(channel: 'runtime:status', cb: (s: RuntimeState) => void): () => void;
  /** Package work moved on (BuilderApi.project.reviewPackageChange, applyPackageChange, rollbackPackageChange, #4634). */
  on(channel: 'packages:progress', cb: (p: PackageChangeProgress) => void): () => void;
  /** A preview frame failed to load. `frame` is the frame's name, when the main process could tell which frame it was; a frame acts only on its own. */
  on(channel: 'preview:load-failed', cb: (failure: { url: string; frame?: string }) => void): () => void;
  /** A code workspace check moved on or ended (BuilderApi.project.runCheck). */
  on(channel: 'project-check:update', cb: (run: ProjectCheckRun) => void): () => void;
  on(channel: 'ai:event', cb: (e: AiEvent) => void): () => void;
  /**
   * History put a conversation's design on the site of opening `workspaceKey` (#5397), an Undo or Redo of a switch:
   * main opened that conversation, and the chat shows what main shows (ai.shownConversation).
   */
  on(channel: 'ai:followSite', cb: (followed: { workspaceKey: string }) => void): () => void;
  /** The editor's Appearance, when Settings saves a new one. */
  on(channel: 'appearance', cb: (appearance: Appearance) => void): () => void;
  /** The editor's language as saved, and the locale it reads in, when either changes (#4565). */
  on(channel: 'locale', cb: (state: EditorLanguageState) => void): () => void;
  /** A dictation model's status changed: a download's progress, its end, or why it stopped (#4535). */
  on(channel: 'dictation:models', cb: (change: DictationModelChange) => void): () => void;
  /** A dictation session's words, a slow-decode notice, or its end (#4535). */
  on(channel: 'dictation:event', cb: (event: DictationEvent) => void): () => void;
  /** The model bundled with the app changed: ready, warming up, or not available (#4996). */
  on(channel: 'ai:bundledModel', cb: (status: BundledModelStatus) => void): () => void;
  /** How far the whole-site draft under way has got (#5507). */
  on(channel: 'ai:personalizeProgress', cb: (progress: PersonalizeProgress) => void): () => void;
  /** What happens in the startup chat (#5337): a run's start, text, tool steps and end, or the conversation reset. */
  on(channel: 'ai:startupChat', cb: (event: StartupChatEvent) => void): () => void;
  /** The assistant's set_preview (#1405): change the preview controls, and answer with previewControlResult. */
  on(channel: 'preview-control:request', cb: (req: PreviewControlRequest) => void): () => void;
  /** A File menu command: confirm it with menuReceived(id); the same id may be offered again until then. `dir`: the
   *  project File → Open Recent opens (#4146). */
  on(channel: 'menu:command', cb: (command: { cmd: string; id: number; dir?: string }) => void): () => void;
  /** A View menu panel or mode choice, tagged with the project opening it was chosen for (#2889). */
  on(channel: 'menu:view-command', cb: (command: { action: ViewMenuAction; target: string }) => void): () => void;
  /** The app is about to leave the project (close, switch, close the window, quit): settle edits, then answer with leaveResult. */
  on(channel: 'lifecycle:request', cb: (req: { requestId: string }) => void): () => void;
  /** Edit → Undo or Redo, chosen from the menu or reached by its key (`fromKey`) when nothing on the page took the key. */
  on(channel: 'menu:history', cb: (e: { action: 'undo' | 'redo'; fromKey: boolean }) => void): () => void;
  /** Edit → Paste and Match Style: the Posts writer's own when it has the focus, the browser's anywhere else. */
  on(channel: 'menu:paste-plain', cb: () => void): () => void;
  /** F10, off macOS: open the application menu as the menu button does (#1355). */
  on(channel: 'menu:open', cb: () => void): () => void;
  /** A siteorigin:// link to ask the author about (#4578), offered again each time the editor says it is ready until answered. */
  on(channel: 'deep-link:request', cb: (prompt: DeepLinkPrompt) => void): () => void;
  /** Escape let go of while a frame on the page had focus: Design Variations steps out of an artboard's page on it (#5175). */
  on(channel: 'input:escape-up', cb: () => void): () => void;
  on(
    channel: 'input:key',
    /** `repeat`: the key is held down, and this press is its repeat. */
    cb: (k: { key: string; code?: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean; repeat?: boolean }) => void
  ): () => void;
  /** The host's live session changed: started, a guest joined or left, it dropped or came back, or it ended. */
  on(channel: 'live:state', cb: (state: LiveHostState) => void): () => void;
  /** A guest started waiting to join the live session. */
  on(channel: 'live:request', cb: (request: LiveJoinRequest) => void): () => void;
  /** A collaborator in the live session moved to another page or selection, or left. */
  on(channel: 'live:presence', cb: (presence: LivePresence) => void): () => void;
  /** The host's claim on the element it selected changed without its asking (#4647). */
  on(channel: 'live:element-lock', cb: (lock: LiveElementLock) => void): () => void;
  /** This app's place in another computer's live session changed: waiting, admitted, a new role, a drop, or an ending. */
  on(channel: 'remote:state', cb: (state: RemoteState) => void): () => void;
  /** The host's project changed, as guests are given it. */
  on(channel: 'remote:changed', cb: (change: { joinId: string; snapshot: LiveProjectSnapshot }) => void): () => void;
  /**
   * The host's preview changed: the canvas loads its page again. `revision` is the project revision a page loaded now
   * shows, as the host last said it (null before it said one).
   */
  on(channel: 'remote:reload', cb: (reload: { joinId: string; revision: number | null }) => void): () => void;
  /** Where the host and the other collaborators are. */
  on(channel: 'remote:presence', cb: (presence: RemotePresence) => void): () => void;
  /** This app's requests to the host's AI changed: access, a request's progress, or its end (#769). */
  on(channel: 'remote:ai', cb: (ai: RemoteAi) => void): () => void;
  /** The host's pinned notes changed, or whether guests may leave them. */
  on(channel: 'remote:notes', cb: (notes: { joinId: string; notes: GuestNotes }) => void): () => void;
  /** The host undid one of this app's changes in its live session (#2192), named as the host's History names it. */
  on(channel: 'remote:undone', cb: (undone: { joinId: string; label: string }) => void): () => void;
  /** This app's claim on the element it selected changed without its asking (#4647). */
  /** `change` null: the host forgot every claim, so the editor makes its own again. */
  on(channel: 'remote:element-lock', cb: (lock: { joinId: string; change: LockChanged | null }) => void): () => void;
  /** The shown project's pinned notes changed, or whether guests may leave them (#770). */
  on(channel: 'notes:changed', cb: (notes: NotesChangedEvent) => void): () => void;
  /** The personal component library changed outside the editor's own controls: an AI request saved to it (#1970). */
  on(channel: 'library:changed', cb: () => void): () => void;
  /** The window's previews no longer show reduced motion though it was on (#3491): a session that could not go on. */
  on(channel: 'preview:reduced-motion-lost', cb: () => void): () => void;
  previewControlResult(requestId: string, result: PreviewControlResult): void;
  /**
   * Show the window's previews of the site as a visitor who asks for reduced motion sees them, or as this computer's
   * setting says again (#3491). The author's view only: never saved, and nothing of it reaches the site. Answers whether
   * they show it now: false when it could not be turned on.
   */
  setPreviewReducedMotion(on: boolean): Promise<boolean>;
  /**
   * The palette the canvas previews a site with a dark palette in (`system` follows this computer), said whenever it
   * changes: the AI's layout checks, measured in the main process, show the page in the same one (#4279).
   */
  setPreviewScheme(scheme: PreviewSchemeChoice): void;
  /** One step of the editor's, for the app's trace on this computer (src/main/trace.ts): short text, never sent anywhere. */
  trace(area: string, message: string): void;
  /** The screen shown now listens for File menu commands (menu:command): one waiting for the editor is sent. */
  menuReady(): void;
  /** The File menu command `id` arrived, so the main process stops offering it. */
  menuReceived(id: number): void;
  /** Tell the main process the mounted editor's current panel and mode state for the View menu, or null when no editor is shown (#2889). */
  menuViewState(state: EditorViewMenuSnapshot | null): void;
  /** Tell the main process what is open over the screen, Welcome's or the editor's: a dialog acts on no menu command
   *  meanwhile, so the menu shows those commands unavailable (#4119), and the Command menu alone still takes View >
   *  Command Menu, which closes it (#4195). */
  menuDialogState(state: MenuDialogState): void;
  /**
   * Open the application menu under a point of the page, in CSS pixels (the menu button's bottom-left corner), on the
   * platforms that show the menu button rather than a menu bar (#1355). Resolves once the menu has closed.
   */
  popupMenu(at: { x: number; y: number }): Promise<void>;
  /** 'asking' while the author decides about a change that cannot be saved; then 'leave' or 'stay'. */
  leaveResult(requestId: string, answer: 'leave' | 'stay' | 'asking'): void;
  pathForFile(file: File): string;
}

/**
 * The development-only requests the end-to-end tests make in place of native save dialogs and window inspection
 * (`window.builderTest`): the main process answers them only in an unpackaged build.
 */
export interface BuilderTestApi {
  /** Build the static site to `dest`, as Export does once a folder or zip is chosen. */
  exportStatic(dest: string, format?: ExportFormat): Promise<ExportResult>;
  /** Export the project's source to `dest`, as Export does once a folder or zip is chosen. */
  exportSource(dest: string, format?: ExportFormat, options?: { publishedOnly?: boolean }): Promise<ExportResult>;
  /** Prepare the publication history (#1154), which has no window of its own yet. Its main-process shape. */
  preparePublication(): Promise<unknown>;
  /** The publication history's state. Its main-process shape. */
  publicationStatus(): Promise<unknown>;
  /** Render components as the component preview does, and measure them. */
  previewComponent(steps: ComponentPreviewStep[]): Promise<ComponentPreviewResult[]>;
  /** How many thumbnails the app has captured since it started. */
  thumbCaptures(): Promise<number>;
  /** The layout of a page at a width, as the inspector reads it. */
  inspectLayout(pageId: string, width: number): Promise<unknown>;
  /** Save a component as a package file at `dest`. */
  exportComponent(definitionId: string, dest: string): Promise<ComponentExportResult>;
  /** Import the component package at `path`, updating the project's own copy when `update`. */
  importComponent(path: string, update?: boolean): Promise<ComponentImportResult>;
}
