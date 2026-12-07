/** Library recordings (#1945), as Assets lists them and an audio property's editor offers them. */
import type { AssetRecord, ProjectState } from '@shared/types';
import { audioTypeLabel, formatDuration } from '@shared/audio-files';
import { formatBytes } from './storage';

/** A library recording a player can play: one with a file (a record edited by hand may lack one). */
export function isLibraryAudio(a: AssetRecord | undefined | null): a is AssetRecord {
  return a?.kind === 'audio' && typeof a.file === 'string' && !!a.file;
}

export const audioName = (a: AssetRecord) => (typeof a.name === 'string' && a.name.trim()) || 'Untitled recording';

/** The library's recordings, by name. */
export function libraryAudio(state: ProjectState): AssetRecord[] {
  const created = (a: AssetRecord) => (typeof a.createdAt === 'string' ? a.createdAt : '');
  return Object.values(state.assets.assets)
    .filter(isLibraryAudio)
    .sort((a, b) => audioName(a).localeCompare(audioName(b)) || created(a).localeCompare(created(b)));
}

/** "MP3 audio · 3:05 · 2.4 MB": what kind of recording it is, how long it plays and how big it is. */
export function audioFacts(a: AssetRecord): string {
  const length = formatDuration(a.duration) || 'Length unknown';
  return [
    audioTypeLabel(typeof a.mime === 'string' ? a.mime : '', typeof a.file === 'string' ? a.file : ''),
    length,
    typeof a.bytes === 'number' ? formatBytes(a.bytes) : ''
  ]
    .filter(Boolean)
    .join(' · ');
}
