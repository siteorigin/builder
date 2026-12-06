import { useId, useState, type ReactNode } from 'react';
import { ChevronRight, Copy } from 'lucide-react';

/**
 * What a failed build said, for the author to read and copy into a support request. Copying works with the details
 * closed; a clipboard that is unavailable or refuses says so, and the text can still be selected.
 */
export function BuildDetails({ text, fix }: { text: string; fix?: ReactNode }) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('copied');
    } catch {
      setCopied('failed');
      setOpen(true);
    }
  };
  return (
    <div className="build-details" data-testid="export-build-details">
      <div className="row wrap" style={{ gap: 6 }}>
        {fix}
        <button
          type="button"
          className="btn btn-sm btn-ghost export-details-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight size={14} /> Technical details
        </button>
        <button type="button" className="btn btn-sm" onClick={() => void copy()}>
          <Copy size={13} /> Copy details
        </button>
        <span className="faint" role="status" style={{ fontSize: 12 }}>
          {copied === 'copied'
            ? 'Copied to the clipboard.'
            : copied === 'failed'
              ? 'Could not copy. Select the details and copy them.'
              : ''}
        </span>
      </div>
      <div id={bodyId} hidden={!open}>
        <pre tabIndex={0} aria-label="Technical details of the failed build" data-testid="export-build-details-text">
          {text}
        </pre>
      </div>
    </div>
  );
}
