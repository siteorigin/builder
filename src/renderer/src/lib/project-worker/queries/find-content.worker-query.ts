import { packsGeneration } from '@catalogue/index';
import { contentFields, findContentSteps, sampleContactMatches, type ContentField } from '@shared/find-content';
import type { ProjectState } from '@shared/types';
import { guestMatches } from '../../find-guest';
import { answers } from '../protocol';
import { findSiteContent } from './find-content';

/**
 * The site's content fields, listed once for each copy of the project however many searches read it, and again when the
 * editor loads other themes (a field's name and where it is changed come from its component's design).
 */
const listed = new WeakMap<ProjectState, { packs: number; fields: ContentField[] }>();

export default answers(findSiteContent, function* (input, { state }) {
  const { role, grant } = input;
  if (input.sample) {
    const found = sampleContactMatches(state).find((g) => g.kind === input.sample)?.matches ?? [];
    return { matches: guestMatches(state, found, role, grant), caseless: null };
  }
  const words = input.query.trim();
  if (!words) return { matches: [], caseless: null };
  let list = listed.get(state);
  if (!list || list.packs !== packsGeneration()) {
    listed.set(state, (list = { packs: packsGeneration(), fields: contentFields(state) }));
    // Listing a large site takes a while: a newer search or a change of the project waiting is taken before matching.
    yield;
  }
  const opts = { matchCase: input.matchCase, wholeWord: input.wholeWord };
  const matches = guestMatches(state, yield* findContentSteps(state, input.query, opts, list.fields), role, grant);
  if (matches.length || !input.matchCase) return { matches, caseless: null };
  // Nothing found with Match case on: how many it would find without it, so the way out is offered only when it leads somewhere.
  const loose = yield* findContentSteps(state, input.query, { ...opts, matchCase: false }, list.fields);
  const lower = words.toLowerCase();
  return { matches, caseless: { count: loose.length, capitalsOnly: loose.every((m) => m.match.toLowerCase() === lower) } };
});
