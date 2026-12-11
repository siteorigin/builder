/**
 * Scheduled times (#5504) followed while a view shows them: what says a post is scheduled, counts it or says it is due
 * is worked out again once its time comes, with nothing edited meanwhile.
 */
import { useEffect, useRef, useState } from 'react';
import { nextScheduledTime, scheduleClock } from '@shared/generation-day';
import { useStore } from '../store';

/** The longest one wait runs at once: a time further off is waited for again. */
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * Draw the component again once `at` (ms) has come: at once when it came before the component could wait for it (as
 * it was drawn), never twice for the same time.
 */
export function useTickAt(at: number | undefined): void {
  const [tick, setTick] = useState(0);
  const passed = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (at === undefined || passed.current === at) return;
    const timer = setTimeout(
      () => {
        if (Date.now() >= at) passed.current = at;
        setTick((n) => n + 1);
      },
      Math.min(Math.max(at - Date.now(), 0) + 1, WAIT_MAX_MS)
    );
    return () => clearTimeout(timer);
  }, [at, tick]);
}

/**
 * Which of the open project's scheduled entries are on the website as the component is drawn (scheduleClock), for a
 * memo's dependencies: it is drawn again at the next one's time, and any drawing after it says so.
 */
export function useScheduleTick(): string {
  const state = useStore((s) => s.snapshot?.state);
  const now = Date.now();
  useTickAt(state ? nextScheduledTime(state, now) : undefined);
  return state ? scheduleClock(state, now) : '';
}
