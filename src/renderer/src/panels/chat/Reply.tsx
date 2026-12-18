import { useId, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { type ChatMessage } from '@shared/api';
import { useStore } from '../../store';
import { type TurnModel } from '@shared/turn-model';
import { storedGeneratedFiles } from '@shared/chat-downloads';
import { checksOf, storedLocations } from '../../lib/result';
import { summaryNow, turnState } from '@shared/turns';
import { CopyText } from '../../components/CopyText';
import { outcome, summaryOf, TokenCount } from './turn';
import { Md } from './Markdown';
import { Locations } from './Locations';
import { GeneratedFiles } from './GeneratedFiles';
import { DeveloperModeOffer, Steps, HandledBy, shownDetail } from './TurnParts';
import { putRequestBack } from './putBack';
import { useFindOpens, useRevealOnOpen } from './layout';
import { ForkFromHere } from './TurnFork';
import { DesignDirections } from './DesignDirections';
import { AnswerSources } from './AnswerSources';

export function Reply({
  m,
  recipient,
  latest = false,
  canCompose = false,
  children
}: {
  m: ChatMessage;
  recipient: TurnModel | null;
  latest?: boolean;
  canCompose?: boolean;
  children?: ReactNode;
}) {
  const history = useStore((s) => s.snapshot?.history);
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const turn = turnState(m, history)!;
  const r = turn.result;
  const [opened, setOpen] = useState(false);
  const detailsId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  useRevealOnOpen(opened, toggle);
  const steps = m.activities ?? [];
  const { passes } = checksOf(r);
  // Find in the transcript opens the details while they hold what it looks for (#4541).
  const found = useFindOpens(() => [...steps.flatMap((a) => [a.label, shownDetail(a)]), ...passes]);
  const open = opened || found;
  const locations = storedLocations(r.locations);
  const files = storedGeneratedFiles(r.files);
  const head = outcome(r);
  const hasDetails = steps.length > 0 || passes.length > 0 || !!recipient;
  const replyText = summaryOf({ ...r, summary: summaryNow(turn) });
  const label = (
    <>
      <span className="reply-icon" aria-hidden="true">
        {head.icon}
      </span>
      <span className="reply-label">
        <span className="reply-outcome-label">{head.label}</span>
        {steps.length > 0 && `, ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`}
      </span>
    </>
  );
  return (
    <div className="reply" data-status={r.status}>
      {/* What was asked on the way comes first, so the answer it led to reads after it. */}
      {children && <div className="result-answers">{children}</div>}
      <div className="reply-text">
        <Md text={replyText} />
      </div>
      {locations.length > 0 && <Locations list={locations} />}
      {files.length > 0 && <GeneratedFiles files={files} />}
      <AnswerSources m={m} reverted={turn.standing === 'undone'} />
      <DesignDirections m={m} />
      {latest && r.needs === 'developer-mode' && (
        <DeveloperModeOffer question={!!r.ask} onRetry={canCompose ? () => void putRequestBack(m, true) : undefined} />
      )}
      <div className="reply-foot turn-foot">
        {hasDetails ? (
          <button ref={toggle} className="reply-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
            {label}
            <ChevronDown className="caret" aria-hidden="true" />
          </button>
        ) : (
          <span className="reply-outcome">{label}</span>
        )}
        {r.usage && devMode && <TokenCount usage={r.usage} />}
        {/* Copy and Fork stay together at the row's end, whatever wraps before them. */}
        <span className="turn-foot-end">
          {replyText.trim() && <CopyText text={replyText} what="reply" className="reply-copy" compact />}
          <ForkFromHere m={m} />
        </span>
      </div>
      {open && (
        <div id={detailsId} className="reply-details">
          {steps.length > 0 && <Steps items={steps} />}
          {passes.length > 0 && steps.length > 0 && (
            <span className="result-label" aria-hidden="true">
              Checks passed
            </span>
          )}
          {passes.length > 0 && (
            <ul className="checks" aria-label="Checks passed">
              {passes.map((v, i) => (
                <li key={i}>
                  <Check aria-hidden="true" />
                  <span>{v}</span>
                </li>
              ))}
            </ul>
          )}
          {recipient && <HandledBy recipient={recipient} />}
        </div>
      )}
    </div>
  );
}
