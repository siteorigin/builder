/**
 * The open project's next scheduled time (#5504), followed while a view shows it: what says a post is scheduled, counts
 * it or says it is due is worked out again once that time comes, with nothing edited meanwhile.
 */
import { useEffect, useState } from 'react';
import { nextScheduledTime } from '@shared/generation-day';
import { useStore } from '../store';

/** The longest one wait runs at once: a time further off is waited for again. */
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/** A number that changes each time one of the open project's scheduled entries' times comes: for a memo's dependencies. */
export function useScheduleTick(): number {
  const next = useStore((s) => (s.snapshot ? nextScheduledTime(s.snapshot.state) : undefined));
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(Math.max(next - Date.now(), 0) + 1, WAIT_MAX_MS));
    return () => clearTimeout(timer);
  }, [next, tick]);
  return tick;
}
