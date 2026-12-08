/**
 * The editor's side of a project's external media hosts (#4644): the connections the open project has, shared by the
 * Assets panel's source switcher and the fields that pick a hosted file; which source Assets last showed for each
 * project; and the small rules the hosted browser follows (its breadcrumbs, what a drop may hold, what a field takes).
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  MEDIA_HOST_LABELS,
  MEDIA_HOST_MAX_UPLOADS,
  mediaHostPreviewKind,
  type MediaHostConnection,
  type MediaHostFile
} from '@shared/media-hosts';
import { checkVideoUrl } from '@shared/video';
import { audioUrlProblem } from '@shared/audio';
import { api, getState } from '../store';
import { isRemoteShell } from './remote-session';

/** What Assets shows: the project's own library, or a connection by its ID. */
export const PROJECT_SOURCE = 'project';

/** The connections of the project at one opening, as last listed: null until the first list comes, or when it failed. */
interface Listed {
  opening: string;
  connections: MediaHostConnection[] | null;
  error: string | null;
  loading: boolean;
}

let listed: Listed | null = null;
/** Bumped by every list asked for, so an answer overtaken by a later one is dropped. */
let asked = 0;
const watchers = new Set<() => void>();
const set = (next: Listed) => {
  listed = next;
  for (const fn of watchers) fn();
};

/** List the connections of the project at `opening` again. */
export function loadMediaHosts(opening: string): void {
  // A live guest's window reaches none of the host's connections.
  if (isRemoteShell(getState())) return;
  const mine = ++asked;
  set({ opening, connections: listed?.opening === opening ? listed.connections : null, error: null, loading: true });
  void api.project
    .mediaHosts(opening)
    .catch((e: Error) => ({ ok: false as const, message: e.message }))
    .then((r) => {
      if (mine !== asked || listed?.opening !== opening) return;
      // The bridge of a test or a guest answers nothing: no connections, not a failure.
      if (!r) return set({ opening, connections: [], error: null, loading: false });
      set(r.ok ? { opening, connections: r.connections, error: null, loading: false } : { ...listed, error: r.message, loading: false });
    });
}

/** Put a connection just saved in the list, or take one just removed out of it, without listing again. */
export function changeMediaHosts(opening: string, change: { saved: MediaHostConnection } | { removed: string }): void {
  if (listed?.opening !== opening) return;
  const now = listed.connections ?? [];
  const next =
    'saved' in change ? [...now.filter((c) => c.id !== change.saved.id), change.saved] : now.filter((c) => c.id !== change.removed);
  set({ ...listed, connections: next });
}

const subscribe = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};

/**
 * The connections of the project at `opening`, listed the first time it is asked for there: null while they are not
 * known (listing, or the list failed: `error` says why).
 */
export function useMediaHosts(opening: string | undefined): {
  connections: MediaHostConnection[] | null;
  error: string | null;
  loading: boolean;
} {
  const now = useSyncExternalStore(subscribe, () => listed);
  const stale = !!opening && now?.opening !== opening;
  useEffect(() => {
    if (opening && stale && listed?.opening !== opening) loadMediaHosts(opening);
  }, [opening, stale]);
  if (!opening || now?.opening !== opening) return { connections: null, error: null, loading: !!opening };
  return { connections: now.connections, error: now.error, loading: now.loading };
}

/** For tests: forget every list. */
export function resetMediaHosts(): void {
  asked++;
  listed = null;
  for (const fn of watchers) fn();
}

const SOURCE_KEY = (projectId: string) => `siteorigin.assets.source.${projectId}`;

/** The source Assets last showed for the project, PROJECT_SOURCE when none was kept. */
export function rememberedSource(projectId: string): string {
  try {
    const v = globalThis.localStorage?.getItem(SOURCE_KEY(projectId));
    return v && v !== PROJECT_SOURCE ? v : PROJECT_SOURCE;
  } catch {
    return PROJECT_SOURCE;
  }
}

/** Keep the source Assets shows for the project, for the next time it opens. */
export function rememberSource(projectId: string, source: string): void {
  try {
    if (source === PROJECT_SOURCE) globalThis.localStorage?.removeItem(SOURCE_KEY(projectId));
    else globalThis.localStorage?.setItem(SOURCE_KEY(projectId), source);
  } catch {
    // Not kept: the panel opens on Project next time.
  }
}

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

/** What kind of field picks a hosted file: a video plays one, an audio player plays a recording. */
export type HostedPickKind = 'video' | 'audio';

/** Why `file` cannot be what a field of `kind` plays, or null when it can. */
export function hostedPickProblem(file: MediaHostFile, kind: HostedPickKind): string | null {
  if (!file.url) return 'No public address.';
  if (kind === 'video') {
    if (mediaHostPreviewKind(file.name) !== 'video' || checkVideoUrl(file.url).status !== 'ok') return 'Not an MP4 or WebM video.';
    return null;
  }
  if (mediaHostPreviewKind(file.name) !== 'audio') return 'Not a recording.';
  return audioUrlProblem(file.url);
}
