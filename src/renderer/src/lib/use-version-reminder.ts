import { useEffect, useState } from 'react';
import type { UnversionedWork } from '@shared/api';
import { versionReminder, type VersionReminder } from './version-reminder';

/**
 * The reminder for `work` (#4621) as the clock moves on: a pending one turns due at its time without another change to
 * the project, and when the window comes back (a computer that slept past that time holds its timers back meanwhile).
 * A timer that fires early (the clock was set back) waits again for the rest.
 */
export function useVersionReminder(work: UnversionedWork | null | undefined): VersionReminder | null {
  const [now, setNow] = useState(() => Date.now());
  const reminder = versionReminder(work, now);
  const dueAt = reminder?.dueAt ?? null;
  useEffect(() => {
    if (dueAt === null) return;
    const tick = () => setNow(Date.now());
    // Past the time already (the work came in old, or `now` was read long ago): read the clock now rather than wait.
    const timer = setTimeout(tick, Math.max(0, dueAt - Date.now()));
    const back = () => document.visibilityState === 'visible' && tick();
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', back);
    };
  }, [dueAt, now]);
  return reminder;
}
