/**
 * What Test and connect found the author's own web server can run (#3336): the host report, plain text copied in one
 * click, to send if the author asks for help. The web server form hands it here as the target is saved
 * (rememberHostReport), and it is offered where the saved target is seen: on the target's card once where it
 * publishes is settled, and in the web server form while the destinations are open. It lasts while the editor is
 * open, for the target it was found for (the same server, account, folder, way of signing in and server identity) in
 * the same project, and no other.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Copy } from 'lucide-react';
import type { HostingBinding, WebServerFolder } from '@shared/hosting';
import type { WebServerHostReport as HostReport, WebServerNodeUnavailable } from '@shared/web-server-app';
import { useStore } from '../store';
import './WebServerPanel.css';

/** The target a host report was found for: any change to the server, who signs in there, or its identity is another. */
export const hostReportKey = (b: HostingBinding): string =>
  b.server ? JSON.stringify([b.id, b.server.protocol, b.server.host, b.server.port, b.server.username, b.server.folder, b.server.auth, b.server.trustedFingerprint]) : '';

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

/**
 * The account a host report says what can run for (#3343): the same user on the same server, over SFTP or FTPS and at
 * any port, as the main process takes it.
 */
export const hostReportAccount = (server: Pick<WebServerFolder, 'host' | 'username'>): string => JSON.stringify([server.host, server.username]);

/** The accounts host reports found run no Node.js apps, with why, by the project they were found from (#3343). */
let unavailable: ReadonlyMap<string, { workspace: string | undefined; reason: WebServerNodeUnavailable }> = new Map();
const unavailableNow = () => unavailable;

/**
 * Keep what `report` found of the Node.js apps of `account` (hostReportAccount), from the project at `workspace`: that
 * they are unavailable, until a report finds them available. One that can't tell (FTPS, which runs no commands)
 * leaves it as it was.
 */
export function rememberNodeApps(account: string, workspace: string | undefined, report: HostReport): void {
  if (report.status === 'unknown') return;
  const next = new Map(unavailable);
  if (report.status === 'unavailable') next.set(account, { workspace, reason: report.reason });
  else if (!next.delete(account)) return;
  unavailable = next;
  for (const listener of listeners) listener();
}

/** Why the Node.js apps of `account` are unavailable, as a host report from the open project found it; null when none did. */
export function useNodeAppsUnavailable(account: string | null): WebServerNodeUnavailable | null {
  const workspace = useStore((s) => s.snapshot?.workspaceKey);
  const known = useSyncExternalStore(subscribe, unavailableNow);
  const said = account === null ? undefined : known.get(account);
  return said && said.workspace === workspace ? said.reason : null;
}

/** Keep the host report Test and connect found for `binding`, saved in the project at `workspace`. */
export function rememberHostReport(binding: HostingBinding, workspace: string | undefined, report: HostReport): void {
  found = { key: hostReportKey(binding), workspace, report };
  if (binding.server) rememberNodeApps(hostReportAccount(binding.server), workspace, report);
  for (const listener of listeners) listener();
}

export function WebServerHostReport({ binding }: { binding: HostingBinding }) {
  const workspace = useStore((s) => s.snapshot?.workspaceKey);
  const last = useSyncExternalStore(subscribe, kept);
  const report = last && last.key === hostReportKey(binding) && last.workspace === workspace ? last.report : null;
  /** What the latest Copy host report came to: said until the next, and “copied” for three seconds. */
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  /** Shown once copying failed, to select and copy by hand. */
  const [shown, setShown] = useState(false);
  /** Counts each copy, and each report found: only the latest copy's outcome is said. */
  const attempt = useRef(0);
  useEffect(() => {
    if (copied !== 'yes') return;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  // A report found again starts over.
  useEffect(() => {
    attempt.current++;
    setCopied(null);
    setShown(false);
  }, [report]);
  if (!report) return null;
  const copy = () => {
    const mine = ++attempt.current;
    setCopied(null);
    const failed = () => {
      if (attempt.current !== mine) return;
      setCopied('no');
      setShown(true);
    };
    try {
      void (navigator.clipboard?.writeText(report.text) ?? Promise.reject(new Error('No clipboard'))).then(() => attempt.current === mine && setCopied('yes'), failed);
    } catch {
      failed();
    }
  };
  return (
    <div className="web-server-report" data-testid="web-server-host-report">
      <p className="web-server-report-note">Test and connect also checked what this server can run. The host report says what it found, to send if you ask for help.</p>
      <button type="button" className="btn btn-sm" onClick={copy}>
        <Copy size={13} aria-hidden /> Copy host report
      </button>
      <span className="web-server-report-said" role="status">
        {copied === 'yes' ? 'Copied.' : copied === 'no' ? 'Couldn’t copy it. Select the report below and copy it instead.' : ''}
      </span>
      {shown && <textarea className="input web-server-report-text" readOnly rows={8} value={report.text} aria-label="Host report" spellCheck={false} />}
    </div>
  );
}
