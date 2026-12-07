// First, before anything else runs: the link's secret out of the address bar, and Zod told not to compile.
import { openedWith, takeFragment } from './fragment';
import './jitless';

import type { Brief } from '../../src/shared/editorial/briefs';
import { MailboxClient } from './api';
import { claimLink, finishClaim, pendingClaims, type ClaimFailure } from './claim';
import { all, askToPersist, forgetGrant, type GrantRecord } from './db';
import { confirmDialog } from './dialogs';
import { h, icon, ICONS } from './dom';
import { entryWriter, type WriterView } from './editor';
import { refreshDecisions, refreshDelivery, send } from './outbox';
import { formatDate } from './status';

/**
 * The browser writer: a contributor link opens here, on the mailbox origin, with no account. The page claims the link
 * for this browser, opens what the site owner asked for, and lets the writer draft, attach photos and send entries
 * sealed for the owner. Everything it keeps is in this browser; everything it sends is encrypted first.
 */

const SYNC_EVERY = 60_000;

const root = document.getElementById('writer')!;
const mailboxId = root.dataset.mailboxId ?? '';
const client = new MailboxClient(location.origin, mailboxId);
document.body.append(h('div', { id: 'announce', class: 'visually-hidden', 'aria-live': 'polite' }));

let view: WriterView | null = null;
let syncing: { grant: GrantRecord; timer?: ReturnType<typeof setTimeout>; running: boolean } | null = null;

function show(...children: (Node | string | null)[]): void {
  view?.dispose();
  view = null;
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
  show(card('Opening the link…', 'Checking the link with the site’s mailbox.'));
  const outcome = await claimLink(client, fragment);
  if (!outcome.ok) {
    const [title, message, retry] = CLAIM_COPY[outcome.reason];
    show(
      card(
        title,
        message,
        retry ? h('button', { type: 'button', class: 'button primary', on: { click: () => void openLink(fragment) } }, 'Try again') : null
      )
    );
    return;
  }
  void askToPersist();
  await openGrant(outcome.grant);
}

/** What this browser holds for the mailbox, when the page opens without a link. */
async function openHeld(): Promise<void> {
  for (const pending of await pendingClaims(mailboxId)) await finishClaim(client, pending);
  const grants = (await all('grants')).filter((g) => g.mailboxId === mailboxId);
  if (grants.length === 1) return openGrant(grants[0]);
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
  startSync(grant);
  const assignments = grant.invitation.assignments;
  const chosen = assignmentId
    ? assignments.find((a) => a.brief.assignmentId === assignmentId)
    : assignments.length === 1
      ? assignments[0]
      : undefined;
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
        'This link has ended: nothing more can be sent with it. Copies of what was sent can still be downloaded.'
      )
    : null;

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
    return;
  }
  const back =
    assignments.length > 1
      ? h('button', { type: 'button', class: 'button small', on: { click: () => void openGrant(grant) } }, 'All assignments')
      : null;
  const brief: Brief = chosen.brief;
  if (brief.target !== 'entry') {
    show(
      back,
      card(
        brief.title,
        'This assignment asks for changes to a page, which this version of the writer cannot make yet. Ask the site owner to send it another way, or to assign an entry instead.'
      ),
      footer
    );
    return;
  }
  const writer = await entryWriter(client, grant, brief);
  show(back, banner, writer.element, footer);
  view = writer;
}

async function removeGrant(grant: GrantRecord): Promise<void> {
  const confirmed = await confirmDialog(
    'Remove this link from this browser?',
    'Drafts, photos and the encrypted copies of what was sent are deleted from this browser. What was already sent stays with the site owner. The link cannot be opened again anywhere: ask the site owner for a new one to write more.',
    'Remove',
    true
  );
  if (!confirmed) return;
  stopSync();
  view?.dispose();
  view = null;
  await forgetGrant(grant.key);
  show(card('Removed', 'Nothing of this link is left in this browser.'));
}

// ---- Keeping up with the mailbox ----

async function sync(): Promise<void> {
  const s = syncing;
  // Once the link has ended, the mailbox answers it nothing: what this browser knows is all there is.
  if (!s || s.running || document.visibilityState === 'hidden' || s.grant.claim.expiresAt <= Date.now()) return;
  s.running = true;
  try {
    const waiting = (await all('outbox', { name: 'grantKey', value: s.grant.key })).filter((r) => !r.receipt && !r.refused);
    for (const record of waiting) await send(client, s.grant, record);
    await refreshDelivery(client, s.grant);
    await refreshDecisions(client, s.grant);
    await view?.refresh();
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

addEventListener('online', () => void sync());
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
