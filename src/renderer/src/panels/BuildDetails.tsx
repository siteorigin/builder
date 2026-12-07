import { useId, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { DisclosureMark } from '../components/Disclosure';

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
  const toggle = (
    <button type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
      <DisclosureMark />
      Technical details
    </button>
  );
  const copyRow = (
    <>
      <button type="button" className="btn btn-sm" onClick={() => void copy()}>
        <Copy size={13} /> Copy details
      </button>
      <span className="faint" role="status" style={{ fontSize: 12 }}>
        {copied === 'copied' ? 'Copied to the clipboard.' : copied === 'failed' ? 'Could not copy. Select the details and copy them.' : ''}
      </span>
    </>
  );
  return (
    <div className="build-details" data-testid="export-build-details">
      {/* The way to fix it first, then the report to send, copied whether or not it is open, with the fold under them.
          With no fix to lead, the fold leads the one row, so Tab goes from it straight into the report it opens. */}
      {fix ? (
        <>
          <div className="row wrap" style={{ gap: 6 }}>
            {fix}
            {copyRow}
          </div>
          {toggle}
        </>
      ) : (
        <div className="row wrap build-details-row" style={{ gap: 6 }}>
          {toggle}
          {copyRow}
        </div>
      )}
      <div id={bodyId} hidden={!open}>
        <pre tabIndex={0} aria-label="Technical details of the failed build" data-testid="export-build-details-text">
          {text}
        </pre>
      </div>
    </div>
  );
}
