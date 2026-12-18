/**
 * The WordPress migration scorecard (#5783), in Project health while the project has a WordPress import's record its
 * author has not dismissed: how many of the addresses the import found are served at the same address, sent on by a
 * redirect, or lost, as the website would be published now (generator/migration-parity), and each one with where it
 * leads or why it leads nowhere. An unmapped one whose page or post is on the website elsewhere gets its redirect from
 * here, alone or with all the others (#5795, generator/migration-redirects); any other is settled in Redirects, opened at
 * it. The ones that open something other than what was imported for them can be read together, from the notice that
 * counts them (#6989). Then how the search settings it brought stand (./MigrationCoverage), and what the import could not bring of its
 * posts and pages (MigrationCleanup, #5797). Dismissing it puts it away, nothing else, with an Undo in the dialog's
 * footer; a later import brings it back. Read-only, it is read and not dismissed; a live session's guest never has it.
 */
import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CircleCheck, TriangleAlert } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import type { MigrationCleanupRow, MigrationUrlKind } from '@shared/wordpress-migration';
import type { EditOperation } from '@shared/ops';
import { isExternalRedirect } from '@shared/redirects';
import { siteMount } from '@shared/public-url';
import { holdingMode } from '@shared/site-visibility';
import {
  importedItem,
  migrationParity,
  type ExpectedItem,
  type MigrationParity,
  type ParityOutcome,
  type ParityRow
} from '@generator/migration-parity';
import { migrationRedirects, migrationRedirectWay, type MigrationRedirectHeld } from '@generator/migration-redirects';
import { api, commitOps, getState, trackHistory, useStore } from '../../store';
import { viewRole } from '../../lib/remote-session';
import { openSiteSettings, siteSettingsGroups } from '../../lib/site-settings';
import { useScheduleTick } from '../../lib/schedule-tick';
import { Segmented } from '../../components/ui';
import type { MigrationSeo } from '../../lib/migration-seo';
import { MigrationCleanup, type CleanupLeaving } from './MigrationCleanup';
import { MigrationCoverage } from './MigrationCoverage';
import { HealthRow, ShowMore, useRowBatches } from './parts';

/** The scorecard of `state`, worked out once for it and for which scheduled entries are on the website, or null with none to show. */
export function useMigrationParity(state: ProjectState | null): MigrationParity | null {
  const host = useStore((s) => !viewRole(s));
  const clock = useScheduleTick();
  return useMemo(() => (state && host ? migrationParity(state) : null), [state, host, clock]);
}

const OUTCOME_NAMES: Record<ParityOutcome, string> = { unmapped: 'Unmapped', redirected: 'Redirected', matched: 'Matched 1:1' };
const KIND_NAMES: Record<MigrationUrlKind, string> = {
  post: 'Post',
  page: 'Page',
  category: 'Category',
  tag: 'Tag',
  term: 'Term',
  author: 'Author',
  feed: 'Feed',
  redirection: 'Redirection rule'
};

/** What a change did, with its Undo, said in the dialog's footer. */
type Said = (text: string, undo?: () => void) => void;

/**
 * Make a change of the scorecard's and say what it did, or answer false when it was refused (commitOps says why). Its
 * Undo takes back that one History step, as an unused style's removal does: “Undoing…” while it runs, then `undone`.
 */
async function change(said: Said, ops: EditOperation[], label: string, done: string, undone: string, revision?: number): Promise<boolean> {
  const r = await commitOps(ops, label, undefined, revision);
  if (!r?.ok) return false;
  const { entryId, workspaceKey } = r;
  if (!workspaceKey || getState().snapshot?.workspaceKey !== workspaceKey) return true;
  const undo = entryId
    ? async () => {
        said('Undoing…');
        const res = await trackHistory(() => api.project.undoEntry(entryId, workspaceKey)).catch(() => null);
        if (getState().snapshot?.workspaceKey !== workspaceKey) return;
        said(res?.ok ? undone : (res?.error?.message ?? 'That change could not be undone.'));
      }
    : undefined;
  said(done, undo && (() => void undo()));
  return true;
}

/** Put the scorecard away. */
const dismiss = (said: Said) =>
  change(
    said,
    [{ type: 'wordpressMigration.manage', action: 'dismiss' }],
    'Dismiss WordPress migration scorecard',
    'WordPress migration scorecard dismissed. Your content and redirects are unchanged.',
    'The WordPress migration scorecard is back.'
  );

/** Open Redirects at what settles `from` by hand: the redirect kept for it, a new one from it, or else its list. */
function settleInRedirects(from: string) {
  const state = getState().snapshot?.state;
  if (!state) return;
  const { kept, add } = migrationRedirectWay(state, from);
  openSiteSettings(null, {
    section: 'site-redirects',
    control:
      kept !== undefined
        ? `[data-from="${CSS.escape(kept)}"] :is(.so-redirect-edit, .so-redirect-form [tabindex="0"])`
        : add !== undefined
          ? '.so-redirect-form.is-new input'
          : ['#site-redirects-add:not(:disabled)', '#site-redirects-test'],
    ...(add !== undefined ? { add } : {})
  });
}

export function WordpressMigration({
  parity,
  seo,
  seoUpdating,
  cleanup,
  readOnly,
  focusOnOpen,
  said,
  settling,
  leaving
}: {
  parity: MigrationParity;
  /** How the search settings it brought stand: null with none to show, undefined until they are worked out. */
  seo: MigrationSeo | null | undefined;
  seoUpdating: boolean;
  /** What the imports could not bring, done and to do (useMigrationCleanup). */
  cleanup: MigrationCleanupRow[];
  readOnly: boolean;
  focusOnOpen: boolean;
  /** What dismissing it did, with its Undo, said in the dialog's footer. */
  said: Said;
  /** The row whose button goes with the change being made, by its place in the list, for focus to go on from; null when it stays. */
  settling: (at: number | null) => void;
  /** Where focus goes on from when a cleanup item is marked, or back to when its Undo returns it. */
  leaving: CleanupLeaving;
}) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const batches = useRowBatches();
  const [busy, setBusy] = useState(false);
  // The list chosen; until one is, the first with an address in it, what to put right before the rest.
  const [chosen, setChosen] = useState<ParityOutcome | null>(null);
  // Or, from the notice, the ones that open something else, from whichever list (#6989).
  const [asked, setAsked] = useState(false);
  // Where Redirects is offered: not with the design locked (Content mode).
  const redirects = useStore((s) => siteSettingsGroups(s).includes('redirects'));
  // Likewise Site details, where the Public URL a feed waits for is set.
  const details = useStore((s) => siteSettingsGroups(s).includes('details'));
  const held = useStore((s) => !!s.snapshot && !!holdingMode(s.snapshot.state.site));
  const when = held ? 'once it is public' : 'as you would publish it now';
  const { counts, rows } = parity;
  const total = rows.length;
  const shown = chosen ?? (counts.unmapped ? 'unmapped' : counts.redirected ? 'redirected' : 'matched');
  // With none left to show, the lists are back.
  if (asked && !parity.replaced) setAsked(false);
  const replacedOnly = asked && parity.replaced > 0;
  const key = replacedOnly ? 'replaced' : shown;
  const list = useMemo(() => rows.filter((r) => (replacedOnly ? r.expected : r.outcome === shown)), [rows, shown, replacedOnly]);
  const limit = batches.limit(key);
  // The notice goes once nothing is replaced: focus on its button goes on to the chosen list.
  const replacedButton = useCallback((button: HTMLButtonElement) => {
    return () => {
      if (document.activeElement !== button) return;
      queueMicrotask(() => {
        if (!button.isConnected) section.current?.querySelector<HTMLElement>('.migration-bar [role="radio"][tabindex="0"]')?.focus();
      });
    };
  }, []);
  const snapshot = useStore((s) => s.snapshot);
  const state = snapshot?.state;
  // What can be added from here, with Redirects to undo or change it in: as the project is, which `parity` was read from.
  const acts = redirects && !readOnly;
  const plan = useMemo(() => (state && acts ? migrationRedirects(state, parity) : null), [state, acts, parity]);
  const known = plan?.ops.size ?? 0;
  const mount = state ? siteMount(state.site) : '';
  const add = async (ops: EditOperation[], at: number, done: string) => {
    if (busy || !ops.length) return;
    const pressed = document.activeElement;
    setBusy(true);
    settling(at);
    const many = ops.length > 1;
    try {
      // Against the project the list was worked out from: one changed since is looked at again, never added to unseen.
      const ok = await change(
        said,
        ops,
        many ? 'Add redirects for WordPress URLs' : 'Add redirect',
        done,
        many ? 'Those redirects are gone, so their URLs are unmapped again.' : 'That redirect is gone, so its URL is unmapped again.',
        snapshot?.revision
      );
      // Refused, or the author has moved on while it saved: focus stays where it is.
      const now = document.activeElement;
      if (!ok || (now && now !== pressed && now !== document.body && !now.closest('.health-summary'))) settling(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      ref={section}
      className={`health-group wordpress-migration ${counts.unmapped || parity.unverified || parity.replaced || seo?.counts.attention || cleanup.some((r) => !r.resolved) ? 'warn' : 'quiet'}`}
      aria-labelledby={`${id}-head`}
      data-group="wordpress-migration"
    >
      <div className="health-group-head">
        <h3 id={`${id}-head`} tabIndex={-1} data-autofocus={focusOnOpen || undefined}>
          WordPress migration
        </h3>
        {!readOnly && (
          <button
            className="btn btn-sm"
            aria-label="Dismiss the WordPress migration scorecard"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void dismiss(said).finally(() => setBusy(false));
            }}
          >
            Dismiss
          </button>
        )}
      </div>
      <h4 id={`${id}-urls`}>{parity.imports === 1 ? 'URLs found in this import' : `URLs found in these ${parity.imports} imports`}</h4>
      {parity.unverified > 0 && (
        // Items whose old URL was never known (#6154): none of the counts below can say it works.
        <p className="health-note" data-testid="migration-unverified">
          {`${parity.unverified.toLocaleString('en')} imported ${parity.unverified === 1 ? 'item’s old URL is' : 'items’ old URLs are'} unverified and not counted here: the database didn’t say where the old site put ${parity.unverified === 1 ? 'its post type' : 'their post types'}. Once you know ${parity.unverified === 1 ? 'it' : 'them'}, add a redirect in Redirects to keep ${parity.unverified === 1 ? 'it' : 'them'} working.`}
        </p>
      )}
      {total === 0 ? (
        <p className="health-note">The import named none of the old site’s URLs.</p>
      ) : (
        <>
          <p className="health-note">
            {counts.unmapped
              ? `${(total - counts.unmapped).toLocaleString('en')} of ${total.toLocaleString('en')} ${total === 1 ? 'URL works' : 'URLs work'} on the website ${when}. Visitors to an unmapped one would not find what was there.`
              : `${total === 1 ? 'The URL works' : `All ${total.toLocaleString('en')} URLs work`} on the website ${when}.`}
          </p>
          {parity.replaced > 0 && (
            // Working, but not with what was imported for them (#6100): fine when meant, so said, not counted as lost.
            <div className="migration-known" data-testid="migration-replaced">
              <p className="health-note">
                {`${total === 1 ? 'It opens' : parity.replaced === 1 ? 'One of them opens' : `${parity.replaced.toLocaleString('en')} of them open`} something other than the page or post imported for ${parity.replaced === 1 ? 'it' : 'each'}. That is fine if you meant to replace what was there; otherwise, each says where its original is now.`}
              </p>
              <button ref={replacedButton} className="btn btn-sm" onClick={() => setAsked(!replacedOnly)}>
                {replacedOnly ? 'Back to URL lists' : parity.replaced === 1 ? 'Show affected URL' : 'Show affected URLs'}
              </button>
            </div>
          )}
          <div className="migration-bar">
            <Segmented<ParityOutcome>
              radio
              labelledBy={`${id}-urls`}
              value={replacedOnly ? null : shown}
              onChange={(o) => {
                setAsked(false);
                setChosen(o);
              }}
              options={(['unmapped', 'redirected', 'matched'] as const).map((o) => ({
                value: o,
                label: (
                  <>
                    {OUTCOME_NAMES[o]} <span className="migration-count">{counts[o].toLocaleString('en')}</span>
                  </>
                )
              }))}
            />
            {redirects && (
              <button
                className="btn btn-sm"
                // Read-only, Redirects offers nothing to add: its tester takes focus.
                onClick={() =>
                  openSiteSettings(null, {
                    section: 'site-redirects',
                    control: ['#site-redirects-add:not(:disabled)', '#site-redirects-test']
                  })
                }
              >
                Go to Redirects
              </button>
            )}
          </div>
          {!replacedOnly && shown === 'unmapped' && known > 0 && (
            <div className="migration-known">
              <p className="health-note">
                {known === 1
                  ? 'One of them was a page or post that is on the website at another address now. A permanent redirect (301) sends its visitors there.'
                  : `${known.toLocaleString('en')} of them were pages or posts that are on the website at other addresses now. Permanent redirects (301) send their visitors there.`}
              </p>
              {known > 1 && (
                <button
                  className="btn btn-sm btn-primary"
                  aria-disabled={busy || undefined}
                  onClick={() => void add([...plan!.ops.values()], 0, `Added ${known.toLocaleString('en')} permanent redirects.`)}
                >
                  Add {known.toLocaleString('en')} redirects
                </button>
              )}
            </div>
          )}
          {list.length === 0 ? (
            <p className="health-note">{EMPTY[shown]}</p>
          ) : (
            <ul className="health-list" aria-label={replacedOnly ? 'URLs that open something else' : OUTCOME_NAMES[shown]}>
              {list.slice(0, limit).map((r, i) => {
                const op = plan?.ops.get(r.from);
                return (
                  <UrlRow
                    key={r.from}
                    row={r}
                    details={details}
                    readOnly={readOnly}
                    imported={state && r.reason === 'none' ? importedItem(state, mount, r.url) : undefined}
                    held={plan?.held.get(r.from)}
                    busy={busy}
                    onAdd={op && (() => void add([op], i, `Added a permanent redirect from ${r.from}.`))}
                    onSettle={acts ? () => settleInRedirects(r.from) : undefined}
                  />
                );
              })}
              {list.length > limit && (
                <ShowMore
                  label="Show more URLs"
                  shown={limit}
                  total={list.length}
                  onMore={() => batches.more(key, () => section.current?.querySelectorAll<HTMLElement>('.health-row')[limit])}
                />
              )}
            </ul>
          )}
        </>
      )}
      {seo !== null && <MigrationCoverage coverage={seo ?? null} updating={seoUpdating} />}
      <MigrationCleanup rows={cleanup} readOnly={readOnly} said={said} leaving={leaving} />
    </section>
  );
}

const EMPTY: Record<ParityOutcome, string> = {
  unmapped: 'No URL is unmapped.',
  redirected: 'No URL is redirected.',
  matched: 'No URL is at the same address.'
};

/** One address: what it was, with where it leads, or why it leads nowhere. */
function UrlRow({
  row: r,
  details,
  readOnly,
  imported,
  held,
  busy,
  onAdd,
  onSettle
}: {
  row: ParityRow;
  details: boolean;
  readOnly: boolean;
  /** For one with nothing at its address: the page or post it was imported for, as the project has it now. */
  imported?: ExpectedItem;
  /** Why that item's redirect is not offered, though it is on the website. */
  held?: MigrationRedirectHeld;
  busy: boolean;
  /** Add its redirect, when where it goes is known. */
  onAdd?: () => void;
  /** Settle it by hand in Redirects, where that is offered. */
  onSettle?: () => void;
}) {
  // A redirect to the feed is right already, and waits for the feed.
  const settles = r.outcome === 'unmapped' && r.reason !== 'feed-url' && r.reason !== 'feed-entries';
  return (
    <HealthRow
      tone={r.outcome === 'unmapped' || r.expected ? 'warn' : 'quiet'}
      icon={
        r.outcome === 'unmapped' ? (
          <TriangleAlert />
        ) : r.outcome === 'redirected' ? (
          <ArrowRight className="migration-go" />
        ) : (
          <CircleCheck />
        )
      }
      item={`migration-url:${r.from}`}
      actions={
        r.reason === 'feed-url' && details ? (
          <button className="btn btn-sm" onClick={() => openSiteSettings('baseUrl')}>
            {readOnly ? 'Go to Public URL' : 'Set Public URL'}
          </button>
        ) : onAdd ? (
          <button className="btn btn-sm" aria-disabled={busy || undefined} onClick={onAdd}>
            Add 301 redirect
          </button>
        ) : (
          settles &&
          onSettle && (
            <button className="btn btn-sm" onClick={onSettle}>
              Resolve in Redirects
            </button>
          )
        )
      }
    >
      <Address>{r.from}</Address> <span className="badge">{KIND_NAMES[r.kind]}</span>
      {r.outcome === 'redirected' && (
        <>
          {' '}
          <span className={`badge${r.status === 302 ? ' amber' : ''}`}>{r.status === 302 ? 'Temporary (302)' : 'Permanent (301)'}</span>
          {r.via && (
            <>
              {' '}
              <span className="badge amber">Chain</span>
            </>
          )}
        </>
      )}
      {r.expected && (
        <>
          {' '}
          <span className="badge amber">Different {r.expected.item}</span>
        </>
      )}
      <span className="health-hint">{detail(r)}</span>
      {r.expected && <span className="health-hint">{expectedHint(r.expected)}</span>}
      {held === 'contested' ? (
        <span className="health-hint">
          More than one imported item had this URL, or one that differs only after a “?”. Choose where it goes in Redirects.
        </span>
      ) : (
        imported && <span className="health-hint">{expectedHint(imported)}</span>
      )}
      {held === 'led-to' && (
        <span className="health-hint">
          Another redirect already leads to this URL, so adding one here would make a chain. In Redirects, send both straight to where they
          should end.
        </span>
      )}
      {r.via && (
        <span className="health-hint">
          Your redirect gets there through {r.via.hops === 1 ? 'another old address' : `${r.via.hops} other old addresses`}, starting with{' '}
          <Address>{r.via.first}</Address>. In Redirects, send it straight to where it ends, so it keeps working if one of them changes.
        </span>
      )}
    </HealthRow>
  );
}

/** An address reads left to right whichever way the editor does (#5925). */
const Address = ({ children }: { children: string }) => <code dir="ltr">{children}</code>;

/** Which item an address was imported for, and where it is now (#6100). */
function expectedHint(e: ExpectedItem): ReactNode {
  if (e.gone)
    return e.title
      ? `It was imported for ${e.title}, a ${e.item} that is no longer in the project.`
      : `It was imported for a ${e.item} that is no longer in the project.`;
  if (e.at === undefined) return `It was imported for ${e.title}, which has no page of its own now.`;
  return e.draft || e.scheduled ? (
    <>
      It was imported for {e.title}, {e.draft ? 'a draft' : 'scheduled'} at <Address>{e.at}</Address>.
    </>
  ) : (
    <>
      It was imported for {e.title}, now at <Address>{e.at}</Address>.
    </>
  );
}

/** Where an address leads, or why nowhere. */
function detail(r: ParityRow): ReactNode {
  const there = r.to !== undefined ? <Address>{r.to}</Address> : 'an address';
  if (r.outcome === 'matched' && r.expected)
    return r.title ? `${r.title} is at this address now.` : 'Something else is at this address now.';
  if (r.outcome === 'matched') return r.title ? `${r.title} is at the same address.` : 'It is at the same address.';
  if (r.outcome === 'redirected')
    return r.title && !isExternalRedirect(r.to ?? '') ? (
      <>
        Goes to {r.title} at {there}.
      </>
    ) : (
      <>Goes to {there}.</>
    );
  switch (r.reason) {
    case 'outside':
      return 'It is outside the folder the website is published in, so the website can’t answer it.';
    case 'query':
      return 'Only its query (the part after “?”) says what it was, and the website’s addresses have none.';
    case 'draft':
      return r.title
        ? `It leads to ${r.title}, a draft. It works once that is published.`
        : 'It leads to a draft. It works once that is published.';
    case 'scheduled':
      return `It leads to ${r.title ?? 'an entry'}, which is scheduled. It works from the first publish after its time.`;
    case 'missing':
      return <>Its redirect leads to {there}, where the website has nothing.</>;
    case 'pending':
      return <>Its redirect leads to {there}, which has nothing to show until a post there is published.</>;
    case 'feed-url':
      return <>Its redirect leads to {there}, the RSS feed, which the website makes only once it has a full Public URL, domain included.</>;
    case 'feed-entries':
      return (
        <>
          Its redirect leads to {there}, the RSS feed, which has nothing to list yet. Publish a post that has its own page, in a collection
          that is in the feed and has no password.
        </>
      );
    case 'case':
      return <>The website has {there}, with different capital letters. Many hosts treat that as another address.</>;
    case 'loop':
      return 'Its redirect goes round a loop of old addresses and never arrives.';
    case 'invalid':
      return <>Its redirect leads to {there}, which isn’t an address the site can have.</>;
    default:
      return 'No page, entry or redirect is at this address.';
  }
}
