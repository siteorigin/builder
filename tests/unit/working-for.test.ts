/** How long an AI request has been working (#6942): the words, and where the run strip and the canvas say them. */
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The renderer's modules, loaded by a path the Node project's type check does not follow.
const load = (path: string) => import(/* @vite-ignore */ path);
const { workingText, everySecond, WorkingFor } = (await load('../../src/renderer/src/components/WorkingFor')) as {
  workingText: (ms: number) => string | null;
  everySecond: (tick: () => void) => () => void;
  WorkingFor: (props: { since: number | undefined }) => ReactElement | null;
};

describe('how long an AI request has been working (#6942)', () => {
  it('says nothing for the first half minute, then the time in whole minutes', () => {
    expect(workingText(29_999)).toBeNull();
    expect(workingText(30_000)).toBe('Working for 30 seconds');
    expect(workingText(59_999)).toBe('Working for 30 seconds');
    expect(workingText(60_000)).toBe('Working for 1 minute');
    expect(workingText(179_999)).toBe('Working for 2 minutes');
    expect(workingText(600_000)).toBe('Working for 10 minutes');
  });

  it('looks at the clock every second until it is taken away', () => {
    vi.useFakeTimers();
    try {
      const tick = vi.fn();
      const stop = everySecond(tick);
      vi.advanceTimersByTime(3000);
      expect(tick).toHaveBeenCalledTimes(3);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is shown as soon as it is mounted, outside any live region, and not while nothing is counted', () => {
    const html = renderToStaticMarkup(createElement(WorkingFor, { since: Date.now() - 130_000 }));
    expect(html).toBe('<span class="run-elapsed">Working for 2 minutes</span>');
    expect(renderToStaticMarkup(createElement(WorkingFor, { since: undefined }))).toBe('');
  });
});
