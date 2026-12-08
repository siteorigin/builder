import type { MailboxClient } from './api';
import { all, get, type GrantRecord, type SubmissionRecord } from './db';
import { announce, h, icon, ICONS } from './dom';
import { send, submissionPackage } from './outbox';
import { formatTime, packageFileName, submissionStatus } from './status';

/**
 * The list of what the writer sent for one assignment, newest first: each submission's state in words, any feedback,
 * and its encrypted copy to download (urged when the mailbox is about to let it go uncollected).
 */

/** Save a submission's encrypted copy as a file; its ciphertext is read from the browser only now. */
export async function downloadPackage(grant: GrantRecord, record: SubmissionRecord): Promise<void> {
  const sealed = await get('sealed', record.submissionId);
  if (!sealed) {
    announce('This browser no longer holds the encrypted copy.');
    return;
  }
  const blob = new Blob([JSON.stringify(submissionPackage(grant, record, sealed), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: packageFileName(record), class: 'visually-hidden' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function historyList(
  client: MailboxClient,
  grant: GrantRecord,
  assignmentId: string,
  onChange: () => void
): Promise<HTMLElement | null> {
  const records = (await all('outbox', { name: 'grantKey', value: grant.key }))
    .filter((r) => r.assignmentId === assignmentId)
    .sort((a, b) => b.sealedAt - a.sealedAt);
  if (!records.length) return null;
  return h(
    'section',
    { class: 'history', 'aria-labelledby': 'history-title' },
    h('h2', { id: 'history-title', class: 'section-title' }, 'Sent'),
    h('ul', { class: 'history-list' }, ...records.map((r) => historyItem(client, grant, r, onChange)))
  );
}

function historyItem(client: MailboxClient, grant: GrantRecord, record: SubmissionRecord, onChange: () => void): HTMLElement {
  const status = submissionStatus(record, Date.now(), grant.claim.expiresAt);
  // Once the link has ended the mailbox takes nothing more from it: the copy is what is left to do.
  const retry =
    !record.receipt && !record.refused && grant.claim.expiresAt > Date.now()
      ? h(
          'button',
          {
            type: 'button',
            class: 'button small',
            on: {
              click: (e) => {
                const button = e.currentTarget as HTMLButtonElement;
                button.disabled = true;
                // A send that fails before it records anything (this browser's storage refused) leaves the button to try again.
                void (async () => {
                  if (grant.claim.expiresAt > Date.now()) await send(client, grant, record);
                })().then(onChange, () => (button.disabled = false));
              }
            }
          },
          'Try again now'
        )
      : null;
  return h(
    'li',
    { class: `history-item tone-${status.tone}`, 'data-submission': record.submissionId },
    h(
      'div',
      { class: 'history-head' },
      h('span', { class: 'history-title' }, record.title.trim() || 'Untitled'),
      h('span', { class: `badge tone-${status.tone}`, 'data-status': status.label }, status.label)
    ),
    h('p', { class: 'muted small' }, `Sealed ${formatTime(record.sealedAt)}`),
    h('p', { class: 'history-detail' }, status.detail),
    status.feedback ? h('blockquote', { class: 'feedback' }, status.feedback) : null,
    h(
      'div',
      { class: 'row' },
      retry,
      h(
        'button',
        {
          type: 'button',
          class: status.urgeDownload ? 'button primary small' : 'button small',
          on: { click: () => void downloadPackage(grant, record) }
        },
        icon(ICONS.download),
        'Download encrypted copy'
      )
    )
  );
}
