/**
 * The decisions about a preview server started before its project is opened: one started for a recent project pointed
 * at on Welcome (#1767), and one started while a project opens (#960). The controller (src/main/controller.ts) holds the
 * servers; these say which one an open may take.
 */
import type { RuntimeStatus } from './manager';

/**
 * How long a preview started for a project pointed at runs without being opened, however long the pointer stays: it
 * covers a Welcome that never said the pointer left (its page stopped, say).
 */
export const WARM_LIMIT_MS = 30_000;

/** How often a preview started for a project pointed at looks at its lock, so an unlock from another app stops it soon. */
export const WARM_WATCH_MS = 1000;

/** A preview started for a recent project pointed at, as an open finds it. */
export interface WarmLook {
  /** The folder as Welcome named it. */
  asked: string;
  /** Its server has been forked (its checks are done and its lock is held). */
  forked: boolean;
  /** It has been let go, or its lock lost. */
  ended: boolean;
}

/** What an open was asked for: a folder (or none: the picker), and whether it is a folder picker or a Find folder…. */
export interface OpenAsked {
  dir?: string;
  folder: boolean;
  replaces?: string;
}

/**
 * Whether an open takes the preview started for the project pointed at to its opening (`reserve`), or stops it now
 * (`drop`) and goes on as it would have: only an open of that same recent project by the folder Welcome named, once its
 * server has been forked. One still being checked is a miss rather than a wait, so the open is never later for it.
 */
export function warmForOpen(warm: WarmLook, asked: OpenAsked): 'reserve' | 'drop' {
  if (warm.ended || !warm.forked) return 'drop';
  if (asked.dir === undefined || asked.folder || asked.replaces !== undefined) return 'drop';
  return asked.dir === warm.asked ? 'reserve' : 'drop';
}

/** A server started before its project's preview starts, as that start finds it once the opening's publication is done. */
export interface EarlyLook {
  /** It was forked. */
  forked: boolean;
  /** Its state now. */
  state: RuntimeStatus['state'] | undefined;
  /** The opening's publication was seen (it asked the preview to hold its updates). */
  held: boolean;
  /** How many of the project's files the publication, and any save since, changed. */
  landed: number;
  /** The project opened read-only. */
  readOnly: boolean;
}

/**
 * Whether the preview's start may take over a server started before it: forked, still starting or ready, the opening's
 * publication seen and changing none of the project's files, and the project writable. A server that read files the
 * publication then changed is stopped and replaced, wherever it was started.
 */
export function earlyTakeable(e: EarlyLook): boolean {
  return e.forked && e.held && e.landed === 0 && !e.readOnly && (e.state === 'starting' || e.state === 'ready');
}
