/**
 * Scheduled times (#5504) followed while a view shows them: what says a post is scheduled, counts it or says it is due
 * is worked out again once its time comes, with nothing edited meanwhile.
 */
import { useEffect, useState } from 'react';
import { nextScheduledTime } from '@shared/generation-day';
import { useStore } from '../store';

/** The longest one wait runs at once: a time further off is waited for again. */
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/** A number that changes once `at` (ms) has come, for a memo's dependencies; never for a time come already, or none. */
export function useTickAt(at: number | undefined): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (at === undefined || at <= Date.now()) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(at - Date.now() + 1, WAIT_MAX_MS));
    return () => clearTimeout(timer);
  }, [at, tick]);
  return tick;
}

/** A number that changes each time one of the open project's scheduled entries' times comes. */
export function useScheduleTick(): number {
  return useTickAt(useStore((s) => (s.snapshot ? nextScheduledTime(s.snapshot.state) : undefined)));
}
