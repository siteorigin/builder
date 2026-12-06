/**
 * The copied component attached to an AI chat message (#3476), as the composer keeps it: one per conversation's unsent
 * message, sent with that message alone by its ID, and left attached when another was attached while it was sending.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { chatContextFor, composerScope } from '../../src/renderer/src/lib/chatTarget';
import { unsentDrafts } from '../../src/renderer/src/lib/chatDrafts';
import { afterSendCopy, attachedCopyFor, moveAttachedCopy, withAttachedCopy } from '../../src/renderer/src/lib/chatCopiedComponent';

describe('a copied component attached to an unsent message', () => {
  const card = { definitionId: 'def_card', label: 'Promo Card' };

  it('belongs to its conversation, is replaced or removed, and is kept once it is the same', () => {
    const one = withAttachedCopy({}, 'c1', card);
    expect(attachedCopyFor(one, 'c1')).toEqual(card);
    expect(attachedCopyFor(one, 'c2')).toBeNull();
    expect(attachedCopyFor(one, null)).toBeNull();
    expect(withAttachedCopy(one, 'c1', { ...card })).toBe(one);
    expect(attachedCopyFor(withAttachedCopy(one, 'c1', { definitionId: 'def_other', label: 'Other' }), 'c1')).toEqual({
      definitionId: 'def_other',
      label: 'Other'
    });
    expect(withAttachedCopy(one, 'c1', null)).toEqual({});
    expect(withAttachedCopy(one, 'c1', { definitionId: 'def_card', label: 'Renamed' })).toEqual({
      c1: { definitionId: 'def_card', label: 'Renamed' }
    });
  });

  it('moves with the message to a new conversation', () => {
    const one = withAttachedCopy({}, 'c1', card);
    expect(moveAttachedCopy(one, 'c1', 'c2')).toEqual({ c2: card });
    expect(moveAttachedCopy(one, 'c3', 'c2')).toBe(one);
    expect(moveAttachedCopy(one, 'c1', 'c1')).toBe(one);
  });

  it('lists a draft with only a copied component as one not sent yet', () => {
    expect(unsentDrafts({}, [], 'c2', {}, {}, withAttachedCopy({}, 'c1', card))).toEqual([{ id: 'c1', text: '', images: 1 }]);
    expect(unsentDrafts({}, ['c1'], 'c2', {}, {}, withAttachedCopy({}, 'c1', card))).toEqual([]);
  });

  it('leaves the message once it is sent, unless another was attached meanwhile', () => {
    const one = withAttachedCopy({}, 'c1', card);
    expect(afterSendCopy(one, 'c1', card)).toEqual({});
    expect(afterSendCopy(one, 'c1', undefined)).toBe(one);
    expect(afterSendCopy(one, 'c1', { definitionId: 'def_older', label: 'Older' })).toBe(one);
  });

  it('goes with the message by its ID, and nothing goes when none is attached', () => {
    const state = createStarterState('business', 'Test', false);
    const scope = composerScope(state, {
      pageId: state.site.homePageId,
      selection: null,
      definitionMode: null,
      writer: false,
      seo: null,
      post: null,
      template: null
    });
    const enabled = { page: true, scope: 'page' as const };
    expect(chatContextFor(state, scope, { enabled, viewport: 1280, copiedComponent: card }).copiedComponent).toEqual(card);
    expect(chatContextFor(state, scope, { enabled, viewport: 1280, copiedComponent: card, ask: true }).copiedComponent).toEqual(card);
    expect(chatContextFor(state, scope, { enabled, viewport: 1280, copiedComponent: null })).not.toHaveProperty('copiedComponent');
    expect(chatContextFor(state, scope, { enabled, viewport: 1280 })).not.toHaveProperty('copiedComponent');
  });
});
