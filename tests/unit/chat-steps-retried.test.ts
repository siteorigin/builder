/** A failed step a later step made after all reads as tried again in the turn's steps, unless the turn failed (#6941). */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatActivity } from '@shared/api';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const TURN_PARTS = '../../src/renderer/src/panels/chat/TurnParts';
type StepsProps = { items: ChatActivity[]; failed?: boolean; stopped?: boolean };
let RETRIED: string;
let Steps: FunctionComponent<StepsProps>;
let shownDetail: (a: ChatActivity, failed?: boolean, stopped?: boolean) => string | undefined;

beforeAll(async () => {
  ({ RETRIED, Steps, shownDetail } = (await import(/* @vite-ignore */ TURN_PARTS)) as {
    RETRIED: typeof RETRIED;
    Steps: typeof Steps;
    shownDetail: typeof shownDetail;
  });
});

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
    expect(html).toContain('<span class="sr-only"> (tried again)</span>');
    // The retry icon, not the warning, and hidden from assistive technology like every step's icon.
    expect(html).toMatch(/<span class="activity-icon" aria-hidden="true"><svg[^>]*lucide-rotate-cw/);
    expect(html).not.toContain('lucide-triangle-alert');
  });

  it('keeps a failure no later step made marked as failed, saying what kind of problem it was', () => {
    const html = render([refused, made]);
    expect(html).toContain('(failed)');
    expect(html).toContain('None of it was applied');
    expect(html).toContain('lucide-triangle-alert');
    expect(html).not.toContain(RETRIED);
  });

  it('keeps a failed turn’s failures marked as failed', () => {
    const html = render([{ ...refused, retriedBy: 'a2' }, made], { failed: true });
    expect(html).toContain('(failed)');
    expect(html).toMatch(/<svg[^>]*lucide-circle-alert[^>]*class="[^"]*bad|<svg[^>]*class="[^"]*lucide-circle-alert[^"]*bad/);
    expect(html).not.toContain(RETRIED);
  });

  it('keeps a stopped turn’s failures as they were', () => {
    const html = render([{ ...refused, retriedBy: 'a2' }, made], { stopped: true });
    expect(html).toContain('(failed)');
    expect(html).not.toContain(RETRIED);
  });

  it('shows the tried-again line where transcript Find looks for it', () => {
    expect(shownDetail({ ...refused, retriedBy: 'a2' })).toBe(RETRIED);
    expect(shownDetail({ ...refused, retriedBy: 'a2' }, true)).toBe(refused.detail);
    expect(shownDetail({ ...refused, retriedBy: 'a2' }, false, true)).toBe(refused.detail);
    expect(shownDetail(refused)).toBe(refused.detail);
  });
});
