/**
 * What keeps dictation from writing words nobody said (#4535). Whisper, handed silence or noise, makes text up: "Thank
 * you.", "Thanks for watching!", a caption credit, a word repeated a dozen times, or a line in another language (a
 * decode of three seconds of silence came back as "幻子", of quiet white noise as "2.5mm (3.5mm)"). So nothing reaches
 * it unless three checks agree there was speech:
 *
 * 1. Silero's voice activity detection (VAD_CONFIG) finds a stretch of speech at least SPEECH_MIN_MS long.
 * 2. That stretch has enough loud, steady audio (speechGate): 32 ms frames above an absolute level and clearly above the
 *    room's own noise (the quietest of the last few seconds, NoiseFloor), some of them one after another, leaving out a
 *    key click's sharp spike.
 * 3. What Whisper wrote passes cleanTranscript: no captions, credits, loops, or a stock phrase without the speech to
 *    back it, and no more text than the audio could hold.
 *
 * No electron import, and no sherpa-onnx: the numbers are checked by tests with made-up audio.
 */
import { DICTATION_SAMPLE_RATE } from '@shared/dictation';

/** Samples in one frame: Silero's window, 32 ms at 16 kHz. */
export const FRAME = 512;
export const FRAME_MS = (FRAME / DICTATION_SAMPLE_RATE) * 1000;

/** The shortest stretch the VAD calls speech (a short "yes" or "no"), and the pause that ends one. */
export const SPEECH_MIN_MS = 256;
const SILENCE_MIN_MS = 448;
/** Past this, Silero listens for a shorter pause to end a stretch of speech, which gives text back sooner. */
const SPEECH_MAX_S = 12;
/** A stretch still going after this long is ended where it is (engine.ts): Whisper hears 30 s at most. */
export const SEGMENT_MAX_FRAMES = Math.round((20 * DICTATION_SAMPLE_RATE) / 512);
/**
 * A stretch ended that way is decoded together with the speech that carries straight on from it, up to this long, so a
 * word cut at the split, or a short end, is heard whole. It stays under Whisper's 30 s with room for its tail padding.
 */
export const SEGMENT_MERGE_MAX_SAMPLES = 27 * DICTATION_SAMPLE_RATE;
/** Quiet frames after which nothing can carry straight on from an ended stretch: Silero looks back 2 frames and SPEECH_MIN_MS. */
export const CONTINUATION_FRAMES = 2 + Math.ceil(SPEECH_MIN_MS / ((512 / DICTATION_SAMPLE_RATE) * 1000));

/** Silero's settings: a speech probability over 0.6, held for SPEECH_MIN_MS, ending after SILENCE_MIN_MS of quiet. */
export const VAD_CONFIG = {
  threshold: 0.6,
  minSpeechDuration: SPEECH_MIN_MS / 1000,
  minSilenceDuration: SILENCE_MIN_MS / 1000,
  windowSize: FRAME,
  maxSpeechDuration: SPEECH_MAX_S
};

/** A frame below this level is never speech, however quiet the room. */
const ABSOLUTE_FLOOR_DB = -50;
/** How far above the room's noise a frame of speech must be. */
const ABOVE_NOISE_DB = 8;
/** A frame whose peak is more than this many times its RMS is a click or a knock, not a voice. */
const MAX_CREST = 10;
/** The loud, steady frames a stretch needs to be decoded: SPEECH_MIN_MS of them (8). */
const MIN_QUALIFYING_FRAMES = Math.ceil(SPEECH_MIN_MS / FRAME_MS);
/** And some of them one after another, as a syllable is (128 ms): key clicks, however many, come one frame at a time. */
const MIN_RUN_FRAMES = 4;
/** A stock phrase ("Thank you.") is believed only with this much loud, steady speech under it. */
const STOCK_PHRASE_MIN_MS = 384;
/** More characters than this for each second of audio is text nobody could have said in it. */
const MAX_CHARS_PER_SECOND = 25;
/** A mean token log-probability under this (when the model gives them) is a guess, not a transcript. */
const MIN_MEAN_LOG_PROB = -1;

const dbOf = (rms: number) => (rms > 0 ? 20 * Math.log10(rms) : -120);

/** One frame's level in dBFS, and its crest factor (peak over RMS). */
export function frameLevel(samples: Float32Array, from = 0, to = samples.length): { db: number; crest: number } {
  let sum = 0;
  let peak = 0;
  for (let i = from; i < to; i++) {
    const v = samples[i]!;
    sum += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum / Math.max(1, to - from));
  return { db: dbOf(rms), crest: rms > 0 ? peak / rms : 0 };
}

/**
 * The room's noise: the quietest tenth of the last 4 s of frames, all of them, starting from a quiet room's -55 dBFS.
 * Every frame counts, speech too, because the VAD says a stretch is speech only some way into it: frames held out
 * until then would leave the floor learning the first words of whoever speaks at once. Speech has pauses between its
 * words and syllables, so its quietest tenth stays well under it; a fan that runs throughout is its own quietest tenth,
 * so its hum alone never counts as loud.
 */
export class NoiseFloor {
  private readonly levels: number[] = [];
  constructor(private readonly keep = Math.round(4000 / FRAME_MS)) {}

  add(db: number): void {
    this.levels.push(db);
    if (this.levels.length > this.keep) this.levels.shift();
  }

  get db(): number {
    if (!this.levels.length) return -55;
    const sorted = [...this.levels].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 10)]!;
  }
}

/** How much of a stretch of speech is loud and steady enough to believe, and whether that is enough to decode. */
export function speechGate(samples: Float32Array, floorDb: number): { qualifyingMs: number; pass: boolean } {
  const needed = Math.max(ABSOLUTE_FLOOR_DB, floorDb + ABOVE_NOISE_DB);
  let frames = 0;
  let run = 0;
  let longest = 0;
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    const { db, crest } = frameLevel(samples, at, at + FRAME);
    if (db >= needed && crest <= MAX_CREST) {
      frames++;
      longest = Math.max(longest, ++run);
    } else run = 0;
  }
  return { qualifyingMs: frames * FRAME_MS, pass: frames >= MIN_QUALIFYING_FRAMES && longest >= MIN_RUN_FRAMES };
}

/**
 * What Whisper writes for audio with nobody in it, as a whole utterance: a caption credit or a video's sign-off. Matched
 * on the whole of it only, so "add a subscribe button", "subtitles by default" or "link to Amara.org" is kept.
 */
const CREDITS = [
  /^(?:subtitles?|captions?|transcri\w*|translat\w*|subs) (?:by|from) (?:the )?(?:[\w']+ ){0,3}(?:community|team|org|com)$/,
  /^(?:(?:subtitles?|captions?|transcri\w*|translat\w*|subs) (?:by|from) )?(?:the )?amara org(?: community)?$/,
  /^thanks? (?:you )?(?:so much |very much )?for watching(?: (?:the|this|my|our) video)?$/,
  /^(?:please )?(?:like and )?subscribe(?: to (?:my|our|the) channel)?$/
];
/** Short phrases Whisper also makes up from noise, but a person could say: kept only over real speech. */
const STOCK_PHRASES = new Set(['you', 'thank you', 'thanks', 'thank you so much', 'thank you very much', 'bye', 'bye bye', 'goodbye']);

/**
 * Captions for sounds rather than words: anything in square brackets ([Music], [BLANK_AUDIO]), which Whisper uses for
 * nothing said, music notes, and a parenthesis or a pair of asterisks holding nothing but the words of a sound's caption
 * ((keyboard clicking), (soft music playing), *sighs*). One with any other word in it ("(only on mobile)", "(no music on
 * mobile)") is something said, and kept.
 */
const SOUND_CAPTION_WORDS = new Set(
  [
    'music applause laugh laughs laughing laughter chuckle chuckles chuckling giggle giggles giggling sigh sighs sighing',
    'cough coughs coughing sneeze sneezes sneezing breath breathing breathes gasp gasps gasping groan groans groaning',
    'silence noise static inaudible indistinct unintelligible blank_audio keyboard keys typing click clicks clicking',
    'tap taps tapping beep beeps beeping buzz buzzing hum humming whir whirring footsteps knock knocks knocking ring',
    'ringing rings foreign language speaking speech talking chatter crowd cheering cheers clapping wind blowing fan',
    'mouse door closes closing opens opening phone vibrating vibrates dog barking barks birds chirping rain traffic',
    'soft softly gentle light upbeat dramatic quiet quietly loud loudly faint faintly distant background playing plays',
    'continues continuing in the a and of with sound sounds'
  ]
    .join(' ')
    .split(' ')
);
/** Words that describe a sound but are none: a caption needs a sound too, so "(the)" or "(background)" is never dropped. */
const SOUND_MODIFIERS = new Set(
  'soft softly gentle light upbeat dramatic quiet quietly loud loudly faint faintly distant background playing plays continues continuing in the a and of with sound sounds keyboard keys mouse door phone dog birds rain traffic wind fan crowd language speech'.split(
    ' '
  )
);
const isSoundCaption = (inner: string) => {
  // Digits count as words: "(door 2 opens)" is something said.
  const words = inner.toLowerCase().match(/[\p{L}\p{N}_']+/gu) ?? [];
  return words.length > 0 && words.every((w) => SOUND_CAPTION_WORDS.has(w)) && words.some((w) => !SOUND_MODIFIERS.has(w));
};
const stripSounds = (text: string) =>
  text
    .replace(/\[[^\]]*\]|[♪♫♬]+/gu, ' ')
    .replace(/\(([^()]*)\)|\*([^*]*)\*/gu, (all, paren: string | undefined, star: string | undefined) =>
      isSoundCaption(paren ?? star ?? '') ? ' ' : all
    );

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether `words` repeats one word 4 times running, or a phrase of 2 to 4 words 3 times running: Whisper in a loop. */
export function loops(words: readonly string[]): boolean {
  for (let n = 1; n <= 4; n++) {
    const times = n === 1 ? 4 : 3;
    for (let at = 0; at + n * times <= words.length; at++) {
      let repeated = true;
      for (let k = 1; k < times && repeated; k++)
        for (let j = 0; j < n; j++)
          if (words[at + j] !== words[at + k * n + j]) {
            repeated = false;
            break;
          }
      if (repeated) return true;
    }
  }
  return false;
}

/**
 * What Whisper wrote for one stretch of speech, as dictation keeps it: tidied, or '' when it is not to be believed.
 * `qualifyingMs` is speechGate's, `durationMs` the stretch's whole length, and `logProbs` the tokens' log-probabilities
 * when the model gives them (sherpa-onnx's Whisper gives none).
 */
export function cleanTranscript(text: string, qualifyingMs: number, durationMs: number, logProbs: readonly number[] = []): string {
  const kept = stripSounds(text).replace(/\s+/g, ' ').trim();
  const words = normal(kept);
  if (!words) return '';
  if (CREDITS.some((c) => c.test(words))) return '';
  const list = words.split(' ');
  if (loops(list)) return '';
  if (STOCK_PHRASES.has(words) && qualifyingMs < STOCK_PHRASE_MIN_MS) return '';
  if (kept.length > (Math.max(durationMs, 1000) / 1000) * MAX_CHARS_PER_SECOND) return '';
  const probs = logProbs.filter((p) => Number.isFinite(p));
  if (probs.length && probs.reduce((a, b) => a + b, 0) / probs.length < MIN_MEAN_LOG_PROB) return '';
  return kept;
}
