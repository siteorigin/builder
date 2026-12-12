/**
 * The parts every destination on Publish to web is built from (Cloudflare, Netlify, Vercel and a Git repository), so
 * switching between them never moves anything: a head (whether it is connected, as whom, and Disconnect), then either
 * the token form (numbered steps: make an account when there is none yet, make a token, paste it into the field with
 * Test and connect beside it), or the sites to publish to, as rows with Use beside each.
 */
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useLayoutEffect,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode
} from 'react';
import { CircleAlert, CircleCheck, ExternalLink, Info, TriangleAlert } from 'lucide-react';
import type { HostingConnectionMethod, HostingProviderId } from '@shared/hosting';
import { HostMark } from '../components/HostMark';
import { Disclosure } from '../components/Disclosure';
import { Spinner } from '../components/ui';
import { api } from '../store';

/** Where a token is kept, said under every token field the same way. */
/** Beside a host's Create site: making the site and publishing to it are two steps, and the second is Publish. */
export const CREATE_THEN_PUBLISH = 'Creating it publishes nothing yet: you publish to it next, then can add your own domain.';
export const TOKEN_KEPT = 'Kept on this computer, outside your website’s files, and never shown again.';

/** How the account shown was connected, after its name in the head: only where the host offers two ways (#2866). */
export const connectedHow = (method: HostingConnectionMethod | null | undefined): string =>
  method === 'oauth' ? 'signed in through your browser' : method === 'token' ? 'using a token' : '';

/**
 * Why a saved token stopped working, said once under the head that says it was refused, with what fixes it beside it:
 * Replace token, or for a browser sign-in, signing in again (where the panel offers it in place, `again`) or signing
 * out first.
 */
export const refusedCause = (host: string, method: HostingConnectionMethod | null | undefined, again = false): string =>
  method === 'oauth'
    ? `${host} no longer accepts this sign-in. ${again ? 'Sign in again' : 'Sign out, then sign in again,'} to keep publishing.`
    : `The token may have been deleted or have expired at ${host}. Replace it to keep publishing.`;

/**
 * Into token steps just opened (Paste a token instead, Replace token): the step that is to be done next, making the
 * token, so its instructions are read first; else the field.
 */
export const focusTokenSteps = (root: HTMLElement | null, field: HTMLElement | null): void =>
  (root?.querySelector<HTMLElement>('.host-panel-form .host-step-go.btn-primary') ?? field)?.focus();

/** Above the steps that replace a refused token: what to do, for whose account, in the host's own name for its token. */
export const replaceIntro = (host: string, token: string, account?: string): string =>
  `Make a new ${token}${account ? ` for ${account}` : ''}, then paste it to use in place of the one ${host} refused.`;

/** The head of a host whose saved token or sign-in it refuses (#3073), naming whose it was. */
export const refusedStatus = (host: string, method: HostingConnectionMethod | null | undefined, account?: string): string =>
  `${host} refused the saved ${method === 'oauth' ? 'sign-in' : 'token'}${account ? ` for ${account}` : ''}`;

/**
 * The ID a connected head's line takes, given by what holds the destination (the Publish dialog): the destination select
 * above is described by it, so whom it is connected as is read with the select, which no longer says it (#4003).
 */
export const HostStateId = createContext<string | undefined>(undefined);

/**
 * A destination's head once it is connected: one line, as whom (and how), with Disconnect. The destination select above
 * already shows its mark and name, so they are not drawn again: the name is kept for readers of the region alone. Not
 * before it is connected: the steps to connect it say that it isn't. This line is the one place a chosen destination's
 * connection is said: the select's button shows no state of its own (#4003).
 */
export function HostHead({
  title,
  titleId,
  status,
  statusTestId,
  detail,
  connected,
  refused,
  children
}: {
  /** Unused: the select above draws the mark. */ mark?: ReactNode;
  title: string;
  titleId?: string;
  status: string;
  statusTestId?: string;
  /** On its own line under the status: how the account was connected, say. */ detail?: ReactNode;
  connected: boolean;
  /** The host refuses the saved token (#3073): the status says so, never as connected. */ refused?: boolean;
  /** Disconnect, when connected. */ children?: ReactNode;
}) {
  const stateId = useContext(HostStateId);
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
          <span id={stateId} data-testid={statusTestId}>
            {status}
          </span>
        </span>
        {detail && <span className="host-panel-detail">{detail}</span>}
      </span>
      {children}
    </div>
  );
}

/** A host's mark at the size every head draws it. */
export const HeadMark = ({ provider }: { provider: HostingProviderId }) => (
  <HostMark provider={provider} size={20} decorative className="host-panel-mark" />
);

/** A link out to the host's own pages, opened in the browser: the same style and the same trailing glyph everywhere. */
export function HostLink({
  url,
  children,
  disabled,
  emphasis,
  onOpened,
  describedBy
}: {
  url: string;
  children: ReactNode;
  disabled?: boolean;
  /** What to do at the host once it is open, read with the link. */ describedBy?: string;
  /** A step's action: true while it is what to do next (the primary button), false once it isn't (a plain button, the same size, so nothing under it moves). Left out, a link. */ emphasis?: boolean;
  /** Opened in the browser: where the author goes next here (the field to paste into, say). */ onOpened?: () => void;
}) {
  const className = emphasis === undefined ? 'link-btn host-plan-link' : emphasis ? 'btn btn-primary host-step-go' : 'btn host-step-go';
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      aria-describedby={describedBy}
      onClick={() => (void api.app.openExternal(url), onOpened?.())}
    >
      {children} <ExternalLink size={12} aria-hidden />
    </button>
  );
}

/** A problem said beside what it is about, as an alert. */
export function HostProblem({
  id,
  testId,
  focusable,
  children
}: {
  id?: string;
  testId?: string;
  /** Focused by the panel when it says what its author's own work came to (#4625), so it is read out. */
  focusable?: boolean;
  children: ReactNode;
}) {
  return (
    <p className="host-panel-problem" id={id} role="alert" data-testid={testId} tabIndex={focusable ? -1 : undefined}>
      <CircleAlert aria-hidden /> <span>{children}</span>
    </p>
  );
}

/**
 * Connected, but something stops a publish that the author fixes at the host (a permission the token lacks, a saved
 * token the host refuses), or news that asks for a choice first (a Git branch pushed to from elsewhere, `info`): the
 * cause in a line with its mark, then `actions`, the fix first as the primary.
 */
export function HostBlocked({
  testId,
  id,
  tone = 'warning',
  children,
  actions
}: {
  testId?: string;
  /** Given, the block can be focused by the panel (#4625): what its author's own work found is read out with its way on. */
  id?: string;
  /** Refused outright (red), held until something is allowed (amber), or news to act on first (`info`). */ tone?:
    'warning' | 'refused' | 'info';
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={`host-panel-blocked is-${tone}`} data-testid={testId} id={id} tabIndex={id ? -1 : undefined}>
      <p className="host-panel-blocked-text" role={tone === 'info' ? 'status' : 'alert'}>
        {/* Refused: the head above already carries the red mark, so the cause under it is plain words. */}
        {tone === 'warning' && <TriangleAlert aria-hidden />}
        {tone === 'info' && <Info aria-hidden />}
        <span>{children}</span>
      </p>
      {actions && <div className="host-panel-actions">{actions}</div>}
    </div>
  );
}

/**
 * Connecting a token, tested with the host before it is kept, as numbered steps in the order they are taken. Given
 * `account` (the link to make a free account), it is three, for someone with nothing yet: make an account, make the
 * token (`token`, with `tokenNote` under it and `more` beside it: the permissions it needs, say), then paste it into the
 * field with Test and connect beside it. Without it (another account added, a refused token replaced, #3082) it is two:
 * make the token, then paste it. `more` (the permissions it needs) is beside the token's link either way, where it is
 * read while the token is made. `intro` is the one line above the steps, left out where a heading above the form
 * already says what this is (`labelledBy` then names it). `onCancel` puts Cancel beside Test and connect. `input` is
 * the panel's own field (its value, refs and description are its to keep), and where it is kept, and what the test
 * found, are said under it.
 */
export function HostTokenForm({
  inputId,
  label,
  intro,
  more,
  input,
  testing,
  problem,
  account,
  token,
  tokenNote,
  onSubmit,
  submitDisabled,
  onCancel,
  cancelDisabled,
  secondary,
  labelledBy,
  hintId
}: {
  inputId: string;
  label: string;
  /** Left out where a heading above the form, `labelledBy`, says what it is for. */ intro?: ReactNode;
  more?: ReactNode;
  input: ReactNode;
  testing: boolean;
  problem?: ReactNode;
  /** Step 1 of three: the link to make a free account. Left out, the steps are two: make the token, then paste it. */ account?: ReactNode;
  /** The step that makes the token: the link to the host's page for it. */ token: ReactNode;
  /** Under the token's link: what the link does. */ tokenNote?: ReactNode;
  onSubmit: (e: FormEvent) => void;
  submitDisabled?: boolean;
  /** Called off (another account no longer added): Cancel, beside Test and connect. */ onCancel?: () => void;
  /** Cancel is held while a change is under way. */ cancelDisabled?: boolean;
  /** Another way to connect comes first (a browser sign-in, #2636): Test and connect is not the primary action. */ secondary?: boolean;
  labelledBy?: string;
  hintId: string;
}) {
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
  // With no token there is nothing to test, so Test and connect waits for one the way every host's form does, rather
  // than answering an empty field with an error. While a token is tested the field is emptied, so that time is left to
  // the panel's own busy hold.
  const blocked = submitDisabled || (!filled && !testing);
  // The host's token page opened from step 2: pasting is what is left, and the field has the focus for it.
  const [opened, setOpened] = useState(false);
  // While a token is tested the field is already emptied (it is never kept here), and after one is refused the fix is
  // usually pasting it whole again: neither time is making another what to do.
  const makeNext = !filled && !testing && !problem && !opened;
  const field = (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <div className="host-panel-row" onInput={(e) => setFilled(!!(e.target as HTMLInputElement).value?.trim())}>
        {/* Emptied as it is sent: while it is tested, it doesn't ask for a token again. */}
        {testing && isValidElement(input) ? cloneElement(input as ReactElement<{ placeholder?: string }>, { placeholder: '' }) : input}
        {/* Both labels are laid in the same place, so the button keeps its width as one replaces the other. */}
        <button
          type="submit"
          className={primary || testing ? 'btn btn-primary host-panel-test' : 'btn host-panel-test'}
          aria-disabled={blocked || undefined}
          aria-busy={testing || undefined}
        >
          <span className={testing ? 'is-hidden' : undefined}>Test and connect</span>
          <span className={testing ? undefined : 'is-hidden'}>
            <Spinner decorative /> Testing…
          </span>
        </button>
        {onCancel && (
          <button
            type="button"
            className="btn host-panel-cancel"
            aria-disabled={cancelDisabled || undefined}
            onClick={() => !cancelDisabled && onCancel()}
          >
            Cancel
          </button>
        )}
      </div>
      {problem}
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
    <form className="host-panel-form" onSubmit={(e) => (blocked ? e.preventDefault() : onSubmit(e))} noValidate>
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
            {isValidElement(token)
              ? cloneElement(
                  token as ReactElement<{ emphasis?: boolean; disabled?: boolean; describedBy?: string; onOpened?: () => void }>,
                  {
                    emphasis: !secondary && makeNext,
                    disabled: testing || undefined,
                    describedBy: tokenNote ? `${inputId}-made` : undefined,
                    onOpened: () => (setOpened(true), document.getElementById(inputId)?.focus())
                  }
                )
              : token}
            {tokenNote && (
              <span className="host-step-note" id={`${inputId}-made`}>
                {tokenNote}
              </span>
            )}
            {more}
          </>
        )}
        {step(account ? 3 : 2, field)}
      </ol>
    </form>
  );
}

/**
 * A panel's one status line, mounted from the start so what it says next is announced: work under way with its spinner,
 * else `said` (a site made and chosen, say), else `quiet` (that a token worked: the head already shows it, so it is
 * only announced). Empty, it takes no room.
 */
export function HostStatus({ busy, said, quiet }: { busy?: ReactNode; said?: ReactNode; quiet?: string }) {
  return (
    <span className="host-panel-status" role="status">
      {busy ? (
        <>
          <Spinner decorative /> {busy}
        </>
      ) : said ? (
        said
      ) : quiet ? (
        <span className="sr-only">{quiet}</span>
      ) : null}
    </span>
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
export function HostSiteList({
  headId,
  host,
  hostName = host,
  rows,
  boundId,
  onUse,
  disabled,
  empty,
  onRefresh,
  refreshDisabled,
  testId,
  open
}: {
  /** Opened, as well as when a site here is one this website published to before: the target was deleted (#3073). */ open?: boolean;
  headId: string;
  /** The host, as the fold names it ("Netlify in Harbour Lane"). */ host: string;
  /** The host alone, where a sentence names it ("Already made a site on Netlify?"). */ hostName?: string;
  /** Unused: the fold names the list. */ title?: string;
  rows: HostSiteRow[];
  boundId: string;
  onUse: (id: string) => void;
  disabled: boolean;
  empty: ReactNode;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  testId?: string;
}) {
  const groups = [...new Set(rows.map((r) => r.group ?? ''))];
  // Nothing listed: no empty fold, but what there is to say of it, and a site made at the host meanwhile (in the
  // browser) found from here.
  if (rows.length === 0)
    return empty || onRefresh ? (
      <p className="host-panel-text faint">
        {empty}
        {empty && onRefresh ? ' ' : null}
        {onRefresh && (
          <>
            Already made a site on {hostName}?{' '}
            <button
              type="button"
              className="link-btn"
              aria-disabled={refreshDisabled || undefined}
              onClick={() => !refreshDisabled && onRefresh()}
            >
              Check again
            </button>
          </>
        )}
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
          {s.note && (
            <span className="faint" id={`${nameId}-note`}>
              {s.note}
            </span>
          )}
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
        ) : (
          // Named with its site, so each row's button is told apart by name alone; the address describes it.
          <button
            type="button"
            id={`${nameId}-act`}
            className={s.note ? 'btn btn-primary' : 'btn'}
            aria-disabled={disabled || undefined}
            aria-labelledby={`${nameId}-act ${nameId}`}
            aria-describedby={[s.note ? `${nameId}-note` : '', s.url ? `${nameId}-url` : ''].filter(Boolean).join(' ') || undefined}
            onClick={() => !disabled && onUse(s.id)}
          >
            {s.note ? 'Use this site' : 'Replace this site…'}
          </button>
        )}
      </li>
    );
  };
  return (
    <Disclosure
      className="host-panel-list"
      open={startOpen || undefined}
      summaryId={headId}
      testId={testId ? `${testId}-fold` : undefined}
      summary={`Use a site already on ${host} (${rows.length})`}
    >
      {rows.some((r) => r.id !== boundId && !r.note) && (
        <p className="host-panel-text faint">When you publish, this website will replace the site you choose.</p>
      )}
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
          <button
            type="button"
            className="link-btn"
            aria-disabled={refreshDisabled || undefined}
            onClick={() => !refreshDisabled && onRefresh()}
          >
            Check again
          </button>
        </p>
      )}
    </Disclosure>
  );
}
