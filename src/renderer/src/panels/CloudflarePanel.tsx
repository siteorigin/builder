/**
 * Cloudflare's controls in the Publish dialog's Publish to web tab (#2499): connecting an API token, choosing the
 * account and the Pages project the project's static website goes to (or making one), and disconnecting. Publishing,
 * its stages and its receipt are the tab's own (PublishPanel.tsx), the same for every host.
 *
 * The token goes to the main process once, to connect, and is never kept here: the field is emptied as it is sent.
 * Every answer is checked against the read it answers, the project the dialog is on and the connection it was asked
 * with: one that comes back after a later read, another project or a disconnect changes nothing.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, ExternalLink, RefreshCw } from 'lucide-react';
import { PAGES_NAME_RE, pagesProjectName, type HostingAccount, type HostingSite } from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { api, getState, useStore } from '../store';
import { Spinner } from '../components/ui';
import { HostMark } from '../components/HostMark';
import type { HostPanelProps } from './PublishPanel';

/** Where a Cloudflare API token is made. */
export const CLOUDFLARE_TOKEN_URL = 'https://dash.cloudflare.com/profile/api-tokens';
/** The permission a token needs to publish a static website to a Pages project. */
export const CLOUDFLARE_PAGES_PERMISSION = 'Account › Cloudflare Pages › Edit';

type Busy = 'connect' | 'list' | 'create' | 'choose' | 'disconnect';

const BUSY_TEXT: Record<Busy, string> = {
  connect: 'Checking the token with Cloudflare…',
  list: 'Reading the Pages projects…',
  create: 'Making the Pages project…',
  choose: 'Choosing the Pages project…',
  disconnect: 'Disconnecting…'
};

const said = (r: unknown, fallback: string): string => {
  const message = (r as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
};

export function CloudflarePanel({ connection, binding, disabled, refresh, setTarget, setRefused }: HostPanelProps) {
  const id = useId();
  const tokenRef = useRef<HTMLInputElement>(null);
  const [accounts, setAccounts] = useState<HostingAccount[] | null>(null);
  const [sites, setSites] = useState<HostingSite[] | null>(null);
  const [accountId, setAccountId] = useState<string>('');
  const [busy, setBusy] = useState<Busy | null>(null);
  const [problem, setProblem] = useState('');
  const [name, setName] = useState('');
  // The project just made, said until another action: it is chosen like any other.
  const [made, setMade] = useState('');
  // Each list read's number: an answer to one asked before a later read, a disconnect or the panel going is dropped.
  const lists = useRef(0);
  // Each action's number (connect, choose, make, disconnect): only the latest one's answer is said here.
  const acts = useRef(0);
  // A token Cloudflare accepted, before the dialog has read the connection again: connected from here on, so no
  // second token can be sent meanwhile and its projects are read with the token the main process now keeps.
  const [accepted, setAccepted] = useState(false);
  const connected = connection.connected || accepted;
  const connectedNow = useRef(connected);
  connectedNow.current = connected;
  const workspace = () => getState().snapshot?.workspaceKey;

  useEffect(
    () => () => {
      lists.current++;
      acts.current++;
    },
    []
  );
  // Once the dialog says connected, it alone says so: a disconnect elsewhere then shows here.
  useEffect(() => {
    if (connection.connected) setAccepted(false);
  }, [connection.connected]);

  /** Read the account's Pages projects, in place of any read still on its way. */
  const list = useCallback(async () => {
    const n = ++lists.current;
    // A token being connected stays the panel's business until it is answered.
    setBusy((b) => (b === null || b === 'list' ? 'list' : b));
    setProblem('');
    try {
      const r = await api.project.hostingListSites('cloudflare');
      if (n !== lists.current) return;
      // Forgotten meanwhile (by another window, say): the panel no longer counts the token it accepted.
      if (!r.ok && r.code === 'not-connected') setAccepted(false);
      if (!r.ok) {
        setProblem(said(r, 'The Pages projects could not be read.'));
        return;
      }
      setAccounts(r.accounts);
      setSites(r.sites.filter((s) => s.kind === 'pages'));
    } catch {
      if (n === lists.current) setProblem('The Pages projects could not be read.');
    } finally {
      if (n === lists.current) setBusy((b) => (b === 'list' ? null : b));
    }
  }, []);

  // Connected: its projects are read. Not connected (or disconnected elsewhere): nothing of the last token's is kept.
  useEffect(() => {
    if (connected) void list();
    else {
      lists.current++;
      setAccounts(null);
      setSites(null);
      setBusy((b) => (b === 'list' ? null : b));
    }
  }, [connected, list]);

  // Where the handover note says the project was published (#2655): shown first, or said to be missing.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'cloudflare' && published.kind === 'pages' ? published : null;
  const wasPublished = publishedHere && sites && accounts ? publishedSiteIn(publishedHere, 'cloudflare', sites, new Map(accounts.map((a) => [a.id, a.name]))) : null;
  // The account shown: the one chosen here, else the target's, else the one that holds the published site, else the first.
  const reachable = (a: string) => !!accounts?.some((x) => x.id === a);
  const account = reachable(accountId) ? accountId : binding && reachable(binding.accountId) ? binding.accountId : wasPublished ? wasPublished.accountId : (accounts?.[0]?.id ?? '');
  const shownSites = (sites ?? []).filter((s) => s.accountId === account).sort((a, b) => Number(b === wasPublished) - Number(a === wasPublished));
  const bound = (s: HostingSite) => !!binding && binding.kind === 'pages' && binding.accountId === s.accountId && binding.siteId === s.id;
  const slug = pagesProjectName(name);
  const anyBusy = disabled || !!busy;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    const field = tokenRef.current;
    if (anyBusy || !field) return;
    const token = field.value.trim();
    // The token is never kept here, sent or not.
    field.value = '';
    if (!token) {
      setProblem('Paste the API token you made in Cloudflare.');
      return;
    }
    const n = ++acts.current;
    setBusy('connect');
    setProblem('');
    let read = false;
    try {
      const r = await api.project.hostingConnect('cloudflare', token);
      // A token connected again in place of one a publish found refused lets the site be published to again.
      if (r.ok) setRefused(false);
      // Kept by the main process: the dialog reads the connection again whatever became of this panel meanwhile.
      if (r.ok) refresh();
      if (n !== acts.current) return;
      if (!r.ok) setProblem(said(r, 'Cloudflare could not be connected.'));
      else {
        setAccounts(r.accounts);
        setAccepted(true);
        // Already counted as connected (by a token connected meanwhile): its projects are read again with this one, in
        // place of any read made with the other.
        read = connectedNow.current;
      }
    } catch {
      if (n === acts.current) setProblem('Cloudflare could not be connected.');
    } finally {
      if (n === acts.current) setBusy((b) => (b === 'connect' ? null : b));
    }
    if (read) void list();
  };

  // A read still on its way is no reason to keep the token: Disconnect drops it.
  const canDisconnect = !disabled && (!busy || busy === 'list');
  const disconnect = async () => {
    if (!canDisconnect) return;
    // Nothing read with the token being forgotten lands after this.
    const n = ++acts.current;
    lists.current++;
    setBusy('disconnect');
    setProblem('');
    try {
      const r = await api.project.hostingDisconnect('cloudflare');
      if (r.ok) refresh();
      if (n !== acts.current) return;
      if (!r.ok) setProblem(said(r, 'Cloudflare could not be disconnected.'));
      else {
        setAccepted(false);
        setMade('');
        setAccounts(null);
        setSites(null);
        setAccountId('');
      }
    } catch {
      if (n === acts.current) setProblem('Cloudflare could not be disconnected.');
    } finally {
      if (n === acts.current) setBusy(null);
    }
  };

  /** Make `site` the target of the project the dialog is on. */
  const chooseSite = async (site: HostingSite) => {
    if (anyBusy || bound(site)) return;
    const at = workspace();
    const n = ++acts.current;
    setBusy('choose');
    setProblem('');
    setMade('');
    try {
      const r = await setTarget({ provider: 'cloudflare', accountId: site.accountId, kind: 'pages', siteId: site.id, siteName: site.name, mode: 'static', ...(accounts?.find((a) => a.id === site.accountId)?.name ? { accountName: accounts.find((a) => a.id === site.accountId)!.name } : {}) });
      if (n === acts.current && workspace() === at && !r.ok) setProblem(said(r, 'The Pages project could not be chosen.'));
    } catch {
      if (n === acts.current) setProblem('The Pages project could not be chosen.');
    } finally {
      if (n === acts.current) setBusy(null);
    }
  };

  /** Make a Pages project in the account shown: listed, to be chosen. */
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (anyBusy || !account) return;
    if (!slug || !PAGES_NAME_RE.test(slug)) {
      setProblem('Give the Pages project a name with letters or numbers in it.');
      return;
    }
    const n = ++acts.current;
    setBusy('create');
    setProblem('');
    setMade('');
    try {
      const r = await api.project.hostingCreateSite('cloudflare', account, slug, 'pages');
      if (n !== acts.current) return;
      if (!r.ok) {
        setProblem(said(r, 'The Pages project could not be made.'));
        return;
      }
      setSites((all) => [...(all ?? []).filter((s) => !(s.accountId === r.site.accountId && s.id === r.site.id)), r.site]);
      setName('');
      setMade(r.site.name);
    } catch {
      if (n === acts.current) setProblem('The Pages project could not be made.');
    } finally {
      if (n === acts.current) setBusy(null);
    }
  };

  const accountName = accounts?.find((a) => a.id === account)?.name;

  return (
    <div className="host-panel" data-testid="host-panel-cloudflare">
      <div className="host-panel-head">
        <HostMark provider="cloudflare" size={22} className="host-panel-mark" />
        <span className="host-panel-title">
          <strong>Cloudflare Pages</strong>
          <span className="faint" data-testid="cloudflare-connection">
            {!connected ? 'Not connected.' : accountName ? (accounts && accounts.length > 1 ? `Connected · ${accounts.length} accounts` : `Connected to ${accountName}`) : 'Connected.'}
          </span>
        </span>
        {connected && (
          <button type="button" className="btn btn-sm btn-ghost" aria-disabled={!canDisconnect || undefined} onClick={() => void disconnect()}>
            Disconnect
          </button>
        )}
      </div>

      {!connected ? (
        <form className="host-panel-form" onSubmit={(e) => void connect(e)} noValidate aria-labelledby={`${id}-connect`}>
          <p className="host-panel-text" id={`${id}-connect`}>
            Connect a Cloudflare API token to publish this website to a Cloudflare Pages project. Make a token with the <strong>{CLOUDFLARE_PAGES_PERMISSION}</strong> permission for the account to publish to.
          </p>
          <fieldset disabled={!!busy} className="host-panel-fields">
            <div className="field">
              <label htmlFor={`${id}-token`}>API token</label>
              <input ref={tokenRef} id={`${id}-token`} className="input" type="password" autoComplete="off" spellCheck={false} aria-describedby={`${id}-token-hint`} />
              <span className="field-hint" id={`${id}-token-hint`}>
                The token is kept on this computer, outside the project, and is never shown again.
              </span>
            </div>
            <div className="host-panel-actions">
              <button type="submit" className="btn btn-sm btn-primary" aria-disabled={anyBusy || undefined}>
                Connect
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api.app.openExternal(CLOUDFLARE_TOKEN_URL)}>
                <ExternalLink size={13} aria-hidden /> Create an API token
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        <>
          {accounts && accounts.length > 1 && (
            <div className="field host-panel-account">
              <label htmlFor={`${id}-account`}>Account</label>
              <select
                id={`${id}-account`}
                className="input"
                value={account}
                disabled={anyBusy}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  setMade('');
                }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="host-panel-list-head">
            <h4 id={`${id}-projects`}>Pages projects{accountName && accounts && accounts.length > 1 ? ` in ${accountName}` : ''}</h4>
            <button type="button" className="btn btn-sm btn-ghost" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && void list()}>
              <RefreshCw size={13} aria-hidden /> Refresh
            </button>
          </div>
          {publishedHere && sites && !wasPublished && (
            <p className="host-panel-text faint" data-testid="cloudflare-published-missing">
              This project was published to {publishedHere.siteName} on Cloudflare{publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the Pages projects this token reaches. You may need to be invited to the account that holds it.
            </p>
          )}
          {sites === null ? (
            busy === 'list' && <p className="host-panel-text faint">Reading the Pages projects…</p>
          ) : shownSites.length === 0 ? (
            <p className="host-panel-text faint" data-testid="cloudflare-no-projects">
              This account has no Pages projects yet. Make one below.
            </p>
          ) : (
            <ul className="host-panel-sites" aria-labelledby={`${id}-projects`} data-testid="cloudflare-projects">
              {shownSites.map((s) => (
                <li key={s.id} className={bound(s) ? 'is-bound' : undefined}>
                  <span className="host-panel-site">
                    <strong>{s.name}</strong>
                    {s === wasPublished && <span className="faint" data-testid="cloudflare-was-published">Where this project was published</span>}
                    {s.url && (
                      <span className="faint">
                        <bdi dir="ltr">{s.url}</bdi>
                      </span>
                    )}
                  </span>
                  {bound(s) ? (
                    <span className="host-panel-chosen">Chosen</span>
                  ) : (
                    <button type="button" className="btn btn-sm" aria-disabled={anyBusy || undefined} aria-label={`Choose ${s.name}`} onClick={() => void chooseSite(s)}>
                      Choose
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {account && (
            <form className="host-panel-create" onSubmit={(e) => void create(e)} noValidate>
              <div className="field">
                <label htmlFor={`${id}-name`}>New Pages project</label>
                <input id={`${id}-name`} className="input" autoComplete="off" spellCheck={false} maxLength={100} value={name} disabled={!!busy} aria-describedby={`${id}-name-hint`} onChange={(e) => setName(e.target.value)} />
                <span className="field-hint" id={`${id}-name-hint`} data-testid="cloudflare-slug">
                  {name.trim() ? (slug ? <>It will be made as <code>{slug}</code>, at <bdi dir="ltr">{`https://${slug}.pages.dev`}</bdi> unless Cloudflare gives it another address.</> : 'Use letters or numbers in the name.') : 'Lowercase letters, numbers and hyphens.'}
                </span>
              </div>
              <div className="host-panel-actions">
                <button type="submit" className="btn btn-sm" aria-disabled={anyBusy || !slug || undefined}>
                  Make project
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {made && !problem && (
        <p className="host-panel-text" role="status" data-testid="cloudflare-made">
          Made <strong>{made}</strong>. Choose it above to publish there.
        </p>
      )}
      {problem && (
        <p className="host-panel-problem" role="alert" data-testid="cloudflare-problem">
          <CircleAlert size={12} aria-hidden /> {problem}
        </p>
      )}
      <span className="host-panel-status" role="status">
        {busy && (
          <>
            <Spinner decorative /> {BUSY_TEXT[busy]}
          </>
        )}
      </span>
    </div>
  );
}
