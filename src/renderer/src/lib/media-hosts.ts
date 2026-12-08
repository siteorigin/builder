/**
 * The editor's side of a project's external media hosts (#4644): the connections the open project has, shared by the
 * Assets panel's source switcher and the fields that pick a hosted file; which source Assets last showed for each
 * project; and word of a folder changed, so whichever view shows it lists it again. The rules apart from state are in
 * media-host-rules.ts.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { MediaHostConnection } from '@shared/media-hosts';
import { api, getState } from '../store';
import { isRemoteShell } from './remote-session';
import { PROJECT_SOURCE } from './media-host-rules';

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
  // Asked inside a promise, so a bridge that throws is a failure said like any other.
  void Promise.resolve()
    .then(() => api.project.mediaHosts(opening))
    .catch((e: Error) => ({ ok: false as const, message: e.message }))
    .then((r: unknown) => {
      if (mine !== asked || listed?.opening !== opening) return;
      const reply = r as { ok?: unknown; connections?: unknown; message?: unknown } | null;
      if (reply && typeof reply === 'object' && reply.ok === true && Array.isArray(reply.connections))
        return set({ opening, connections: reply.connections as MediaHostConnection[], error: null, loading: false });
      if (reply && typeof reply === 'object' && reply.ok === false && typeof reply.message === 'string')
        return set({ ...listed, error: reply.message, loading: false });
      // Anything else is the bridge of a test or a guest, which answers nothing: no connections, not a failure.
      set({ opening, connections: [], error: null, loading: false });
    });
}

/** Put a connection just saved in the list, or take one just removed out of it, without listing again. */
export function changeMediaHosts(opening: string, change: { saved: MediaHostConnection } | { removed: string }): void {
  if (listed?.opening !== opening) return;
  // Not listed yet: the list asked for now holds the change.
  if (!listed.connections) return loadMediaHosts(opening);
  // A list asked for before the change would answer without it: it is dropped, and what is known now stands.
  asked++;
  const now = listed.connections ?? [];
  const next =
    'saved' in change ? [...now.filter((c) => c.id !== change.saved.id), change.saved] : now.filter((c) => c.id !== change.removed);
  set({ ...listed, connections: next, loading: false });
}

/** A folder of a host that a change was made in. */
export interface ChangedFolder {
  opening: string;
  id: string;
  folder: string;
}
const folderWatchers = new Set<(at: ChangedFolder) => void>();

/** Say a change was made in a folder of a host, once it is done: whichever view shows that folder now lists it again. */
export function folderChanged(at: ChangedFolder): void {
  for (const fn of folderWatchers) fn(at);
}

/** Call `fn` with each folder a change is made in. Returns what stops it. */
export function onFolderChanged(fn: (at: ChangedFolder) => void): () => void {
  folderWatchers.add(fn);
  return () => void folderWatchers.delete(fn);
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
