/**
 * A folder or file the system handed to the app (#4563: dropped on its Dock icon, or named when it was started), waiting
 * for a screen to open it as one dropped on its window. The screen on show takes it only when it can: not while a
 * project is on its way, a dialog or menu is up, or the project is closing. Until one does, it is offered again every
 * RETRY_MS, so it opens once that has settled; one still waiting after WAIT_MS is let go, and the author is told. A
 * newer one takes the place of one still waiting, and so does anything the author opens themselves meanwhile.
 */

/** A screen's way of taking a path: true when it opened it (or said why it can't, for good), false to be asked again. */
export type PathTaker = (path: string) => boolean;

/** How often a waiting path is offered again. */
export const RETRY_MS = 400;
/** How long a path waits for a screen to take it. */
export const WAIT_MS = 60_000;

const takers = new Set<PathTaker>();
let pending: { path: string; since: number; expired: (path: string) => void } | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function stop() {
  if (timer !== null) clearInterval(timer);
  timer = null;
}

function offer() {
  if (pending === null) return stop();
  const { path, since, expired } = pending;
  // One that has waited too long is let go before it is offered: it would open long after it was handed over.
  if (Date.now() - since >= WAIT_MS) {
    pending = null;
    stop();
    return expired(path);
  }
  for (const take of [...takers]) {
    if (take(path)) {
      if (pending?.path === path) pending = null;
      break;
    }
  }
  if (pending === null) return stop();
  if (timer === null) timer = setInterval(offer, RETRY_MS);
}

/** A path the system handed to the app: opened by the first screen able to; `expired` if none can within WAIT_MS. */
export function handOffPath(path: string, expired: (path: string) => void) {
  pending = { path, since: Date.now(), expired };
  offer();
}

/** Whether an open's reply says something was chosen in its chooser: a chooser cancelled answers with nothing but `ok`. */
export const chosenIn = (reply: { ok: boolean }) => reply.ok || Object.keys(reply).some((k) => k !== 'ok');

/** Lets a waiting path go without a word: the author has opened something themselves, which takes its place. */
export function forgetHandedPath() {
  pending = null;
  stop();
}

/** A screen takes handed paths while it is on show; returns what stops it. A path already waiting is offered at once. */
export function takeHandedPaths(take: PathTaker): () => void {
  takers.add(take);
  offer();
  return () => void takers.delete(take);
}
