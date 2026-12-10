/**
 * What changed in the website since its last publish (#5310), as the toolbar's Edits waiting and the Publish dialog
 * list it: each page and post, read-only, a click away in the editor; then what their pages share, and the website's
 * own code. Something removed since is said, and leads nowhere.
 */
import './PublishedChangesList.css';
import { useId, useState } from 'react';
import type { PublishedChanges } from '@shared/api';
import { changedParts, type ChangedPartTarget } from '../lib/published-changes';
import { openTaskTarget } from '../lib/project-tasks';
import { openSiteSettings } from '../lib/site-settings';
import { openSiteStyles } from '../lib/actions';

/** How many lines show before the rest are a click away. */
const SHOWN = 6;

/** Open where a changed part leads, as the editor's own controls for it do. */
function openTarget(target: NonNullable<ChangedPartTarget>): void {
  switch (target.kind) {
    case 'page':
      void openTaskTarget({ kind: 'page', pageId: target.pageId });
      return;
    case 'entry':
      void openTaskTarget({ kind: 'entry', entryId: target.entryId });
      return;
    case 'site':
      openSiteSettings();
      return;
    case 'styles':
      openSiteStyles();
      return;
  }
}

export function PublishedChangesList({
  changes,
  onOpen,
  className
}: {
  changes: PublishedChanges;
  /** Put away what shows the list before the editor goes to a change: the popover, or the dialog. */
  onOpen: () => void;
  className?: string;
}) {
  const id = useId();
  const parts = changedParts(changes);
  const [all, setAll] = useState(false);
  if (!parts.length) return null;
  const shown = all ? parts : parts.slice(0, SHOWN);
  const more = parts.length - shown.length;
  return (
    <section
      className={`published-changes${className ? ` ${className}` : ''}`}
      aria-labelledby={`${id}-title`}
      data-testid="published-changes"
    >
      <h3 id={`${id}-title`} className="published-changes-title">
        Changed since the last publish <span className="published-changes-count">{parts.length}</span>
      </h3>
      <ul className="published-changes-list" id={`${id}-list`}>
        {shown.map((p) => (
          <li key={p.key} className="published-changes-item" data-change={p.change} data-key={p.key}>
            {p.target ? (
              <button
                type="button"
                className="link-btn published-changes-name"
                onClick={() => {
                  const target = p.target!;
                  onOpen();
                  openTarget(target);
                }}
              >
                {p.label}
              </button>
            ) : (
              <span className="published-changes-name">{p.label}</span>
            )}
            <span className="published-changes-kind">{p.kind}</span>
            {p.change && (
              <span className={`badge${p.change === 'removed' ? ' red' : ' green'}`}>{p.change === 'new' ? 'New' : 'Removed'}</span>
            )}
          </li>
        ))}
      </ul>
      {(more > 0 || all) && parts.length > SHOWN && (
        <button
          type="button"
          className="link-btn published-changes-more"
          aria-controls={`${id}-list`}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer' : `Show ${more} more`}
        </button>
      )}
    </section>
  );
}
