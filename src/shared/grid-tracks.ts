/**
 * A grid's track sizes as the Style panel's track editor shows them (#4598): a list of tracks, each one size or a
 * minmax(min, max) pair, optionally repeated as many times as fit. Reading a value never changes it: one the editor
 * cannot show as tracks (auto-fill, a repeat that is not the whole value) is null, and stays text.
 */
import {
  AUTO_FIT_PRESETS,
  MAX_GRID_TRACKS,
  callArgs,
  isPositiveLength,
  parseAutoTracks,
  parseGridTemplate,
  splitTop,
  trackBreadth
} from './styles';

export type GridTrack = { kind: 'size'; size: string } | { kind: 'minmax'; min: string; max: string };

export interface TrackList {
  tracks: GridTrack[];
  /** The one track repeated as many times as fit: repeat(auto-fit, track). */
  autoFit: boolean;
}

/**
 * Which track property a list is for: Column sizes (which alone repeat as many as fit), Row sizes, or the sizes of
 * the rows or columns a grid makes past those (Row heights, Extra column widths), which take no repeat().
 */
export type TrackListKind = 'columns' | 'rows' | 'auto';

/** The kind of list a track property holds. */
export function trackListKind(propId: string): TrackListKind {
  return propId === 'gridTemplate' ? 'columns' : propId === 'gridTemplateRows' ? 'rows' : 'auto';
}

/** Why a value cannot be saved as this kind of list, or null when it can. */
export function trackListError(text: string, kind: TrackListKind): string | null {
  if (kind === 'auto')
    return parseAutoTracks(text)
      ? null
      : `"${text.slice(0, 60)}" is not a list of up to ${MAX_GRID_TRACKS} sizes: each one a length, an fr share, auto, min-content, max-content or minmax(min, max).`;
  const parsed = parseGridTemplate(text, kind);
  return typeof parsed === 'string' ? parsed : null;
}

export { MAX_GRID_TRACKS };

const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n';

/** One track as written, or null when it is not a size or minmax() pair a track takes. */
export function readTrack(raw: string): GridTrack | null {
  const text = raw.trim();
  if (trackBreadth(text)) return { kind: 'size', size: text };
  const args = callArgs(text, 'minmax');
  if (args?.length !== 2) return null;
  const least = trackBreadth(args[0]);
  if (!least || least.kind === 'fr' || !trackBreadth(args[1])) return null;
  return { kind: 'minmax', min: args[0], max: args[1] };
}

export const trackText = (t: GridTrack): string => (t.kind === 'size' ? t.size.trim() : `minmax(${t.min.trim()}, ${t.max.trim()})`);

/** A track list written out as the style stores it. */
export function writeTrackList(list: TrackList): string {
  const tracks = list.tracks.map(trackText).join(' ');
  return list.autoFit ? `repeat(auto-fit, ${tracks})` : tracks;
}

/**
 * A stored value as tracks, or null for one the editor cannot show as tracks: it stays the text it is. A column
 * preset reads as the tracks it writes; a repeat(count, …) as each track it makes, written out in full only once one
 * of them changes.
 */
export function readTrackList(value: string, kind: TrackListKind): TrackList | null {
  const text = value.trim();
  if (!text) return null;
  if (kind === 'columns' && Object.hasOwn(AUTO_FIT_PRESETS, text)) {
    const inner = callArgs(AUTO_FIT_PRESETS[text], 'repeat')![1];
    const args = callArgs(inner, 'minmax')!;
    // The preset's minimum is capped at the grid's width, which the stylesheet does for any as-many-as-fit minimum.
    const min = callArgs(args[0], 'min')?.[1] ?? args[0];
    return { tracks: [{ kind: 'minmax', min, max: args[1] }], autoFit: true };
  }
  // Every value read must be one the stylesheet writes, so nothing the editor shows differs from the page.
  if (trackListError(text, kind)) return null;
  // No sizes of its own, over sizes set elsewhere.
  if (kind !== 'auto' && text.toLowerCase() === 'none') return { tracks: [], autoFit: false };
  const whole = callArgs(text, 'repeat');
  if (whole && /^auto-(fit|fill)$/i.test(whole[0])) {
    // Auto-fill keeps empty columns, which Auto-fit would not: it stays text.
    if (whole[0].toLowerCase() !== 'auto-fit' || whole.length !== 2) return null;
    const track = readTrack(whole[1]);
    const list = track ? { tracks: [track], autoFit: true } : null;
    // Written back with the editor's spacing, it must still be a value the stylesheet takes.
    return list && !trackListError(writeTrackList(list), kind) ? list : null;
  }
  const tracks: GridTrack[] = [];
  for (const part of splitTop(text, isSpace)) {
    const rep = kind === 'auto' ? null : callArgs(part, 'repeat');
    if (rep) {
      if (rep.length !== 2 || !/^\d+$/.test(rep[0])) return null;
      const inner = splitTop(rep[1], isSpace).map(readTrack);
      if (inner.some((t) => !t)) return null;
      for (let i = 0; i < Number(rep[0]); i++) tracks.push(...(inner as GridTrack[]));
    } else {
      const track = readTrack(part);
      if (!track) return null;
      tracks.push(track);
    }
  }
  if (!tracks.length || tracks.length > MAX_GRID_TRACKS) return null;
  const list = { tracks, autoFit: false };
  // A repeat written out in full can be too long to save: then it stays the text it is, never a list no edit can save.
  return trackListError(writeTrackList(list), kind) ? null : list;
}

/** Whether a track can be repeated as many times as fit: its size, or its minimum, is a length above zero. */
export function fitsAutoFit(track: GridTrack): boolean {
  return isPositiveLength(track.kind === 'size' ? track.size : track.min);
}

/**
 * Why Auto-fit cannot be turned on for a list, or null when it can (or already is on). It repeats one track, whose
 * narrowest is a length above zero, so the grid knows when another fits.
 */
export function autoFitBlocker(list: TrackList | null): string | null {
  if (!list) return 'Auto-fit works on tracks set here with this editor. This value is custom text: edit it as text instead.';
  if (list.autoFit) return null;
  if (list.tracks.length !== 1) return 'Auto-fit repeats one track as many times as fit. Remove the other tracks first.';
  if (!fitsAutoFit(list.tracks[0]))
    return 'Auto-fit needs the track’s size, or its Min, to be a length above 0, such as 16rem, so the grid knows when another fits.';
  return null;
}

/**
 * A track switched between one size (Default) and a minmax() pair. A size becomes its own maximum with a minimum of
 * 0px, so the track can shrink past its content; under Auto-fit it is the minimum instead, with 1fr to share what is
 * left, since a repeated track needs a length to fit by. Back to one size, the maximum is kept, or under Auto-fit the
 * minimum. Auto-fit stays around the track: it is never written inside minmax().
 */
export function switchTrackMode(track: GridTrack, to: GridTrack['kind'], autoFit: boolean): GridTrack {
  if (track.kind === to) return track;
  if (track.kind === 'size') {
    const size = track.size.trim();
    // An fr share is never a minimum: under Auto-fit a track only ever has a length here (fitsAutoFit).
    return autoFit ? { kind: 'minmax', min: size, max: '1fr' } : { kind: 'minmax', min: '0px', max: size };
  }
  return { kind: 'size', size: autoFit ? track.min.trim() : track.max.trim() };
}

const STEP_RE = /^\+?((?:\d+(?:\.\d+)?|\.\d+))([a-z%]*)$/i;
/** Units stepped a tenth at a time: a whole rem, em or fr share is a big jump. */
const FINE_UNITS = new Set(['fr', 'rem', 'em']);

/**
 * A size one step up or down, in its own unit: 1 at a time (a tenth for fr, rem and em), ten times that with Shift.
 * Null for a size that is not a number with a unit a track takes (a keyword, math). A bare 0 steps in px. Lengths stop
 * at 0, and fr shares at their smallest step, since a share of nothing is no track.
 */
export function stepTrackSize(raw: string, direction: 1 | -1, big = false): string | null {
  const m = STEP_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || (n === 0 ? 'px' : '');
  if (!unit || !trackBreadth(`1${unit}`)) return null;
  const step = (FINE_UNITS.has(unit.toLowerCase()) ? 0.1 : 1) * (big ? 10 : 1);
  const floor = unit.toLowerCase() === 'fr' ? 0.1 : 0;
  const stepped = Math.round((n + direction * step) * 1000) / 1000;
  // A step down never raises a size already under the floor (.05fr stays .05fr).
  const next = stepped >= floor ? stepped : Math.min(n, floor);
  return `${next}${unit}`;
}
