/**
 * The page the canvas last showed, kept on screen while the frame that replaces it loads (#4508): a reload, Try again,
 * a Revert's reload or a preview server restarting loads the page in a frame of its own, and until that frame's page
 * says it is ready the canvas shows the last page it had, out of reach, rather than an empty frame. The frame that
 * replaces it takes its place in the same render the page says it is ready, and the one leaving is gone with it.
 */

/** One load of the canvas frame: its session (the frame's name), the address it was given, and the project opening. */
export interface FrameLoad {
  session: string;
  src: string;
  opening: string | null;
}

export interface HandoffNow {
  /** The load the frame is given now, or null while there is no preview to give it one (a server restarting). */
  current: FrameLoad | null;
  /** The current load's page said it is ready, and is the page the canvas shows. */
  ready: boolean;
  /** The page shown may stay on screen while the load after it is on its way. */
  hold: boolean;
  /** The project opening the canvas shows now. */
  opening: string | null;
}

/** How long a page is kept for a frame that never says it is ready, outside a server's own start (ms). */
export const HANDOFF_MS = 20000;

/**
 * The load whose page the canvas shows, from the one it showed and the frame's load now: the current load once its
 * page is ready; until then the one shown before, while it may be held; otherwise nothing. A load once let go is
 * never shown again: only a page that says it is ready is.
 */
export function shownLoad(shown: FrameLoad | null, now: HandoffNow): FrameLoad | null {
  const { current } = now;
  if (current && now.ready) return shown && sameLoad(shown, current) ? shown : current;
  // Still the frame's own load (its page loading another, or reporting a problem): the frame shows what it shows.
  if (!shown || (current && current.session === shown.session)) return shown;
  // Never across openings: another project's page is nothing to this one, even while its preview has no server yet.
  return now.hold && shown.opening === now.opening ? shown : null;
}

/** The load kept on screen while another replaces it, if any: the one shown, once the frame is given another. */
export function leavingLoad(shown: FrameLoad | null, current: FrameLoad | null): FrameLoad | null {
  return shown && shown.session !== current?.session ? shown : null;
}

/**
 * Whether a page switch can load the target route in a fresh hidden frame while keeping `shown` on screen, instead of
 * reloading the visible frame in place. Requires a live preview server, a shown frame from the same project opening
 * whose handoff has neither expired nor been terminated, and not being in Component Studio.
 */
export function canHandoffPage(now: {
  url: string | null;
  shown: FrameLoad | null;
  opening: string | null;
  previewing: boolean;
  studio: boolean;
  expired: string | null;
  ended: string | null;
}): boolean {
  const { url, shown, opening, previewing, studio, expired, ended } = now;
  return !!url && !!shown && !previewing && !studio && shown.opening === opening && expired !== shown.session && ended !== shown.session;
}

function sameLoad(a: FrameLoad, b: FrameLoad): boolean {
  return a.session === b.session && a.src === b.src && a.opening === b.opening;
}
