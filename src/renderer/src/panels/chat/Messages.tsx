import { memo, type ReactNode } from 'react';
import { Cpu } from 'lucide-react';
import { answeredImage, turnSteers, type ChatMessage, type ChatSteer } from '@shared/api';
import { useStore } from '../../store';
import { turnRecipient } from '../../lib/chatRecipient';
import { fullModelId, turnModelText, turnTierText } from '@shared/turn-model';
import { requestTarget } from '../../lib/chatTarget';
import { readTextFile } from '@shared/chat-text-files';
import { answerOnly } from '../../lib/result';
import { chatBusy, isPaused, offeredImages, shownQuestions, type WaitingQuestion } from '../../lib/chatQuestions';
import { perfCount } from '../../lib/perf';
import { Tooltip } from '../../components/Tooltip';
import { CopiedComponentChip, ImageChips, TextFileChips } from '../../components/ChatImages';
import { ScreenshotChips } from '../../components/ScreenshotChips';
import { MAX_MESSAGE_SCREENSHOTS, readScreenshots } from '@shared/chat-screenshots';
import { captionOf } from './scope';
import { MentionedText } from './Mentions';
import { Steps } from './TurnParts';
import { Md } from './Markdown';
import { Reply } from './Reply';
import { ResultCard } from './ResultCard';

/**
 * A request, with what it was about under it. Follow-ups about the same thing do not repeat it: the caption shows on
 * the first request of a run about one target and wherever the target changes, and is always read out. A request
 * whose result offers a way to recover (`keepCaption`) always shows it, since that is the target the recovery uses.
 */
export const UserMessage = memo(function UserMessage({
  m,
  previous,
  keepCaption
}: {
  m: ChatMessage;
  previous?: ChatMessage;
  keepCaption?: boolean;
}) {
  perfCount('chat.messageRenders');
  const state = useStore((s) => s.snapshot?.state);
  const caption = captionOf(m, state);
  // The same words can name two different elements ("Home → Heading"), so the target itself must match too.
  const repeated = !keepCaption && !!caption && caption === captionOf(previous, state) && requestTarget(m) === requestTarget(previous);
  const images = Array.isArray(m.images) ? m.images.filter((i) => typeof i?.assetId === 'string' && typeof i.name === 'string') : [];
  const files = Array.isArray(m.context?.textFiles) ? m.context.textFiles.flatMap((f) => readTextFile(f) ?? []) : [];
  const shots = readScreenshots(m.context?.screenshots, MAX_MESSAGE_SCREENSHOTS);
  const guest = typeof m.guest?.name === 'string' ? m.guest.name : null;
  return (
    <div className={`msg-user${guest ? ' from-guest' : ''}`} data-message-id={m.id}>
      {/* Who said it, for a reader who meets the log without its layout. A live-session collaborator's request (#769)
          says whose it is, on screen too. */}
      {guest ? <span className="msg-guest">{guest} (guest)</span> : <span className="sr-only">You: </span>}
      {guest && <span className="sr-only">: </span>}
      {typeof m.text === 'string' ? <MentionedText text={m.text} /> : ''}
      {images.length > 0 && <ImageChips images={images} label="Attached images and documents" />}
      {files.length > 0 && <TextFileChips files={files} label="Attached text files" />}
      {shots.length > 0 && <ScreenshotChips shots={shots} label="Attached screenshots" />}
      {m.context?.copiedComponent && typeof m.context.copiedComponent.label === 'string' && (
        <CopiedComponentChip copy={m.context.copiedComponent} />
      )}
      {caption && <span className={repeated ? 'sr-only' : 'ctx'}>{repeated ? ` (${caption})` : caption}</span>}
    </div>
  );
});

export const AssistantMessage = memo(function AssistantMessage({
  m,
  modelChanged,
  live,
  awaiting,
  undoable,
  reviewEntry,
  latest,
  canCompose,
  asking,
  onUndo,
  onReview,
  onContinue,
  onRetry,
  continueNote,
  continueLabel
}: {
  m: ChatMessage;
  /** The first turn of the thread to go to its model, or one that went to another model than the turn before. */
  modelChanged?: boolean;
  live: boolean;
  awaiting: boolean;
  undoable: boolean;
  /** The turn's History step, which the card offers to review there. */
  reviewEntry?: string;
  latest: boolean;
  canCompose: boolean;
  asking: WaitingQuestion | null;
  onUndo: (runId: string) => void;
  onReview: (entryId: string, items?: string[]) => void;
  /** Carry on from the request before this turn (given this turn's ID), when it can be. */
  onContinue?: (id: string) => void;
  /** Send the request before this turn again (given this turn's ID), when it can be. */
  onRetry?: (id: string) => void;
  continueNote?: string;
  /** Continue's words when the request it carries on reaches further than the composer does now. */
  continueLabel?: string;
}) {
  perfCount('chat.messageRenders');
  const r = m.result;
  const activities = m.activities ?? [];
  // A live turn of a run that waits for the author is paused: nothing in it spins, whichever message holds the
  // question, because the status and the question message arrive separately.
  const waitingHere = isPaused(asking, m.id, live, awaiting);
  // Every question of the turn stays with it, in order, with its answer.
  const questions = shownQuestions(m, asking);
  // A live turn lists the steps already taken; the step under way is named once, in the run strip.
  const taken = live ? activities.filter((a) => a.status !== 'running') : activities;
  // What the author sent into the run as it went (#4540) sits where the model heard it, among the questions; one not
  // heard yet waits for the next step, and once the turn has ended without hearing it, says it was not picked up.
  const steers = turnSteers(m);
  const steered = (s: ChatSteer) => (
    <div key={s.id} className={`steered${!s.heard && r ? ' missed' : ''}`}>
      <span className="steered-head">{s.heard ? 'You added' : r ? 'Not picked up' : 'Added for its next step'}</span>
      <MentionedText text={s.text} />
    </div>
  );
  const heardAt = (from: number, to: number) =>
    steers.filter((s) => s.heard && (typeof s.asked === 'number' ? s.asked : 0) >= from && (s.asked ?? 0) <= to).map(steered);
  const answers: ReactNode[] = [];
  let from = 0;
  for (const q of questions) {
    answers.push(...heardAt(from, q.index));
    from = q.index + 1;
    // A picture chosen from the offer, or the author's own (#1968), is shown with its name, told apart from any other
    // offered with the same one.
    const offered = offeredImages(q);
    const picked = answeredImage(q, offered);
    answers.push(
      <div key={q.key} className={`answered${q.answered === undefined ? ' unanswered' : ''}`}>
        <span className="answered-q">{q.text}</span>
        {picked ? (
          <span className="answered-image">
            You chose: <ImageChips images={[picked]} among={offered} label="The image you chose" />
          </span>
        ) : q.answered !== undefined ? (
          <span>
            You answered: <strong>{q.answered}</strong>
          </span>
        ) : (
          <span>Not answered</span>
        )}
      </div>
    );
  }
  answers.push(...heardAt(from, Infinity), ...steers.filter((s) => !s.heard).map(steered));
  // The model this turn went to, as fixed when it started; old transcripts and turns that never reached one show none.
  const recipient = turnRecipient(m);
  const reply = !!r && answerOnly(r, !!(onContinue || onRetry));
  // Said under the turn where the thread starts with a model or moves to another, and where the turn has no details to
  // hold it; otherwise it is in the turn's details. A running turn's model is in the run strip.
  const modelLine = !!r && !!recipient && (modelChanged || (!reply && !(m.activities ?? []).length));
  return (
    <div className="msg-ai" aria-busy={chatBusy(live, waitingHere)} data-message-id={m.id} data-run-id={m.runId}>
      <span className="sr-only">AI: </span>
      {!r && taken.length > 0 && <Steps items={taken} waiting={waitingHere} recent={4} />}
      {!r && m.text && (
        <div className="text">
          <Md text={m.text} />
        </div>
      )}
      {/* Getting started is said in the run strip, the one place a run's progress is shown. */}
      {!r && answers}
      {/* A finished turn that changed nothing is its answer; any other is one card that leads with its result. What was
          asked and answered on the way sits inside either. */}
      {r && reply && (
        <Reply m={m} recipient={modelLine ? null : recipient} latest={latest} canCompose={canCompose}>
          {answers.length > 0 ? answers : null}
        </Reply>
      )}
      {r && !reply && (
        <ResultCard
          m={m}
          recipient={modelLine ? null : recipient}
          undoable={undoable}
          reviewEntry={reviewEntry}
          latest={latest}
          canCompose={canCompose}
          onUndo={onUndo}
          onReview={onReview}
          onContinue={onContinue && (() => onContinue(m.id))}
          onRetry={onRetry && (() => onRetry(m.id))}
          continueNote={continueNote}
          continueLabel={continueLabel}
        >
          {answers.length > 0 ? answers : null}
        </ResultCard>
      )}
      {modelLine && recipient && (
        <div className="turn-model">
          <Cpu aria-hidden="true" />
          <Tooltip label={fullModelId(recipient)}>
            <span>
              <span className="sr-only">{r && !recipient.unanswered ? 'Handled by ' : 'Sent to '}</span>
              {turnModelText(recipient)}
              {/* The tier automatic routing chose, and the one that tried first when it escalated (#3866). */}
              {turnTierText(recipient) ? ` on the ${turnTierText(recipient)}` : ''}
            </span>
          </Tooltip>
        </div>
      )}
    </div>
  );
});
