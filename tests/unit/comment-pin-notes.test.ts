/**
 * A comment pin as the note it is saved as (#5313, lib/comment-pin-state pinNoteDraft): its words on one line, its
 * mentions by name, on its page and element at its width; or why it can't be one yet, never cut to fit.
 */
import { describe, expect, it } from 'vitest';
import { mentionToken } from '@shared/chat-mentions';
import { NO_COMMENT_PINS, type CommentPin, type PinContent } from '@shared/comment-pins';
import type { ElementRef } from '@shared/types';
import { keepPin, pinNoteDraft, withNewPin, withPinDraft } from '../../src/renderer/src/lib/comment-pin-state';

const target: ElementRef = { owner: { kind: 'page', id: 'pg_home' }, instancePath: ['in_card'], nodeId: 'nd_title', partId: 'title' };

/** A pin on `target`, dropped at `viewport` wide, saying `content` (kept, or in its open editor with `open`). */
function pin(content: Partial<PinContent>, { viewport = 834, open = false } = {}): CommentPin {
  const { state, pin: added } = withNewPin(
    NO_COMMENT_PINS,
    { pageId: 'pg_home', target, label: 'Title', offset: { x: 0.5, y: 0.5 }, point: { x: 1, y: 1 }, viewport },
    'pin_aaaaaaaa'
  );
  const edited = withPinDraft(state, added.id, { text: '', assetIds: [], crop: null, ...content });
  return (open ? edited : keepPin(edited, added.id)).pins[0];
}

describe('pinNoteDraft (#5313)', () => {
  it('is a note on the pin’s page and element, at its width, its words on one line', () => {
    expect(pinNoteDraft(pin({ text: '  Swap   this\nphoto  ' }))).toEqual({
      text: 'Swap this photo',
      pageId: 'pg_home',
      target,
      viewportWidth: 834
    });
  });

  it('takes what the open editor holds, as Send does', () => {
    const p = pin({ text: 'Kept words' });
    const editing: CommentPin = { ...p, draft: { text: 'Words still being written', assetIds: [], crop: null } };
    expect(pinNoteDraft(editing)).toMatchObject({ text: 'Words still being written' });
  });

  it('says each @ mention by its name, as the editor shows it', () => {
    const token = mentionToken({ kind: 'page', pageId: 'pg_about', label: 'About us' });
    expect(pinNoteDraft(pin({ text: `Link this to ${token} please` }))).toMatchObject({ text: 'Link this to @About us please' });
  });

  it('keeps a comment of exactly 280 characters (counted as characters, not UTF-16 units) and refuses one longer', () => {
    const at = '👋'.repeat(280);
    expect(pinNoteDraft(pin({ text: at }))).toMatchObject({ text: at });
    expect(pinNoteDraft(pin({ text: `${at}!` }))).toEqual({
      error: 'A note says up to 280 characters, and this comment has 281. Shorten it first.'
    });
  });

  it('refuses a pin with nothing written, with images, or already sent to the AI', () => {
    expect(pinNoteDraft(pin({ text: '   ' }, { open: true }))).toEqual({ error: 'Write a comment on the pin first.' });
    expect(pinNoteDraft(pin({ text: 'See this', assetIds: ['as_one'] }))).toEqual({
      error: 'A note keeps words only. Remove the attached images first.'
    });
    const sent: CommentPin = { ...pin({ text: 'Done already' }), sent: { conversationId: 'c1', runId: 'r1', status: 'done' } };
    expect(pinNoteDraft(sent)).toEqual({ error: 'This pin was sent to the AI. Reopen it to save it as a note.' });
  });

  it('rounds the width, and leaves out one a note can’t keep', () => {
    expect(pinNoteDraft(pin({ text: 'Wide' }, { viewport: 1279.6 }))).toMatchObject({ viewportWidth: 1280 });
    expect(pinNoteDraft(pin({ text: 'Narrow' }, { viewport: 120 }))).not.toHaveProperty('viewportWidth');
  });

  it('never shares the pin’s element with the note', () => {
    const p = pin({ text: 'Copy' });
    const draft = pinNoteDraft(p);
    if ('error' in draft) throw new Error(draft.error);
    expect(draft.target).not.toBe(p.target);
  });
});
