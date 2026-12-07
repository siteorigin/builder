import { useEffect, useId, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { fixCodeWithAi, type AiFix } from '../lib/code';
import { lineDiff } from '../lib/conflict-versions';

/** Code as the editor holds it, with its line endings made one. */
const sameCode = (a: string, b: string) => a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/** One line of a fix as it is shown: taken out of the author's code, or put in by the AI. */
export interface FixLine {
  kind: 'removed' | 'added';
  /** 1-based, in the version the line belongs to. */
  line: number;
  text: string;
  /** Unchanged lines come before this one since the line shown before it. */
  gap: boolean;
}

/** Past this many changed lines, the rest is counted rather than listed. */
const SHOWN = 80;

/** What the fix changes, line by line, in reading order: each run of the author's lines it takes out, then what it puts in. */
export function fixLines(from: string, to: string): { lines: FixLine[]; more: number } {
  const a = from.replace(/\r\n?/g, '\n');
  const b = to.replace(/\r\n?/g, '\n');
  const removed = lineDiff(a, b).changed;
  const added = lineDiff(b, a).changed;
  const al = a.split('\n');
  const bl = b.split('\n');
  const lines: FixLine[] = [];
  let i = 0;
  let j = 0;
  let gap = false;
  let total = 0;
  while (i < al.length || j < bl.length) {
    if (removed.has(i)) {
      if (total++ < SHOWN) lines.push({ kind: 'removed', line: i + 1, text: al[i], gap });
      gap = false;
      i++;
    } else if (added.has(j)) {
      if (total++ < SHOWN) lines.push({ kind: 'added', line: j + 1, text: bl[j], gap });
      gap = false;
      j++;
    } else {
      // A line both versions share: the matching walk keeps them in step.
      gap = gap || lines.length > 0;
      i++;
      j++;
    }
  }
  return { lines, more: Math.max(0, total - SHOWN) };
}

/**
 * Asking the AI to fix code with errors (#4118): only ever on the author's request, and the fix is only offered,
 * never saved. `offer` is the last answer while the code is still what was sent: any change to the code drops it.
 */
export function useAiCodeFix(code: string, alive: () => boolean, definitionId?: string) {
  const [fixing, setFixing] = useState(false);
  const [answer, setAnswer] = useState<{ from: string; fix: AiFix } | null>(null);
  const asking = useRef(false);
  const offer = answer && sameCode(answer.from, code) ? answer : null;
  const ask = async () => {
    if (asking.current) return;
    asking.current = true;
    const from = code;
    setAnswer(null);
    setFixing(true);
    try {
      const fix = await fixCodeWithAi(from, definitionId);
      // Closed, or stopped: there is nothing to offer.
      if (!alive() || (!fix.ok && fix.cancelled)) return;
      setAnswer({ from, fix });
    } catch {
      if (alive()) setAnswer({ from, fix: { ok: false, message: 'The AI could not be reached. Try again.' } });
    } finally {
      asking.current = false;
      if (alive()) setFixing(false);
    }
  };
  return { fixing, offer, ask: () => void ask(), dismiss: () => setAnswer(null) };
}

/** The footer's way to ask the AI for a fix, marked as the AI's. */
export function AiFixButton({ fixing, disabled, onClick }: { fixing: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button className="btn code-ai-fix-btn" disabled={disabled} aria-disabled={fixing || undefined} onClick={() => !fixing && onClick()}>
      <Sparkles aria-hidden="true" />
      {fixing ? 'Fixing…' : 'Fix with AI'}
    </button>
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
  // The answer takes focus from the Fix with AI button, which it replaces.
  useEffect(() => box.current?.focus(), [offer]);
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
  const { lines, more } = fixLines(offer.from, fix.source);
  return (
    <section ref={box} className="code-ai-fix" aria-labelledby={headId} tabIndex={-1}>
      <p className="code-ai-fix-head" id={headId}>
        <Sparkles aria-hidden="true" />
        <span className="grow">
          <strong>The AI suggests a fix.</strong> {fix.explanation} Nothing is saved until you save.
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
          {more > 0 && <li className="more">{`and ${more} more changed line${more === 1 ? '' : 's'}`}</li>}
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
