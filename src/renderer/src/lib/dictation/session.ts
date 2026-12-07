/**
 * A dictation from the editor (#4535): the session the main process reserves, the microphone opened for it, and its
 * audio sent there as it comes (capture-worklet.ts makes it mono and 16 kHz). Whatever starts one (Settings › Dictation's
 * Try dictation, and the chat's microphone, #4536) gets the session's words and its end through `onEvent`.
 *
 * Nothing is kept: the audio goes to the engine's process and nowhere else, and is gone once decoded.
 */
import workletUrl from './capture-worklet.ts?worker&url';
import { DICTATION_SAMPLE_RATE, type DictationEvent, type DictationStart, type DictationStartOptions } from '@shared/dictation';
import { api } from '../../store';

export interface DictationHandlers {
  /**
   * The session's events, once it is listening to the microphone: `listening`, words, a slow-decode notice, and its
   * end, always last and exactly once.
   */
  onEvent: (event: DictationEvent) => void;
  /** The microphone's level, about eight times a second (0 to 1, RMS). */
  onLevel?: (level: number) => void;
}

export interface DictationSession {
  readonly id: number;
  /**
   * Stop listening: `finish` (the default) decodes what was said first; `discard` ends at once, saying nothing more,
   * a session already finishing too.
   */
  stop(mode?: 'finish' | 'discard'): Promise<void>;
}

export type DictationStarted =
  | { ok: true; session: DictationSession }
  /** `stopped`: given up through `signal` before it was listening. Nothing of it is heard by `handlers`. */
  | { ok: false; reason: 'model' | 'microphone' | 'engine' | 'stopped'; message: string };

/** Why the microphone could not be opened, in words for the author. */
function microphoneProblem(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Connect one, then try again.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is in use by another app or couldn’t be started.';
  return 'SiteOrigin Builder isn’t allowed to use the microphone. Allow it in your system’s privacy settings, then try again.';
}

const STOPPED = { ok: false, reason: 'stopped', message: 'Dictation was stopped.' } as const;
/** How long a finish waits for the worklet to send what it holds. */
const FLUSH_MS = 250;

type Capture = { samples: Float32Array; level: number; last: boolean };

/**
 * Start dictating with the tier and language in Settings. The session is the caller's once this answers `ok`: its
 * events come only from then, starting with `listening` once the microphone is connected. Every ending (Stop, the
 * engine's, the microphone going away, `signal` while starting) lets go of the microphone and the session in the main
 * process. `signal` gives up a start still under way (the surface that asked has gone). `options` asks for previews
 * of the stretch being spoken (the chat's composer, #4536).
 */
export async function startDictation(
  handlers: DictationHandlers,
  signal?: AbortSignal,
  options?: DictationStartOptions
): Promise<DictationStarted> {
  if (signal?.aborted) return STOPPED;
  let id: number | null = null;
  /** The caller holds the session (start answered `ok`): it hears its `ended`, whatever happens next. */
  let handedOut = false;
  /** Events go straight to the caller: those held have been given to it, in order. */
  let flowing = false;
  let ended = false;
  /** The engine's events before the caller holds the session, given to it once it does. */
  const held: DictationEvent[] = [];
  /** Why the session ended before it was listening: the engine ended it, or the microphone went away. */
  let endedEarly: { reason: 'engine' | 'microphone'; message: string } | null = null;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  let flushed: (() => void) | null = null;

  const teardown = () => {
    signal?.removeEventListener('abort', giveUp);
    off();
    flushed?.();
    flushed = null;
    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.port.close();
    }
    for (const t of stream?.getTracks() ?? []) {
      t.onended = null;
      t.stop();
    }
    void context?.close().catch(() => {});
    node = null;
    stream = null;
    context = null;
  };
  /**
   * The one way a session ends here: everything let go, and a session the caller holds hears its `ended`, last. `event`
   * null is the caller's discard (or giving up), after which nothing more is said; an end with an event (the engine's,
   * or the microphone lost) first gives the caller what the engine said before it.
   */
  const end = (event: Extract<DictationEvent, { type: 'ended' }> | null, tellMain: 'discard' | null) => {
    if (ended) return;
    ended = true;
    teardown();
    if (id !== null && tellMain) void api.dictation.stop(id, tellMain).catch(() => {});
    const before = held.splice(0);
    if (!handedOut || id === null) return;
    if (event && !flowing) for (const e of before) if (e.session === id && e.type !== 'ended') handlers.onEvent(e);
    handlers.onEvent(event ?? { session: id, type: 'ended' });
  };
  const off = api.on('dictation:event', (e) => {
    if (ended || id === null || e.session !== id) {
      if (id === null && !ended) held.push(e);
      return;
    }
    receive(e);
  });
  const receive = (e: DictationEvent) => {
    if (e.type === 'ended') {
      if (!handedOut) endedEarly = { reason: 'engine', message: e.error ?? 'Dictation was stopped.' };
      return end(e, null);
    }
    if (flowing) handlers.onEvent(e);
    else held.push(e);
  };
  const giveUp = () => end(null, 'discard');
  signal?.addEventListener('abort', giveUp, { once: true });

  let started: DictationStart;
  try {
    started = await (options ? api.dictation.start(options) : api.dictation.start());
  } catch (e) {
    teardown();
    return { ok: false, reason: 'engine', message: `Dictation couldn’t start: ${(e as Error)?.message ?? e}` };
  }
  if (!started.ok) {
    teardown();
    return started;
  }
  const session = started.session;
  id = session;
  // Given up on while it started: the session the main process reserved for it goes too.
  if (ended) {
    void api.dictation.stop(session, 'discard').catch(() => {});
    return STOPPED;
  }
  for (const e of held.splice(0)) if (e.session === session) receive(e);

  const notListening = (): DictationStarted => (endedEarly ? { ok: false, ...endedEarly } : STOPPED);
  if (ended) return notListening();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
  } catch (e) {
    if (ended) return notListening();
    end(null, 'discard');
    return { ok: false, reason: 'microphone', message: microphoneProblem(e) };
  }
  // Stopped, or ended by the engine, while the microphone opened: what was opened goes.
  if (ended) {
    for (const t of stream.getTracks()) t.stop();
    stream = null;
    return notListening();
  }
  const lost = (error: string) => () => {
    if (!handedOut) endedEarly ??= { reason: 'microphone', message: error };
    end({ session, type: 'ended', error }, 'discard');
  };
  // From now: a microphone unplugged while the audio is being set up ends the session too, one gone already at once.
  const unplugged = lost('The microphone was disconnected. Connect it again, then try again.');
  for (const t of stream.getTracks()) t.onended = unplugged;
  if (stream.getTracks().some((t) => t.readyState === 'ended')) unplugged();
  if (ended) return notListening();
  try {
    const ctx = (context = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE }));
    await ctx.audioWorklet.addModule(workletUrl);
    if (ended) return notListening();
    const n = (node = new AudioWorkletNode(ctx, 'dictation-capture', { numberOfInputs: 1, numberOfOutputs: 0 }));
    n.port.onmessage = (ev: MessageEvent<Capture>) => {
      const { samples, level, last } = ev.data;
      if (samples.length && !ended) api.dictation.audio(session, samples);
      handlers.onLevel?.(level);
      if (last) flushed?.();
    };
    n.onprocessorerror = lost('The microphone’s audio stopped. Try again.');
    ctx.createMediaStreamSource(stream).connect(n);
  } catch (e) {
    if (ended) return notListening();
    end(null, 'discard');
    return { ok: false, reason: 'engine', message: `The microphone’s audio couldn’t be read: ${(e as Error)?.message ?? e}` };
  }

  let finishing: Promise<void> | null = null;
  const stop = (mode: 'finish' | 'discard' = 'finish'): Promise<void> => {
    if (ended) return Promise.resolve();
    // Discard wins over a finish under way: nothing more is said.
    if (mode === 'discard') {
      end(null, 'discard');
      return Promise.resolve();
    }
    finishing ??= (async () => {
      // The last part of a batch the worklet holds goes before the session is told to finish.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, FLUSH_MS);
        flushed = () => {
          clearTimeout(timer);
          resolve();
        };
        node?.port.postMessage('flush');
      });
      flushed = null;
      if (ended) return;
      // The microphone goes now; the session ends when the engine has decoded the rest (its `ended`).
      for (const t of stream?.getTracks() ?? []) {
        t.onended = null;
        t.stop();
      }
      if (node) node.onprocessorerror = null;
      await api.dictation
        .stop(session, 'finish')
        .catch(() => end({ session, type: 'ended', error: 'Dictation stopped unexpectedly.' }, null));
    })();
    return finishing;
  };
  // Listening: the session is the caller's, and once it has it, it hears what the engine said meanwhile.
  handedOut = true;
  signal?.removeEventListener('abort', giveUp);
  setTimeout(() => {
    if (ended) return;
    flowing = true;
    for (const e of held.splice(0)) {
      // Discarded by the caller from inside one of these: nothing more is said.
      if (ended) break;
      if (e.session === session) handlers.onEvent(e);
    }
  });
  return { ok: true, session: { id: session, stop } };
}
