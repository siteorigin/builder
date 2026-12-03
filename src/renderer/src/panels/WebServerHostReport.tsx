/**
 * What Test and connect found the author's own web server can run (#3336), on the card of the target it was found for:
 * the host report, plain text copied in one click, to send if the author asks for help. The web server form hands it
 * here as the target is saved (rememberHostReport), as the form itself is put away then. It is offered while the editor
 * is open, for that target in that project and no other: a target changed or another project opened has none.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { HostingBinding } from '@shared/hosting';
import type { WebServerHostReport as HostReport } from '@shared/web-server-app';
import { useStore } from '../store';
import './WebServerPanel.css';

/** The target a host report was found for: the same server, account and folder, and no other. */
export const hostReportKey = (b: HostingBinding): string => (b.server ? JSON.stringify([b.id, b.server.protocol, b.server.host, b.server.port, b.server.username, b.server.folder]) : '');

interface Found {
  key: string;
  workspace: string | undefined;
  report: HostReport;
}

/** The host report Test and connect last found. */
let found: Found | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const kept = () => found;

/** Keep the host report Test and connect found for `binding`, saved in the project at `workspace`. */
export function rememberHostReport(binding: HostingBinding, workspace: string | undefined, report: HostReport): void {
  found = { key: hostReportKey(binding), workspace, report };
  for (const listener of listeners) listener();
}

export function WebServerHostReport({ binding }: { binding: HostingBinding }) {
  const workspace = useStore((s) => s.snapshot?.workspaceKey);
  const last = useSyncExternalStore(subscribe, kept);
  const report = last && last.key === hostReportKey(binding) && last.workspace === workspace ? last.report : null;
  /** Whether Copy host report worked, said for three seconds; once it hasn't, the report shows to select and copy by hand. */
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  // A report found again starts over.
  useEffect(() => {
    setCopied(null);
    setShown(false);
  }, [report]);
  if (!report) return null;
  const copy = () => {
    setCopied(null);
    void (navigator.clipboard?.writeText(report.text) ?? Promise.reject(new Error('No clipboard'))).then(
      () => setCopied('yes'),
      () => (setCopied('no'), setShown(true))
    );
  };
  return (
    <div className="web-server-report" data-testid="web-server-host-report">
      <p className="web-server-report-note">Test and connect also checked what this server can run. The host report says what it found, to send if you ask for help.</p>
      <button type="button" className="btn btn-sm" onClick={copy}>
        {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy host report'}
      </button>
      <span className="sr-only" role="status">
        {copied === 'yes' ? 'Host report copied.' : copied === 'no' ? 'Could not copy the host report. Select it below and copy it instead.' : ''}
      </span>
      {shown && <textarea className="input web-server-report-text" readOnly rows={8} value={report.text} aria-label="Host report" spellCheck={false} />}
    </div>
  );
}
