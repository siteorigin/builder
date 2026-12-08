/**
 * Settings › Dictation (#4535): the on-device speech model, chosen by quality tier and downloaded here, the language
 * spoken, the system's answer about the microphone, the author's vocabulary and snippets (#4537), and a place to try it. Dictation itself is started from the chat
 * (#4536); everything it needs is set up here, and nothing about it leaves this computer.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, FolderOpen, Mic, Square } from 'lucide-react';
import {
  DICTATION_LANGUAGES,
  DICTATION_TIER_INFO,
  DICTATION_TIERS,
  DEFAULT_DICTATION_SETTINGS,
  tierBytes,
  type DictationModelChange,
  type DictationModelStatus,
  type DictationSettings as Settings,
  type DictationStatus,
  type DictationTier,
  type MicrophoneAccess
} from '@shared/dictation';
import { api, confirmDialog, saveSettings, toast, useStore } from '../store';
import { formatBytes } from '../lib/storage';
import { startDictation } from '../lib/dictation/session';
import type { DictationSession } from '../lib/dictation/types';
import { Disclosure } from '../components/Disclosure';
import { InlineRow } from './LocalModelSettings';
import { DictationWords } from './DictationWords';
import { applyVocabulary } from '../lib/dictation/vocabulary';
import { dictationNow } from '../lib/dictation/words';

const percent = (received: number, total: number) => (total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0);

/** What a tier's model is doing, in words, for its row and the summary. */
function modelWords(s: DictationModelStatus | undefined): string {
  if (!s || s.state === 'none') return 'Not downloaded';
  if (s.state === 'ready') return 'Downloaded';
  const done = `${formatBytes(s.received)} of ${formatBytes(s.total)}`;
  return s.state === 'downloading' ? `Downloading… ${done}` : `Paused at ${done}`;
}

const MICROPHONE: Record<MicrophoneAccess, string> = {
  granted: 'Allowed.',
  denied: 'Not allowed. Allow SiteOrigin Builder in your system’s privacy settings to dictate.',
  restricted: 'Not allowed on this computer: a profile or parental control blocks it.',
  'not-determined': 'Your system asks the first time you dictate.',
  unknown: 'Your system asks for the microphone, if it needs to, when you dictate.'
};

export function DictationSettings() {
  const dictation = useStore((s) => s.settings?.dictation) ?? DEFAULT_DICTATION_SETTINGS;
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [failed, setFailed] = useState<Partial<Record<DictationTier, string>>>({});
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    let live = true;
    /** Changes heard since the latest status was asked for: a reply sampled before them never undoes them. */
    let since: Partial<Record<DictationTier, DictationModelChange>> = {};
    /** Status requests so far: only the latest one's reply is used, so an earlier one answering late changes nothing. */
    let asked = 0;
    refresh.current = () => {
      since = {};
      const mine = ++asked;
      void api.dictation.status().then((s) => {
        if (!live || mine !== asked) return;
        const newer = Object.values(since);
        setStatus({ ...s, models: { ...s.models, ...Object.fromEntries(newer.map((c) => [c.tier, c.status])) } });
        setFailed({ ...s.failed, ...Object.fromEntries(newer.map((c) => [c.tier, c.failed])) });
      });
    };
    refresh.current();
    const off = api.on('dictation:models', (change) => {
      since[change.tier] = change;
      setStatus((s) => (s ? { ...s, models: { ...s.models, [change.tier]: change.status } } : s));
      setFailed((f) => ({ ...f, [change.tier]: change.failed }));
    });
    // Coming back to the app (from the system's privacy settings, say) reads the microphone's answer again.
    const onFocus = () => refresh.current();
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      off();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const save = (patch: Partial<Settings>) =>
    void saveSettings({ dictation: patch }).catch((e: unknown) =>
      toast(`Dictation’s setting couldn’t be saved: ${(e as Error)?.message ?? e}`, 'error')
    );
  const chosen = status?.models[dictation.tier];

  const remove = async (tier: DictationTier) => {
    const info = DICTATION_TIER_INFO[tier];
    const ok = await confirmDialog({
      title: `Remove the ${info.label} model?`,
      body: `Its ${formatBytes(tierBytes(tier))} of files are deleted from this computer. You can download it again at any time.`,
      confirmLabel: 'Remove',
      danger: true
    });
    if (ok) await api.dictation.remove(tier);
  };

  return (
    <>
      <div className="settings-group">
        <InlineRow
          id="settings-dictation-status"
          label="Dictation"
          live
          hint={
            !status
              ? 'Checking…'
              : chosen?.state === 'ready'
                ? `Ready, with the ${DICTATION_TIER_INFO[dictation.tier].label} model. Speech is turned into text on this computer and never sent anywhere.`
                : chosen?.state === 'downloading'
                  ? `Downloading the ${DICTATION_TIER_INFO[dictation.tier].label} model: ${percent(chosen.received, chosen.total)}%.`
                  : chosen?.state === 'paused'
                    ? `The ${DICTATION_TIER_INFO[dictation.tier].label} model’s download is paused. Resume it below.`
                    : `Not set up. Download the ${DICTATION_TIER_INFO[dictation.tier].label} model below to dictate; it runs on this computer.`
          }
        >
          <Mic aria-hidden="true" className="dictation-status-icon" />
        </InlineRow>
      </div>

      <h3 className="settings-group-title" id="settings-dictation-models-title">
        Speech model
      </h3>
      <div className="settings-group" role="radiogroup" aria-labelledby="settings-dictation-models-title">
        {DICTATION_TIERS.map((tier) => (
          <TierRow
            key={tier}
            tier={tier}
            selected={dictation.tier === tier}
            status={status?.models[tier]}
            failed={failed[tier]}
            onSelect={() => save({ tier })}
            onRemove={() => void remove(tier)}
          />
        ))}
      </div>

      <div className="settings-group">
        <InlineRow
          id="settings-dictation-language"
          controlId="settings-dictation-language-select"
          label="Language"
          hint="The language you speak. Auto-detect hears it each time, which is slower and can mistake one language for another."
        >
          <select
            id="settings-dictation-language-select"
            className="select"
            aria-describedby="settings-dictation-language-note"
            value={dictation.language}
            onChange={(e) => save({ language: e.target.value })}
          >
            <option value="">Auto-detect</option>
            {Object.entries(DICTATION_LANGUAGES)
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
          </select>
        </InlineRow>
        <InlineRow id="settings-dictation-microphone" label="Microphone" live hint={status ? MICROPHONE[status.microphone] : 'Checking…'}>
          {(status?.microphone === 'denied' || status?.microphone === 'restricted') && (
            <button className="btn" onClick={() => void api.dictation.openMicrophoneSettings()}>
              Open privacy settings
            </button>
          )}
        </InlineRow>
      </div>

      <DictationWords />

      <TryDictation
        ready={chosen?.state === 'ready'}
        status={status}
        onTier={(tier) => save({ tier })}
        onSettled={() => refresh.current()}
      />

      {status && (
        <Disclosure summary="Model folder" className="dictation-folder">
          <div className="dictation-folder-body">
            <code className="dictation-folder-path">{status.folder}</code>
            <button className="btn" onClick={() => void api.dictation.revealFolder()}>
              <FolderOpen aria-hidden="true" /> Show folder
            </button>
          </div>
        </Disclosure>
      )}
    </>
  );
}

/** One tier: chosen with its radio, and its model downloaded, cancelled, resumed or removed on the row. */
export function TierRow({
  tier,
  selected,
  status,
  failed,
  onSelect,
  onRemove
}: {
  tier: DictationTier;
  selected: boolean;
  status: DictationModelStatus | undefined;
  failed: string | undefined;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const info = DICTATION_TIER_INFO[tier];
  const id = `settings-dictation-${tier}`;
  const size = formatBytes(tierBytes(tier));
  const state = status?.state ?? 'none';
  // While it downloads or is paused, how far it has got, in bytes; a failure says why instead.
  const progress = status && 'received' in status ? modelWords(status) : null;
  return (
    <div className="settings-row dictation-tier" data-tier={tier}>
      <div className="dictation-tier-head">
        <label className="dictation-tier-choice">
          <input type="radio" name="settings-dictation-tier" checked={selected} onChange={onSelect} aria-describedby={`${id}-note`} />
          <span className="settings-row-label">{info.label}</span>
          <span className="dictation-tier-size">{size}</span>
          {state === 'ready' && (
            <span className="badge green">
              <Check aria-hidden="true" /> Downloaded
            </span>
          )}
        </label>
        <div className="dictation-tier-actions">
          {state === 'none' && (
            <button
              className="btn"
              aria-label={`Download the ${info.label} model, ${size}`}
              onClick={() => void api.dictation.download(tier)}
            >
              Download
            </button>
          )}
          {state === 'downloading' && (
            <button className="btn" aria-label={`Cancel the ${info.label} model’s download`} onClick={() => void api.dictation.pause(tier)}>
              Cancel
            </button>
          )}
          {state === 'paused' && (
            <>
              <button
                className="btn"
                aria-label={`Resume the ${info.label} model’s download`}
                onClick={() => void api.dictation.download(tier)}
              >
                Resume
              </button>
              <button className="btn" aria-label={`Delete the ${info.label} model’s partial download`} onClick={onRemove}>
                Delete
              </button>
            </>
          )}
          {state === 'ready' && (
            <button className="btn" aria-label={`Remove the ${info.label} model`} onClick={onRemove}>
              Remove
            </button>
          )}
        </div>
      </div>
      <div className="settings-row-text">
        <div className="field-hint" id={`${id}-note`}>
          {info.hint} Whisper {info.model}, {tierBytes(tier).toLocaleString('en-US')} bytes.
        </div>
        {(state === 'downloading' || state === 'paused') && status && 'received' in status && (
          <div
            className="unpack-bar dictation-bar"
            role="progressbar"
            aria-label={`${info.label} model downloaded`}
            aria-valuemin={0}
            aria-valuemax={status.total}
            aria-valuenow={status.received}
            aria-valuetext={modelWords(status)}
          >
            <span style={{ width: `${percent(status.received, status.total)}%` }} />
          </div>
        )}
        {/* Always there, so a screen reader hears a pause or a failure as it happens; the bar's value says the bytes. */}
        <div role="status" aria-atomic="true" className={failed ? 'field-error' : 'field-hint dictation-tier-progress'}>
          {failed ? `The download stopped: ${failed}` : state === 'downloading' ? <span aria-hidden="true">{progress}</span> : progress}
        </div>
      </div>
    </div>
  );
}

/**
 * Try dictation: the chosen model hears the microphone until Stop, and what it heard is shown. A first decode slower
 * than speech offers the Fast model: to switch to once it is downloaded, or to download first.
 */
function TryDictation({
  ready,
  status,
  onTier,
  onSettled
}: {
  ready: boolean;
  status: DictationStatus | null;
  onTier: (tier: DictationTier) => void;
  /** A start has been answered: the system may have been asked about the microphone. */
  onSettled: () => void;
}) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'listening' | 'finishing'>('idle');
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [slow, setSlow] = useState<{ tier: DictationTier; realTimeFactor: number } | null>(null);
  const [level, setLevel] = useState(0);
  const chosen = useStore((s) => s.settings?.dictation.tier);
  /** The attempt in front of the author: anything an earlier one says or answers late is ignored. */
  const attempt = useRef<{ abort: AbortController; session: DictationSession | null } | null>(null);

  // Leaving Settings ends a dictation, saying nothing more.
  useEffect(
    () => () => {
      const a = attempt.current;
      attempt.current = null;
      a?.abort.abort();
      void a?.session?.stop('discard');
    },
    []
  );

  const start = async () => {
    setProblem(null);
    setSlow(null);
    setText('');
    setPhase('starting');
    const mine = { abort: new AbortController(), session: null as DictationSession | null };
    attempt.current = mine;
    const current = () => attempt.current === mine;
    const r = await startDictation(
      {
        onEvent: (e) => {
          if (!current()) return;
          // Never back to Listening once Stop is pressed: the engine can say it is listening after that.
          if (e.type === 'listening') setPhase((p) => (p === 'finishing' ? p : 'listening'));
          // As the chat would write it: with the vocabulary and snippets (#4537).
          else if (e.type === 'text') {
            const words = applyVocabulary(e.text, dictationNow()).text;
            setText((t) => (t ? `${t} ${words}` : words));
          }
          else if (e.type === 'slow') setSlow({ tier: e.tier, realTimeFactor: e.realTimeFactor });
          else if (e.type === 'ended') {
            attempt.current = null;
            setPhase('idle');
            setLevel(0);
            if (e.error) setProblem(e.error);
          }
        },
        onLevel: (l) => current() && setLevel(l)
      },
      mine.abort.signal
    );
    onSettled();
    if (!current()) {
      // Stopped or replaced while it started: a session it got is let go.
      if (r.ok) void r.session.stop('discard');
      return;
    }
    if (r.ok) mine.session = r.session;
    else {
      attempt.current = null;
      setPhase('idle');
      if (r.reason !== 'stopped') setProblem(r.message);
    }
  };
  const stop = () => {
    const a = attempt.current;
    if (!a?.session) {
      // Still starting: it is given up on.
      attempt.current = null;
      a?.abort.abort();
      setPhase('idle');
      return;
    }
    setPhase('finishing');
    void a.session.stop('finish');
  };

  const fast = status?.models.fast;
  const busy = phase !== 'idle';
  return (
    <>
      <h3 className="settings-group-title" id="settings-dictation-try-title">
        Try dictation
      </h3>
      <div className="settings-group" role="group" aria-labelledby="settings-dictation-try-title">
        <div className="settings-row dictation-try">
          <div className="dictation-try-controls">
            {busy ? (
              <button className="btn" onClick={stop} disabled={phase === 'finishing'}>
                <Square aria-hidden="true" /> {phase === 'finishing' ? 'Finishing…' : 'Stop'}
              </button>
            ) : (
              <button className="btn" onClick={() => void start()} disabled={!ready} aria-describedby="settings-dictation-try-note">
                <Mic aria-hidden="true" /> Start
              </button>
            )}
            <span className="dictation-level" aria-hidden="true">
              <span style={{ width: `${Math.min(100, Math.round(level * 400))}%` }} />
            </span>
          </div>
          <div className="field-hint" id="settings-dictation-try-note" role="status" aria-atomic="true">
            {!ready && !busy
              ? 'Download the chosen model to try it.'
              : phase === 'starting'
                ? 'Starting…'
                : phase === 'listening'
                  ? 'Listening. Say something, then Stop.'
                  : phase === 'finishing'
                    ? 'Turning the last of it into text…'
                    : 'Speak a sentence to hear how well the model understands you.'}
          </div>
          <div className="dictation-transcript" aria-live="polite" aria-label="What dictation heard">
            {text || <span className="dictation-transcript-empty">{busy ? '' : 'Nothing yet.'}</span>}
          </div>
          {problem && <div className="field-error">{problem}</div>}
          {slow && chosen !== 'fast' && (
            <div className="dictation-slow" role="alert">
              <span>
                The {DICTATION_TIER_INFO[slow.tier].label} model took {slow.realTimeFactor.toFixed(1)}× as long as the speech to understand
                it. The Fast model keeps up on more computers.
              </span>
              {fast?.state === 'ready' ? (
                <button className="btn" onClick={() => onTier('fast')}>
                  Switch to Fast
                </button>
              ) : fast?.state === 'downloading' ? (
                <span className="dictation-slow-progress">Downloading Fast… {percent(fast.received, fast.total)}%</span>
              ) : (
                <button className="btn" onClick={() => void api.dictation.download('fast')}>
                  Download Fast ({formatBytes(tierBytes('fast'))})
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
