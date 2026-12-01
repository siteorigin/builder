/**
 * The parts every destination on Publish to web is built from (Cloudflare, Netlify, Vercel and a Git repository), so
 * switching between them never moves anything: a head (the mark, the name, whether it is connected, and Disconnect),
 * then either the token form (one line of what is needed, the token field with Test and connect beside it, where the
 * token is kept, the result of the test, then the help links), or the sites to publish to, as rows with Use beside each.
 */
import type { FormEvent, ReactNode } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, RefreshCw } from 'lucide-react';
import type { HostingProviderId } from '@shared/hosting';
import { HostMark } from '../components/HostMark';
import { api } from '../store';

/** Where a token is kept, said under every token field the same way. */
export const TOKEN_KEPT = 'Kept on this computer, outside the project, and never shown again.';

/**
 * A destination's head once it is connected: its mark and name, as whom, and Disconnect. Not before: the destination's
 * card above already names it and says it is not connected.
 */
export function HostHead({ mark, title, titleId, status, statusTestId, detail, connected, children }: { mark: ReactNode; title: string; titleId?: string; status: string; statusTestId?: string; /** A line under the status: how the account was connected, say. */ detail?: ReactNode; connected: boolean; /** Disconnect, when connected. */ children?: ReactNode }) {
  if (!connected)
    return (
      <span className="sr-only" id={titleId} data-testid={statusTestId}>
        {status}
      </span>
    );
  return (
    <div className="host-panel-head">
      {mark}
      <span className="host-panel-title">
        <strong id={titleId}>{title}</strong>
        <span className={`host-panel-state${connected ? ' is-connected' : ''}`}>
          {connected && <CircleCheck aria-hidden />}
          <span data-testid={statusTestId}>{status}</span>
        </span>
        {detail}
      </span>
      {children}
    </div>
  );
}

/** A host's mark at the size every head draws it. */
export const HeadMark = ({ provider }: { provider: HostingProviderId }) => <HostMark provider={provider} size={20} decorative className="host-panel-mark" />;

/** A link out to the host's own pages, opened in the browser: the same style and the same trailing glyph everywhere. */
export function HostLink({ url, children, disabled }: { url: string; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className="link-btn host-plan-link" disabled={disabled} onClick={() => void api.app.openExternal(url)}>
      {children} <ExternalLink size={12} aria-hidden />
    </button>
  );
}

/** A problem said beside what it is about, as an alert. */
export function HostProblem({ id, testId, children }: { id?: string; testId?: string; children: ReactNode }) {
  return (
    <p className="host-panel-problem" id={id} role="alert" data-testid={testId}>
      <CircleAlert aria-hidden /> <span>{children}</span>
    </p>
  );
}

/**
 * Connecting a token, tested with the host before it is kept: what is needed in a line, the field with Test and
 * connect beside it, where the token is kept, what the test found, and the help links. `input` is the panel's own
 * field (its value, refs and description are its to keep); `more` goes under the line of what is needed (a fold of
 * the permissions a token needs, say).
 */
export function HostTokenForm({ inputId, label, intro, more, input, testing, problem, links, onSubmit, submitDisabled, secondary, labelledBy, hintId }: { inputId: string; label: string; intro: ReactNode; more?: ReactNode; input: ReactNode; testing: boolean; problem?: ReactNode; links: ReactNode; onSubmit: (e: FormEvent) => void; submitDisabled?: boolean; /** Another way to connect comes first (a browser sign-in, #2636): Test and connect is not the primary action. */ secondary?: boolean; labelledBy?: string; hintId: string }) {
  return (
    <form className="host-panel-form" onSubmit={onSubmit} noValidate>
      <p className="host-panel-text" id={labelledBy}>
        {intro}
      </p>
      {more}
      <div className="field">
        <label htmlFor={inputId}>{label}</label>
        <div className="host-panel-row">
          {input}
          <button type="submit" className={secondary ? 'btn host-panel-test' : 'btn btn-primary host-panel-test'} aria-disabled={submitDisabled || undefined}>
            {testing ? 'Testing…' : 'Test and connect'}
          </button>
        </div>
        {problem}
        <span className="field-hint" id={hintId}>
          {TOKEN_KEPT}
        </span>
      </div>
      <div className="host-connect-links">{links}</div>
    </form>
  );
}

/** What a token test found when it worked, said in place until another action. */
export function HostVerified({ children }: { children: ReactNode }) {
  return (
    <p className="host-panel-verified">
      <CircleCheck aria-hidden /> <span>{children}</span>
    </p>
  );
}

export interface HostSiteRow {
  id: string;
  name: string;
  url?: string | null;
  /** The team or account it is in, said above its rows when the token reaches more than one. */
  group?: string;
  /** A word about it under its name: where the handover note says the project was published (#2655), say. */
  note?: ReactNode;
}

/**
 * The sites (or projects, or Workers) the token reaches, as rows: each named with its address, the one this project
 * publishes to marked, and Use beside the others. Refresh reads them again.
 */
export function HostSiteList({ headId, title, rows, boundId, onUse, disabled, empty, onRefresh, refreshDisabled, testId }: { headId: string; title: string; rows: HostSiteRow[]; boundId: string; onUse: (id: string) => void; disabled: boolean; empty: ReactNode; onRefresh?: () => void; refreshDisabled?: boolean; testId?: string }) {
  const groups = [...new Set(rows.map((r) => r.group ?? ''))];
  const row = (s: HostSiteRow) => (
    <li key={s.id} className={s.id === boundId ? 'is-bound' : undefined}>
      <span className="host-panel-site">
        <strong>{s.name}</strong>
        {s.note && <span className="faint">{s.note}</span>}
        {s.url && (
          <span className="faint">
            <bdi dir="ltr">{s.url}</bdi>
          </span>
        )}
      </span>
      {s.id === boundId ? (
        <span className="host-panel-chosen">
          <CircleCheck aria-hidden /> Publishing here
        </span>
      ) : (
        <button type="button" className="btn btn-sm" aria-disabled={disabled || undefined} aria-label={`Use ${s.name}`} onClick={() => !disabled && onUse(s.id)}>
          Use
        </button>
      )}
    </li>
  );
  return (
    <div className="host-panel-list">
      <div className="host-panel-list-head">
        <h4 id={headId}>{title}</h4>
        {onRefresh && (
          <button type="button" className="btn btn-sm btn-ghost" aria-disabled={refreshDisabled || undefined} onClick={() => !refreshDisabled && onRefresh()}>
            <RefreshCw size={13} aria-hidden /> Refresh
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        empty ? <p className="host-panel-text faint">{empty}</p> : null
      ) : groups.length > 1 ? (
        <div className="host-panel-groups" data-testid={testId}>
          {groups.map((g, i) => (
            <div key={g} className="host-panel-group">
              <span className="host-panel-group-name" id={`${headId}-${i}`}>
                {g}
              </span>
              <ul className="host-panel-sites" aria-labelledby={`${headId} ${headId}-${i}`}>
                {rows.filter((r) => (r.group ?? '') === g).map(row)}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <ul className="host-panel-sites" aria-labelledby={headId} data-testid={testId}>
          {rows.map(row)}
        </ul>
      )}
    </div>
  );
}
