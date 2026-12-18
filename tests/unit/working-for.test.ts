/** How long an AI request has been working (#6942): the words, and where the run strip and the canvas say them. */
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

// The renderer's modules, loaded by a path the Node project's type check does not follow.
const load = (path: string) => import(/* @vite-ignore */ path);
const { workingText, WorkingFor } = (await load('../../src/renderer/src/components/WorkingFor')) as {
  workingText: (ms: number) => string | null;
  WorkingFor: (props: { since: number | undefined }) => ReactElement | null;
};

describe('how long an AI request has been working (#6942)', () => {
  it('says nothing for the first half minute, then the time in whole minutes', () => {
    expect(workingText(29_999)).toBeNull();
    expect(workingText(30_000)).toBe('Working for 30 seconds');
    expect(workingText(59_999)).toBe('Working for 30 seconds');
    expect(workingText(60_000)).toBe('Working for 1 minute');
    expect(workingText(179_999)).toBe('Working for 2 minutes');
  });

  it('is shown as soon as it is mounted, outside any live region, and not while nothing is counted', () => {
    const html = renderToStaticMarkup(createElement(WorkingFor, { since: Date.now() - 130_000 }));
    expect(html).toBe('<span class="run-elapsed">Working for 2 minutes</span>');
    expect(renderToStaticMarkup(createElement(WorkingFor, { since: undefined }))).toBe('');
  });
});
