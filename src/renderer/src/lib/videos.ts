/** Videos in the library (#1899), as a video field and Assets show and import them. */
import type { AssetRecord, ProjectState } from '@shared/types';
import { formatDuration } from '@shared/audio-files';
import { videoTypeLabel } from '@shared/video-files';
import { documentFileName, documentLabels } from './documents';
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

/** A video's picture, in pixels, and how long it plays in seconds, as the browser reads them from the file. */
export interface VideoSize {
  width: number;
  height: number;
  duration?: number;
}

/**
 * "MP4 video, 0:12, 1920 × 1080, 4.2 MB": what kind of file it is, how long it plays and how big, for a list where the
 * name already says which. The length leads the picture size: two cuts of one video share their size, not their length.
 */
export function videoFacts(a: AssetRecord, size?: VideoSize): string {
  return [
    videoTypeLabel(typeof a.mime === 'string' ? a.mime : '', typeof a.file === 'string' ? a.file : ''),
    formatDuration(size?.duration),
    size ? `${size.width} × ${size.height}` : '',
    typeof a.bytes === 'number' ? formatBytes(a.bytes) : ''
  ]
    .filter(Boolean)
    .join(', ');
}

/** "studio-tour.mp4, MP4 video, 4.2 MB": what the file is, for telling videos apart. */
export const videoDetails = (a: AssetRecord): string => [documentFileName(a), videoFacts(a)].filter(Boolean).join(', ');

/**
 * Names for a list of videos: each video's name, with its file name added when another video has the same name, and
 * its ID when the file names match too.
 */
export const videoLabels = (videos: AssetRecord[]): Map<string, string> => documentLabels(videos, videoName);
