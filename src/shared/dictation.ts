/**
 * On-device dictation (#4535): speech to text with Whisper and Silero voice activity detection, run by sherpa-onnx in a
 * utility process of the app's own (main/dictation/), so audio never leaves the computer. The models are downloaded once
 * into the app's data folder from the addresses below, each pinned to one revision and checked against its size and
 * SHA-256 before it is used.
 *
 * Every quality tier is a folder of its own holding all four files it needs (the voice detector's small model too), so
 * downloading, using and removing one never touches another.
 */

export type DictationTier = 'fast' | 'balanced' | 'best';

/** The tiers, fastest first. */
export const DICTATION_TIERS: readonly DictationTier[] = ['fast', 'balanced', 'best'];

export const isDictationTier = (v: unknown): v is DictationTier =>
  typeof v === 'string' && (DICTATION_TIERS as readonly string[]).includes(v);

/** One file a tier needs: where it is fetched from, and the exact size and SHA-256 it must have. */
export interface DictationFile {
  role: 'encoder' | 'decoder' | 'tokens' | 'vad';
  /** Its name in the tier's folder. */
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface DictationTierInfo {
  tier: DictationTier;
  label: string;
  /** The Whisper model it runs. */
  model: string;
  hint: string;
  files: readonly DictationFile[];
}

const HF = 'https://huggingface.co';
const whisper = (size: string, revision: string, files: Record<'encoder' | 'decoder' | 'tokens', [number, string]>) =>
  (['encoder', 'decoder', 'tokens'] as const).map((role): DictationFile => {
    const name = role === 'tokens' ? `${size}-tokens.txt` : `${size}-${role}.int8.onnx`;
    const [bytes, sha256] = files[role];
    return { role, name, url: `${HF}/csukuangfj/sherpa-onnx-whisper-${size}/resolve/${revision}/${name}`, bytes, sha256 };
  });

/** Silero VAD (v5), which decides what is speech before Whisper hears any of it. */
const VAD: DictationFile = {
  role: 'vad',
  name: 'silero_vad_v5.onnx',
  url: `${HF}/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad_v5.onnx`,
  bytes: 2_313_101,
  sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396'
};

const TOKENS: [number, string] = [816_730, 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'];

export const DICTATION_TIER_INFO: Readonly<Record<DictationTier, DictationTierInfo>> = {
  fast: {
    tier: 'fast',
    label: 'Fast',
    model: 'Whisper tiny',
    hint: 'Quickest on any computer. Best for short, clear requests.',
    files: [
      ...whisper('tiny', '65176e2deb88badc814a94058666cadccc29b61c', {
        encoder: [12_937_772, 'd24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434'],
        decoder: [89_855_401, 'd2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925'],
        tokens: TOKENS
      }),
      VAD
    ]
  },
  balanced: {
    tier: 'balanced',
    label: 'Balanced',
    model: 'Whisper base',
    hint: 'More accurate, and still quick on most computers.',
    files: [
      ...whisper('base', 'bb53ee204431c90d314c1cc08d28d23e5b7927cc', {
        encoder: [29_120_534, '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'],
        decoder: [130_672_026, '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d'],
        tokens: TOKENS
      }),
      VAD
    ]
  },
  best: {
    tier: 'best',
    label: 'Best',
    model: 'Whisper small',
    hint: 'The most accurate, especially for names and other languages. Needs a fast computer.',
    files: [
      ...whisper('small', '8f3c18b358db4d1f2fc1eae49d75cd20989e4309', {
        encoder: [112_442_483, '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9'],
        decoder: [262_226_114, 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee'],
        tokens: TOKENS
      }),
      VAD
    ]
  }
};

/** Everything a tier downloads, in bytes. */
export const tierBytes = (tier: DictationTier): number => DICTATION_TIER_INFO[tier].files.reduce((n, f) => n + f.bytes, 0);

/** Where one tier's model is on this computer. */
export type DictationModelStatus =
  | { state: 'none' }
  | { state: 'downloading'; received: number; total: number }
  /** A download stopped part way (cancelled, interrupted or failed): Resume carries on from `received`. */
  | { state: 'paused'; received: number; total: number }
  | { state: 'ready' };

/**
 * The system's answer about this app using the microphone. `unknown` where the system keeps no such answer for apps
 * (Linux), or cannot be asked.
 */
export type MicrophoneAccess = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';

export interface DictationStatus {
  /** The folder the models are kept in. */
  folder: string;
  models: Record<DictationTier, DictationModelStatus>;
  /** Why a tier's last download failed, until it is tried again or removed: a window that opens later still says so. */
  failed: Partial<Record<DictationTier, string>>;
  microphone: MicrophoneAccess;
}

/** A tier's model changed (`dictation:models`): its status now, and with `failed`, why its download stopped. */
export interface DictationModelChange {
  tier: DictationTier;
  status: DictationModelStatus;
  failed?: string;
}

/**
 * A dictation's start (BuilderApi.dictation.start): its session, whose events come as `dictation:event`, or why it
 * cannot start: the model is not downloaded, the microphone is not allowed, or the engine could not run.
 */
/** A start's answer: its session, or why not (`stopped`: a newer start came, or the editor that asked has gone). */
export type DictationStart =
  { ok: true; session: number } | { ok: false; reason: 'model' | 'microphone' | 'engine' | 'stopped'; message: string };

/** How a dictation starts (BuilderApi.dictation.start). */
export interface DictationStartOptions {
  /** Say what the stretch being spoken says so far, as `partial` events (the chat's composer, #4536). */
  previews?: boolean;
  /**
   * The tier to dictate with, in place of the one in Settings: the one the editor saw ready (or downloaded for this
   * dictation), so a tier chosen in Settings meanwhile is not used without being checked.
   */
  tier?: DictationTier;
}

/**
 * A word or name dictation writes as it is spelled here (#4537): a brand, a component's name, a page's title. Heard
 * with its spaces, hyphens or capitals different ("site origin" for "SiteOrigin"), or as one of `heardAs` (what Whisper
 * has been heard to write for it), it is written as `word`.
 */
export interface DictationTerm {
  word: string;
  heardAs: string[];
}

/** Text dictation writes when its trigger is spoken (#4537), on its own or after "insert" or "paste". */
export interface DictationSnippet {
  trigger: string;
  text: string;
}

/** The dictation settings: the tier used, the language spoken ('' detects it), and the author's words and snippets. */
export interface DictationSettings {
  tier: DictationTier;
  language: string;
  vocabulary: DictationTerm[];
  snippets: DictationSnippet[];
}

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = { tier: 'balanced', language: '', vocabulary: [], snippets: [] };

/** The most words, and snippets, kept; and the longest a word, a trigger or a snippet's text may be. */
export const DICTATION_TERMS_MAX = 500;
export const DICTATION_HEARD_AS_MAX = 20;
export const DICTATION_SNIPPETS_MAX = 200;
export const DICTATION_PHRASE_MAX = 80;
export const DICTATION_SNIPPET_TEXT_MAX = 4000;

/** A word or phrase as dictation compares it: lower case, letters (with their marks) and digits only, single spaces. */
export const spokenKey = (text: string): string =>
  text
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/**
 * A vocabulary word as told apart from another: lower case, without its spaces, hyphens and dots (but a dot between
 * digits), its other symbols and apostrophes kept ("C#" and "C++" are two words, "She'll" is not "Shell", and "v1.2"
 * is not "v12"; "Site Origin" and "siteorigin" are one, and so are "Next.js" and "next js", "A.I." and "AI").
 */
export const dictationWordKey = (word: string): string =>
  word
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/[\s\-–]+|(?<!\p{N})\.|\.(?!\p{N})/gu, '');

/**
 * A word as dictation finds one in what Whisper writes: letters (with their marks) and digits, joined by an apostrophe,
 * hyphen, dot, @, underscore or plus, and the symbols a name can end with ("C++", "C#"), which keep it whole.
 */
export const DICTATION_WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-.@_+][\p{L}\p{M}\p{N}]+)*[#+]*/gu;
/** What may come between the words of one run: spaces and hyphens, never a pause's punctuation or a line break. */
export const DICTATION_JOIN = /^[ \t\-–]*$/u;
/**
 * Text of only letters, digits, spaces, hyphens, apostrophes and dots: a word written so is found with other capitals
 * and spacing, and only words heard so are put right (never "C++", an address, or part of one).
 */
export const DICTATION_PLAIN = /^[\p{L}\p{M}\p{N}\s\-–'’.]+$/u;

const wordsIn = (text: string) => [...text.normalize('NFC').matchAll(DICTATION_WORD)];

/** `text` as dictation would find it said: from its first word to its last, without the punctuation around them. */
export function saidForm(text: string): string {
  const words = wordsIn(text);
  if (!words.length) return '';
  const last = words[words.length - 1]!;
  return text.normalize('NFC').slice(words[0]!.index!, last.index! + last[0].length);
}

/**
 * The most words dictation may hear `text` in: its words as written, or as said one by one ("Next.js" can be heard as
 * "next js", and "c-sharp" as "C sharp").
 */
export const saidWordCount = (text: string): number => Math.max(wordsIn(text).length, spokenKey(text).split(' ').length);

/** Quotes, brackets and a pause's punctuation: what may be written around words dictation finds, and is not part of them. */
const AROUND = /^[\s"'“”‘’«»()[\]{}.,!?;:…。！？]*$/u;

/**
 * Whether dictation can find `text` as written: words said together (nothing but spaces and hyphens between them),
 * with nothing around them but quotes, brackets or a pause's punctuation ("@jason" is never found: the "@" is not
 * part of a word dictation hears).
 */
export function saidTogether(text: string): boolean {
  const s = text.normalize('NFC');
  const words = wordsIn(s);
  if (!words.length) return false;
  const last = words[words.length - 1]!;
  if (!AROUND.test(s.slice(0, words[0]!.index!)) || !AROUND.test(s.slice(last.index! + last[0].length))) return false;
  return words.every((w, i) => !i || DICTATION_JOIN.test(s.slice(words[i - 1]!.index! + words[i - 1]![0].length, w.index!)));
}

/**
 * Whether dictation finds `heard` as `word` without being told: plain words, the same but for capitals, spaces, hyphens
 * and dots, none of them a single letter ("site origin" is found as "Site Origin"; "A I" is found as "A.I." only as a
 * mishearing of it, and "c++" as "C++" too).
 */
export function foundAsWord(heard: string, word: string): boolean {
  // The word as written whole, as dictation keeps it to find ("Yahoo!" and "Dunkin'" are found only by mishearings).
  const h = saidForm(heard);
  if (!DICTATION_PLAIN.test(h) || !DICTATION_PLAIN.test(word) || dictationWordKey(h) !== dictationWordKey(word)) return false;
  const said = spokenKey(h).split(' ');
  return said.length === 1 || said.every((x) => x.length > 1);
}

/**
 * A mishearing as dictation looks it up: by the words of it said, or, with symbols in them ("next_jes"), only as
 * written, whatever its capitals and spacing. Two mishearings with one key are one.
 */
export function heardKey(text: string): string {
  const said = saidForm(text);
  if (DICTATION_PLAIN.test(said)) return spokenKey(said);
  return said ? `\u0000${said.toLocaleLowerCase().replace(/\s+/g, ' ')}` : '';
}

/** One line of text, its spaces made single and trimmed, or null when it is blank, too long or says no word. */
const phrase = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= DICTATION_PHRASE_MAX && spokenKey(s) ? s : null;
};

/**
 * The vocabulary as kept: each word once (the first, whatever its capitals), its mishearings each once and never the
 * word itself, which is always heard; anything malformed left out. Null when `v` is no list at all.
 */
export function dictationTerms(v: unknown): DictationTerm[] | null {
  if (!Array.isArray(v)) return null;
  const out: DictationTerm[] = [];
  const at = new Map<string, DictationTerm>();
  for (const item of v) {
    if (!item || typeof item !== 'object') continue;
    const word = phrase((item as { word?: unknown }).word);
    if (!word) continue;
    const key = dictationWordKey(word);
    let term = at.get(key);
    if (!term) {
      if (out.length >= DICTATION_TERMS_MAX) continue;
      term = { word, heardAs: [] };
      at.set(key, term);
      out.push(term);
    }
    const heard = (item as { heardAs?: unknown }).heardAs;
    for (const h of Array.isArray(heard) ? heard : []) {
      const said = phrase(h);
      if (!said || term.heardAs.length >= DICTATION_HEARD_AS_MAX) continue;
      const k = heardKey(said);
      if (foundAsWord(said, word) || term.heardAs.some((x) => heardKey(x) === k)) continue;
      term.heardAs.push(said);
    }
  }
  return out;
}

/** The snippets as kept: each trigger once (the first), with text that is not blank; anything malformed left out. */
export function dictationSnippets(v: unknown): DictationSnippet[] | null {
  if (!Array.isArray(v)) return null;
  const out: DictationSnippet[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (!item || typeof item !== 'object' || out.length >= DICTATION_SNIPPETS_MAX) continue;
    const trigger = phrase((item as { trigger?: unknown }).trigger);
    const text = (item as { text?: unknown }).text;
    if (!trigger || typeof text !== 'string' || !text.trim() || text.length > DICTATION_SNIPPET_TEXT_MAX) continue;
    // Only a trigger dictation can find, once, as it finds it.
    const key = heardKey(trigger);
    if (!saidTogether(trigger) || seen.has(key)) continue;
    seen.add(key);
    out.push({ trigger, text });
  }
  return out;
}

/**
 * The languages Whisper's multilingual models know, by the codes they take, with their English names. '' (Auto-detect)
 * is not among them.
 */
export const DICTATION_LANGUAGES: Readonly<Record<string, string>> = {
  af: 'Afrikaans',
  am: 'Amharic',
  ar: 'Arabic',
  as: 'Assamese',
  az: 'Azerbaijani',
  ba: 'Bashkir',
  be: 'Belarusian',
  bg: 'Bulgarian',
  bn: 'Bengali',
  bo: 'Tibetan',
  br: 'Breton',
  bs: 'Bosnian',
  ca: 'Catalan',
  cs: 'Czech',
  cy: 'Welsh',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  en: 'English',
  es: 'Spanish',
  et: 'Estonian',
  eu: 'Basque',
  fa: 'Persian',
  fi: 'Finnish',
  fo: 'Faroese',
  fr: 'French',
  gl: 'Galician',
  gu: 'Gujarati',
  ha: 'Hausa',
  haw: 'Hawaiian',
  he: 'Hebrew',
  hi: 'Hindi',
  hr: 'Croatian',
  ht: 'Haitian Creole',
  hu: 'Hungarian',
  hy: 'Armenian',
  id: 'Indonesian',
  is: 'Icelandic',
  it: 'Italian',
  ja: 'Japanese',
  jw: 'Javanese',
  ka: 'Georgian',
  kk: 'Kazakh',
  km: 'Khmer',
  kn: 'Kannada',
  ko: 'Korean',
  la: 'Latin',
  lb: 'Luxembourgish',
  ln: 'Lingala',
  lo: 'Lao',
  lt: 'Lithuanian',
  lv: 'Latvian',
  mg: 'Malagasy',
  mi: 'Māori',
  mk: 'Macedonian',
  ml: 'Malayalam',
  mn: 'Mongolian',
  mr: 'Marathi',
  ms: 'Malay',
  mt: 'Maltese',
  my: 'Burmese',
  ne: 'Nepali',
  nl: 'Dutch',
  nn: 'Norwegian Nynorsk',
  no: 'Norwegian',
  oc: 'Occitan',
  pa: 'Punjabi',
  pl: 'Polish',
  ps: 'Pashto',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  sa: 'Sanskrit',
  sd: 'Sindhi',
  si: 'Sinhala',
  sk: 'Slovak',
  sl: 'Slovenian',
  sn: 'Shona',
  so: 'Somali',
  sq: 'Albanian',
  sr: 'Serbian',
  su: 'Sundanese',
  sv: 'Swedish',
  sw: 'Swahili',
  ta: 'Tamil',
  te: 'Telugu',
  tg: 'Tajik',
  th: 'Thai',
  tk: 'Turkmen',
  tl: 'Tagalog',
  tr: 'Turkish',
  tt: 'Tatar',
  uk: 'Ukrainian',
  ur: 'Urdu',
  uz: 'Uzbek',
  vi: 'Vietnamese',
  yi: 'Yiddish',
  yo: 'Yoruba',
  zh: 'Chinese'
};

/** Whether `v` is a language dictation can be set to: '' (Auto-detect) or one of DICTATION_LANGUAGES. */
export const isDictationLanguage = (v: unknown): v is string =>
  v === '' || (typeof v === 'string' && Object.hasOwn(DICTATION_LANGUAGES, v));

/** The audio dictation takes: mono, at this many samples a second. */
export const DICTATION_SAMPLE_RATE = 16_000;

/** A dictation's decode slower than this many times real time offers the Fast tier instead. */
export const SLOW_REAL_TIME_FACTOR = 1.5;

/** The engine is unloaded (its process ended, its model memory given back) after this long with nothing to do. */
export const DICTATION_IDLE_MS = 2 * 60_000;

/** What a dictation session hears back, as `dictation:event`. */
export type DictationEvent =
  /** The model is loaded and the session is listening. */
  | { session: number; type: 'listening' }
  /**
   * What the stretch of speech still being spoken says so far (#4536), for the editor to show as a draft until its
   * `text` comes: each replaces the one before, and '' takes it away (the stretch said nothing to be believed). Only for
   * a session started with `previews`.
   */
  | { session: number; type: 'partial'; text: string }
  /** Words heard in one stretch of speech. */
  | { session: number; type: 'text'; text: string }
  /** The session's first decode ran slower than SLOW_REAL_TIME_FACTOR times real time on a tier other than Fast. */
  | { session: number; type: 'slow'; tier: DictationTier; realTimeFactor: number }
  /** The session ended (stopped, or failed with `error`): no more events follow. */
  | { session: number; type: 'ended'; error?: string };
