/**
 * Vercel's controls on the Publish to web tab (#2501): connecting it with an access token, choosing the personal
 * account or a team, choosing one of its projects or making one, and disconnecting. Publishing, its progress and the
 * live address's receipt are the shell's (PublishPanel), the same for every host.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { accountLabels, HOSTING_PUBLISH_MODES, sameConnection, withConnection, type HostingAccount, type HostingSite } from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { vercelProjectName } from '@shared/vercel-name';
import { api, useStore } from '../store';
import { goneFromList } from '../lib/hosting-run';
import { Spinner } from '../components/ui';
import { HostSignUp } from '../components/HostPlan';
import { cancelAdding, confirmDisconnect, connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import type { HostPanelProps } from './PublishPanel';
import { HeadMark, HostHead, HostLink, HostProblem, HostSiteList, HostTokenForm, HostVerified, leadsWithHandedOver } from './HostPanelParts';

/** Where a Vercel account makes its access tokens. */
export const VERCEL_TOKENS_URL = 'https://vercel.com/account/tokens';

type Work = 'connect' | 'use' | 'create' | 'disconnect';
const WORKING: Record<Work, string> = { connect: 'Testing the token with Vercel…', use: 'Choosing the site…', create: 'Creating the site…', disconnect: 'Disconnecting…' };

interface Listed {
  accounts: HostingAccount[];
  sites: HostingSite[];
}

export function VercelHost({ connection, binding, bindings, mode, disabled, refresh, setTarget, hold, refused: refusedHost, setRefused, asking, gone, settleGone }: HostPanelProps) {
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
  // What testing a token found, said once it worked, until another action.
  const [verified, setVerified] = useState('');
  const root = useRef<HTMLDivElement>(null);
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
  // A refusal is of the account the target publishes with (#2653): another account shown neither says nor clears it.
  const refused = refusedHost && !!connectionId && binding?.connectionId === connectionId;
  // A new token for the account Vercel refused, in place of the saved one.
  const [replacing, setReplacing] = useState(false);
  const bindingNow = useRef(binding);
  bindingNow.current = binding;
  const bindingsNow = useRef(bindings);
  bindingsNow.current = bindings;
  const refusedNow = useRef(setRefused);
  refusedNow.current = setRefused;
  // A publish found Vercel no longer has the target (#3073): the report a list read since says it of, once one is read.
  const goneAsked = useRef<string | null>(null);
  const settleGoneNow = useRef(settleGone);
  settleGoneNow.current = settleGone;

  /** Read the projects; `retry`: Try again, whose answer says whether Vercel takes a token it refused again. */
  const load = useCallback(async (retry = false) => {
    if (!connectionId) return;
    const n = ++reads.current;
    // Asked since a publish found the target gone: the target this read is of, as it was asked.
    const asked = goneAsked.current;
    const askedOf = bindingNow.current;
    setLoading(true);
    setProblem((p) => (p?.at === 'list' ? null : p));
    const r = await api.project.hostingListSites('vercel', connectionId).catch(() => null);
    if (n !== reads.current || !mounted.current) return;
    setLoading(false);
    if (r?.ok) {
      // Taken again: a publish of each way whose target publishes with it, to a team it still reads (Vercel leaves out
      // a team that refuses it), is no longer held, nor its refusal said.
      if (retry) {
        for (const m of HOSTING_PUBLISH_MODES) {
          const b = bindingsNow.current[m];
          if (b?.connectionId === r.connectionId && r.accounts.some((a) => a.id === b.accountId)) refusedNow.current(false, m);
        }
        setReplacing(false);
      }
      const deleted = asked && askedOf && goneAsked.current === asked ? goneFromList(askedOf, r) : null;
      if (asked && askedOf && deleted !== null) {
        goneAsked.current = null;
        settleGoneNow.current?.(asked, deleted, askedOf.id);
      }
      rowsWith.current = new Map(r.sites.map((s) => [`${s.accountId} ${s.id}`, r.connectionId]));
      setListed({ accounts: r.accounts, sites: r.sites });
    }
    else setProblem({ at: 'list', message: r?.message || 'Your Vercel sites could not be listed.' });
  }, [connectionId]);

  const connected = !!connectionId;
  // A publish found the target gone (#3073): the projects are read again, and that read says whether it was deleted.
  const loadRef = useRef(load);
  loadRef.current = load;
  const goneReport = gone?.report;
  useEffect(() => {
    goneAsked.current = goneReport ?? null;
    if (goneReport) void loadRef.current();
  }, [goneReport]);
  // A publish refused or found its target gone: the account it publishes with is the one shown, with what it can do,
  // once for each stop (another chosen since is the author's).
  const stopped = refusedHost || goneReport ? `${refusedHost ? (binding?.id ?? '') : ''} ${goneReport ?? ''}` : '';
  useEffect(() => {
    if (stopped) who.choose('');
  }, [stopped]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another account shown: a token typed to replace one is not that account's.
  useEffect(() => setReplacing(false), [connectionId]);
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
    // After connecting: the account or team, else the first project to use, else the new project's name.
    const first = () => scopeRef.current ?? root.current?.querySelector<HTMLElement>('.host-panel-sites button:not([aria-disabled="true"]), .host-panel-create input') ?? null;
    const to = (focusNext.current === 'scope' ? first() : focusNext.current === 'token' ? tokenRef.current : null) as HTMLInputElement | null;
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
    setVerified('');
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
    if (!token.trim()) return setProblem({ at: 'connect', message: 'Paste your Vercel access token, then test it.' });
    void run('connect', async () => {
      // A token replacing a refused one takes that account's place; any other is another account's, beside it.
      const r = replacing && connectionId ? await api.project.hostingConnect('vercel', token, connectionId) : await api.project.hostingConnect('vercel', token);
      if (!r.ok) {
        if (mounted.current) focusNext.current = 'token';
        return r.message;
      }
      if (mounted.current) {
        setToken('');
        // The account just connected is the one shown, beside any connected before it.
        if (r.connectionId) who.choose(r.connectionId);
        who.setAdding(false);
        // A token in place of a refused one: its projects say which teams it reaches, and only their targets go out again.
        if (replacing) void loadRef.current(true);
        setReplacing(false);
        focusNext.current = 'scope';
        setVerified('The token works.');
      }
      // Publish stays held until the shell shows the connection as it is now.
      await refresh();
      return null;
    });
  };

  // What Disconnect's answer is checked against: the question may be open while a publish starts or another account is shown.
  const disconnectNow = useRef({ disabled, connectionId });
  disconnectNow.current = { disabled, connectionId };
  const disconnect = async () => {
    // Asked first (#3080): projects that publish with the account then ask for another.
    if (working.current || disabled) return;
    if (!(await confirmDisconnect('vercel', connectionId, who.account ? accountLabels(who.accounts).get(who.account.id) : undefined, who.account?.method))) return;
    if (!mounted.current || disconnectNow.current.disabled || disconnectNow.current.connectionId !== connectionId) return;
    await run('disconnect', async () => {
      const r = await api.project.hostingDisconnect('vercel', connectionId);
      if (!r.ok) return r.message;
      reads.current++;
      if (mounted.current) {
        setListed(null);
        setLoading(false);
        // Another account still connected is shown next; with none, the token field.
        if (connectionId) who.forget(connectionId);
        who.choose('');
        setReplacing(false);
        focusNext.current = 'token';
      }
      await refresh();
      return null;
    });
  };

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
  // Only of the account the target publishes with: another account's projects never have it.
  // A target a publish found deleted is said on the dialog's target card instead (#3073).
  const missing = !gone?.deleted && !!listed && !!binding && binding.connectionId === connectionId && !listed.sites.some((s) => s.id === binding.siteId && s.accountId === binding.accountId);
  // The website's own name until one is typed, unless the site the handover names is shown: that one is to be used instead (#3070).
  const typed = name ?? (wasPublished && projects.includes(wasPublished) ? '' : vercelProjectName(siteName));
  const off = disabled || !!work;
  const rows = projects.map((s) => ({ id: s.id, name: s.name, url: s.url, ...(s === wasPublished ? { note: <span data-testid="vercel-was-published">Published here before</span> } : {}) }));
  // Never one a publish found gone (#3073): it is not where Publish goes.
  const boundId = projects.find((s) => !gone && !!binding && binding.siteId === s.id && binding.accountId === s.accountId && binding.mode === mode && sameConnection(binding.connectionId, rowsWith.current.get(`${s.accountId} ${s.id}`)))?.id ?? '';
  // The site the handover names, shown and not yet chosen: its Use this site leads, not Create site (#3070).
  const handedOver = leadsWithHandedOver(rows, boundId);

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!account || readOnly) return;
    if (!typed.trim()) return setProblem({ at: 'create', message: 'Name your website’s address first.' });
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

  const said = (...at: Array<Work | 'list'>) => (problem && at.includes(problem.at) ? <HostProblem id={`${ids}-problem`}>{problem.message}</HostProblem> : null);

  // Another account no longer added (#3082): its form closes, with nothing typed kept, and focus goes back to what opened it.
  const stopAdding = () => (setToken(''), setProblem((p) => (p?.at === 'connect' ? null : p)), cancelAdding(who, root.current));

  return (
    <div className="host-panel" role="group" aria-labelledby={`${ids}-title`} data-testid="vercel-host" ref={root}>
      <HostHead mark={<HeadMark provider="vercel" />} title="Vercel" titleId={`${ids}-title`} statusTestId="vercel-account" connected={connected && !replacing} refused={refused} status={!connected ? 'Not connected' : refused ? 'Vercel refused the saved token' : who.accounts.length > 1 ? connectedAs(who) : account ? `Connected as ${account.name}` : 'Connected'}>
        {connected && !who.adding && (
          <button type="button" className="btn btn-ghost" aria-disabled={off || undefined} onClick={() => void disconnect()}>
            {work === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
          </button>
        )}
      </HostHead>
      {/* One account: adding another is setup that waits until after the site (#2866), at the foot. */}
      {connected && (who.accounts.length > 1 || who.adding) && <HostAccounts provider="vercel" host={who} boundId={binding?.connectionId} disabled={off} headingId={`${ids}-connect`} replacing={replacing} />}
      {!connected || who.adding || replacing ? (
        <HostTokenForm
          inputId={`${ids}-token`}
          hintId={`${ids}-hint`}
          labelledBy={`${ids}-connect`}
          label="Access token"
          intro={replacing ? 'Paste a new access token from Vercel to test it and use it in place of the saved one.' : who.adding ? undefined : 'Connect your Vercel account in three steps. A token lets SiteOrigin Builder publish there for you.'}
          input={<input ref={tokenRef} id={`${ids}-token`} className="input" type="password" autoComplete="off" spellCheck={false} placeholder="Paste the token here" value={token} readOnly={off} aria-invalid={problem?.at === 'connect' || undefined} aria-describedby={`${problem?.at === 'connect' ? `${ids}-problem ` : ''}${ids}-hint`} onChange={(e) => setToken(e.target.value)} />}
          testing={work === 'connect'}
          submitDisabled={off}
          problem={said('connect', 'disconnect')}
          token={<HostLink url={VERCEL_TOKENS_URL}>Create a token in Vercel</HostLink>}
          tokenNote="Choose Create, give it access to the account or team you publish to, then copy the token Vercel shows."
          // Another account added, or a refused token replaced: two steps, as there is an account already (#3082).
          account={who.adding || replacing ? undefined : <HostSignUp provider="vercel" />}
          onCancel={who.adding && !replacing ? stopAdding : undefined}
          cancelDisabled={off}
          onSubmit={connect}
        />
      ) : (
        <>
          {verified && !problem && listed && <HostVerified>{verified} {projects.length ? 'Name your website’s address below, or use a site already on Vercel.' : 'Name your website’s address below to create its site.'}</HostVerified>}
          {said('list', 'disconnect')}
          {/* A refusal is said once, in the account row above (#3073), with what fixes it here. */}
          {(problem?.at === 'list' || refused) && (
            <div className={`host-panel-actions${refused ? ' host-panel-refused' : ''}`}>
              {refused && (
                <button
                  type="button"
                  className="btn"
                  aria-disabled={off || undefined}
                  onClick={() => {
                    if (off) return;
                    setReplacing(true);
                    focusNext.current = 'token';
                  }}
                >
                  Replace token
                </button>
              )}
              <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={() => !off && !loading && void load(true)}>
                <RefreshCw size={12} aria-hidden /> Try again
              </button>
            </div>
          )}
          {listed && !account && <p className="host-panel-text">This token reaches no account or team. Disconnect, then connect with a token whose scope includes one.</p>}
          {listed && account && (
            <>
              {publishedHere && !wasPublished && (
                <p className="host-panel-text" data-testid="vercel-published-missing">
                  This website was published to {publishedHere.siteName} on Vercel{publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the sites this token reaches. You may need to be invited to the account that holds it.
                </p>
              )}
              {missing && (
                <p className="host-panel-text" data-testid="vercel-missing">
                  {binding!.siteName}, the site this website publishes to, isn’t among the sites this token reaches. Choose another, or connect with a token that reaches it.
                </p>
              )}
              {listed.accounts.length > 1 && (
                <div className="field host-panel-account">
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
              )}
              {said('use')}
              <form className="host-panel-create" onSubmit={create} noValidate>
                <div className="field">
                  <label htmlFor={`${ids}-name`}>Your website’s address</label>
                  <div className="host-panel-row">
                    <input id={`${ids}-name`} className="input" autoComplete="off" spellCheck={false} maxLength={100} value={typed} readOnly={off || readOnly} aria-describedby={`${problem?.at === 'create' ? `${ids}-problem ` : ''}${ids}-name-hint`} onChange={(e) => setName(e.target.value)} />
                    <button type="submit" className={`btn${!(binding && binding.mode === mode) && !asking && !handedOver ? ' btn-primary' : ''}`} aria-disabled={off || readOnly || undefined}>
                      Create site
                    </button>
                  </div>
                  <span className="field-hint" id={`${ids}-name-hint`}>
                    Free address from Vercel{typed.trim() ? <>: <bdi dir="ltr">https://{vercelProjectName(typed)}.vercel.app</bdi>, unless Vercel gives it another</> : ''}. You can add your own domain after publishing.
                  </span>
                </div>
                {said('create')}
              </form>
              <HostSiteList
                headId={`${ids}-projects`}
                host={listed.accounts.length > 1 ? `Vercel in ${account.name}` : 'Vercel'}
                rows={rows}
                boundId={boundId}
                onUse={(id) => {
                  const s = projects.find((x) => x.id === id);
                  if (s && !readOnly) void run('use', () => bind(s));
                }}
                disabled={off || readOnly || !!asking}
                empty={verified ? '' : 'No sites here yet. Create one above.'}
                onRefresh={() => void load()}
                refreshDisabled={off || loading}
                testId="vercel-projects"
                open={!!gone?.deleted}
              />
            </>
          )}
        </>
      )}
      {connected && !replacing && !asking && who.accounts.length <= 1 && !who.adding && <HostAccounts provider="vercel" host={who} boundId={binding?.connectionId} disabled={off} />}
      <span className="host-panel-status" role="status">
        {(work || loading) && (
          <>
            <Spinner decorative /> {work ? WORKING[work] : 'Reading your Vercel sites…'}
          </>
        )}
      </span>
    </div>
  );
}
