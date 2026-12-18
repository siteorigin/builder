import { useEffect, useId, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { codeFixRecipient, fixCodeWithAi, type AiFix } from '../lib/code';
import { useStore } from '../store';
import { useEditorModels } from '../lib/editor-models';
import type { SourceManifest } from '@shared/api';
import { FIX_LINES_SHOWN, fixLines } from '../lib/conflict-versions';
import { Tooltip } from '../components/Tooltip';

/** How many more lines of a long fix each Show more adds. */
const MORE_LINES = 400;

/** Code as the editor holds it, with its line endings made one. */
const sameCode = (a: string, b: string) => a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/**
 * Asking the AI to fix code with errors (#4118): only ever on the author's request, and the fix is only offered,
 * never saved. The answer belongs to the code that was sent: one that arrives after the code changed is dropped, and
 * any later change to the code drops the answer shown (an Undo back to the same text does not bring it back).
 */
export function useAiCodeFix(code: string, alive: () => boolean, manifest?: SourceManifest) {
  const [fixing, setFixing] = useState(false);
  const [answer, setAnswer] = useState<{ from: string; fix: AiFix } | null>(null);
  // Set the moment a fix is asked for, so a save pressed before the next render still sees it.
  const asking = useRef(false);
  // Counts each change to the code, so an answer for code that changed and changed back (A, B, A) is still dropped.
  const edits = useRef(0);
  const seen = useRef(code);
  if (!sameCode(seen.current, code)) {
    seen.current = code;
    edits.current++;
  }
  const [answerAt, setAnswerAt] = useState(0);
  const current = !!answer && answerAt === edits.current && sameCode(answer.from, code);
  useEffect(() => {
    if (answer && !current) setAnswer(null);
  }, [answer, current]);
  const offer = current ? answer : null;
  const ask = async () => {
    if (asking.current) return;
    asking.current = true;
    const from = code;
    const at = edits.current;
    setAnswer(null);
    setFixing(true);
    try {
      const fix = await fixCodeWithAi(from, manifest);
      // Closed, stopped, or the code changed meanwhile (a Properties action, a newer version taken): nothing to offer.
      if (!alive() || (!fix.ok && fix.cancelled) || edits.current !== at) return;
      setAnswerAt(at);
      setAnswer({ from, fix });
    } catch {
      if (!alive() || edits.current !== at) return;
      setAnswerAt(at);
      setAnswer({ from, fix: { ok: false, message: 'The AI could not be reached. Try again.' } });
    } finally {
      asking.current = false;
      if (alive()) setFixing(false);
    }
  };
  return {
    fixing,
    /** True from the moment a fix is asked for until its answer is in: nothing is saved meanwhile. */
    busy: () => asking.current,
    offer,
    ask: () => void ask(),
    dismiss: () => setAnswer(null)
  };
}

/** The footer's way to ask the AI for a fix, marked as the AI's, and saying where the code goes. */
export function AiFixButton({ fixing, disabled, onClick }: { fixing: boolean; disabled: boolean; onClick: () => void }) {
  const recipient = useStore(codeFixRecipient);
  const local = !!recipient && recipient !== 'provider';
  const status = useEditorModels(local);
  const waiting = local && status?.active !== recipient;
  const note = waiting
    ? 'Start the selected Studio One model in App settings under Downloads to suggest a fix.'
    : local
      ? 'Uses Studio One on this computer. You see its fix before anything is saved.'
      : 'Sends this code to your AI provider. You see its fix before anything is saved.';
  return (
    <Tooltip state={note} side="top">
      <button
        className="btn code-ai-fix-btn"
        disabled={disabled || waiting}
        aria-disabled={fixing || undefined}
        onClick={() => !fixing && onClick()}
      >
        <Sparkles aria-hidden="true" />
        {fixing ? 'Fixing…' : 'Fix with AI'}
      </button>
    </Tooltip>
  );
}

/**
 * The AI's answer, shown before anything is saved: what it changed, line by line, with its explanation, to take into
 * the editor (still unsaved, and Undo there brings the author's code back) or to leave. A fix that failed says why.
 */
export function AiFixOffer({
  offer,
  disabled,
  onUse,
  onDismiss
}: {
  offer: { from: string; fix: AiFix };
  disabled: boolean;
  onUse: (source: string) => void;
  onDismiss: () => void;
}) {
  const headId = useId();
  const box = useRef<HTMLElement>(null);
  // Every change is there to see before the fix is taken: a long list shows more on request, a page at a time, so a
  // huge fix never mounts all its lines at once and the button (with the keyboard's focus) stays until all are shown.
  const [shown, setShown] = useState(FIX_LINES_SHOWN);
  // The answer takes focus from the Fix with AI button it answers; focus the author moved elsewhere stays there.
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body || at.closest('.code-ai-fix-btn')) box.current?.focus();
  }, [offer]);
  const { fix } = offer;
  if (!fix.ok)
    return (
      <section ref={box} className="scope-note code-ai-fix failed" aria-labelledby={headId} tabIndex={-1} role="alert">
        <Sparkles aria-hidden="true" />
        <span className="grow" id={headId}>
          <strong>The AI couldn’t fix this.</strong> {fix.message}
        </span>
        <button className="btn btn-sm" onClick={onDismiss}>
          Dismiss
        </button>
      </section>
    );
  const { lines, more, approximate } = fixLines(offer.from, fix.source, shown);
  return (
    <section ref={box} className="code-ai-fix" aria-labelledby={headId} tabIndex={-1}>
      <p className="code-ai-fix-head" id={headId}>
        <Sparkles aria-hidden="true" />
        <span className="grow">
          <strong>The AI suggests a fix.</strong> {fix.explanation} Nothing is saved until you save.
          {approximate && ' The code is too long to compare line by line, so every line from its first change to its last is listed.'}
        </span>
      </p>
      {lines.length > 0 && (
        <ol className="code-ai-diff" aria-label="What the AI changed">
          {lines.map((l, k) => (
            <li key={k} className={`${l.kind}${l.gap && k > 0 ? ' gap' : ''}`}>
              <span className="code-ai-diff-mark" aria-hidden="true">
                {l.kind === 'removed' ? '−' : '+'}
              </span>
              <span className="sr-only">{l.kind === 'removed' ? `Removed line ${l.line}: ` : `Added line ${l.line}: `}</span>
              <span className="code-ai-diff-line" aria-hidden="true">
                {l.line}
              </span>
              <code>{l.text || ' '}</code>
            </li>
          ))}
          {more > 0 && (
            <li className="more">
              <button type="button" className="btn btn-sm" onClick={() => setShown((n) => n + MORE_LINES)}>
                {`Show ${Math.min(more, MORE_LINES)} more of ${more} ${approximate ? '' : 'changed '}line${more === 1 ? '' : 's'}`}
              </button>
            </li>
          )}
        </ol>
      )}
      <div className="code-ai-fix-actions">
        <button className="btn btn-sm btn-primary" disabled={disabled} onClick={() => onUse(fix.source)}>
          Use the AI’s fix
        </button>
        <button className="btn btn-sm" disabled={disabled} onClick={onDismiss}>
          Keep my code
        </button>
      </div>
    </section>
  );
}
