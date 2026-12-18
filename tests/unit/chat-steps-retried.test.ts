/** A failed step a later step made after all reads as tried again in the turn's steps, unless the turn failed (#6941). */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatActivity } from '@shared/api';
import { RETRIED, Steps } from '../../src/renderer/src/panels/chat/TurnParts';

const refused: ChatActivity = {
  id: 'a1',
  label: 'Adjusting styles',
  status: 'error',
  tool: 'apply_operations',
  detail: 'The change did not pass the site’s checks. None of it was applied.'
};
const made: ChatActivity = { id: 'a2', label: 'Adjusting styles', status: 'done', tool: 'apply_operations' };
const render = (items: ChatActivity[], props: { failed?: boolean; stopped?: boolean } = {}) =>
  renderToStaticMarkup(createElement(Steps, { items, ...props }));

describe('Steps, a change tried again (#6941)', () => {
  it('reads a failed step a later one made as tried again, with no failure marking', () => {
    const html = render([{ ...refused, retriedBy: 'a2' }, made]);
    expect(html).toContain(RETRIED);
    expect(html).toContain('(tried again)');
    expect(html).not.toContain('(failed)');
    expect(html).not.toContain('None of it was applied');
    expect(html).toContain('class="activity retried"');
  });

  it('keeps a failure no later step made marked as failed, saying what kind of problem it was', () => {
    const html = render([refused, made]);
    expect(html).toContain('(failed)');
    expect(html).toContain('None of it was applied');
    expect(html).not.toContain(RETRIED);
  });

  it('keeps a failed turn’s failures marked as failed', () => {
    const html = render([{ ...refused, retriedBy: 'a2' }, made], { failed: true });
    expect(html).toContain('(failed)');
    expect(html).not.toContain(RETRIED);
  });
});
