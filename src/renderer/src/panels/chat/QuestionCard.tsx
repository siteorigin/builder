import { Globe } from 'lucide-react';
import { choiceDescription } from '@shared/api';
import { SAYS_DEVELOPER_MODE } from '@pipeline/developer-mode';
import { offeredImages } from '../../lib/chatQuestions';
import { requestRoutingReview } from '../../lib/formRoutingReview';
import { ImageChoices, MissingImageChoices } from '../../components/ChatImages';
import { QuestionChoice } from '../../components/QuestionChoice';
import { markScrolled, measureQuestion } from './layout';
import { widenNote } from './scope';
import { DeveloperModeOffer } from './TurnParts';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { RunStripParts } from './runStripParts';
import type { AnswersAndFiles } from './answersAndFiles';

/** The question the AI waits on, with the answers it offers. */
export function QuestionCard(chat: {
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  strip: RunStripParts;
  files: AnswersAndFiles;
}) {
  const { conversation, focusComposer } = chat.state;
  const { msgs } = chat.model;
  const { asking, askingKey } = chat.run;
  const { askingHint } = chat.strip;
  const { answer } = chat.files;

  return (
    <>
      {/* Shown whenever a question waits, even if the provider was changed meanwhile: the run still needs it. */}
      {asking && (
        // The question waiting for an answer sits by the composer, which answers it; a choice answers it in one click.
        <div
          className="question-card"
          role="group"
          aria-labelledby="ai-question-text"
          onScroll={markScrolled}
          data-run-id={asking.runId}
          data-message-id={asking.messageId}
          data-question-id={asking.question.id}
        >
          <div className="question-text" id="ai-question-text" ref={measureQuestion}>
            {asking.question.text}
          </div>
          {/* What the app asks the author to allow, as it would be written or sent: an endpoint's code or test request (#1974). */}
          {asking.question.detail && (
            <pre className="question-detail" tabIndex={0} aria-label="What you are asked to allow">
              {asking.question.detail}
            </pre>
          )}
          {/* What yes allows is said right under the question, before how to answer it and before it is given. */}
          {asking.question.widen && (
            <p className="question-scope" id="ai-question-scope">
              <Globe aria-hidden="true" /> {widenNote(conversation, asking.question, asking.messageId)}
            </p>
          )}
          {/* A collaborator's request never gets code, whatever the host's setting, so only the user's own offers it. */}
          {!msgs.find((m) => m.id === asking.messageId)?.guest && SAYS_DEVELOPER_MODE.test(asking.question.text) && (
            <DeveloperModeOffer waiting />
          )}
          {/* The app's question about where forms send is answered in its own dialog, which shows each address before
              and after (#1130); the card opens it again. A long list scrolls the card under its pinned question. */}
          {asking.question.formRouting ? (
            <div className="question-options">
              <div className="choices">
                <QuestionChoice label="Review changes" onChoose={() => requestRoutingReview()} />
              </div>
            </div>
          ) : (
            (offeredImages(asking.question).length > 0 || asking.question.choices.length > 0) && (
              <div className="question-options">
                {offeredImages(asking.question).length > 0 && (
                  <ImageChoices
                    key={askingKey}
                    images={offeredImages(asking.question)}
                    onChoose={(img) => {
                      void answer(asking, img, false);
                      focusComposer();
                    }}
                  />
                )}
                {asking.question.choices.length > 0 && (
                  <div className="choices">
                    {/* A widening question's first choice allows it. It is listed after the answer that keeps the
                        request where it was, so the quickest click never widens it, and it carries the site-wide
                        globe of the note above it. The answers sent are the choices as asked. */}
                    {(asking.question.widen
                      ? asking.question.choices.map((c, i) => ({ c, i })).reverse()
                      : asking.question.choices.map((c, i) => ({ c, i }))
                    ).map(({ c, i }) => {
                      const widens = !!asking.question.widen && i === 0;
                      const keeps = !!asking.question.widen && i === asking.question.choices.length - 1;
                      // A described choice answers with its label alone (#2537).
                      return (
                        <QuestionChoice
                          key={`${i}:${c}`}
                          label={c}
                          description={asking.question.widen ? null : choiceDescription(asking.question, i)}
                          widens={widens}
                          keeps={keeps}
                          scopeId={asking.question.widen && !keeps ? 'ai-question-scope' : undefined}
                          onChoose={() => {
                            void answer(asking, c, false);
                            focusComposer();
                          }}
                        />
                      );
                    })}
                  </div>
                )}
                <MissingImageChoices images={offeredImages(asking.question)} />
              </div>
            )
          )}
          {/* What else to know about answering, after the answers as a footnote: a typed "yes" allows a wider change, who
              the answer goes to, the unsent message kept. The answers and the composer already say how to answer. */}
          {askingHint && (
            <p className="question-hint" id="ai-question-hint">
              {askingHint}
            </p>
          )}
        </div>
      )}
    </>
  );
}
