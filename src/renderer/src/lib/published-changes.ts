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
  /** New to the website, gone from it, or taken off it as a draft again (which can still be opened). */
  change?: 'new' | 'removed' | 'draft';
  target: ChangedPartTarget;
}

const named = (title: string, fallback: string) => title.trim() || fallback;

/** Whether the project still holds a page or post gone from the website: a draft again, rather than deleted. */
export interface StillThere {
  page: (id: string) => boolean;
  entry: (id: string) => boolean;
}

const NOWHERE: StillThere = { page: () => false, entry: () => false };

/**
 * What changed in the website since its last publish, a line each (#5310): its pages, then its posts, then what their
 * pages share, then its hand-written files. Something deleted leads nowhere; one made a draft again still opens.
 */
export function changedParts(changes: PublishedChanges, there: StillThere = NOWHERE): ChangedPart[] {
  const change = (p: { added?: true; removed?: true }, kept = false) =>
    p.removed ? { change: kept ? ('draft' as const) : ('removed' as const) } : p.added ? { change: 'new' as const } : {};
  const out: ChangedPart[] = [];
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
      ...change(e, kept),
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
