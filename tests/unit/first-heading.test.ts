/**
 * A new site's main heading on the canvas (#4994): until Get started's Rewrite the main heading is done, a press on the
 * heading's own words begins an edit there, and the step begins one on the code section's marked heading text. Any
 * other text, another section, a project with no Get started, or a heading already rewritten is picked as before.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { firstStepsStart, headingTarget, type FirstStepsRecord } from '@shared/first-steps';
import { codeTextTarget, codeTextDesc } from '@shared/model';
import {
  forgetPressOnHeading,
  headingCodeText,
  headingRef,
  headingScope,
  notePressOnHeading,
  noteTypingBegun,
  pressBeginsHeadingEdit,
  teachesTyping,
  unwrittenHeading
} from '../../src/renderer/src/lib/first-heading';
import { featuredPost, splitTitle, writtenTitle } from './helpers/title-sections';

const colorIds = (s: ProjectState) => (findTheme(s.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
const recordOf = (s: ProjectState): FirstStepsRecord => ({ start: firstStepsStart(s, colorIds(s), {}) });

describe('a new site’s main heading on the canvas', () => {
  it('names the Business hero’s heading text, and nothing else in it, until the heading is rewritten', () => {
    const s = createStarterState('business', 'Harbour Lane Studio', false);
    const record = recordOf(s);
    const h = headingTarget(s)!;
    expect(h.prop).toBe('heading');
    const code = headingCodeText(s, h)!;
    // The marked text a double-click on the heading names.
    expect(code).toMatchObject({ owner: { kind: 'page', id: h.pageId }, nodeId: h.nodeId, prop: 'heading', rich: false });
    expect(codeTextTarget(s, codeTextDesc(code))).toEqual(code);
    const ref = headingRef(h);
    expect(unwrittenHeading(s, record, { ref, code })).toBe(true);
    // Another of the section's texts, or the section picked with no text under the pointer.
    const other = Object.keys(s.components[(s.pages[h.pageId].nodes[h.nodeId] as { definitionId: string }).definitionId].properties).find(
      (p) => p !== 'heading' && codeTextTarget(s, codeTextDesc({ ...code, prop: p }))
    );
    if (other) expect(unwrittenHeading(s, record, { ref, code: { ...code, prop: other } })).toBe(false);
    expect(unwrittenHeading(s, record, { ref })).toBe(false);
    // Another section's heading.
    expect(unwrittenHeading(s, record, { ref: { ...ref, nodeId: 'other' }, code: { ...code, nodeId: 'other' } })).toBe(false);
    // No Get started (a project that did not start from a kit), or the step already done.
    expect(unwrittenHeading(s, null, { ref, code })).toBe(false);
    const owner = { kind: 'page' as const, id: h.pageId };
    const written = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'heading', value: 'Rooms that work' }
    ]).state;
    expect(unwrittenHeading(written, record, { ref, code: headingCodeText(written, h)! })).toBe(false);
  });

  it('names a heading element placed in a Blank site’s first section by its own words', () => {
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    const record = recordOf(blank);
    const owner = { kind: 'page' as const, id: blank.site.homePageId };
    const state = applyOperations(blank, [
      { type: 'node.insert', newNodeId: 'n_sec', owner, parentId: null, index: 0, componentId: 'layout.section' },
      { type: 'node.insert', newNodeId: 'n_h', owner, parentId: 'n_sec', slot: 'content', primitive: 'heading', text: '' }
    ]).state;
    const h = headingTarget(state)!;
    expect(h).toMatchObject({ nodeId: 'n_h', prop: 'text' });
    expect(headingCodeText(state, h)).toBeNull();
    expect(unwrittenHeading(state, record, { ref: headingRef(h) })).toBe(true);
    // The section around it is not the heading.
    expect(unwrittenHeading(state, record, { ref: { owner, instancePath: [], nodeId: 'n_sec' } })).toBe(false);
  });

  it('says what a heading in several fields, or a post’s title, is before it is written (#6420)', () => {
    const business = createStarterState('business', 'Harbour Lane Studio', false);
    expect(headingScope(business, headingTarget(business)!)).toBeNull();
    const split = splitTitle();
    const h = headingTarget(split)!;
    expect(headingScope(split, h)).toContain('made of 2 fields: First part and Second part.');
    // Said first, so a press on one part's words picks the section, as any press does.
    const record = recordOf(split);
    const ref = headingRef(h);
    const code = headingCodeText(split, h)!;
    expect(code.prop).toBe('before');
    expect(unwrittenHeading(split, record, { ref, code })).toBe(false);
    // With words in one part only, that part is the whole heading, and a press begins its edit.
    const one = splitTitle({ after: '' });
    const whole = headingTarget(one)!;
    expect(headingScope(one, whole)).toBeNull();
    const only = { ref: headingRef(whole), code: headingCodeText(one, whole)! };
    expect(unwrittenHeading(one, recordOf(one), only)).toBe(true);
    expect(unwrittenHeading(one, recordOf(one), { ...only, code: { ...only.code, prop: 'title' } })).toBe(false);
    const filled = writtenTitle('{settings.title}');
    expect(headingScope(filled, headingTarget(filled)!)).toContain('filled in by its section');
    // A post's title is written in the post, never over the section that shows it.
    const post = featuredPost();
    const led = headingTarget(post)!;
    expect(headingScope(post, led)).toContain(`the title of the post “${led.value}”`);
    expect(headingCodeText(post, led)).toBeNull();
    // The section has a `title` line of its own, which is not the post's.
    const line = headingCodeText(post, { ...led, entry: undefined })!;
    expect(line.prop).toBe('title');
    expect(unwrittenHeading(post, recordOf(post), { ref: headingRef(led), code: line })).toBe(false);
  });

  it('begins an edit from the first press on the heading only while the right panel waits, once per opening', () => {
    const state = createStarterState('business', 'Harbour Lane Studio', false);
    const record = recordOf(state);
    const h = headingTarget(state)!;
    const picked = { ref: headingRef(h), code: headingCodeText(state, h) };
    const snap = { state, workspaceKey: 'w-press', readOnly: undefined };
    // The right panel showing already (a wide window, or one the author opened): a press selects as always.
    expect(pressBeginsHeadingEdit(snap, record, false, picked)).toBe(false);
    // A read-only project, a list hidden for good, or no list at all.
    expect(pressBeginsHeadingEdit({ ...snap, readOnly: { reason: 'Read only' } } as never, record, true, picked)).toBe(false);
    expect(pressBeginsHeadingEdit(snap, { ...record, hidden: true }, true, picked)).toBe(false);
    expect(pressBeginsHeadingEdit(snap, null, true, picked)).toBe(false);
    expect(pressBeginsHeadingEdit(snap, record, true, picked)).toBe(true);
    // Taken: the next press in the same opening selects as any press does; another opening has its own.
    notePressOnHeading('w-press');
    expect(pressBeginsHeadingEdit(snap, record, true, picked)).toBe(false);
    expect(pressBeginsHeadingEdit({ ...snap, workspaceKey: 'w-other' }, record, true, picked)).toBe(true);
    // A press the page refused is given back; giving back another opening's changes nothing.
    forgetPressOnHeading('w-other');
    expect(pressBeginsHeadingEdit(snap, record, true, picked)).toBe(false);
    forgetPressOnHeading('w-press');
    expect(pressBeginsHeadingEdit(snap, record, true, picked)).toBe(true);
  });

  it('says how to type in selected text once the heading’s edit was begun for the author, until they begin one (#6366)', () => {
    expect(teachesTyping('w-type')).toBe(false);
    noteTypingBegun('w-type', 'begun-for-them');
    expect(teachesTyping('w-type')).toBe(true);
    // Another opening has learnt nothing of this one.
    expect(teachesTyping('w-type-other')).toBe(false);
    noteTypingBegun('w-type', 'asked');
    expect(teachesTyping('w-type')).toBe(false);
    // Get started's step begins the heading again: the author knows by now.
    noteTypingBegun('w-type', 'begun-for-them');
    expect(teachesTyping('w-type')).toBe(false);
    // A double-click before any press on the heading: nothing to teach.
    noteTypingBegun('w-type-other', 'asked');
    noteTypingBegun('w-type-other', 'begun-for-them');
    expect(teachesTyping('w-type-other')).toBe(false);
  });
});
