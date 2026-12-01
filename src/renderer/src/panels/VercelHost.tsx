/**
 * Vercel's controls on the Publish to web tab (#2501): connecting it with an access token, choosing the personal
 * account or a team, choosing one of its projects or making one, and disconnecting. Publishing, its progress and the
 * live address's receipt are the shell's (PublishPanel), the same for every host.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, ExternalLink, RefreshCw } from 'lucide-react';
import { sameConnection, withConnection, type HostingAccount, type HostingSite } from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { vercelProjectName } from '@shared/vercel-name';
import { api, useStore } from '../store';
import { Spinner } from '../components/ui';
import { HostMark } from '../components/HostMark';
import { HostSignUp } from '../components/HostPlan';
import { connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import type { HostPanelProps } from './PublishPanel';
import './VercelHost.css';

/** Where a Vercel account makes its access tokens. */
export const VERCEL_TOKENS_URL = 'https://vercel.com/account/tokens';

type Work = 'connect' | 'use' | 'create' | 'disconnect';
const WORKING: Record<Work, string> = { connect: 'Checking the token with Vercel…', use: 'Choosing the project…', create: 'Creating the project…', disconnect: 'Disconnecting…' };

interface Listed {
  accounts: HostingAccount[];
  sites: HostingSite[];
}

export function VercelHost({ connection, binding, mode, disabled, refresh, setTarget, hold }: HostPanelProps) {
  const ids = useId();
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const [token, setToken] = useState('');
  const [listed, setListed] = useState<Listed | null>(null);
  const [loading, setLoading] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [problem, setProblem] = useState<{ at: Work | 'list'; message: string } | null>(null);
  const [scope, setScope] = useState('');
  const [picked, setPicked] = useState('');
  const [name, setName] = useState<string | null>(null);
  // Each listing's number: an answer to one asked before a later one, or before disconnecting, is dropped.
  const reads = useRef(0);
  /** The connection each site shown was listed or made with, by account and site: the one it publishes with once chosen. */
  const rowsWith = useRef(new Map<string, string>());
  const working = useRef(false);
  // False once this panel goes (another host chosen, the dialog closed, another project): nothing more is asked.
  const mounted = useRef(true);
  // Where the focus goes once the control that had it is gone.
  const focusNext = useRef<'scope' | 'token' | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const scopeRef = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // The connected account the projects are listed, made and chosen with (#2653).
  const who = useHostAccount(connection, binding);
  const connectionId = who.account?.id;

  const load = useCallback(async () => {
    if (!connectionId) return;
    const n = ++reads.current;
    setLoading(true);
    setProblem((p) => (p?.at === 'list' ? null : p));
    const r = await api.project.hostingListSites('vercel', connectionId).catch(() => null);
    if (n !== reads.current || !mounted.current) return;
    setLoading(false);
    if (r?.ok) {
      rowsWith.current = new Map(r.sites.map((s) => [`${s.accountId} ${s.id}`, r.connectionId]));
      setListed({ accounts: r.accounts, sites: r.sites });
    }
    else setProblem({ at: 'list', message: r?.message || 'Your Vercel projects could not be listed.' });
  }, [connectionId]);

  const connected = !!connectionId;
  // Another account (or none): nothing listed with the one before is shown, and its projects are read.
  useEffect(() => {
    reads.current++;
    setListed(null);
    setLoading(false);
    setScope('');
    setPicked('');
    if (!connectionId) setName(null);
    else void load();
  }, [connectionId, load]);

  useEffect(() => {
    const to = focusNext.current === 'scope' ? scopeRef.current : focusNext.current === 'token' ? tokenRef.current : null;
    // Not while it is still unavailable: it could not take the focus yet.
    if (!to || to.disabled) return;
    focusNext.current = null;
    // Only when the focus went with the control that had it: never taken from wherever the author moved it.
    const at = document.activeElement;
    if (!at || at === document.body || at.getAttribute('role') === 'dialog') to.focus();
  });

  /** One change at a time, with Publish held until it is done. */
  const run = async (what: Work, f: () => Promise<string | null>) => {
    if (working.current || disabled) return;
    working.current = true;
    const release = hold();
    setWork(what);
    setProblem(null);
    try {
      const failed = await f();
      if (failed && mounted.current) setProblem({ at: what, message: failed });
    } catch (e) {
      if (mounted.current) setProblem({ at: what, message: (e as Error).message });
    } finally {
      release();
      working.current = false;
      if (mounted.current) setWork(null);
    }
  };

  const connect = (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return setProblem({ at: 'connect', message: 'Paste your Vercel access token first.' });
    void run('connect', async () => {
      const r = await api.project.hostingConnect('vercel', token);
      if (!r.ok) return r.message;
      if (mounted.current) {
        setToken('');
        // The account just connected is the one shown, beside any connected before it.
        if (r.connectionId) who.choose(r.connectionId);
        who.setAdding(false);
        focusNext.current = 'scope';
      }
      // Publish stays held until the shell shows the connection as it is now.
      await refresh();
      return null;
    });
  };

  const disconnect = () =>
    void run('disconnect', async () => {
      const r = await api.project.hostingDisconnect('vercel', connectionId);
      if (!r.ok) return r.message;
      reads.current++;
      if (mounted.current) {
        setListed(null);
        setLoading(false);
        // Another account still connected is shown next; with none, the token field.
        if (connectionId) who.forget(connectionId);
        who.choose('');
        focusNext.current = 'token';
      }
      await refresh();
      return null;
    });

  /** Choose `site` as the project this website publishes to. */
  const bind = async (site: HostingSite): Promise<string | null> => {
    // Gone since it was asked for: the project open now is not the one it was chosen for.
    if (!mounted.current) return null;
    const r = await setTarget({ provider: 'vercel', accountId: site.accountId, kind: 'site', siteId: site.id, siteName: site.name, mode, ...(listed?.accounts.find((a) => a.id === site.accountId)?.name ? { accountName: listed.accounts.find((a) => a.id === site.accountId)!.name } : {}), ...withConnection(rowsWith.current.get(`${site.accountId} ${site.id}`)) });
    // A project serving what this project did not put there is asked about above the hosts (#2656), not said as a problem.
    return r.ok || r.code === 'live-elsewhere' ? null : r.message;
  };

  // Where the handover note says the project was published (#2655): its account is shown, and it leads the projects.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'vercel' && published.kind === 'site' ? published : null;
  const wasPublished = publishedHere && listed ? publishedSiteIn(publishedHere, 'vercel', listed.sites, new Map(listed.accounts.map((a) => [a.id, a.name]))) : null;
  const account = listed ? (listed.accounts.find((a) => a.id === scope) ?? listed.accounts.find((a) => a.id === binding?.accountId) ?? listed.accounts.find((a) => a.id === wasPublished?.accountId) ?? listed.accounts[0]) : undefined;
  const projects = listed && account ? listed.sites.filter((s) => s.accountId === account.id).sort((a, b) => Number(b === wasPublished) - Number(a === wasPublished) || a.name.localeCompare(b.name)) : [];
  const project = projects.find((s) => s.id === picked) ?? projects.find((s) => s.id === binding?.siteId) ?? (wasPublished && projects.includes(wasPublished) ? wasPublished : undefined);
  // The target only with the connection it was listed with: one chosen with a connection since removed is chosen again.
  const inUse = !!project && !!binding && binding.siteId === project.id && binding.accountId === project.accountId && binding.mode === mode && sameConnection(binding.connectionId, rowsWith.current.get(`${project.accountId} ${project.id}`));
  // Only of the account the target publishes with: another account's projects never have it.
  const missing = !!listed && !!binding && binding.connectionId === connectionId && !listed.sites.some((s) => s.id === binding.siteId && s.accountId === binding.accountId);
  const typed = name ?? vercelProjectName(siteName);
  const off = disabled || !!work;

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!account || readOnly) return;
    if (!typed.trim()) return setProblem({ at: 'create', message: 'Name the new project first.' });
    void run('create', async () => {
      const r = await api.project.hostingCreateSite('vercel', account.id, typed.trim(), 'site', connectionId);
      if (!r.ok) return r.message;
      rowsWith.current.set(`${r.site.accountId} ${r.site.id}`, r.connectionId);
      if (mounted.current) {
        // Listed and picked whether or not it can be chosen, so choosing it again needs no second project. A listing
        // still on its way may have been read before it was made, so it is dropped.
        reads.current++;
        setLoading(false);
        setListed((l) => l && { ...l, sites: [...l.sites.filter((s) => s.id !== r.site.id), r.site] });
        setPicked(r.site.id);
        setName('');
      }
      const failed = await bind(r.site);
      return failed && `Vercel made ${r.site.name}, but it could not be chosen. ${failed}`;
    });
  };

  const said = (...at: Array<Work | 'list'>) =>
    problem && at.includes(problem.at) ? (
      <p className="vercel-problem" id={`${ids}-problem`} role="alert">
        <CircleAlert size={13} aria-hidden /> <span>{problem.message}</span>
      </p>
    ) : null;

  return (
    <div className="vercel-host" role="group" aria-labelledby={`${ids}-title`} data-testid="vercel-host">
      <div className="vercel-head">
        <HostMark provider="vercel" decorative className="host-panel-mark" />
        <span className="vercel-head-text">
          <strong id={`${ids}-title`}>Vercel</strong>
          <span data-testid="vercel-account">{!connected ? 'Not connected.' : who.accounts.length > 1 ? `${connectedAs(who)}.` : listed?.accounts.length ? `Connected as ${listed.accounts[0].name}.` : 'Connected.'}</span>
        </span>
        {connected && (
          <button type="button" className="btn btn-sm" aria-disabled={off || undefined} onClick={disconnect}>
            Disconnect
          </button>
        )}
      </div>
      {connected && <HostAccounts provider="vercel" host={who} boundId={binding?.connectionId} disabled={off} />}
      {!connected || who.adding ? (
        <form className="vercel-form" onSubmit={connect} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-token`}>Access token</label>
            <div className="vercel-row">
              <input ref={tokenRef} id={`${ids}-token`} className="input" type="password" autoComplete="off" spellCheck={false} value={token} readOnly={off} aria-describedby={`${ids}-hint${problem?.at === 'connect' ? ` ${ids}-problem` : ''}`} onChange={(e) => setToken(e.target.value)} />
              <button type="submit" className="btn btn-sm btn-primary" aria-disabled={off || undefined}>
                Connect
              </button>
            </div>
            <span className="field-hint" id={`${ids}-hint`}>
              Make one in your Vercel account settings, with a scope that includes the team you publish for. It is kept on this computer, outside the project, and is never shown again.
            </span>
          </div>
          <div className="host-connect-links">
            <button type="button" className="link-btn vercel-tokens" onClick={() => void api.app.openExternal(VERCEL_TOKENS_URL)}>
              <ExternalLink size={12} aria-hidden /> Open Vercel’s token settings
            </button>
            <HostSignUp provider="vercel" />
          </div>
          {said('connect', 'disconnect')}
        </form>
      ) : (
        <>
          {said('list', 'disconnect')}
          {problem?.at === 'list' && (
            <div className="vercel-row">
              <button type="button" className="btn btn-sm" aria-disabled={off || loading || undefined} onClick={() => !off && !loading && void load()}>
                <RefreshCw size={12} aria-hidden /> Try again
              </button>
            </div>
          )}
          {listed && !account && <p className="vercel-note">This token reaches no account or team. Disconnect, then connect with a token whose scope includes one.</p>}
          {listed && account && (
            <>
              {publishedHere && !wasPublished && (
                <p className="vercel-note" data-testid="vercel-published-missing">
                  This project was published to {publishedHere.siteName} on Vercel{publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the projects this token reaches. You may need to be invited to the account that holds it.
                </p>
              )}
              {missing && (
                <p className="vercel-note" data-testid="vercel-missing">
                  {binding!.siteName}, the project this website publishes to, isn’t among the projects this token reaches. Choose another, or connect with a token that reaches it.
                </p>
              )}
              <div className="field">
                <label htmlFor={`${ids}-scope`}>Account or team</label>
                <select
                  ref={scopeRef}
                  id={`${ids}-scope`}
                  className="select"
                  value={account.id}
                  disabled={off}
                  onChange={(e) => {
                    setScope(e.target.value);
                    setPicked('');
                    setProblem(null);
                  }}
                >
                  {listed.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${ids}-project`}>Project</label>
                <div className="vercel-row">
                  <select id={`${ids}-project`} className="select" value={project?.id ?? ''} disabled={off || !projects.length} onChange={(e) => setPicked(e.target.value)}>
                    {!project && <option value="">{projects.length ? 'Choose a project' : 'No projects here yet'}</option>}
                    {projects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s === wasPublished ? ' (where this project was published)' : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-sm" aria-disabled={off || readOnly || !project || inUse || undefined} onClick={() => !readOnly && project && !inUse && void run('use', () => bind(project))}>
                    {inUse ? 'In use' : 'Use this project'}
                  </button>
                </div>
              </div>
              {said('use')}
              <button type="button" className="link-btn vercel-tokens" aria-disabled={off || loading || undefined} onClick={() => !off && !loading && void load()}>
                <RefreshCw size={12} aria-hidden /> Refresh projects
              </button>
              <form className="vercel-form" onSubmit={create} noValidate>
                <div className="field">
                  <label htmlFor={`${ids}-name`}>New project name</label>
                  <div className="vercel-row">
                    <input id={`${ids}-name`} className="input" autoComplete="off" spellCheck={false} maxLength={100} value={typed} readOnly={off || readOnly} aria-describedby={problem?.at === 'create' ? `${ids}-problem` : undefined} onChange={(e) => setName(e.target.value)} />
                    <button type="submit" className="btn btn-sm" aria-disabled={off || readOnly || undefined}>
                      Create project
                    </button>
                  </div>
                </div>
                {said('create')}
              </form>
            </>
          )}
        </>
      )}
      <span className="vercel-status" role="status">
        {(work || loading) && (
          <>
            <Spinner decorative /> {work ? WORKING[work] : 'Reading your Vercel projects…'}
          </>
        )}
      </span>
    </div>
  );
}
