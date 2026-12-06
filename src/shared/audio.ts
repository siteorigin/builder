/**
 * An audio property's value (#1945): a library recording, by its ID, or the address of a recording on the web, and
 * what a code component receives for it. Video values have the same shape, so a value is told apart by the property
 * that holds it, never by its keys alone.
 */
import type { AssetRecord, AudioValue, PropSchema } from './types';
import { audioFormat } from './audio-files';

/** A recording field's default (and an entry's value for none): no recording, as an empty address. */
export const EMPTY_AUDIO: Readonly<{ url: '' }> = Object.freeze({ url: '' });

/** The longest address an audio property keeps. */
export const MAX_AUDIO_URL = 2048;

/** What a code component receives for an audio property: the address its player plays, and a library file's download name. */
export interface ResolvedAudio {
  src: string;
  /** The name a visitor's download is saved under: only a library recording has one. */
  download?: string;
}

/** Whether a value has an audio value's shape: exactly one of `{ assetId }` or `{ url }`. */
export function isAudioValue(v: unknown): v is AudioValue {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== 1) return false;
  const o = v as Record<string, unknown>;
  return keys[0] === 'assetId' ? typeof o.assetId === 'string' : keys[0] === 'url' && typeof o.url === 'string';
}

/**
 * The audio values a property's value holds, by the schema that holds them: the value itself for an audio property,
 * and each item's or field's for a list's or an object's audio fields. Added to `out` by reference, so a walk over
 * the same value can tell a recording from a picture that names the same kind of ID.
 */
export function audioValuesIn(schema: PropSchema | undefined, v: unknown, out: Set<unknown> = new Set()): Set<unknown> {
  if (!schema || !v || typeof v !== 'object') return out;
  if (schema.type === 'audio') out.add(v);
  else if (schema.type === 'list' && Array.isArray(v)) {
    // A hand-edited schema may lack its fields: it holds no recording.
    const fields = Object.entries(schema.fields ?? {}).filter(([, f]) => f?.type === 'audio');
    if (fields.length)
      for (const item of v)
        if (item && typeof item === 'object') for (const [k, f] of fields) audioValuesIn(f, (item as Record<string, unknown>)[k], out);
  } else if (schema.type === 'object' && !Array.isArray(v))
    for (const [k, f] of Object.entries(schema.fields ?? {}))
      if (f?.type === 'audio') audioValuesIn(f, (v as Record<string, unknown>)[k], out);
  return out;
}

/** Whether a component is the release's Audio player section or its compact audio block. */
export const isAudioContract = (componentId: string | undefined): boolean => componentId === 'media.audio' || componentId === 'block.audio';

/** The library recording a value names, or undefined. */
export const audioAssetId = (v: unknown): string | undefined => (isAudioValue(v) && 'assetId' in v ? v.assetId : undefined);

/** A library recording's file in the site, root-relative ("/assets/interview-1a2b3c4d.m4a"), or null when it is not one. */
export function audioAssetPath(a: Pick<AssetRecord, 'kind' | 'file'> | undefined): string | null {
  if (a?.kind !== 'audio' || typeof a.file !== 'string' || !a.file.startsWith('static/assets/') || !audioFormat(a.file)) return null;
  return '/' + a.file.slice('static/'.length);
}

/**
 * Why an address can't play in a page's audio player, in words, or null when it can: an https:// address (a query
 * string is fine, as a file host's often has one). Its format is the host's to say; one the browser can't play shows a
 * player that does nothing, as any broken address does.
 */
export function audioUrlProblem(url: string): string | null {
  const u = url.trim();
  if (!u) return null;
  if (!/^https:\/\//i.test(u)) return 'Use an https:// address of a recording, or choose one from Assets.';
  try {
    new URL(u);
  } catch {
    return 'That is not a web address. Paste the whole address of the recording.';
  }
  return null;
}
