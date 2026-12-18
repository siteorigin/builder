/** The AI chat: its context, messages, questions and steering. Part of `@shared/api`. */
import type { ChatScreenshot } from '../chat-screenshots';
import type { PaletteScheme } from '../color-scheme';
import type { SentCommentPin } from '../comment-pins';
import type { TurnModel } from '../turn-model';
import type { ElementRef, OwnerRef } from '../types';
import type { EditorDestination } from './editor';
import type { HelpSource } from '../help-docs/ref';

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

/** The edit target the author saw when leaving a draft. A reminder, never permission to send or to widen scope. */
export interface ChatDraftTarget {
  key: string;
  label: string;
  /** A draft in a new chat can outlive the design that was on the canvas when it was written. */
  designId?: string;
  /** A page or single selection the author can return to, if it still exists. */
  pageId?: string;
  selection?: ElementRef;
}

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
  /**
   * A failed change the turn later made after all (#6941): the ID of the step that made the same change to the same
   * target. The failed step then reads as tried again, not as a failure, unless the turn itself failed.
   */
  retriedBy?: string;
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
  /**
   * An issue that names part of the request still to do (a page not built, a link with nowhere to go, the run stopping
   * before the end), rather than a problem a check found in what was done: the card lists it under Not finished (#6772).
   */
  remaining?: boolean;
  /** Of what is still to do, why the run ended before it (a limit it reached), rather than a task left: said on its own. */
  stop?: boolean;
  /** The page a layout check measured, while it is a page of the site: the card opens it there (#6772). */
  pageId?: string;
  /** The width it measured the page at: a preview preset (`phone`, `tablet`, `desktop`, `wide`) or a width in pixels. */
  viewport?: string;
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
  /** Private generation included in outputTokens. Never contains the generated text. */
  reasoningTokens?: number;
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
    pendingLinks?: Array<{ route: string; pageId: string; nodeId: string; prop: string; itemId?: string; field?: string; query?: string }>;
    /** The turn was a read-only question: it read the site and could not change it. */
    ask?: boolean;
    /** Fields the AI located for the answer, each offered as "Open in inspector". */
    locations?: FieldLocation[];
    /**
     * The Studio Help sections the answer was given from (#5810): only sections the run read, never a search's results
     * or a link the model wrote. Each is a reference alone, looked up in the installed Help when it is shown.
     */
    helpSources?: HelpSource[];
    /** Try variations: the chats started for this request, in order, so the same comparison can be reopened. */
    variationIds?: string[];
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
  /**
   * Collections whose comments come to load from an address of the author's own (#5768, engine/comment-review.ts):
   * each collection by name, its provider, and those addresses whole.
   */
  comments?: { added: Array<{ collection: string; provider: string; hosts: string[] }> };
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
