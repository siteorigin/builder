import './WorkingFor.css';
import { useSyncExternalStore } from 'react';
import { useStore } from '../store';

/** How long a request works before it says so: most are done by then. */
const SAY_AFTER_MS = 30_000;

/** How long a request has worked, as it is said (#6942), or null while it is too soon to say. */
export function workingText(ms: number): string | null {
  if (ms < SAY_AFTER_MS) return null;
  const minutes = Math.floor(ms / 60_000);
  if (!minutes) return 'Working for 30 seconds';
  return `Working for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Looks at the clock every second; only a change of words renders again. */
export function everySecond(tick: () => void) {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

/**
 * The line under what a run is doing that says how long it has worked (#6942). It is never in a live region: the time
 * changes by itself, and is not news each time.
 */
export function WorkingFor({ since }: { since: number | undefined }) {
  const read = () => (since === undefined ? null : workingText(Date.now() - since));
  const text = useSyncExternalStore(everySecond, read, read);
  return text ? <span className="run-elapsed">{text}</span> : null;
}

/** WorkingFor for one of this app's own requests, by its ID: none while it waits, or once it is stopping. */
export function RunWorkingFor({ runId }: { runId: string | null | undefined }) {
  const since = useStore((s) => (runId ? s.aiRuns?.[runId]?.workingSince : undefined));
  return <WorkingFor since={since} />;
}
