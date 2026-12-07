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
import type { HostingBinding } from '@shared/hosting';
import {
  webServerSameNodeAccount,
  type WebServerHostReport as HostReport,
  type WebServerNodeAccount,
  type WebServerNodeUnavailable
} from '@shared/web-server-app';
import { useStore } from '../store';
import './WebServerPanel.css';

/** The target a host report was found for: any change to the server, who signs in there, or its identity is another. */
export const hostReportKey = (b: HostingBinding): string =>
  b.server
    ? JSON.stringify([
        b.id,
        b.server.protocol,
        b.server.host,
        b.server.port,
        b.server.username,
        b.server.folder,
        b.server.auth,
        b.server.trustedFingerprint
      ])
    : '';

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
 * What host reports found of the Node.js apps behind each way in to an account, latest last, by the project they were
 * found from (#3343): why they are unavailable, or null where a report found them running.
 */
let nodeApps: readonly { account: WebServerNodeAccount; workspace: string | undefined; unavailable: WebServerNodeUnavailable | null }[] =
  [];
const nodeAppsNow = () => nodeApps;
const sameWayIn = (a: WebServerNodeAccount, b: WebServerNodeAccount) =>
  a.protocol === b.protocol && a.host === b.host && a.port === b.port && a.username === b.username;

/**
 * Keep what `report` found of the Node.js apps behind `account`, a way in to an account, from the project at
 * `workspace`, in place of what an earlier report found through it. One that can't tell (FTPS, which runs no commands)
 * leaves it as it was.
 */
export function rememberNodeApps(account: WebServerNodeAccount, workspace: string | undefined, report: HostReport): void {
  if (report.status === 'unknown') return;
  const way = { protocol: account.protocol, host: account.host, port: account.port, username: account.username };
  nodeApps = [
    ...nodeApps.filter((u) => u.workspace !== workspace || !sameWayIn(u.account, way)),
    { account: way, workspace, unavailable: report.status === 'unavailable' ? report.reason : null }
  ];
  for (const listener of listeners) listener();
}

/**
 * Why the Node.js apps of the account `account` reaches are unavailable, as the latest host report from the open project
 * that reached that account (webServerSameNodeAccount, as the main process takes it) found it; null when none did.
 */
export function useNodeAppsUnavailable(account: WebServerNodeAccount | null): WebServerNodeUnavailable | null {
  const workspace = useStore((s) => s.snapshot?.workspaceKey);
  const known = useSyncExternalStore(subscribe, nodeAppsNow);
  if (!account) return null;
  for (let i = known.length - 1; i >= 0; i--)
    if (known[i].workspace === workspace && webServerSameNodeAccount(known[i].account, account)) return known[i].unavailable;
  return null;
}

/** Keep the host report Test and connect found for `binding`, saved in the project at `workspace`. */
export function rememberHostReport(binding: HostingBinding, workspace: string | undefined, report: HostReport): void {
  found = { key: hostReportKey(binding), workspace, report };
  if (binding.server) rememberNodeApps(binding.server, workspace, report);
  for (const listener of listeners) listener();
}

export function WebServerHostReport({ binding }: { binding: HostingBinding }) {
  const workspace = useStore((s) => s.snapshot?.workspaceKey);
  const last = useSyncExternalStore(subscribe, kept);
  const report = last && last.key === hostReportKey(binding) && last.workspace === workspace ? last.report : null;
  return <HostReportCopy report={report} />;
}

/** The host report to copy, for a report found: beside a saved target, or beside the error a test stopped with (#4241). */
export function HostReportCopy({ report }: { report: HostReport | null }) {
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
      void (navigator.clipboard?.writeText(report.text) ?? Promise.reject(new Error('No clipboard'))).then(
        () => attempt.current === mine && setCopied('yes'),
        failed
      );
    } catch {
      failed();
    }
  };
  return (
    <div className="web-server-report" data-testid="web-server-host-report">
      <p className="web-server-report-note">
        Test and connect also checked what this server can run. The host report says what it found, to send if you ask for help.
      </p>
      <button type="button" className="btn btn-sm" onClick={copy}>
        <Copy size={13} aria-hidden /> Copy host report
      </button>
      <span className="web-server-report-said" role="status">
        {copied === 'yes' ? 'Copied.' : copied === 'no' ? 'Couldn’t copy it. Select the report below and copy it instead.' : ''}
      </span>
      {shown && (
        <textarea
          className="input web-server-report-text"
          readOnly
          rows={8}
          value={report.text}
          aria-label="Host report"
          spellCheck={false}
        />
      )}
    </div>
  );
}
