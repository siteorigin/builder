/**
 * What changed in the website since its last publish (#5310), as the toolbar's Edits waiting and the Publish dialog
 * list it: each page and post, read-only, a click away in the editor; then what their pages share, and the website's
 * own code. Something deleted since is said, and leads nowhere; something made a draft again or scheduled still opens. How many pages and posts leave the live site is said above the list.
 */
import './PublishedChangesList.css';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PublishedChanges } from '@shared/api';
import { findEntry, isScheduledEntry } from '@shared/collections';
import { holdingMode } from '@shared/site-visibility';
import { changedParts, removalSummary, type ChangedPartTarget } from '../lib/published-changes';
import { openTaskTarget } from '../lib/project-tasks';
import { openSiteSettings } from '../lib/site-settings';
import { openSiteStyles } from '../lib/actions';
import { flushOpenPost } from '../lib/post-draft';
import { getState, toast, useStore } from '../store';

const BADGES = {
  new: { tone: 'green', word: 'New' },
  draft: { tone: 'amber', word: 'Draft now' },
  scheduled: { tone: 'amber', word: 'Scheduled' },
  removed: { tone: 'red', word: 'Removed' }
} as const;

/** How many lines show before the rest are a click away. */
const SHOWN = 6;

/**
 * Open where a changed part leads, as the editor's own controls for it do, putting away what lists it first (`onOpen`).
 * A post waits for the one being written to be saved: one that can't be keeps the list where it is, and one opened once
 * something else has been asked for meanwhile (another dialog, another project) isn't.
 */
async function openTarget(target: NonNullable<ChangedPartTarget>, onOpen: () => void, shown: () => boolean): Promise<void> {
  const asked = getState();
  // The list clicked is still the one shown: not put away meanwhile (closed and opened again, or a publish begun).
  const still = () => {
    const now = getState();
    return (
      shown() &&
      now.snapshot?.workspaceKey === asked.snapshot?.workspaceKey &&
      now.modal === asked.modal &&
      now.publishOpen === asked.publishOpen
    );
  };
  if (target.kind === 'entry' && asked.post?.entryId !== target.entryId && !(await flushOpenPost())) {
    toast('The post you are writing has text that is not saved yet. See the note above its text.', 'error');
    return;
  }
  if (!still()) return;
  onOpen();
  switch (target.kind) {
    case 'page':
      void openTaskTarget({ kind: 'page', pageId: target.pageId });
      return;
    case 'entry': {
      // From here, the list is put away: only another project or a dialog opened meanwhile stops it.
      const opening = asked.snapshot?.workspaceKey;
      void openTaskTarget(
        { kind: 'entry', entryId: target.entryId },
        () => getState().snapshot?.workspaceKey === opening && !getState().modal
      );
      return;
    }
    case 'site':
      openSiteSettings();
      return;
    case 'redirect':
      // Its Edit button, or its form where that is open already.
      openSiteSettings(null, {
        section: 'site-redirects',
        control: `[data-from="${CSS.escape(target.from)}"] :is(.so-redirect-edit, .so-redirect-form [tabindex="0"])`
      });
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
  // Whether this list is still the one shown: mounted, and not in a tab or panel hidden since.
  const mounted = useRef(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillShown = () => mounted.current && !!section.current?.isConnected && section.current.getClientRects().length > 0;
  // A page or post off the website that the project still holds (a draft again) still opens.
  const state = useStore((s) => s.snapshot?.state);
  const parts = useMemo(
    () =>
      changedParts(changes, {
        page: (id) => !!state && Object.hasOwn(state.pages, id),
        entry: (id) => !!state && !!findEntry(state, id),
        scheduled: (id) => {
          const entry = state && findEntry(state, id)?.entry;
          return !!entry && entry.draft === false && isScheduledEntry(entry);
        }
      }),
    [changes, state]
  );
  const [all, setAll] = useState(false);
  if (!parts.length) return null;
  const shown = all ? parts : parts.slice(0, SHOWN);
  const more = parts.length - shown.length;
  const removals = removalSummary(parts, changes.wasHeld, state && holdingMode(state.site));
  return (
    <section
      ref={section}
      className={`published-changes${className ? ` ${className}` : ''}`}
      aria-labelledby={`${id}-title`}
      data-testid="published-changes"
    >
      <h3 id={`${id}-title`} className="published-changes-title">
        Changed since the last publish <span className="published-changes-count">{parts.length}</span>
      </h3>
      {removals && (
        <p className="published-changes-removals" data-testid="published-removals">
          {removals}
        </p>
      )}
      <ul className="published-changes-list" id={`${id}-list`}>
        {shown.map((p) => (
          <li key={p.key} className="published-changes-item" data-change={p.change} data-key={p.key}>
            {p.target ? (
              <button
                type="button"
                className="link-btn published-changes-name"
                onClick={() => void openTarget(p.target!, onOpen, stillShown)}
              >
                {p.label}
              </button>
            ) : (
              <span className="published-changes-name">{p.label}</span>
            )}
            <span className="published-changes-kind">{p.kind}</span>
            {p.change && <span className={`badge ${BADGES[p.change].tone}`}>{BADGES[p.change].word}</span>}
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
