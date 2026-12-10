import type { PublishedChanges, PublishStatus } from '@shared/api';

/** Where a changed part of the website leads in the editor: a page, a post, Site settings or Site styles; or nowhere. */
export type ChangedPartTarget =
  { kind: 'page'; pageId: string } | { kind: 'entry'; entryId: string } | { kind: 'site' } | { kind: 'styles' } | null;

/** One line of what changed since the last publish (#5310): what it is called, whether it is new or gone, and where it leads. */
export interface ChangedPart {
  key: string;
  label: string;
  /** What it is, when the name alone doesn't say: a page, a post, a component. */
  kind: string;
  change?: 'new' | 'removed';
  target: ChangedPartTarget;
}

const named = (title: string, fallback: string) => title.trim() || fallback;

/**
 * What changed in the website since its last publish, a line each (#5310): its pages, then its posts, then what their
 * pages share, then its hand-written files. Something removed leads nowhere: it is gone from the website.
 */
export function changedParts(changes: PublishedChanges): ChangedPart[] {
  const change = (p: { added?: true; removed?: true }) =>
    p.removed ? { change: 'removed' as const } : p.added ? { change: 'new' as const } : {};
  const out: ChangedPart[] = [];
  for (const p of changes.pages)
    out.push({
      key: `page:${p.id}`,
      label: named(p.title, 'Untitled page'),
      kind: 'Page',
      ...change(p),
      target: p.removed ? null : { kind: 'page', pageId: p.id }
    });
  for (const e of changes.entries)
    out.push({
      key: `entry:${e.id}`,
      label: named(e.title, 'Untitled post'),
      kind: 'Post',
      ...change(e),
      target: e.removed ? null : { kind: 'entry', entryId: e.id }
    });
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
      case 'endpoint':
        out.push({ key: `endpoint:${part.route}`, label: part.route, kind: 'API endpoint', ...change(part), target: null });
        break;
    }
  }
  if (changes.authored) out.push({ key: 'authored', label: 'Code files', kind: 'Code', target: null });
  return out;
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
