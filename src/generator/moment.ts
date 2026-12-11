/**
 * The state a generator run works from at one moment (#5504): a project that schedules entries is generated from an
 * object of its own for each set of them on the website, so what is worked out once for a state object is never kept
 * from a moment with another set.
 */
import type { ProjectState } from '@shared/types';
import { scheduleClock, schedulesEntries } from '@shared/collections';

/** Each state as it is at each moment its scheduled entries are on the website as differently (atMoment). */
const moments = new WeakMap<ProjectState, Map<string, ProjectState>>();

/**
 * The state a run generates from at `at` (#5504): for a project that schedules entries, an object of its own for each
 * set of them on the website (scheduleClock), so what is worked out once for a state object (an entry's neighbours, a
 * collection's lists) is never kept from a moment with another set. The same documents either way. A project that
 * schedules nothing is generated as it is.
 */
export function atMoment(state: ProjectState, at: number): ProjectState {
  if (!schedulesEntries(state)) return state;
  const clock = scheduleClock(state, at);
  let byClock = moments.get(state);
  if (!byClock) moments.set(state, (byClock = new Map()));
  let found = byClock.get(clock);
  if (!found) byClock.set(clock, (found = Object.isFrozen(state) ? Object.freeze({ ...state }) : { ...state }));
  return found;
}
