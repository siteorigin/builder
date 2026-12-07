/**
 * A dictation session's shape as the editor holds it (session.ts starts one), kept apart from the DOM and the store so
 * what drives one (the composer's controller, #4536) can be tested in Node.
 */
import type { DictationEvent } from '@shared/dictation';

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
