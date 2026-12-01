import type { PublishStatus } from '@shared/api';

/** What the toolbar calls the live site (#2649). */
export const PUBLISH_STATE_LABELS: Record<PublishStatus['state'], string> = {
  live: 'Live',
  changes: 'Changes not published',
  never: 'Never published'
};

const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** When the site was last published, as the toolbar's second line says it: the time today, else the date. */
export function publishedWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return time(d);
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** What hovering the state says: the host and the address, and when it was last published. */
export function publishStateDetail(status: PublishStatus, now = new Date()): string {
  const where = status.by === 'git' ? `Git repository ${status.address}, branch ${status.branch}, which your host builds from` : `${status.host}: ${status.address}`;
  const d = status.publishedAt ? new Date(status.publishedAt) : null;
  const day = d && (d.toDateString() === now.toDateString() ? 'today' : `on ${d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}`);
  return `${PUBLISH_STATE_LABELS[status.state]}. ${where}.${d ? ` Last published ${day} at ${time(d)}.` : ''}`;
}

/** What the toolbar's main button says (#2898): what it does next, or that nothing is left to send. */
export type PublishButtonLabel = 'Publish' | 'Publishing…' | 'Publish changes' | 'Published';

/**
 * The toolbar's main button: Publishing… while a publish runs; with no host to publish to in one click, Publish (it
 * opens the dialog); with one, Published once the site is up to date there, else Publish changes, also before the
 * first publish to it.
 */
export function publishButtonLabel(status: Pick<PublishStatus, 'hostTarget'> | null | undefined, running: boolean): PublishButtonLabel {
  if (running) return 'Publishing…';
  if (!status?.hostTarget) return 'Publish';
  // The host's own state: a Git repository published to since says nothing of the host's site.
  return status.hostTarget.state === 'live' ? 'Published' : 'Publish changes';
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
  return d.toDateString() === now.toDateString() ? `today at ${time(d)}` : `on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${time(d)}`;
}
