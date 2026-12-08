import { packsGeneration } from '@catalogue/index';
import type { ProjectState } from '@shared/types';
import { commandIndex, commandSearch as search, type CommandIndex } from '../../command-search';
import { answers } from '../protocol';
import { commandSearch } from './command-search';

/**
 * The indexes every search of one copy of the project reads, made the first time a search needs each: a copy the
 * worker no longer holds is let go with them. Made again for the themes loaded since, which name what a section shows,
 * and each new day, since what the site shows (an archive of past entries, a link to one) can change with the date.
 */
const indexes = new WeakMap<ProjectState, { packs: number; day: string; index: CommandIndex }>();

export default answers(commandSearch, function* (input, { state }) {
  const packs = packsGeneration();
  const day = new Date().toDateString();
  let held = indexes.get(state);
  if (!held || held.packs !== packs || held.day !== day) indexes.set(state, (held = { packs, day, index: commandIndex(state) }));
  return yield* search(state, held.index, input);
});
