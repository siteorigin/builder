// Typing in the shared header or footer says where the change will show (#6361), from what the edit saves to.
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ElementRef, ProjectState } from '@shared/types';
import { editReach } from '../../src/renderer/src/lib/edit-reach';

/** A part of a component placed in the shared header or footer, as the canvas selects it. */
function placed(s: ProjectState, part: 'header' | 'footer'): ElementRef {
  return { owner: { kind: 'shell', id: part }, instancePath: [s.site.shell[part].rootIds[0]], nodeId: 'part' };
}

const business = () => createStarterState('business', 'Test Studio', false);

describe('the reach of a text edit', () => {
  it('names every page a shared header edit shows on', () => {
    const s = business();
    expect(editReach(s, { ref: placed(s, 'header') })).toEqual({
      short: 'on 3 pages',
      compact: 'on 3 pages',
      full: 'Shared header. Changes will show on Home, About and Contact.'
    });
  });

  it('leaves out a page that omits the header, for the header alone', () => {
    let s = business();
    const contact = s.site.pageOrder[2];
    s = applyOperations(s, [{ type: 'page.update', pageId: contact, showHeader: false }]).state;
    expect(editReach(s, { ref: placed(s, 'header') })).toEqual({
      short: 'on 2 pages',
      compact: 'on 2 pages',
      full: 'Shared header. Changes will show on Home and About.'
    });
    expect(editReach(s, { ref: placed(s, 'footer') })?.short).toBe('on 3 pages');
  });

  it("counts a collection's index and entry pages too", () => {
    const s = applyOperations(business(), [
      {
        type: 'collection.create',
        collectionId: 'events',
        name: 'Events',
        kind: 'structured',
        fields: { place: { type: 'string', label: 'Place' } }
      },
      { type: 'entry.create', collectionId: 'events', entryId: 'en_1', title: 'Fair', draft: false, values: { place: 'Hall' } }
    ]).state;
    expect(editReach(s, { ref: placed(s, 'footer') })).toEqual({
      short: 'on 3 pages and the Events pages',
      compact: 'on 3 pages and more',
      full: 'Shared footer. Changes will show on Home, About and Contact, and on the Events index and its 1 entry.'
    });
  });

  it("names a collection's category and tag pages once it has them", () => {
    const posts = { type: 'collection.create', collectionId: 'posts', name: 'Posts', kind: 'editorial' } as const;
    const taxonomies = { tags: { label: 'Tags', terms: { plans: { label: 'Plans' } } } };
    const entry = { type: 'entry.create', collectionId: 'posts', entryId: 'en_1', title: 'One', draft: false } as const;
    const s = applyOperations(business(), [
      { ...posts, taxonomies },
      { ...entry, publishedAt: '2026-04-01', body: ['One.'], terms: { tags: ['plans'] } }
    ]).state;
    expect(editReach(s, { ref: placed(s, 'footer') })?.full).toContain('and on the Posts archive pages.');
  });

  it('says no published page shows a part only a draft would', () => {
    let s = business();
    for (const pageId of s.site.pageOrder) s = applyOperations(s, [{ type: 'page.update', pageId, showHeader: false }]).state;
    expect(editReach(s, { ref: placed(s, 'header') })?.short).toBe('on no published page');
  });

  it('follows the marked text of a code section to where it is saved', () => {
    const s = business();
    const home = s.site.pageOrder[0];
    const ref: ElementRef = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: s.pages[home].rootIds[0] };
    const code = {
      owner: { kind: 'shell' as const, id: 'header' },
      nodeId: s.site.shell.header.rootIds[0],
      prop: 'text',
      rich: false,
      label: 'Text'
    };
    expect(editReach(s, { ref, code })?.short).toBe('on 3 pages');
  });

  it('says nothing once the text being typed is gone', () => {
    const s = business();
    expect(editReach(s, { ref: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: 'gone' } })).toBeNull();
  });

  it("says nothing of a page's own text", () => {
    const s = business();
    const home = s.site.pageOrder[0];
    const ref: ElementRef = { owner: { kind: 'page', id: home }, instancePath: [s.pages[home].rootIds[0]], nodeId: 'action' };
    expect(editReach(s, { ref })).toBeNull();
  });
});
