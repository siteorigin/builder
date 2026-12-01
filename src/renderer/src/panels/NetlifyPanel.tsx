/**
 * Netlify's own controls on the Publish to web tab (#2500): connecting a personal access token and disconnecting it,
 * and choosing the site the project publishes to, or making one. Publishing, its progress and its receipt are the
 * shell's (PublishPanel.tsx). The token is held only while it is being typed: it is cleared as it is sent. Where the
 * main process has Netlify's browser sign-in switched on, signing in through the browser is the main way to connect an
 * account, with the token beside it (#2636).
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, ExternalLink } from 'lucide-react';
import { accountLabels, HOSTING_PUBLISH_MODES, NETLIFY_TOKEN_URL, sameConnection, withConnection, type HostingAccount, type HostingConnectionMethod, type HostingConnectResult, type HostingErrorCode, type HostingSite } from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { api, useStore } from '../store';
import { HostMark } from '../components/HostMark';
import { HostSignUp } from '../components/HostPlan';
import { connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import { connectionMethodText, disconnectLabel, HostSignIn, useSignOutWarning } from '../components/HostSignIn';
import { Spinner } from '../components/ui';
import type { HostPanelProps } from './PublishPanel';

interface Problem {
  code: HostingErrorCode;
  message: string;
}

const unexpected = (message: string): Problem => ({ code: 'failed', message });

function Alert({ id, children }: { id?: string; children: string }) {
  return (
    <p className="publish-netlify-problem" id={id} role="alert">
      <CircleAlert size={13} aria-hidden /> <span>{children}</span>
    </p>
  );
}

export function NetlifyPanel({ connection, binding, bindings, mode, disabled, refresh, setTarget, hold, refused: refusedHost, setRefused, setWorking: tellWorking }: HostPanelProps) {
  const ids = useId();
  // A project open read-only takes no site, so none is made for it either; the connection is the user's own.
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // What connecting or disconnecting came to, until the connection is read again.
  const [said, setSaid] = useState<boolean | null>(null);
  // How the account connected last was connected, as connecting said it until the connection is read again.
  const [methodSaid, setMethodSaid] = useState<HostingConnectionMethod | null>(null);
  useEffect(() => {
    setSaid(null);
    setMethodSaid(null);
  }, [connection]);
  // The connected account the sites are listed, made and chosen with (#2653).
  const who = useHostAccount(connection, binding);
  const connectionId = who.account?.id;
  const connected = said ?? !!connectionId;
  const method = connected ? (who.account?.method ?? methodSaid) : null;
  // A sign-in through the browser waiting for it (#2636), and whether it could not be had, making the token the way in.
  const [signingIn, setSigningIn] = useState(false);
  const [tokenFirst, setTokenFirst] = useState(false);
  const signIn = !!connection.browserSignIn;
  // Signed out here, but Netlify could not be told to revoke the sign-in: said until the next change.
  const [warning, setWarning] = useSignOutWarning('netlify');
  // Publish waits while the browser is open: a publish to Netlify under way when the browser comes back would make the
  // main process refuse to keep the sign-in.
  const holdRef = useRef(hold);
  holdRef.current = hold;
  useEffect(() => (signingIn ? holdRef.current() : undefined), [signingIn]);
  // A refusal is of the account the project's target publishes with (#2653): another account shown neither says it,
  // nor sets or clears it.
  const boundId = binding?.connectionId;
  const boundIdNow = useRef(boundId);
  boundIdNow.current = boundId;
  const refused = refusedHost && !!connectionId && boundId === connectionId;
  const bindingsNow = useRef(bindings);
  bindingsNow.current = bindings;
  /**
   * Say whether Netlify refuses the token of connection `id`, for each way of publishing whose target publishes with
   * it: a static site's and a full site's target may publish with different accounts. Without an ID (an answer that
   * named none), for both.
   */
  const refuseFor = (id: string | undefined, is: boolean) => {
    if (id === undefined) return setRefused(is);
    for (const m of HOSTING_PUBLISH_MODES) if (bindingsNow.current[m]?.connectionId === id) setRefused(is, m);
  };

  const [user, setUser] = useState('');
  const [teams, setTeams] = useState<HostingAccount[]>([]);
  const [sites, setSites] = useState<HostingSite[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listProblem, setListProblem] = useState<Problem | null>(null);
  // A new token for a connection Netlify refused.
  const [replacing, setReplacing] = useState(false);
  const [token, setToken] = useState('');
  const [tokenProblem, setTokenProblem] = useState('');
  const [chosen, setChosen] = useState('');
  const [team, setTeam] = useState('');
  const [name, setName] = useState('');
  const [createProblem, setCreateProblem] = useState('');
  const [useProblem, setUseProblem] = useState('');
  const [working, setWorking] = useState<'connect' | 'disconnect' | 'create' | 'use' | null>(null);
  const [note, setNote] = useState('');
  // Sites made here, listed even when a read of Netlify's list does not have them yet.
  const made = useRef<HostingSite[]>([]);
  const tell = useRef(tellWorking);
  tell.current = tellWorking;
  // A sign-in waiting for the browser keeps Netlify shown, so its card is there when the browser comes back.
  const holding = !!working || signingIn;
  useEffect(() => {
    tell.current(holding);
    return () => tell.current(false);
  }, [holding]);

  // Nothing that comes back after the panel has gone (the dialog closed, another host or project) changes anything.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // One change at a time, from the moment it is asked for.
  const acting = useRef(false);
  // The control a change was asked from: the focus is moved on only from there, or from one that has gone.
  const from = useRef<Element | null>(null);
  const start = (what: NonNullable<typeof working>) => {
    if (acting.current || disabled) return false;
    acting.current = true;
    from.current = document.activeElement;
    setWorking(what);
    setNote('');
    // A sign-out's warning stays through choosing or making a site with another account: only connecting or
    // disconnecting says something newer.
    if (what === 'connect' || what === 'disconnect') setWarning('');
    return true;
  };
  const done = () => {
    acting.current = false;
    if (mounted.current) setWorking(null);
  };

  // Each read's number: an answer to one asked before a later read, or before disconnecting, is dropped.
  const reads = useRef(0);
  /** The connection each site shown was listed or made with, by account and site: the one it publishes with once chosen. */
  const rowsWith = useRef(new Map<string, string>());
  const forget = () => {
    reads.current++;
    made.current = [];
    setLoading(false);
    setUser('');
    setTeams([]);
    setSites(null);
    setListProblem(null);
    setChosen('');
    setTeam('');
    setCreateProblem('');
    setUseProblem('');
  };

  const load = useCallback(async () => {
    const n = ++reads.current;
    setLoading(true);
    const r = await api.project.hostingListSites('netlify', connectionId).catch(() => null);
    if (!mounted.current || n !== reads.current) return;
    setLoading(false);
    if (r?.ok) {
      // A site made here that the list does not have yet keeps the connection it was made with.
      rowsWith.current = new Map([...made.current.map((s): [string, string | undefined] => [`${s.accountId} ${s.id}`, rowsWith.current.get(`${s.accountId} ${s.id}`)]), ...r.sites.map((s): [string, string | undefined] => [`${s.accountId} ${s.id}`, r.connectionId])].filter((e): e is [string, string] => !!e[1]));
      setUser(r.user ?? '');
      setTeams(r.accounts);
      const listed = r.sites.filter((s) => s.kind === 'site');
      // Once Netlify lists it, its list is the word on it: one deleted there is not brought back.
      made.current = made.current.filter((m) => !listed.some((s) => s.id === m.id));
      setSites([...made.current, ...listed]);
      setListProblem(null);
      return;
    }
    const problem = r ? { code: r.code, message: r.message } : unexpected('Netlify’s sites could not be read. Try again.');
    if (problem.code === 'auth-rejected' && connectionId) refuseFor(connectionId, true);
    if (problem.code === 'auth-rejected' || problem.code === 'not-connected') {
      setUser('');
      setTeams([]);
      setSites(null);
    }
    if (problem.code === 'not-connected') {
      setSaid(false);
      refresh();
    }
    setListProblem(problem);
  }, [refresh, connectionId]);

  // Read once for each time it is connected, and for each account shown: `refresh` is the shell's and may change
  // identity without that. Another account's sites are never shown as this one's.
  const loadRef = useRef(load);
  loadRef.current = load;
  const readFor = useRef<{ connected: boolean; id: string | undefined }>({ connected: false, id: undefined });
  useEffect(() => {
    const was = readFor.current;
    readFor.current = { connected, id: connectionId };
    // A token just connected, now read back as the account it connected, is the same account.
    const switched = was.id !== undefined && connectionId !== undefined && was.id !== connectionId;
    if (switched) forget();
    if (connected && (!was.connected || switched)) void loadRef.current();
  }, [connected, connectionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where the focus goes once the control that had it is gone, if the author has not moved it elsewhere.
  const root = useRef<HTMLDivElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  const siteField = useRef<HTMLSelectElement>(null);
  const wantFocus = useRef<'token' | 'site' | null>(null);
  useEffect(() => {
    const el = wantFocus.current === 'token' ? tokenField.current : wantFocus.current === 'site' ? siteField.current : null;
    if (!el || el.disabled) return;
    wantFocus.current = null;
    const at = document.activeElement;
    if (!at || at === document.body || at === from.current || at.contains(el)) el.focus();
  });

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    // A sign-in waiting for the browser is called off with Cancel first: the two never race to be kept.
    if (signingIn) return;
    const typed = token.trim();
    if (!typed) {
      setTokenProblem('Paste a Netlify personal access token.');
      tokenField.current?.focus();
      return;
    }
    if (!start('connect')) return;
    setToken('');
    setTokenProblem('');
    try {
      // A token replacing a refused one takes that account's place; any other is another account's, beside it.
      const r = await api.project.hostingConnect('netlify', typed, replacing ? connectionId : undefined);
      if (!mounted.current) return;
      if (!r.ok) {
        setTokenProblem(r.message);
        wantFocus.current = 'token';
        return;
      }
      accept(r);
    } catch {
      if (mounted.current) setTokenProblem('Netlify could not be connected. Try again.');
    } finally {
      done();
    }
  };

  /** A connection the main process kept, from a token or a sign-in: shown as the account shown, and its sites read. */
  function accept(r: Extract<HostingConnectResult, { ok: true }>) {
    forget();
    // Another account's connection: its teams are shown once it is the account shown, never as this one's.
    const same = !connectionId || !r.connectionId || r.connectionId === connectionId;
    if (r.connectionId) who.choose(r.connectionId);
    who.setAdding(false);
    refuseFor(r.connectionId, false);
    if (same) {
      setUser(r.user ?? '');
      setTeams(r.accounts);
    }
    setReplacing(false);
    setToken('');
    setTokenProblem('');
    setTokenFirst(false);
    setWarning('');
    setNote('');
    setSaid(true);
    setMethodSaid(r.connection.accounts.find((a) => a.id === r.connectionId)?.method ?? null);
    wantFocus.current = 'site';
    // Already connected, with this account shown still (a token replaced), so nothing else reads the sites again.
    if (connected && (!r.connectionId || r.connectionId === connectionId)) void loadRef.current();
    refresh();
  }

  /** Signed in through the browser: kept by the main process, so shown here as a token Netlify accepted is. */
  const signedIn = (r: Extract<HostingConnectResult, { ok: true }>) => {
    if (!mounted.current) return;
    from.current = document.activeElement;
    accept(r);
  };

  const disconnect = async () => {
    if (!start('disconnect')) return;
    // A list still on its way is of the connection being forgotten.
    reads.current++;
    setLoading(false);
    // Publish waits until the dialog shows the connections as they are now: the target's account may be the one gone.
    const release = hold();
    let reread: Promise<void> | null = null;
    try {
      const goneName = who.account ? accountLabels(who.accounts).get(who.account.id) : undefined;
      const r = await api.project.hostingDisconnect('netlify', connectionId);
      // Said whatever became of this panel meanwhile, naming the account, as another may be shown next: the author must
      // still revoke the app's access to it at Netlify.
      if (r.ok && r.warning) setWarning(goneName ? `${goneName}: ${r.warning}` : r.warning);
      if (!mounted.current) return;
      if (!r.ok) {
        setListProblem({ code: r.code, message: r.message });
        return;
      }
      forget();
      if (connectionId) refuseFor(connectionId, false);
      setReplacing(false);
      setToken('');
      setTokenProblem('');
      // Only that account: another still connected is shown next.
      const name = who.account?.name;
      if (connectionId) who.forget(connectionId);
      who.choose('');
      const left = r.connection.accounts.filter((a) => a.id !== connectionId);
      setSaid(left.length > 0);
      if (!r.warning) setNote(method === 'oauth' ? `Signed out${name ? ` of ${name}` : ''}. The sign-in kept on this computer was forgotten, and Netlify revoked it.` : `Disconnected${name ? ` ${name}` : ''}. The token saved on this computer was forgotten; nothing at Netlify was changed.`);
      if (!left.length) wantFocus.current = 'token';
      reread = refresh();
    } catch {
      if (mounted.current) setListProblem(unexpected('Netlify could not be disconnected. Try again.'));
    } finally {
      done();
      void (reread ?? Promise.resolve()).finally(release);
    }
  };

  // Where the handover note says the project was published (#2655): shown first among the sites, or said to be missing.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'netlify' && published.kind === 'site' ? published : null;
  const wasPublished = publishedHere && sites ? publishedSiteIn(publishedHere, 'netlify', sites, new Map(teams.map((t) => [t.id, t.name]))) : null;
  const teamId = teams.some((t) => t.id === team) ? team : (teams[0]?.id ?? '');
  // The site chosen for the way the website goes out, and with the connection it was listed with: one chosen the other
  // way, or with a connection since removed, is chosen again for this one.
  const bound = binding?.mode === mode && binding.connectionId === connectionId && sameConnection(binding.connectionId, rowsWith.current.get(`${binding.accountId} ${binding.siteId}`)) ? binding.siteId : '';
  const picked = sites?.find((s) => s.id === chosen) ?? sites?.find((s) => s.id === bound) ?? (binding ? null : wasPublished) ?? null;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!teamId || loading || readOnly || !start('create')) return;
    setCreateProblem('');
    try {
      const r = await api.project.hostingCreateSite('netlify', teamId, name.trim() || undefined, undefined, connectionId);
      if (!mounted.current) return;
      if (!r.ok) {
        setCreateProblem(r.message);
        // Netlify may have made it without its answer arriving: listed again, it can be chosen rather than made twice.
        if (r.code !== 'invalid') void loadRef.current();
        return;
      }
      rowsWith.current.set(`${r.site.accountId} ${r.site.id}`, r.connectionId);
      made.current = [r.site, ...made.current];
      setSites((now) => [r.site, ...(now ?? []).filter((s) => s.id !== r.site.id)]);
      // Read again: a list on its way was asked for before the site was there, or none was read at all.
      void loadRef.current();
      setChosen(r.site.id);
      setName('');
      setNote(`Netlify made ${r.site.name}. Choose “Use this site” to publish this project to it.`);
      wantFocus.current = 'site';
    } catch {
      if (!mounted.current) return;
      setCreateProblem('The site may or may not have been made. Check your Netlify sites before making it again.');
      void loadRef.current();
    } finally {
      done();
    }
  };

  const choose = async () => {
    if (!picked || picked.id === bound || readOnly || !start('use')) return;
    setUseProblem('');
    try {
      const r = await setTarget({ provider: 'netlify', accountId: picked.accountId, kind: 'site', siteId: picked.id, siteName: picked.name, mode, ...(teams.find((t) => t.id === picked.accountId)?.name ? { accountName: teams.find((t) => t.id === picked.accountId)!.name } : {}), ...withConnection(rowsWith.current.get(`${picked.accountId} ${picked.id}`)) });
      if (!mounted.current) return;
      // A site serving what this project did not put there is asked about above the hosts (#2656), not said as a problem.
      if (!r.ok) setUseProblem(r.code === 'live-elsewhere' ? '' : r.message);
      else setNote(`This project now publishes to ${picked.name}.`);
    } catch {
      if (mounted.current) setUseProblem('The site could not be chosen. Try again.');
    } finally {
      done();
    }
  };

  const off = disabled || !!working;
  const teamNames = teams.map((t) => t.name).join(', ');
  // The site the handover names leads its list, and its team leads the teams.
  const lead = (a: HostingSite, b: HostingSite) => Number(b.id === wasPublished?.id) - Number(a.id === wasPublished?.id);
  const groups = teams
    .map((t) => ({ ...t, sites: (sites ?? []).filter((s) => s.accountId === t.id).sort(lead) }))
    .filter((g) => g.sites.length)
    .sort((a, b) => Number(b.sites.some((s) => s.id === wasPublished?.id)) - Number(a.sites.some((s) => s.id === wasPublished?.id)));
  const grouped = new Set(groups.flatMap((g) => g.sites.map((s) => s.id)));
  const option = (s: HostingSite) => (
    <option key={s.id} value={s.id}>
      {s.name}
      {s.id === bound ? ' (publishing here)' : ''}
      {s.id === wasPublished?.id ? ' (where this project was published)' : ''}
    </option>
  );

  return (
    <div className="publish-netlify" ref={root} data-testid="publish-netlify">
      <div className="publish-netlify-head">
        <HostMark provider="netlify" size={22} decorative className="host-panel-mark" />
        <div className="publish-netlify-who">
          <h4>Netlify</h4>
          <span data-testid="netlify-account">{!connected ? 'Not connected' : who.accounts.length > 1 ? connectedAs(who) : user || teamNames ? `Connected as ${user || teamNames}` : 'Connected'}</span>
          {method && <span data-testid="netlify-method">{connectionMethodText(method)}</span>}
        </div>
        {connected && (
          <button type="button" className="btn btn-sm btn-ghost" aria-disabled={off || undefined} onClick={() => void disconnect()}>
            {working === 'disconnect' ? (method === 'oauth' ? 'Signing out…' : 'Disconnecting…') : disconnectLabel(method)}
          </button>
        )}
      </div>
      {warning && <Alert>{warning}</Alert>}

      {connected && !replacing && <HostAccounts provider="netlify" host={who} boundId={binding?.connectionId} disabled={off} signIn={signIn} />}
      {/* A refused token is replaced by another token for that account; a sign-in is always another connection. */}
      {(!connected || (who.adding && !replacing)) && signIn && <HostSignIn provider="netlify" disabled={off} secondary={tokenFirst} onSignedIn={signedIn} onWaiting={setSigningIn} onUseToken={() => (setTokenFirst(true), tokenField.current?.focus())} />}
      {(!connected || replacing || who.adding) && (
        <form className="publish-netlify-form" onSubmit={(e) => void connect(e)} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-token`}>Personal access token</label>
            <div className="publish-netlify-row">
              <input ref={tokenField} id={`${ids}-token`} className="input" type="password" autoComplete="off" spellCheck={false} readOnly={off || signingIn} value={token} aria-invalid={!!tokenProblem || undefined} aria-describedby={[...(tokenProblem ? [`${ids}-token-problem`] : []), `${ids}-token-hint`].join(' ')} onChange={(e) => setToken(e.target.value)} />
              <button type="submit" className={signIn && !tokenFirst && !replacing ? 'btn btn-sm' : 'btn btn-sm btn-primary'} aria-disabled={off || signingIn || undefined}>
                {working === 'connect' ? 'Connecting…' : 'Connect'}
              </button>
            </div>
            <span className="field-hint" id={`${ids}-token-hint`}>
              The token is kept on this computer, outside the project, and is never shown again.
            </span>
          </div>
          {tokenProblem && <Alert id={`${ids}-token-problem`}>{tokenProblem}</Alert>}
          <div className="host-connect-links">
            <button type="button" className="link-btn publish-netlify-link" onClick={() => void api.app.openExternal(NETLIFY_TOKEN_URL)}>
              Create a token in Netlify’s settings <ExternalLink size={12} aria-hidden />
            </button>
            <HostSignUp provider="netlify" />
          </div>
        </form>
      )}

      {connected && !who.adding && (
        <>
          {(listProblem || refused) && (
            <div className="publish-netlify-failure">
              <Alert>{listProblem?.message ?? (method === 'oauth' ? 'Netlify refused the sign-in kept for a publish. Sign out and sign in again, or try again if you have since allowed it at Netlify.' : 'Netlify refused the saved token for a publish. Replace it, or try again if you have since allowed it at Netlify.')}</Alert>
              <div className="publish-netlify-row">
                {/* A browser sign-in is never replaced by a token: signed out, and signed in again, instead. */}
                {(refused || listProblem?.code === 'auth-rejected') && !replacing && method !== 'oauth' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-disabled={off || undefined}
                    onClick={() => {
                      if (off) return;
                      setReplacing(true);
                      wantFocus.current = 'token';
                    }}
                  >
                    Replace token
                  </button>
                )}
                <button type="button" className="btn btn-sm" aria-disabled={off || loading || undefined} onClick={() => !off && !loading && (connectionId && refuseFor(connectionId, false), void load())}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {sites && (
            <>
              <div className="field">
                <label htmlFor={`${ids}-site`}>Site</label>
                <div className="publish-netlify-row">
                  <select ref={siteField} id={`${ids}-site`} className="select" disabled={disabled || !sites.length} value={picked?.id ?? ''} aria-describedby={`${ids}-site-hint`} onChange={(e) => (setChosen(e.target.value), setUseProblem(''), setNote(''))}>
                    <option value="" disabled>
                      {sites.length ? 'Choose a site' : 'No sites yet'}
                    </option>
                    {teams.length > 1
                      ? groups.map((g) => (
                          <optgroup key={g.id} label={g.name}>
                            {g.sites.map(option)}
                          </optgroup>
                        ))
                      : null}
                    {[...sites].sort(lead).filter((s) => teams.length <= 1 || !grouped.has(s.id)).map(option)}
                  </select>
                  <button type="button" className="btn btn-sm" aria-disabled={off || readOnly || !picked || picked.id === bound || undefined} onClick={() => void choose()}>
                    Use this site
                  </button>
                </div>
                <span className="field-hint" id={`${ids}-site-hint`}>
                  {picked?.url ? (
                    <>
                      Site address: <bdi dir="ltr">{picked.url}</bdi>
                    </>
                  ) : sites.length ? (
                    'Publishing replaces what the site serves now.'
                  ) : (
                    teams.length ? (
                      'Create a site below to publish this project.'
                    ) : (
                      'This token reaches no Netlify team. Connect one from an account that belongs to a team.'
                    )
                  )}
                </span>
              </div>
              {useProblem && <Alert>{useProblem}</Alert>}
              {publishedHere && !wasPublished && (
                <p className="field-hint publish-netlify-missing" data-testid="netlify-published-missing">
                  This project was published to {publishedHere.siteName} on Netlify{publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the sites this token reaches. You may need to be invited to the account that holds it.
                </p>
              )}
              {bound && !sites.some((s) => s.id === bound) && (
                <p className="field-hint publish-netlify-missing">
                  Netlify no longer lists {binding!.siteName} for this token. Choose another site.
                </p>
              )}
            </>
          )}
          {teams.length > 0 && (
            <form className="publish-netlify-form" aria-labelledby={`${ids}-new`} onSubmit={(e) => void create(e)} noValidate>
              <strong id={`${ids}-new`} className="publish-netlify-subhead">
                New site
              </strong>
              {teams.length > 1 && (
                <div className="field">
                  <label htmlFor={`${ids}-team`}>Team</label>
                  <select id={`${ids}-team`} className="select" disabled={disabled} value={teamId} onChange={(e) => setTeam(e.target.value)}>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="field">
                <label htmlFor={`${ids}-name`}>Subdomain (optional)</label>
                <div className="publish-netlify-row">
                  <input id={`${ids}-name`} className="input" autoComplete="off" spellCheck={false} maxLength={63} readOnly={off || readOnly} value={name} aria-invalid={!!createProblem || undefined} aria-describedby={[...(createProblem ? [`${ids}-create-problem`] : []), `${ids}-name-hint`].join(' ')} onChange={(e) => (setName(e.target.value), setCreateProblem(''))} />
                  <span className="publish-netlify-suffix">.netlify.app</span>
                  <button type="submit" className="btn btn-sm" aria-disabled={off || loading || readOnly || undefined}>
                    {working === 'create' ? 'Creating…' : 'Create site'}
                  </button>
                </div>
                <span className="field-hint" id={`${ids}-name-hint`}>
                  {readOnly ? 'This project is open read-only, so no site can be chosen for it.' : 'Leave it empty for Netlify to choose a name.'}
                </span>
              </div>
              {createProblem && <Alert id={`${ids}-create-problem`}>{createProblem}</Alert>}
            </form>
          )}
        </>
      )}
      <span className="publish-netlify-status" role="status">
        {loading ? (
          <>
            <Spinner decorative /> Reading your Netlify sites…
          </>
        ) : (
          note
        )}
      </span>
    </div>
  );
}
