import { Fragment, type ReactNode } from 'react';
import { BookOpen, CircleAlert, CircleCheck, CircleDashed, CircleStop, Info, TriangleAlert } from 'lucide-react';
import { type ChatActivity, type ChatMessage } from '@shared/api';
import { checksOf, saysUnchanged } from '../../lib/result';
import { Tooltip } from '../../components/Tooltip';

/** What the run strip says for each phase of a run. Running with no step reported yet is the model thinking. */
export const PHASE: Record<string, string> = {
  preparing: 'Getting started',
  running: 'Thinking',
  'awaiting-input': 'Needs your answer',
  validating: 'Checking the result',
  repairing: 'Fixing a problem',
  stopping: 'Stopping'
};

/**
 * A line of the run strip in its parts, so a wrap falls between them: before an arrow ("Contact" / "→ Page
 * introduction") and after a dot ("OpenAI ·" / "GPT-6.1 Sol"). The first part flows like any words, so a long one
 * ("Testimonial card everywhere") leaves room on its last line for the next; each later part is kept whole where it
 * fits. The space between parts is its own text, outside them, where a line keeps it. `lead` (a reach's icon) is kept
 * with the first word.
 */
export function StripParts({ text, lead }: { text: string; lead?: ReactNode }) {
  return text.split(/ (?=→ )|(?<= ·) /).map((part, i) => {
    // A part's own words (which a reach colours) and the dot after them, which stays neutral.
    const dot = part.endsWith(' ·');
    const words = dot ? part.slice(0, -2) : part;
    const gap = words.indexOf(' ');
    return (
      <Fragment key={i}>
        {i ? ' ' : null}
        <span className={i ? 'run-part' : 'run-part first'}>
          <span className="run-words">
            {!i && lead ? (
              <>
                <span className="run-lead">
                  {lead}
                  {gap < 0 ? words : words.slice(0, gap)}
                </span>
                {gap < 0 ? null : words.slice(gap)}
              </>
            ) : (
              words
            )}
          </span>
          {dot ? ' ·' : null}
        </span>
      </Fragment>
    );
  });
}

/**
 * A run's tokens in Developer mode: in all, how many of them the provider read from its cache when it said, and each
 * model turn's in the tooltip.
 */
export function TokenCount({ usage }: { usage: NonNullable<NonNullable<ChatMessage['result']>['usage']> }) {
  const turns = usage.turns?.length
    ? usage.turns
        .map((t, i) =>
          t
            ? `Step ${i + 1}: ${t.inputTokens.toLocaleString()} in${t.cachedInputTokens !== undefined ? ` (${t.cachedInputTokens.toLocaleString()} from cache)` : ''}, ${t.outputTokens.toLocaleString()} out`
            : `Step ${i + 1}: not reported`
        )
        .join('\n')
    : undefined;
  return (
    <Tooltip label={turns ? 'Tokens by step' : undefined} state={turns}>
      <span className="result-usage">
        {(usage.inputTokens + usage.outputTokens).toLocaleString()} tokens
        {usage.cachedInputTokens !== undefined && `, ${usage.cachedInputTokens.toLocaleString()} from cache`}
      </span>
    </Tooltip>
  );
}

/** How a finished turn is headed: one icon and one word per outcome, never color alone. */
export function outcome(r: Pick<NonNullable<ChatMessage['result']>, 'status' | 'ask' | 'incomplete' | 'versionsSaved'>) {
  // A question read the site and could not change it, which is what its heading says.
  if (r.ask && r.status === 'no-changes') return { icon: <BookOpen />, label: 'Answered · site unchanged' };
  if (r.status === 'no-changes' && r.incomplete) return { icon: <CircleDashed />, label: 'Not finished' };
  // A saved version changes nothing in the site, and is no change to undo: the card says what it did (#1406).
  if (r.status === 'no-changes' && r.versionsSaved?.length) return { icon: <CircleCheck />, label: 'Version saved · site unchanged' };
  switch (r.status) {
    case 'completed':
      return { icon: <CircleCheck />, label: 'Completed' };
    case 'partial':
      return { icon: <CircleDashed />, label: 'Partly done' };
    case 'no-changes':
      return { icon: <Info />, label: 'No changes made' };
    case 'cancelled':
      return { icon: <CircleStop />, label: 'Stopped' };
    case 'failed':
      return { icon: <CircleAlert />, label: 'Failed' };
    case 'conflicted':
      return { icon: <TriangleAlert />, label: 'Needs your review' };
    default:
      return { icon: <CircleAlert />, label: String(r.status) };
  }
}

/** A summary that only repeats its outcome ("Stopped.") says what happened to the site instead. */
export function summaryOf(r: NonNullable<ChatMessage['result']>) {
  if (r.ask && r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim()))
    return 'You stopped this question. It could not change anything.';
  if (r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim()))
    return r.changes.length ? 'You stopped this request. Its changes were undone.' : 'You stopped this request before it changed anything.';
  // A failed edit that changed nothing says so, unless its own words already do.
  if (r.status === 'failed' && !r.ask && !r.changes.length && !saysUnchanged(r.summary)) {
    const words = r.summary.trim();
    const unchanged = 'Nothing on your site was changed.';
    // Before words that hold a code fence, closed or not, so the code cannot take it in.
    if (/```|~~~/.test(words)) return `${unchanged}\n\n${words}`;
    return `${words} ${unchanged}`;
  }
  return r.summary;
}

/** The author's request a reply answers: the nearest user message before it. */
export function previousUser(msgs: ChatMessage[], i: number): ChatMessage | undefined {
  for (let j = i - 1; j >= 0; j--) if (msgs[j].role === 'user') return msgs[j];
  return undefined;
}

/** What a finished turn's final checks found, as its header and its announcement both say it. */
export function checkCounts(r: NonNullable<ChatMessage['result']>): string[] {
  const { issues, unverified } = checksOf(r);
  return [
    issues.length ? `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` : '',
    unverified.length ? `${unverified.length} not checked` : ''
  ].filter(Boolean);
}

/** The step a live run is on, which the run strip names; the transcript keeps the steps already taken. */
export function currentStep(activities: ChatActivity[] | undefined): string | undefined {
  return [...(activities ?? [])].reverse().find((a) => a.status === 'running')?.label;
}

/** What a turn's buttons do, as Chat last rendered them (see `turnActions`). */
export interface TurnActions {
  undoTurn: (runId: string) => unknown;
  reviewTurn: (entryId: string) => void;
  continueRequest: (user: ChatMessage | undefined, turn?: ChatMessage) => void;
  retryRequest: (user: ChatMessage | undefined) => void;
  msgs: ChatMessage[];
}

/** The message before the one with ID `id`: the request a turn answered. */
export function requestBefore(msgs: ChatMessage[], id: string): ChatMessage | undefined {
  const i = msgs.findIndex((m) => m.id === id);
  return i > 0 ? msgs[i - 1] : undefined;
}
