/**
 * The editor's requests to the main process (#4566): every channel the main process answers with `ipcMain.handle`, in
 * one place. Each names the BuilderApi method it answers (src/shared/api.ts), which gives the types of its arguments and
 * of its answer, and says how each argument is checked when it arrives.
 *
 * The three ends are held to it. The preload builds the bridge's methods from it (src/preload/bridge.ts), so a method
 * cannot call another's channel. The main process registers each handler against it (`handle()` in src/main/app/ipc/):
 * a handler that takes more than its checks prove, or answers with another type than its method's, fails the type
 * check. And every request is checked before its handler runs: one whose arguments are not what its method takes is
 * refused with an `IpcPayloadError`, and nothing of it happens.
 *
 * The checks are the boundary's: they prove each argument's kind (a string, a number, an object, one of some words),
 * not everything about it. A handler or the controller behind it still checks what an object holds before it uses it,
 * as the requests answered before #4566 did. An argument the controller checks in full itself, of whatever kind, is
 * `anything` here.
 */
import type { BuilderApi, BuilderTestApi } from './api';
import type { DarkColorValue } from './types';
import { parseHelpRef } from './help-docs/ref';
import { HELP_QUERY_MAX, HELP_SEARCH_LIMIT } from './help-docs/types';
import { localContextWindow } from './local';
import { EDITOR_MEMORY_TARGETS, EDITOR_PERFORMANCE, EDITOR_PRECISIONS } from './editor-models';
import { EDITOR_LANGUAGES, EDITOR_LOCALES, type EditorLocale } from './i18n/locales';
import { STOCK_ORIENTATIONS } from './stock-photos';
import { VIEW_AS_ROLES } from './view-as';

/** One argument's check: what the argument must be, as a refusal says it, and whether a value is that. */
export interface Arg<T, Optional extends boolean = boolean> {
  /** What the argument must be, after "must be": "a string", "an object or null". */
  readonly expects: string;
  /** Whether the argument may be left out: only the last arguments may. */
  readonly optional: Optional;
  is(value: unknown): value is T;
}

const arg = <T>(expects: string, is: (value: unknown) => value is T): Arg<T, false> => ({ expects, optional: false, is });

/** A string. */
export const str = arg('a string', (v): v is string => typeof v === 'string');
/** A number: a finite one, as JSON keeps it (never NaN or Infinity). */
export const num = arg('a number', (v): v is number => typeof v === 'number' && Number.isFinite(v));
/** A whole number, such as a revision. */
export const int = arg('a whole number', (v): v is number => Number.isSafeInteger(v));
/** True or false. */
export const bool = arg('true or false', (v): v is boolean => typeof v === 'boolean');
/** A plain object (not an array, not null): what it holds is the handler's to check. */
export const obj = arg('an object', (v): v is object => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
});
/** A list, of anything: what it holds is the handler's to check. */
export const list = arg('a list', (v): v is unknown[] => Array.isArray(v));
/** Whether every place in list `v` holds what `is` says: a hole in it too, which `every` would pass over. */
function each(v: unknown, is: (x: unknown) => boolean): v is unknown[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!is(v[i])) return false;
  return true;
}
/** A list of strings. */
export const strings = arg('a list of strings', (v): v is string[] => each(v, (s) => typeof s === 'string'));
/** Bytes. */
export const bytes = arg('bytes', (v): v is Uint8Array => v instanceof Uint8Array);
/** Anything at all: for an argument the handler, or the controller it goes to, checks in full itself. */
export const anything = arg('anything', (_v): _v is unknown => true);

/** One of these words (or numbers, or true or false). */
export function oneOf<const T extends readonly (string | number | boolean)[]>(...values: T): Arg<T[number], false> {
  const allowed = new Set<unknown>(values);
  return arg(`one of ${values.map((v) => JSON.stringify(v)).join(', ')}`, (v): v is T[number] => allowed.has(v));
}

/** What stopping an AI request does to its changes (StopMode). */
const stopMode = oneOf('undo', 'keep');

/** `a`, or null. */
export function nullable<T>(a: Arg<T, false>): Arg<T | null, false> {
  return arg(`${a.expects} or null`, (v): v is T | null => v === null || a.is(v));
}

/** `a`, or `b`. */
export function either<A, B>(a: Arg<A, false>, b: Arg<B, false>): Arg<A | B, false> {
  return arg(`${a.expects} or ${b.expects}`, (v): v is A | B => a.is(v) || b.is(v));
}

/** A list of `a`s. */
export function arrayOf<T>(a: Arg<T, false>): Arg<T[], false> {
  return arg(`a list, each ${a.expects}`, (v): v is T[] => each(v, (x) => a.is(x)));
}

/** A list of two: an `a`, then a `b`. */
export function pair<A, B>(a: Arg<A, false>, b: Arg<B, false>): Arg<[A, B], false> {
  return arg(`a list of ${a.expects} and ${b.expects}`, (v): v is [A, B] => Array.isArray(v) && v.length === 2 && a.is(v[0]) && b.is(v[1]));
}

/** `a`, that can be written as JSON as it is (no BigInt, no cycle): for what is kept on disk. */
export function saved<T>(a: Arg<T, false>): Arg<T, false> {
  return arg(`${a.expects}, that can be saved`, (v): v is T => {
    if (!a.is(v)) return false;
    try {
      JSON.stringify(v);
      return true;
    } catch {
      return false;
    }
  });
}

/** A plain object whose every value is `a`, under any names. */
export function recordOf<T>(a: Arg<T, false>): Arg<Record<string, T>, false> {
  return arg(`an object, each value ${a.expects}`, (v): v is Record<string, T> => obj.is(v) && Object.values(v).every((x) => a.is(x)));
}

/** A field that must be left out: of the other form of an object that is one form or another. */
export const absent: Arg<undefined, true> = { expects: 'left out', optional: true, is: (v): v is undefined => v === undefined };

/** `a`, which may be left out (or sent as undefined). */
export function opt<T>(a: Arg<T, false>): Arg<T | undefined, true> {
  return { expects: `${a.expects}, or left out`, optional: true, is: (v): v is T | undefined => v === undefined || a.is(v) };
}

/** The object a shape's fields make: a field whose check is optional may be left out. */
type Shaped<F extends Record<string, Arg<unknown>>> = {
  [K in keyof F as F[K] extends Arg<unknown, true> ? never : K]: F[K] extends Arg<infer T> ? T : never;
} & {
  [K in keyof F as F[K] extends Arg<unknown, true> ? K : never]?: F[K] extends Arg<infer T> ? T : never;
} extends infer O
  ? { [K in keyof O]: O[K] }
  : never;

/**
 * A plain object whose fields are each what `fields` says: for an object the handler reads fields of before anything
 * else checks it. Other fields are let through, as the handler's to ignore or check.
 */
export function shape<const F extends Record<string, Arg<unknown>>>(fields: F): Arg<Shaped<F>, false> {
  const entries = Object.entries(fields);
  return arg(
    `an object with ${entries.map(([k, a]) => `${k} (${a.expects})`).join(', ')}`,
    (v): v is Shaped<F> => obj.is(v) && entries.every(([k, a]) => a.is((v as Record<string, unknown>)[k]))
  );
}

type Args = readonly Arg<unknown>[];

/** The arguments a handler is given once `A` has checked them: a tuple, its optional checks' arguments optional. */
export type Checked<A extends Args> = A extends readonly [infer H, ...infer R extends Args]
  ? H extends Arg<infer T, true>
    ? [T?, ...Checked<R>]
    : H extends Arg<infer T, false>
      ? [T, ...Checked<R>]
      : never
  : [];

/** The methods the main process answers: BuilderApi's, and the end-to-end tests' (`window.builderTest`) as `test`. */
type Api = BuilderApi & { test: BuilderTestApi };
type Method = (...args: never[]) => unknown;

/** A method's path in Api: `'app.info'`, or `'popupMenu'` for one at the top. */
export type ApiPath = {
  [N in keyof Api & string]: Api[N] extends Method
    ? N
    : Api[N] extends object
      ? { [M in keyof Api[N] & string]: Api[N][M] extends Method ? `${N}.${M}` : never }[keyof Api[N] & string]
      : never;
}[keyof Api & string];

/** The method at a path as exposed to the renderer. */
type RendererMethod<P extends ApiPath> = P extends `${infer N extends keyof Api & string}.${infer M}`
  ? Api[N][M & keyof Api[N]]
  : Api[P & keyof Api];

/** A dropped File crosses this channel only as the path obtained from Electron by the preload. */
type FilePath<T> = T extends File ? string : T;
export type ApiMethod<P extends ApiPath> = P extends 'ai.choosePageFolder'
  ? RendererMethod<P> extends (...args: infer A) => infer R
    ? (...args: { [K in keyof A]: FilePath<A[K]> }) => R
    : never
  : RendererMethod<P>;

/** One channel: the method it answers, and its arguments' checks, in order. */
export interface Channel<P extends ApiPath = ApiPath, A extends Args = Args> {
  readonly api: P;
  readonly args: A;
}

const ch = <P extends ApiPath, const A extends Args>(api: P, ...args: A): Channel<P, A> => ({ api, args });

// The objects the main process reads fields of before anything else checks them, each field of its kind. What their
// fields hold in turn (an element reference, an operation) is still the handler's, or the engine's, to check.

/** An edit batch: its operations are each checked in full by the engine before anything of the batch is saved. */
const editBatch = shape({
  operations: list,
  expectedRevision: opt(int),
  label: opt(str),
  scope: opt(shape({ kind: oneOf('selection', 'page', 'component', 'site'), targetIds: strings }))
});
/** A live session, by the opening it was started in and its own ID (LiveRun). */
const liveRun = shape({ workspaceKey: str, runId: str });

/** A live page preview of a conversation branch's design (#5172, BranchPagePreviewRequest). */
const branchPagePreview = shape({
  source: either(
    shape({ conversationId: str, at: oneOf('head', 'base'), stateRef: absent }),
    shape({ stateRef: str, conversationId: absent, at: absent })
  ),
  page: nullable(either(shape({ pageId: str, route: absent }), shape({ route: str, pageId: absent }))),
  handle: opt(str)
});
/**
 * A page before and after a theme release (#6335) or a switch of theme (#6763), ThemeReleasePagesRequest: its operation
 * is checked as an edit's is.
 */
const themeReleasePages = shape({
  operation: shape({ type: oneOf('theme.refresh', 'theme.apply') }),
  revision: int,
  pageId: nullable(str)
});
/** History as the editor showed it (HistoryExpectation), with how many presses were sent together. */
const historyExpectation = shape({
  workspaceKey: str,
  revision: int,
  entryId: str,
  count: opt(arg('a count of one or more', (v): v is number => Number.isSafeInteger(v) && (v as number) >= 1))
});
/** A note as its author wrote it (NoteDraft): checked in full against NOTE_DRAFT_SCHEMA where it lands. */
const noteDraft = shape({
  text: str,
  pageId: opt(str),
  previewPath: opt(str),
  collectionId: opt(str),
  entryId: opt(str),
  target: opt(nullable(obj)),
  viewportWidth: opt(num)
});
/** What a post import keeps of a WordPress site's own settings, content and menus (PostImportChoices). */
const postImportChoices = shape({
  settings: opt(strings),
  content: opt(bool),
  menus: opt(
    shape({
      header: opt(str),
      footer: opt(str),
      languages: opt(arrayOf(shape({ language: str, header: opt(str), footer: opt(str) }))),
      store: opt(strings)
    })
  ),
  brandTokens: opt(bool),
  translations: opt(bool),
  keepPosts: opt(strings),
  keepPages: opt(strings),
  postsPage: opt(nullable(str)),
  convertFields: opt(strings),
  removeStarterContent: opt(bool),
  redirections: opt(strings)
});
/** What owns an element: a page, the shell, a component, a template or an archive (OwnerRef). */
const ownerRef = shape({ kind: oneOf('page', 'shell', 'component', 'template', 'archive'), id: str });
/** An element, by its owner and its place in it (ElementRef). */
const elementRef = shape({
  owner: ownerRef,
  instancePath: strings,
  nodeId: str,
  partId: opt(str),
  itemPath: opt(strings),
  slot: opt(str)
});
/** A path into a value: names and places in lists. */
const valuePath = arrayOf(either(str, num));
/** A path to a value an operation changes: 1 to 64 names and places in lists, as the engine takes it. */
const placePath = arg(
  'a path of 1 to 64 names and places',
  (v): v is Array<string | number> =>
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= 64 &&
    each(v, (x) => typeof x === 'string' || (Number.isSafeInteger(x) && (x as number) >= 0))
);
/** A value of an element, or of a component's definition, that an operation changes (ValuePlace). */
const valuePlace = either(shape({ owner: ownerRef, nodeId: str, path: placePath }), shape({ definitionId: str, path: placePath }));
/** One picture whose alt text a review found, by where it is placed (AltReview). */
const altReviewReason = { reason: oneOf('custom', 'missing'), alt: str } as const;
const altReview = either(
  either(
    shape({ owner: ownerRef, nodeId: str, path: valuePath, ...altReviewReason }),
    shape({ definitionId: str, path: valuePath, ...altReviewReason })
  ),
  shape({ collectionId: str, entryId: str, path: valuePath, ...altReviewReason })
);
/** An answer to Personalize with AI's brief (#4996), as long as the card lets it be (PERSONALIZE_ANSWER_MAX). */
const briefAnswer = arg('an answer of at most 400 characters', (v): v is string => typeof v === 'string' && v.length <= 400);
/** A contact detail given with Personalize with AI's brief (#5507), as long as the card lets it be (PERSONALIZE_CONTACT_MAX). */
const contactAnswer = arg('a contact detail of at most 200 characters', (v): v is string => typeof v === 'string' && v.length <= 200);
/** What Site details held for a contact detail given (#6974): at most as long as its longest, an address; null once changed. */
const contactBase = arg(
  'a contact detail of at most 300 characters, or null',
  (v): v is string | null => v === null || (typeof v === 'string' && v.length <= 300)
);
const contactBases = shape({ email: opt(contactBase), phone: opt(contactBase), address: opt(contactBase) });
/** What Site details held for each contact detail given, as Personalize last saw it (#6974). */
const seenDetail = arg('a contact detail of at most 300 characters', (v): v is string => typeof v === 'string' && v.length <= 300);
const contactSeen = shape({ email: opt(seenDetail), phone: opt(seenDetail), address: opt(seenDetail) });
/** Get started's record of a project (FirstStepsRecord): main reads its `hidden`; the editor reads it all back. */
const firstStepsRecord = shape({
  start: shape({
    themeId: str,
    colorIds: strings,
    colors: str,
    madeDark: arg('a dark palette', (v): v is Record<string, DarkColorValue> => obj.is(v)),
    pages: strings,
    heading: opt(shape({ pageId: str, nodeId: str, prop: str, value: str })),
    headings: strings,
    sampleContacts: opt(bool)
  }),
  previewed: opt(bool),
  online: opt(bool),
  outcome: opt(oneOf('exported', 'pushed', 'live')),
  folded: opt(bool),
  hidden: opt(bool),
  skipPage: opt(bool),
  skipContact: opt(bool),
  visitor: opt(
    shape({
      goal: opt(oneOf('contact', 'signup')),
      dismissed: opt(bool),
      rehearsed: opt(str),
      live: opt(shape({ contact: opt(str), signup: opt(str) })),
      confirmed: opt(recordOf(str))
    })
  )
});
/**
 * The editor's state of an opening, as much of it as changed (LocalWorkspaceState): checked in full, since it is merged
 * into what is kept on disk and given back to the editor as it was.
 */
const localWorkspaceState = shape({
  pageId: opt(str),
  viewport: opt(num),
  zoom: opt(either(num, oneOf('fit'))),
  leftTab: opt(str),
  rightTab: opt(str),
  leftWidth: opt(num),
  rightWidth: opt(num),
  aiOpen: opt(bool),
  chatDrafts: opt(recordOf(str)),
  chatDraftSettings: opt(
    recordOf(
      shape({
        mode: oneOf('edit', 'ask'),
        pageOnly: opt(oneOf(true)),
        target: opt(shape({ key: str, label: str, designId: opt(str), pageId: opt(str), selection: opt(elementRef) }))
      })
    )
  ),
  chatImages: opt(recordOf(strings)),
  chatTextFiles: opt(recordOf(arrayOf(shape({ id: str, name: str, text: str })))),
  chatSiteGrants: opt(recordOf(oneOf(true))),
  chatConversation: opt(str),
  chatMode: opt(oneOf('edit', 'ask')),
  keptSamples: opt(strings),
  keptPublicUrl: opt(nullable(shape({ url: str, live: str }))),
  keptSampleContent: opt(strings),
  sampleFixtures: opt(strings),
  pagePlaces: opt(recordOf(elementRef)),
  firstSteps: opt(firstStepsRecord),
  personalize: opt(
    shape({
      closed: opt(bool),
      drafted: opt(bool),
      doing: opt(briefAnswer),
      next: opt(briefAnswer),
      email: opt(contactAnswer),
      phone: opt(contactAnswer),
      address: opt(contactAnswer),
      contactBase: opt(contactBases),
      contactSeen: opt(contactSeen)
    })
  ),
  // Main's alone (#5341): taken by the first request to the assistant, or removed by dismissStartupBrief.
  startupBrief: absent,
  altReviews: opt(arrayOf(shape({ entryId: str, assetId: str, withId: str, review: arrayOf(altReview), picture: opt(str) })))
});
/** What the author asked the assistant about, and where (ChatContext). */
const chatContext = shape({
  pageId: str,
  pageTitle: str,
  selection: nullable(obj),
  selectionLabel: nullable(str),
  additionalSelections: opt(list),
  component: opt(shape({ id: str, name: str })),
  scope: opt(oneOf('selection', 'page', 'site')),
  post: opt(obj),
  template: opt(obj),
  seo: opt(obj),
  shownPageId: opt(str),
  viewport: num,
  assetIds: opt(strings),
  textFiles: opt(list),
  screenshots: opt(list),
  pins: opt(list),
  mentions: opt(list),
  copiedComponent: opt(obj),
  mode: opt(oneOf('edit', 'ask')),
  task: opt(oneOf('component', 'rebuild')),
  rebuild: opt(obj)
});
/** What a live session's guest asked the host's assistant about (LiveAiContext). */
const liveAiContext = shape({
  mode: opt(oneOf('edit', 'ask')),
  scope: oneOf('page', 'selection', 'site'),
  pageId: str,
  selection: nullable(obj),
  selectionLabel: opt(nullable(str)),
  additionalSelections: opt(list),
  viewport: num
});
/** A domain of a hosting target (HostingDomainRequest). */
const domainRequest = shape({ bindingId: str, name: str });
/** A new project, as the New project dialog asks for it (CreateProjectOptions). */
const createProject = shape({
  name: str,
  parentDir: str,
  folder: opt(str),
  starter: str,
  sampleImages: bool,
  themeId: opt(str),
  variation: opt(nullable(str)),
  redesign: opt(bool),
  redesignOpening: opt(str),
  attempt: opt(str),
  source: opt(str),
  wordpressStart: opt(str),
  // Checked in full by the controller (readStartupBrief), which refuses the project for one it can't keep.
  startupBrief: opt(obj)
});
/** One of the editor's locales (EditorLocale). */
const editorLocale = oneOf<EditorLocale[]>(...EDITOR_LOCALES.map((l) => l.code));
/** A Help section by its reference, never a path or an address (help-docs/ref.ts): which section has it is main's to say. */
const helpRef = arg('a Help section reference', (v): v is string => typeof v === 'string' && parseHelpRef(v) !== null);
/** The editor's ID for a Help search. */
const helpRequestId = arg('an ID of 1 to 100 characters', (v): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 100);
/** A Help search (HelpSearchRequest). */
const helpSearch = shape({
  requestId: helpRequestId,
  text: arg(
    `text of 1 to ${HELP_QUERY_MAX} characters, not blank`,
    (v): v is string => typeof v === 'string' && v.length <= HELP_QUERY_MAX && v.trim() !== ''
  ),
  locale: editorLocale,
  limit: opt(
    arg(
      `a whole number from 1 to ${HELP_SEARCH_LIMIT}`,
      (v): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= HELP_SEARCH_LIMIT
    )
  )
});
const editorTarget = oneOf('local-0.8b', 'local-2b', 'local-4b');
const editorPrecision = oneOf(...EDITOR_PRECISIONS);
/** A dictation model's quality tier (DictationTier). */
const dictationTier = oneOf('fast', 'balanced', 'best');
/** A Shopify store as the Shopify settings name it (ShopifyDraft). */
const shopifyDraft = shape({ mode: oneOf('mock', 'live'), shopDomain: str, publicToken: opt(str) });
/** A product or collection chosen from a Shopify store (ShopifyBinding). */
const shopifyBinding = shape({ kind: oneOf('product', 'collection'), connectionId: str, id: str, handle: str });
/** A hosting provider's site, folder or app (HostingTarget). */
const hostingTarget = shape({
  provider: oneOf('vercel', 'netlify', 'cloudflare', 'web-server'),
  accountId: str,
  accountName: opt(str),
  kind: oneOf('site', 'pages', 'worker', 'folder', 'app'),
  siteId: str,
  siteName: str,
  mode: oneOf('static', 'full'),
  connectionId: opt(str)
});
/** A web server's folder to publish to, and how to sign in to it (WebServerBindingRequest). */
const webServerBinding = shape({
  mode: oneOf('static', 'full'),
  protocol: oneOf('sftp', 'ftps'),
  host: str,
  port: opt(num),
  username: str,
  folder: str,
  appRoot: opt(str),
  publicUrl: str,
  auth: oneOf('password', 'key'),
  password: opt(str),
  privateKey: opt(str),
  passphrase: opt(str),
  trustedFingerprint: opt(str),
  makeFolder: opt(oneOf(true))
});
/** Which provider and model a message goes to (Recipient). */
const recipient = shape({
  provider: oneOf('siteorigin', 'openai', 'anthropic', 'local'),
  model: nullable(str),
  onDevice: opt(editorTarget),
  deviceAdvice: opt(oneOf('low', 'high')),
  deviceThinking: opt(oneOf(true)),
  localServer: opt(nullable(str)),
  auto: opt(oneOf(true)),
  routed: opt(oneOf(true))
});
/** Settings as much of them as change (SettingsPatch): each field of its kind, before anything is stopped for them. */
/** A typed context size Settings keeps (localContextWindow): any other is dropped when saved. */
const contextSize = arg('a context size of 1,024 to 10,000,000', (v): v is number => localContextWindow(v) !== null);
const settingsPatch = shape({
  appearance: opt(oneOf('system', 'light', 'dark')),
  language: opt(oneOf(...EDITOR_LANGUAGES)),
  developerMode: opt(bool),
  externalEditor: opt(obj),
  gitSnapshots: opt(bool),
  liveRelayUrl: opt(nullable(str)),
  shortcuts: opt(shape({ askAi: opt(str) })),
  dictation: opt(shape({ tier: opt(str), language: opt(str), vocabulary: opt(list), snippets: opt(list) })),
  ai: opt(
    shape({
      enabled: opt(bool),
      provider: opt(oneOf('siteorigin', 'openai', 'anthropic', 'local')),
      routing: opt(oneOf('automatic', 'fixed')),
      editorModel: opt(nullable(editorTarget)),
      editorPrecision: opt(editorPrecision),
      editorPerformance: opt(oneOf(...EDITOR_PERFORMANCE)),
      editorMemoryTarget: opt(oneOf(...EDITOR_MEMORY_TARGETS)),
      editorThinking: opt(bool),
      frontier: opt(nullable(oneOf('openai', 'anthropic'))),
      sendOnEnter: opt(bool),
      setupAcknowledged: opt(bool),
      askToKeepChanges: opt(bool),
      autoCompact: opt(nullable(oneOf(70, 80, 90, 'off'))),
      autoAltText: opt(nullable(shape({ provider: oneOf('siteorigin', 'openai', 'anthropic', 'local'), model: str, server: opt(str) }))),
      models: opt(shape({ siteorigin: opt(str), openai: opt(str), anthropic: opt(str), local: opt(str) })),
      local: opt(
        shape({
          baseURL: opt(str),
          allowRemote: opt(bool),
          toolMode: opt(oneOf('auto', 'native', 'constrained-json')),
          contextWindow: opt(nullable(contextSize)),
          modelsByServer: opt(recordOf(str))
        })
      )
    })
  )
});

const removableDownload = either(shape({ kind: oneOf('font'), id: str }), shape({ kind: oneOf('previews'), digest: str }));
const appDownload = either(shape({ kind: oneOf('tools') }), removableDownload);

/** Every channel the main process answers with `ipcMain.handle`, by its name on the wire. */
export const IPC = {
  'app:endPreviewFrame': ch('app.endPreviewFrame', str, nullable(str)),
  'app:info': ch('app.info'),
  'app:heldCopy': ch('app.heldCopy'),
  'app:catalogue': ch('app.catalogue'),
  'app:themeCatalogue': ch('app.themeCatalogue'),
  'app:searchDesigns': ch('app.searchDesigns', str, strings, oneOf('all', 'saved', 'installed'), opt(str)),
  'app:checkThemeCatalogue': ch('app.checkThemeCatalogue'),
  'app:welcomeShown': ch('app.welcomeShown'),
  'app:catalogueImage': ch('app.catalogueImage', str, opt(oneOf('open', 'gallery'))),
  'app:cataloguePreviews': ch('app.cataloguePreviews', str),
  'app:savedPreviews': ch('app.savedPreviews'),
  'app:savedFonts': ch('app.savedFonts'),
  'app:download': ch('app.download', appDownload),
  'app:cancelDownload': ch('app.cancelDownload', appDownload),
  'app:removeDownload': ch('app.removeDownload', removableDownload),
  'packs:preview': ch('app.packPreview', str, str, opt(str)),
  'packs:installFile': ch('app.installTheme'),
  'app:catalogueThemeRelease': ch('app.catalogueThemeRelease', shape({ theme: str, version: str, digest: str })),
  'app:installCatalogueTheme': ch(
    'app.installCatalogueTheme',
    shape({ requestId: str, theme: str, version: str, digest: str, ifMissing: opt(bool), update: opt(bool), guest: opt(bool) })
  ),
  'app:cancelCatalogueThemeInstall': ch('app.cancelCatalogueThemeInstall', str),
  'packs:remove': ch('app.removeTheme', str),
  'packs:reloadDev': ch('app.reloadDevThemes'),
  'app:getSettings': ch('app.getSettings'),
  'app:editorModels': ch('app.editorModels'),
  'app:changeEditorModel': ch(
    'app.changeEditorModel',
    editorTarget,
    oneOf('download', 'pause', 'reload', 'unload', 'remove'),
    editorPrecision
  ),
  'app:editorLocale': ch('app.editorLocale'),
  'app:gitRuntime': ch('app.gitRuntime'),
  'app:credentialProtection': ch('app.credentialProtection'),
  'app:liveRelayEnv': ch('app.liveRelayEnv'),
  'app:setCredentialProtection': ch('app.setCredentialProtection', bool),
  'dictation:status': ch('dictation.status'),
  'dictation:download': ch('dictation.download', dictationTier),
  'dictation:pause': ch('dictation.pause', dictationTier),
  'dictation:remove': ch('dictation.remove', dictationTier),
  'dictation:revealFolder': ch('dictation.revealFolder'),
  'dictation:openMicrophoneSettings': ch('dictation.openMicrophoneSettings'),
  'dictation:check': ch('dictation.check'),
  'dictation:start': ch('dictation.start', opt(shape({ previews: opt(bool), tier: opt(dictationTier) }))),
  'dictation:stop': ch('dictation.stop', int, oneOf('finish', 'discard')),
  'app:setSettings': ch('app.setSettings', settingsPatch),
  'app:openExternal': ch('app.openExternal', str),
  'app:answerDeepLink': ch('app.answerDeepLink', int, oneOf('confirm', 'cancel', 'dismiss')),
  'app:buildDetails': ch('app.buildDetails'),
  'app:showThemesFolder': ch('app.showThemesFolder'),
  'app:quit': ch('app.quit'),
  'app:recordShortcut': ch('app.recordShortcut', bool),
  'app:chooseExternalEditor': ch('app.chooseExternalEditor'),
  'edit:undo': ch('edit.undo'),
  'edit:redo': ch('edit.redo'),
  'edit:plainText': ch('edit.plainText'),
  'edit:webflowClipboard': ch('edit.webflowClipboard'),
  'edit:webflowStamp': ch('edit.webflowStamp'),
  'edit:pasteAndMatchStyle': ch('edit.pasteAndMatchStyle'),
  'dialogs:chooseFolder': ch('dialogs.chooseFolder', str, opt(str)),
  'dialogs:chooseTableFile': ch('dialogs.chooseTableFile'),
  'dialogs:chooseFigmaFile': ch('dialogs.chooseFigmaFile'),
  'dialogs:chooseTokenFile': ch('dialogs.chooseTokenFile'),
  // Studio Help (#5805): the installed documentation, read and searched on this computer with or without a project open.
  'help:list': ch('help.list', editorLocale),
  'help:read': ch('help.read', helpRef, editorLocale),
  'help:search': ch('help.search', helpSearch),
  'help:cancelSearch': ch('help.cancelSearch', helpRequestId),
  'figma:tokenStatus': ch('figma.tokenStatus'),
  'figma:setToken': ch('figma.setToken', nullable(str)),
  'figma:fetchFrame': ch('figma.fetchFrame', str, nullable(str), opt(str)),
  'figma:cancelFetch': ch('figma.cancelFetch'),
  'dialogs:defaultProjectsFolder': ch('dialogs.defaultProjectsFolder'),
  'projects:recents': ch('projects.recents'),
  'projects:recentChoices': ch('projects.recentChoices'),
  'projects:removeRecent': ch('projects.removeRecent', str),
  'projects:pinRecent': ch('projects.pinRecent', str, bool),
  'projects:create': ch('projects.create', createProject),
  'projects:checkCreateDestination': ch('projects.checkCreateDestination', str, str, opt(str), opt(str)),
  'projects:suggestRedesignFolder': ch('projects.suggestRedesignFolder', str, str, str),
  'projects:cancelCreate': ch('projects.cancelCreate', opt(str)),
  'projects:websiteTools': ch('projects.websiteTools', opt(str)),
  'projects:releaseWebsiteTools': ch('projects.releaseWebsiteTools', str),
  'projects:open': ch(
    'projects.open',
    opt(str),
    opt(shape({ folder: opt(bool), replaces: opt(str), separately: opt(str), dropped: opt(bool), recent: opt(bool), page: opt(str) }))
  ),
  'projects:chooseWordPress': ch('projects.chooseWordPress'),
  'projects:chooseWebsiteFolder': ch('projects.chooseWebsiteFolder'),
  'projects:discardWordPressStart': ch('projects.discardWordPressStart', str),
  'projects:keptPicture': ch('projects.keptPicture', str),
  'projects:recentPicture': ch('projects.recentPicture', str),
  'projects:cancelOpen': ch('projects.cancelOpen', opt(num)),
  'projects:interruptedUnpacks': ch('projects.interruptedUnpacks'),
  'projects:clearUnpack': ch('projects.clearUnpack', str),
  'projects:dismissUnpack': ch('projects.dismissUnpack', str),
  'projects:warm': ch('projects.warm', nullable(str)),
  'projects:trustAndOpen': ch('projects.trustAndOpen', str, opt(shape({ replaces: opt(str), projectId: opt(str), page: opt(str) }))),
  'projects:repair': ch('projects.repair', str, str),
  'projects:close': ch('projects.close'),
  'projects:duplicate': ch('projects.duplicate', obj),
  'projects:reveal': ch('projects.reveal', opt(str)),
  'project:snapshot': ch('project.snapshot'),
  'project:feed': ch('project.feed'),
  'project:resync': ch('project.resync'),
  'project:revision': ch('project.revision'),
  'project:reloadFromDisk': ch('project.reloadFromDisk'),
  'project:retrySave': ch('project.retrySave', str),
  'project:unfinishedSave': ch('project.unfinishedSave', str, int, bool),
  'project:settlePartialSave': ch('project.settlePartialSave', str),
  'project:chooseBackupFolder': ch('project.chooseBackupFolder', str),
  'project:setBackupSchedule': ch('project.setBackupSchedule', str, int, nullable(int)),
  'project:turnOffBackups': ch('project.turnOffBackups', str),
  'project:backUpNow': ch('project.backUpNow', str),
  'project:apply': ch(
    'project.apply',
    editBatch,
    opt(
      shape({
        label: opt(str),
        coalesceKey: opt(str),
        steps: opt(strings),
        opening: opt(str),
        viewAs: opt(oneOf(...VIEW_AS_ROLES)),
        preview: opt(str)
      })
    )
  ),
  'project:saveWhileAsking': ch(
    'project.saveWhileAsking',
    editBatch,
    shape({ runId: str, base: list, label: opt(str), opening: opt(str) })
  ),
  'project:previewRouteReady': ch('project.previewRouteReady', str, num),
  'project:warmPreviewRoute': ch('project.warmPreviewRoute', str),
  'project:setPreviewShopView': ch('project.setPreviewShopView', oneOf('samples', 'visitors')),
  'project:keepPage': ch('project.keepPage', str, obj),
  'project:keepPlace': ch('project.keepPlace', str, obj, obj),
  'project:mediaHosts': ch('project.mediaHosts', str),
  'project:mediaHostDiscover': ch('project.mediaHostDiscover', obj, str),
  'project:mediaHostCancel': ch('project.mediaHostCancel', opt(oneOf('discover', 'save', 'transfer'))),
  'project:mediaHostSave': ch('project.mediaHostSave', obj, str),
  'project:mediaHostRemove': ch('project.mediaHostRemove', obj, str),
  'project:mediaHostList': ch('project.mediaHostList', obj, str),
  'project:mediaHostCreateFolder': ch('project.mediaHostCreateFolder', obj, str),
  // The preload turns the files a page names into their paths (#4643); the controller checks the request in full.
  'project:mediaHostUpload': ch('project.mediaHostUpload', obj, str),
  'project:mediaHostReplace': ch('project.mediaHostReplace', obj, str),
  'project:mediaHostRename': ch('project.mediaHostRename', obj, str),
  'project:mediaHostDelete': ch('project.mediaHostDelete', obj, str),
  'project:mediaHostPreview': ch('project.mediaHostPreview', obj, str),
  'project:mediaHostPreviewEnd': ch('project.mediaHostPreviewEnd', str),
  // The Contributors dialog (#4344): the controller checks every object in full (shared/editorial/management.ts).
  'project:editorialContributors': ch('project.editorialContributors', str, opt(bool)),
  'project:editorialTargets': ch('project.editorialTargets', str),
  'project:editorialEnable': ch('project.editorialEnable', str),
  'project:editorialRebind': ch('project.editorialRebind', str),
  'project:editorialIssue': ch('project.editorialIssue', str, obj),
  'project:editorialReissue': ch('project.editorialReissue', str, obj),
  'project:editorialSetTrust': ch('project.editorialSetTrust', str, obj, obj),
  'project:editorialRevoke': ch('project.editorialRevoke', str, obj),
  'project:editorialCopyLink': ch('project.editorialCopyLink', str, obj),
  // The Review Inbox (#4345): the controller checks every object in full (shared/editorial/review.ts).
  'project:editorialReviewList': ch('project.editorialReviewList', str),
  'project:editorialReviewDetail': ch('project.editorialReviewDetail', str, obj),
  'project:editorialReviewMedia': ch('project.editorialReviewMedia', str, obj, str),
  'project:editorialReviewDecide': ch('project.editorialReviewDecide', str, obj),
  'project:setPackageRegistryConsent': ch('project.setPackageRegistryConsent', str, bool),
  'project:searchPackages': ch('project.searchPackages', str, str),
  'project:packageDetails': ch('project.packageDetails', str, str, opt(str)),
  'project:cancelPackageLookups': ch('project.cancelPackageLookups', str),
  'project:checkPackageUpdates': ch('project.checkPackageUpdates', str),
  'project:checkPackageAdvisories': ch('project.checkPackageAdvisories', str),
  'project:setPackageAdvisoryConsent': ch('project.setPackageAdvisoryConsent', str, bool),
  'project:cancelPackageChecks': ch('project.cancelPackageChecks', str),
  'project:checkResponsiveLayout': ch('project.checkResponsiveLayout', str, str),
  'project:cancelResponsiveLayout': ch('project.cancelResponsiveLayout', str),
  'project:packageUsage': ch('project.packageUsage', str, str),
  'project:codeIntel': ch('project.codeIntel', str, obj),
  'project:convertImage': ch(
    'project.convertImage',
    str,
    shape({ target: oneOf('image/avif', 'image/webp'), expected: shape({ file: str, hash: str }), opening: str })
  ),
  'project:starterPicture': ch('project.starterPicture', str, obj),
  'project:copy': ch('project.copy', str, either(str, strings), num, str),
  'project:copyComponent': ch('project.copyComponent', str, str),
  'project:pasteComponent': ch('project.pasteComponent', str, obj, str, num, opt(obj)),
  'project:undo': ch('project.undo', opt(historyExpectation), opt(historyExpectation)),
  'project:checkThemeSwitch': ch('project.checkThemeSwitch', str, str, num),
  'project:undoEntry': ch('project.undoEntry', str, str),
  'project:reviewAiTurn': ch('project.reviewAiTurn', str, str, opt(strings)),
  'project:aiTurnCaptures': ch('project.aiTurnCaptures', str, str),
  'project:revertAiTurn': ch('project.revertAiTurn', str, shape({ revision: num, history: str }), str, opt(strings)),
  'project:aiTurnChanges': ch('project.aiTurnChanges', str, str),
  'project:keepAiTurnChanges': ch('project.keepAiTurnChanges', str, nullable(strings), str, opt(str)),
  'project:redo': ch('project.redo', opt(historyExpectation)),
  'project:stepHistory': ch('project.stepHistory', str, oneOf('undo', 'redo'), shape({ revision: opt(int), count: opt(int) }), str),
  'project:reviewImport': ch('project.reviewImport', opt(strings), opt(oneOf('image', 'font', 'document', 'video', 'audio')), opt(bool)),
  'project:importAssets': ch(
    'project.importAssets',
    opt(strings),
    opt(oneOf('image', 'font', 'document', 'video', 'audio')),
    opt(
      shape({
        opening: str,
        files: arrayOf(shape({ path: str, fingerprint: str, webCopy: bool })),
        answering: opt(shape({ runId: str, questionId: str })),
        preview: opt(str)
      })
    )
  ),
  'project:stagePastedImages': ch('project.stagePastedImages', arrayOf(shape({ type: str, bytes })), opt(oneOf('chat', 'assets'))),
  'project:releasePastedImages': ch('project.releasePastedImages', str),
  'project:downloadImages': ch('project.downloadImages', str, strings),
  'project:searchStockPhotos': ch('project.searchStockPhotos', shape({ q: str, orientation: oneOf(...STOCK_ORIENTATIONS), page: int })),
  'project:stockPhotoThumbnail': ch('project.stockPhotoThumbnail', str),
  'project:cancelStockPhotos': ch('project.cancelStockPhotos'),
  'project:downloadStockPhoto': ch('project.downloadStockPhoto', str, str),
  'project:exportComponent': ch('project.exportComponent', str),
  'project:importComponent': ch('project.importComponent'),
  'project:savedComponents': ch('project.savedComponents', str),
  'project:saveComponentToLibrary': ch('project.saveComponentToLibrary', str, str, opt(str)),
  'project:removeSavedComponent': ch('project.removeSavedComponent', str, str),
  'project:restoreSavedComponent': ch('project.restoreSavedComponent', str, str),
  'project:savedComponentThumb': ch('project.savedComponentThumb', str, str),
  'project:renameSavedComponent': ch('project.renameSavedComponent', str, str, str),
  'project:exportSavedComponent': ch('project.exportSavedComponent', str, str),
  'project:insertSavedComponent': ch('project.insertSavedComponent', str, str, obj, str, num),
  'project:savedStyles': ch('project.savedStyles'),
  'project:saveStyleToLibrary': ch('project.saveStyleToLibrary', str, str),
  'project:saveColorSchemeToLibrary': ch('project.saveColorSchemeToLibrary', str, str, num),
  'project:updateSavedColorScheme': ch('project.updateSavedColorScheme', str, str, num),
  'project:renameSavedStyle': ch('project.renameSavedStyle', str, str),
  'project:removeSavedStyle': ch('project.removeSavedStyle', str),
  'project:reviewContentImport': ch(
    'project.reviewContentImport',
    str,
    shape({ collectionId: nullable(str), pages: opt(bool) }),
    either(either(shape({ path: str }), shape({ choose: oneOf('file', 'folder') })), shape({ url: str })),
    opt(str)
  ),
  'project:chooseImportSite': ch('project.chooseImportSite', str, str, str, opt(str)),
  'project:unlockBackup': ch('project.unlockBackup', str, str, str, opt(str)),
  'project:forgetBackupPassword': ch('project.forgetBackupPassword', str),
  'project:refreshPostImport': ch(
    'project.refreshPostImport',
    str,
    str,
    strings,
    opt(oneOf('skip', 'update')),
    opt(either(bool, oneOf('replace'))),
    opt(strings),
    opt(strings),
    opt(postImportChoices)
  ),
  'project:commitPostImport': ch('project.commitPostImport', str, str, bool, opt(oneOf('skip', 'update')), opt(postImportChoices)),
  'project:reviewPostImportKeep': ch('project.reviewPostImportKeep', str, str, strings, opt(strings)),
  'project:comparePostImport': ch('project.comparePostImport', str, str, str, strings),
  'project:comparePageImport': ch('project.comparePageImport', str, str, str, strings),
  'project:cancelPostImport': ch('project.cancelPostImport', str),
  'project:stopPostRead': ch('project.stopPostRead', str),
  'project:exportCollectionCsv': ch('project.exportCollectionCsv', str, str),
  // A collection's records whose pictures are downloaded as they land (#5394): the table the review read, and its choices.
  'project:importRecords': ch(
    'project.importRecords',
    shape({
      opening: str,
      requestId: str,
      collectionId: str,
      table: shape({ name: str, format: oneOf('csv', 'json'), columns: strings, rows: arrayOf(list), rowNumbers: opt(arrayOf(int)) }),
      mapping: arrayOf(nullable(str)),
      existing: oneOf('skip', 'update'),
      newStatus: oneOf('draft', 'published'),
      matchItems: bool,
      expectedRevision: int,
      label: str
    })
  ),
  'project:cancelRecordImport': ch('project.cancelRecordImport', str),
  'project:fontFile': ch('project.fontFile', str, str),
  'project:themeFontFace': ch('project.themeFontFace', str, str, obj),
  'project:fontTypography': ch('project.fontTypography', str, str),
  'project:addLibraryFont': ch('project.addLibraryFont', anything, str),
  'project:fontLibraryPreview': ch('project.fontLibraryPreview', anything, opt(str)),
  'project:fontsourceFamilies': ch('project.fontsourceFamilies'),
  'project:testSource': ch('project.testSource', obj, str),
  'project:saveSource': ch('project.saveSource', obj, str, nullable(str)),
  'project:syncSource': ch('project.syncSource', str, str, opt(str)),
  // A draft action: what the request holds is checked in full by draftRequestOf (src/main/sources/draft-editing.ts).
  'project:sanityDraft': ch('project.sanityDraft', str, anything, str),
  'project:sourceSecretNames': ch('project.sourceSecretNames', str),
  'project:setSourceSecret': ch('project.setSourceSecret', str, nullable(str), str),
  'project:sourceSecretLinks': ch('project.sourceSecretLinks', str),
  'project:linkSourceSecret': ch('project.linkSourceSecret', str, nullable(str), str),
  'project:webCopyPlan': ch('project.webCopyPlan', str),
  'project:makeWebCopy': ch('project.makeWebCopy', str, shape({ replace: bool, opening: str })),
  'project:editImage': ch('project.editImage', str, obj),
  'project:locateEditSource': ch('project.locateEditSource', str, obj),
  'project:photoMetadata': ch('project.photoMetadata', str),
  'project:locateAsset': ch('project.locateAsset', str, opt(str)),
  'project:regenerateAssetCopies': ch('project.regenerateAssetCopies', str),
  'project:listEndpoints': ch('project.listEndpoints', str),
  'project:readEndpoint': ch('project.readEndpoint', str, str),
  'project:saveEndpoint': ch('project.saveEndpoint', str, str, str, str),
  'project:createEndpoint': ch('project.createEndpoint', str, oneOf('ts', 'js'), str),
  'project:deleteEndpoint': ch('project.deleteEndpoint', str, str, str),
  'project:staticExportEndpoints': ch('project.staticExportEndpoints', str),
  'project:publicEnv': ch('project.publicEnv', str),
  'project:sendEndpointRequest': ch(
    'project.sendEndpointRequest',
    shape({
      method: oneOf('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'),
      path: str,
      headers: opt(arrayOf(pair(str, str))),
      body: opt(str)
    }),
    str,
    opt(str)
  ),
  'project:stopEndpointRequest': ch('project.stopEndpointRequest', opt(str)),
  'project:shopifyCatalogue': ch(
    'project.shopifyCatalogue',
    shape({ kind: oneOf('product', 'collection'), search: opt(str), after: opt(nullable(str)), ids: opt(arrayOf(str)) }),
    str,
    opt(str)
  ),
  'project:stopShopifyCatalogue': ch('project.stopShopifyCatalogue', str),
  'project:shopifyCatalogueCount': ch('project.shopifyCatalogueCount', str, opt(str)),
  'project:endpointEnvironment': ch('project.endpointEnvironment', str),
  'project:changeEndpointVariable': ch('project.changeEndpointVariable', obj, str),
  'project:reloadEndpointEnvironment': ch('project.reloadEndpointEnvironment', str),
  'project:shopifyStatus': ch('project.shopifyStatus', str),
  'project:shopifyTest': ch('project.shopifyTest', shape({ draft: opt(shopifyDraft) }), str),
  'project:shopifyCancel': ch('project.shopifyCancel'),
  'project:shopifySave': ch('project.shopifySave', shape({ draft: shopifyDraft }), str),
  'project:shopifyDisconnect': ch('project.shopifyDisconnect', shape({ connectionId: str, endpoints: bool }), str),
  'project:shopifyInstallEndpoints': ch('project.shopifyInstallEndpoints', shape({ connectionId: str, privateToken: opt(str) }), str),
  'project:shopifySetPrivateToken': ch('project.shopifySetPrivateToken', shape({ connectionId: str, privateToken: nullable(str) }), str),
  'project:shopifyAllowDemo': ch('project.shopifyAllowDemo', bool, str),
  'project:shopifyRemap': ch('project.shopifyRemap', shape({ connectionId: str, place: valuePlace, from: shopifyBinding, id: str }), str),
  'project:checkEndpoint': ch('project.checkEndpoint', str, oneOf('ts', 'js'), nullable(strings)),
  'project:storage': ch('project.storage', str),
  'project:reclaimStorage': ch('project.reclaimStorage', str, str),
  'project:saveVersion': ch('project.saveVersion', str, str, opt(num)),
  'project:reviewVersion': ch('project.reviewVersion', str, str),
  'project:versionDiff': ch('project.versionDiff', str, str, str),
  'project:cancelVersionDiffs': ch('project.cancelVersionDiffs', str),
  'project:prepareSavedVersionPage': ch('project.prepareSavedVersionPage', str, nullable(str), str),
  'project:prepareBranchPagePreview': ch('project.prepareBranchPagePreview', branchPagePreview, str),
  'project:releaseBranchPagePreview': ch('project.releaseBranchPagePreview', str, str),
  'project:prepareThemeReleasePages': ch('project.prepareThemeReleasePages', themeReleasePages, str),
  'project:reviewVariation': ch('project.reviewVariation', str, str, str),
  'project:checkVariation': ch(
    'project.checkVariation',
    shape({ conversationId: str, into: str, head: str, revision: int }),
    obj,
    str,
    str
  ),
  'project:adoptVariation': ch(
    'project.adoptVariation',
    shape({ conversationId: str, into: str, head: str, revision: int }),
    obj,
    str,
    str
  ),
  'project:restoreVersion': ch('project.restoreVersion', str, num, obj, str),
  'project:restoreVersionItem': ch(
    'project.restoreVersionItem',
    str,
    int,
    shape({ path: str, current: nullable(str), replace: opt(bool), designOwner: opt(nullable(str)) }),
    str
  ),
  'project:renameVersion': ch('project.renameVersion', str, str, str),
  'project:pinVersion': ch('project.pinVersion', str, bool, str),
  'project:deleteVersion': ch('project.deleteVersion', str, str),
  'project:exportSource': ch(
    'project.exportSource',
    opt(oneOf('folder', 'zip')),
    opt(shape({ workspaceKey: str, brief: bool, tasks: bool })),
    opt(shape({ publishedOnly: opt(bool), lockDesign: opt(bool) }))
  ),
  'project:exportStatic': ch(
    'project.exportStatic',
    opt(oneOf('folder', 'zip')),
    opt(strings),
    opt(str),
    opt(shape({ cloudflarePages: opt(bool) }))
  ),
  'project:stopExport': ch('project.stopExport', str),
  'project:recheckExportPages': ch('project.recheckExportPages', str),
  'project:hostingStatus': ch('project.hostingStatus'),
  'project:hostingConnect': ch('project.hostingConnect', oneOf('cloudflare', 'vercel', 'netlify', 'web-server'), str, opt(str)),
  'project:hostingDisconnect': ch('project.hostingDisconnect', oneOf('cloudflare', 'vercel', 'netlify', 'web-server'), opt(str)),
  'project:hostingConnectionUsers': ch('project.hostingConnectionUsers', oneOf('cloudflare', 'vercel', 'netlify', 'web-server'), str),
  'project:hostingSignIn': ch('project.hostingSignIn', oneOf('cloudflare', 'vercel', 'netlify', 'web-server'), opt(obj)),
  'project:hostingSignInCancel': ch('project.hostingSignInCancel'),
  'project:hostingListSites': ch('project.hostingListSites', oneOf('cloudflare', 'vercel', 'netlify', 'web-server'), opt(str)),
  'project:hostingCreateSite': ch(
    'project.hostingCreateSite',
    oneOf('cloudflare', 'vercel', 'netlify', 'web-server'),
    str,
    opt(str),
    opt(oneOf('site', 'folder', 'pages', 'worker', 'app')),
    opt(str)
  ),
  'project:hostingBinding': ch('project.hostingBinding', opt(oneOf('static', 'full'))),
  'project:hostingSetBinding': ch(
    'project.hostingSetBinding',
    nullable(hostingTarget),
    opt(shape({ replaceLive: opt(str), onlyUnboundIn: opt(str) }))
  ),
  'project:hostingDetectLinks': ch('project.hostingDetectLinks', oneOf('static', 'full'), opt(oneOf('cloudflare', 'netlify', 'vercel'))),
  'project:hostingProductionUrl': ch('project.hostingProductionUrl', opt(str)),
  'project:hostingVisitorAccess': ch('project.hostingVisitorAccess', oneOf('static', 'full'), str),
  'project:hostingSetWebServer': ch('project.hostingSetWebServer', webServerBinding),
  'project:hostingBrowseWebServer': ch(
    'project.hostingBrowseWebServer',
    shape({
      mode: opt(oneOf('static', 'full')),
      protocol: oneOf('sftp', 'ftps'),
      host: str,
      port: opt(num),
      username: str,
      auth: oneOf('password', 'key'),
      password: opt(str),
      privateKey: opt(str),
      passphrase: opt(str),
      directory: opt(str),
      trustedFingerprint: opt(str)
    })
  ),
  'project:hostingTrustServer': ch('project.hostingTrustServer', str, str),
  'project:hostingConfirmWebServerApp': ch('project.hostingConfirmWebServerApp', str, str),
  'project:hostingPublish': ch('project.hostingPublish', obj),
  'project:hostingCancel': ch('project.hostingCancel', str),
  'project:hostingDiscardPreview': ch('project.hostingDiscardPreview', obj),
  'project:hostingDestinations': ch('project.hostingDestinations'),
  'project:hostingChangeDestination': ch('project.hostingChangeDestination', obj),
  'project:hostingRestartApp': ch('project.hostingRestartApp', obj),
  'project:hostingCheckLive': ch('project.hostingCheckLive', str),
  'project:hostingDeployments': ch('project.hostingDeployments', str),
  'project:hostingRollback': ch('project.hostingRollback', obj),
  'project:publishingFormer': ch('project.publishingFormer'),
  'project:publishingAdopt': ch('project.publishingAdopt', obj),
  'project:hostingEnv': ch('project.hostingEnv', str),
  'project:hostingSetEnv': ch('project.hostingSetEnv', obj),
  'project:hostingRemoveEnv': ch('project.hostingRemoveEnv', obj),
  'project:hostingPublishScripts': ch('project.hostingPublishScripts'),
  'project:hostingSetPublishHooks': ch(
    'project.hostingSetPublishHooks',
    shape({
      mode: oneOf('static', 'full'),
      bindingId: str,
      hooks: shape({ beforePublish: strings, afterPublish: strings })
    })
  ),
  'project:hostingDomains': ch('project.hostingDomains', str),
  'project:hostingAddDomain': ch('project.hostingAddDomain', shape({ bindingId: str, name: str, www: opt(bool), replace: opt(str) })),
  'project:hostingCheckDomain': ch('project.hostingCheckDomain', domainRequest),
  'project:hostingDomainDns': ch('project.hostingDomainDns', domainRequest),
  'project:hostingDnsManager': ch('project.hostingDnsManager', strings),
  'project:hostingRemoveDomain': ch(
    'project.hostingRemoveDomain',
    shape({ bindingId: str, name: str, restore: opt(bool), confirm: opt(str) })
  ),
  'project:gitRemoteStatus': ch('project.gitRemoteStatus'),
  'project:gitRemoteConnect': ch('project.gitRemoteConnect', obj),
  'project:gitRemoteDisconnect': ch('project.gitRemoteDisconnect'),
  'project:gitRemoteSetScheduled': ch('project.gitRemoteSetScheduled', shape({ bindingId: str, on: bool })),
  'project:gitRemoteCheck': ch('project.gitRemoteCheck', str, opt(shape({ background: opt(bool) }))),
  'project:gitRemotePublish': ch('project.gitRemotePublish', obj),
  'project:gitRemotePull': ch('project.gitRemotePull', obj),
  'project:gitRemoteCancel': ch('project.gitRemoteCancel'),
  'project:gitPublicationAuthor': ch('project.gitPublicationAuthor'),
  'project:gitSetPublicationAuthor': ch('project.gitSetPublicationAuthor', obj),
  'project:reviewEditions': ch('project.reviewEditions'),
  'project:captureReviewEdition': ch(
    'project.captureReviewEdition',
    shape({
      routes: strings,
      widths: opt(arrayOf(shape({ label: str, width: num }))),
      id: opt(str),
      drafts: opt(strings),
      draftEntries: opt(strings),
      round: opt(str),
      note: opt(str),
      designSeen: opt(num)
    })
  ),
  'project:stopReviewCapture': ch('project.stopReviewCapture', str),
  'project:exportReviewSheet': ch('project.exportReviewSheet', str),
  'project:deleteReviewEdition': ch('project.deleteReviewEdition', str, str),
  'project:retryPreview': ch('project.retryPreview', opt(num)),
  'project:prepareComponentPreview': ch('project.prepareComponentPreview', anything),
  'project:releaseComponentPreview': ch('project.releaseComponentPreview', str),
  'project:componentThumb': ch('project.componentThumb', str, str, opt(str), opt(recordOf(str))),
  'project:repairDependencies': ch('project.repairDependencies'),
  'project:packages': ch('project.packages'),
  'project:reviewPackageChange': ch(
    'project.reviewPackageChange',
    either(
      either(shape({ add: str, remove: absent, update: absent }), shape({ remove: str, add: absent, update: absent })),
      shape({ update: arrayOf(str), add: absent, remove: absent })
    ),
    str,
    str
  ),
  'project:applyPackageChange': ch('project.applyPackageChange', str, str, str),
  'project:rollbackPackageChange': ch('project.rollbackPackageChange', str, str, str),
  'project:cancelPackageChange': ch('project.cancelPackageChange', str, opt(str)),
  'project:readSource': ch('project.readSource', str),
  'project:generatedSource': ch('project.generatedSource', oneOf('page', 'component'), str),
  'project:restoreGenerated': ch('project.restoreGenerated', str),
  'project:resolveConflict': ch(
    'project.resolveConflict',
    str,
    oneOf('keep', 'remove', 'restore', 'convert', 'merge'),
    opt(shape({ expect: opt(str), opening: opt(str), content: opt(str) }))
  ),
  'project:compareConflict': ch('project.compareConflict', str),
  'project:compareCloudCopy': ch('project.compareCloudCopy', str),
  'project:resolveCloudCopy': ch('project.resolveCloudCopy', str, oneOf('original', 'copy'), shape({ expect: opt(str), opening: str })),
  'project:readSavedCopy': ch('project.readSavedCopy', str),
  'project:dismissSavedCopy': ch('project.dismissSavedCopy', str),
  'project:restoreSavedCopy': ch('project.restoreSavedCopy', str),
  'project:unlock': ch('project.unlock'),
  'project:missingTheme': ch('project.missingTheme', str, opt(bool)),
  'project:installMissingTheme': ch(
    'project.installMissingTheme',
    str,
    shape({ requestId: str, version: str, digest: str, update: opt(bool) })
  ),
  'project:setEditingMode': ch('project.setEditingMode', str, oneOf('content', 'full')),
  'project:setPublishPostsLive': ch('project.setPublishPostsLive', str, bool),
  'project:setProjectName': ch('project.setProjectName', str, str),
  'project:saveLocalState': ch('project.saveLocalState', saved(localWorkspaceState), str),
  'project:dismissStartupBrief': ch('project.dismissStartupBrief', str),
  'project:keptDrafts': ch('project.keptDrafts', str),
  'project:keepDraft': ch('project.keepDraft', str, shape({ id: str, kind: str, seq: num, at: num, data: anything })),
  'project:dropDraft': ch('project.dropDraft', str, str, opt(num)),
  'project:validateSource': ch('project.validateSource', str, opt(obj)),
  'project:flush': ch('project.flush', opt(str)),
  'project:draftCopies': ch('project.draftCopies', str),
  'project:keepDraftCopies': ch(
    'project.keepDraftCopies',
    str,
    str,
    num,
    arrayOf(shape({ key: str, label: str, text: str, base: str, revision: num, at: num }))
  ),
  'project:codeFiles': ch('project.codeFiles', str),
  'project:readCodeFile': ch('project.readCodeFile', str, str),
  'project:saveCodeFile': ch('project.saveCodeFile', str, str, str, str),
  'project:createCodeFile': ch('project.createCodeFile', str, str),
  'project:renameCodeFile': ch('project.renameCodeFile', str, str, str, str),
  'project:deleteCodeFile': ch('project.deleteCodeFile', str, str, str),
  'project:openInEditor': ch('project.openInEditor', str, obj),
  'project:runCheck': ch('project.runCheck', str, oneOf('svelte', 'test')),
  'project:stopCheck': ch('project.stopCheck', str, str),
  'project:checks': ch('project.checks', str),
  'project:previewLog': ch('project.previewLog', str, num),
  'ai:providers': ch('ai.providers'),
  'ai:setKey': ch('ai.setKey', oneOf('openai', 'anthropic', 'local'), nullable(str)),
  'ai:connect': ch('ai.connect', oneOf('openai', 'anthropic'), str, opt(str)),
  'ai:test': ch('ai.testProvider', oneOf('siteorigin', 'openai', 'anthropic', 'local'), opt(str), opt(str)),
  'ai:localModels': ch('ai.localModels'),
  'ai:localContext': ch('ai.localContext', str),
  'ai:conversations': ch('ai.conversations', opt(shape({ design: opt(bool) }))),
  'ai:newConversation': ch('ai.newConversation'),
  'ai:openConversation': ch('ai.openConversation', str, opt(shape({ adopt: opt(bool), keepSite: opt(bool) }))),
  'ai:readConversation': ch('ai.readConversation', str, str),
  'ai:shownConversation': ch('ai.shownConversation', str),
  'ai:renameConversation': ch('ai.renameConversation', str, str, str),
  'ai:deleteConversation': ch('ai.deleteConversation', str, str, opt(bool)),
  'ai:designsLost': ch('ai.designsLost', nullable(str), str),
  // The organization's own checks are main's: normalizeOrganization reads it in full.
  'ai:organizeConversations': ch('ai.organizeConversations', obj, int, str),
  'ai:clearHistory': ch('ai.clearHistory', opt(str), opt(strings)),
  'ai:compactConversation': ch('ai.compactConversation', str, str),
  // The options' own checks are the store's too: readForkOptions reads them in full.
  'ai:forkConversation': ch(
    'ai.forkConversation',
    str,
    str,
    opt(shape({ throughMessageId: opt(str), title: opt(str), requireDesign: opt(bool) }))
  ),
  'ai:forkPoints': ch('ai.forkPoints', str, str),
  'ai:send': ch('ai.send', str, chatContext, opt(str), opt(recipient)),
  'ai:tryVariations': ch('ai.tryVariations', str, chatContext, oneOf(2, 3), opt(str), opt(recipient)),
  'ai:branchDirections': ch('ai.branchDirections', str, str, str, strings, opt(recipient)),
  'ai:chooseTextFiles': ch('ai.chooseTextFiles'),
  'ai:choosePageFolder': ch('ai.choosePageFolder', opt(str)),
  // The request's own checks are the handler's: readCaptureRequest reads the rectangles in full.
  'ai:captureScreenshot': ch('ai.captureScreenshot', anything, str),
  'ai:screenshot': ch('ai.screenshot', anything, str),
  // A frame of a recording of a region (#4539), and the frames picked from one: their handlers read them in full.
  'ai:captureFrame': ch('ai.captureFrame', anything, str),
  'ai:keepFrames': ch('ai.keepFrames', anything, str),
  'ai:saveGeneratedFile': ch('ai.saveGeneratedFile', str, str, str),
  'ai:stop': ch('ai.stop', str, opt(stopMode)),
  'ai:answer': ch('ai.answer', str, str, either(str, shape({ assetId: str }))),
  'ai:steer': ch('ai.steer', str, str),
  'ai:undoTurn': ch('ai.undoTurn', str),
  'ai:fixCode': ch('ai.fixCode', str, opt(obj)),
  'ai:cancelFix': ch('ai.cancelFix'),
  'ai:describeImage': ch(
    'ai.describeImage',
    shape({
      requestId: str,
      opening: str,
      assetId: str,
      pageId: opt(str),
      context: opt(shape({ pageTitle: opt(str), nearbyText: opt(str) })),
      route: opt(shape({ provider: str, model: str, server: opt(str) }))
    })
  ),
  'ai:cancelDescribeImage': ch('ai.cancelDescribeImage', str),
  'ai:describerChoice': ch('ai.describerChoice'),
  'ai:bundledModel': ch('ai.bundledModel'),
  'ai:personalize': ch(
    'ai.personalize',
    shape({ requestId: str, opening: str, revision: int, doing: str, next: str, scope: opt(oneOf('hero', 'site')) })
  ),
  'ai:cancelPersonalize': ch('ai.cancelPersonalize', str),
  // The message's length and the model's own checks are the startup chat's (readStartupModelChoice).
  'ai:startupChatSend': ch(
    'ai.startupChatSend',
    shape({ text: str, model: opt(either(oneOf('bundled', 'automatic'), recipient)), shareHistory: opt(str) })
  ),
  'ai:startupChatStop': ch('ai.startupChatStop', opt(str)),
  'ai:startupChatReset': ch('ai.startupChatReset'),
  'ai:startupChatState': ch('ai.startupChatState'),
  'notes:list': ch('notes.list', str),
  'notes:add': ch('notes.add', str, noteDraft),
  'notes:resolve': ch('notes.resolve', str, str, bool),
  'notes:edit': ch('notes.edit', str, str, str),
  'notes:delete': ch('notes.delete', str, str, opt(bool)),
  'live:start': ch('live.start', shape({ opening: str, duration: oneOf('30m', '2h', '8h', 'project') })),
  'live:stop': ch('live.stop', liveRun),
  'live:admit': ch('live.admit', liveRun, str, oneOf('viewer', 'copy-editor', 'collaborator'), opt(nullable(num))),
  'live:decline': ch('live.decline', liveRun, str),
  'live:setRole': ch('live.setRole', liveRun, str, oneOf('viewer', 'copy-editor', 'collaborator')),
  'live:setGuestExpiry': ch('live.setGuestExpiry', liveRun, str, nullable(num)),
  'live:kick': ch('live.kick', liveRun, str),
  'live:setLocked': ch('live.setLocked', liveRun, bool),
  'live:setGuestNotes': ch('live.setGuestNotes', liveRun, bool),
  'live:extend': ch('live.extend', liveRun, num),
  'live:presence': ch('live.presence', liveRun, obj),
  'live:cursor': ch('live.cursor', liveRun, nullable(obj)),
  'live:elementLock': ch('live.elementLock', liveRun, obj),
  'live:setAi': ch('live.setAi', liveRun, str, shape({ allowed: bool, turnLimit: nullable(num) })),
  'live:state': ch('live.state'),
  'remote:join': ch('remote.join', shape({ inviteLink: str, displayName: str })),
  'remote:leave': ch('remote.leave'),
  'remote:state': ch('remote.state'),
  'remote:snapshot': ch('remote.snapshot', str, opt(bool)),
  'remote:apply': ch('remote.apply', str, shape({ operations: list, expectedRevision: opt(int), label: opt(str) })),
  'remote:stepHistory': ch('remote.stepHistory', str, oneOf('undo', 'redo'), str),
  'remote:drafts': ch('remote.drafts', str),
  'remote:keepDraft': ch('remote.keepDraft', str, obj),
  'remote:dropDraft': ch('remote.dropDraft', str, str, opt(int)),
  'remote:presence': ch('remote.presence', str, obj),
  'remote:cursor': ch('remote.cursor', str, nullable(obj)),
  'remote:elementLock': ch('remote.elementLock', str, obj),
  'remote:ai': ch('remote.ai', str),
  'remote:aiSend': ch('remote.aiSend', str, str, liveAiContext),
  'remote:aiStop': ch('remote.aiStop', str, str, opt(stopMode)),
  'remote:aiAnswer': ch('remote.aiAnswer', str, str, str, either(str, shape({ assetId: str }))),
  'remote:notes': ch('remote.notes', str),
  'remote:addNote': ch('remote.addNote', str, noteDraft),
  'remote:resolveNote': ch('remote.resolveNote', str, str, bool),
  'remote:deleteNote': ch('remote.deleteNote', str, str, opt(bool)),
  'test:exportStatic': ch('test.exportStatic', str, opt(oneOf('folder', 'zip'))),
  'test:exportSource': ch('test.exportSource', str, opt(oneOf('folder', 'zip')), opt(obj)),
  'test:preparePublication': ch('test.preparePublication'),
  'test:publicationStatus': ch('test.publicationStatus'),
  'test:previewComponent': ch('test.previewComponent', arrayOf(shape({ spec: obj, width: num, frame: opt(num) }))),
  'test:thumbCaptures': ch('test.thumbCaptures'),
  'test:inspectLayout': ch('test.inspectLayout', str, num),
  'test:exportComponent': ch('test.exportComponent', str, str),
  'test:importComponent': ch('test.importComponent', str, opt(bool)),
  'preview:setReducedMotion': ch('setPreviewReducedMotion', bool),
  'menu:popup': ch('popupMenu', shape({ x: num, y: num }))
} as const satisfies Record<string, Channel>;

/** A channel's name on the wire. */
export type IpcChannel = keyof typeof IPC;
type EntryOf<C extends IpcChannel> = (typeof IPC)[C];
type MethodOf<C extends IpcChannel> = ApiMethod<EntryOf<C>['api']>;

/** What the renderer sends on a channel: its method's arguments. */
export type IpcCall<C extends IpcChannel> = MethodOf<C> extends (...args: infer A) => unknown ? A : never;
/** What a channel's handler is given: the arguments its checks have proved. */
export type IpcArgs<C extends IpcChannel> = Checked<EntryOf<C>['args']>;
/** What a channel answers with: its method's answer. */
export type IpcResult<C extends IpcChannel> = MethodOf<C> extends (...args: never[]) => infer R ? Awaited<R> : never;
/** A channel's handler in the main process. */
export type IpcHandler<C extends IpcChannel> = (...args: IpcArgs<C>) => IpcResult<C> | Promise<IpcResult<C>>;

type Primitive = string | number | boolean | null | undefined;
/** The places of `Call` (a method's arguments) of a plain kind, a string or one of some words, that `Proved` widens. */
type Widened<Call extends readonly unknown[], Proved extends readonly unknown[]> = {
  [I in keyof Call]-?: [Call[I]] extends [Primitive] ? ([Proved[I & keyof Proved]] extends [Call[I]] ? never : I) : never;
}[number];

/**
 * Whether checks proving `A` don't fit the method at `P`: they would refuse an argument it takes; they let through
 * another kind than an argument of a plain kind it takes, or leave out one it needs; they check more or fewer arguments
 * than it has; or the method doesn't answer with a promise, as a request does.
 */
export type Misfit<P extends ApiPath, A extends Args> =
  ApiMethod<P> extends (...args: infer Call) => infer R
    ? [Call] extends [Checked<A>]
      ? [Call['length'], Checked<A>['length']] extends [Checked<A>['length'], Call['length']]
        ? [Widened<Call, Checked<A>>] extends [never]
          ? [R] extends [Promise<unknown>]
            ? false
            : true
          : true
        : true
      : true
    : true;

/** The channels whose checks don't fit their method (Misfit). Never, so the preload never sends what main refuses. */
export type Misaligned = {
  [C in IpcChannel]: Misfit<EntryOf<C>['api'], EntryOf<C>['args']> extends false ? never : C;
}[IpcChannel];
/** A type error here names each channel whose checks don't fit its method (Misaligned). */
export const ALIGNED: [Misaligned] extends [never] ? true : { [C in Misaligned]: 'does not fit its method' } = true;

/** One argument a request was refused for: its place (from 0), what it must be, and what kind of value it was. */
export interface IpcPayloadIssue {
  index: number;
  expects: string;
  got: string;
}

/**
 * A request refused at the boundary, before anything of it ran: its channel is not one the main process answers, or its
 * arguments are not what the channel's method takes. The renderer's call is rejected with it (Electron sends on its
 * name and message); `code`, `channel` and `issues` say the same for the main process's own use. A refusal never
 * repeats the values it was sent, which may be keys or passwords: only their kinds.
 */
export class IpcPayloadError extends Error {
  override readonly name = 'IpcPayloadError';
  readonly code = 'invalid-payload';
  constructor(
    readonly channel: string,
    readonly issues: readonly IpcPayloadIssue[]
  ) {
    super(
      `The request ${channel} was refused: ${
        issues.length
          ? issues.map((i) => `argument ${i.index + 1} must be ${i.expects} (it was ${i.got})`).join('; ')
          : 'it is not a request the app answers'
      }.`
    );
  }
}

/** What kind of value `v` is, for a refusal: never the value itself. */
function kindOf(v: unknown): string {
  if (v === undefined) return 'left out';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (v instanceof Uint8Array) return 'bytes';
  switch (typeof v) {
    case 'string':
      return 'a string';
    case 'number':
      return 'a number';
    case 'boolean':
      return v ? 'true' : 'false';
    case 'object':
      return 'an object';
    default:
      return typeof v;
  }
}

/** Whether `channel` is one the main process answers. */
export function isIpcChannel(channel: string): channel is IpcChannel {
  return Object.hasOwn(IPC, channel);
}

/**
 * A request's arguments, checked against its channel: the same values, typed as its handler takes them. Throws an
 * IpcPayloadError when one isn't what it must be, or more were sent than the method takes (beyond them, only undefined
 * is let through: it is what a left-out argument is sent as).
 */
export function checkIpcArgs<C extends IpcChannel>(channel: C, args: readonly unknown[]): IpcArgs<C> {
  if (!isIpcChannel(channel)) throw new IpcPayloadError(String(channel), []);
  const checks: Args = IPC[channel].args;
  const issues: IpcPayloadIssue[] = [];
  checks.forEach((check, index) => {
    // An argument its method needs is sent, whatever its check lets through: a check of anything too.
    if ((!check.optional && index >= args.length) || !check.is(args[index]))
      issues.push({ index, expects: check.expects, got: kindOf(args[index]) });
  });
  for (let index = checks.length; index < args.length; index++)
    if (args[index] !== undefined) issues.push({ index, expects: 'left out', got: kindOf(args[index]) });
  if (issues.length) throw new IpcPayloadError(channel, issues);
  return args as IpcArgs<C>;
}
