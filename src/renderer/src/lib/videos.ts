/** Videos in the library (#1899), as a video field and Assets show and import them. */
import type { AssetRecord, ProjectState } from '@shared/types';
import { videoTypeLabel } from '@shared/video-files';
import { documentFileName } from './documents';
import { formatBytes } from './storage';

/** A library video a video field can play: one with a file (a record edited by hand may lack one). */
export function isLibraryVideo(a: AssetRecord | undefined | null): a is AssetRecord {
  return a?.kind === 'video' && typeof a.file === 'string' && !!a.file;
}

export const videoName = (a: AssetRecord) => (typeof a.name === 'string' && a.name.trim()) || 'Untitled video';

/** The library's videos, by name. */
export function libraryVideos(state: ProjectState): AssetRecord[] {
  const created = (a: AssetRecord) => (typeof a.createdAt === 'string' ? a.createdAt : '');
  return Object.values(state.assets.assets)
    .filter(isLibraryVideo)
    .sort((a, b) => videoName(a).localeCompare(videoName(b)) || created(a).localeCompare(created(b)));
}

/** "MP4 video · 4.2 MB": what kind of file it is and how big, for a list where the name already says which. */
export function videoFacts(a: AssetRecord): string {
  return [videoTypeLabel(typeof a.mime === 'string' ? a.mime : '', typeof a.file === 'string' ? a.file : ''), typeof a.bytes === 'number' ? formatBytes(a.bytes) : ''].filter(Boolean).join(' · ');
}

/** "studio-tour.mp4 · MP4 video · 4.2 MB": what the file is, for telling videos apart. */
export const videoDetails = (a: AssetRecord): string => [documentFileName(a), videoFacts(a)].filter(Boolean).join(' · ');

/**
 * Names for a list of videos: each video's name, with its file name added when another video has the same name, and
 * its ID when the file names match too.
 */
export function videoLabels(videos: AssetRecord[]): Map<string, string> {
  const count = (key: (a: AssetRecord) => string) => {
    const m = new Map<string, number>();
    for (const a of videos) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
    return m;
  };
  const byName = count((a) => videoName(a).toLowerCase());
  const byFile = count((a) => `${videoName(a).toLowerCase()}\n${documentFileName(a).toLowerCase()}`);
  const out = new Map<string, string>();
  for (const a of videos) {
    const name = videoName(a);
    if ((byName.get(name.toLowerCase()) ?? 0) < 2) out.set(a.id, name);
    else if ((byFile.get(`${name.toLowerCase()}\n${documentFileName(a).toLowerCase()}`) ?? 0) < 2) out.set(a.id, `${name} (${documentFileName(a)})`);
    else out.set(a.id, `${name} (${documentFileName(a)}, ${a.id})`);
  }
  return out;
}
