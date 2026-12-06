/**
 * Audio files (#1945): recordings an author imports into Assets for the site to play in a native audio player (a
 * podcast episode, a song preview, a pronunciation sample). Only the formats current browsers play are taken, and a
 * file is stored byte for byte, never converted.
 */
export interface AudioFormat {
  mime: 'audio/mpeg' | 'audio/mp4' | 'audio/ogg' | 'audio/wav';
  /** The kind of recording in a few words, for people: "MP3 audio". */
  label: string;
}

export const AUDIO_FORMATS: Readonly<Record<string, AudioFormat>> = {
  mp3: { mime: 'audio/mpeg', label: 'MP3 audio' },
  m4a: { mime: 'audio/mp4', label: 'M4A audio' },
  ogg: { mime: 'audio/ogg', label: 'Ogg audio' },
  // An Ogg Opus recording under the name Audacity, FFmpeg and messaging apps give it (#2198): the same container as
  // .ogg, served as audio/ogg, which every current browser plays.
  opus: { mime: 'audio/ogg', label: 'Opus audio' },
  wav: { mime: 'audio/wav', label: 'WAV audio' }
};

/** File extensions the importer accepts as audio (for file pickers and file names). */
export const AUDIO_EXTENSIONS = Object.keys(AUDIO_FORMATS);

/** The format a file name's extension says it is, or null when it is not audio the site plays. */
export function audioFormat(fileName: string): (AudioFormat & { ext: string }) | null {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  const ext = m?.[1].toLowerCase();
  return ext && Object.hasOwn(AUDIO_FORMATS, ext) ? { ext, ...AUDIO_FORMATS[ext] } : null;
}

/** Whether a MIME type is one of the audio formats. */
export const isAudioMime = (mime: unknown): mime is AudioFormat['mime'] =>
  typeof mime === 'string' && AUDIO_EXTENSIONS.some((ext) => AUDIO_FORMATS[ext].mime === mime);

/**
 * "MP3 audio", "WAV audio": what an audio file is, from its file name when that agrees with its MIME type (an .opus
 * and an .ogg file share one), else from its MIME type, else from its file name.
 */
export function audioTypeLabel(mime: string, fileName = ''): string {
  const named = audioFormat(fileName);
  if (named && named.mime === mime) return named.label;
  for (const f of Object.values(AUDIO_FORMATS)) if (f.mime === mime) return f.label;
  return named?.label ?? 'Audio';
}

/** A recording's length as a player shows it: "0:42", "3:05", "1:02:09". Empty when it is not known. */
export function formatDuration(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
