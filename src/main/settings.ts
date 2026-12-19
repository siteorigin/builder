import { app } from 'electron';
import { createHash } from 'node:crypto';
import { promises as fs, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import type {
  AppSettings,
  DescriberRoute,
  KeyCheck,
  KeyProviderId,
  LocalCheck,
  SettingsPatch,
  ProviderId,
  ProviderStatus,
  ProviderTestResult,
  RecentProject,
  SavedLayout
} from '@shared/api';
import {
  SITEORIGIN_AI_DISCLOSURE,
  SITEORIGIN_AI_MODEL,
  SITEORIGIN_AI_ORIGIN,
  serviceOrigin,
  type ServiceCheck
} from '@shared/siteorigin-ai';
import { createSiteOriginSession, type SiteOriginSession } from './siteorigin-session';
import { PROVIDER_LABELS } from '@shared/turn-model';
import { isLocalStudent } from '@shared/ai-students';
import { isEditorPrecision, isEditorPerformance, isEditorMemoryTarget } from '@shared/editor-models';
import { isFrontierProvider, type AiRouting } from '@shared/ai-routing';
import { isAutoCompactSetting, type AutoCompactSetting } from '@shared/context-usage';
import { autoAltRoute, sameRoute } from '@shared/auto-alt';
import { isEditorLanguage, type EditorLanguage } from '@shared/i18n/locales';
import {
  DEFAULT_DICTATION_SETTINGS,
  dictationSnippets,
  dictationTerms,
  isDictationLanguage,
  isDictationTier,
  type DictationSettings
} from '@shared/dictation';
import { BRIEF_FILE, storedBriefDescription } from '@shared/brief';
import { APPLE_TOUCH_ICON } from '@shared/site-icons';
import { CredentialsLockedError, readCredentialFile, unreadableCredentials, writeCredentialFile } from './credential-protection';
import { atomicWrite, readIfExists } from './project/fsutil';
import { openWork } from './recent-work';
import { canonicalDir } from '../runtime/policy';
import { PROVIDER_MODELS } from '@agent/models';
import type { LocalEndpoint } from '@agent/local';
import { DEFAULT_SHORTCUTS, normalShortcut, shortcutConflict, type ShortcutSettings } from '@shared/shortcuts';
import {
  checkLocalBaseURL,
  DEFAULT_LOCAL_SETTINGS,
  localContextWindow,
  localKeyProblem,
  localModelFor,
  localServerKey,
  type LocalProviderSettings
} from '@shared/local';
import { checkRelayUrl } from '@shared/live/relay-url';
import type { ExternalEditor } from '@shared/code-workspace';
import { storedEditor } from './external-editor';
import { checkedAuthor, type GitPublicationAuthor } from '@shared/git-publish';
import type { RecentChoice } from '@shared/recent-places';

interface SettingsFile {
  settings: AppSettings;
  recents: RecentEntry[];
  trusted: Record<string, string>;
  /** The folder the last new project was created in, so the next New project proposes it. */
  lastProjectParent?: string;
  /** The author hid Get started (shared/first-steps) in a project: new Business sites open without it. */
  getStartedHidden?: boolean;
  /** Who publications to a Git repository are by (#2662): asked once, kept for every project. */
  publicationAuthor?: GitPublicationAuthor;
}

const DEFAULTS: SettingsFile = {
  settings: {
    appearance: 'system',
    language: 'system',
    developerMode: false,
    externalEditor: { kind: 'system' },
    gitSnapshots: false,
    liveRelayUrl: null,
    shortcuts: DEFAULT_SHORTCUTS,
    dictation: DEFAULT_DICTATION_SETTINGS,
    ai: {
      enabled: true,
      provider: 'openai',
      // No local model is preselected: the running server says what it offers.
      models: {
        siteorigin: SITEORIGIN_AI_MODEL.id,
        openai: PROVIDER_MODELS.openai[0].id,
        anthropic: PROVIDER_MODELS.anthropic[0].id,
        local: ''
      },
      local: DEFAULT_LOCAL_SETTINGS,
      // Nothing changes until the author turns automatic routing on, and no request goes to a paid frontier model on its
      // own until they choose one for it (#3866).
      routing: 'fixed',
      editorModel: null,
      editorPrecision: 'q6',
      editorPerformance: 'auto',
      editorMemoryTarget: 0,
      editorThinking: true,
      frontier: null,
      sendOnEnter: true,
      setupAcknowledged: false,
      askToKeepChanges: false,
      // A conversation is compacted only when the author asks, until they choose a share of the window for it (#4543).
      autoCompact: null,
      // Nothing is described on its own until the author turns it on for a model (#4269).
      autoAltText: null
    }
  },
  recents: [],
  trusted: {}
};

let cache: SettingsFile | null = null;

/**
 * Whether this run locks Developer mode off (`SITEORIGIN_DEVELOPER_MODE=locked-off`). The test driver sets it for a session
 * an external model drives: in Developer mode the preview runs code a person writes with the permissions of whoever runs
 * the app, which nothing driving the app from outside may reach. The setting then reads off, and asking for it changes
 * nothing.
 */
export function developerModeLocked(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SITEORIGIN_DEVELOPER_MODE === 'locked-off';
}
/**
 * What this app session last learned about each local server and the model chosen on it ('' for its first model),
 * with the model a request actually used (`resolved`). Kept in memory only: a server that was down yesterday may be
 * running now. `checkEpoch` moves when the server key changes, so a request made with the old key records nothing.
 */
const localChecks = new Map<string, { check: LocalCheck; resolved: string }>();
/**
 * What this app session's last check of each hosted provider's key found (#3387), with the model it asked and a
 * digest of the key it sent, so it is shown only while both are still the ones in use. Kept in memory only: the next
 * start checks nothing until asked.
 */
const keyChecks = new Map<KeyProviderId, { check: KeyCheck; model: string; digest: string }>();
const keyDigest = (key: string) => createHash('sha256').update(key).digest('hex');

/**
 * Keeps what a check of `key` with `model` found, for Settings: a key Connect has just saved, or the saved one. A
 * check of a key that has since been replaced or removed is dropped, so it can't stand in for the key now in use.
 */
export async function recordKeyCheck(provider: KeyProviderId, model: string, key: string, r: ProviderTestResult) {
  const now = await getKey(provider).catch(() => null);
  if (now?.key !== key) return;
  const check: KeyCheck = r.ok
    ? { ok: true, message: r.message }
    : { ok: false, message: r.message, ...(r.billing ? { billing: true as const } : {}), ...(r.reason ? { reason: r.reason } : {}) };
  keyChecks.set(provider, { check, model, digest: keyDigest(key) });
}
let checkEpoch = 0;
const checkKey = (server: string, model: string) => `${server}\n${model}`;

/** The settings file was there but could not be read at start: what is in memory may not be what is on disk. */
let unread = false;
const file = () => join(app.getPath('userData'), 'settings.json');

/**
 * Per-server choices as read from disk, each under its normalized address. Only models given as text are kept,
 * and an empty one is the same as none: the server's first model.
 */
function modelMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [server, id] of Object.entries(value)) {
    const key = localServerKey(server);
    if (key && typeof id === 'string' && id) out[key] = id;
  }
  return out;
}

/**
 * The local model in `ai.models.local` is always the one chosen for the saved server, read from the per-server
 * choices, so everything that reads it (chat, the connection test, the composer) follows a change of server. The free
 * SiteOrigin tier serves one model, whatever a settings file or a patch says (#3865).
 */
function withLocalModel(ai: AppSettings['ai']): AppSettings['ai'] {
  return { ...ai, models: { ...ai.models, siteorigin: SITEORIGIN_AI_MODEL.id, local: localModelFor(ai.local) } };
}

/** The shortcuts as read from disk: a binding a hand-edited file spoils, or one now taken, goes back to the default. */
function storedShortcuts(value: unknown): ShortcutSettings {
  const askAi = normalShortcut((value as Partial<ShortcutSettings> | undefined)?.askAi);
  return { askAi: askAi && !shortcutConflict(askAi, process.platform) ? askAi : DEFAULT_SHORTCUTS.askAi };
}

/** The shortcuts last written to disk (or read from it): what a failed save goes back to. */
let savedShortcuts: ShortcutSettings = DEFAULT_SHORTCUTS;

/** The editor's language last written to disk (or read from it): what a failed save goes back to (#4565). */
let savedLanguage: EditorLanguage = 'system';
/** Counts the changes that set a language, so a failed save goes back only when no later one has set it since. */
let languageChanges = 0;
/** The auto-compact share (#4543) as the settings file last had it, and a count of changes to it, as for the language. */
let savedAutoCompact: AutoCompactSetting = null;
let autoCompactChanges = 0;
/** The opt-in to automatic alt text as on disk (#4269): one whose save failed never sends a picture anywhere. */
let savedAutoAltText: DescriberRoute | null = null;
let autoAltChanges = 0;

/** The editor's language as it is on disk: what the main process shows the editor, its menus and dialogs in. */
export const committedLanguage = (): EditorLanguage => savedLanguage;
/** Settings as a reply gives them: with the language on disk, never one another change is still writing (#4565). */
const replied = (settings: AppSettings): AppSettings => ({ ...settings, language: savedLanguage });

/** The model writing alt text for new images automatically is on for (#4269), or null while it is off. */
export const savedAutoAlt = (): DescriberRoute | null => {
  // On only once it is on disk, and off as soon as it is asked to be: a picture never goes on a switch whose save failed.
  const shown = cache?.settings.ai.autoAltText ?? null;
  return sameRoute(shown, savedAutoAltText) ? savedAutoAltText : null;
};

/** The shortcuts in use now, for key presses the main process sees before the editor does. */
export const currentShortcuts = (): ShortcutSettings => cache?.settings.shortcuts ?? DEFAULT_SHORTCUTS;

/**
 * Dictation settings as kept: a tier or language a hand-edited file names that dictation does not have is the default,
 * and a malformed word or snippet is left out.
 */
function storedDictation(value: unknown): DictationSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof DictationSettings, unknown>>;
  return {
    tier: isDictationTier(v.tier) ? v.tier : DEFAULT_DICTATION_SETTINGS.tier,
    language: isDictationLanguage(v.language) ? v.language : DEFAULT_DICTATION_SETTINGS.language,
    vocabulary: dictationTerms(v.vocabulary) ?? [],
    snippets: dictationSnippets(v.snippets) ?? []
  };
}

export async function loadSettings(): Promise<SettingsFile> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as Partial<SettingsFile>;
    const rawLocal: Partial<LocalProviderSettings> | undefined = raw.settings?.ai?.local;
    const local = { ...DEFAULTS.settings.ai.local, ...rawLocal, modelsByServer: modelMap(rawLocal?.modelsByServer) };
    cache = {
      settings: {
        ...DEFAULTS.settings,
        ...raw.settings,
        shortcuts: storedShortcuts(raw.settings?.shortcuts),
        dictation: storedDictation(raw.settings?.dictation),
        ai: withLocalModel({
          ...DEFAULTS.settings.ai,
          ...raw.settings?.ai,
          models: { ...DEFAULTS.settings.ai.models, ...raw.settings?.ai?.models },
          local
        })
      },
      recents: raw.recents ?? [],
      trusted: raw.trusted ?? {},
      ...(typeof raw.lastProjectParent === 'string' && raw.lastProjectParent ? { lastProjectParent: raw.lastProjectParent } : {}),
      ...(raw.getStartedHidden === true ? { getStartedHidden: true } : {}),
      // A hand-edited author that is not one a commit can name is none: the Git card asks again.
      ...(checkedAuthor(raw.publicationAuthor) ? { publicationAuthor: checkedAuthor(raw.publicationAuthor)! } : {})
    };
    savedShortcuts = cache.settings.shortcuts;
    // A hand-edited file can hold any value; one that is not a usable size means automatic.
    cache.settings.ai.local.contextWindow = localContextWindow(cache.settings.ai.local.contextWindow);
    // Routing that is not one of its values is the default; a frontier that is not a frontier provider is none (#3866).
    if (!isLocalStudent(cache.settings.ai.editorModel)) cache.settings.ai.editorModel = null;
    if (!isEditorPrecision(cache.settings.ai.editorPrecision)) cache.settings.ai.editorPrecision = 'q6';
    if (!isEditorPerformance(cache.settings.ai.editorPerformance)) cache.settings.ai.editorPerformance = 'auto';
    if (!isEditorMemoryTarget(cache.settings.ai.editorMemoryTarget)) cache.settings.ai.editorMemoryTarget = 0;
    cache.settings.ai.editorThinking = cache.settings.ai.editorThinking !== false;
    if (!isRouting(cache.settings.ai.routing)) cache.settings.ai.routing = DEFAULTS.settings.ai.routing;
    if (!isFrontierProvider(cache.settings.ai.frontier)) cache.settings.ai.frontier = null;
    // A share of the window that is not one Settings offers is no choice: a small window compacts at its default (#5306).
    if (!isAutoCompactSetting(cache.settings.ai.autoCompact)) cache.settings.ai.autoCompact = null;
    // An opt-in that names no model SiteOrigin Studio knows is off (#4269).
    cache.settings.ai.autoAltText = autoAltRoute(cache.settings.ai.autoAltText);
    // A relay address that is not text is none. Text that is not a usable address is kept, so starting a live session
    // reports it rather than quietly using the production relay.
    if (typeof cache.settings.liveRelayUrl !== 'string' || !cache.settings.liveRelayUrl.trim()) cache.settings.liveRelayUrl = null;
    // Only a hand-edited true turns Git snapshots on: anything else is the default, off.
    cache.settings.gitSnapshots = cache.settings.gitSnapshots === true;
    // An editor that is not a usable choice is the system's default.
    cache.settings.externalEditor = storedEditor(cache.settings.externalEditor);
    // A language the editor isn't shown in (hand-edited, or one no longer shipped) is this computer's.
    if (!isEditorLanguage(cache.settings.language)) cache.settings.language = 'system';
    savedLanguage = cache.settings.language;
    savedAutoCompact = cache.settings.ai.autoCompact;
    savedAutoAltText = cache.settings.ai.autoAltText ?? null;
  } catch (e) {
    unread = (e as NodeJS.ErrnoException).code !== 'ENOENT';
    // Kept in the main process's log (main-log.ts): settings that could not be read start from the defaults.
    if (unread) console.warn('The settings could not be read, so the defaults are in use:', e);
    cache = structuredClone(DEFAULTS);
  }
  if (developerModeLocked()) cache.settings.developerMode = false;
  return cache;
}

let writes: Promise<void> = Promise.resolve();
/** Recent-project renames (and recorded releases) made in the settings, and how many a finished write has put on disk. */
let renames = 0;
let renamesSaved = 0;

/** One write at a time, each of the latest state, so an older save can never land after a newer one. */
export function saveSettings(): Promise<void> {
  const run = writes.then(async () => {
    if (!cache) return;
    const upTo = renames;
    const shortcuts = cache.settings.shortcuts;
    const language = cache.settings.language;
    const autoCompact = cache.settings.ai.autoCompact;
    const autoAltText = cache.settings.ai.autoAltText ?? null;
    try {
      await atomicWrite(file(), JSON.stringify(cache, null, 2));
    } finally {
      // Every change to the list (an opening, Pin, Remove, a rename) is made and then saved: the menus that list the
      // projects read it again, whether or not the write reached the disk, since the list in memory is what Welcome shows.
      recentsChanged();
    }
    savedShortcuts = shortcuts;
    savedLanguage = language;
    savedAutoCompact = autoCompact;
    savedAutoAltText = autoAltText;
    renamesSaved = Math.max(renamesSaved, upTo);
  });
  writes = run.catch(() => undefined);
  return run;
}

/** The recent list the listeners last heard about (by identity: every change replaces the list). */
let notifiedRecents: RecentEntry[] | undefined;
const recentsListeners = new Set<() => void>();

/** Tells the listeners when the recent list is not the one they last heard about. */
function recentsChanged() {
  if (!cache || cache.recents === notifiedRecents) return;
  notifiedRecents = cache.recents;
  for (const listener of [...recentsListeners])
    try {
      listener();
    } catch (e) {
      // A listener's failure is its own: the save went ahead, and the other listeners still hear.
      console.warn('A recent projects listener failed:', e);
    }
}

/**
 * Calls `listener` after each save that changed the recent projects (#4146): File → Open Recent follows Pin, Remove
 * and renames, wherever they were made. Returns the call that stops it.
 */
export function onRecentsChanged(listener: () => void): () => void {
  recentsListeners.add(listener);
  return () => void recentsListeners.delete(listener);
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A change to Settings as the editor window sent it, in the shape updateSettings reads (#1856). Only the settings this
 * app has are kept, each only when it is a value of its own kind: anything else (a name it does not know, an object
 * where text belongs, a number where an object does) is left out, keeping the value saved before, so a malformed change
 * never throws, never reaches the file, and never stops work it does not really change (`allowRemote` must be a
 * boolean to withdraw permission). The relay address, the context size, the shortcut and the editor are passed on as
 * sent: updateSettings checks each of those itself.
 */
export function settingsPatch(raw: unknown): SettingsPatch {
  if (!isRecord(raw)) return {};
  const patch: Record<string, unknown> = {};
  const take = (from: Record<string, unknown>, to: Record<string, unknown>, key: string, ok: (v: unknown) => boolean) => {
    if (Object.hasOwn(from, key) && ok(from[key])) to[key] = from[key];
  };
  const bool = (v: unknown) => typeof v === 'boolean';
  const text = (v: unknown) => typeof v === 'string';
  const any = () => true;
  take(raw, patch, 'appearance', (v) => v === 'system' || v === 'light' || v === 'dark');
  take(raw, patch, 'language', isEditorLanguage);
  take(raw, patch, 'developerMode', bool);
  take(raw, patch, 'gitSnapshots', bool);
  take(raw, patch, 'liveRelayUrl', any);
  take(raw, patch, 'externalEditor', any);
  if (isRecord(raw.shortcuts)) {
    const shortcuts: Record<string, unknown> = {};
    take(raw.shortcuts, shortcuts, 'askAi', any);
    patch.shortcuts = shortcuts;
  }
  if (isRecord(raw.dictation)) {
    const dictation: Record<string, unknown> = {};
    take(raw.dictation, dictation, 'tier', isDictationTier);
    take(raw.dictation, dictation, 'language', isDictationLanguage);
    const vocabulary = dictationTerms(raw.dictation.vocabulary);
    if (vocabulary) dictation.vocabulary = vocabulary;
    const snippets = dictationSnippets(raw.dictation.snippets);
    if (snippets) dictation.snippets = snippets;
    patch.dictation = dictation;
  }
  if (isRecord(raw.ai)) {
    const ai: Record<string, unknown> = {};
    take(raw.ai, ai, 'enabled', bool);
    take(raw.ai, ai, 'provider', isProviderId);
    take(raw.ai, ai, 'routing', isRouting);
    take(raw.ai, ai, 'editorModel', (v) => v === null || isLocalStudent(v));
    take(raw.ai, ai, 'editorPrecision', isEditorPrecision);
    take(raw.ai, ai, 'editorPerformance', isEditorPerformance);
    take(raw.ai, ai, 'editorMemoryTarget', isEditorMemoryTarget);
    take(raw.ai, ai, 'editorThinking', bool);
    take(raw.ai, ai, 'frontier', (v) => v === null || isFrontierProvider(v));
    take(raw.ai, ai, 'sendOnEnter', bool);
    take(raw.ai, ai, 'setupAcknowledged', bool);
    take(raw.ai, ai, 'askToKeepChanges', bool);
    take(raw.ai, ai, 'autoCompact', isAutoCompactSetting);
    // Off (null), or on for the model it names (#4269): one that names none SiteOrigin Studio knows is left out.
    if (Object.hasOwn(raw.ai, 'autoAltText') && (raw.ai.autoAltText === null || autoAltRoute(raw.ai.autoAltText)))
      ai.autoAltText = raw.ai.autoAltText === null ? null : autoAltRoute(raw.ai.autoAltText);
    if (isRecord(raw.ai.models)) {
      const models: Record<string, unknown> = {};
      for (const provider of PROVIDERS) take(raw.ai.models, models, provider, text);
      ai.models = models;
    }
    if (isRecord(raw.ai.local)) {
      const from = raw.ai.local;
      const local: Record<string, unknown> = {};
      take(from, local, 'baseURL', text);
      take(from, local, 'allowRemote', bool);
      take(from, local, 'toolMode', (v) => v === 'auto' || v === 'native' || v === 'constrained-json');
      take(from, local, 'contextWindow', any);
      if (isRecord(from.modelsByServer))
        local.modelsByServer = Object.fromEntries(Object.entries(from.modelsByServer).filter(([, id]) => typeof id === 'string'));
      ai.local = local;
    }
    patch.ai = ai;
  }
  return patch as SettingsPatch;
}

/**
 * The shortcut `patch` asks for, in its normal form, or undefined when it asks for none. Throws, with the reason, for
 * one that cannot be used or that another shortcut has: asked before anything changes, so a refused one leaves every
 * setting, and everything under way, as it was.
 */
export function askedShortcut(patch: SettingsPatch): string | undefined {
  if (!patch.shortcuts || !('askAi' in patch.shortcuts)) return undefined;
  const askAi = normalShortcut(patch.shortcuts.askAi);
  const problem = shortcutConflict(askAi ?? '', process.platform);
  if (problem || !askAi) throw new Error(problem ?? 'That is not a shortcut SiteOrigin Studio can use.');
  return askAi;
}

export async function updateSettings(raw: SettingsPatch): Promise<AppSettings> {
  let patch = settingsPatch(raw);
  const s = await loadSettings();
  // A shortcut is checked before anything changes, so a refused one leaves every setting as it was.
  let shortcuts = s.settings.shortcuts;
  const askAi = askedShortcut(patch);
  if (askAi !== undefined) shortcuts = { ...shortcuts, askAi };
  // Null clears the context size back to automatic; any other value that is not a usable size is refused, so a
  // bad value never erases the one in use.
  const asked = patch.ai?.local;
  if (asked && 'contextWindow' in asked && asked.contextWindow !== null && localContextWindow(asked.contextWindow) === null) {
    const { contextWindow: _refused, ...rest } = asked;
    patch = { ...patch, ai: { ...patch.ai, local: rest } };
  }
  // A relay address is kept in its normal form; null or a blank one goes back to the production relay, and anything
  // that cannot be used is refused, keeping the address saved before.
  if ('liveRelayUrl' in patch) {
    const { liveRelayUrl: asked, ...rest } = patch;
    const cleared = asked === null || (typeof asked === 'string' && !asked.trim());
    const relay = cleared ? null : checkRelayUrl(asked);
    patch = relay === null ? { ...rest, liveRelayUrl: null } : relay.ok ? { ...rest, liveRelayUrl: relay.url } : rest;
  }
  // Git snapshots are on or off: any other value is refused, keeping the one in use.
  if ('gitSnapshots' in patch && typeof patch.gitSnapshots !== 'boolean') {
    const { gitSnapshots: _refused, ...rest } = patch;
    patch = rest;
  }
  // The editor goes back to the system's default this way; an application is chosen only through setExternalEditor,
  // which checks it is one, so nothing the editor window sends can name a program to start.
  if ('externalEditor' in patch) {
    const { externalEditor: asked, ...rest } = patch;
    patch = (asked as { kind?: unknown } | undefined)?.kind === 'system' ? { ...rest, externalEditor: { kind: 'system' } } : rest;
  }
  const prev = s.settings.ai;
  const local = { ...prev.local, ...(patch.ai?.local ?? {}), modelsByServer: { ...prev.local.modelsByServer } };
  const choose = (server: string | null, id: unknown) => {
    if (!server) return;
    if (typeof id === 'string' && id) local.modelsByServer[server] = id;
    else delete local.modelsByServer[server];
  };
  // A local model given on its own is chosen for the server this change leaves saved...
  const chosen = patch.ai?.models?.local;
  if (typeof chosen === 'string') choose(localServerKey(local.baseURL), chosen);
  // ...unless the change names that server's choice itself, which wins. Choices for named servers are added to the
  // ones kept; an empty one goes back to the server's first model.
  for (const [server, id] of Object.entries(patch.ai?.local?.modelsByServer ?? {})) choose(localServerKey(server), id);
  const models = { ...prev.models, ...(patch.ai?.models ?? {}) };
  const dictation = { ...s.settings.dictation, ...(patch.dictation ?? {}) };
  s.settings = { ...s.settings, ...patch, shortcuts, dictation, ai: withLocalModel({ ...prev, ...(patch.ai ?? {}), models, local }) };
  s.settings.ai.local.contextWindow = localContextWindow(s.settings.ai.local.contextWindow);
  if (developerModeLocked()) s.settings.developerMode = false;
  const languageChange = patch.language !== undefined ? ++languageChanges : null;
  const autoCompactChange = patch.ai?.autoCompact !== undefined ? ++autoCompactChanges : null;
  const autoAltChange = patch.ai?.autoAltText !== undefined ? ++autoAltChanges : null;
  try {
    await saveSettings();
  } catch (e) {
    // A shortcut that could not be saved is not taken up: the keys go back to the last ones on disk, as Settings still
    // shows them (unless a later change has set others since, whose own save decides).
    if (s.settings.shortcuts === shortcuts) s.settings.shortcuts = savedShortcuts;
    // Nor is a language: the editor, its menus and Settings stay in the one on disk.
    if (languageChange !== null && languageChange === languageChanges) s.settings.language = savedLanguage;
    // Nor is the auto-compact share: a request compacts at the one on disk, which Settings still shows.
    if (autoCompactChange !== null && autoCompactChange === autoCompactChanges) s.settings.ai.autoCompact = savedAutoCompact;
    // Nor is the switch for automatic alt text (#4269): pictures go only where the switch on disk says.
    if (autoAltChange !== null && autoAltChange === autoAltChanges) s.settings.ai.autoAltText = savedAutoAltText;
    throw e;
  }
  return replied(s.settings);
}

/** Use `editor`, an application checked by external-editor.ts checkEditorApp, as the code editor from now on. */
export async function setExternalEditor(editor: ExternalEditor): Promise<AppSettings> {
  const s = await loadSettings();
  s.settings = { ...s.settings, externalEditor: storedEditor(editor) };
  await saveSettings();
  return replied(s.settings);
}

/**
 * A recent project as the settings keep it. `folderId` is the folder's identity on its disk (device and inode) when it
 * was last opened, which a move or rename keeps and a copy does not: it tells a moved folder already listed on its own
 * from another working copy of the same project when the author finds where a missing entry went (#1541). It stays in
 * the main process.
 */
type RecentEntry = RecentProject & {
  folderId?: string;
  /**
   * The releases the project's theme lock recorded when it was last opened (#5350), each by its theme's ID and its
   * digest: its theme's, and those its theme definitions came from, a theme's it mixes sections in from included
   * (#5352). What keeps those releases for it while its folder can't be read (a drive not connected now).
   */
  themeReleases?: { id: string; digest: string }[];
  /**
   * The releases of its theme the project has moved off while listed (#5353), which its History or a branch can take it
   * back to: kept for it whether or not its folder can be read, until it leaves the list.
   */
  historyReleases?: { id: string; digest: string }[];
};

const MAX_RECENTS = 20;
const MANIFEST = 'siteorigin.project.json';

/**
 * Whether a listed project's folder is known to be gone: nothing at its path. A folder that cannot be looked into
 * right now (no permission, say) is not known to be gone, so its entry is never given away for it.
 */
function listedFolderGone(dir: string): boolean {
  try {
    statSync(join(dir, MANIFEST));
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
}

/**
 * Whether a project just opened is the one a recent entry listed (#217), by the project ID the entry remembers. An
 * entry without one (a hand-edited row) can never be told apart from another project of its name (a project's folder
 * is named after it), so nothing replaces it: it stays until it is removed.
 */
function sameProject(old: RecentProject, opened: RecentProject): boolean {
  return typeof old.projectId === 'string' && old.projectId !== '' && old.projectId === opened.projectId;
}

/**
 * A folder's identity on its disk (device and inode), or undefined when it cannot be looked at. A move or rename on the
 * same disk keeps it; a copy of the project (an editable ZIP opened again, a Finder duplicate) is a new folder with its
 * own (#1541). A file system with no file IDs to give (Windows reports none as 0 or all bits set) tells nothing.
 */
function folderIdentity(dir: string): string | undefined {
  try {
    const st = statSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!st?.isDirectory() || st.ino === 0n || st.ino === 0xffffffffffffffffn) return undefined;
    return `${st.dev}:${st.ino}`;
  } catch {
    return undefined;
  }
}

/**
 * The list as it is kept: every pinned project (#259), and the newest MAX_RECENTS of the rest, so a project pinned
 * long ago is never rotated off by others opened since. `keep` is an entry this opening may not push off the end
 * (#217): it holds one of the places, and the newest of the others fill the rest.
 */
function capped(list: RecentEntry[], keep?: RecentEntry): RecentEntry[] {
  let room = MAX_RECENTS - (keep && keep.pinned !== true ? 1 : 0);
  return list.filter((r) => r.pinned === true || r === keep || room-- > 0);
}

/** An entry with its pin as given; an unpinned one carries no flag at all, as entries listed before pins did. */
function withPin<T extends RecentProject>(r: T, pinned: boolean): T {
  const { pinned: _was, ...rest } = r;
  return (pinned ? { ...rest, pinned: true } : rest) as T;
}

/**
 * The folder a project opened in `dir` for the missing entry of `replaces` (Find folder…) moved from, when `dir` is that
 * entry's own folder, moved or renamed on its disk: the same project, by its ID, in the folder of the same identity on
 * its disk as when it was listed, with nothing at the old place (#6364). A copy of it (an editable ZIP opened again, a
 * Finder duplicate) is a new folder, and a move to another disk can't be told from one: neither is.
 */
export async function movedFrom(dir: string, projectId: string, replaces: string): Promise<string | undefined> {
  const old = (await loadSettings()).recents.find((r) => r.dir === replaces);
  if (!old || old.dir === dir || !listedFolderGone(old.dir) || !sameProject(old, { dir, name: '', openedAt: '', projectId }))
    return undefined;
  const folderId = folderIdentity(dir);
  return folderId !== undefined && old.folderId === folderId ? old.dir : undefined;
}

/**
 * Lists a project folder as the one opened last. `replaces` is the missing entry the author chose this folder for
 * (Find folder… on its card, #217): it is dropped when this is the same project and its old folder is still not
 * there, in the same save, so the list never shows both. A folder that already had its own entry takes it over only
 * when it is that entry's own folder, moved (#1541): another working copy of the same project (an editable ZIP opened
 * into two folders keeps its ID) is a separate workspace, and the missing entry keeps its place and its pin. Any other
 * project leaves that entry as it was, never pushed off the end of the list by this opening. A pinned project stays pinned when it is opened again, and when
 * its moved folder takes over its missing entry (#259); opening it takes no other project off the list.
 */
export async function addRecent(
  dir: string,
  name: string,
  projectId: string,
  replaces?: string,
  themeReleases?: readonly { id: string; digest: string }[] | null
) {
  const s = await loadSettings();
  // An older entry may name the same folder through a link: each entry's folder is resolved once, so the entries
  // dropped are exactly the ones whose pin is looked at.
  const real = canonicalDir(dir);
  const same = s.recents.filter((r) => r.dir === dir || canonicalDir(r.dir) === real);
  let rest = s.recents.filter((r) => !same.includes(r));
  const folderId = folderIdentity(dir);
  // What its card said of its publish target (#5310) stays until it is closed again: its project's, in this folder.
  const waiting = same.some((r) => r.editsWaiting === true && r.projectId === projectId);
  // The releases it moved off (#5353) stay with it too.
  const history = same.filter((r) => r.projectId === projectId).flatMap((r) => r.historyReleases ?? []);
  const entry: RecentEntry = {
    dir,
    name,
    openedAt: new Date().toISOString(),
    projectId,
    ...(folderId ? { folderId } : {}),
    ...(themeReleases?.length ? { themeReleases: themeReleases.map((p) => ({ id: p.id, digest: p.digest })) } : {}),
    ...(history?.length ? { historyReleases: history } : {}),
    ...(waiting ? { editsWaiting: true as const } : {})
  };
  // The pin stays with its project: another project put in a pinned project's old folder is not pinned for it.
  let pinned = same.some((r) => r.pinned === true && r.projectId === projectId);
  let old = replaces === undefined ? undefined : rest.find((r) => r.dir === replaces);
  // Listed already, this folder is the missing entry's only when it is the very folder that entry was listed with.
  const itsOwn = same.length === 0 || (folderId !== undefined && old?.folderId === folderId);
  if (old && listedFolderGone(old.dir) && sameProject(old, entry) && itsOwn) {
    pinned ||= old.pinned === true;
    // And those of the folder it moved from, whose entry it takes over.
    const moved = [...(entry.historyReleases ?? []), ...(old.historyReleases ?? [])];
    if (moved.length) entry.historyReleases = moved.filter((p, i) => moved.findIndex((q) => q.id === p.id && q.digest === p.digest) === i);
    rest = rest.filter((r) => r !== old);
    old = undefined;
  }
  // A pinned project opened again takes no other project's place, even one an unpin has left past the end.
  s.recents = pinned ? [withPin(entry, true), ...rest] : capped([entry, ...rest], old);
  await saveSettings();
}

/** Remembers the folder a new project was just created in. */
export async function rememberProjectParent(parent: string) {
  const s = await loadSettings();
  s.lastProjectParent = parent;
  await saveSettings();
}

/** Hiding Get started in a project hides it for the projects made after it too; Undo brings both back. */
export async function rememberGetStartedHidden(hidden: boolean) {
  const s = await loadSettings();
  if (!!s.getStartedHidden === hidden) return;
  if (hidden) s.getStartedHidden = true;
  else delete s.getStartedHidden;
  await saveSettings();
}

/** Who publications to a Git repository are by (#2662), or null when the user has not said yet. */
export async function publicationAuthor(): Promise<GitPublicationAuthor | null> {
  const a = (await loadSettings()).publicationAuthor;
  return a ? { ...a } : null;
}

/** Keep who publications to a Git repository are by (checkedAuthor), for every project; throws `invalid` for one a commit cannot name. */
export async function setPublicationAuthor(author: unknown): Promise<GitPublicationAuthor> {
  const checked = checkedAuthor(author);
  if (!checked) throw Object.assign(new Error('Give a name and one email address to push as.'), { code: 'invalid' });
  const s = await loadSettings();
  const before = s.publicationAuthor;
  s.publicationAuthor = checked;
  try {
    await saveSettings();
  } catch (e) {
    // Not saved, so not kept either: the card asks again.
    if (before) s.publicationAuthor = before;
    else delete s.publicationAuthor;
    throw e;
  }
  return { ...checked };
}

/** The folder the last new project was created in, when it is still a folder. */
export async function usableProjectParent(): Promise<string | undefined> {
  const last = (await loadSettings()).lastProjectParent;
  if (!last) return undefined;
  try {
    return (await fs.stat(last)).isDirectory() ? last : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pins a listed project folder, or unpins it (#259). A pinned project stays listed however many others are opened
 * after it; unpinned, it takes its place among the rest by when it was last opened again, and goes once newer ones
 * fill the list. A folder not on the list stays off it: the answer says whether it was listed.
 */
export async function pinRecent(dir: string, pinned: boolean): Promise<boolean> {
  const s = await loadSettings();
  const at = s.recents.findIndex((r) => r.dir === dir);
  if (at < 0) return false;
  const was = s.recents[at].pinned === true;
  if (was !== pinned) s.recents = s.recents.map((r, i) => (i === at ? withPin(r, pinned) : r));
  // Written even when the list already says so, so an answer never comes before the pin is on disk.
  try {
    await saveSettings();
  } catch (e) {
    // Not saved: the entry goes back as it was (unless a later pin or unpin has changed it since), so the list never
    // shows a pin a restart would lose, and the same request can be made again.
    if (was !== pinned) s.recents = s.recents.map((r) => (r.dir === dir && (r.pinned === true) === pinned ? withPin(r, was) : r));
    recentsChanged();
    throw e;
  }
  return true;
}

/**
 * Gives the recent entry of a project folder its site's current name (#31), keeping its place and the time it was
 * opened: a rename is no new opening. A folder not on the list stays off it. `editsWaiting`, as a project is closed: whether
 * its publish target had its edits then (#5310), kept for its Welcome card; null or left out keeps what the entry said.
 */
export async function renameRecent(dir: string, name: string, editsWaiting?: boolean | null) {
  const s = await loadSettings();
  const real = canonicalDir(dir);
  const at = s.recents.findIndex((r) => r.dir === dir || canonicalDir(r.dir) === real);
  if (at < 0) return;
  const was = s.recents[at];
  const waiting = editsWaiting ?? was.editsWaiting === true;
  if (was.name !== name || (was.editsWaiting === true) !== waiting) {
    s.recents = s.recents.map((r, i) => {
      if (i !== at) return r;
      const { editsWaiting: _was, ...rest } = r;
      return { ...rest, name, ...(waiting ? { editsWaiting: true as const } : {}) };
    });
    renames++;
  }
  // Nothing to write, or wait for, once every rename is on disk: closing a project never waits on the disk for nothing
  // (or on another setting's write). A rename whose write failed, or has not finished, is written again.
  else if (renamesSaved >= renames) return;
  await saveSettings();
}

/**
 * Record the releases a listed project now uses (#5350): its theme's, and those its theme definitions came from (#5352).
 * What keeps those releases kept for it while its folder can't be read (recentThemeReleases), as the project's theme
 * lock changes while it is open. None for a theme the app ships, which pins no release.
 */
export async function setRecentThemeReleases(
  dir: string,
  pins: readonly { id: string; digest: string }[],
  movedOff: readonly { id: string; digest: string }[] = []
) {
  const s = await loadSettings();
  // The entry the project was listed under, by its own folder first: resolving every entry's folder could wait on a share.
  let at = s.recents.findIndex((r) => r.dir === dir);
  if (at < 0) {
    const real = canonicalDir(dir);
    at = s.recents.findIndex((r) => canonicalDir(r.dir) === real);
  }
  if (at < 0) return;
  const key = (list: readonly { id: string; digest: string }[] | undefined) => (list ?? []).map((p) => `${p.id}\n${p.digest}`).join('\n');
  // Added to, never taken from (#5353): a release a write while it was open didn't name is still one its Undo needs.
  const was = s.recents[at].historyReleases ?? [];
  const history = [...was, ...movedOff.filter((p) => !was.some((q) => q.id === p.id && q.digest === p.digest))];
  if (key(s.recents[at].themeReleases) !== key(pins) || key(s.recents[at].historyReleases) !== key(history)) {
    s.recents = s.recents.map((r, i) => {
      if (i !== at) return r;
      const { themeReleases: _, historyReleases: __, ...rest } = r;
      return {
        ...rest,
        ...(pins.length ? { themeReleases: pins.map((p) => ({ id: p.id, digest: p.digest })) } : {}),
        ...(history.length ? { historyReleases: history.map((p) => ({ id: p.id, digest: p.digest })) } : {})
      };
    });
    renames++;
  }
  // Recorded already: written again only while an earlier write of the list failed or hasn't finished, as a rename is.
  else if (renamesSaved >= renames) return;
  await saveSettings();
}

/** Whether a listed project's folder no longer holds it, checked without blocking: a folder on a share that has stopped
 *  answering holds up its own entry, never every request. */
const listedMissing = (dir: string) =>
  fs.access(join(dir, MANIFEST)).then(
    () => false,
    () => true
  );

/** An Open Recent check still under way: its answer, and whether anyone has stopped waiting for it. */
interface RecentCheck {
  missing: Promise<boolean>;
  late: boolean;
}

/** The Open Recent checks still under way, by folder: a share that has stopped answering is asked once, however often
 *  it is asked about, so its checks never pile up in the file system's worker threads. */
const recentChecks = new Map<string, RecentCheck>();

/** How long Open Recent waits to hear whether a listed folder is still there. */
const RECENT_CHECK_MS = 1500;

const foundListeners = new Set<(dir: string) => void>();

/**
 * Calls `listener` with a listed folder whose check answered that it still holds its project only after Open Recent had
 * stopped waiting (#4146): a slow disk, its entry shown unavailable meanwhile, which the menus can offer again without
 * asking the folder once more. Returns the call that stops it.
 */
export function onRecentFound(listener: (dir: string) => void): () => void {
  foundListeners.add(listener);
  return () => void foundListeners.delete(listener);
}

/**
 * Whether a project chosen from Open Recent or the App menu (#4146) is not to be opened from `dir` now: its folder no
 * longer holds it, or did not answer within RECENT_CHECK_MS (a share that has stopped answering). Never blocks: such a
 * share is never then read synchronously, which would hold the whole app until it answered. Each call asks again once
 * the last check has answered.
 */
export function recentUnavailable(dir: string): Promise<boolean> {
  let check = recentChecks.get(dir);
  if (!check) {
    const started: RecentCheck = { missing: listedMissing(dir), late: false };
    check = started;
    recentChecks.set(dir, started);
    void started.missing.then((missing) => {
      recentChecks.delete(dir);
      // Still listed, and there after all: the menus offer it again (onRecentFound).
      if (!started.late || missing || !cache?.recents.some((r) => r.dir === dir)) return;
      for (const listener of [...foundListeners])
        try {
          listener(dir);
        } catch (e) {
          console.warn('A recent projects listener failed:', e);
        }
    });
  }
  const asked = check;
  return new Promise<boolean>((done) => {
    const wait = setTimeout(() => {
      asked.late = true;
      done(true);
    }, RECENT_CHECK_MS);
    wait.unref?.();
    void asked.missing.then((missing) => {
      clearTimeout(wait);
      done(missing);
    });
  });
}

/**
 * The recent projects as File → Open Recent and the App menu offer them (#4146): only what names and orders them, and
 * whether each is still there, with none of the brief, icon or layout a Welcome card reads.
 */
export async function recentChoices(): Promise<RecentChoice[]> {
  const s = await loadSettings();
  return Promise.all(
    s.recents.map(async (r) => ({
      dir: r.dir,
      name: r.name,
      ...(r.pinned === true ? { pinned: true } : {}),
      // A folder on a share that has stopped answering is shown unavailable: one silent share never holds up the menus.
      missing: await recentUnavailable(r.dir)
    }))
  );
}

/**
 * The recent projects as the startup chat looks through them (#6720): Welcome's list, newest first, with what a project
 * is found by (its name, and its brief's description while its folder is there) and nothing a card draws. A folder on a
 * share that has stopped answering counts as missing, as the menus count it, so one silent share never holds up an answer.
 */
export async function recentsToFind() {
  return lookupEntries((await loadSettings()).recents);
}

/** Only the isolated driver can opt into lookup for teaching. Check the whole set
 * before reading any briefs. Never mix personal recents with fixture rows. */
export async function recentsToTeach() {
  const root = process.env.SITEORIGIN_WELCOME_PROJECTS;
  if (!root) return [];
  const profile = app.getPath('userData');
  const workspace = join(dirname(profile), 'workspace');
  if (
    basename(profile) !== 'profile' ||
    process.env.SITEORIGIN_HEADLESS !== '1' ||
    process.env.SITEORIGIN_USER_DATA !== profile ||
    process.env.SITEORIGIN_HOME !== workspace ||
    root !== join(workspace, 'SiteOrigin') ||
    canonicalDir(root) !== root
  )
    throw new Error('Welcome teaching requires an isolated workspace.');
  const { recents } = await loadSettings();
  if (!recents.every(({ dir }) => dirname(dir) === root && /^welcome-[0-9]+$/.test(basename(dir)) && canonicalDir(dir) === dir))
    throw new Error('Unexpected project in the Welcome teaching workspace.');
  return lookupEntries(recents);
}

async function lookupEntries(
  recents: RecentEntry[]
): Promise<{ dir: string; name: string; openedAt: string; pinned?: boolean; missing?: boolean; description?: string; unread?: boolean }[]> {
  return Promise.all(
    recents.map(async (r) => {
      const missing = await recentUnavailable(r.dir);
      // Its brief is waited for no longer than its folder was: a share that stops answering after it says it is there
      // leaves the project found by its name alone.
      const description = missing
        ? ''
        : await new Promise<string | null>((done) => {
            const wait = setTimeout(() => done(null), RECENT_CHECK_MS);
            wait.unref?.();
            void briefDescription(r.dir).then((d) => {
              clearTimeout(wait);
              done(d);
            });
          });
      return {
        dir: r.dir,
        name: r.name,
        openedAt: r.openedAt,
        ...(r.pinned === true ? { pinned: true } : {}),
        ...(missing ? { missing: true } : {}),
        ...(description ? { description } : {}),
        // Not known: its brief didn't answer in time, so it may match words its name doesn't have.
        ...(description === null ? { unread: true } : {})
      };
    })
  );
}

export async function recents(): Promise<RecentProject[]> {
  const s = await loadSettings();
  // Only a pin given as one counts: a hand-edited file can hold anything.
  return Promise.all(
    s.recents.map(
      async ({
        folderId: _kept,
        themeReleases: _releases,
        historyReleases: _history,
        editsWaiting,
        openTasks: _tasks,
        openNotes: _notes,
        ...r
      }) => {
        const missing = await listedMissing(r.dir);
        // Read from the folder each time, so a card says what the project's brief says now, however it was changed.
        const [description, icon, layout, work] = missing
          ? ['', '', null, null]
          : await Promise.all([briefDescription(r.dir), siteIcon(r.dir), savedLayout(r.dir), openWork(r.dir)]);
        return {
          ...withPin(r, r.pinned === true),
          missing,
          ...(description ? { description } : {}),
          ...(icon ? { icon } : {}),
          ...(layout ? { layout } : {}),
          // Only a flag given as one counts, and only for a folder still there.
          ...(editsWaiting === true && !missing ? { editsWaiting: true as const } : {}),
          ...(work?.tasks ? { openTasks: work.tasks } : {}),
          ...(work?.notes ? { openNotes: work.notes } : {})
        };
      }
    )
  );
}

/** The most of a theme lock read to learn which release it records: a lock that holds more is none this app wrote. */
const MAX_THEME_LOCK_BYTES = 4 * 1024 * 1024;
/** How long a recent project's theme lock is waited for: collection runs while theme changes and openings wait for it. */
const THEME_LOCK_READ_MS = 2000;
/** A release's `pack.json` digest, as a theme lock records it. */
const DIGEST = /^[0-9a-f]{64}$/;

/**
 * The releases of their themes the projects on the recent list record (#5350), each as its theme lock records it on
 * disk now, or as it did when the project was last opened when the lock isn't there or can't be read: what keeps a
 * release kept for a project (packs/kept-releases.ts). Both give the releases its theme definitions came from too, a
 * theme's the project mixes sections in from included (#5352). `settled` is false when a lock didn't answer in time (a share that doesn't respond), so its project
 * may use another release than it recorded, or when the settings themselves couldn't be read: no release should go on
 * the word of these pins then.
 */
export async function recentThemeReleases(): Promise<{ pins: { id: string; digest: string }[]; settled: boolean }> {
  const s = await loadSettings();
  // Settings that couldn't be read hold no recent projects of their own: not that there are none.
  if (unread) return { pins: [], settled: false };
  let settled = true;
  const pins = await Promise.all(
    s.recents.map(async (r): Promise<{ id: string; digest: string }[]> => {
      // Only pins given as ones count: a hand-edited file can hold anything.
      const pinsOf = (list: unknown) =>
        (Array.isArray(list) ? list : []).filter(
          (p): p is { id: string; digest: string } => !!p && typeof p.id === 'string' && typeof p.digest === 'string'
        );
      const recorded = pinsOf(r.themeReleases);
      // The releases its History can return to (#5353), whatever its lock says now.
      const history = pinsOf(r.historyReleases);
      // The project's own theme lock when it can be read and names a theme, so a project updated since keeps only the
      // release it uses now. Not there, not readable in time (a drive that isn't connected, a share that doesn't answer),
      // or damaged: what it recorded when it was last opened stands for it.
      const read = async (): Promise<{ id: string; digest: string }[] | null> => {
        const file = join(r.dir, 'siteorigin', 'theme-lock.json');
        const st = await fs.lstat(file);
        if (!st.isFile() || st.size > MAX_THEME_LOCK_BYTES) return null;
        const lock = JSON.parse(await fs.readFile(file, 'utf8')) as {
          theme?: { id?: unknown; digest?: unknown };
          components?: unknown;
        } | null;
        const theme = lock?.theme;
        if (typeof theme?.id !== 'string') return null;
        // A theme with no digest (one the app ships) pins no release; a digest that is none is a damaged lock.
        if (theme.digest !== undefined && (typeof theme.digest !== 'string' || !DIGEST.test(theme.digest))) return null;
        const pins = theme.digest === undefined ? [] : [{ id: theme.id, digest: theme.digest }];
        // The release each theme definition came from, where its entry records one (#5352).
        const components = lock?.components;
        if (components && typeof components === 'object')
          for (const entry of Object.values(components as Record<string, unknown>)) {
            const { theme: id, digest } = (entry && typeof entry === 'object' ? entry : {}) as { theme?: unknown; digest?: unknown };
            if (
              typeof id === 'string' &&
              typeof digest === 'string' &&
              DIGEST.test(digest) &&
              !pins.some((p) => p.id === id && p.digest === digest)
            )
              pins.push({ id, digest });
          }
        return pins;
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((done) => (timer = setTimeout(() => done('late'), THEME_LOCK_READ_MS)));
      const onDisk = await Promise.race([read().catch(() => null), late]);
      clearTimeout(timer);
      if (onDisk === 'late') settled = false;
      return [...(onDisk === 'late' ? recorded : (onDisk ?? recorded)), ...history];
    })
  );
  return { pins: pins.flat(), settled };
}

/** The most of an icon a card reads: the 180px PNG every save draws is a small fraction of this. */
const MAX_ICON_BYTES = 256 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The site's home-screen icon in `dir` as a PNG data URL, or '' when there is none that can be used. Every save draws
 * it, opaque, from the favicon or the site's monogram (main/project/site-icons.ts), so a card shows the site as its
 * visitors' phones do. Only a regular file that starts as a PNG is read: not a link, not a folder, nothing oversized.
 */
async function siteIcon(dir: string): Promise<string> {
  try {
    const file = join(dir, 'static', APPLE_TOUCH_ICON);
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > MAX_ICON_BYTES) return '';
    const bytes = await fs.readFile(file);
    if (bytes.length > MAX_ICON_BYTES || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return '';
    return `data:image/png;base64,${bytes.toString('base64')}`;
  } catch {
    return '';
  }
}

/** What each of the layout's fields can be (shared/api LocalWorkspaceState): anything else is left out. */
const LAYOUT_FIELDS: Record<keyof SavedLayout, (v: unknown) => boolean> = {
  leftTab: (v) => typeof v === 'string',
  leftWidth: (v) => typeof v === 'number',
  rightWidth: (v) => typeof v === 'number',
  aiOpen: (v) => typeof v === 'boolean',
  viewport: (v) => typeof v === 'number',
  zoom: (v) => typeof v === 'number' || v === 'fit'
};

/**
 * Where the editor last drew the project in `dir`'s panels and page, from its workspace file, or null when it has none
 * that can be read. The file is read just as opening the project reads it (controller openTrusted), whatever its size
 * and wherever a link leads, so the outline drawn from the card and the editor that replaces it start from the same
 * state, each checking the fields the same way (renderer store.ts restoreLayout). Only these fields are kept, each when
 * it is of the right kind: nothing else in the file (unsent messages) reaches Welcome.
 */
async function savedLayout(dir: string): Promise<SavedLayout | null> {
  try {
    const file = join(dir, '.siteorigin', 'workspace.json');
    // Only a file, where a link leads too: never a pipe or a device, which a read would wait on with every card.
    if (!(await fs.stat(file)).isFile()) return null;
    const saved: unknown = JSON.parse((await readIfExists(file)) ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
    const layout: Record<string, unknown> = {};
    for (const [key, fits] of Object.entries(LAYOUT_FIELDS)) {
      const v = (saved as Record<string, unknown>)[key];
      if (fits(v)) layout[key] = v;
    }
    return Object.keys(layout).length ? (layout as SavedLayout) : null;
  } catch {
    return null;
  }
}

/** The most of a brief a card reads: a brief within its limits is far smaller. */
const MAX_BRIEF_BYTES = 1024 * 1024;

/** The description of the project brief (#518) in `dir`, or '' when it has none, or none that can be read. */
async function briefDescription(dir: string): Promise<string> {
  try {
    const file = join(dir, BRIEF_FILE);
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > MAX_BRIEF_BYTES) return '';
    return storedBriefDescription(await fs.readFile(file, 'utf8'));
  } catch {
    return '';
  }
}

export async function removeRecent(dir: string) {
  const s = await loadSettings();
  s.recents = s.recents.filter((r) => r.dir !== dir);
  await saveSettings();
}

export async function isTrusted(dir: string, configHash: string): Promise<boolean> {
  const s = await loadSettings();
  return s.trusted[dir] === configHash;
}

/** Whether `dir` was trusted before, with setup files it no longer has: asked about again as a change. */
export async function wasTrusted(dir: string): Promise<boolean> {
  const s = await loadSettings();
  return dir in s.trusted;
}

export async function trust(dir: string, configHash: string) {
  const s = await loadSettings();
  s.trusted[dir] = configHash;
  await saveSettings();
}

/** Folders whose trust was forgotten in memory but not yet on disk (the save failed). */
const unsavedUntrust = new Set<string>();

/**
 * Forget any trust given to `dir`: a new folder there (a project just unpacked) asks again before its tools run. The
 * settings are saved when a record goes, and again for a removal whose save failed earlier, so the old record cannot
 * come back after a restart. Settings that could not be read at start are neither overwritten nor trusted to hold no
 * record: that is refused.
 */
export async function untrust(dir: string) {
  const s = await loadSettings();
  if (unread) throw new Error('SiteOrigin Studio could not read its settings when it started. Restart it, then try again.');
  if (!(dir in s.trusted) && !unsavedUntrust.has(dir)) return;
  delete s.trusted[dir];
  unsavedUntrust.add(dir);
  await saveSettings();
  unsavedUntrust.delete(dir);
}

/**
 * Forget any trust given to `dir` or to a folder inside it: a folder just made there (a repository cloned from a link,
 * #4578) holds nothing any record was given for, wherever in it a project turns out to be.
 */
export async function untrustWithin(dir: string) {
  const s = await loadSettings();
  if (unread) throw new Error('SiteOrigin Studio could not read its settings when it started. Restart it, then try again.');
  const inside = (k: string) => k === dir || k.startsWith(dir.endsWith(sep) ? dir : dir + sep);
  for (const k of [...Object.keys(s.trusted).filter(inside), ...[...unsavedUntrust].filter(inside)]) await untrust(k);
}

// ---------------------------------------------------------------------------
// Credentials: kept in a local file readable only by the current user account, and encrypted with a key the operating
// system keeps once the author turned that on (credential-protection.ts). Never written to projects, logs or exports.
// ---------------------------------------------------------------------------

const credFile = () => join(app.getPath('userData'), 'api-keys.json');
// A cloud provider's key is never sent to a local server, so the local provider has no environment fallback.
const ENV_KEYS: Partial<Record<ProviderId, string>> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };

/** Every provider chat can use. */
const PROVIDERS: readonly ProviderId[] = ['siteorigin', 'openai', 'anthropic', 'local'];
export const isProviderId = (v: unknown): v is ProviderId => typeof v === 'string' && (PROVIDERS as readonly string[]).includes(v);
const isRouting = (v: unknown): v is AiRouting => v === 'automatic' || v === 'fixed';
/** The providers a key can be saved for: any other name the editor window sends is refused, never stored. */
const KEY_PROVIDERS: readonly KeyProviderId[] = ['openai', 'anthropic', 'local'];
export const isKeyProviderId = (v: unknown): v is KeyProviderId =>
  typeof v === 'string' && (KEY_PROVIDERS as readonly string[]).includes(v);

/**
 * The saved key of each known provider: anything else in the file (another name, a value that is not a key) is left out,
 * and a damaged file holds none. Keys that are there but locked or unreadable reject, so a save never replaces them.
 */
async function readStoredKeys(): Promise<Partial<Record<ProviderId, string>>> {
  const text = await readCredentialFile(credFile()).catch((e: unknown) =>
    Promise.reject(new Error(unreadableCredentials('Your API keys', e), { cause: e }))
  );
  let stored: unknown;
  try {
    stored = JSON.parse(text ?? '{}');
  } catch {
    return {};
  }
  const keys: Partial<Record<ProviderId, string>> = {};
  if (!isRecord(stored)) return keys;
  for (const provider of KEY_PROVIDERS) {
    const key = Object.hasOwn(stored, provider) ? stored[provider] : undefined;
    if (typeof key === 'string' && key) keys[provider] = key;
  }
  return keys;
}

/**
 * Every provider key the app holds (stored, and a development build's from the environment), for a publication to be
 * searched for (#1154): never shown, logged or sent. A key file that is there but cannot be read rejects, rather than
 * passing as one with no keys.
 */
export async function keyValues(): Promise<string[]> {
  const text = await readCredentialFile(credFile()).catch((e: unknown) => {
    throw new Error(
      e instanceof CredentialsLockedError
        ? unreadableCredentials('Your API keys', e)
        : 'Your API keys could not be read, so the website could not be checked for them.',
      { cause: e }
    );
  });
  let stored: unknown = {};
  try {
    stored = text === null ? {} : JSON.parse(text);
  } catch {
    throw new Error('Your API keys file is damaged, so the website could not be checked for them. Save your keys again in Settings.');
  }
  const values =
    stored && typeof stored === 'object'
      ? Object.values(stored as Record<string, unknown>).filter((v): v is string => typeof v === 'string' && v !== '')
      : [];
  for (const provider of Object.keys(ENV_KEYS) as ProviderId[]) {
    const env = envKey(provider);
    if (env) values.push(env);
  }
  // The SiteOrigin AI session's secrets too; reading them never starts a session.
  values.push(
    ...(await siteOriginSession()
      .secrets()
      .catch((e: unknown) =>
        Promise.reject(
          new Error(`${unreadableCredentials('Your SiteOrigin AI session', e)} The website could not be checked for it.`, { cause: e })
        )
      ))
  );
  return values;
}

/** Key saves go one after another, so two at once never lose one of them. */
let keySaves: Promise<unknown> = Promise.resolve();

export async function setKey(provider: unknown, key: unknown) {
  // Checked before anything is read or written, so a refused key leaves the saved one as it was.
  if (!isKeyProviderId(provider)) throw new Error(provider === 'siteorigin' ? 'SiteOrigin AI needs no key.' : 'Unknown provider.');
  if (key !== null && typeof key !== 'string') throw new Error('An API key is text, or nothing to remove the saved one.');
  const trimmed = key?.trim() ?? '';
  const problem = provider === 'local' && trimmed ? localKeyProblem(trimmed) : null;
  if (problem) throw new Error(problem);
  const save = keySaves.then(async () => {
    const keys = await readStoredKeys();
    if (trimmed) keys[provider] = trimmed;
    else delete keys[provider];
    await writeCredentialFile(credFile(), JSON.stringify(keys));
  });
  keySaves = save.catch(() => undefined);
  await save;
  // What the server said with the old key says nothing about the new one.
  keyChecks.delete(provider);
  if (provider === 'local') {
    localChecks.clear();
    checkEpoch++;
  }
}

/** Development builds may use provider keys from the environment as a documented override. */
function envKey(provider: ProviderId): string | undefined {
  const name = ENV_KEYS[provider];
  if (app.isPackaged || !name) return undefined;
  return process.env[name] || undefined;
}

/** The key requests to `provider` use, or null when there is none. Rejects when the saved keys are locked or unreadable. */
export async function getKey(provider: KeyProviderId): Promise<{ key: string; source: ProviderStatus['source'] } | null> {
  return keyFrom(await readStoredKeys(), provider);
}

function keyFrom(
  saved: Partial<Record<ProviderId, string>>,
  provider: ProviderId
): { key: string; source: ProviderStatus['source'] } | null {
  const stored = saved[provider];
  if (stored) return { key: stored, source: 'stored' };
  const env = envKey(provider);
  if (env) return { key: env, source: 'environment' };
  return null;
}

export async function providerStatuses(): Promise<ProviderStatus[]> {
  const out: ProviderStatus[] = [];
  // Read once for all three. Keys that cannot be read are none to use, and each provider says why.
  let saved: Partial<Record<ProviderId, string>> = {};
  let keysProblem: string | null = null;
  try {
    saved = await readStoredKeys();
  } catch (e) {
    keysProblem = (e as Error).message;
  }
  const locked = keysProblem ? { keysProblem } : {};
  const { local, models } = (await loadSettings()).settings.ai;
  // The free tier needs no key, so saved keys that can't be read say nothing about it. It can always be chosen; what
  // it last showed (a test, a chat request) says whether it answered.
  out.push({
    id: 'siteorigin',
    label: PROVIDER_LABELS.siteorigin,
    configured: true,
    source: null,
    storage: 'local-file',
    models: PROVIDER_MODELS.siteorigin,
    disclosure: SITEORIGIN_AI_DISCLOSURE,
    ...(siteOriginCheck ? { serviceCheck: siteOriginCheck } : {})
  });
  for (const id of ['openai', 'anthropic'] as KeyProviderId[]) {
    // Nor is a development build's from the environment: a request asks for the saved keys first (getKey).
    const k = keysProblem ? null : keyFrom(saved, id);
    const checked = k ? keyChecks.get(id) : undefined;
    out.push({
      id,
      label: PROVIDER_LABELS[id],
      configured: !!k,
      source: k?.source ?? null,
      storage: 'local-file',
      models: PROVIDER_MODELS[id],
      ...(k ? { keyHint: k.key.slice(-4) } : {}),
      ...(checked && k && checked.model === models[id] && checked.digest === keyDigest(k.key) ? { keyCheck: checked.check } : {}),
      ...locked
    });
  }
  // A local server needs no key: it is ready to try once its address is acceptable.
  const url = checkLocalBaseURL(local.baseURL, local.allowRemote);
  const key = keyFrom(saved, 'local');
  out.push({
    id: 'local',
    label: PROVIDER_LABELS.local,
    configured: url.ok,
    source: key?.source ?? null,
    storage: 'local-file',
    models: [],
    ...locked,
    ...(url.ok && url.remote ? { warning: `Project content is sent to ${new URL(url.url).host}, which is not this computer.` } : {}),
    ...(url.ok && localChecks.has(checkKey(url.url, localModelFor(local)))
      ? { check: localChecks.get(checkKey(url.url, localModelFor(local)))!.check }
      : {})
  });
  return out;
}

/**
 * The saved local server. A model server the app runs itself can supply the same shape without Settings. `ai` is
 * the settings already read for this request, so the provider and the model come from the same reading. Saved keys that
 * are locked are none here: most local servers need none, and one that does says so.
 */
export async function localEndpoint(ai?: AppSettings['ai']): Promise<LocalEndpoint> {
  const { local } = ai ?? (await loadSettings()).settings.ai;
  return {
    baseURL: local.baseURL,
    allowRemote: local.allowRemote,
    toolMode: local.toolMode,
    contextWindow: local.contextWindow,
    model: localModelFor(local),
    apiKey: (await getKey('local').catch(() => null))?.key ?? null
  };
}

// ---------------------------------------------------------------------------
// The free SiteOrigin AI tier (#3865): one session for the app, and what the service last showed.
// ---------------------------------------------------------------------------

let siteOriginCheck: ServiceCheck | undefined;
let session: SiteOriginSession | null = null;

/**
 * Where the tier is served: the production origin, or in a development build `SITEORIGIN_HOSTED_AI_URL` (an https
 * origin, or http on a loopback address for a fake server), as a test or a staging service needs.
 */
export function siteOriginOrigin(): string {
  return (!app.isPackaged && serviceOrigin(process.env.SITEORIGIN_HOSTED_AI_URL)) || SITEORIGIN_AI_ORIGIN;
}

/** The app's session with the tier, made the first time it is needed; it asks the service for nothing until a request. */
export function siteOriginSession(): SiteOriginSession {
  return (session ??= createSiteOriginSession({
    origin: siteOriginOrigin(),
    file: join(app.getPath('userData'), 'siteorigin-ai-session.json')
  }));
}

/** What a request to the tier showed, for Settings and Chat, until the next one. */
export function recordSiteOriginCheck(check: ServiceCheck): void {
  siteOriginCheck = check;
}

/** Taken before the saved key is read, so a request made with a key replaced meanwhile records nothing. */
export const localCheckEpoch = () => checkEpoch;

/**
 * A recorder for what requests to one server and chosen model show. Each server and model keeps its own last check,
 * so a late answer about one never replaces what is known about another, and a recorder made before the server key
 * changed records nothing. A model list that reads fine shows the server is there, not that the model can chat: it
 * clears only a failure to reach the server or find the model on it, and, for the server's first model, a check of a
 * model that is no longer first. A chat request or a connection test that worked clears any failure.
 */
export function localCheckRecorder(at: { baseURL: string; model: string }, epoch = checkEpoch) {
  const server = localServerKey(at.baseURL);
  return (check: LocalCheck | { listed: string[] }, resolved = at.model) => {
    if (!server || epoch !== checkEpoch) return;
    const key = checkKey(server, at.model);
    if (!('listed' in check)) {
      localChecks.set(key, { check, resolved });
      return;
    }
    const known = localChecks.get(key);
    if (!known) return;
    const moved = !at.model && known.resolved !== check.listed[0];
    if (moved || (!known.check.ok && known.check.stage === 'server')) localChecks.delete(key);
  };
}
