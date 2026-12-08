/**
 * The rules the editor's media host views follow (#4644), apart from any state: the source Assets shows of the one
 * kept, a folder's breadcrumbs, what a drop may hold, and which hosted files a field can take.
 */
import {
  MEDIA_HOST_LABELS,
  MEDIA_HOST_MAX_UPLOADS,
  mediaHostPreviewKind,
  type MediaHostConnection,
  type MediaHostFile
} from '@shared/media-hosts';
import { checkVideoUrl } from '@shared/video';
import { audioUrlProblem, MAX_AUDIO_URL } from '@shared/audio';

/** What Assets shows: the project's own library, or a connection by its ID. */
export const PROJECT_SOURCE = 'project';

/**
 * The source to show of the one kept: a connection still in the list, Project once the list shows it gone, and the
 * kept one while the list is not known (it may yet come).
 */
export function sourceShown(kept: string, connections: readonly MediaHostConnection[] | null): string {
  if (kept === PROJECT_SOURCE || !connections) return kept;
  return connections.some((c) => c.id === kept) ? kept : PROJECT_SOURCE;
}

/** The folders leading to `folder`, from the bucket's or zone's top: each with its own path. */
export function folderCrumbs(folder: string): Array<{ key: string; name: string }> {
  const parts = folder.split('/').filter(Boolean);
  return parts.map((name, i) => ({ key: `${parts.slice(0, i + 1).join('/')}/`, name }));
}

/** Why a drop of `count` files cannot be uploaded at once, or null. */
export function uploadCountProblem(count: number): string | null {
  return count > MEDIA_HOST_MAX_UPLOADS
    ? `Upload at most ${MEDIA_HOST_MAX_UPLOADS} files at a time. ${count} were dropped, so none were uploaded.`
    : null;
}

/** The provider a connection is on, in words. */
export const providerName = (c: Pick<MediaHostConnection, 'provider'>): string => MEDIA_HOST_LABELS[c.provider];

/** Why a file of a host without a public address cannot be used on the site. */
export const NO_PUBLIC_ADDRESS =
  'This host has no public address, so visitors couldn’t load the file. Remove the connector and add it again with one.';

/** What kind of field picks a hosted file: a video plays one, an audio player plays a recording, a link downloads one. */
export type HostedPickKind = 'video' | 'audio' | 'document';

/** Why `file` cannot be what a field of `kind` plays, or null when it can. */
export function hostedPickProblem(file: MediaHostFile, kind: HostedPickKind): string | null {
  if (!file.url) return 'No public address.';
  if (kind === 'video') {
    if (mediaHostPreviewKind(file.name) !== 'video' || checkVideoUrl(file.url).status !== 'ok') return 'Not an MP4 or WebM video.';
    return null;
  }
  if (kind === 'document') return null;
  if (mediaHostPreviewKind(file.name) !== 'audio') return 'Not a recording.';
  if (file.url.length > MAX_AUDIO_URL) return `Its address is longer than ${MAX_AUDIO_URL} characters.`;
  return audioUrlProblem(file.url);
}
