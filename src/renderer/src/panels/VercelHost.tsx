/**
 * Vercel's controls on the Publish to web tab (#2501): connecting it by signing in through the browser where the app
 * offers it (#3886) or with an access token, choosing the personal account or a team, choosing one of its projects or
 * making one, and disconnecting. Publishing, its progress and the
 * live address's receipt are the shell's (PublishPanel), the same for every host.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  accountLabels,
  HOSTING_PUBLISH_MODES,
  sameConnection,
  VERCEL_TOKENS_URL,
  withConnection,
  type HostingAccount,
  type HostingConnectResult,
  type HostingSite
} from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { vercelProjectName } from '@shared/vercel-name';
import { api, useStore } from '../store';
import { goneFromList } from '../lib/hosting-run';
import { HostSignUp } from '../components/HostPlan';
import { cancelAdding, confirmDisconnect, connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import { disconnectLabel, HostSignIn, useSignOutWarning } from '../components/HostSignIn';
import type { HostPanelProps } from './PublishPanel';
import {
  connectedHow,
  HeadMark,
  HostBlocked,
  HostHead,
  HostLink,
  HostProblem,
  HostSiteList,
  HostStatus,
  HostTokenForm,
  leadsWithHandedOver,
  refusedCause,
  refusedStatus,
  replaceIntro
} from './HostPanelParts';

type Work = 'connect' | 'use' | 'create' | 'disconnect';
const WORKING: Record<Work, string> = {
  connect: 'Testing the token with Vercel…',
  use: 'Choosing the site…',
  create: 'Creating the site…',
  disconnect: 'Disconnecting…'
};

interface Listed {
  accounts: HostingAccount[];
  sites: HostingSite[];
}

export function VercelHost({
  connection,
  binding,
  bindings,
  mode,
  disabled,
  refresh,
  setTarget,
  hold,
  refused: refusedHost,
  setRefused,
  asking,
  gone,
  settleGone
}: HostPanelProps) {
  const ids = useId();
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const [token, setToken] = useState('');
  const [listed, setListed] = useState<Listed | null>(null);
  const [loading, setLoading] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [problem, setProblem] = useState<{ at: Work | 'list'; message: string; code?: string } | null>(null);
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
  const focusNext = useRef<'scope' | 'token' | 'steps' | 'name' | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const scopeRef = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // The connected account the projects are listed, made and chosen with (#2653).
  const who = useHostAccount(connection, binding);
  const connectionId = who.account?.id;
  // How the account shown was connected: a sign-in through the browser is signed out of, never replaced by a token.
  const method = who.account?.method ?? null;
  // A sign-in through the browser waiting for it (#3886), and whether it could not be had, making the token the way in.
  const [signingIn, setSigningIn] = useState(false);
  const [tokenFirst, setTokenFirst] = useState(false);
  const signIn = !!connection.browserSignIn;
  // Signed out here, but Vercel could not confirm it revoked the sign-in: said until the next change.
  const [warning, setWarning] = useSignOutWarning('vercel');
  // Publish waits while the browser is open: a publish to Vercel under way when the browser comes back would make the
  // main process refuse to keep the sign-in.
  const holdRef = useRef(hold);
  holdRef.current = hold;
  useEffect(() => (signingIn ? holdRef.current() : undefined), [signingIn]);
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
  const refreshNow = useRef(refresh);
  refreshNow.current = refresh;

  // The saved token a read of the sites found refused: held until a read or a token takes it, so a replacement being
  // tested or called off still shows it refused.
  const [listRefused, setListRefused] = useState(false);
  // A connection Vercel accepted just now, shown next: the projects read for it say which targets publish with it again,
  // as Check again's do. Connected again after a disconnect, it is the one a refused target names (#4428).
  const keptNow = useRef(false);

  /** Read the projects; `retry`: Try again, whose answer says whether Vercel takes a token it refused again. */
  const load = useCallback(
    async (retry = false) => {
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
            if (b && b.connectionId === r.connectionId && r.accounts.some((a) => a.id === b.accountId)) refusedNow.current(false, m);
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
        setListRefused(false);
      } else if (r && !r.ok && r.code === 'auth-rejected')
        (setListRefused(true), setProblem({ at: 'list', message: r.message, code: r.code }));
      // Gone meanwhile (a sign-in Vercel refused to renew is removed): the connections are read again, so the card shows
      // what is connected now rather than an account that no longer is, with nothing said of a read it no longer needs.
      else if (r && !r.ok && r.code === 'not-connected') (setListRefused(false), void refreshNow.current());
      else
        setProblem({
          at: 'list',
          message: r?.message || 'Your Vercel sites could not be listed.',
          ...(r && !r.ok ? { code: r.code } : {})
        });
    },
    [connectionId]
  );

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
  useEffect(() => (setReplacing(false), setListRefused(false)), [connectionId]);
  // Another account (or none): nothing listed with the one before is shown, and its projects are read.
  useEffect(() => {
    reads.current++;
    setListed(null);
    setLoading(false);
    setScope('');
    setPicked('');
    if (!connectionId) setName(null);
    else {
      const retry = keptNow.current;
      keptNow.current = false;
      void load(retry);
    }
  }, [connectionId, load]);

  useEffect(() => {
    // After connecting: the account or team, else the first project to use, else the new project's name.
    // The site the handover names leads, when it is shown (#3070).
    // What holds a publish leads when there is one; else, a read that failed: its Check again, or Disconnect; else, with
    // the account gone, the way back in.
    const first = () =>
      root.current?.querySelector<HTMLElement>('.host-panel-blocked .btn-primary') ??
      scopeRef.current ??
      root.current?.querySelector<HTMLElement>('.host-panel-sites button.btn-primary:not([aria-disabled="true"])') ??
      root.current?.querySelector<HTMLElement>('.host-panel-create input') ??
      root.current?.querySelector<HTMLElement>('.host-panel-sites button:not([aria-disabled="true"])') ??
      root.current?.querySelector<HTMLElement>('.host-panel-failure button, .host-panel-head button') ??
      root.current?.querySelector<HTMLElement>('.host-sign-in button.btn-primary, .host-panel-form .host-step-go.btn-primary') ??
      null;
    // Connected, with the sites still being read: what leads is not shown yet, so nothing is chosen in its place.
    if (focusNext.current === 'scope' && (loading || (connected && !listed && !problem))) return;
    const to = (
      focusNext.current === 'scope'
        ? first()
        : focusNext.current === 'token'
          ? tokenRef.current
          : focusNext.current === 'name'
            ? document.getElementById(`${ids}-name`)
            : focusNext.current === 'steps'
              ? (root.current?.querySelector<HTMLElement>('.host-panel-form .host-step-go.btn-primary') ??
                tokenRef.current ??
                root.current?.querySelector<HTMLElement>('.host-sign-in button.btn-primary') ??
                null)
              : null
    ) as HTMLInputElement | null;
    // Not while it is still unavailable: it could not take the focus yet.
    if (!to || to.disabled || to.getAttribute('aria-disabled') === 'true') return;
    focusNext.current = null;
    // Only when the focus went with the control that had it (or is still on the Test and connect that just ran): never
    // taken from wherever the author moved it.
    const at = document.activeElement;
    if (
      !at ||
      at === document.body ||
      at.getAttribute('role') === 'dialog' ||
      (at as HTMLElement).matches('.host-panel-test, .host-panel-create button') ||
      (disconnected.current && (at as HTMLElement).matches('.host-panel-head button'))
    )
      to.focus();
    disconnected.current = false;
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
    if (!token.trim()) {
      setProblem({ at: 'connect', message: 'Paste your Vercel access token, then test it.' });
      tokenRef.current?.focus();
      return;
    }
    // Never kept here once sent, whatever Vercel answers (#2866).
    const sent = token;
    setToken('');
    void run('connect', async () => {
      // A token replacing a refused one takes that account's place; any other is another account's, beside it.
      const r =
        replacing && connectionId
          ? await api.project.hostingConnect('vercel', sent, connectionId)
          : await api.project.hostingConnect('vercel', sent);
      if (!r.ok) {
        if (mounted.current) focusNext.current = 'token';
        return r.message;
      }
      if (mounted.current) {
        setWarning(null);
        // The sign-in leads again for the next account, whichever way this one connected.
        setTokenFirst(false);
        // The account just connected is the one shown, beside any connected before it.
        if (r.connectionId) who.choose(r.connectionId);
        who.setAdding(false);
        if (replacing) setListRefused(false);
        // A token in place of a refused one, or the account shown connected again: its projects say which teams it
        // reaches, and only their targets go out again. Another account's is read so once it is shown.
        if (replacing || r.connectionId === connectionId) void loadRef.current(true);
        else if (r.connectionId) keptNow.current = true;
        setReplacing(false);
        focusNext.current = 'scope';
        setVerified('The token works.');
      }
      // Publish stays held until the shell shows the connection as it is now.
      await refresh();
      return null;
    });
  };

  /** Signed in through the browser: kept by the main process, so shown here as a token Vercel accepted is. */
  const signedIn = (r: Extract<HostingConnectResult, { ok: true }>) => {
    if (!mounted.current) return;
    setWarning(null);
    setTokenFirst(false);
    setToken('');
    setProblem(null);
    // The account just signed in to is the one shown, beside any connected before it.
    if (r.connectionId) who.choose(r.connectionId);
    who.setAdding(false);
    focusNext.current = 'scope';
    setVerified('Signed in.');
    // The same connection shown still: nothing else reads its projects again. Either way, the projects read for it say
    // which targets publish with it again (#4428).
    if (r.connectionId && r.connectionId === connectionId) void loadRef.current(true);
    else if (r.connectionId) keptNow.current = true;
    void refresh();
  };

  // What Disconnect's answer is checked against: the question may be open while a publish starts or another account is shown.
  const disconnectNow = useRef({ disabled, connectionId });
  disconnectNow.current = { disabled, connectionId };
  // Disconnect just done here: the focus it still holds is taken on to what is left, never otherwise.
  const disconnected = useRef(false);
  const disconnect = async () => {
    // Asked first (#3080): projects that publish with the account then ask for another.
    if (working.current || disabled) return;
    if (
      !(await confirmDisconnect(
        'vercel',
        connectionId,
        who.account ? accountLabels(who.accounts).get(who.account.id) : undefined,
        who.account?.method
      ))
    )
      return;
    if (!mounted.current || disconnectNow.current.disabled || disconnectNow.current.connectionId !== connectionId) return;
    const goneName = who.account ? accountLabels(who.accounts).get(who.account.id) : undefined;
    await run('disconnect', async () => {
      const r = await api.project.hostingDisconnect('vercel', connectionId);
      if (!r.ok) return r.message;
      // Said whatever became of this panel meanwhile, naming the account, as another may be shown next.
      setWarning(r.warning ? { message: goneName ? `${goneName}: ${r.warning}` : r.warning } : null);
      reads.current++;
      if (mounted.current) {
        setListed(null);
        setLoading(false);
        // Another account still connected is shown next; with none, the token field.
        // Another account still connected is shown next, its team picker first; with none, the steps to connect one.
        focusNext.current = who.accounts.length > 1 ? 'scope' : 'steps';
        disconnected.current = true;
        if (connectionId) who.forget(connectionId);
        who.choose('');
        setReplacing(false);
      }
      await refresh();
      return null;
    });
  };

  /** Choose `site` as the project this website publishes to. */
  const bind = async (site: HostingSite): Promise<string | null> => {
    // Gone since it was asked for: the project open now is not the one it was chosen for.
    if (!mounted.current) return null;
    const r = await setTarget({
      provider: 'vercel',
      accountId: site.accountId,
      kind: 'site',
      siteId: site.id,
      siteName: site.name,
      mode,
      ...(listed?.accounts.find((a) => a.id === site.accountId)?.name
        ? { accountName: listed.accounts.find((a) => a.id === site.accountId)!.name }
        : {}),
      ...withConnection(rowsWith.current.get(`${site.accountId} ${site.id}`))
    });
    // A project serving what this project did not put there is asked about above the hosts (#2656), not said as a problem.
    return r.ok || r.code === 'live-elsewhere' ? null : r.message;
  };

  // Where the handover note says the project was published (#2655): its account is shown, and it leads the projects.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'vercel' && published.kind === 'site' ? published : null;
  const wasPublished =
    publishedHere && listed
      ? publishedSiteIn(publishedHere, 'vercel', listed.sites, new Map(listed.accounts.map((a) => [a.id, a.name])))
      : null;
  const account = listed
    ? (listed.accounts.find((a) => a.id === scope) ??
      listed.accounts.find((a) => a.id === binding?.accountId) ??
      listed.accounts.find((a) => a.id === wasPublished?.accountId) ??
      listed.accounts[0])
    : undefined;
  const projects =
    listed && account
      ? listed.sites
          .filter((s) => s.accountId === account.id)
          .sort((a, b) => Number(b === wasPublished) - Number(a === wasPublished) || a.name.localeCompare(b.name))
      : [];
  // Only of the account the target publishes with: another account's projects never have it.
  // A target a publish found deleted is said on the dialog's target card instead (#3073).
  const missing =
    !gone?.deleted &&
    !!listed &&
    !!binding &&
    binding.connectionId === connectionId &&
    !listed.sites.some((s) => s.id === binding.siteId && s.accountId === binding.accountId);
  const off = disabled || !!work;
  const rows = projects.map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    ...(s === wasPublished ? { note: <span data-testid="vercel-was-published">Published here before</span> } : {})
  }));
  // Never one a publish found gone (#3073): it is not where Publish goes.
  const boundId =
    projects.find(
      (s) =>
        !gone &&
        !!binding &&
        binding.siteId === s.id &&
        binding.accountId === s.accountId &&
        binding.mode === mode &&
        sameConnection(binding.connectionId, rowsWith.current.get(`${s.accountId} ${s.id}`))
    )?.id ?? '';
  // The website's own name until one is typed, unless the site the handover names is shown (#3070) or it already
  // publishes to a site here: the address starts empty then, not a name that is taken.
  const typed = name ?? (boundId || (wasPublished && projects.includes(wasPublished)) ? '' : vercelProjectName(siteName));
  // The site the handover names, shown and not yet chosen: its Use this site leads, not Create site (#3070).
  const handedOver = leadsWithHandedOver(rows, boundId);

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!account || readOnly || off) return;
    if (!typed.trim()) {
      setProblem({ at: 'create', message: 'Name your website’s address first.' });
      document.getElementById(`${ids}-name`)?.focus();
      return;
    }
    void run('create', async () => {
      const r = await api.project.hostingCreateSite('vercel', account.id, typed.trim(), 'site', connectionId);
      if (!r.ok) {
        // Back to the name it refused, unless the author has moved on.
        focusNext.current = 'name';
        return r.message;
      }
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
    problem && at.includes(problem.at) ? <HostProblem id={`${ids}-problem`}>{problem.message}</HostProblem> : null;

  // Another account no longer added (#3082): its form closes, with nothing typed kept, and focus goes back to what opened it.
  const stopAdding = () => (
    setToken(''),
    setTokenFirst(false),
    setProblem((p) => (p?.at === 'connect' ? null : p)),
    cancelAdding(who, root.current)
  );
  /** Replacing a refused token called off: its form closes, with nothing typed kept, and focus goes back to Replace token. */
  const stopReplacing = () => {
    setReplacing(false);
    setToken('');
    setProblem((p) => (p?.at === 'connect' ? null : p));
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.host-panel-blocked .btn-primary')?.focus());
  };
  // Refused, whether a publish or a read of the sites found it: said in the head with what fixes it, the same either way.
  const refusedShown = refused || (connected && !who.adding && listRefused);
  // Check again, and what it found when it found nothing changed: said, so a check that changed nothing is not silent.
  const [rechecked, setRechecked] = useState('');
  const checking = useRef(false);
  const checkAgain = () => {
    if (off || loading) return;
    setRechecked('');
    checking.current = true;
    focusNext.current = 'scope';
    void load(true);
  };
  useEffect(() => {
    if (!checking.current || loading) return;
    checking.current = false;
    // Said only from what this check found: a check that failed for another reason says its own problem instead.
    if (problem?.at === 'list' && problem.code === 'auth-rejected')
      setRechecked(`Checked again: Vercel still refuses the saved ${method === 'oauth' ? 'sign-in' : 'token'}.`);
    else if (listed && !account && !problem)
      setRechecked(`Checked again: the ${method === 'oauth' ? 'sign-in' : 'token'} still reaches no account or team.`);
  });
  useEffect(() => setRechecked(''), [connectionId]);
  // The account connected, not the team chosen below: the head says who is connected, the picker where it publishes.
  const accountName = who.account ? (accountLabels(who.accounts).get(who.account.id) ?? who.account.name) : account?.name;

  return (
    <div className="host-panel" role="group" aria-labelledby={`${ids}-title`} data-testid="vercel-host" ref={root}>
      <HostHead
        mark={<HeadMark provider="vercel" />}
        title="Vercel"
        titleId={`${ids}-title`}
        statusTestId="vercel-account"
        connected={connected}
        refused={refusedShown}
        status={
          !connected
            ? 'Not connected'
            : refusedShown
              ? refusedStatus('Vercel', method ?? 'token', accountName)
              : who.accounts.length > 1
                ? connectedAs(who)
                : accountName
                  ? `Connected as ${accountName}`
                  : 'Connected'
        }
        detail={
          // How it was connected, only where the app offers two ways to; not once it is refused.
          method &&
          signIn &&
          !refusedShown && (
            <span className="faint" data-testid="vercel-method">
              {connectedHow(method)}
            </span>
          )
        }
      >
        {connected && !who.adding && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-disabled={off || signingIn || undefined}
            onClick={() => void (!signingIn && disconnect())}
          >
            {work === 'disconnect' ? (method === 'oauth' ? 'Signing out…' : 'Disconnecting…') : disconnectLabel(method)}
          </button>
        )}
      </HostHead>
      {warning && <HostProblem testId="vercel-sign-out-warning">{warning.message}</HostProblem>}
      {/* One account: adding another is setup that waits until after the site (#2866), at the foot. */}
      {connected && (who.accounts.length > 1 || who.adding) && (
        <HostAccounts
          provider="vercel"
          host={who}
          boundId={binding?.connectionId}
          disabled={off || signingIn}
          signIn={signIn}
          headingId={`${ids}-connect`}
          replacing={replacing}
          add={false}
        />
      )}
      {/* A refused token is replaced by another token for that account; a sign-in is always another connection. */}
      {(!connected || (who.adding && !replacing)) && signIn && (
        <HostSignIn
          provider="vercel"
          disabled={off}
          secondary={tokenFirst}
          onSignedIn={signedIn}
          onWaiting={(w) => (setSigningIn(w), w && setTokenFirst(false))}
          onUseToken={() => (setTokenFirst(true), (focusNext.current = 'steps'))}
          onCancel={who.adding && !replacing ? stopAdding : undefined}
        />
      )}
      {!connected || who.adding || replacing ? (
        (!signIn || tokenFirst || replacing) && (
          <HostTokenForm
            inputId={`${ids}-token`}
            hintId={`${ids}-hint`}
            labelledBy={`${ids}-connect`}
            label="Access token"
            intro={
              replacing
                ? refusedShown
                  ? replaceIntro('Vercel', 'access token', accountName)
                  : 'Make a new access token whose Scope includes the account or team to publish to, then paste it to use in its place.'
                : who.adding
                  ? undefined
                  : signIn
                    ? 'Or connect with an access token instead, in three steps.'
                    : 'Connect your Vercel account in three steps. An access token lets SiteOrigin Builder publish there for you.'
            }
            input={
              <input
                ref={tokenRef}
                id={`${ids}-token`}
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token here"
                value={token}
                readOnly={off || signingIn}
                aria-invalid={problem?.at === 'connect' || undefined}
                aria-describedby={`${problem?.at === 'connect' ? `${ids}-problem ` : ''}${ids}-hint`}
                onChange={(e) => (setToken(e.target.value), e.target.value.trim() && setProblem((p) => (p?.at === 'connect' ? null : p)))}
              />
            }
            testing={work === 'connect'}
            submitDisabled={off || signingIn || !token.trim()}
            secondary={signIn && !tokenFirst && !replacing}
            problem={said('connect', 'disconnect')}
            token={<HostLink url={VERCEL_TOKENS_URL}>Create an access token in Vercel</HostLink>}
            tokenNote="Give it a name, choose your account or team under Scope, then Create and copy the token Vercel shows."
            // Another account added, or a refused token replaced: two steps, as there is an account already (#3082).
            account={who.adding || replacing ? undefined : <HostSignUp provider="vercel" />}
            onCancel={replacing ? stopReplacing : who.adding ? stopAdding : undefined}
            cancelDisabled={off || signingIn}
            onSubmit={connect}
          />
        )
      ) : (
        <>
          {/* A refusal is said in the head (#3073), its cause once under it, with what fixes it first. */}
          {refusedShown ? (
            <HostBlocked
              tone="refused"
              testId="vercel-refused"
              actions={
                // A refused sign-in is signed out of, then signed in again: never replaced by a token in its place.
                <span className="host-panel-actions host-panel-refused">
                  {method !== 'oauth' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-disabled={off || undefined}
                      onClick={() => {
                        if (off) return;
                        setReplacing(true);
                        focusNext.current = 'steps';
                      }}
                    >
                      Replace token
                    </button>
                  )}
                  <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </span>
              }
            >
              {refusedCause('Vercel', method ?? 'token')}
            </HostBlocked>
          ) : (
            problem?.at === 'list' &&
            !refusedShown && (
              <div className="host-panel-failure">
                {said('list')}
                <div className="host-panel-actions">
                  <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </div>
              </div>
            )
          )}
          {said('disconnect')}
          {!refusedShown && listed && !account && (
            // A token whose scope holds nothing to publish to: held like a refused one, with what fixes it beside it.
            <HostBlocked
              testId="vercel-no-scope"
              actions={
                <>
                  {method !== 'oauth' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-disabled={off || undefined}
                      onClick={() => {
                        if (off) return;
                        setReplacing(true);
                        focusNext.current = 'steps';
                      }}
                    >
                      Replace token
                    </button>
                  )}
                  <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </>
              }
            >
              {method === 'oauth'
                ? 'This sign-in reaches no account or team. Sign out, then sign in again, allowing SiteOrigin Builder the account or team to publish to.'
                : 'This token reaches no account or team. Replace it with one whose Scope includes the account or team to publish to.'}
            </HostBlocked>
          )}
          {!refusedShown && listed && account && (
            <>
              {publishedHere && !wasPublished && (
                <p className="host-panel-text" data-testid="vercel-published-missing">
                  This website was published to {publishedHere.siteName} on Vercel
                  {publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the sites this
                  token reaches. You may need to be invited to the account that holds it.
                </p>
              )}
              {missing && (
                <p className="host-panel-text" data-testid="vercel-missing">
                  {binding!.siteName}, the site this website publishes to, isn’t among the sites this token reaches. Choose another, or
                  connect with a token that reaches it.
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
                    <span className="host-panel-affix">
                      <input
                        id={`${ids}-name`}
                        className="input"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={100}
                        value={typed}
                        readOnly={off || readOnly}
                        aria-invalid={problem?.at === 'create' || undefined}
                        aria-describedby={`${problem?.at === 'create' ? `${ids}-problem ` : ''}${ids}-suffix ${ids}-name-hint`}
                        onChange={(e) => (
                          setName(e.target.value),
                          e.target.value.trim() && setProblem((p) => (p?.at === 'create' ? null : p))
                        )}
                      />
                      <span className="host-panel-suffix" id={`${ids}-suffix`}>
                        .vercel.app
                      </span>
                    </span>
                    <button
                      type="submit"
                      className={`btn${!boundId && !asking && !handedOver ? ' btn-primary' : ''}`}
                      aria-disabled={off || readOnly || undefined}
                    >
                      Create site
                    </button>
                  </div>
                  {said('create')}
                  <span className="field-hint" id={`${ids}-name-hint`}>
                    {readOnly ? (
                      'This website is open read-only, so no site can be chosen for it.'
                    ) : typed.trim() && vercelProjectName(typed) !== typed.trim() ? (
                      // Said only where Vercel will make it differ from what was typed.
                      <>
                        Free address from Vercel: <bdi dir="ltr">{vercelProjectName(typed)}.vercel.app</bdi>, if the name isn’t taken. You
                        can add your own domain after publishing.
                      </>
                    ) : (
                      'Free address from Vercel, if the name isn’t taken. You can add your own domain after publishing.'
                    )}
                  </span>
                </div>
              </form>
              <HostSiteList
                headId={`${ids}-projects`}
                host={listed.accounts.length > 1 ? `Vercel in ${account.name}` : 'Vercel'}
                hostName="Vercel"
                rows={rows}
                boundId={boundId}
                onUse={(id) => {
                  const s = projects.find((x) => x.id === id);
                  if (s && !readOnly) void run('use', () => bind(s));
                }}
                disabled={off || readOnly || !!asking}
                empty={listed.accounts.length > 1 ? 'This team has no sites yet.' : 'This account has no sites yet.'}
                onRefresh={checkAgain}
                refreshDisabled={off || loading}
                testId="vercel-projects"
                open={!!gone?.deleted}
              />
            </>
          )}
        </>
      )}
      {/* Testing a token is shown on its button: only announced here. That it worked is shown by the head. */}
      <HostStatus
        busy={work && work !== 'connect' ? WORKING[work] : loading ? 'Reading your Vercel sites…' : undefined}
        said={rechecked || undefined}
        quiet={
          work === 'connect'
            ? WORKING.connect
            : verified && connected && !refusedShown && !problem && !(listed && !account)
              ? `${verified} Connected${accountName ? ` as ${accountName}` : ''}.`
              : undefined
        }
      />
      {connected && !replacing && !refusedShown && !asking && !who.adding && (
        <HostAccounts
          provider="vercel"
          host={who}
          boundId={binding?.connectionId}
          disabled={off || signingIn}
          signIn={signIn}
          picker={false}
        />
      )}
    </div>
  );
}
