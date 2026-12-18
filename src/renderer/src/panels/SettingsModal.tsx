import './SettingsModal.css';
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react';
import {
  TriangleAlert,
  Check,
  CircleAlert,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  History,
  Info,
  KeyRound,
  Keyboard,
  Laptop,
  Mic,
  Monitor,
  Moon,
  Server,
  Palette,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2
} from 'lucide-react';
import type {
  AppSettings,
  CredentialProtection,
  GitRuntimeInfo,
  SettingsPatch,
  ProviderConnectResult,
  ProviderId,
  ProviderTestResult
} from '@shared/api';
import { PROVIDER_BILLING_URLS } from '@shared/links';
import { checkRelayUrl, DEFAULT_RELAY_URL, RELAY_URL_ENV, resolveRelayUrl } from '@shared/live/relay-url';
import { api, getState, setState, toast, useStore, confirmDialog, refreshProviders, saveSettings, setProviders } from '../store';
import type { State } from '../store';
import {
  keyKnownBroken,
  LOCAL_REASON,
  localProblem,
  modelPickerRows,
  providerToActivate,
  setUpRows,
  type LocalListing,
  type ModelPickerRow
} from '../lib/modelPicker';
import { defaultChatModel, sameChatModel } from '../lib/chatModel';
import { localStudentName, STUDIO_ONE } from '@shared/ai-students';
import { useEditorModels } from '../lib/editor-models';
import { EditorModels } from './EditorModels';
import { DialogHandoff, dialogOpener, Modal, Segmented, Spinner, SwitchRow, Tabs } from '../components/ui';
import { DisclosureMark } from '../components/Disclosure';
import { aiFeaturesOn } from '../lib/ai-features';
import { useMediaMatch } from '../lib/use-media-match';
import { setAiFeatures as switchAiFeatures } from '../lib/ai-switch';
import { Tooltip } from '../components/Tooltip';
import { InlineRow, LocalModelSettings, StackedRow, type LocalServerStatus } from './LocalModelSettings';
import { serviceStatus, SiteOriginAiSettings } from './SiteOriginAiSettings';
import { checkLocalBaseURL, keyDoubt, localKeyProblem, localModelName, localUntouched } from '@shared/local';
import { PROVIDER_LABELS } from '@shared/turn-model';
import { FRONTIER_PROVIDERS, isFrontierProvider, type FrontierProvider } from '@shared/ai-routing';
import { MyThemes } from './MyThemes';
import { DictationSettings } from './DictationSettings';
import { HostingSettings } from './HostingSettings';
import { SHORTCUT_SEARCH, ShortcutsSection } from './ShortcutSettings';
import { SettingsGroup, SettingsPage } from './SettingsPage';
import { AI_IMAGE_PRIVACY, AI_TEXT_FILE_PRIVACY, autoAltNote, describerPrivacy } from '../lib/ai-privacy';
import { routeOf } from '@shared/auto-alt';
import { useDescriberChoice } from '../components/AltWriter';
import { ENDPOINT_CODE_DRAFT, hasDraft } from '../lib/pending';
import { ltrText, useI18n } from '../lib/i18n';
import { EDITOR_LOCALES, isEditorLanguage } from '@shared/i18n/locales';

/** Where the section list moves from beside the page to a row above it (SettingsModal.css says the same). */
const SETTINGS_NARROW = '(max-width: 760px)';

const Downloads = lazy(() => import('./Downloads').then(({ Downloads }) => ({ default: Downloads })));

/** A connection test's outcome, shown only while what it tested is still what is on screen. */
type TestResult = ProviderTestResult & { signature: string; provider: ProviderId; edits: number; draft: boolean };
type KeyNotice = { provider: ProviderId; kind: 'saved' | 'removed' | 'failed'; message?: string };
type ConnectionView = { tone: 'neutral' | 'ready' | 'problem' | 'busy'; icon: ReactNode; title: string; detail?: string };
/**
 * A hosted key's last failed Connect: what it found, for the key at that edit count and the model it asked. `foreign`
 * is the provider a key plainly belongs to, caught before anything was sent; `unchecked`, a Save anyway that failed.
 */
type ConnectFailure = { edits: number; model: string; result: ProviderTestResult; foreign?: ProviderId; unchecked?: boolean };

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');
const withArticle = (word: string) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
/** The Developer mode switch, which a chat turn that needed it opens Settings at. */
export const DEVELOPER_MODE_SWITCH = 'settings-developer-mode';
const GIT_SNAPSHOTS_SWITCH = 'settings-git-snapshots';
/** The switch that writes alt text for new images automatically (#4269). */
const AUTO_ALT_SWITCH = 'settings-auto-alt';
/** The AI features switch (#3385), which the way back to AI (AI assistant settings… with AI off) opens Settings at. */
export const AI_FEATURES_SWITCH = 'settings-ai-features';
/** The Default model menu's value for automatic routing (#3866), which no model's key can be. */
const AUTOMATIC_ROUTING = 'automatic-routing';
const focusById = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());
/** Focuses a select and opens its list, where the platform allows it. */
const openPicker = (id: string) => {
  const select = document.getElementById(id) as HTMLSelectElement | null;
  select?.focus();
  try {
    select?.showPicker();
  } catch {
    // Opening needs a user gesture some platforms do not see through a frame; focus alone still lands there.
  }
};

/**
 * The code editor the code workspace hands files to (#1483): the system's default app for each file, or an application
 * chosen here with the system's chooser (the main process checks it can be started).
 */
function CodeEditorRow({ editor, onDefault }: { editor: AppSettings['externalEditor']; onDefault: () => void }) {
  const { t } = useI18n('settings');
  // The main process's own words, or `failed` for the chooser not opening, said in the editor's language as it is now.
  const [problem, setProblem] = useState<string | { failed: true } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const choose = async () => {
    setChoosing(true);
    setProblem(null);
    try {
      const r = await api.app.chooseExternalEditor();
      if (r && r.ok) setState({ settings: r.settings });
      else if (r) setProblem(r.message);
    } catch {
      setProblem({ failed: true });
    } finally {
      setChoosing(false);
    }
  };
  const app = editor?.kind === 'app' ? editor : null;
  return (
    <InlineRow
      id="settings-code-editor"
      label={t('general.codeEditor')}
      hint={app ? t('general.codeEditorHintApp', { app: app.name }) : t('general.codeEditorHintSystem')}
      error={problem && (typeof problem === 'string' ? problem : t('general.codeEditorFailed'))}
    >
      <div className="settings-code-editor">
        <Tooltip label={app?.path && ltrText(app.path)}>
          <span className="settings-code-editor-name">{app ? app.name : t('general.codeEditorSystem')}</span>
        </Tooltip>
        <button type="button" className="btn btn-sm" disabled={choosing} onClick={() => void choose()}>
          {app ? t('general.codeEditorChange') : t('general.codeEditorChoose')}
        </button>
        {app && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onDefault}>
            {t('general.codeEditorUseSystem')}
          </button>
        )}
      </div>
    </InlineRow>
  );
}

/** Scrolls one provider's open setup into view once it has rendered, with its heading, so its key field, note and any recovery action are not left below the fold. */
function revealProvider(p: ProviderId) {
  setTimeout(() => {
    const body = document.getElementById(`settings-provider-${p}`);
    if (!body) return;
    // The heading (the row's toggle, which often has focus) is revealed with the setup under it. A row taller than the
    // panel shows its start, the heading then its status and that status's action (#5304). Its nearest edge can be its
    // bottom one (a row opened from the keyboard while scrolled out of sight above), which would leave the status cut
    // off above the panel, and aligning the setup alone would leave the focused heading cropped above it.
    const row = document.getElementById(`settings-provider-${p}-row`) ?? body;
    const panel = body.closest('.settings-panel');
    const pad = panel ? getComputedStyle(panel) : null;
    const room =
      panel && pad ? panel.clientHeight - (parseFloat(pad.scrollPaddingTop) || 0) - (parseFloat(pad.scrollPaddingBottom) || 0) : Infinity;
    row.scrollIntoView?.({ block: row.getBoundingClientRect().height > room ? 'start' : 'nearest' });
  }, 0);
}

export function SettingsModal() {
  const { t } = useI18n('settings');
  const settings = useStore((s) => s.settings);
  const settingsSaving = useStore((s) => s.settingsSaving > 0);
  const providers = useStore((s) => s.providers);
  const modal = useStore((s) => s.modal);
  // What opened Settings, as its dialog takes it: the Themes view opened from here returns focus there (#5148), since
  // Browse themes goes with Settings. Taken as it mounts, before the dialog moves focus inside (in an effect of its own).
  // On the first show the waiting dialog already took focus and hands its original opener on to us.
  const handed = useContext(DialogHandoff);
  const openedBy = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    openedBy.current = handed ?? dialogOpener();
  }, [handed]);
  // The provider whose setup is open in the Providers list (#3393), or none: only the one asked for (Add key or Set up
  // in a chat's model menu) opens by itself, or the default's on a first visit with nothing set up (#3772), so a plain
  // visit otherwise shows every provider at once. Opening one never changes the default model: the Default model menu
  // does, and so does setting one up while the default can't take a message (#1855).
  const [viewed, setViewed] = useState<ProviderId | null>(modal?.kind === 'settings' && modal.provider ? modal.provider : null);
  // Asked to set one provider up (a chat's model menu): focus starts on its row, so the next Tab enters its setup.
  const [askedFor] = useState(viewed);
  // Asked for one size of the offline editor (Welcome, #6979): kept until its row, which waits on main, has been shown.
  const [revealModel, setRevealModel] = useState(modal?.kind === 'settings' ? (modal.editorModel ?? null) : null);
  const modelRevealed = useCallback(() => setRevealModel(null), []);
  const [tab, setTab] = useState<string>(modal?.kind === 'settings' && modal.tab ? modal.tab : 'general');
  // Another section chosen before the row came: the author has moved on, and coming back must not move focus.
  useEffect(() => {
    if (tab !== 'ai') setRevealModel(null);
  }, [tab]);
  const [showKey, setShowKey] = useState(false);
  const [keys, setKeys] = useState<Record<ProviderId, string>>({ siteorigin: '', openai: '', anthropic: '', local: '' });
  // A relay address typed but not yet saved (null: none, the field shows what is saved). Kept here rather than in its
  // row, so switching sections keeps it and closing can ask about it, as it does about a typed key.
  const [relayDraft, setRelayDraft] = useState<string | null>(null);
  const narrow = useMediaMatch(SETTINGS_NARROW);
  const [testing, setTesting] = useState<ProviderId | null>(null);
  // What the running test was started with, so editing the key or model mid-test shows the new draft as untested.
  const [testingWith, setTestingWith] = useState('');
  // Whether the local server is unreachable or empty, which a typed server key cannot fix.
  const [localBlocked, setLocalBlocked] = useState(false);
  // The local server's state as its card last showed it, for what the rest of the page says about it.
  const [localServer, setLocalServer] = useState<LocalServerStatus | null>(null);
  // Each provider's last test result, kept while another provider's row is open (#3393).
  const [tests, setTests] = useState<Partial<Record<ProviderId, TestResult>>>({});
  // Bumped when a provider's own key is saved or removed: a test result is only ever for the key it used.
  const [keyRevisions, setKeyRevisions] = useState<Record<ProviderId, number>>({ siteorigin: 0, openai: 0, anthropic: 0, local: 0 });
  // Counts edits to each provider's typed key, so a test result never outlives the text it tested (the key itself
  // is not kept), and the edit count at which each provider's typed key last failed a test.
  const [keyEdits, setKeyEdits] = useState<Record<ProviderId, number>>({ siteorigin: 0, openai: 0, anthropic: 0, local: 0 });
  const [failedDrafts, setFailedDrafts] = useState<Partial<Record<ProviderId, number>>>({});
  // Bumped when the provider or model changes, so a result is never shown again for a setup it no longer describes
  // and a test still running for the old one is dropped when it answers.
  const testRun = useRef(0);
  // A provider's models, and for a local server its address and saved key, are its setup. Opening another provider's
  // row changes none of them, so a result stays with the provider it describes.
  const setupOf = (p: ProviderId) =>
    [settings?.ai.models[p] ?? '', p === 'local' ? `${settings?.ai.local.baseURL}\n${keyRevisions.local}` : ''].join('\n');
  const testedSetup = JSON.stringify((['siteorigin', 'openai', 'anthropic', 'local'] as const).map(setupOf));
  const lastSetup = useRef(testedSetup);
  useLayoutEffect(() => {
    if (lastSetup.current === testedSetup) return;
    const before = JSON.parse(lastSetup.current) as string[];
    lastSetup.current = testedSetup;
    // Only the providers whose setup changed lose their result.
    const changed = (['siteorigin', 'openai', 'anthropic', 'local'] as const).filter((p, i) => before[i] !== setupOf(p));
    testRun.current += 1;
    setTests((all) => Object.fromEntries(Object.entries(all).filter(([p]) => !changed.includes(p as ProviderId))));
    setTesting(null);
  }, [testedSetup]);
  const [keyNotice, setKeyNotice] = useState<KeyNotice | null>(null);
  // One key write at a time, so a second press cannot race the first or clear a newer draft.
  const [keyBusy, setKeyBusy] = useState(false);
  const keyWrite = useRef(false);
  const [replacing, setReplacing] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [modelDrafts, setModelDrafts] = useState<Partial<Record<ProviderId, string>>>({});
  // Connect (#3387): the provider whose typed key is being checked, and each provider's last failed Connect with the
  // edit count of the key it checked, so editing the key clears what it said.
  const [connecting, setConnecting] = useState<ProviderId | null>(null);
  const [connectFailures, setConnectFailures] = useState<Partial<Record<ProviderId, ConnectFailure>>>({});
  // What a hosted provider's key check last said aloud, in a live region the AI section keeps mounted.
  const [announcement, setAnnouncement] = useState('');
  // Providers whose key was saved with Save anyway this session, before anything could check it.
  const [savedUnchecked, setSavedUnchecked] = useState<Partial<Record<ProviderId, boolean>>>({});
  // A check of a hosted provider's saved key. It runs to the end whichever provider is on screen: only a change to the
  // key itself (Connect, Replace, Remove) makes what it finds obsolete, which `savedCheckRun` counts.
  const [savedChecking, setSavedChecking] = useState<ProviderId | null>(null);
  const savedCheckRun = useRef(0);
  const dropSavedCheck = () => {
    savedCheckRun.current += 1;
    setSavedChecking(null);
  };
  useEffect(() => void refreshProviders(), []);
  // Opened straight onto one provider (Add key from Chat): its setup is brought into view the same way.
  useEffect(() => void (viewed && revealProvider(viewed)), []);
  // The local server's models, for the Default model menu: asked when Local model is set up, and again when its server
  // or its card's last check changes. Only the newest answer is kept.
  const [localListing, setLocalListing] = useState<LocalListing>({ state: 'loading' });
  const listingNow = useRef(localListing);
  listingNow.current = localListing;
  const localConfigured = providers.some((p) => p.id === 'local' && p.configured);
  const localURL = settings?.ai.local.baseURL;
  const [localRevision, setLocalRevision] = useState(0);
  // Stable, as the local card's effects depend on it: its status, and a newer answer from its server re-lists models.
  const onLocalStatus = useCallback((status: LocalServerStatus | null) => {
    setLocalServer(status);
    if (status) setLocalRevision(status.revision);
  }, []);
  const listedFor = useRef<string | undefined>(localURL);
  // With AI features off main answers no question about the server, so nothing is asked, and what was known is dropped:
  // turned back on, the server is asked afresh rather than showing an answer from before, or the refusal (#3769).
  const aiOnNow = aiFeaturesOn({ settings });
  const editorModels = useEditorModels(!!settings && aiOnNow && (tab === 'ai' || tab === 'downloads'), true);
  const inChat = useStore((s) => !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0);
  // What Write with AI sends of a picture as the saved Settings stand (#4265): the chat's model may not be the one.
  const describerNow = useDescriberChoice(!!settings && aiOnNow && tab === 'ai');
  // Said only of the Settings as saved: while a change is being saved, the old answer is out of date.
  const describer = describerNow.current ? describerNow.choice : null;
  // Which ask the listing on screen answers: until the newest one does, it may describe an old address, or a server as
  // it was before AI went off.
  const listingAsked = useRef(0);
  const listingAnswered = useRef(0);
  useEffect(() => {
    if (!localConfigured || !aiOnNow) {
      listedFor.current = undefined;
      setLocalListing({ state: 'loading' });
      return;
    }
    let live = true;
    // A new address is being asked about: what the old one said, answer or failure, no longer describes the saved server.
    if (listedFor.current !== localURL) {
      listedFor.current = localURL;
      setLocalListing({ state: 'loading' });
    }
    const ask = ++listingAsked.current;
    const answer = (listing: LocalListing) => {
      if (!live) return;
      listingAnswered.current = ask;
      setLocalListing(listing);
    };
    void api.ai.localModels().then(
      (r) => answer({ state: 'listed', ok: r.ok, models: r.models, server: r.server, message: r.message }),
      () => answer({ state: 'listed', ok: false, models: [] })
    );
    return () => void (live = false);
  }, [localConfigured, localURL, localRevision, aiOnNow]);
  // A first visit with nothing set up (#3772), from Connect a provider say, lands on the default's setup rather than a
  // Default model menu with nothing in it. Decided once per visit, when the AI tab first shows with AI on and how every
  // provider stands is known (a set-up local server's models included, as they may be all there is to choose), and
  // never against the author: a row they opened or closed, or one asked for, wins. Saved keys that can't be read are
  // left to their own repair.
  const landed = useRef(viewed !== null || revealModel !== null);
  useEffect(() => {
    if (landed.current || !settings || tab !== 'ai' || !aiFeaturesOn({ settings })) return;
    if ((Object.keys(PROVIDER_LABELS) as ProviderId[]).some((id) => !providers.some((p) => p.id === id))) return;
    if (providers.some((p) => p.keysProblem)) return;
    if (localConfigured && (localListing.state !== 'listed' || listingAnswered.current !== listingAsked.current)) return;
    landed.current = true;
    if (!setUpRows(modelPickerRows(providers, settings.ai, localListing), settings.ai.provider).length)
      setViewed(settings.ai.editorModel ? settings.ai.provider : defaultChatModel(settings.ai).provider);
  }, [settings, tab, providers, localConfigured, localListing]);
  // A test still running when Settings closes describes nothing on screen, and must not switch Chat when it answers.
  useEffect(
    () => () => {
      testRun.current += 1;
      savedCheckRun.current += 1;
    },
    []
  );
  // Each change can change what Chat shows (the provider, the local server, its model or its last check).
  const updateSettings = useCallback(async (patch: SettingsPatch) => void (await saveSettings(patch)), []);
  // Opened straight to a section (from chat, say), focus starts on that section's tab rather than the first one.
  const loaded = !!settings;
  // Asked for one setting (Developer mode, from a chat turn that needed it), focus lands on its switch instead (#1329).
  // Asked for the keyboard shortcuts (Cmd/Ctrl+/, the command menu), in their search (#2267, #5911).
  const focusTarget =
    modal?.kind !== 'settings'
      ? null
      : modal.focus === 'developer-mode'
        ? DEVELOPER_MODE_SWITCH
        : modal.focus === 'git-snapshots'
          ? GIT_SNAPSHOTS_SWITCH
          : modal.focus === 'ai-features'
            ? AI_FEATURES_SWITCH
            : modal.focus === 'keyboard-shortcuts'
              ? SHORTCUT_SEARCH
              : null;
  useEffect(() => {
    if (!loaded) return;
    const target = focusTarget ? document.getElementById(focusTarget) : null;
    // A provider asked for (a chat's Set up) comes after a named setting and before the section's tab, so the next Tab
    // enters the setup that was asked for rather than starting again at the top.
    const provider = askedFor ? document.getElementById(`settings-provider-${askedFor}-toggle`) : null;
    if (target) {
      if (focusTarget !== SHORTCUT_SEARCH) target.scrollIntoView({ block: 'center' });
      target.focus();
    } else if (provider) {
      provider.scrollIntoView({ block: 'nearest' });
      provider.focus({ preventScroll: true });
    } else document.getElementById(`settings-tab-${tab}`)?.focus();
    // Only when the dialog first has content: later tab changes move focus themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  if (!settings) return null;
  // A cloud key typed for a local server is refused anyway, so it is never offered for saving on close.
  // A key that cannot belong to its provider is questioned before it is saved: by its shape, with no network call.
  const confirmKeyShape = async (p: ProviderId, key: string) => {
    const doubt = keyDoubt(p, key);
    if (!doubt) return true;
    const name = providers.find((x) => x.id === p)?.label ?? p;
    return !!(await confirmDialog({
      title: `Save this as the ${name} key?`,
      body: doubt,
      details: [
        { kind: 'note', text: 'Saving it anyway is fine if you know it is right. A wrong key only shows up later, as a failed request.' }
      ],
      confirmLabel: 'Save anyway',
      cancelLabel: 'Keep editing',
      icon: 'key'
    }));
  };
  const unsavedProviders = (Object.keys(keys) as ProviderId[]).filter(
    (p) => keys[p].trim() && !(p === 'local' && localKeyProblem(keys.local))
  );
  const nameOf = (p: ProviderId) => providers.find((x) => x.id === p)?.label ?? p;
  // A typed key is never dropped silently: closing with one asks first. Closing never saves one either: a hosted key
  // is saved once Connect has checked it, and a server key by Save key, so a key nothing checked is never kept by
  // accident (#3387). Keep editing goes back to the key, on whichever provider it was typed for (backToKey, below).
  // `then` is what opens in its place once it has closed: the Themes view, for Settings › Themes' Browse themes (#5148),
  // or the Publish dialog, for Settings › Hosting's Open Publish (#5249).
  // A dialog asked for (`modal`) is for the project open as `opening`: if another opened while the discard question was
  // up, Settings only closes.
  const close = (then: { themesOpen?: true; themesOpener?: HTMLElement; modal?: State['modal']; opening?: string | null } = {}) => {
    if (keyWrite.current) return;
    // A typed model ID counts as entered even if the field still has focus (Escape closes without a blur).
    if (custom) commitModelDraft();
    const { opening, modal: next, ...rest } = then;
    const leave = () =>
      setState({
        ...rest,
        modal: next && (opening === undefined || getState().snapshot?.workspaceKey === opening) ? next : null
      });
    // Then a relay address typed but not saved: kept with Save and close, let go with Discard and close.
    const relayEdited = relayDraft !== null && relayDraft.trim() !== (settings.liveRelayUrl ?? '');
    const afterKeys = () => {
      if (!relayEdited) return leave();
      const typed = (relayDraft ?? '').trim();
      const check = typed ? checkRelayUrl(typed) : null;
      // An empty field saves as the default; an address the relay check refuses can only be discarded or fixed.
      const refused = check && !check.ok ? check.message : null;
      const usable = refused === null;
      void confirmDialog({
        title: usable ? 'Save the relay address you typed?' : 'Discard the relay address you typed?',
        body: refused
          ? `It can’t be saved as it is: ${refused}`
          : `It hasn’t been saved, so sessions you host still go through ${settings.liveRelayUrl ?? DEFAULT_RELAY_URL}.`,
        subject: typed || undefined,
        subjectKind: typed ? 'web' : undefined,
        ...(usable
          ? { confirmLabel: 'Save and close', cancelLabel: 'Discard and close', stayLabel: 'Keep editing' }
          : { confirmLabel: 'Discard and close', cancelLabel: 'Keep editing', tone: 'caution' as const })
      }).then(async (answer) => {
        const discard = usable ? answer === false : answer === true;
        const save = usable && answer === true;
        if (discard) return (setRelayDraft(null), leave());
        if (save) {
          try {
            await update({ liveRelayUrl: check?.ok ? check.url : null });
          } catch (e) {
            return toast(`The relay address couldn’t be saved: ${errorText(e)}`, 'error');
          }
          setRelayDraft(null);
          return leave();
        }
        setTab('general');
        focusById('settings-live-relay-input');
      });
    };
    if (!unsavedProviders.length) return afterKeys();
    const [first] = unsavedProviders;
    const many = unsavedProviders.length > 1;
    void confirmDialog({
      title: many
        ? 'Discard the keys you typed?'
        : first === 'local'
          ? 'Discard the server key you typed?'
          : `Discard the ${nameOf(first)} key you typed?`,
      body: many
        ? `The keys for ${unsavedProviders.map(nameOf).join(' and ')} haven’t been saved.`
        : first === 'local'
          ? 'It hasn’t been saved. Save key keeps it.'
          : 'It isn’t connected yet, so it hasn’t been saved. Connect checks it and saves it.',
      // A relay address still to be asked about: discarding the key doesn't close yet, so it says so, and the key goes
      // at once, so Keep editing on the relay question never brings back what was just discarded.
      confirmLabel: relayEdited ? (many ? 'Discard keys and continue' : 'Discard key and continue') : 'Discard and close',
      // With AI features off the key field is folded away (#3385): back to their switch instead.
      cancelLabel: aiFeaturesOn({ settings }) ? 'Keep editing' : 'Cancel',
      tone: 'caution',
      icon: 'key'
    }).then((discard) => {
      if (discard) {
        if (relayEdited) setKeys((k) => ({ ...k, ...Object.fromEntries(unsavedProviders.map((p) => [p, ''])) }));
        return afterKeys();
      }
      setAnnouncement('');
      backToKey(first);
    });
  };
  // Back to a typed key's field to fix it, or, with AI features off and the field folded away, to their switch (#3385).
  const backToKey = (p: ProviderId) => {
    setTab('ai');
    if (!aiFeaturesOn({ settings: getState().settings })) return focusById(AI_FEATURES_SWITCH);
    setViewed(p);
    setShowKey(false);
    focusById('settings-api-key');
  };
  const update = updateSettings;
  /** Makes `p` the provider Chat uses, saying so if that could not be saved. */
  const chooseProvider = (p: ProviderId) =>
    update({ ai: { provider: p, editorModel: null } }).catch((e: unknown) =>
      toast(`Chat couldn’t switch to ${nameOf(p)}: ${errorText(e)}`, 'error')
    );
  // A provider set up while the one in use can't take a message becomes the one in use (#1855). Two set up at once
  // leave the choice to the author. Read from the store, which already has what the setup just saved.
  const activateSetUp = (candidates: readonly ProviderId[]) => {
    const now = getState();
    if (!now.settings || now.settings.ai.editorModel) return;
    const active = now.settings.ai.provider;
    // A local default whose server can't take a message, or no longer lists the model, gives way like a provider with no
    // key (#1855).
    const listing = listingNow.current;
    const localModel = now.settings.ai.models.local?.trim();
    const localDead =
      active === 'local' &&
      (!!localProblem(listing) || (listing.state === 'listed' && !!localModel && !listing.models.includes(localModel)));
    const statuses = localDead ? now.providers.map((p) => (p.id === 'local' ? { ...p, configured: false } : p)) : now.providers;
    const to = [...new Set(candidates.map((p) => providerToActivate(statuses, active, p)).filter((p): p is ProviderId => !!p))];
    if (to.length === 1) void chooseProvider(to[0]);
  };
  const setDeveloperMode = async (developerMode: boolean) => {
    if (!developerMode && hasDraft(ENDPOINT_CODE_DRAFT)) {
      const discard = await confirmDialog({
        title: 'Turn off Developer mode?',
        body: 'The API endpoint editor will close and discard your unsaved changes.',
        confirmLabel: 'Turn off and discard',
        cancelLabel: 'Keep editing',
        tone: 'caution'
      });
      if (discard !== true) return;
    }
    await update({ developerMode });
  };
  const activeProvider = settings.ai.provider ?? 'openai';
  const provider = viewed ?? activeProvider;
  const test = tests[provider] ?? null;
  const keyRevision = keyRevisions[provider];
  // For the provider on screen when it was asked: a test that answers after another row opened is still its own.
  const setTest = (result: TestResult) => setTests((all) => ({ ...all, [provider]: result }));
  const status = providers.find((p) => p.id === provider);
  const model = settings.ai.models[provider];
  const known = !!status?.models.some((m) => m.id === model);
  // Models are chosen in the composer's model menu. Developer mode adds a field for a model ID the list doesn't have.
  const custom = settings.developerMode;
  const modelDraft = modelDrafts[provider] ?? model;
  // Only this provider's model: the local one is kept per server, and the screen may not have the latest of it.
  const setModel = (id: string) => update({ ai: { models: { [provider]: id } } });
  const commitModelDraft = () => {
    const id = modelDraft.trim();
    if (id && id !== model) void setModel(id);
    // An emptied field goes back to showing the saved model.
    if (!id) setModelDrafts({ ...modelDrafts, [provider]: undefined });
  };
  const isLocal = provider === 'local';
  /** Saves a local server's typed key (Advanced server options). A hosted provider's key is saved by Connect. */
  const saveKey = async () => {
    if (keyWrite.current || provider === 'siteorigin') return;
    const submitted = keys[provider].trim();
    keyWrite.current = true;
    setKeyBusy(true);
    // A test still running was started with the key this save replaces: its answer must not switch Chat.
    testRun.current += 1;
    setTesting(null);
    try {
      setProviders(await api.ai.setKey(provider, submitted));
    } catch (e) {
      setKeyNotice({ provider, kind: 'failed', message: errorText(e) });
      // AI features turned off while it saved: the key's own notice is folded away, so the failure is said here.
      if (!aiFeaturesOn({ settings: getState().settings }))
        toast(`Your ${nameOf(provider)} key couldn’t be saved: ${errorText(e)}`, 'error');
      return;
    } finally {
      keyWrite.current = false;
      setKeyBusy(false);
    }
    // Only what was submitted is cleared: anything typed while it saved stays as a new draft.
    setKeys((k) => (k[provider].trim() === submitted ? { ...k, [provider]: '' } : k));
    setReplacing({ ...replacing, [provider]: false });
    setKeyRevisions((r) => ({ ...r, [provider]: r[provider] + 1 }));
    setShowKey(false);
    setKeyNotice({ provider, kind: 'saved' });
    void update({ ai: { setupAcknowledged: true } });
    // A server key proves nothing about the server: only a passing test switches Chat to it. The field and Save key
    // are gone, so focus moves on to the status's next step, or the saved key's own row, unless it was moved elsewhere.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && at.isConnected) return;
      (
        document.querySelector<HTMLElement>('.settings-status .btn:not([aria-disabled])') ?? document.getElementById('settings-key-replace')
      )?.focus();
    });
  };
  /** Says `text` in the card's live region, again even when it is what it said last. */
  const announce = (text: string) => setAnnouncement((was) => (was === text ? `${text}\u00a0` : text));
  /** After a key is saved the field is gone: focus moves to the saved key's first action, unless it was moved elsewhere. */
  const focusSavedKey = (first = 'settings-key-replace') =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && at.isConnected) return;
      (document.getElementById(first) ?? document.getElementById('settings-key-replace'))?.focus();
    });
  /**
   * Connect (#3387): checks the typed key by sending the model one short message, and saves it only once that passes.
   * Click and Enter both come here; a second press while one runs does nothing. A failure keeps the key in the field
   * and says why under it, until the key is edited or checked again.
   */
  const connectKey = async () => {
    const p = provider;
    if (p === 'local' || p === 'siteorigin' || keyWrite.current) return;
    const submitted = keys[p].trim();
    if (!submitted || status?.keysProblem) return;
    const edits = keyEdits[p];
    const name = nameOf(p);
    const checked = checkedModel;
    // A key that is plainly the other provider's is never sent to this one: it says so here and offers to move it.
    const other: ProviderId = p === 'openai' ? 'anthropic' : 'openai';
    const doubt = keyDoubt(p, submitted);
    if (doubt && !keyDoubt(other, submitted)) {
      setConnectFailures((f) => ({
        ...f,
        [p]: { edits, model: checked, result: { ok: false, reason: 'key', message: doubt }, foreign: other }
      }));
      revealProvider(p);
      announce(`This looks like ${withArticle(nameOf(other))} key. Nothing was sent to ${name}.`);
      return;
    }
    keyWrite.current = true;
    setKeyBusy(true);
    setConnecting(p);
    setKeyNotice(null);
    // A check of the saved key still running describes the key this one may replace: its answer is dropped.
    dropSavedCheck();
    setConnectFailures((f) => ({ ...f, [p]: undefined }));
    announce(`Checking the key with ${name}…`);
    let outcome: ProviderConnectResult;
    try {
      outcome = await api.ai.connect(p, submitted, custom ? modelDraft.trim() || undefined : undefined);
    } catch (e) {
      outcome = { result: { ok: false, message: errorText(e) } };
    } finally {
      keyWrite.current = false;
      setKeyBusy(false);
      setConnecting(null);
    }
    // AI features turned off while it checked (#3385): main stopped it, so it says nothing about the key, which stays typed.
    if (!outcome.providers && !aiFeaturesOn({ settings: getState().settings })) return;
    if (!outcome.providers) {
      setConnectFailures((f) => ({ ...f, [p]: { edits, model: checked, result: outcome.result } }));
      revealProvider(p);
      const copy = failureCopy(p, outcome.result, submitted, !!replacing[p]);
      announce(`${copy.title} ${copy.detail}`);
      return;
    }
    setProviders(outcome.providers);
    setSavedUnchecked((u) => ({ ...u, [p]: false }));
    // Only what was submitted is cleared: anything typed while it was checked stays as a new draft.
    setKeys((k) => (k[p].trim() === submitted ? { ...k, [p]: '' } : k));
    setReplacing((r) => ({ ...r, [p]: false }));
    setKeyRevisions((r) => ({ ...r, [p]: r[p] + 1 }));
    setShowKey(false);
    announce(`Connected to ${name}.`);
    void update({ ai: { setupAcknowledged: true } });
    activateSetUp([p]);
    focusSavedKey();
  };
  /**
   * A key that couldn't be checked because the provider couldn't be reached, or was busy, can still be saved to check
   * later. Nothing has shown it works, so it is never made the one Chat uses: Use {provider} is offered instead.
   */
  const saveAnyway = async () => {
    const p = provider;
    if (keyWrite.current || p === 'siteorigin') return;
    const submitted = keys[p].trim();
    if (!submitted) return;
    const edits = keyEdits[p];
    keyWrite.current = true;
    if (!(await confirmKeyShape(p, submitted))) {
      keyWrite.current = false;
      focusById('settings-api-key');
      return;
    }
    setKeyBusy(true);
    dropSavedCheck();
    try {
      setProviders(await api.ai.setKey(p, submitted));
    } catch (e) {
      const result: ProviderTestResult = { ok: false, reason: 'save', message: errorText(e) };
      setConnectFailures((f) => ({ ...f, [p]: { edits, model: checkedModel, result, unchecked: true } }));
      const copy = failureCopy(p, result, submitted, !!replacing[p], true);
      announce(`${copy.title} ${copy.detail}`);
      return;
    } finally {
      keyWrite.current = false;
      setKeyBusy(false);
    }
    setKeys((k) => (k[p].trim() === submitted ? { ...k, [p]: '' } : k));
    setReplacing((r) => ({ ...r, [p]: false }));
    setConnectFailures((f) => ({ ...f, [p]: undefined }));
    setSavedUnchecked((u) => ({ ...u, [p]: true }));
    setKeyRevisions((r) => ({ ...r, [p]: r[p] + 1 }));
    setShowKey(false);
    announce(`${nameOf(p)} key saved. It hasn’t been checked yet.`);
    void update({ ai: { setupAcknowledged: true } });
    // Checking it is what's left to do.
    focusSavedKey('settings-status-action');
  };
  /**
   * Checks the saved key with one short message. What it finds is kept by the main process for this session, so the
   * card shows it whichever provider is on screen when it lands, and the outcome is announced by name.
   */
  const checkSavedKey = async () => {
    const p = provider;
    // Nothing else is sent while a key is being checked or saved: the button says so too.
    if (p === 'local' || savedChecking || keyWrite.current) return;
    const run = ++savedCheckRun.current;
    const name = nameOf(p);
    setSavedChecking(p);
    setKeyNotice(null);
    announce(`Checking the key with ${name}…`);
    try {
      const r = await api.ai.testProvider(p);
      await refreshProviders();
      // The key was replaced or removed meanwhile: this was about a key that's gone.
      if (run !== savedCheckRun.current) return;
      setSavedUnchecked((u) => ({ ...u, [p]: false }));
      if (r.ok) activateSetUp([p]);
      const copy = r.ok ? null : failureCopy(p, r);
      announce(copy ? `${copy.title} ${copy.detail}` : `Connected to ${name}.`);
      // A pass leaves nothing to press again: focus goes on to the saved key's row, unless it was moved elsewhere.
      focusSavedKey('settings-status-action');
    } catch (e) {
      if (run === savedCheckRun.current) toast(`The ${name} key couldn’t be checked: ${errorText(e)}`, 'error');
    } finally {
      if (run === savedCheckRun.current) setSavedChecking(null);
    }
  };
  const removeKey = async () => {
    if (keyWrite.current) return;
    const label = status?.label ?? provider;
    const ok = await confirmDialog({
      title: isLocal ? 'Remove the server API key?' : `Remove the ${label} API key?`,
      body: isLocal
        ? 'The key is deleted from this computer, and the assistant stops sending one to your model server.'
        : `The key is deleted from this computer, and the assistant stops working with ${label} until you add one again.`,
      details: [
        ...(isLocal ? [] : [{ kind: 'note' as const, text: `Without a copy of the key, you’ll need to create a new one at ${label}.` }]),
        { kind: 'final', text: 'This can’t be undone.' }
      ],
      confirmLabel: 'Remove key',
      cancelLabel: 'Keep key',
      tone: 'danger',
      icon: 'key'
    });
    if (!ok || keyWrite.current || provider === 'siteorigin') return;
    keyWrite.current = true;
    setKeyBusy(true);
    if (!isLocal) dropSavedCheck();
    try {
      setProviders(await api.ai.setKey(provider, null));
    } catch (e) {
      setKeyNotice({ provider, kind: 'failed', message: errorText(e) });
      return;
    } finally {
      keyWrite.current = false;
      setKeyBusy(false);
    }
    setKeyRevisions((r) => ({ ...r, [provider]: r[provider] + 1 }));
    setKeyNotice({ provider, kind: 'removed' });
    if (!isLocal) announce(`${label} key removed.`);
    focusById('settings-api-key');
  };
  // A local server counts as configured with no key, so the saved-key controls check the source instead.
  const keySaved = isLocal ? !!status?.source : !!status?.configured;
  // Not read yet, or not readable now: there may be a saved key all the same.
  const keyUnknown = !status || !!status.keysProblem;
  const keyFromEnvironment = status?.source === 'environment';
  const keyUrl = provider === 'anthropic' ? 'https://console.anthropic.com/settings/keys' : 'https://platform.openai.com/api-keys';
  const unsavedKey = !!keys[provider].trim();
  const enteringKey = !keySaved || !!replacing[provider] || unsavedKey;
  // A cloud provider's key typed for a local server is refused here and again by the main process, which never stores it.
  const keyProblem = isLocal && enteringKey ? localKeyProblem(keys.local) : null;
  const label = status?.label ?? provider;
  // The model a test would use: a typed ID counts, though chat keeps the saved one until it is committed.
  const testedModel = custom && !isLocal ? modelDraft.trim() : model;
  const modelLabelFor = (id: string) => status?.models.find((m) => m.id === id)?.label ?? id;
  const modelLabel = modelLabelFor(model);
  const signatureFor = (
    server?: LocalServerStatus,
    revision = server?.revision ?? 0,
    keyState: string | number = unsavedKey ? keyEdits[provider] : 'saved',
    savedKey = keyRevision
  ) => [provider, server?.url ?? '', testedModel, revision, savedKey, keyState].join('\n');

  const testingNow = testing === provider && testingWith === [provider, keyEdits[provider], testedModel, keyRevision].join('\n');
  // A provider's own words for a key it refused outright, as opposed to a network or model failure.
  const keyRejected = (message: string) =>
    /incorrect api key|invalid[ _-](x-)?api[ _-]key|invalid authentication|unauthori[sz]ed|\b401\b|rejected the api key|api key was rejected/i.test(
      message
    );
  /**
   * What a failed check of `p`'s key means, and the one thing to do about it (#3387): a key the provider refused, an
   * account with no credit, a provider that couldn't be reached or was busy, or anything else in the provider's words.
   * `typed` is the key in the field, for a check that ran before it was saved.
   */
  // A key that passed but couldn't be written: the plain step for the usual causes, or the system's own words.
  const saveStep = (m: string) =>
    /ENOSPC/i.test(m)
      ? 'This computer’s disk is full. Free some space, then try again.'
      : /EACCES|EPERM|EROFS/i.test(m)
        ? 'SiteOrigin Studio isn’t allowed to write to its settings folder. Check that folder’s permissions, then try again.'
        : /locked/i.test(m)
          ? `${m} Then try again.`
          : `This computer couldn’t write it (${m}). Try again.`;
  const modelName = known ? modelLabel : 'your custom model';
  // The model a Connect check asks: a typed Model ID, or the saved one.
  const checkedModel = (custom && modelDraft.trim()) || model;
  const failureCopy = (p: ProviderId, r: ProviderTestResult, typed?: string, replacing = false, unchecked = false, checked = model) => {
    const name = nameOf(p);
    const cause = r.billing ? 'billing' : (r.reason ?? (keyRejected(r.message) ? 'key' : 'other'));
    const again = typed ? 'try' : 'check';
    // An unchecked key is offered for saving only where there is no key to lose: never over the one in use.
    const later = typed && !replacing ? ', or save the key now and check it later' : '';
    if (cause === 'key')
      return {
        cause,
        title: typed ? `${name} didn’t accept this key.` : `${name} didn’t accept the saved key.`,
        detail:
          (typed && keyDoubt(p, typed)) ||
          (typed
            ? 'Check that you copied all of it, or create a new key and paste it here.'
            : 'It may have been deleted. Replace it with a new key.')
      };
    if (cause === 'billing')
      return {
        cause,
        title: `Your ${name} account needs credit.`,
        detail: `The key works, but the account is out of credit or has reached its spending limit. A new account needs prepaid credit before its keys can be used. Add credit or raise the limit, then ${again} again.`
      };
    if (cause === 'offline')
      return { cause, title: `Couldn’t reach ${name}.`, detail: `Check your internet connection, then ${again} again${later}.` };
    if (cause === 'busy') return { cause, title: `${name} is busy right now.`, detail: `Wait a minute, then ${again} again${later}.` };
    if (cause === 'access')
      return {
        cause,
        title: `This ${name} key isn’t allowed to send messages.`,
        detail: `${name} recognized the key, but its permissions, or its project’s, don’t allow messages to ${modelName}. Check them in your ${name} console, or create a key with full access${typed ? ' and paste it here' : ''}.`
      };
    if (cause === 'model')
      return known
        ? {
            cause,
            title: `This ${name} key can’t use ${modelLabel}.`,
            detail: `${name} recognized the key, but its account or project doesn’t have this model. Check the project’s model access in your ${name} console${typed ? ', or use a key from a project that has it' : ', or choose another model from the chat’s model menu'}.`
          }
        : {
            cause,
            title: `${name} couldn’t find the model ${checked}.`,
            detail: 'Check the Model ID below for a typo, or choose a listed model from the chat’s model menu.'
          };
    if (cause === 'save')
      return {
        cause,
        title: unchecked ? `The ${name} key couldn’t be saved.` : `The ${name} key works, but it couldn’t be saved.`,
        detail: saveStep(r.message)
      };
    return { cause, title: `${name} couldn’t answer.`, detail: r.message };
  };

  /** A local server's connection test: the saved setup, or a typed server key that isn't saved yet. */
  const runTest = async (server: LocalServerStatus) => {
    setTesting(provider);
    setTestingWith([provider, keyEdits[provider], testedModel, keyRevision].join('\n'));
    setKeyNotice(null);
    const run = ++testRun.current;
    const draft = unsavedKey;
    const edits = keyEdits[provider];
    const outcome = { provider, edits, draft };
    // A result for a setup that changed while it ran describes nothing on screen.
    const settle = (result: ProviderTestResult) => {
      if (run !== testRun.current) return;
      const { ok } = result;
      setTest({ ...outcome, signature, ...result });
      if (draft) setFailedDrafts((f) => ({ ...f, [provider]: ok ? undefined : edits }));
      // A saved setup that passed counts as set up: for a local server, whose address alone says little, it is the proof.
      else if (ok) activateSetUp([provider]);
    };
    let signature = signatureFor(server);
    // A key this app refuses is never sent anywhere; the test says why instead.
    if (keyProblem) {
      settle({ ok: false, message: keyProblem });
      setTesting(null);
      return;
    }
    try {
      // The test reads the server's list first, so its result and the model menu agree. A typed key skips that: the
      // list is fetched with the saved key, which may be the one the server just rejected.
      if (!draft) signature = signatureFor(server, await server.refresh());
      // The setup changed while the list was read: nothing on screen is waiting for this test any more.
      if (run !== testRun.current) return;
      // What is on screen is what gets tested: a typed but unsaved key.
      const r = await api.ai.testProvider(provider, keys[provider].trim() || undefined);
      settle(r);
      // A test of the saved setup is what Chat goes by too.
      if (!draft) void refreshProviders();
    } catch (e) {
      settle({ ok: false, message: errorText(e) });
    } finally {
      if (run === testRun.current) setTesting(null);
    }
  };

  /**
   * What a local server can do right now with what is on screen, and the next step if it cannot. Only a test that
   * passed earns a check: a server that answered has not yet been shown to chat.
   */
  const connectionView = (server: LocalServerStatus): ConnectionView => {
    const notice = keyNotice?.provider === provider ? keyNotice : null;
    const result = test?.signature === signatureFor(server) ? test : null;
    const busy = (title: string, detail?: string): ConnectionView => ({ tone: 'busy', icon: <Spinner decorative />, title, detail });
    const problem = (title: string, detail?: string): ConnectionView => ({ tone: 'problem', icon: <CircleAlert />, title, detail });
    const passed = (title: string, detail?: string): ConnectionView => ({ tone: 'ready', icon: <Check />, title, detail });
    const neutral = (title: string, detail?: string, icon: ReactNode = <Info />): ConnectionView => ({
      tone: 'neutral',
      icon,
      title,
      detail
    });

    // An address waiting to be completed or confirmed is the question on screen, ahead of a test or a key: the
    // status's answers are the address's (see the action below), so its title must be too.
    if (server.phase === 'invalid' && server.remoteHost)
      return neutral(
        'This server is on another machine',
        `To use ${server.remoteHost}, turn on ‘Allow a server on another machine’ below.${keySaved ? ' Your saved server key goes to it too.' : keyUnknown ? ' So does a server key saved before, once it can be read.' : ''}${server.url ? ` Until then the saved server is ${hostOf(server.url)}.` : ''}`,
        <TriangleAlert />
      );
    if (server.phase === 'invalid')
      return neutral(
        server.url ? 'Still using the saved server' : 'No server in use yet',
        server.url
          ? `The saved server, ${hostOf(server.url)}, stays in use until the address below is complete.`
          : 'Enter a valid address to connect.'
      );
    if (server.phase === 'pending')
      return neutral(
        server.proposedHost ? `Switch to ${server.proposedHost}?` : 'New address not applied yet',
        server.proposedHost
          ? `If you switch, Local model sends your requests and page content${keySaved ? ', and your saved server key,' : keyUnknown ? ', and a server key saved before, once it can be read,' : ''} to ${server.proposedHost}. Current server: ${server.url ? hostOf(server.url) : 'none'}.`
          : server.url
            ? `Still using ${server.url}.`
            : 'Apply it to connect.',
        server.proposedHost ? <TriangleAlert /> : undefined
      );
    if (testingNow)
      return busy(
        'Testing the connection…',
        `Listing the models at ${server.url}, then sending ${model ? localModelName(model) : 'the first one'} a short chat request.`
      );
    if (notice?.kind === 'failed') return problem('Could not update the key', notice.message);
    if (server.phase === 'checking') return busy('Checking the server…', server.url);
    // What happened, in the server's words; what to do about the key is said at the key. A model the server lists can
    // still fail to chat, which is why a test sends a request rather than reading the list.
    const failedTitle =
      result?.stage === 'chat' ? 'The model did not answer' : result?.draft ? 'This key didn’t pass the test' : 'Connection failed';
    if (result && !result.ok)
      return problem(result.draft && keyRejected(result.message) ? 'The server didn’t accept this key' : failedTitle, result.message);
    if (result?.ok && result.draft)
      return passed(
        'This key works',
        status?.keysProblem ? 'It can’t be saved until your saved keys can be read.' : 'Save it to use it in chat.'
      );
    if (result?.ok) return passed('Connection test passed', result.message.replace(/^Connected\.\s*/, ''));
    if (keyProblem) return problem('This key cannot be used here', keyProblem);
    // A server that is not there, or has nothing loaded, outranks a typed key: the key cannot help with either.
    const serverBlocked = server.phase === 'empty' || (server.phase === 'unreachable' && server.reason !== 'auth');
    if (unsavedKey && !serverBlocked)
      return neutral(
        'Key not saved yet',
        status?.keysProblem
          ? 'You can test it, but not save it until your saved keys can be read.'
          : keySaved
            ? 'Chat keeps using the saved key until you save this one.'
            : 'Press Save key or Enter to use it in chat.',
        <KeyRound />
      );
    if (server.phase === 'unreachable') {
      if (server.reason === 'auth')
        return problem('The server needs an API key', status?.keysProblem ?? 'Add or check it under Advanced server options.');
      // Nothing set up yet is not a fault: the usual first visit, before the model app is running.
      if (server.reason === 'offline' && server.firstRun)
        return neutral(
          'Start your model server',
          `Nothing is answering at ${hostOf(server.url)} yet. Open your model app, start its server and load a model.`,
          <Server />
        );
      if (server.reason === 'offline')
        return problem(
          'Can’t reach the server',
          server.remote
            ? `Nothing answered at ${server.url}. Check that the server is running and that this computer can reach it.`
            : `Nothing answered at ${server.url}. Start the server in your model app, load a model, then try again.`
        );
      return problem('Can’t use the server', server.message);
    }
    // What is left is a server with nothing loaded, or one that is ready.
    if (server.phase !== 'ready') return problem('No models loaded', 'Load a model in your server app, then refresh.');
    if (server.missing)
      return problem(
        'Your default model isn’t on this server',
        `${hostOf(server.url)} doesn’t list ${localModelName(model)}. Choose another default model.`
      );
    return neutral(
      'Server reachable, not tested yet',
      `${hostOf(server.url)} lists ${server.models} ${server.models === 1 ? 'model' : 'models'}. Test the connection to check the model replies.`,
      <Server />
    );
  };

  const connection = (server: LocalServerStatus) => {
    const view = connectionView(server);
    const testAction = { label: unsavedKey ? 'Test this key' : 'Test connection', run: () => void runTest(server) };
    // A key the server refused outright: testing it again cannot help, a different key can.
    const pasteNew = {
      label: 'Paste a new key',
      run: () =>
        requestAnimationFrame(() => {
          const field = document.getElementById('settings-api-key') as HTMLInputElement | null;
          field?.focus();
          field?.select();
        })
    };
    const refused = draftFailed && !!test && keyRejected(test.message);
    // The one action that moves this state forward, if there is one. An address waiting to be completed or confirmed
    // is answered first: its question is the status's title.
    const action: { label: string; run?: () => void } | null =
      server.phase === 'invalid'
        ? server.url
          ? { label: 'Use saved address', run: server.revert }
          : null
        : server.phase === 'pending'
          ? { label: 'Use this address', run: server.apply }
          : refused && !keyProblem
            ? pasteNew
            : // A typed key can only answer a server that is there, or one that asked for a key.
              unsavedKey && (server.phase === 'ready' || (server.phase === 'unreachable' && server.reason === 'auth') || !!keyProblem)
              ? testAction
              : server.phase === 'checking'
                ? { label: 'Checking…' }
                : server.phase === 'unreachable'
                  ? server.reason === 'auth'
                    ? { label: keySaved ? 'Edit server key' : 'Add server key', run: server.openKey }
                    : { label: server.firstRun ? 'Check again' : 'Try again', run: () => void server.refresh() }
                  : server.phase === 'empty'
                    ? { label: 'Refresh models', run: () => void server.refresh() }
                    : server.phase === 'ready' && server.missing
                      ? { label: 'Choose a model', run: () => requestAnimationFrame(() => openPicker('settings-default-model-select')) }
                      : testAction;
    // Stays mounted and focusable while busy, so a keyboard user keeps their place through a retry.
    // Main tests its saved model. Wait for the same choice to reach this panel, or a click during the save
    // would test the new model against the previous signature and discard the answer.
    const busy = ((testingNow || settingsSaving) && action === testAction) || !action?.run;
    // The status action is the one primary on the page when it is the next step: not after a pass (a retest is
    // optional), and not while a typed key waits to be saved (Save key is), unless the server itself is the blocker.
    const blocked = server.phase === 'empty' || (server.phase === 'unreachable' && server.reason !== 'auth');
    // Going back to the saved server is offered, never urged: the next step while an address is unapplied is in the field.
    const primary = !busy && view.tone !== 'ready' && (!unsavedKey || blocked) && server.phase !== 'invalid';
    // A switch to another machine is a question with two answers, kept together.
    const keep =
      server.phase === 'pending' && server.proposedHost
        ? { label: 'Keep current server', run: () => (server.revert(), focusById('settings-local-url')) }
        : null;
    return (
      <div className={`settings-status ${view.tone}${keep ? ' choice' : ''}`}>
        <span className="settings-status-icon" aria-hidden="true">
          {view.icon}
        </span>
        <div className="settings-status-text" role="status" id="settings-connection">
          <div className="settings-status-title">{view.title}</div>
          {view.detail && <div className="settings-status-detail">{view.detail}</div>}
        </div>
        {/* One container in every state, so the first button stays the same element when a switch is accepted and
            the second answer goes: the keyboard keeps its place on the status's next step. */}
        {action && (
          <div className="settings-status-actions">
            <Tooltip state={action === testAction && unsavedKey ? 'Tests the key you typed, not the saved one' : undefined}>
              <button
                id="settings-status-action"
                className={`btn${primary ? ' btn-primary' : ''}`}
                aria-disabled={busy || undefined}
                // Read with the status it acts on, and in a two-answer question, with the question it answers.
                aria-describedby="settings-connection"
                // An Enter still held from the address field must not answer the question it just moved to.
                onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
                onClick={busy ? undefined : action.run}
              >
                {testingNow && action === testAction ? 'Testing…' : action.label}
              </button>
            </Tooltip>
            {keep && (
              <button className="btn" aria-describedby="settings-connection" onClick={keep.run}>
                {keep.label}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  // A server key that just failed its test can still be saved, but is no longer the suggested next step. The field
  // note follows the result on screen: a failure for an earlier model or server no longer advises here.
  const draftFailed =
    unsavedKey && failedDrafts[provider] === keyEdits[provider] && !!test && !test.ok && test.draft && test.provider === provider;
  // A local server's optional key, under its Advanced server options.
  const keyField = status && (
    <StackedRow
      controlId={enteringKey ? 'settings-api-key' : undefined}
      groupId="settings-key"
      label="API key (optional)"
      error={keyProblem ?? status.keysProblem ?? null}
      hint={
        // A failed test is not proof the key is wrong (the network or the model can fail too), so this is a note.
        draftFailed ? (
          <>
            <span className="settings-note-strong">
              {keyRejected(test.message)
                ? 'Paste a new key, then test it.'
                : 'Paste a corrected key, or test again if the problem was the connection.'}
            </span>
            {replacing[provider] && status.source === 'stored' && ' Saving replaces the key stored now, which can’t be recovered.'}
          </>
        ) : (
          'Only needed if your server asks for one.'
        )
      }
    >
      {enteringKey ? (
        <div className="row">
          <input
            id="settings-api-key"
            aria-describedby="settings-api-key-note settings-connection"
            aria-invalid={keyProblem ? true : undefined}
            className="input grow mono"
            type={showKey ? 'text' : 'password'}
            spellCheck={false}
            autoComplete="off"
            placeholder="Paste a key"
            value={keys[provider]}
            onChange={(e) => {
              setKeys({ ...keys, [provider]: e.target.value });
              setKeyEdits((n) => ({ ...n, [provider]: n[provider] + 1 }));
              setKeyNotice(null);
            }}
            onKeyDown={(e) =>
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing &&
              keys[provider].trim() &&
              !keyProblem &&
              !status.keysProblem &&
              void saveKey()
            }
          />
          <Tooltip label="Show key">
            <button type="button" className="icon-btn" aria-pressed={showKey} aria-label="Show key" onClick={() => setShowKey((v) => !v)}>
              <Eye aria-hidden="true" />
            </button>
          </Tooltip>
          {replacing[provider] && (
            <button
              className="btn"
              onClick={() => {
                setKeys({ ...keys, [provider]: '' });
                setReplacing({ ...replacing, [provider]: false });
                setShowKey(false);
                focusById('settings-key-replace');
              }}
            >
              Cancel
            </button>
          )}
          <button
            className={`btn${unsavedKey && !draftFailed && !keyProblem && !keyBusy && !(localBlocked || localServer?.phase === 'pending') ? ' btn-primary' : ''}`}
            disabled={!unsavedKey || !!keyProblem || !!status.keysProblem}
            aria-disabled={keyBusy || undefined}
            onClick={() => void saveKey()}
          >
            {keyBusy ? 'Saving key…' : 'Save key'}
          </button>
        </div>
      ) : (
        <div className="settings-key-saved">
          <KeyRound aria-hidden="true" />
          <span className="grow">Server key saved</span>
          <button
            id="settings-key-replace"
            className="btn btn-sm"
            onClick={() => {
              setReplacing({ ...replacing, [provider]: true });
              setShowKey(false);
              focusById('settings-api-key');
            }}
          >
            Replace
          </button>
          <button className="btn btn-sm btn-danger" onClick={() => void removeKey()}>
            <Trash2 /> Remove
          </button>
        </div>
      )}
      <span className="sr-only" role="status">
        {keyNotice?.provider === 'local' && keyNotice.kind === 'saved'
          ? 'Server key saved.'
          : keyNotice?.provider === 'local' && keyNotice.kind === 'removed'
            ? 'Server key removed.'
            : ''}
      </span>
    </StackedRow>
  );

  // What choosing this provider means, said where it is chosen.
  const savedLocal = checkLocalBaseURL(settings.ai.local.baseURL, settings.ai.local.allowRemote);
  const localRemoteHost = savedLocal.ok && savedLocal.remote ? new URL(savedLocal.url).host : null;
  // Where content goes leads the opened provider, beside its setup (#3393), and with it what using it costs (#6137): the
  // chat's setup leaves billing to this line, so every provider has one, a model on this computer included. What is
  // sent of files and images is the same for every provider, so it sits once under the list, where it never pushes the
  // other providers out of view.
  const providerDestination = (
    <div className="settings-provider-note settings-provider-destination">
      <Shield aria-hidden="true" />
      <span>
        {provider === 'siteorigin' ? (
          'Your messages, the project content the assistant reads and its tool results go to SiteOrigin, over the internet. The free tier has usage limits, and nothing is billed.'
        ) : !isLocal ? (
          `Your messages, the project content the assistant reads and its tool results go to ${label}, over the internet. ${label} bills your account for usage.`
        ) : localRemoteHost ? (
          <>
            Your messages, the project content the assistant reads and its tool results go to{' '}
            <strong className="settings-host">{localRemoteHost}</strong>.
          </>
        ) : (
          'Your messages, the project content the assistant reads and its tool results stay on this computer. A model on this computer has no usage charges.'
        )}
      </span>
    </div>
  );
  const providerNote = (
    <div className="settings-provider-note settings-aside" id="settings-provider-note">
      <Info aria-hidden="true" />
      <span>
        {AI_TEXT_FILE_PRIVACY} {AI_IMAGE_PRIVACY}
      </span>
    </div>
  );

  // The saved choice, not the provider on screen. Turning AI off is the AI features switch's alone (#3385).
  const chosen = settings.ai.provider;
  // AI features, app-wide (#3385): off, every AI control goes and nothing is sent to a provider (main stops work under
  // way, a connection test too); the provider, keys, servers and models stay saved for when it comes back on.
  const aiOn = aiFeaturesOn({ settings });
  const setAiFeatures = (enabled: boolean) => {
    // A test or a check of a saved key still running describes a setup that folds away: its answer is dropped.
    if (!enabled) {
      testRun.current += 1;
      setTesting(null);
      dropSavedCheck();
    }
    return switchAiFeatures(enabled);
  };

  // The default model (#3393): where every new chat starts, from the same models a chat's own menu lists, for the
  // providers set up now. A chat's menu changes that chat alone.
  const pickerRows = modelPickerRows(providers, settings.ai, localListing).filter(
    (r): r is Extract<ModelPickerRow, { kind: 'model' }> => r.kind === 'model'
  );
  const optionKey = (m: { provider: ProviderId; id: string | null }) => JSON.stringify([m.provider, m.id ?? '']);
  // The saved default model, which a chat that does not route sends to, whether or not new chats route (#3866).
  const defaultModel = defaultChatModel({ provider: settings.ai.provider, models: settings.ai.models });
  const defaultStatus = providers.find((p) => p.id === defaultModel.provider);
  const defaultListed = pickerRows.some((r) => sameChatModel({ provider: r.provider, id: r.id }, defaultModel));
  const firstLocal = localListing.state === 'listed' && localListing.ok ? localListing.models[0] : undefined;
  // The closed menu stays short: Automatic's model of the moment is named in the row's note instead.
  const gone = (r: Pick<Extract<ModelPickerRow, { kind: 'model' }>, 'description'>) => r.description === 'Not listed by the server now';
  const optionText = (r: Pick<Extract<ModelPickerRow, { kind: 'model' }>, 'provider' | 'id' | 'label' | 'description'>) =>
    r.provider === 'local' && r.id === null
      ? 'Automatic'
      : r.description === 'Custom model ID'
        ? `${r.label} (custom)`
        : gone(r)
          ? `${r.label} (not on the server)`
          : r.label;
  // The default as saved, when the menu does not list it: its provider is not set up, or is still being asked.
  const unlistedDefault = !defaultListed
    ? {
        provider: defaultModel.provider,
        id: defaultModel.id,
        label:
          defaultModel.provider === 'local'
            ? defaultModel.id
              ? localModelName(defaultModel.id)
              : 'Automatic'
            : (defaultStatus?.models.find((m) => m.id === defaultModel.id)?.label ?? defaultModel.id ?? 'Default model'),
        description: undefined
      }
    : null;
  // A local default can't take a message while its server is down or empty, or no longer lists the model: said here
  // as the composer would find it. While the server is still being asked, nothing is claimed either way.
  const problem = localProblem(localListing);
  // Nothing set up yet, the Default model row follows the providers (#3772); otherwise it leads them. The free tier is
  // offered to everyone, so it alone isn't a provider set up (#3865).
  const keysLocked = providers.some((p) => p.keysProblem);
  const onDeviceDefault = settings.ai.editorModel;
  const holdOfflineDefault = !!onDeviceDefault && !!editorModels?.active && inChat;
  const firstVisit = !onDeviceDefault && !setUpRows(pickerRows, settings.ai.provider).length && !keysLocked;
  const where = firstVisit ? 'above' : 'below';
  const localDown =
    defaultModel.provider === 'local' && defaultStatus?.configured && localListing.state === 'listed'
      ? problem === 'auth'
        ? `Your local server refused its API key, so new chats can’t start. Add the key it needs ${where}, or choose another model.`
        : problem === 'offline'
          ? 'Your local server isn’t answering, so new chats can’t start. Start it, or choose another model.'
          : problem === 'empty'
            ? 'Your local server has no models loaded, so new chats can’t start. Load one, or choose another model.'
            : problem === 'other'
              ? `Your local server can’t list its models, so new chats can’t start. Check it ${where}, or choose another model.`
              : defaultModel.id && !localListing.models.includes(defaultModel.id)
                ? `Your local server doesn’t list ${localModelName(defaultModel.id)} now. Choose another model.`
                : null
      : null;
  // A hosted default whose key this session's last check found unusable (#3387): set up, but it can't take a message.
  const providerName = nameOf(defaultModel.provider);
  const keyTrouble =
    defaultModel.provider !== 'local' && defaultStatus?.configured && keyKnownBroken(defaultStatus)
      ? defaultStatus.keyCheck?.billing
        ? `${providerName}’s account needs credit, so new chats can’t start. Add credit, or choose another model.`
        : defaultStatus.keyCheck?.reason === 'access'
          ? `${providerName}’s key isn’t allowed to send messages, so new chats can’t start. Replace it below, or choose another model.`
          : `${providerName} didn’t accept its key, so new chats can’t start. Replace it below, or choose another model.`
      : null;
  const defaultBroken = !defaultStatus?.configured || !!localDown || !!keyTrouble;
  const groups = providers
    .map((p) => ({ provider: p, rows: pickerRows.filter((r) => r.provider === p.id) }))
    .filter((g) => g.rows.length || unlistedDefault?.provider === g.provider.id);
  // Nothing set up yet is a first visit, not a fault: the default is named, and the next step is in the providers.
  // No model to choose at all: the menu waits for one. The free tier is always there to choose, so this is rare.
  const noneReady = !pickerRows.length && !onDeviceDefault;
  const setUpWord = (p: ProviderId) => (p === 'local' ? `once ${nameOf(p)} is set up` : `once ${nameOf(p)} has a key`);
  const defaultName =
    unlistedDefault?.label ?? pickerRows.find((r) => sameChatModel({ provider: r.provider, id: r.id }, defaultModel))?.label;
  const defaultHint =
    firstVisit && !localDown
      ? `New chats start with ${defaultName ?? 'this model'} ${setUpWord(defaultModel.provider)}. ${defaultModel.provider === 'local' ? 'Set it up' : 'Add one'} ${where}, choose the free SiteOrigin AI here, or set up another provider.`
      : keysLocked && defaultModel.provider !== 'local' && !defaultStatus?.configured
        ? `New chats start with ${defaultName ?? 'this model'} once your saved keys can be read. The locked-keys message is under ${nameOf(defaultModel.provider)} below.`
        : defaultModel.provider === 'local' && !defaultModel.id && firstLocal
          ? `New chats start with the local server’s first model, now ${localModelName(firstLocal)}. Any chat can switch in its own model menu.`
          : 'New chats start with this model, or choose Automatic routing to pick one for each request. Any chat can switch.';
  // With automatic routing on (#3866), new chats route: this model waits for routing to be turned off, so nothing
  // about it stops a chat starting. Choosing one here starts new chats with it, as the composer's menu does.
  const routingOn = settings.ai.routing === 'automatic';
  const routedHint =
    'Routine edits go to SiteOrigin AI or your fine-tuned local model, bigger work to the frontier model. Choosing one model turns routing off.';
  const defaultError =
    !defaultBroken || routingOn || onDeviceDefault
      ? null
      : (localDown ??
        keyTrouble ??
        (keysLocked && defaultModel.provider !== 'local'
          ? `${providerName}’s saved key can’t be read, so new chats can’t start. Choose another model, or see the locked-keys message under ${providerName} below.`
          : firstVisit
            ? null
            : `${nameOf(defaultModel.provider)} isn’t set up, so new chats can’t start. Choose another model, or set ${nameOf(defaultModel.provider)} up below.`));
  const chooseDefault = (key: string) => {
    if (onDeviceDefault && key === onDeviceDefault) return saveRouting({ ai: { routing: 'fixed' } });
    if (key === AUTOMATIC_ROUTING) return saveRouting({ ai: { routing: 'automatic' } });
    const row = pickerRows.find((r) => optionKey(r) === key);
    const patch =
      row && (routingOn || onDeviceDefault)
        ? { ...row.patch, ai: { ...row.patch.ai, routing: 'fixed' as const, editorModel: null } }
        : row?.patch;
    if (patch) void update(patch).catch((e: unknown) => toast(`The default model couldn’t be changed: ${errorText(e)}`, 'error'));
  };
  const defaultRow = (
    <InlineRow
      id="settings-default-model"
      controlId="settings-default-model-select"
      label="Default model"
      hint={
        holdOfflineDefault
          ? 'Wait for the current request to finish before changing the default model.'
          : routingOn
            ? routedHint
            : onDeviceDefault
              ? editorModels?.active === onDeviceDefault
                ? 'New editor chats run on this computer, even when you are offline.'
                : 'New editor chats will wait for ' + localStudentName(onDeviceDefault) + ' to be ready on this computer.'
              : defaultHint
      }
      error={defaultError}
      live
    >
      <select
        id="settings-default-model-select"
        className="select settings-model-select"
        aria-describedby="settings-default-model-note"
        aria-invalid={defaultError ? true : undefined}
        disabled={noneReady || holdOfflineDefault}
        value={noneReady ? '' : routingOn ? AUTOMATIC_ROUTING : (onDeviceDefault ?? optionKey(defaultModel))}
        onChange={(e) => chooseDefault(e.target.value)}
      >
        {noneReady ? (
          <option value="">{unlistedDefault ? unlistedDefault.label : 'No model yet'}</option>
        ) : (
          <>
            {/* Automatic routing (#3866) is the first choice for new chats, as it is in a chat's own model menu. */}
            <option value={AUTOMATIC_ROUTING}>Automatic routing</option>
            {onDeviceDefault && <option value={onDeviceDefault}>{STUDIO_ONE}</option>}
            {groups.map((g) => (
              <optgroup key={g.provider.id} label={g.provider.label}>
                {unlistedDefault && unlistedDefault.provider === g.provider.id && (
                  <option value={optionKey(unlistedDefault)} disabled={defaultBroken}>
                    {defaultBroken ? `${unlistedDefault.label} (${localDown ? 'unavailable' : 'not set up'})` : optionText(unlistedDefault)}
                  </option>
                )}
                {g.rows.map((r) => (
                  // A model the server dropped stays named while it is the default, but is not offered again.
                  <option key={optionKey(r)} value={optionKey(r)} disabled={gone(r)}>
                    {optionText(r)}
                  </option>
                ))}
              </optgroup>
            ))}
          </>
        )}
      </select>
    </InlineRow>
  );

  /**
   * Automatic routing (#3866): whether new chats route, and the frontier model routing may use. A provider without a
   * key can't be chosen; one chosen before its key was removed stays named, and routing leaves it out until it has one.
   */
  const frontierOption = (id: FrontierProvider) => {
    const p = providers.find((x) => x.id === id);
    const model = settings.ai.models[id]?.trim();
    const label = `${p?.models.find((m) => m.id === model)?.label ?? model} (${p?.label ?? nameOf(id)})`;
    // Why routing can't use it now, in the words its row in Providers uses.
    const trouble = !p
      ? 'no key'
      : p.keysProblem
        ? 'key can’t be read'
        : !p.configured
          ? 'no key'
          : keyKnownBroken(p)
            ? p.keyCheck?.billing
              ? 'needs credit'
              : p.keyCheck?.reason === 'access'
                ? 'key not allowed'
                : 'key refused'
            : null;
    return { id, label, ready: !trouble, trouble };
  };
  const frontierChoices = FRONTIER_PROVIDERS.map(frontierOption);
  const frontierSaved = settings.ai.frontier ? frontierChoices.find((c) => c.id === settings.ai.frontier) : undefined;
  const saveRouting = (patch: SettingsPatch) =>
    void update(patch).catch((e: unknown) => toast(`Automatic routing couldn’t be changed: ${errorText(e)}`, 'error'));
  // The frontier model is routing's alone, so it shows only while routing is on; its choice is kept while it is off.
  const routingRows = routingOn && (
    <InlineRow
      id="settings-frontier-model"
      controlId="settings-frontier-model-select"
      label="Frontier model"
      hint="Whole-site, component and code work, and retries when a smaller model fails. Choose None to keep to free and local models."
      error={
        frontierSaved && !frontierSaved.ready
          ? `${nameOf(frontierSaved.id)}: ${frontierSaved.trouble}, so automatic routing won’t use it. See ${nameOf(frontierSaved.id)} ${where}, or choose another.`
          : null
      }
      live
    >
      <select
        id="settings-frontier-model-select"
        className="select settings-model-select"
        aria-describedby="settings-frontier-model-note"
        aria-invalid={frontierSaved && !frontierSaved.ready ? true : undefined}
        value={settings.ai.frontier ?? ''}
        onChange={(e) => saveRouting({ ai: { frontier: isFrontierProvider(e.target.value) ? e.target.value : null } })}
      >
        <option value="">None</option>
        {frontierChoices.map((c) => (
          <option key={c.id} value={c.id} disabled={!c.ready && c.id !== settings.ai.frontier}>
            {c.ready ? c.label : `${c.label} (${c.trouble})`}
          </option>
        ))}
      </select>
    </InlineRow>
  );

  /**
   * What a provider's row says about it: what is true now, never more (a saved key is not a working one, so nothing
   * here earns a check), and the next step in the words a chat's model menu uses for the same state: Add key or Set up
   * while it can't take a message, Edit once it can.
   */
  const providerState = (p: (typeof providers)[number]): { text: string; problem?: boolean; action: 'Add key' | 'Set up' | 'Edit' } => {
    // The free tier needs nothing set up: what it showed last, a fault only while the default needs it (#3865).
    if (p.id === 'siteorigin') {
      const said = serviceStatus(p.serviceCheck);
      return {
        text: p.serviceCheck ? said.title : 'Free, no key needed',
        problem: said.tone === 'problem' && chosen === 'siteorigin',
        action: 'Edit'
      };
    }
    if (p.id === 'local') {
      if (!p.configured) return { text: 'Not set up', action: 'Set up' };
      if (localListing.state === 'loading') return { text: 'Checking server…', action: 'Edit' };
      // A fault only while the default needs it: a server nobody has started yet is just one more provider to set up.
      // The words and the step are the chat menu's for the same answer.
      const needed = chosen === 'local';
      const why = localProblem(localListing);
      // Nothing answering at the untouched default, with no key saved for it and another provider in use, is a server
      // nobody has set up yet: a first run says so, as a hosted provider with no key does (#3769).
      if (why === 'offline' && !needed && !p.source && !p.keysProblem && localUntouched(settings.ai.local))
        return { text: 'Not set up', action: 'Set up' };
      if (why) return { text: LOCAL_REASON[why], problem: needed, action: why === 'auth' ? 'Add key' : 'Set up' };
      return { text: localListing.models.length === 1 ? '1 model' : `${localListing.models.length} models`, action: 'Edit' };
    }
    if (p.keysProblem) return { text: 'Key can’t be read', problem: true, action: 'Edit' };
    if (!p.configured) return { text: 'No key', action: 'Add key' };
    // What this session's last check of the key in use found (#3387), until the key or its model changes: only a pass
    // says Connected, and only a fault of the key or its account is one. A check that couldn't get through says nothing
    // about the key.
    const check = p.keyCheck;
    if (check?.ok) return { text: 'Connected', action: 'Edit' };
    if (keyKnownBroken(p))
      return {
        text: check?.billing ? 'Needs credit' : check?.reason === 'access' ? 'Key not allowed' : 'Key refused',
        problem: true,
        action: 'Edit'
      };
    return { text: p.source === 'environment' ? 'Key from environment' : 'Key saved', action: 'Edit' };
  };
  /** Open one provider's setup in place, or close it; the page above it says the same either way. */
  const toggleProvider = (p: ProviderId) => {
    landed.current = true;
    setShowKey(false);
    setAnnouncement('');
    setViewed(viewed === p ? null : p);
    if (viewed !== p) revealProvider(p);
  };
  const providerBody = (p: ProviderId) =>
    p === 'siteorigin' ? (
      <SiteOriginAiSettings status={providers.find((x) => x.id === 'siteorigin')} />
    ) : p === 'local' ? (
      <LocalModelSettings
        settings={settings}
        update={update}
        keyRevision={keyRevisions.local}
        keySaved={keySaved}
        revealKey={(keyNotice?.provider === 'local' && keyNotice.kind === 'failed') || !!keys.local.trim()}
        status={connection}
        keyField={keyField}
        onBlocked={setLocalBlocked}
        onStatus={onLocalStatus}
      />
    ) : (
      hostedCard
    );
  // Built when the tab shows, after the key and model rows below it are.
  const localStatus = providers.find((p) => p.id === 'local');
  const localSaid = localStatus && localListing.state === 'listed' ? `Local model: ${providerState(localStatus).text}.` : '';
  const providersList = () => (
    <div className="settings-group settings-providers">
      {/* Every provider has its row from the first frame: until main says how one stands, it is being checked. */}
      {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((id) => {
        const known = providers.find((x) => x.id === id);
        const p = known ?? { id, label: PROVIDER_LABELS[id] };
        const state: { text: string; problem?: boolean; action?: string } = known ? providerState(known) : { text: 'Checking…' };
        const open = viewed === p.id;
        return (
          <div
            key={p.id}
            id={`settings-provider-${p.id}-row`}
            className={`settings-provider-row${open ? ' open' : ''}`}
            data-provider={p.id}
          >
            {/* The whole head is the fold's one button (APG disclosure): its name, what is true now, and while closed
                the next step, in the words a chat's model menu uses for the same state. */}
            <button
              type="button"
              className="settings-provider-toggle"
              id={`settings-provider-${p.id}-toggle`}
              data-autofocus={askedFor === p.id ? '' : undefined}
              aria-expanded={open}
              aria-controls={`settings-provider-${p.id}`}
              onClick={() => toggleProvider(p.id)}
            >
              <DisclosureMark />
              <span className="settings-provider-icon" aria-hidden="true">
                {p.id === 'local' ? <Laptop /> : p.id === 'siteorigin' ? <Sparkles /> : <Cloud />}
              </span>
              <span className="settings-provider-name">{p.label}</span>
              <span className={`badge settings-provider-state${state.problem ? ' red' : ''}`}>
                {state.problem && <CircleAlert aria-hidden="true" />}
                {state.text}
              </span>
              {!open && state.action && <span className="settings-provider-action">{state.action}</span>}
            </button>
            {/* Always in the tree, so the toggle's aria-controls names a real element; its setup is there only while open. */}
            <div
              className="settings-provider-body"
              id={`settings-provider-${p.id}`}
              role="region"
              aria-labelledby={`settings-provider-${p.id}-toggle`}
              hidden={!open}
            >
              {open && (
                <>
                  {providerDestination}
                  {providerBody(p.id)}
                </>
              )}
            </div>
          </div>
        );
      })}
      {/* What the Local row learns from its server is read out when it settles, and again when it changes. The open card
          says it for itself. */}
      <span className="sr-only" role="status">
        {viewed === 'local' ? '' : localSaid}
      </span>
    </div>
  );

  // ---- A hosted provider's key (#3387) ----
  // One field and one action: Connect checks the key with one short message and saves it only once that passes. A
  // saved key is a status (connected, saved but not checked this session, or what its last check found) over the key's
  // own row, where it is replaced or removed. Replacing keeps the key in use until the new one connects.
  const connectingNow = connecting === provider;
  const failedConnect = connectFailures[provider];
  // What a failure said holds until the key, or the model it asked, is changed.
  const failedNow =
    !isLocal && failedConnect && failedConnect.edits === keyEdits[provider] && failedConnect.model === checkedModel ? failedConnect : null;
  const foreign = failedNow?.foreign ?? null;
  const failure = !failedNow
    ? null
    : foreign
      ? {
          cause: 'foreign',
          title: `This looks like ${withArticle(nameOf(foreign))} key.`,
          detail: `${label} keys start with ${provider === 'anthropic' ? 'sk-ant-' : 'sk-'}, so nothing was sent to ${label}. Use it for ${nameOf(foreign)}, or paste your ${label} key here.`
        }
      : failureCopy(provider, failedNow.result, keys[provider].trim(), !!replacing[provider], !!failedNow.unchecked, failedNow.model);
  // A key of the other provider can't pass here by trying again: Connect is offered again only once the key is edited.
  const retryable = !connectingNow && !!failure && !foreign;
  const canConnect = unsavedKey && !status?.keysProblem;
  // Another key is being checked or saved: this one waits for it, and says so.
  const lockedElsewhere = keyBusy && !connectingNow;
  // Connect is the page's one primary while a typed key waits for it, and after a failure that trying again can fix.
  const connectPrimary =
    canConnect &&
    !connectingNow &&
    !lockedElsewhere &&
    !failedNow?.unchecked &&
    (!failure || ['offline', 'busy', 'save', 'other'].includes(failure.cause));
  // The field is marked invalid only when the key itself is what's wrong, not the account, the network, the computer,
  // or a typed Model ID (which is marked instead).
  const modelAtFault = !!failure && failure.cause === 'model' && !known;
  const keyAtFault = !!failure && ['key', 'access', 'model', 'foreign'].includes(failure.cause) && !modelAtFault;
  const keyHint = status?.keyHint;
  const checkingSaved = !isLocal && savedChecking === provider;
  const openKeys = () => void api.app.openExternal(keyUrl);
  const billingUrl = provider === 'local' || provider === 'siteorigin' ? null : PROVIDER_BILLING_URLS[provider];
  const external = (text: string, url: string | null, { small = true, primary = false } = {}) => (
    <Tooltip state="Opens in your browser">
      <button
        data-external-link
        type="button"
        className={`btn${small ? ' btn-sm' : ''}${primary ? ' btn-primary' : ''}`}
        onClick={() => url && void api.app.openExternal(url)}
      >
        {text} <ExternalLink aria-hidden="true" />
      </button>
    </Tooltip>
  );
  // A key typed on the wrong provider's tab goes to its own, unsent, ready for its Connect.
  const moveKeyTo = (to: ProviderId) => {
    const typed = keys[provider];
    setKeys({ ...keys, [provider]: '', [to]: typed });
    setKeyEdits((n) => ({ ...n, [provider]: n[provider] + 1, [to]: n[to] + 1 }));
    setConnectFailures((f) => ({ ...f, [provider]: undefined }));
    setViewed(to);
    setShowKey(false);
    setAnnouncement('');
    focusById(providers.find((x) => x.id === to)?.configured ? 'settings-key-replace' : 'settings-api-key');
  };
  const startReplace = () => {
    // A check of the saved key still running would answer for the key this replaces.
    dropSavedCheck();
    setReplacing({ ...replacing, [provider]: true });
    setShowKey(false);
    focusById('settings-api-key');
  };
  const cancelReplace = () => {
    if (connectingNow) return;
    setKeys({ ...keys, [provider]: '' });
    setReplacing({ ...replacing, [provider]: false });
    setConnectFailures((f) => ({ ...f, [provider]: undefined }));
    setShowKey(false);
    focusById('settings-key-replace');
  };
  // Under the field, in one place: the way to get a key while there is none, the check while it runs, or why it failed
  // and the one thing to do about it.
  const failureActions = foreign ? (
    <button type="button" className="btn btn-sm btn-primary" onClick={() => moveKeyTo(foreign)}>
      Use it for {nameOf(foreign)}
    </button>
  ) : failedNow?.unchecked ? (
    <button type="button" className="btn btn-sm btn-primary" aria-disabled={keyBusy || undefined} onClick={() => void saveAnyway()}>
      Save anyway
    </button>
  ) : failure?.cause === 'key' ? (
    external('Get a new key', keyUrl)
  ) : failure?.cause === 'access' || (failure?.cause === 'model' && known) ? (
    external(`Open ${label} console`, keyUrl)
  ) : failure?.cause === 'billing' ? (
    // Adding credit is the next step; Try again (beside the field) follows it.
    external('Open billing', billingUrl, { primary: true })
  ) : (failure?.cause === 'offline' || failure?.cause === 'busy') && !replacing[provider] ? (
    <button type="button" className="btn btn-sm" aria-disabled={keyBusy || undefined} onClick={() => void saveAnyway()}>
      Save anyway
    </button>
  ) : null;
  // While replacing, the key in use stays where it is whatever the new one does, and the note keeps saying so.
  const keepsKey = replacing[provider] && (
    <div className="field-hint">
      Your saved key
      {keyHint && (
        <>
          , ending in <span className="settings-key-hint">{keyHint}</span>,
        </>
      )}{' '}
      stays in place until the new one connects.
    </div>
  );
  const entryNote = connectingNow ? (
    <div className="field-hint">Sending {label} a short test message…</div>
  ) : failure ? (
    <>
      <div className="settings-key-problem">
        <CircleAlert aria-hidden="true" />
        <div className="settings-key-problem-text">
          <p>
            <strong>{failure.title}</strong> {failure.detail}
          </p>
          {failureActions && <div className="settings-key-problem-actions">{failureActions}</div>}
        </div>
      </div>
      {keepsKey}
    </>
  ) : status?.keysProblem ? (
    <div className="field-error">A new key can’t be saved until your saved keys can be read.</div>
  ) : replacing[provider] ? (
    <>
      {keepsKey}
      {!unsavedKey && (
        <div className="field-hint">
          Need a new one?{' '}
          <Tooltip state="Opens in your browser">
            <button data-external-link type="button" className="link-btn settings-row-link" onClick={openKeys}>
              Get {withArticle(label)} key <ExternalLink aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      )}
    </>
  ) : unsavedKey ? null : (
    <div className="field-hint">
      {keyNotice?.provider === provider && keyNotice.kind === 'removed' ? `${label} key removed. ` : ''}Don’t have one?{' '}
      <Tooltip state="Opens in your browser">
        <button data-external-link type="button" className="link-btn settings-row-link" onClick={openKeys}>
          Get {withArticle(label)} key <ExternalLink aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
  const entryRow = (
    <div className="settings-row settings-key-entry">
      <label className="settings-row-label" htmlFor="settings-api-key">
        {replacing[provider] ? `New ${label} API key` : `${label} API key`}
      </label>
      <div className="settings-key-field">
        <input
          id="settings-api-key"
          className="input grow mono"
          type={showKey ? 'text' : 'password'}
          spellCheck={false}
          autoComplete="off"
          placeholder={provider === 'openai' ? 'Paste your key, starting sk-' : 'Paste your key, starting sk-ant-'}
          value={keys[provider]}
          // Locked while it is checked, so what is checked is what is on screen.
          readOnly={connectingNow}
          aria-busy={connectingNow || undefined}
          aria-invalid={keyAtFault || undefined}
          aria-describedby="settings-api-key-note settings-api-key-storage"
          onChange={(e) => {
            setKeys({ ...keys, [provider]: e.target.value });
            setKeyEdits((n) => ({ ...n, [provider]: n[provider] + 1 }));
            setKeyNotice(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            // A held Enter is one press: it must not send the key again the moment a quick failure comes back.
            if (!e.repeat) void connectKey();
          }}
        />
        <Tooltip label="Show key">
          <button type="button" className="icon-btn" aria-pressed={showKey} aria-label="Show key" onClick={() => setShowKey((v) => !v)}>
            <Eye aria-hidden="true" />
          </button>
        </Tooltip>
        {/* Stays mounted and focusable while it checks, so a keyboard user keeps their place; its width holds the
            longest of its labels, so the row never shifts. */}
        <Tooltip
          state={
            connectingNow
              ? undefined
              : lockedElsewhere
                ? 'Available once the other key has finished.'
                : canConnect
                  ? undefined
                  : status?.keysProblem
                    ? 'Available once your saved keys can be read.'
                    : 'Paste a key first.'
          }
        >
          <button
            id="settings-key-connect"
            type="button"
            className={`btn settings-key-connect${connectPrimary ? ' btn-primary' : ''}`}
            aria-disabled={!canConnect || connectingNow || lockedElsewhere || undefined}
            aria-describedby="settings-api-key-note"
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.repeat && e.preventDefault()}
            onClick={() => void connectKey()}
          >
            {/* Every label is laid in the same cell and only the current one shows, so the button is always as wide as
                its longest label; hidden ones are left out of its name. */}
            <span className="settings-key-connect-faces">
              <span className={connectingNow ? undefined : 'is-hidden'} aria-hidden={!connectingNow || undefined}>
                <Spinner decorative /> Checking…
              </span>
              <span className={retryable ? undefined : 'is-hidden'} aria-hidden={!retryable || undefined}>
                Try again
              </span>
              <span
                className={!connectingNow && !retryable ? undefined : 'is-hidden'}
                aria-hidden={!(!connectingNow && !retryable) || undefined}
              >
                Connect
              </span>
              {/* Sized at the filled button's heavier weight, so filling it never widens it either. */}
              <span className="is-hidden is-sizer" aria-hidden="true">
                <Spinner decorative /> Checking…
              </span>
              <span className="is-hidden is-sizer" aria-hidden="true">
                Try again
              </span>
              <span className="is-hidden is-sizer" aria-hidden="true">
                Connect
              </span>
            </span>
          </button>
        </Tooltip>
        {replacing[provider] && (
          <button type="button" className="btn" aria-disabled={connectingNow || undefined} onClick={cancelReplace}>
            Cancel
          </button>
        )}
      </div>
      <div className="settings-key-note" id="settings-api-key-note">
        {entryNote}
      </div>
      <div className="field-hint" id="settings-api-key-storage">
        {`The check sends ${label} one short test message. A key that passes is kept on this computer, readable only by your user account.`}
      </div>
    </div>
  );
  // The saved key's status: what its last check found this session, if anything, and what to do next.
  const savedFailure = status?.keyCheck && !status.keyCheck.ok ? failureCopy(provider, status.keyCheck) : null;
  // The one thing a saved key's failure asks for, before checking again.
  const savedStep =
    savedFailure?.cause === 'billing' ? (
      <Fragment key="step">{external('Open billing', billingUrl, { small: false, primary: true })}</Fragment>
    ) : savedFailure?.cause === 'key' ? (
      <Fragment key="step">{external('Get a new key', keyUrl, { small: false, primary: true })}</Fragment>
    ) : savedFailure?.cause === 'access' || (savedFailure?.cause === 'model' && known) ? (
      <Fragment key="step">{external(`Open ${label} console`, keyUrl, { small: false, primary: true })}</Fragment>
    ) : null;
  const removeFailed = keyNotice?.provider === provider && keyNotice.kind === 'failed' ? keyNotice.message : null;
  // One button in every state of a saved key's check (Test connection, Checking…, Check again), always last and keyed,
  // so a keyboard user keeps their place on it while it runs and when it fails.
  const checkButton = (text: string, primary = false) => (
    <button
      key="check"
      id="settings-status-action"
      type="button"
      className={`btn${primary && !checkingSaved ? ' btn-primary' : ''}`}
      aria-disabled={checkingSaved || keyBusy || undefined}
      aria-describedby="settings-connection"
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.repeat && e.preventDefault()}
      onClick={checkingSaved || keyBusy ? undefined : () => void checkSavedKey()}
    >
      {checkingSaved ? 'Checking…' : text}
    </button>
  );
  // While a new key is typed over a saved one, the saved key's status stays as context, but its answers wait: the
  // new key's Connect is the one next step on screen.
  const suspended = keySaved && enteringKey;
  const savedView: (ConnectionView & { actions?: ReactNode[]; stacked?: boolean }) | null = isLocal
    ? null
    : status?.keysProblem
      ? { tone: 'problem', icon: <CircleAlert />, title: 'Your saved keys can’t be read', detail: status.keysProblem }
      : !keySaved
        ? null
        : checkingSaved
          ? {
              tone: 'busy',
              icon: <Spinner decorative />,
              title: `Checking the key with ${label}…`,
              detail: `Sending ${known ? modelLabel : 'your custom model'} a short test message.`,
              actions: [checkButton('')]
            }
          : removeFailed
            ? { tone: 'problem', icon: <CircleAlert />, title: 'Couldn’t remove the key', detail: removeFailed }
            : status?.keyCheck?.ok
              ? {
                  tone: 'ready',
                  icon: <Check />,
                  title: `Connected to ${label}`,
                  detail: `${known ? modelLabel : 'Your custom model'} answered a short test message.`
                }
              : savedFailure
                ? {
                    tone: 'problem',
                    icon: <CircleAlert />,
                    title: savedFailure.title.replace(/\.$/, ''),
                    detail: savedFailure.detail,
                    // Each cause's own step leads, with Check again after it; two answers sit under the explanation
                    // rather than beside it, so it keeps its width.
                    stacked: !!savedStep,
                    actions: [
                      savedStep,
                      checkButton('Check again', !savedStep && (savedFailure.cause === 'offline' || savedFailure.cause === 'busy'))
                    ].filter(Boolean) as ReactNode[]
                  }
                : {
                    tone: 'neutral',
                    icon: <Info />,
                    title: `${label} key saved`,
                    detail: savedUnchecked[provider]
                      ? `Saved without a check. Test the connection once ${label} can be reached.`
                      : `${keyFromEnvironment ? 'Read from your environment. ' : ''}Not checked since SiteOrigin Studio started.`,
                    actions: [checkButton('Test connection')]
                  };
  const savedKeyRow = (
    <div className="settings-row">
      <div className="settings-key-saved">
        <KeyRound aria-hidden="true" />
        <span className="grow">
          {keyFromEnvironment ? 'Key from your environment' : `${label} key`}
          {keyHint && (
            <>
              , ending in <span className="settings-key-hint">{keyHint}</span>
            </>
          )}
        </span>
        <button id="settings-key-replace" type="button" className="btn btn-sm" onClick={startReplace}>
          {keyFromEnvironment ? 'Use a different key' : 'Replace'}
        </button>
        {!keyFromEnvironment && (
          <button type="button" className="btn btn-sm btn-danger" onClick={() => void removeKey()}>
            <Trash2 aria-hidden="true" /> Remove
          </button>
        )}
      </div>
      <div className="field-hint">
        {keyFromEnvironment
          ? 'This development build reads the key from your environment.'
          : 'Stored on this computer, readable only by your user account. Never put in your projects, exports or logs.'}
      </div>
    </div>
  );
  // Developer mode's Model ID, marked when it is what a check couldn't find.
  const modelRow = custom && (
    <StackedRow
      controlId="settings-model"
      label="Model ID"
      hint="Saved when you press Enter or leave the field. Choose models from the menu on the chat’s message box; choosing a listed one there replaces this ID."
    >
      <input
        id="settings-model"
        key={provider}
        className="input mono"
        value={modelDraft}
        onChange={(e) => setModelDrafts({ ...modelDrafts, [provider]: e.target.value })}
        onBlur={commitModelDraft}
        onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && commitModelDraft()}
        aria-describedby="settings-model-note"
        aria-invalid={modelAtFault || undefined}
        spellCheck={false}
      />
    </StackedRow>
  );

  const hostedCard = !isLocal && (
    <section className="settings-card" aria-label={`${label} connection`}>
      {savedView && (
        <div className={`settings-status ${savedView.tone}${savedView.stacked && !suspended ? ' choice' : ''}`}>
          <span className="settings-status-icon" aria-hidden="true">
            {savedView.icon}
          </span>
          <div className="settings-status-text" id="settings-connection">
            <div className="settings-status-title">{savedView.title}</div>
            {savedView.detail && <div className="settings-status-detail">{savedView.detail}</div>}
          </div>
          {!suspended && !!savedView.actions?.length && <div className="settings-status-actions">{savedView.actions}</div>}
        </div>
      )}
      {enteringKey || status?.keysProblem ? entryRow : savedKeyRow}
      {modelRow}
    </section>
  );

  return (
    <Modal
      title={t('title')}
      icon={<Settings />}
      closeLabel={t('foot.close')}
      onClose={() => close()}
      // A key being checked is saved the moment it passes: Settings stays open until it has said how that went.
      busy={!!connecting}
      footer={
        <>
          {/* Save and Connect are only in General (the relay) and AI assistant: elsewhere every change is immediate. Themes,
              Hosting and the read-only reference (AI features off) have actions but no settings, so nothing to say. */}
          <span className="settings-foot-note">
            {tab === 'downloads'
              ? t('foot.downloads')
              : tab === 'general' || tab === 'ai'
                ? t('foot.note')
                : tab === 'themes' || tab === 'hosting' || (tab === 'shortcuts' && !aiOnNow)
                  ? ''
                  : t('foot.instant')}
          </span>
          <span className="spacer" />
          <Tooltip state={connecting ? t('foot.closeWaits') : undefined}>
            <button className="btn" aria-disabled={!!connecting || undefined} onClick={connecting ? undefined : () => close()}>
              {t('foot.close')}
            </button>
          </Tooltip>
        </>
      }
    >
      {/* A hosted key check's outcome, named for its provider. Mounted with the dialog, before anything is said in it,
          so a result that lands after a switch of provider or section is still heard. */}
      <span className="sr-only" role="status">
        {announcement}
      </span>
      <div className="settings-body">
        {/* The sections as a list beside the open one (#5911), each a page with its name pinned above what scrolls. A
            narrow view (zoomed in) lays them in a row above it instead, and its arrow keys follow. */}
        <Tabs
          value={tab}
          onChange={setTab}
          label={t('sections')}
          idBase="settings"
          orientation={narrow ? 'horizontal' : 'vertical'}
          className="settings-nav"
          tabClassName="settings-nav-item"
          panelClassName="settings-page"
          options={[
            {
              value: 'general',
              label: t('tabs.general'),
              icon: <SlidersHorizontal aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="general" title={t('tabs.general')} lede={t('lede.general')}>
                  <SettingsGroup id="settings-general-editor" title={t('general.groupEditor')}>
                    <div className="settings-group">
                      <InlineRow id="settings-appearance" label={t('general.appearance')} hint={t('general.appearanceHint')}>
                        <Segmented<AppSettings['appearance']>
                          radio
                          labelledBy="settings-appearance-label"
                          describedBy="settings-appearance-note"
                          value={settings.appearance}
                          onChange={(appearance) => void update({ appearance })}
                          options={[
                            { value: 'system', label: t('general.appearanceSystem'), icon: <Monitor /> },
                            { value: 'light', label: t('general.appearanceLight'), icon: <Sun /> },
                            { value: 'dark', label: t('general.appearanceDark'), icon: <Moon /> }
                          ]}
                        />
                      </InlineRow>
                      {/* The editor's own language (#4565), each named in itself; the website's languages are Site settings'. */}
                      <InlineRow
                        id="settings-language"
                        controlId="settings-language-select"
                        label={t('general.language')}
                        hint={t('general.languageHint')}
                      >
                        <select
                          id="settings-language-select"
                          className="select"
                          aria-describedby="settings-language-note"
                          value={settings.language}
                          onChange={(e) => {
                            const language = e.target.value;
                            if (isEditorLanguage(language)) update({ language }).catch(() => toast(t('general.languageFailed'), 'error'));
                          }}
                        >
                          <option value="system">{t('general.languageSystem')}</option>
                          {EDITOR_LOCALES.map((l) => (
                            <option key={l.code} value={l.code} lang={l.code} dir={l.dir}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </InlineRow>
                      <div className="settings-row">
                        <SwitchRow
                          id={DEVELOPER_MODE_SWITCH}
                          checked={settings.developerMode}
                          onChange={(v) => void setDeveloperMode(v)}
                          label={t('general.developerMode')}
                          hint={t('general.developerModeHint')}
                        />
                      </div>
                      {settings.developerMode && (
                        <CodeEditorRow
                          editor={settings.externalEditor}
                          onDefault={() => void update({ externalEditor: { kind: 'system' } })}
                        />
                      )}
                    </div>
                  </SettingsGroup>
                  <SettingsGroup id="settings-general-live" title={t('general.groupLive')}>
                    <div className="settings-group">
                      <LiveRelayRow
                        relay={settings.liveRelayUrl}
                        save={(liveRelayUrl) => update({ liveRelayUrl })}
                        draft={relayDraft}
                        setDraft={setRelayDraft}
                      />
                    </div>
                  </SettingsGroup>
                  <SettingsGroup id="settings-general-history" title={t('general.groupHistory')}>
                    <div className="settings-group">
                      <div className="settings-row">
                        <SwitchRow
                          id={GIT_SNAPSHOTS_SWITCH}
                          checked={settings.gitSnapshots}
                          onChange={(v) => void update({ gitSnapshots: v })}
                          label={t('general.gitSnapshots')}
                          hint={t('general.gitSnapshotsHint')}
                        />
                        {settings.gitSnapshots && <GitStatus />}
                      </div>
                    </div>
                    <div className="settings-aside">
                      <History aria-hidden="true" />
                      <span>{t('general.history')}</span>
                    </div>
                  </SettingsGroup>
                  <SettingsGroup id="settings-general-credentials" title={t('general.credentials')}>
                    <div className="settings-group">
                      <CredentialProtectionRow />
                    </div>
                  </SettingsGroup>
                </SettingsPage>
              )
            },
            {
              value: 'shortcuts',
              label: t('general.shortcuts'),
              icon: <Keyboard aria-hidden="true" />,
              panel: () => (
                <ShortcutsSection
                  title={t('general.shortcuts')}
                  lede={t('lede.shortcuts')}
                  askAi={settings.shortcuts.askAi}
                  // Edit with AI's key and how the chat sends are kept while AI features are off, but neither offered nor listed (#3385).
                  ai={aiFeaturesOn({ settings })}
                  sendOnEnter={settings.ai.sendOnEnter}
                  saveAskAi={async (askAi) => void (await update({ shortcuts: { askAi } }))}
                  saveSendOnEnter={(sendOnEnter) => void update({ ai: { sendOnEnter } })}
                />
              )
            },
            {
              value: 'themes',
              label: t('tabs.themes'),
              icon: <Palette aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="themes" title={t('tabs.themes')} lede={t('lede.themes')}>
                  <MyThemes onBrowse={() => close({ themesOpen: true, themesOpener: openedBy.current ?? undefined })} />
                </SettingsPage>
              )
            },
            {
              value: 'downloads',
              label: t('tabs.downloads'),
              icon: <Download aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="downloads" title={t('tabs.downloads')} lede={t('lede.downloads')}>
                  {aiOn && <EditorModels status={editorModels} />}
                  <Suspense fallback={<Spinner decorative />}>
                    <Downloads
                      onManage={() => {
                        setTab('themes');
                        focusById('settings-tab-themes');
                      }}
                    />
                  </Suspense>
                </SettingsPage>
              )
            },
            {
              value: 'ai',
              label: t('tabs.ai'),
              icon: <Sparkles aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="ai" title={t('tabs.ai')} lede={t('lede.ai')}>
                  {/* The app-wide choice comes first, on its own (#3385): off, everything below it folds away. */}
                  <div className="settings-group">
                    <div className="settings-row">
                      <SwitchRow
                        id={AI_FEATURES_SWITCH}
                        checked={aiOn}
                        onChange={(v) => void setAiFeatures(v)}
                        label="AI features"
                        hint="The AI assistant and Edit with AI. Off hides every AI control and sends nothing to an AI provider; your keys and settings are kept."
                      />
                    </div>
                  </div>
                  {aiOn && (
                    <>
                      <EditorModels status={editorModels} reveal={revealModel} onRevealed={modelRevealed} />
                      {/* Nothing set up yet, there is no model to choose: the providers come first (#3772). The list
                          keeps its place either way, so connecting one leaves its open setup where it is. */}
                      {!firstVisit && (
                        <>
                          <h4 className="settings-group-title" id="settings-new-chats-title">
                            New chats
                          </h4>
                          <div className="settings-group" role="group" aria-labelledby="settings-new-chats-title">
                            {defaultRow}
                            {routingRows}
                          </div>
                        </>
                      )}
                      <h4 className="settings-group-title" id="settings-providers-title">
                        Providers
                      </h4>
                      {providersList()}
                      {providerNote}
                      {firstVisit && (
                        <>
                          <h4 className="settings-group-title" id="settings-new-chats-title">
                            New chats
                          </h4>
                          <div className="settings-group" role="group" aria-labelledby="settings-new-chats-title">
                            {defaultRow}
                            {routingRows}
                          </div>
                        </>
                      )}
                      {/* How a turn's changes are offered on its card (#4549): applied with Undo, or each to keep or undo. */}
                      <h4 className="settings-group-title" id="settings-ai-changes-title">
                        AI changes
                      </h4>
                      <div className="settings-group" role="group" aria-labelledby="settings-ai-changes-title">
                        <div className="settings-row">
                          <SwitchRow
                            id="settings-ask-to-keep"
                            checked={!!settings.ai.askToKeepChanges}
                            onChange={(askToKeepChanges) => void update({ ai: { askToKeepChanges } })}
                            label="Ask me to keep AI changes"
                            hint="The AI’s changes are applied as it makes them either way. On, its result card asks you to keep or undo each one; off, each shows Undo beside it."
                          />
                        </div>
                      </div>
                      {(describer || settings.ai.autoAltText) && (
                        <>
                          <h4 className="settings-group-title" id="settings-alt-ai-title">
                            Alt text with AI
                          </h4>
                          {/* Writing it for new images on its own (#4269): turned on for the model named here alone. */}
                          <div className="settings-group" role="group" aria-labelledby="settings-alt-ai-title">
                            <div className="settings-row">
                              <SwitchRow
                                id={AUTO_ALT_SWITCH}
                                checked={!!settings.ai.autoAltText}
                                disabled={!settings.ai.autoAltText && !describer?.ok}
                                onChange={(v) => void update({ ai: { autoAltText: v && describer?.ok ? routeOf(describer) : null } })}
                                label="Write alt text for new images"
                                hint={autoAltNote(describer, settings.ai.autoAltText ?? null)}
                              />
                            </div>
                          </div>
                          {/* Why no model can describe images is said once, beside the switch. */}
                          {describer?.ok && (
                            <div className="settings-aside" data-testid="settings-describer-note">
                              <Info aria-hidden="true" />
                              <span>{describerPrivacy(describer)}</span>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  )}
                </SettingsPage>
              )
            },
            {
              value: 'dictation',
              label: 'Dictation',
              icon: <Mic aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="dictation" title="Dictation" lede={t('lede.dictation')}>
                  <DictationSettings />
                </SettingsPage>
              )
            },
            {
              value: 'hosting',
              label: t('tabs.hosting'),
              icon: <Cloud aria-hidden="true" />,
              panel: () => (
                <SettingsPage id="hosting" title={t('tabs.hosting')} lede={t('lede.hosting')}>
                  <HostingSettings
                    onOpenPublish={() =>
                      close({
                        modal: { kind: 'export', tab: 'publish', opener: openedBy.current },
                        opening: getState().snapshot?.workspaceKey ?? null
                      })
                    }
                  />
                </SettingsPage>
              )
            }
          ]}
        />
      </div>
    </Modal>
  );
}

/** How this system names where it keeps the key, and what turning encryption on may ask. */
const KEY_STORES: Record<string, { label: string; hint: string }> = {
  darwin: { label: 'Encrypt with the macOS Keychain', hint: 'with a key kept in your macOS Keychain. macOS may ask you to allow it.' },
  win32: {
    label: 'Encrypt with Windows data protection',
    hint: 'with a key Windows protects for your user account. Windows doesn’t ask for a password.'
  },
  linux: {
    label: 'Encrypt with your desktop’s keyring',
    hint: 'with a key kept in your desktop’s keyring, such as GNOME Keyring or KWallet. It may ask you to unlock it.'
  }
};

/**
 * Whether the credentials saved on this computer are encrypted with a key the operating system keeps (#3200). Off until
 * the author turns it on. Asked only while shown, as GitStatus is, and the switch moves once the files are rewritten.
 */
/**
 * The relay sessions this app hosts go through (#4211): the production one unless another address is saved here, or
 * `SITEORIGIN_LIVE_RELAY_URL` is set, which wins. An address the relay check refuses is said beside the field and not
 * saved. A change applies to the next session started; a guest always uses the relay in the invite link.
 */
function LiveRelayRow({
  relay,
  save,
  draft: typed,
  setDraft
}: {
  relay: string | null;
  save: (relay: string | null) => Promise<void>;
  /** What is typed and not saved, held by Settings so it outlasts a switch of section; null shows what is saved, so
   *  a reset or another window moving it is followed, and never replaces typing. */
  draft: string | null;
  setDraft: Dispatch<SetStateAction<string | null>>;
}) {
  const [env, setEnv] = useState<string | null>(null);
  const draft = typed ?? relay ?? '';
  // A save that lands clears what was typed only if it is still what was sent: typing since (even after leaving General
  // and coming back) is kept. Asked of Settings' own draft, which outlasts this row.
  const settle = (sent: string | null) => setDraft((now) => (now === sent ? null : now));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    try {
      Promise.resolve(api.app.liveRelayEnv()).then(
        (v) => live && setEnv(typeof v === 'string' && v.trim() ? v.trim() : null),
        () => undefined
      );
    } catch {
      // No way to read the environment: the setting is all there is to show.
    }
    return () => {
      live = false;
    };
  }, []);
  // What was typed stays in the field until the save has landed, so the old address never shows in between.
  const store = (value: string | null) =>
    save(value).then(
      () => true,
      (e: unknown) => (setProblem(errorText(e)), false)
    );
  const apply = async (text: string) => {
    setProblem(null);
    const sent = typed;
    if (!text.trim()) return (await store(null)) && settle(sent);
    const check = checkRelayUrl(text);
    if (!check.ok) return setProblem(check.message);
    if (check.url === relay || (await store(check.url))) settle(sent);
  };
  const used = resolveRelayUrl({ env, setting: relay });
  const hint = env
    ? used.ok
      ? `${RELAY_URL_ENV} is set, so sessions you host use ${used.url} whatever is saved here.`
      : `${RELAY_URL_ENV} is set to an address that can’t be used (${used.message}), so sessions can’t start until it is fixed or removed.`
    : !used.ok
      ? `The saved address can’t be used (${used.message}), so sessions can’t start until it is fixed or reset.`
      : `Sessions you host go through ${relay ?? DEFAULT_RELAY_URL}. A change applies to the next session you start; one already running keeps its relay, and joining uses the relay in the invite link.`;
  return (
    <InlineRow id="settings-live-relay" controlId="settings-live-relay-input" label="Live session relay" hint={hint} error={problem}>
      <form
        className="settings-relay"
        onSubmit={(e) => {
          e.preventDefault();
          void apply(draft);
        }}
      >
        <input
          id="settings-live-relay-input"
          className="input mono"
          type="text"
          spellCheck={false}
          autoComplete="off"
          placeholder={DEFAULT_RELAY_URL}
          aria-describedby="settings-live-relay-note"
          aria-invalid={problem ? true : undefined}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem(null);
          }}
        />
        <button type="submit" className="btn btn-sm" disabled={draft.trim() === (relay ?? '')}>
          Save
        </button>
        {(relay || draft) && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              setProblem(null);
              setDraft('');
              void store(null).then((ok) => ok && settle(''));
            }}
          >
            Use default
          </button>
        )}
      </form>
    </InlineRow>
  );
}

function CredentialProtectionRow() {
  const [now, setNow] = useState<(CredentialProtection & { failed?: string }) | null>(null);
  const [changing, setChanging] = useState<boolean | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    api.app.credentialProtection().then(
      (p) => live.current && setNow(p),
      (e: unknown) => live.current && setNow({ on: false, available: false, problem: errorText(e) })
    );
    return () => {
      live.current = false;
    };
  }, []);
  const change = async (on: boolean) => {
    if (changing !== null) return;
    setChanging(on);
    try {
      const p = await api.app.setCredentialProtection(on);
      if (live.current) setNow(p);
      // Keys that were locked can be read now, or the other way around.
      void refreshProviders();
    } catch (e) {
      if (live.current) setNow((p) => p && { ...p, failed: errorText(e) });
    } finally {
      if (live.current) setChanging(null);
    }
  };
  const store = KEY_STORES[api.platform] ?? KEY_STORES.linux!;
  const problem = now?.failed ?? now?.problem;
  // Asking waits for a change still under way, so a Settings opened again during one shows what came of it.
  const progress =
    changing !== null
      ? changing
        ? 'Encrypting saved keys and passwords…'
        : 'Turning encryption off…'
      : now
        ? ''
        : 'Checking how they’re kept…';
  return (
    <div className="settings-row">
      <SwitchRow
        id="settings-credential-protection"
        checked={now?.on ?? false}
        disabled={!now?.available}
        onChange={(on) => void change(on)}
        label={store.label}
        hint={`Encrypts the API keys, sign-ins, server passwords and source secrets saved on this computer ${store.hint} Off, they’re kept in files in your user account.`}
      />
      {/* Always there, so a screen reader hears its words change. */}
      <span className="sr-only" role="status">
        {progress}
      </span>
      {progress ? (
        <span className="field-hint settings-git-status" aria-hidden="true">
          <Spinner decorative /> {progress}
        </span>
      ) : problem ? (
        <span className="field-error" role="alert">
          {problem}
        </span>
      ) : (
        now && !now.available && <span className="field-hint">Encryption can’t be changed in an automated launch.</span>
      )}
    </div>
  );
}

/**
 * Which Git saved versions use while Git snapshots are on (#1153): the one built in, which needs nothing installed, and
 * the computer's own Git when it has one. Asked only while shown: asking starts the built-in Git.
 */
function GitStatus() {
  const { t } = useI18n('settings');
  const [status, setStatus] = useState<GitRuntimeInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api.app.gitRuntime().then(
      (s) => live && setStatus(s),
      () => live && setFailed(true)
    );
    return () => {
      live = false;
    };
  }, []);
  if (failed) return <span className="field-error">{t('general.gitCheckFailed')}</span>;
  if (!status)
    return (
      <span className="field-hint settings-git-status" role="status">
        <Spinner decorative /> {t('general.gitChecking')}
      </span>
    );
  const system = status.system;
  return (
    <span className="field-hint settings-git-status" role="status" data-testid="git-status">
      {status.bundled.ready ? <Check aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
      <span>
        {status.bundled.ready
          ? t('general.gitBundledReady', { version: status.bundled.version })
          : t('general.gitBundledFailed', { reason: status.bundled.reason })}{' '}
        {system.status === 'present'
          ? t('general.gitSystemPresent', { version: system.version })
          : system.status === 'unusable'
            ? t('general.gitSystemUnusable')
            : t('general.gitSystemNone')}
      </span>
    </span>
  );
}
