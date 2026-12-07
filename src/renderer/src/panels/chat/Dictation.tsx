/**
 * The AI composer's dictation controls (#4536): the microphone button in its footer, with a ring for a model's download,
 * and the row under the composer that shows the microphone's level as a waveform and says what dictation is doing. The
 * controller (lib/dictation/composer.ts) decides what each press means; these only show it and pass the presses on.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Mic } from 'lucide-react';
import { DICTATION_TIER_INFO } from '@shared/dictation';
import { Tooltip } from '../../components/Tooltip';
import type { ComposerDictation, ComposerDictationState } from '../../lib/dictation/composer';

export function useDictationState(dictation: ComposerDictation): ComposerDictationState {
  const now = () => dictation.state;
  // The same on a server render (the editor's prompts are rendered so in tests): dictation is idle there.
  return useSyncExternalStore(dictation.subscribe, now, now);
}

const percent = (progress: number) => Math.floor(progress * 100);

/** What dictation is doing, in words: shown under the composer and said to a screen reader as it changes. */
export function dictationHint(state: ComposerDictationState): string {
  switch (state.phase) {
    case 'idle':
      return '';
    case 'downloading':
      return `Downloading the ${DICTATION_TIER_INFO[state.download?.tier ?? 'balanced'].label} dictation model. Dictation starts once it’s ready.`;
    case 'starting':
      return 'Starting the microphone…';
    case 'listening':
      return state.mode === 'hands-free'
        ? 'Listening. Say “new line”, “scratch that” or “send”, or click the microphone to stop.'
        : state.mode === 'hold'
          ? 'Listening. Release to stop.'
          : 'Listening.';
    case 'finishing':
      return 'Finishing…';
  }
}

/**
 * The microphone: held down, it listens until released; clicked, it listens hands-free until clicked again. From the
 * keyboard, Space or Enter turns hands-free on and off. Pressing it leaves focus where it is, in the message box.
 */
export function DictationButton({ dictation, state }: { dictation: ComposerDictation; state: ComposerDictationState }) {
  /** The pointer holding the button down. */
  const held = useRef<number | null>(null);
  // The window losing focus mid-press (a switch to another app) gives the dictation up, as the press never ends here.
  useEffect(() => {
    const lost = () => {
      if (held.current === null) return;
      held.current = null;
      dictation.cancel();
    };
    window.addEventListener('blur', lost);
    return () => window.removeEventListener('blur', lost);
  }, [dictation]);
  const on = state.phase !== 'idle';
  const ring = state.download ? percent(state.download.progress) : null;
  const label =
    state.phase === 'downloading' ? 'Stop waiting for the dictation model' : on && state.mode !== 'hold' ? 'Stop dictating' : 'Dictate';
  return (
    <Tooltip label={label} state={on ? undefined : 'Hold to talk, or click to dictate hands-free'}>
      <button
        type="button"
        className={`icon-btn sm composer-mic${on ? ' on' : ''}`}
        aria-label="Dictate"
        aria-pressed={on && state.mode === 'hands-free'}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0 || held.current !== null) return;
          // Focus stays in the message box, where the words go.
          e.preventDefault();
          held.current = e.pointerId;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          dictation.press();
        }}
        onPointerUp={(e) => {
          if (held.current !== e.pointerId) return;
          held.current = null;
          dictation.release();
        }}
        onPointerCancel={(e) => {
          if (held.current !== e.pointerId) return;
          held.current = null;
          dictation.cancel();
        }}
        onLostPointerCapture={(e) => {
          if (held.current !== e.pointerId) return;
          held.current = null;
          dictation.cancel();
        }}
        // A pointer's press is handled above; a click with no pointer behind it is the keyboard's or assistive technology's.
        onClick={(e) => e.detail === 0 && dictation.toggle()}
        onKeyDown={(e) => {
          // A held key repeats: it turns dictation on or off once.
          if ((e.key === ' ' || e.key === 'Enter') && e.repeat) e.preventDefault();
          // Escape stops at once, as it does from the message box: what is still being said is never written.
          if (e.key === 'Escape' && dictation.active) {
            e.preventDefault();
            e.stopPropagation();
            dictation.cancel();
          }
        }}
      >
        <Mic aria-hidden="true" />
        {ring !== null && (
          <svg className="composer-mic-ring" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="11" pathLength={100} />
            <circle className="done" cx="12" cy="12" r="11" pathLength={100} strokeDasharray={`${ring} 100`} />
          </svg>
        )}
      </button>
    </Tooltip>
  );
}

/** Bars the waveform keeps: the last few seconds of the microphone's level, about eight a second. */
const BARS = 24;

/** The microphone's level as it comes, newest at the right, flat until it is heard. */
function Waveform({ dictation, live }: { dictation: ComposerDictation; live: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array<number>(BARS).fill(0));
  useEffect(() => dictation.onLevel((level) => setLevels((prev) => [...prev.slice(1), level])), [dictation]);
  return (
    <span className={`composer-wave${live ? ' live' : ''}`} aria-hidden="true">
      {levels.map((level, i) => (
        // Speech is quiet as RMS goes (0.05 to 0.2): its square root shows it as a voice looks.
        <span key={i} style={{ height: `${Math.max(10, Math.min(100, Math.round(Math.sqrt(level) * 220)))}%` }} />
      ))}
    </span>
  );
}

/**
 * Under the composer while dictation is under way: the waveform and what it is doing. Its words are said to a screen
 * reader from a status region that is always there, so each change is heard; the download's percentage is only shown.
 */
export function DictationBar({ dictation, state }: { dictation: ComposerDictation; state: ComposerDictationState }) {
  const hint = dictationHint(state);
  return (
    <>
      <div className="sr-only" role="status">
        {hint}
      </div>
      {state.phase !== 'idle' && (
        <div className="composer-dictation" aria-hidden="true">
          <Waveform dictation={dictation} live={state.phase === 'listening'} />
          <span className="composer-dictation-hint">{hint}</span>
          {state.download && <span className="composer-dictation-progress">{percent(state.download.progress)}%</span>}
        </div>
      )}
    </>
  );
}
