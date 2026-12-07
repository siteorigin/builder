/**
 * A dictation from the editor (#4535): the session the main process reserves, the microphone opened for it, and its
 * audio sent there as it comes (capture-worklet.ts makes it mono and 16 kHz). Whatever starts one (Settings › Dictation's
 * Try dictation, and the chat's microphone, #4536) gets the session's words and its end through `onEvent`.
 *
 * Nothing is kept: the audio goes to the engine's process and nowhere else, and is gone once decoded.
 */
import workletUrl from './capture-worklet.ts?worker&url';
import { DICTATION_SAMPLE_RATE, type DictationEvent } from '@shared/dictation';
import { api } from '../../store';

export interface DictationHandlers {
  /** The session's events: listening, words, a slow-decode notice, and its end (always last, once). */
  onEvent: (event: DictationEvent) => void;
  /** The microphone's level, about eight times a second (0 to 1, RMS). */
  onLevel?: (level: number) => void;
}

export interface DictationSession {
  readonly id: number;
  /** Stop listening: `finish` (the default) decodes what was said first; `discard` ends at once, saying nothing more. */
  stop(mode?: 'finish' | 'discard'): Promise<void>;
}

export type DictationStarted =
  | { ok: true; session: DictationSession }
  /** `stopped`: ended before it was listening, by `signal` or by the engine (whose `ended` event has been heard). */
  | { ok: false; reason: 'model' | 'microphone' | 'engine' | 'stopped'; message: string };

/** Why the microphone could not be opened, in words for the author. */
function microphoneProblem(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Connect one, then try again.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is in use by another app or couldn’t be started.';
  return 'SiteOrigin Builder isn’t allowed to use the microphone. Allow it in your system’s privacy settings, then try again.';
}

const STOPPED: DictationStarted = { ok: false, reason: 'stopped', message: 'Dictation was stopped.' };

/**
 * Start dictating with the tier and language in Settings. `signal` gives up a start still under way (the surface that
 * asked has gone): its session ends at once, and the microphone, if asked for late, is refused.
 */
export async function startDictation(handlers: DictationHandlers, signal?: AbortSignal): Promise<DictationStarted> {
  let id: number | null = null;
  let ended = false;
  const early: DictationEvent[] = [];
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  const teardown = () => {
    for (const t of stream?.getTracks() ?? []) t.stop();
    void context?.close().catch(() => {});
    stream = null;
    context = null;
  };
  // Listening first, so no event of the session can come before it is heard.
  const off = api.on('dictation:event', (e) => {
    if (id === null) early.push(e);
    else if (e.session === id) deliver(e);
  });
  const deliver = (e: DictationEvent) => {
    if (ended) return;
    if (e.type === 'ended') {
      ended = true;
      off();
      teardown();
    }
    handlers.onEvent(e);
  };
  /**
   * End the session here and in the main process at once, saying nothing more. A session its caller holds (`tell`)
   * hears its `ended` now, as the last event; a start that is given up on never had one to hear.
   */
  const abandon = (tell = false) => {
    if (ended) return;
    ended = true;
    off();
    teardown();
    if (id === null) return;
    void api.dictation.stop(id, 'discard');
    if (tell) handlers.onEvent({ session: id, type: 'ended' });
  };
  const giveUp = () => abandon();
  if (signal?.aborted) {
    off();
    return STOPPED;
  }
  signal?.addEventListener('abort', giveUp, { once: true });

  const started = await api.dictation.start();
  if (!started.ok) {
    off();
    signal?.removeEventListener('abort', giveUp);
    return started;
  }
  const session = started.session;
  // Given up on while it started: the session the main process reserved for it goes too.
  if (ended) {
    void api.dictation.stop(session, 'discard');
    return STOPPED;
  }
  id = session;
  for (const e of early.splice(0)) if (e.session === session) deliver(e);
  if (ended) return STOPPED;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
  } catch (e) {
    if (ended) return STOPPED;
    abandon();
    return { ok: false, reason: 'microphone', message: microphoneProblem(e) };
  }
  // Stopped, or ended by the engine, while the microphone opened.
  if (ended) {
    teardown();
    return STOPPED;
  }
  let stopping: Promise<void> | null = null;
  let flushed: (() => void) | null = null;
  try {
    const ctx = (context = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE }));
    await ctx.audioWorklet.addModule(workletUrl);
    if (ended) return STOPPED;
    const node = new AudioWorkletNode(ctx, 'dictation-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (ev: MessageEvent<{ samples: Float32Array; level: number; last: boolean }>) => {
      const { samples, level, last } = ev.data;
      if (samples.length && !ended) api.dictation.audio(session, samples);
      handlers.onLevel?.(level);
      if (last) flushed?.();
    };
    ctx.createMediaStreamSource(stream).connect(node);
    const stop = (mode: 'finish' | 'discard' = 'finish'): Promise<void> => {
      if (stopping) return stopping;
      stopping = (async () => {
        if (ended) return;
        if (mode === 'discard') return abandon(true);
        // The last part of a batch the worklet holds goes before the session is told to finish.
        await new Promise<void>((resolve) => {
          flushed = resolve;
          node.port.postMessage('flush');
          setTimeout(resolve, 250);
        });
        teardown();
        if (!ended) await api.dictation.stop(session, 'finish');
      })();
      return stopping;
    };
    signal?.removeEventListener('abort', giveUp);
    return { ok: true, session: { id: session, stop } };
  } catch (e) {
    if (ended) return STOPPED;
    abandon();
    return { ok: false, reason: 'engine', message: `The microphone’s audio couldn’t be read: ${(e as Error)?.message ?? e}` };
  }
}
