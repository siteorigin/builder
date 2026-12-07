import type { Cursor } from '@shared/live/messages';
import type { LiveRun } from '@shared/api';
import { api, getState, useStore, type State } from '../store';
import { liveRun } from './live-session';
import { presenceOf, shownLive } from './live-host';
import { admittedRemote, isRemoteShell } from './remote-session';
import { activeWorkspace, canvasCovered } from './workspace';
import { componentPreviewShown } from './component-open';

/**
 * This app's own pointer, for the others in the live session the editor shows (#4645): sent as the host, or as a
 * collaborator in a remote shell, as the canvas's page reports it moving (at most every CURSOR_INTERVAL_MS, which the
 * page keeps to), and taken off the others' canvases at once when it leaves the canvas or the canvas goes to another
 * place. Nothing is kept: a pointer is only ever where it is now.
 */

type CursorTo = { kind: 'host'; run: LiveRun } | { kind: 'remote'; joinId: string };

/** Where this app's pointer goes now, or null when nobody is shown it: no session, a viewer, a connection down. */
export function cursorTo(s: Pick<State, 'live' | 'snapshot' | 'remote'>): CursorTo | null {
  if (isRemoteShell(s)) {
    const remote = admittedRemote(s);
    return remote && remote.role === 'collaborator' && !remote.reconnecting ? { kind: 'remote', joinId: remote.joinId } : null;
  }
  const live = shownLive(s);
  const run = liveRun(live);
  return live.phase === 'active' && run ? { kind: 'host', run } : null;
}

const keyOf = (to: CursorTo) => (to.kind === 'host' ? `host:${to.run.workspaceKey}:${to.run.runId}` : `remote:${to.joinId}`);

/**
 * The place a pointer is on, as the others are told it: the address of the page the canvas shows, or null when the
 * canvas shows no place the others can be shown it on (a workspace or a theme component's preview covering it, a
 * component edited everywhere).
 */
export function cursorPlace(
  s: Parameters<typeof presenceOf>[0] & Parameters<typeof activeWorkspace>[0] & Parameters<typeof componentPreviewShown>[0]
): string | null {
  return canvasCovered(activeWorkspace(s)) || componentPreviewShown(s) ? null : presenceOf(s).previewPath;
}

/** Whom the pointer was last shown to, and on which place: null once it has been taken off (or never shown). */
let shown: { to: string; place: string } | null = null;
/** When the editor last saw the pointer leave the canvas's page (epoch milliseconds). */
let leftAt = -Infinity;

/**
 * Send where this app's pointer is, or (null) that it is on the canvas no more. A null when nothing shows is not sent.
 * `movedAt` is when the page saw the pointer there (epoch milliseconds): a move the page reports after the editor saw
 * the pointer leave, but made before that, is not sent, so a pointer that has left never shows again where it was.
 */
export function shareCursor(cursor: Cursor | null, movedAt?: number): void {
  if (cursor && movedAt !== undefined && movedAt <= leftAt) return;
  const to = cursorTo(getState());
  const key = to && keyOf(to);
  if (!to || !key) {
    shown = null;
    return;
  }
  if (!cursor && shown?.to !== key) return;
  shown = cursor ? { to: key, place: cursor.previewPath } : null;
  void (to.kind === 'host' ? api.live.cursor(to.run, cursor) : api.remote.cursor(to.joinId, cursor)).catch(() => undefined);
}

/**
 * The editor saw the pointer move on its own window at `at` (epoch milliseconds): it has left the page, whose moves the
 * window never sees. Taken off the others' canvases, whether or not the page said so itself.
 */
export function cursorLeft(at: number): void {
  leftAt = Math.max(leftAt, at);
  if (shown) shareCursor(null);
}

/**
 * Take the pointer off the others' canvases as soon as the canvas leaves the place it was on (another page, a workspace
 * over it), whether or not the pointer moves again; and forget it when the session it was shown in ends. Returns the
 * unsubscriber.
 */
export function followCursorPlace(): () => void {
  const off = useStore.subscribe((s) => {
    if (!shown) return;
    const to = cursorTo(s);
    if (!to || keyOf(to) !== shown.to) {
      shown = null;
      return;
    }
    if (cursorPlace(s) !== shown.place) shareCursor(null);
  });
  return () => {
    off();
    shown = null;
  };
}

/** Whether the canvas's page should report the pointer: while somebody is shown it. */
export const sharesCursor = (s: Pick<State, 'live' | 'snapshot' | 'remote'>): boolean => cursorTo(s) !== null;
