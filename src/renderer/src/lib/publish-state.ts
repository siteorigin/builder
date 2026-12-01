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
