// First, before anything else runs: the link's secret out of the address bar, and Zod told not to compile.
import { openedWith, takeFragment } from './fragment';
import './jitless';

import type { Brief } from '../../src/shared/editorial/briefs';
import { MailboxClient } from './api';
import { claimLink, finishClaim, pendingClaims, type ClaimFailure } from './claim';
import { all, askToPersist, claimState, forgetClaim, forgetGrant, get, type GrantRecord } from './db';
import { confirmDialog, dismissDialogs } from './dialogs';
import { h, icon, ICONS } from './dom';
import { pageCopyWriter } from './copy-writer';
import { entryWriter } from './editor';
import { documentPageWriter } from './page-writer';
import type { WriterView } from './session';
import { refreshDecisions, refreshDelivery, send } from './outbox';
import { forgetQueue, refreshReviews, reviews, sendWaitingDecisions } from './review';
import { reviewDetail, reviewQueue } from './review-view';
import { formatDate } from './status';

/**
 * The browser writer: a contributor link opens here, on the mailbox origin, with no account. The page claims the link
 * for this browser, opens what the site owner asked for, and lets the writer draft, attach photos and send entries
 * sealed for the owner. An Editor's link opens its review queue as well: the submissions sealed to it, compared with
 * what they started from, and its signed decisions about them. Everything it keeps is in this browser; everything it
 * sends is encrypted first.
 */

const SYNC_EVERY = 60_000;

const root = document.getElementById('writer')!;
const mailboxId = root.dataset.mailboxId ?? '';
const client = new MailboxClient(location.origin, mailboxId);
document.body.append(h('div', { id: 'announce', class: 'visually-hidden', 'aria-live': 'polite' }));

let view: WriterView | null = null;
let syncing: { grant: GrantRecord; timer?: ReturnType<typeof setTimeout>; running: boolean } | null = null;
/** What to try again when the browser is back online, while the page shows that it could not reach the mailbox. */
let whenOnline: (() => void) | null = null;

/**
 * Each opening (a link, a pasted link, a choice) takes a number; what an earlier one finds once a later one has begun
 * is dropped, so a slow answer never replaces what the writer opened since.
 */
let navigation = 0;
const begin = () => ++navigation;
const current = (nav: number) => nav === navigation;

/** The link whose writer or assignments this tab shows now, if it shows one. */
let shown: string | null = null;

function show(...children: (Node | string | null)[]): void {
  // A dialog the last screen opened (a photo picker, a link) goes with it.
  dismissDialogs();
  view?.dispose();
  view = null;
  whenOnline = null;
  shown = null;
  root.replaceChildren(...children.filter((c): c is Node | string => c !== null));
  root.focus({ preventScroll: true });
}

function card(title: string, message: string, ...actions: (Node | null)[]): HTMLElement {
  return h(
    'div',
    { class: 'card', role: 'region', 'aria-label': title },
    h('h1', { class: 'card-title' }, title),
    h('p', {}, message),
    ...actions
  );
}

const CLAIM_COPY: Record<ClaimFailure, [string, string, boolean]> = {
  'bad-link': ['This link is incomplete', 'Copy the whole link from the message you were sent and open it again.', false],
  closed: [
    'This link cannot be opened',
    'It was opened in another browser already, or the site owner withdrew it. Ask the site owner for a new link.',
    false
  ],
  used: ['This link is already in use', 'It was opened in another browser first. Ask the site owner for a new link.', false],
  ended: ['This link has ended', 'Ask the site owner for a new one.', false],
  unknown: ['This link is not known here', 'The site’s mailbox does not know this link. Check that the whole link was opened.', false],
  tampered: [
    'This link did not check out',
    'Its details do not match what the site owner signed, so nothing was opened. Ask the site owner for a new link.',
    false
  ],
  offline: ['The mailbox could not be reached', 'Check the connection and try again.', true],
  busy: ['The mailbox is busy', 'Try again in a minute.', true],
  unavailable: ['The mailbox is unavailable', 'Try again in a few minutes.', true],
  browser: [
    'This browser cannot open the link',
    'It cannot make or keep the keys the link needs. Open the link in an up-to-date Chrome, Edge, Firefox or Safari, in a normal window rather than a private one. The link still works there.',
    false
  ],
  storage: [
    'This browser would not keep the link',
    'Private windows often cannot keep what the writer needs. Open the link in a normal window. The link still works there.',
    false
  ]
};

async function openLink(fragment: string): Promise<void> {
  const nav = begin();
  show(card('Opening the link…', 'Checking the link with the site’s mailbox.'));
  const outcome = await claimLink(client, fragment);
  if (!current(nav)) return;
  if (!outcome.ok) {
    const [title, message, retry] = CLAIM_COPY[outcome.reason];
    show(
      card(
        title,
        message,
        retry ? h('button', { type: 'button', class: 'button primary', on: { click: () => void openLink(fragment) } }, 'Try again') : null
      )
    );
    if (retry) whenOnline = () => void openLink(fragment);
    return;
  }
  void askToPersist();
  await openGrant(outcome.grant);
}

/** What this browser holds for the mailbox, when the page opens without a link. */
async function openHeld(): Promise<void> {
  const nav = begin();
  for (const pending of await pendingClaims(mailboxId)) await finishClaim(client, pending);
  // What is still under way once each was tried: a claim that finished or cannot finish is no longer stored.
  const stalled = await pendingClaims(mailboxId);
  const grants = (await all('grants')).filter((g) => g.mailboxId === mailboxId);
  if (!current(nav)) return;
  if (grants.length === 1) return openGrant(grants[0]);
  if (!grants.length && stalled.length) {
    // A link this browser began to open, cut off before the mailbox answered: finished when the mailbox is reachable.
    const several = stalled.length > 1;
    show(
      card(
        several ? 'The links are not open yet' : 'The link is not open yet',
        several
          ? `This browser began opening ${stalled.length} links for this site and could not reach the site’s mailbox to finish. They are tried again when the browser is back online.`
          : 'This browser began opening a link for this site and could not reach the site’s mailbox to finish. It is tried again when the browser is back online.',
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'button primary', on: { click: () => void openHeld() } }, 'Try again'),
          h(
            'button',
            {
              type: 'button',
              class: 'button danger',
              on: {
                click: () => {
                  const at = navigation;
                  // The page this removal answers for: this one, then the one its re-read of what is left begins.
                  let view = at;
                  void (async () => {
                    const confirmed = await confirmDialog(
                      several ? `Remove these ${stalled.length} links from this browser?` : 'Remove this link from this browser?',
                      several
                        ? 'They may already be bound to this browser, so they may not open anywhere else: ask the site owner for new ones to write.'
                        : 'The link may already be bound to this browser, so it may not open anywhere else: ask the site owner for a new one to write.',
                      'Remove',
                      true
                    );
                    if (!confirmed || !current(at)) return;
                    for (const pending of stalled) await forgetClaim(pending);
                    if (!current(at)) return;
                    // A link another tab finished opening while the question was up is not removed from here: it may
                    // already hold what was written there, which only its own removal says it deletes.
                    const opened = (await Promise.all(stalled.map((p) => claimState(p.lookupId)))).some((state) => state.grant);
                    if (!current(at)) return;
                    if (!opened) {
                      const reading = openHeld();
                      // openHeld() began its own page as it was called, before it read anything.
                      view = navigation;
                      return reading;
                    }
                    show(
                      card(
                        'The link opened in another tab',
                        'It was not removed, since it may already hold writing from that tab. Open it to see what it holds, and remove it there if you still want to.',
                        h('button', { type: 'button', class: 'button primary', on: { click: () => void openHeld() } }, 'Open it')
                      )
                    );
                  })().catch((error: unknown) => {
                    // This browser's storage refused part way, while removing or reading back: some links may be gone
                    // already, so the card that lists them all is not shown again. Reloading reads what is left, as the
                    // page does when it opens.
                    console.error(error);
                    if (!current(view)) return;
                    show(
                      card(
                        several ? 'The links may not all have been removed' : 'The link may not have been removed',
                        'This browser could not read or change what it keeps for this site. Reload the page to see what is left.',
                        h(
                          'button',
                          { type: 'button', class: 'button primary', on: { click: () => location.reload() } },
                          icon(ICONS.alert),
                          'Reload'
                        )
                      )
                    );
                  });
                }
              }
            },
            'Remove from this browser'
          )
        )
      )
    );
    whenOnline = () => void openHeld();
    return;
  }
  if (!grants.length) {
    show(
      card(
        'Open the link you were sent',
        'This page opens a site owner’s link for writers. Open the whole link from the message the site owner sent.'
      )
    );
    return;
  }
  show(
    h(
      'div',
      { class: 'card' },
      h('h1', { class: 'card-title' }, 'Choose a link'),
      h('p', {}, 'This browser holds more than one link for this site.'),
      h(
        'ul',
        { class: 'choice-list' },
        ...grants.map((g) =>
          h(
            'li',
            {},
            h(
              'button',
              { type: 'button', class: 'button', on: { click: () => void openGrant(g) } },
              g.invitation.grant.name ?? `Link opened ${formatDate(g.claim.claimedAt)}`
            )
          )
        )
      )
    )
  );
}

async function openGrant(grant: GrantRecord, assignmentId?: string): Promise<void> {
  const nav = begin();
  // Already this tab's link while it opens: its removal elsewhere meanwhile stops the opening (removedElsewhere).
  shown = grant.key;
  // A button left on screen (the list of links) may name a link removed in another tab since.
  if (!(await get('grants', grant.key))) {
    if (current(nav)) show(card('Removed', 'This link was removed from this browser. Nothing of it is left here.'));
    return;
  }
  if (!current(nav)) return;
  startSync(grant);
  const assignments = grant.invitation.assignments;
  // An Editor lands on its review queue, its own assignments listed beside it.
  const chosen = assignmentId
    ? assignments.find((a) => a.brief.assignmentId === assignmentId)
    : assignments.length === 1 && !reviews(grant)
      ? assignments[0]
      : undefined;
  const { footer, banner } = grantFrame(grant);

  if (!chosen && reviews(grant)) {
    const queue = await reviewQueue(grant, {
      open: (submissionId) => void openReview(grant, submissionId),
      openAssignment: (id) => void openGrant(grant, id)
    });
    if (!current(nav)) {
      queue.dispose();
      return;
    }
    show(banner, queue.element, footer);
    view = queue;
    shown = grant.key;
    return;
  }

  if (!chosen) {
    show(
      h(
        'div',
        { class: 'card' },
        h('h1', { class: 'card-title' }, 'What the site owner asked for'),
        banner,
        assignments.length
          ? h(
              'ul',
              { class: 'choice-list' },
              ...assignments.map((a) =>
                h(
                  'li',
                  {},
                  h(
                    'button',
                    { type: 'button', class: 'button', on: { click: () => void openGrant(grant, a.brief.assignmentId) } },
                    a.brief.title
                  )
                )
              )
            )
          : h('p', {}, 'Nothing is assigned on this link yet.')
      ),
      footer
    );
    shown = grant.key;
    return;
  }
  const back = reviews(grant)
    ? h('button', { type: 'button', class: 'button small', on: { click: () => void openGrant(grant) } }, 'Review queue')
    : assignments.length > 1
      ? h('button', { type: 'button', class: 'button small', on: { click: () => void openGrant(grant) } }, 'All assignments')
      : null;
  const writer = await writerFor(grant, chosen.brief);
  if (!current(nav)) {
    writer.dispose();
    return;
  }
  show(back, banner, writer.element, footer);
  view = writer;
  shown = grant.key;
}

/** The writer an assignment asks for: an entry's, a prose page's, or a page's copy worksheet. */
function writerFor(grant: GrantRecord, brief: Brief): Promise<WriterView> {
  switch (brief.target) {
    case 'entry':
      return entryWriter(client, grant, brief);
    case 'document-page':
      return documentPageWriter(client, grant, brief);
    case 'page-copy':
      return pageCopyWriter(client, grant, brief);
  }
}

/** What every screen of a link shows: until when the link works, its removal, and a banner once it has ended. */
function grantFrame(grant: GrantRecord): { footer: HTMLElement; banner: HTMLElement | null } {
  const ended = grant.claim.expiresAt <= Date.now();
  const footer = h(
    'footer',
    { class: 'grant-footer' },
    h(
      'p',
      { class: 'muted small' },
      ended
        ? `This link ended on ${formatDate(grant.claim.expiresAt)}.`
        : `This link works in this browser until ${formatDate(grant.claim.expiresAt)}.`
    ),
    h('button', { type: 'button', class: 'button small danger', on: { click: () => void removeGrant(grant) } }, 'Remove from this browser')
  );
  const banner = ended
    ? h(
        'div',
        { class: 'banner warning', role: 'alert' },
        reviews(grant)
          ? 'This link has ended: nothing more can be sent with it. What you reviewed can still be read here.'
          : 'This link has ended: nothing more can be sent with it. Copies of what was sent can still be downloaded.'
      )
    : null;
  return { footer, banner };
}

/** One revision in an Editor's review queue, compared and ready to decide. */
async function openReview(grant: GrantRecord, submissionId: string): Promise<void> {
  const nav = begin();
  shown = grant.key;
  if (!(await get('grants', grant.key))) {
    if (current(nav)) show(card('Removed', 'This link was removed from this browser. Nothing of it is left here.'));
    return;
  }
  const detail = await reviewDetail(client, grant, submissionId, {
    open: (id) => void openReview(grant, id),
    back: () => void openGrant(grant)
  });
  if (!current(nav)) {
    detail?.dispose();
    return;
  }
  if (!detail) return void openGrant(grant);
  const { footer, banner } = grantFrame(grant);
  show(banner, detail.element, footer);
  view = detail;
  shown = grant.key;
  window.scrollTo(0, 0);
  // A sync may have kept a newer revision while this one was being drawn.
  void detail.refresh();
}

async function removeGrant(grant: GrantRecord): Promise<void> {
  // Taken before asking, so a link opened while the question is up is not replaced by what follows.
  const nav = begin();
  const confirmed = await confirmDialog(
    'Remove this link from this browser?',
    reviews(grant)
      ? 'Drafts, photos, the encrypted copies of what was sent and every submission opened here for review are deleted from this browser. Decisions already sent stay with the site owner. The link cannot be opened again anywhere: ask the site owner for a new one.'
      : 'Drafts, photos and the encrypted copies of what was sent are deleted from this browser. What was already sent stays with the site owner. The link cannot be opened again anywhere: ask the site owner for a new one to write more.',
    'Remove',
    true
  );
  if (!confirmed || !current(nav)) return;
  stopSync();
  view?.dispose();
  view = null;
  // Anything still running for the link (a photo being kept, a submission being sealed or sent) checks that this
  // browser holds the link before it writes, and stops once it does not.
  await forgetGrant(grant.key);
  forgetQueue(grant.key);
  tabs?.postMessage({ removed: grant.key });
  if (current(nav)) show(card('Removed', 'Nothing of this link is left in this browser.'));
}

/** Other tabs of this page in this browser, told when a link is removed so none keeps showing what it held. */
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('siteorigin-writer') : null;
tabs?.addEventListener('message', (e: MessageEvent<{ removed?: string }>) => {
  if (e.data?.removed) removedElsewhere(e.data.removed);
});

/**
 * A link was removed from the browser in another tab: this tab stops following it, and if it shows the link, nothing
 * of it stays on screen. A tab busy opening another link is left to it.
 */
function removedElsewhere(key: string): void {
  if (syncing?.grant.key === key) stopSync();
  forgetQueue(key);
  if (shown !== key) return;
  begin();
  show(card('Removed', 'This link was removed from this browser in another tab. Nothing of it is left here.'));
}

// ---- Keeping up with the mailbox ----

async function sync(): Promise<void> {
  const s = syncing;
  if (!s || s.running || document.visibilityState === 'hidden') return;
  s.running = true;
  try {
    // Removed in another tab that could not say so (the channel is not everywhere): checked on every wake-up.
    if (!(await get('grants', s.grant.key))) {
      if (syncing === s) removedElsewhere(s.grant.key);
      return;
    }
    // Once the link has ended, the mailbox answers it nothing: what this browser knows is all there is, and the page
    // still moves on with the clock (a submission's last week in the mailbox, the day it leaves).
    if (s.grant.claim.expiresAt > Date.now()) {
      // In the order they were sealed: an Editor reads the later of two revisions sent offline as the later one.
      const waiting = (await all('outbox', { name: 'grantKey', value: s.grant.key }))
        .filter((r) => !r.receipt && !r.refused)
        .sort((a, b) => a.envelope.context.createdAt - b.envelope.context.createdAt);
      for (const record of waiting) await send(client, s.grant, record);
      await refreshDelivery(client, s.grant);
      await refreshDecisions(client, s.grant);
      // An Editor's decisions not yet taken by the mailbox go first, then the queue is read for what is new.
      await sendWaitingDecisions(client, s.grant);
      await refreshReviews(client, s.grant);
    }
    if (syncing === s) await view?.refresh();
  } catch (error) {
    console.error('Could not reach the mailbox', error);
  } finally {
    s.running = false;
    if (syncing === s) {
      clearTimeout(s.timer);
      s.timer = setTimeout(() => void sync(), SYNC_EVERY);
    }
  }
}

function startSync(grant: GrantRecord): void {
  if (syncing?.grant.key === grant.key) return;
  stopSync();
  syncing = { grant, running: false };
  void sync();
}

function stopSync(): void {
  if (syncing) clearTimeout(syncing.timer);
  syncing = null;
}

addEventListener('online', () => {
  if (whenOnline) whenOnline();
  else void sync();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void sync();
});
// A link pasted into this tab: only the fragment changes, so the page is not loaded again.
addEventListener('hashchange', () => {
  const fragment = takeFragment();
  if (fragment) void openLink(fragment);
});

async function start(): Promise<void> {
  if (!window.isSecureContext || !crypto.subtle || !('indexedDB' in window)) {
    const [title, message] = CLAIM_COPY.browser;
    show(card(title, message));
    return;
  }
  try {
    if (openedWith) await openLink(openedWith);
    else await openHeld();
  } catch (error) {
    console.error(error);
    show(
      card(
        'Something went wrong',
        error instanceof Error ? error.message : 'The writer could not start.',
        h('button', { type: 'button', class: 'button primary', on: { click: () => location.reload() } }, icon(ICONS.alert), 'Reload')
      )
    );
  }
}

void start();
