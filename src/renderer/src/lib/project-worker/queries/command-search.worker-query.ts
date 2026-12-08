import { packsGeneration } from '@catalogue/index';
import type { ProjectState } from '@shared/types';
import { commandIndex, commandSearch as search, type CommandIndex } from '../../command-search';
import { answers } from '../protocol';
import { commandSearch } from './command-search';

/**
 * The indexes every search of one copy of the project reads, made the first time a search needs each: a copy the
 * worker no longer holds is let go with them. Made again for the themes loaded since, which name what a section shows.
 */
const indexes = new WeakMap<ProjectState, { packs: number; index: CommandIndex }>();

export default answers(commandSearch, function* (input, { state }) {
  const packs = packsGeneration();
  let held = indexes.get(state);
  if (!held || held.packs !== packs) indexes.set(state, (held = { packs, index: commandIndex(state) }));
  return yield* search(state, held.index, input);
});
