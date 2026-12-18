import type { PublishedChanges, PublishStatus } from '@shared/api';
import { SITE_VISIBILITY_LABELS, type HoldingMode } from '@shared/site-visibility';
import { listOf } from './list-of';

/** Where a changed part leads in the editor: a page, a post, Site settings (or a redirect there) or Site styles; or nowhere. */
export type ChangedPartTarget =
  | { kind: 'page'; pageId: string }
  | { kind: 'entry'; entryId: string }
  | { kind: 'site' }
  | { kind: 'redirect'; from: string }
  | { kind: 'styles' }
  | null;

/** One line of what changed since the last publish (#5310): what it is called, whether it is new or gone, and where it leads. */
export interface ChangedPart {
  key: string;
  label: string;
  /** What it is, when the name alone doesn't say: a page, a post, a component. */
  kind: string;
  /** New to the website, gone from it, or taken off it as a draft or until its scheduled time (which can still be opened). */
  change?: 'new' | 'removed' | 'draft' | 'scheduled';
  target: ChangedPartTarget;
}

const named = (title: string, fallback: string) => title.trim() || fallback;

/** Whether the project still holds a page or post gone from the website: a draft or scheduled, rather than deleted. */
export interface StillThere {
  page: (id: string) => boolean;
  entry: (id: string) => boolean;
  /** A post held that is out of drafts, waiting for its time (#5504). */
  scheduled?: (id: string) => boolean;
}

const NOWHERE: StillThere = { page: () => false, entry: () => false };

/**
 * What changed in the website since its last publish, a line each (#5310): the old addresses taken over from their
 * redirects, its pages, then its posts, then what their pages share, then its hand-written files. Something deleted leads nowhere; one made a draft again still opens.
 */
export function changedParts(changes: PublishedChanges, there: StillThere = NOWHERE): ChangedPart[] {
  const change = (p: { added?: true; removed?: true }, kept = false) =>
    p.removed ? { change: kept ? ('draft' as const) : ('removed' as const) } : p.added ? { change: 'new' as const } : {};
  const out: ChangedPart[] = [];
  // An address taken over from its redirect leads (#6014): it follows from an edit that doesn't say so.
  for (const part of changes.shared)
    if (part.kind === 'address')
      out.push({
        key: `address:${part.route}`,
        label: part.route,
        kind: `Visitors see ${part.name} here, not its redirect`,
        target: { kind: 'redirect', from: part.route }
      });
  for (const p of changes.pages) {
    const kept = !!p.removed && there.page(p.id);
    out.push({
      key: `page:${p.id}`,
      label: named(p.title, 'Untitled page'),
      kind: 'Page',
      ...change(p, kept),
      target: p.removed && !kept ? null : { kind: 'page', pageId: p.id }
    });
  }
  for (const e of changes.entries) {
    const kept = !!e.removed && there.entry(e.id);
    out.push({
      key: `entry:${e.id}`,
      label: named(e.title, 'Untitled post'),
      kind: 'Post',
      ...(kept && there.scheduled?.(e.id) ? { change: 'scheduled' as const } : change(e, kept)),
      target: e.removed && !kept ? null : { kind: 'entry', entryId: e.id }
    });
  }
  for (const part of changes.shared) {
    switch (part.kind) {
      case 'site':
        out.push({ key: 'site', label: 'Site settings', kind: 'Settings', target: { kind: 'site' } });
        break;
      case 'styles':
        out.push({ key: 'styles', label: 'Site styles', kind: 'Styles', target: { kind: 'styles' } });
        break;
      case 'header':
        out.push({ key: 'header', label: 'Header', kind: 'Shared', target: null });
        break;
      case 'footer':
        out.push({ key: 'footer', label: 'Footer', kind: 'Shared', target: null });
        break;
      case 'media':
        out.push({ key: 'media', label: 'Media library', kind: 'Media', target: null });
        break;
      case 'component':
        out.push({ key: `component:${part.id}`, label: named(part.name, 'Untitled component'), kind: 'Component', target: null });
        break;
      case 'collection':
        out.push({
          key: `collection:${part.id}`,
          label: named(part.name, 'Untitled collection'),
          kind: 'Collection settings',
          target: null
        });
        break;
      case 'address':
        // Said first, above.
        break;
      case 'endpoint':
        out.push({ key: `endpoint:${part.route}`, label: part.route, kind: 'API endpoint', ...change(part), target: null });
        break;
    }
  }
  if (changes.authored) out.push({ key: 'authored', label: 'Code files', kind: 'Code', target: null });
  return out;
}

const REMOVALS = [
  ['draft', 'draft'],
  ['scheduled', 'scheduled'],
  ['removed', 'deleted']
] as const;

/**
 * How many pages and posts the next publish takes off the live site, and why, said above the list so none waits behind
 * its cutoff (#6976); or that all of them go, the site being in Coming soon or Maintenance now (`holding`). Null with
 * none, or when the last publish delivered only the holding page (`wasHeld`): visitors never had them.
 */
export function removalSummary(parts: readonly ChangedPart[], wasHeld?: boolean, holding?: HoldingMode | null): string | null {
  if (wasHeld) return null;
  if (holding) return `Publishing replaces every page and post on the live site with the ${SITE_VISIBILITY_LABELS[holding]} page.`;
  const counted = REMOVALS.flatMap(([change, word]) =>
    (['page', 'post'] as const).flatMap((noun) => {
      const prefix = noun === 'page' ? 'page:' : 'entry:';
      const n = parts.filter((p) => p.change === change && p.key.startsWith(prefix)).length;
      return n ? [`${n} ${word} ${noun}${n === 1 ? '' : 's'}`] : [];
    })
  );
  return counted.length ? `Publishing removes from the live site: ${listOf(counted)}.` : null;
}

/**
 * The target the toolbar's state speaks of (#5310): the host's, when one is bound (the project publishes there in one
 * click), else the one published to last (a Git repository). Null with none bound.
 */
export function shownPublishTarget(
  status: PublishStatus | null | undefined
): (Pick<PublishStatus, 'state' | 'host' | 'publishedAt' | 'changes' | 'history'> & { by: 'host' | 'git' }) | null {
  if (!status) return null;
  const host = status.hostTarget;
  if (host)
    return { state: host.state, by: 'host', host: host.host, publishedAt: host.publishedAt, changes: host.changes, history: host.history };
  return {
    state: status.state,
    by: status.by,
    host: status.host,
    publishedAt: status.publishedAt,
    changes: status.changes,
    history: status.history
  };
}
