import type { PublishStatus } from '@shared/api';

/** What the toolbar calls the live site (#2649). */
export const PUBLISH_STATE_LABELS: Record<PublishStatus['state'], string> = {
  live: 'Live',
  changes: 'Changes not published',
  never: 'Never published'
};

const time = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** When the site was last published, as the toolbar's second line says it: the time today, else the date. */
export function publishedWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return time(d);
  return d.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
  });
}

/**
 * What the toolbar's state says in words (#2649), beside the main button that says what to do: it never repeats the
 * button (Publish changes). A check that failed at the host keeps its word, Live, at every width: the site is up, not
 * as it should be. `short` where there is room for a word alone.
 */
export function publishStateWords(status: { state: PublishStatus['state']; checkFailed?: unknown }, short = false): string {
  if (status.state === 'live' && status.checkFailed) return 'Live, check failed';
  if (status.state === 'live') return 'Live';
  if (status.state === 'changes') return short ? 'Edits' : 'Edits waiting';
  return short ? 'Not published' : 'Not published yet';
}

/**
 * What hovering the state says, and its accessible name: the words it shows first (so it can be asked for by them),
 * then what the check found, the host and the address, and when it was last published.
 */
export function publishStateDetail(status: PublishStatus, now = new Date(), short = false): string {
  const where =
    status.by === 'git'
      ? `Git repository ${status.address}, branch ${status.branch}, which your host builds from`
      : `${status.host}: ${status.address}`;
  const d = status.publishedAt ? new Date(status.publishedAt) : null;
  const day =
    d &&
    (d.toDateString() === now.toDateString()
      ? 'today'
      : `on ${d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}`);
  // Live, check failed says it in its words; with edits waiting, the check still stands and is said.
  const check = status.checkFailed && status.state === 'changes' ? ' The check after the last publish found a problem.' : '';
  return `${publishStateWords(status, short)}.${check} ${where}.${d ? ` Last published ${day} at ${time(d)}.` : ''}`;
}

/**
 * What the toolbar's main button says (#2898): what it does next. Null once the site is up to date at its host: there
 * is nothing to send, and the state beside it (Live) is the whole control.
 */
export type PublishButtonLabel = 'Publish' | 'Publishing…' | 'Publish changes';

/**
 * The toolbar's main button: Publishing… while a publish runs; with no host to publish to in one click, Publish (it
 * opens the dialog); with one, Publish before the first publish there and Publish changes once the site there is behind,
 * both publishing at once; none while it is up to date.
 */
export function publishButtonLabel(
  status: Pick<PublishStatus, 'hostTarget'> | null | undefined,
  running: boolean
): PublishButtonLabel | null {
  if (running) return 'Publishing…';
  if (!status?.hostTarget) return 'Publish';
  // The host's own state: a Git repository published to since says nothing of the host's site.
  const state = status.hostTarget.state;
  return state === 'live' ? null : state === 'never' ? 'Publish' : 'Publish changes';
}

/** When it was last published, as the dialog says it: “today at 08:49”, or the day. */
export function publishedDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? `today at ${time(d)}` : `on ${publishedWhen(iso, now)}`;
}

/** The popover's count of what is worth checking (#2898): one per kind the dialog lists, as its sections are. */
export const worthCheckingText = (n: number): string => (n === 1 ? '1 thing worth checking' : `${n} things worth checking`);

/**
 * When it was published, as the toolbar's popover says it: a moment ago (within a minute either way, for a clock a
 * little off), the time today, else the date and time. Null for a time that can't be read.
 */
export function publishedAgo(iso: string, now = new Date()): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const ago = now.getTime() - d.getTime();
  if (ago >= -60_000 && ago < 60_000) return 'a moment ago';
  return d.toDateString() === now.toDateString()
    ? `today at ${time(d)}`
    : `on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${time(d)}`;
}
