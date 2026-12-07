import type { ReviewDecision } from '../../src/shared/editorial/limits';
import type { Receipt } from '../../src/shared/editorial/mailbox';

/**
 * What the writer is told about each submission, from what this browser knows of it. Each state is only claimed once
 * there is proof of it: queued once the mailbox gave a receipt for exactly the sealed message, received once the
 * mailbox says the owner's Builder collected it, and a decision only once a signed one opened and named this very
 * submission. An accepted submission is approved, not live: the owner still publishes the site.
 */

/** Where a submission is, as far as this browser knows. */
export type SubmissionState = 'sealed' | 'uploading' | 'queued' | 'received' | 'gone';

export interface DecisionRecord {
  decision: ReviewDecision;
  feedback: string;
  decidedAt: number;
  /** The reply's place in the mailbox: of several decisions about one submission, the later one stands. */
  seq: number;
  /** Who decided: the site's owner, or an Editor the owner named. */
  by: 'owner' | 'editor';
}

/** What the status of a sealed submission is read from (db.ts keeps it in `outbox`). */
export interface StatusInput {
  submissionId: string;
  /** The title the writer sent. */
  title: string;
  sealedAt: number;
  state: SubmissionState;
  receipt?: Receipt;
  receivedAt?: number;
  decision?: DecisionRecord;
  /** Why the last attempt to send it stopped, for the writer to read; cleared when one succeeds. */
  problem?: string;
  /** True once the relay refused it for good: it is not tried again. */
  refused?: boolean;
}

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

/** `linkEndsAt`: when the writer's link ends, after which nothing more can be sent under it. */
export function submissionStatus(record: StatusInput, now = Date.now(), linkEndsAt = Infinity): SubmissionStatus {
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
      detail: `The site’s mailbox reports that the site owner’s Builder collected it${record.receivedAt ? ` on ${formatDate(record.receivedAt)}` : ''}. Any decision on it shows here.`,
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
  if (linkEndsAt <= now)
    // The mailbox may have taken it and its answer been lost: all this browser knows is that it was never confirmed.
    return {
      label: 'Not confirmed',
      tone: 'warning',
      detail:
        'The link ended before the mailbox confirmed it had this. Download the encrypted copy and send it to the site owner in case it did not arrive.',
      urgeDownload: true
    };
  return {
    label: record.state === 'uploading' ? 'Sending' : 'Waiting to send',
    tone: 'neutral',
    detail: record.problem ?? 'Sealed in this browser and on its way to the site’s mailbox.',
    urgeDownload: false
  };
}

/**
 * A file name for a submission's encrypted copy: the day it was sealed and the start of its ID, never its title, so
 * the name says nothing of an unpublished entry to wherever the file is sent.
 */
export function packageFileName(record: Pick<StatusInput, 'submissionId' | 'sealedAt'>): string {
  return `siteorigin-submission-${new Date(record.sealedAt).toISOString().slice(0, 10)}-${record.submissionId.slice(0, 8)}.json`;
}
