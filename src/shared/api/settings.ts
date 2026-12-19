/** The app's settings and recent projects, its AI providers, and what they describe. Part of `@shared/api`. */
import type { AiRouting, FrontierProvider } from '../ai-routing';
import type { ExternalEditor } from '../code-workspace';
import type { PaletteScheme } from '../color-scheme';
import type { AutoCompactSetting } from '../context-usage';
import type { DictationSettings } from '../dictation';
import type { EditorLanguage } from '../i18n/locales';
import type { LocalProviderSettings } from '../local';
import type { ShopifyBinding } from '../shopify/connection';
import type { ShortcutSettings } from '../shortcuts';
import type { ServiceCheck } from '../siteorigin-ai';
import type { ElementRef } from '../types';
import type { LocalWorkspaceState } from './project';

export type Appearance = 'system' | 'light' | 'dark';

/** `siteorigin`: the free tier SiteOrigin hosts (#3865), used without a key (shared/siteorigin-ai.ts). */
export type ProviderId = 'siteorigin' | 'openai' | 'anthropic' | 'local';

/** The providers a key can be saved for: the free SiteOrigin tier needs none. */
export type KeyProviderId = Exclude<ProviderId, 'siteorigin'>;

/** What a page measurement in the preview is limited to. */
export interface InspectLayoutOptions {
  /** Measure only these elements of the page and what is inside them (inspect_layout with refs). */
  targets?: ElementRef[];
  /** Include a bounded inventory of HTML tags in each target for a local page question. */
  markup?: boolean;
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
  /**
   * The products or collections chosen in the project, by their store IDs (at most SHOPIFY_LOOKUP_MAX), read so their
   * rows show them (#6870): `search` and `after` are then not used, and the answer has those the store still has, in
   * this order, and no next page.
   */
  ids?: string[];
}

/** The most IDs one lookup (ShopifyCatalogueRequest.ids) reads: a Product grid chooses at most 48 products. */
export const SHOPIFY_LOOKUP_MAX = 50;

/**
 * A product or collection of the store as the editor shows it (#3220, #6870): enough to choose and recognise it. `image`
 * is a small picture from Shopify's CDN (the only place the editor shows a store's pictures from), or null when it has
 * none; `price` is a product's lowest; `soldOut` marks a product the store has none of now.
 */
export interface ShopifyCatalogueItem {
  id: string;
  handle: string;
  title: string;
  image: string | null;
  price?: { amount: string; currencyCode: string } | null;
  soldOut?: true;
}

export type ShopifyCatalogueResult =
  /** `connectionId` is the store it came from; `cursor` is where the next page starts, or null for the last. */
  | { ok: true; connectionId: string; items: ShopifyCatalogueItem[]; cursor: string | null }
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
    /** A fixed editor chat starts on this device even while the model is temporarily unavailable. */
    editorModel?: import('../ai-students').LocalStudent | null;
    editorPrecision?: import('../editor-models').EditorPrecision;
    editorPerformance?: import('../editor-models').EditorPerformance;
    editorMemoryTarget?: import('../editor-models').EditorMemoryTarget;
    /** Allow private thinking for downloaded editor models, including when Automatic chooses them. */
    editorThinking?: boolean;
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
