import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Tooltip } from './Tooltip';

/**
 * A quiet Copy button for a block of text shown beside it (a file's preview, a page's JSON-LD): it says so in place and
 * to screen readers, and goes back to "Copy" after a moment. `what` names the text, as in "Copy llms.txt". `compact`
 * draws it as its glyph alone, its words in a tooltip, for a row where it has a fixed place (a reply's last row).
 */
export function CopyText({
  text,
  what,
  className = '',
  compact = false
}: {
  text: string;
  what: string;
  className?: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState<boolean | 'failed'>(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Counts each copy and each new text: a copy's outcome is said only while it is the latest, and the text unchanged. */
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current++;
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  // A new text is not the copied one.
  useEffect(() => {
    attempt.current++;
    if (timer.current) clearTimeout(timer.current);
    setCopied(false);
  }, [text]);
  const copy = () => {
    const mine = ++attempt.current;
    const said = (outcome: true | 'failed', ms: number) => {
      if (attempt.current !== mine) return;
      setCopied(outcome);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), ms);
    };
    void navigator.clipboard?.writeText(text).then(
      () => said(true, 2400),
      () => said('failed', 4000)
    );
  };
  const words = copied === true ? 'Copied' : copied ? 'Couldn’t copy' : 'Copy';
  const button = (
    <button
      type="button"
      className={`btn btn-sm btn-ghost copy-text${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`}
      onClick={copy}
      aria-label={`Copy ${what}`}
    >
      {copied === true ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {!compact && words}
    </button>
  );
  return (
    <>
      {compact ? <Tooltip label={words}>{button}</Tooltip> : button}
      <span className="sr-only" role="status">
        {copied === true ? `${what} copied.` : copied ? `${what} couldn’t be copied.` : ''}
      </span>
    </>
  );
}
