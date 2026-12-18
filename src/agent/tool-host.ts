/**
 * What the assistant's tools reach the project and the editor through (ToolHost): the orchestrator gives each run one.
 */
import type { AssetRecord, ProjectState } from '@shared/types';
import type {
  ChatCopiedComponent,
  ChatGeneratedFile,
  ChatImageRef,
  ChatTextFile,
  InspectLayoutOptions,
  SavedComponent,
  SavedInsertPlace,
  SavedInsertResult,
  SaveToLibraryResult
} from '@shared/api';
import type { ApplyResult, EditOperation, ToolError } from '@shared/ops';
import type { FontsourceListing, LibraryFontRef } from '@catalogue/font-library';
import type { Diagnostic } from '@pipeline/validate';
import type { PaletteScheme } from '@shared/color-scheme';
import type { PerformanceStatus } from '@shared/performance';
import type { MacroMemory } from './macros';
import type { EndpointToolHost } from './endpoint-tools';
import type { ShopifyToolHost } from './shopify-tools';
import type { SourceToolHost } from './source-tools';
import type { SelectionTarget } from './selection';
import type { SectionRead } from './section-edit';
import type { DefinitionTarget } from './definition';
import type { VersionToolHost } from './version-tools';
import type { BriefWriteAllowance } from './brief-tools';
import type { TaskWriteAllowance } from './task-tools';
import type { NoteToolHost } from './note-tools';
import type { AuthorityGrants, RequestedScope } from './scope';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import type { PreviewControlResult, PreviewControlSettings } from '@shared/preview-control';
import type { LayoutOwner } from '@shared/collection-grant';
import type { AssetRemovalChoice } from './asset-removal';
import type { ReviewEditionManifest, ReviewPage, ReviewWidth } from '@shared/review-edition';
import type { WebPageReads } from './web-page-tool';
import type { SiteMapReads } from './site-map-tool';
import type { DownloadFormat } from '@shared/chat-downloads';
import type { ToolOutcome } from './result';
import type { WebsiteInspectionAnswer } from './website-tools';
import type { DescribeToolHost } from './describe-tool';
import type { VariationToolHost } from './variation-tool';
import type { CodeWriterHost } from './code-writer';
import type { ConsultToolHost } from './frontier-consult';

export interface ToolHost extends DescribeToolHost, VariationToolHost, CodeWriterHost, ConsultToolHost {
  state(): ProjectState;
  revision(): number;
  diagnostics(): Diagnostic[];
  /**
   * `grants`: what the calling tool may also change for a run limited to one page (see scope.ts), never set by the model.
   * `requested`: the scope the model asked for; one wider than the run's is refused, and a narrower one limits the call.
   */
  apply(
    operations: EditOperation[],
    expectedRevision: number,
    label: string,
    idempotencyKey: string,
    grants?: AuthorityGrants,
    requested?: RequestedScope
  ): Promise<{ ok: boolean; revision: number; results?: unknown[]; codeWarnings?: ApplyResult['codeWarnings']; error?: ToolError }>;
  compileAll(): Promise<Diagnostic[]>;
  /** What update_project_brief may do in this run: what the author's own message asked of the brief (#1407), or null. */
  briefWrite?(): BriefWriteAllowance | null;
  /** What update_project_tasks may do in this run: what the author's own message asked of the to-do list (#1928), or null. */
  taskWrite?(): TaskWriteAllowance | null;
  /** Whether this run may read the to-do list: never a live-session guest's (#1928). */
  tasksReadable?(): boolean;
  /**
   * Opens the groups of tools request_tools asks for (#2342), from the run's next step: each must be one the step offered.
   * Returns the tools each opened group brings, or why none was opened.
   */
  requestTools?(groups: string[]): { ok: true; opened: string[]; tools: string[] } | { ok: false; message: string };
  /** The current step offers only the basic creation fields, even if the next step opens more. */
  readonly basicComponent?: boolean;
  /**
   * `targets`: measure only these elements and what is inside them (see layout-targets.ts); omitted, the whole page.
   * `focus`: list only the findings on these elements (validate_project narrowed to them).
   */
  inspectLayout(pageId: string, width: number, opts?: InspectLayoutOptions): Promise<unknown>;
  /** Show and measure a component in isolated previews, step by step (see inspect_component). */
  inspectComponent?(steps: ComponentPreviewStep[], scheme?: PaletteScheme): Promise<ComponentPreviewResult[]>;
  /** A design edit stays on that component until the author widens its scope. */
  inspectionDefinition?(): string | undefined;
  /**
   * Make it my own (#3478): the theme component this run rebuilds as a design of the author's own (`sourceId`), and the
   * one new component it has built so far (`made`, which upsert_managed_component sets). That tool creates only that
   * one, recording where it came from, places nothing, and changes only it after.
   */
  rebuild?: { sourceId: string; made?: string };
  /** A text file the user attached to this request or an earlier one it hears (#1925), by its ID; null for any other. */
  attachedFile?(fileId: string): ChatTextFile | null;
  /**
   * Studio Help's two tools as the run's own lookup answers them (#5810, help-tools.ts createHelpLookup), with the
   * arguments as the model sent them. Absent where the run has no Help: read_builder_help then answers topics alone.
   */
  help?(name: string, rawArgs: string): Promise<ToolOutcome>;
  /** Read a web page the author named (#3270), in the room this step has left for it (WebRoom). Absent where a run may read none. */
  webPages?: WebPageReads;
  /** Map a site the author named (#3282), in the same room as its pages. Absent where a run may read none. */
  siteMaps?: SiteMapReads;
  /**
   * Open a public website's page for inspect_website (#3273): its design, and a picture of it for a model that can see
   * one; or why this request may not open it (an address the author did not write, one too many). Absent where the run
   * may open none (a collaborator's request, or no message naming a page).
   */
  inspectWebsite?(url: string): Promise<WebsiteInspectionAnswer>;
  /**
   * Keep a file for the author to save with this turn (#1926), its content already checked: the file as the turn will
   * name it, or why it can't be kept. Absent where a run can't make one.
   */
  makeDownload?(file: {
    name: string;
    format: DownloadFormat;
    content: string;
    bytes: number;
  }): { ok: true; file: ChatGeneratedFile } | { ok: false; message: string };
  /** `images`: library images offered as choices, already checked to be in the project. */
  /** `descriptions`: one line under each choice, aligned with `choices` (null where a choice has none). */
  ask(
    question: string,
    choices: string[],
    widenScope?: boolean,
    images?: ChatImageRef[],
    descriptions?: (string | null)[]
  ): Promise<string>;
  /**
   * Ask the author the app's own question (#1964, #1974), worded by a tool and never by the model, and wait for the
   * answer: the choice they picked, or what they typed. `detail` (what an endpoint save or test would write or send) is
   * shown whole beneath it. Their held edits are not saved while it waits. Without it an endpoint tool asks with `ask`.
   */
  confirm?(question: string, choices: string[], detail?: string): Promise<string>;
  /** On-device edits review the actual replacement plan before applying it. */
  reviewReplacement?(detail: string): Promise<boolean>;
  /** The project as this run started (#2838): where a library file it deletes was used before the run changed anything. */
  runStart?(): ProjectState;
  /** The author's answer about deleting each library file in use, asked in this run (#2838), kept for the rest of it. */
  assetRemovals?: Map<string, AssetRemovalChoice>;
  /** End the run once this call is answered, putting back everything it changed (#2838): `summary` says why. */
  revertRun?(summary: string): void;
  /**
   * What the author saved of their own while the question just answered waited (#1281), in their words, each once:
   * taken by the answer that tells the model.
   */
  authorEdits?(): string[];
  /**
   * Add a family from the font library as one of the run's own changes: one it ships (#2284), or one Fontsource lists
   * (#5569), by the ID it lists it under. Its files and licence land as the font picker adds them. The answer names the
   * family and stack the project now has for it, what landed, and what a static family arrived without (`note`).
   * Absent where the run can't add fonts (a question, a guest's request).
   */
  addLibraryFont?(
    ref: LibraryFontRef
  ): Promise<
    | { ok: true; family: string; stack: string; ops: EditOperation[]; revision: number; note?: string }
    | { ok: false; revision: number; error: ToolError }
  >;
  /**
   * Fontsource's families (#5569), to find one by the name the model gives: never sent to the model. `message` says why
   * they could not be had (offline, Fontsource down); `error` refuses a run that may not add a font, as addLibraryFont
   * would, before anything is asked of Fontsource. Present only beside addLibraryFont.
   */
  fontsourceFamilies?(): Promise<
    { ok: true; families: FontsourceListing[] } | { ok: false; message: string } | { ok: false; revision: number; error: ToolError }
  >;
  /**
   * Import the picture at a web address into the library (#3272) as one of the run's own changes, once the author allows
   * an address they did not write. `existing`: the library already had it, and nothing changed. `key`: the call, so a
   * call made again is answered once. Absent where the run can't add images (a question, a guest's request).
   */
  importImage?(image: RemoteImageRequest, key: string): Promise<ImportedImage | { ok: false; revision: number; error: ToolError }>;
  /** What the macro tools remember during a run. */
  macros?: MacroMemory;
  /** The last page read supplied to a local model in this request, if it may edit a section. */
  sectionRead?(): SectionRead | undefined;
  /** The focused validation menu omits filters and can also omit pagination. */
  readonly validationMenu?: 'summary' | 'paged';
  /** Augment page reads with a desktop preview measurement in a local Ask session. */
  readonly pageEvidence?: boolean;
  /** Extra on-device page evidence, including link destinations and the saved position of a section. */
  readonly deviceSections?: { canMove: boolean; sharedLinks?: boolean };
  /** The element a selection-scoped run is working on. */
  selection?(): SelectionTarget | null;
  /** The component design a run started limited to (see definition.ts), for its definition tools. */
  definitionTarget?(): DefinitionTarget | null;
  /** Whether the run is still limited to its selection: the user has not let it change more. */
  selectionLimited?(): boolean;
  /** Several layers are selected together (#2064): no one of them is the run's selection. */
  selectionGroup?(): boolean;
  /** Whether that selection is a part of a placement, or inside a component's design: neither may add a component. */
  selectionNarrow?(): boolean;
  /** Whether the run is still limited to one component's design. */
  componentLimited?(): boolean;
  /** The page the run is still limited to, and how it is named, or null once it may change more. */
  pageLimit?(): { pageId: string; label: string } | null;
  /** The post the run is limited to (sent from the Posts workspace), and how it is named, or null once it may change
   *  more: it then reads and writes that post alone. */
  entryLimit?(): { collectionId: string; entryId: string; label: string } | null;
  /** The collection layout the run is limited to (sent while it was open), and how it is named: it reads and writes
   *  only that layout. */
  layoutLimit?(): { owner: LayoutOwner; label: string } | null;
  /** Whether search_components lists other installed themes' components (#3800; see findsOtherThemes). Left out, it does. */
  findsOtherThemes?(): boolean;
  /** Does the author name this placement as a potential design reference? */
  designReference?(heading: unknown, projectName?: string): boolean;
  /** The share of a design reference's allowances this run's window takes (designReferenceScale); all of them when absent. */
  designScale?(): number;
  /** Whether the run may change the whole site (#1408): its collections' layouts are then its to read and change. */
  siteWide?(): boolean;
  /** Why these edits reach beyond what the run may change (its selection, page, post or layout), or null when they stay within it. */
  outsideReach?(operations: EditOperation[]): string | null;
  /** The pages that show this run's changes, as the preview check before it finishes would measure them (validate_project's preview). */
  changedPageIds?(): string[];
  /** Problems with the project's files on disk, such as image files missing from the project folder, looked for again. */
  fileDiagnostics?(): Promise<Diagnostic[]>;
  /** Starter contact values deliberately kept by the author in this workspace. */
  keptSampleContacts?(): readonly string[];
  /** What the last website export measured of each page's first visit (#1488), and whether the project changed since. */
  performance?(): PerformanceStatus | null;
  /** Aborted when the run is stopped. */
  signal?: AbortSignal;
  /** The project's external sources as the source tools read and test them (#680), ended with the run. */
  sources?: SourceToolHost;
  /** The site's own API endpoints as the endpoint tools read, write and test them (#1974), ended with the run. */
  endpoints?: EndpointToolHost;
  /** The site's Shopify store as the Shopify tools connect, read and install it (#3222), ended with the run. */
  shopify?: ShopifyToolHost;
  /** Change the editor's preview controls (set_preview); without it the tool says it cannot run. */
  controlPreview?(settings: PreviewControlSettings): Promise<PreviewControlResult>;
  /** Step the project's History for this run (step_history); without it the tool says it cannot run. */
  stepHistory?(direction: 'undo' | 'redo', steps: number): Promise<{ ok: boolean; revision: number; label?: string; error?: ToolError }>;
  /**
   * Save a named version of the site for this run (save_version, #1406): `now`, or queued to be saved once the run's
   * changes are kept (`after_changes`, #1947; `queued` in the answer). Without it the tool says it cannot run.
   */
  saveVersion?(
    name: string,
    when: 'now' | 'after_changes'
  ): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[]; queued?: boolean }>;
  /** The project's saved versions (list_versions, review_version, restore_version, #1947); without it those tools say they cannot run. */
  versions?: VersionToolHost['versions'];
  /** What restoring a saved version would change in the site now (review_version, restore_version). */
  reviewVersion?: VersionToolHost['reviewVersion'];
  /** Restore a saved version the author confirmed (restore_version); without it the tool says it cannot run. */
  restoreVersion?: VersionToolHost['restoreVersion'];
  /** The project's client review editions, newest first (list_review_editions, #1984); without it the tool says it cannot run. */
  reviewEditions?(): Promise<ReviewEditionManifest[]>;
  /**
   * Queue the client review edition this request asks for (capture_review_edition, #1984), captured once the run's
   * changes are kept: the pages and widths it will capture, or why it cannot. Without it the tool says it cannot run.
   */
  queueReviewEdition?(
    pages: ReviewPage[],
    widths: ReviewWidth[]
  ): Promise<{ ok: true; pages: ReviewPage[]; widths: ReviewWidth[] } | { ok: false; message: string }>;
  /**
   * The author's personal component library (#1970), as this request may list it: without Developer mode, none that
   * would bring code into the project. Absent where the library is not the request's to read (a guest's request).
   */
  savedComponents?(): Promise<SavedComponent[]>;
  /** Save a project component to the personal library (save_component_to_library); without it the tool says it cannot run. */
  saveToLibrary?(definitionId: string): Promise<SaveToLibraryResult>;
  /**
   * Insert a saved component at `place`, on `revision`, as one of the run's own changes (insert_saved_component); a
   * refusal of the run's (its scope, or a stop) is an error. `key`: the call, so a call made again is answered once.
   */
  insertSaved?(
    saved: { id: string; digest: string },
    place: SavedInsertPlace,
    revision: number,
    key: string
  ): Promise<
    | (SavedInsertResult & { stale?: boolean; rejected?: boolean; ops?: EditOperation[]; results?: unknown[]; revision?: number })
    | { ok: false; error: ToolError }
  >;
  /** The page the editor showed when the request was sent, for a section open_in_editor looks for (#1406). */
  shownPageId?(): string;
  /** The copied component the author attached to the request (#3476), which place_attached_component places; absent without one. */
  attachedComponent?(): ChatCopiedComponent | null;
  /** The pinned notes (list_notes, pin_note, resolve_notes, #2000), only for the author's own request that asks about them. */
  notes?: NoteToolHost;
  /** Whether the request asks for a section on that page alone ("on this page"), never one elsewhere. */
  onlyShownPage?(): boolean;
  /** Whether Developer mode is on for this run, for the code workspace and a code component open_in_editor opens (#1937). */
  developerMode?(): boolean;
  /** Whether the run is a live-session collaborator's (#769): it opens none of the project owner's own controls (#1964). */
  delegated?(): boolean;
}

/** A picture on the web to import (#3272): where it is, and what it is called and shows, when the model says. */
export interface RemoteImageRequest {
  url: string;
  fileName?: string;
  alt?: string;
}

export interface ImportedImage {
  ok: true;
  asset: AssetRecord;
  existing: boolean;
  ops: EditOperation[];
  revision: number;
}
