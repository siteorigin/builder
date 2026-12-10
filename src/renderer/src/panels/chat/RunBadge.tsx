import { MessageCircleQuestion } from 'lucide-react';
import type { RunState } from '@shared/api';
import { Spinner } from '../../components/ui';
import { runLabel } from '../../lib/conversations';

/**
 * What a request filed in a conversation is doing now (#5169), in words, the same wherever a branch is shown: the
 * switcher's tree, a direction card and the Design Variations stage (#5180). The AI at work and the AI asking a question
 * are the AI's, so they take the accent (with a spinner, or the question's icon); waiting its turn and stopping are
 * plain status, the neutral badge. Nothing when no request of this conversation is filed.
 */
export function RunBadge({
  id,
  run,
  ...rest
}: { id: string; run: RunState | null | undefined } & Record<`data-${string}`, string | undefined>) {
  const words = run ? runLabel(id, run) : null;
  if (!run || !words) return null;
  const ai = run.status === 'running' || run.status === 'awaiting-input';
  return (
    <span className={`badge run-badge${ai ? ' accent' : ''}`} data-run={run.status ?? undefined} {...rest}>
      {run.status === 'running' && <Spinner decorative />}
      {run.status === 'awaiting-input' && <MessageCircleQuestion aria-hidden="true" />}
      {words}
    </span>
  );
}
