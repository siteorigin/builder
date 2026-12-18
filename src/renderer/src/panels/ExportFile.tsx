import type { ReactNode } from 'react';
import { FolderCode, Globe, TriangleAlert } from 'lucide-react';
import type { ExportFormat } from '@shared/api';
import { Facts } from '../components/ui';
import { ExportPath, splitExportPath } from './ExportPath';

/** What an export is, in words: what it holds and the form it was saved in. A Node.js server is started, not uploaded. */
export function exportKindLabel(kind: 'site' | 'source', format: ExportFormat, server?: boolean): string {
  const what = kind === 'source' ? 'Editable project' : server ? 'Node.js server' : 'Website';
  return format === 'zip' ? `${what} ZIP file` : `${what} folder`;
}

/** When an export finished: the time today, or the date and time on an earlier day. */
export function finishedAt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return time;
  // An export kept from an earlier year says which (#2137).
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}, ${time}`;
}

/**
 * What a control that acts on an export says about it, for aria-describedby: its name with what sets it apart (whether
 * it holds the whole project, whether it still has the website as it is), what it is, whether it holds private notes
 * and where it is, in full. An id with nothing under it is left out by the browser.
 */
export function exportFileDescription(id: string): string {
  return `${id}-title ${id}-kind ${id}-private ${id}-path`;
}

/**
 * One export as the author knows it (#6865), the same just after it finishes and later among Recent exports: what it
 * is (the choice card's mark, and its name), what kind of copy it is, whether it still has the website as it is, when it
 * was made and the folder it is in. What comes with it (its actions, its notes) follows in the same column, so the
 * mark leads every export and the names line up down the list.
 *
 * The controls that act on it are described by it (exportFileDescription).
 */
export function ExportFile({
  id,
  kind,
  format,
  path,
  exportedAt,
  revision,
  publishedOnly,
  privateNotes,
  server,
  holding,
  stale,
  full,
  children
}: {
  id: string;
  kind: 'site' | 'source';
  format: ExportFormat;
  path: string;
  exportedAt?: string;
  revision?: number;
  publishedOnly?: boolean;
  privateNotes?: boolean;
  /** A website exported as a Node.js server. */
  server?: boolean;
  /** A website with the holding page alone (Coming soon or Maintenance). */
  holding?: boolean;
  /** Website changes saved since: said as a warning beside the name, never as one of the facts (#6865). */
  stale?: boolean;
  /**
   * The export just made: its whole path, wrapping at its separators, so it can be selected as one address. Earlier
   * exports say only the folder, on one line from its end, with the whole path as its tooltip.
   */
  full?: boolean;
  children?: ReactNode;
}) {
  const { name } = splitExportPath(path);
  return (
    <div className={`export-file${full ? ' is-full' : ''}`} data-kind={kind}>
      <span className="export-file-mark" aria-hidden="true">
        {kind === 'site' ? <Globe size={16} /> : <FolderCode size={16} />}
      </span>
      <div className="export-file-body">
        <div className="export-file-head export-history-head">
          <span className="export-file-title" id={`${id}-title`}>
            <strong className="export-file-name" id={`${id}-name`} dir="ltr">
              <bdi dir="ltr">{name}</bdi>
            </strong>
            {/* The one thing that tells a handoff from the whole project: a badge on both, so neither reads as the default. */}
            {kind === 'source' && (
              <span className="badge export-file-scope">{publishedOnly ? 'Published content only' : 'Complete project'}</span>
            )}
            {/* A website visitors can't use yet: the holding page answers every address. */}
            {kind === 'site' && holding && <span className="badge export-file-scope">Holding page only</span>}
            {stale && (
              <span className="badge amber export-file-stale">
                <TriangleAlert aria-hidden /> Newer changes not exported
              </span>
            )}
          </span>
          <span className="export-file-facts">
            <Facts>
              <span className="export-file-kind" id={`${id}-kind`}>
                {exportKindLabel(kind, format, server)}
              </span>
              {exportedAt && <time dateTime={exportedAt}>{finishedAt(exportedAt)}</time>}
              {revision !== undefined && `revision ${revision}`}
            </Facts>
            {privateNotes && (
              <span className="badge" id={`${id}-private`}>
                Includes private notes
              </span>
            )}
          </span>
          {full ? <ExportPath path={path} id={`${id}-dir`} /> : <ExportPath path={path} part="dir" id={`${id}-dir`} compact />}
          {/* The whole path, as the controls that act on it describe it: the folder line above may say only part of it. */}
          <span hidden id={`${id}-path`}>
            {path}
          </span>
        </div>
        {children}
      </div>
    </div>
  );
}
