import type { AppearPreset } from '@shared/types';

/** The Inspector's Replay, heard by the canvas: play the selection's entrance once (#3500). */
export const REPLAY_ENTRANCE_EVENT = 'canvas-replay-entrance';

export interface ReplayEntranceDetail {
  /** The entrance to play when the page gives the selection none of its own: one the site's motion style gives it. */
  preset?: AppearPreset;
}

/** Asks the canvas to play the selected element's entrance once, where it is. */
export function replayEntrance(preset?: AppearPreset) {
  window.dispatchEvent(new CustomEvent<ReplayEntranceDetail>(REPLAY_ENTRANCE_EVENT, { detail: { preset } }));
}
