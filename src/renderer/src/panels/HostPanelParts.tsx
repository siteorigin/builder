/**
 * The parts every destination on Publish to web is built from (Cloudflare, Netlify, Vercel and a Git repository), so
 * switching between them never moves anything: a head (the mark, the name, whether it is connected, and Disconnect),
 * then either the token form (numbered steps: make an account when there is none yet, make a token, paste it into the
 * field with Test and connect beside it), or the sites to publish to, as rows with Use beside each.
 */
import { cloneElement, isValidElement, useLayoutEffect, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, ExternalLink } from 'lucide-react';
import type { HostingProviderId } from '@shared/hosting';
import { HostMark } from '../components/HostMark';
import { Disclosure } from '../components/Disclosure';
import { api } from '../store';

/** Where a token is kept, said under every token field the same way. */
export const TOKEN_KEPT = 'Kept on this computer, outside your website’s files, and never shown again.';

/**
 * A destination's head once it is connected: one line, as whom (and how), with Disconnect. The destination select above
 * already shows its mark and name, so they are not drawn again: the name is kept for readers of the region alone. Not
 * before it is connected: the select says that it isn't.
 */
export function HostHead({ title, titleId, status, statusTestId, detail, connected, refused, children }: { /** Unused: the select above draws the mark. */ mark?: ReactNode; title: string; titleId?: string; status: string; statusTestId?: string; /** After the status: how the account was connected, say. */ detail?: ReactNode; connected: boolean; /** The host refuses the saved token (#3073): the status says so, never as connected. */ refused?: boolean; /** Disconnect, when connected. */ children?: ReactNode }) {
  if (!connected)
    return (
      <span className="sr-only" id={titleId}>
        {title}: <span data-testid={statusTestId}>{status}</span>
      </span>
    );
  return (
    <div className="host-panel-head">
      <span className="host-panel-title">
        <strong className="sr-only" id={titleId}>
          {title}
        </strong>
        <span className={`host-panel-state ${refused ? 'is-refused' : 'is-connected'}`}>
          {refused ? <CircleAlert aria-hidden /> : <CircleCheck aria-hidden />}
          <span data-testid={statusTestId}>{status}</span>
        </span>
        {detail && (
          <>
            <span className="host-panel-sep" aria-hidden>
              ·
            </span>
            {detail}
          </>
        )}
      </span>
      {children}
    </div>
  );
}

/** A host's mark at the size every head draws it. */
export const HeadMark = ({ provider }: { provider: HostingProviderId }) => <HostMark provider={provider} size={20} decorative className="host-panel-mark" />;

/** A link out to the host's own pages, opened in the browser: the same style and the same trailing glyph everywhere. */
export function HostLink({ url, children, disabled, emphasis, onOpened }: { url: string; children: ReactNode; disabled?: boolean; /** The step's action now (a token to make before one is pasted): drawn as the primary button. */ emphasis?: boolean; /** Opened in the browser: where the author goes next here (the field to paste into, say). */ onOpened?: () => void }) {
  return (
    <button type="button" className={emphasis ? 'btn btn-primary host-step-go' : 'link-btn host-plan-link'} disabled={disabled} onClick={() => (void api.app.openExternal(url), onOpened?.())}>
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
 * Connecting a token, tested with the host before it is kept, as numbered steps in the order they are taken. Given
 * `account` (the link to make a free account), it is three, for someone with nothing yet: make an account, make the
 * token (`token`, with `tokenNote` under it and `more` beside it: the permissions it needs, say), then paste it into the
 * field with Test and connect beside it. Without it (another account added, a refused token replaced, #3082) it is two:
 * make the token, then paste it, with `more` under the field. `intro` is the one line above the steps, left out where a
 * heading above the form already says what this is (`labelledBy` then names it). `onCancel` puts Cancel beside Test and
 * connect. `input` is the panel's own field (its value, refs and description are its to keep), and where it is kept,
 * and what the test found, are said under it.
 */
export function HostTokenForm({ inputId, label, intro, more, input, testing, problem, account, token, tokenNote, onSubmit, submitDisabled, onCancel, cancelDisabled, secondary, labelledBy, hintId }: { inputId: string; label: string; /** Left out where a heading above the form, `labelledBy`, says what it is for. */ intro?: ReactNode; more?: ReactNode; input: ReactNode; testing: boolean; problem?: ReactNode; /** Step 1 of three: the link to make a free account. Left out, the steps are two: make the token, then paste it. */ account?: ReactNode; /** The step that makes the token: the link to the host's page for it. */ token: ReactNode; /** Under the token's link: what the link does. */ tokenNote?: ReactNode; onSubmit: (e: FormEvent) => void; submitDisabled?: boolean; /** Called off (another account no longer added): Cancel, beside Test and connect. */ onCancel?: () => void; /** Cancel is held while a change is under way. */ cancelDisabled?: boolean; /** Another way to connect comes first (a browser sign-in, #2636): Test and connect is not the primary action. */ secondary?: boolean; labelledBy?: string; hintId: string }) {
  // Test and connect is the step's action once there is a token to test: before that, the steps above it are what to do
  // next, and a filled button would ask for a token the author doesn't have yet.
  const [filled, setFilled] = useState(false);
  // The field's value as it is now, after every drawing: a token kept from before counts, and one the panel cleared
  // (refused, say) doesn't.
  useLayoutEffect(() => {
    const now = !!(document.getElementById(inputId) as HTMLInputElement | null)?.value?.trim();
    if (now !== filled) setFilled(now);
  });
  const primary = !secondary && filled;
  const field = (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <div className="host-panel-row" onInput={(e) => setFilled(!!(e.target as HTMLInputElement).value?.trim())}>
        {input}
        <button type="submit" className={primary ? 'btn btn-primary host-panel-test' : 'btn host-panel-test'} aria-disabled={submitDisabled || undefined}>
          {testing ? 'Testing…' : 'Test and connect'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost host-panel-cancel" aria-disabled={cancelDisabled || undefined} onClick={() => !cancelDisabled && onCancel()}>
            Cancel
          </button>
        )}
      </div>
      {problem}
      {/* Two steps: what the token needs is read once it is pasted, under the field rather than beside the link. */}
      {!account && more}
      <span className="field-hint" id={hintId}>
        {TOKEN_KEPT}
      </span>
    </div>
  );
  const step = (n: number, body: ReactNode) => (
    <li>
      <span className="host-step-n" aria-hidden>
        {n}
      </span>
      <div className="host-step-body">{body}</div>
    </li>
  );
  return (
    <form className="host-panel-form" onSubmit={(e) => (submitDisabled ? e.preventDefault() : onSubmit(e))} noValidate>
      {intro && (
        <p className="host-panel-text" id={labelledBy}>
          {intro}
        </p>
      )}
      <ol className="host-steps" aria-labelledby={labelledBy}>
        {account &&
          step(
            1,
            <>
              <span className="host-step-note">Need an account?</span>
              {account}
            </>
          )}
        {step(
          account ? 2 : 1,
          <>
            {/* Making the token is what to do next until one is pasted: then Test and connect is. */}
            {isValidElement(token) && !secondary ? cloneElement(token as ReactElement<{ emphasis?: boolean; onOpened?: () => void }>, { emphasis: !filled, onOpened: () => document.getElementById(inputId)?.focus() }) : token}
            {tokenNote && <span className="host-step-note">{tokenNote}</span>}
            {account && more}
          </>
        )}
        {step(account ? 3 : 2, field)}
      </ol>
    </form>
  );
}

/** What a token test found when it worked, said in place until another action. */
export function HostVerified({ children }: { children: ReactNode }) {
  return (
    <p className="host-panel-verified" role="status">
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
 * Whether the site the handover note names (#2655) is among `rows`, as shown: its Use this site is then what the host's
 * card leads with (#3070), and Create site, which would make a second site, waits as a plain button.
 */
export function leadsWithHandedOver(rows: readonly HostSiteRow[], boundId: string): boolean {
  return rows.some((r) => !!r.note && r.id !== boundId);
}

/**
 * The sites the token reaches, for a website that may go to one of them instead of a new one (#2866): folded under "Use
 * a site already on {host} (n)", since making a new site is what most websites want. Opened, it says that choosing one
 * replaces it, then lists each site with its address: the one this project publishes to is marked, one it published to
 * before offers Use this site (and opens the list, as the card's primary action, #3070), and every other offers Replace this site…, whose answer (what is
 * live there, and that nothing changes until Publish) the destination asks before anything is chosen. "Don't see your
 * site? Check again" reads them again.
 */
export function HostSiteList({ headId, host, rows, boundId, onUse, disabled, empty, onRefresh, refreshDisabled, testId, open }: { /** Opened, as well as when a site here is one this website published to before: the target was deleted (#3073). */ open?: boolean; headId: string; /** The host, as the fold names it. */ host: string; /** Unused: the fold names the list. */ title?: string; rows: HostSiteRow[]; boundId: string; onUse: (id: string) => void; disabled: boolean; empty: ReactNode; onRefresh?: () => void; refreshDisabled?: boolean; testId?: string }) {
  const groups = [...new Set(rows.map((r) => r.group ?? ''))];
  // Nothing listed and nothing to say of it (the token's verified line already says to create one): no empty fold.
  if (rows.length === 0)
    return empty ? (
      <p className="host-panel-text faint">{empty}</p>
    ) : onRefresh ? (
      // A site made at the host meanwhile (in the browser) is found from here.
      <p className="host-panel-text faint">
        Already made a site on {host}?{' '}
        <button type="button" className="link-btn" aria-disabled={refreshDisabled || undefined} onClick={() => !refreshDisabled && onRefresh()}>
          Check again
        </button>
      </p>
    ) : null;
  // Open only when a site here is one this website published to before (#2866): choosing it replaces nothing new.
  const startOpen = open || rows.some((r) => !!r.note && r.id !== boundId);
  const row = (s: HostSiteRow) => {
    const nameId = `${headId}-${s.id}`;
    return (
      <li key={s.id} className={s.id === boundId ? 'is-bound' : undefined}>
        <span className="host-panel-site">
          <strong id={nameId}>{s.name}</strong>
          {s.note && <span className="faint">{s.note}</span>}
          {s.url && (
            <span className="faint" id={`${nameId}-url`}>
              <bdi dir="ltr">{s.url}</bdi>
            </span>
          )}
        </span>
        {s.id === boundId ? (
          <span className="host-panel-chosen">
            <CircleCheck aria-hidden /> Publishing here
          </span>
        ) : s.note ? (
          <button type="button" className="btn btn-primary" aria-disabled={disabled || undefined} aria-describedby={s.url ? `${nameId} ${nameId}-url` : nameId} onClick={() => !disabled && onUse(s.id)}>
            Use this site
          </button>
        ) : (
          <button type="button" className="btn" aria-disabled={disabled || undefined} aria-describedby={s.url ? `${nameId} ${nameId}-url` : nameId} onClick={() => !disabled && onUse(s.id)}>
            Replace this site…
          </button>
        )}
      </li>
    );
  };
  return (
    <Disclosure className="host-panel-list" open={startOpen || undefined} summaryId={headId} testId={testId ? `${testId}-fold` : undefined} summary={`Use a site already on ${host} (${rows.length})`}>
      {rows.some((r) => r.id !== boundId && !r.note) && <p className="host-panel-text faint">Choose one only if this website should replace it.</p>}
      {groups.length > 1 ? (
        <div className="host-panel-groups" data-testid={testId}>
          {groups.map((g, i) => (
            <div key={g} className="host-panel-group">
              <span className="host-panel-group-name" id={`${headId}-g${i}`}>
                {g}
              </span>
              <ul className="host-panel-sites" aria-labelledby={`${headId} ${headId}-g${i}`}>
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
      {onRefresh && (
        <p className="host-panel-text faint">
          Don’t see your site?{' '}
          <button type="button" className="link-btn" aria-disabled={refreshDisabled || undefined} onClick={() => !refreshDisabled && onRefresh()}>
            Check again
          </button>
        </p>
      )}
    </Disclosure>
  );
}
