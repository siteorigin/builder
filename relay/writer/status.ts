import type { SubmissionRecord } from './db';

/**
 * What the writer is told about each submission, from what this browser knows of it. Each state is only claimed once
 * there is proof of it: queued once the mailbox gave a receipt for exactly the sealed message, received once the
 * mailbox says the owner's Builder collected it, and a decision only once a signed one opened and named this very
 * submission. An accepted submission is approved, not live: the owner still publishes the site.
 */

export type Tone = 'neutral' | 'progress' | 'good' | 'warning' | 'danger';

export interface SubmissionStatus {
  label: string;
  tone: Tone;
  detail: string;
  /** Feedback from whoever decided, in their own words. */
  feedback?: string;
  /** Whether keeping the encrypted copy is urged now: the mailbox lets it go soon, or let it go uncollected. */
  urgeDownload: boolean;
}

/** How long before the mailbox lets a submission go that the writer is urged to keep a copy. */
export const DOWNLOAD_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (ms: number): string => dateFormat.format(ms);
export const formatTime = (ms: number): string => timeFormat.format(ms);

export function submissionStatus(record: SubmissionRecord, now = Date.now()): SubmissionStatus {
  const decision = record.decision;
  const by = decision?.by === 'editor' ? 'An editor' : 'The site owner';
  if (decision?.decision === 'request-changes')
    return {
      label: 'Changes requested',
      tone: 'warning',
      detail: `${by} asked for changes on ${formatDate(decision.decidedAt)}. Edit the draft and send it again.`,
      feedback: decision.feedback || undefined,
      urgeDownload: false
    };
  if (decision?.decision === 'accept')
    return {
      label: 'Approved',
      tone: 'good',
      detail: `${by} approved it on ${formatDate(decision.decidedAt)}. It goes live when the site owner publishes the site.`,
      feedback: decision.feedback || undefined,
      urgeDownload: false
    };
  if (decision?.decision === 'reject')
    return {
      label: 'Declined',
      tone: 'danger',
      detail: `${by} declined it on ${formatDate(decision.decidedAt)}.`,
      feedback: decision.feedback || undefined,
      urgeDownload: false
    };
  const receipt = record.receipt;
  if (record.state === 'received')
    return {
      label: 'Received in Builder',
      tone: 'good',
      detail: `The site owner’s Builder collected it${record.receivedAt ? ` on ${formatDate(record.receivedAt)}` : ''}. Any decision on it shows here.`,
      urgeDownload: false
    };
  if (record.state === 'gone')
    return {
      label: 'Expired uncollected',
      tone: 'danger',
      detail: `The mailbox let it go${receipt ? ` on ${formatDate(receipt.expiresAt)}` : ''} before the site owner collected it. Download the encrypted copy and send it to them, or send the draft again.`,
      urgeDownload: true
    };
  if (receipt && receipt.expiresAt <= now)
    // The writer's link ends no later than this, so the mailbox can no longer say whether the owner collected it.
    return {
      label: 'Left the mailbox',
      tone: 'warning',
      detail: `The mailbox kept it until ${formatDate(receipt.expiresAt)}. If the site owner had not collected it by then, download the encrypted copy and send it to them.`,
      urgeDownload: true
    };
  if (receipt) {
    const soon = receipt.expiresAt - now <= DOWNLOAD_WARNING_MS;
    return {
      label: 'Queued for owner',
      tone: 'progress',
      detail: soon
        ? `Waiting for the site owner, who has not collected it yet. The mailbox keeps it until ${formatDate(receipt.expiresAt)}: keep a copy in case they miss it.`
        : `Waiting in the site’s mailbox until the site owner’s Builder collects it. The mailbox keeps it until ${formatDate(receipt.expiresAt)}.`,
      urgeDownload: soon
    };
  }
  if (record.refused) return { label: 'Not sent', tone: 'danger', detail: record.problem ?? 'The mailbox refused it.', urgeDownload: true };
  return {
    label: record.state === 'uploading' ? 'Sending' : 'Waiting to send',
    tone: 'neutral',
    detail: record.problem ?? 'Sealed in this browser and on its way to the site’s mailbox.',
    urgeDownload: false
  };
}

/** A file name for a submission's encrypted copy. */
export function packageFileName(record: SubmissionRecord): string {
  const slug =
    record.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'submission';
  return `${slug}-${new Date(record.sealedAt).toISOString().slice(0, 10)}.siteorigin-submission.json`;
}
