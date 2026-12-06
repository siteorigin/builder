/**
 * Video files (#1899): clips an author imports into Assets, or links to on their own host, for the site to play
 * itself in a native player. Only MP4 and WebM are taken, the two containers every current browser plays; a file
 * is stored byte for byte, never converted.
 */
import { bytesText } from './performance';

export interface VideoFormat {
  mime: 'video/mp4' | 'video/webm';
  /** The kind of video in a few words, for people: "MP4 video". */
  label: string;
}

export const VIDEO_FORMATS: Readonly<Record<string, VideoFormat>> = {
  mp4: { mime: 'video/mp4', label: 'MP4 video' },
  webm: { mime: 'video/webm', label: 'WebM video' }
};

/** File extensions the importer accepts as videos (for file pickers and file names). */
export const VIDEO_EXTENSIONS = Object.keys(VIDEO_FORMATS);

/** The format a file name's (or an address's path's) extension says it is, or null when it is not a video the site plays. */
export function videoFormat(fileName: string): (VideoFormat & { ext: string }) | null {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  const ext = m?.[1].toLowerCase();
  return ext && Object.hasOwn(VIDEO_FORMATS, ext) ? { ext, ...VIDEO_FORMATS[ext] } : null;
}

/** Whether a MIME type is one of the video formats. */
export const isVideoMime = (mime: unknown): mime is VideoFormat['mime'] =>
  typeof mime === 'string' && VIDEO_EXTENSIONS.some((ext) => VIDEO_FORMATS[ext].mime === mime);

/** "MP4 video", "WebM video": what a video file is, from its MIME type, else from its file name. */
export function videoTypeLabel(mime: string, fileName = ''): string {
  for (const f of Object.values(VIDEO_FORMATS)) if (f.mime === mime) return f.label;
  return videoFormat(fileName)?.label ?? 'Video';
}

/** A library video larger than this is worth exporting smaller: it costs every visitor who plays it. */
export const VIDEO_LARGE_BYTES = 10_000_000;

/** What Project health and the export say of a library video over VIDEO_LARGE_BYTES. */
export const largeVideoMessage = (a: { name: string; bytes: number }) =>
  `${a.name} is ${bytesText(a.bytes)}. Consider a shorter clip, or one exported at a lower quality or size, so it starts playing sooner.`;
