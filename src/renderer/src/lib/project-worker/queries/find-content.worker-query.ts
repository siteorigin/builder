import { contentFields, findContentSteps, sampleContactMatches, type ContentField } from '@shared/find-content';
import type { ProjectState } from '@shared/types';
import { guestMatches } from '../../find-guest';
import { answers } from '../protocol';
import { findSiteContent } from './find-content';

/** The site's content fields, listed once for each copy of the project however many searches read it. */
const listed = new WeakMap<ProjectState, ContentField[]>();

export default answers(findSiteContent, function* (input, { state }) {
  let fields = listed.get(state);
  if (!fields) {
    listed.set(state, (fields = contentFields(state)));
    // Listing a large site takes a while: a newer search or a change of the project waiting is taken before matching.
    yield;
  }
  const opts = { matchCase: input.matchCase, wholeWord: input.wholeWord };
  const found = input.sample
    ? (sampleContactMatches(state).find((g) => g.kind === input.sample)?.matches ?? [])
    : yield* findContentSteps(state, input.query, opts, fields);
  const matches = guestMatches(state, found, input.role, input.grant);
  if (matches.length || !input.matchCase || input.sample || !input.query.trim()) return { matches, caseless: null };
  const loose = yield* findContentSteps(state, input.query, { ...opts, matchCase: false }, fields);
  const words = input.query.trim().toLowerCase();
  return { matches, caseless: { count: loose.length, capitalsOnly: loose.every((m) => m.match.toLowerCase() === words) } };
});
