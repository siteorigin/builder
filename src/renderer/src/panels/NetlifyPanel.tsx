/**
 * Netlify's own controls on the Publish to web tab (#2500): connecting a personal access token and disconnecting it,
 * and choosing the site the project publishes to, or making one. Publishing, its progress and its receipt are the
 * shell's (PublishPanel.tsx). The token is held only while it is being typed: it is cleared as it is sent. Where the
 * main process has Netlify's browser sign-in switched on, signing in through the browser is the main way to connect an
 * account, with the token beside it (#2636).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  accountLabels,
  HOSTING_PUBLISH_MODES,
  NETLIFY_TOKEN_URL,
  netlifySiteName,
  netlifySiteNameTyped,
  sameConnection,
  withConnection,
  type HostingAccount,
  type HostingConnectionMethod,
  type HostingConnectResult,
  type HostingErrorCode,
  type HostingSite
} from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { api, useStore } from '../store';
import { goneFromList } from '../lib/hosting-run';
import { HostSignUp } from '../components/HostPlan';
import { ignoreHeldKey } from '../components/ui';
import { cancelAdding, confirmDisconnect, connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import { RefreshCw } from 'lucide-react';
import { disconnectLabel, HostSignIn, useSignOutWarning } from '../components/HostSignIn';
import type { HostPanelProps } from './PublishPanel';
import {
  CREATE_THEN_PUBLISH,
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

interface Problem {
  code: HostingErrorCode;
  message: string;
}

const unexpected = (message: string): Problem => ({ code: 'failed', message });

export function NetlifyPanel({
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
  setWorking: tellWorking,
  asking,
  gone,
  settleGone
}: HostPanelProps) {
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
  // Signed out here, but the access is still live at Netlify: said, with where to end it, until the next change.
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
  const bindingNow = useRef(binding);
  bindingNow.current = binding;
  // A publish found Netlify no longer has the target (#3073): the report a list read since says it of, once one is read.
  const goneAsked = useRef<string | null>(null);
  const settleGoneNow = useRef(settleGone);
  settleGoneNow.current = settleGone;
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
  const [, setChosen] = useState('');
  const [team, setTeam] = useState('');
  // Where the handover note says the project was published (#2655): its team is shown, and it leads the sites, or it is
  // said to be missing.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'netlify' && published.kind === 'site' ? published : null;
  const wasPublished =
    publishedHere && sites ? publishedSiteIn(publishedHere, 'netlify', sites, new Map(teams.map((t) => [t.id, t.name]))) : null;
  // The new site's name as typed, made an address as it is typed (#2815); until something is typed, the website's own
  // (typed, below), unless the site the handover names is shown: that one is to be used instead (#3070).
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const [name, setName] = useState<string | null>(null);
  // Left as it is while an input method composes it (a Japanese or Chinese one, say): made an address once committed.
  const composing = useRef(false);
  // Where the caret goes once what was typed is made an address: after what it followed, as that is made one.
  const nameField = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  // After every render, not only a changed name: a sign typed where a hyphen already is leaves the name as it was.
  useLayoutEffect(() => {
    const at = caret.current;
    caret.current = null;
    if (at !== null && nameField.current && document.activeElement === nameField.current) nameField.current.setSelectionRange(at, at);
  });
  const [, rendered] = useState(0);
  /** What `field` holds made an address, with the caret after what it followed. */
  const nameFrom = (field: HTMLInputElement) => {
    const raw = field.value;
    const next = netlifySiteNameTyped(raw);
    const before = field.selectionStart;
    caret.current = before === null ? null : Math.min(netlifySiteNameTyped(raw.slice(0, before)).length, next.length);
    setName(next);
    rendered((n) => n + 1);
  };
  const typeName = (e: ChangeEvent<HTMLInputElement>) => {
    setCreateProblem('');
    if (composing.current) return setName(e.target.value);
    nameFrom(e.target);
  };
  const [createProblem, setCreateProblem] = useState('');
  const [useProblem, setUseProblem] = useState('');
  const [working, setWorking] = useState<'connect' | 'disconnect' | 'create' | 'use' | null>(null);
  const [note, setNote] = useState('');
  // What testing a token found, said once it worked, until another action.
  const [verified, setVerified] = useState('');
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
    setRechecked('');
    if (what !== 'connect') setVerified('');
    // A sign-out's warning, with its link, stays through choosing or making a site with another account, and through a
    // token Netlify refuses: only a connection made (`accept`) or another disconnect says something newer.
    if (what === 'disconnect') setWarning(null);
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

  /** Read the sites; `retry`: Try again, whose answer says whether Netlify takes a token it refused again. */
  const load = useCallback(
    async (retry = false) => {
      const n = ++reads.current;
      // Asked since a publish found the target gone: the target this read is of, as it was asked.
      const asked = goneAsked.current;
      const askedOf = bindingNow.current;
      setLoading(true);
      const r = await api.project.hostingListSites('netlify', connectionId).catch(() => null);
      if (!mounted.current || n !== reads.current) return;
      setLoading(false);
      if (r?.ok) {
        // Taken again: a publish with it to a team it still reads is no longer held, and nothing of its refusal is left.
        if (retry && connectionId) {
          for (const m of HOSTING_PUBLISH_MODES) {
            const b = bindingsNow.current[m];
            if (b?.connectionId === connectionId && r.accounts.some((a) => a.id === b.accountId)) setRefused(false, m);
          }
          setReplacing(false);
        }
        // Read since a publish found the target gone: this list says whether it was deleted, and a site made here is not
        // kept listed once it is.
        const deleted = asked && askedOf && goneAsked.current === asked ? goneFromList(askedOf, r) : null;
        if (asked && askedOf && deleted !== null) {
          goneAsked.current = null;
          if (deleted) made.current = made.current.filter((m) => m.id !== askedOf.siteId);
          settleGoneNow.current?.(asked, deleted, askedOf.id);
        }
        // A site made here that the list does not have yet keeps the connection it was made with.
        rowsWith.current = new Map(
          [
            ...made.current.map((s): [string, string | undefined] => [
              `${s.accountId} ${s.id}`,
              rowsWith.current.get(`${s.accountId} ${s.id}`)
            ]),
            ...r.sites.map((s): [string, string | undefined] => [`${s.accountId} ${s.id}`, r.connectionId])
          ].filter((e): e is [string, string] => !!e[1])
        );
        setUser(r.user ?? '');
        setTeams(r.accounts);
        const listed = r.sites.filter((s) => s.kind === 'site');
        // Once Netlify lists it, its list is the word on it: one deleted there is not brought back.
        made.current = made.current.filter((m) => !listed.some((s) => s.id === m.id));
        setSites([...made.current, ...listed]);
        setListProblem(null);
        return;
      }
      const problem = r ? { code: r.code, message: r.message } : unexpected('Netlify’s sites could not be read. Check again.');
      if (problem.code === 'auth-rejected' && connectionId) refuseFor(connectionId, true);
      if (problem.code === 'auth-rejected' || problem.code === 'not-connected') {
        setUser('');
        setTeams([]);
        setSites(null);
      }
      if (problem.code === 'not-connected') {
        setSaid(false);
        void refresh();
      }
      setListProblem(problem);
    },
    [refresh, connectionId]
  );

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

  // A publish found the target gone (#3073): the sites are read again, and that read says whether it was deleted.
  const goneReport = gone?.report;
  useEffect(() => {
    goneAsked.current = goneReport ?? null;
    if (goneReport && connected) void loadRef.current();
  }, [goneReport]); // eslint-disable-line react-hooks/exhaustive-deps
  // A publish refused or found its target gone: the account it publishes with is the one shown, with what it can do,
  // once for each stop (another chosen since is the author's).
  const stopped = refusedHost || goneReport ? `${refusedHost ? (binding?.id ?? '') : ''} ${goneReport ?? ''}` : '';
  useEffect(() => {
    if (stopped) who.choose('');
  }, [stopped]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another account shown: a token typed to replace one is not that account's.
  useEffect(() => setReplacing(false), [connectionId]);

  // Where the focus goes once the control that had it is gone, if the author has not moved it elsewhere.
  const root = useRef<HTMLDivElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  const wantFocus = useRef<'token' | 'steps' | 'site' | null>(null);
  useEffect(() => {
    // The website's address, which leads (#2866), unless the site the handover names does; a site already there is in
    // the fold below it.
    const site = () =>
      root.current?.querySelector<HTMLElement>('.host-panel-sites button.btn-primary:not([aria-disabled="true"])') ??
      root.current?.querySelector<HTMLInputElement>('.host-panel-create input') ??
      root.current?.querySelector<HTMLElement>('.host-panel-sites button:not([aria-disabled="true"])') ??
      null;
    // Not before the sites are read: the first of them is where to go, not the new site's name.
    if (wantFocus.current === 'site' && sites === null) return;
    // Where the browser sign-in leads, the token's field is folded away: the sign-in's button stands in for it.
    const connectAt = () =>
      tokenField.current ?? root.current?.querySelector<HTMLElement>('[data-testid="netlify-sign-in"] button') ?? null;
    const el =
      wantFocus.current === 'token'
        ? connectAt()
        : wantFocus.current === 'steps'
          ? (root.current?.querySelector<HTMLElement>('.host-panel-form .host-step-go.btn-primary') ?? connectAt())
          : wantFocus.current === 'site'
            ? site()
            : null;
    if (!el || (el as HTMLInputElement).disabled) return;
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
      setTokenProblem('Paste a Netlify personal access token, then test it.');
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
      setVerified('The token works.');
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
    setWarning(null);
    setNote('');
    setRechecked('');
    setSaid(true);
    setMethodSaid(r.connection.accounts.find((a) => a.id === r.connectionId)?.method ?? null);
    wantFocus.current = 'site';
    // Already connected, with this account shown still (a token replaced), so nothing else reads the sites again.
    if (connected && (!r.connectionId || r.connectionId === connectionId)) void loadRef.current();
    void refresh();
  }

  /** Signed in through the browser: kept by the main process, so shown here as a token Netlify accepted is. */
  const signedIn = (r: Extract<HostingConnectResult, { ok: true }>) => {
    if (!mounted.current) return;
    from.current = document.activeElement;
    accept(r);
    setVerified('Signed in.');
  };

  // What Disconnect's answer is checked against: the question may be open while a publish starts or another account is shown.
  const disconnectNow = useRef({ disabled, connectionId });
  disconnectNow.current = { disabled, connectionId };
  const disconnect = async () => {
    // Asked first (#3080): projects that publish with the account then ask for another.
    if (acting.current || disabled) return;
    if (
      !(await confirmDisconnect('netlify', connectionId, who.account ? accountLabels(who.accounts).get(who.account.id) : undefined, method))
    )
      return;
    if (!mounted.current || disconnectNow.current.disabled || disconnectNow.current.connectionId !== connectionId || !start('disconnect'))
      return;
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
      // still remove the app at Netlify to end its access.
      if (r.ok && r.warning) setWarning({ message: goneName ? `${goneName}: ${r.warning}` : r.warning, revokeUrl: r.revokeUrl });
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
      if (!r.warning)
        setNote(
          method === 'oauth'
            ? `Signed out of ${name ?? 'Netlify'} on this computer.`
            : `Disconnected${name ? ` ${name}` : ''}. The token saved on this computer was forgotten; nothing at Netlify was changed.`
        );
      if (!left.length) wantFocus.current = 'token';
      reread = refresh();
    } catch {
      if (mounted.current) setListProblem(unexpected('Netlify could not be disconnected. Try again.'));
    } finally {
      done();
      void (reread ?? Promise.resolve()).finally(release);
    }
  };

  const teamId = teams.some((t) => t.id === team)
    ? team
    : teams.some((t) => t.id === binding?.accountId)
      ? binding!.accountId
      : wasPublished && teams.some((t) => t.id === wasPublished.accountId)
        ? wasPublished.accountId
        : (teams[0]?.id ?? '');
  // The site chosen for the way the website goes out, and with the connection it was listed with: one chosen the other
  // way, or with a connection since removed, is chosen again for this one.
  // Never one a publish found gone (#3073): it is not where Publish goes.
  const bound =
    !gone &&
    binding?.mode === mode &&
    binding.connectionId === connectionId &&
    sameConnection(binding.connectionId, rowsWith.current.get(`${binding.accountId} ${binding.siteId}`))
      ? binding.siteId
      : '';

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!teamId || loading || readOnly || !start('create')) return;
    setCreateProblem('');
    // Publish waits from the moment the site is asked for until it is chosen: it would go to the site being replaced.
    const release = hold();
    try {
      const r = await api.project.hostingCreateSite('netlify', teamId, address || undefined, undefined, connectionId);
      if (!mounted.current) return;
      if (!r.ok) {
        setCreateProblem(r.message);
        nameField.current?.focus();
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
      // Made to publish to: chosen at once.
      const chosen = await setTarget({
        provider: 'netlify',
        accountId: r.site.accountId,
        kind: 'site',
        siteId: r.site.id,
        siteName: r.site.name,
        mode,
        ...(teams.find((t) => t.id === r.site.accountId)?.name ? { accountName: teams.find((t) => t.id === r.site.accountId)!.name } : {}),
        ...withConnection(r.connectionId)
      });
      if (!mounted.current) return;
      if (!chosen.ok && chosen.code !== 'live-elsewhere')
        setCreateProblem(
          `Netlify made ${r.site.name}, but it could not be chosen. Choose it under Use a site already on Netlify to try again.`
        );
      else if (chosen.ok) setNote(`Netlify made ${r.site.name}, and this website now publishes to it.`);
      wantFocus.current = 'site';
    } catch {
      if (!mounted.current) return;
      setCreateProblem('The site may or may not have been made. Check your Netlify sites before making it again.');
      void loadRef.current();
    } finally {
      release();
      done();
    }
  };

  const choose = async (id: string) => {
    const picked = sites?.find((s) => s.id === id);
    if (!picked || picked.id === bound || readOnly || !start('use')) return;
    setUseProblem('');
    try {
      const r = await setTarget({
        provider: 'netlify',
        accountId: picked.accountId,
        kind: 'site',
        siteId: picked.id,
        siteName: picked.name,
        mode,
        ...(teams.find((t) => t.id === picked.accountId)?.name ? { accountName: teams.find((t) => t.id === picked.accountId)!.name } : {}),
        ...withConnection(rowsWith.current.get(`${picked.accountId} ${picked.id}`))
      });
      if (!mounted.current) return;
      // A site serving what this project did not put there is asked about above the hosts (#2656), not said as a problem.
      if (!r.ok) setUseProblem(r.code === 'live-elsewhere' ? '' : r.message);
      else setNote(`This website now publishes to ${picked.name}.`);
    } catch {
      if (mounted.current) setUseProblem('The site could not be chosen. Try again.');
    } finally {
      done();
    }
  };

  const off = disabled || !!working;
  const teamNames = teams.map((t) => t.name).join(', ');
  // The site the handover names leads its list.
  const lead = (a: HostingSite, b: HostingSite) => Number(b.id === wasPublished?.id) - Number(a.id === wasPublished?.id);

  // With more than one team, the team chosen shows its sites and takes a new one.
  const rows = (sites ?? [])
    .filter((s) => teams.length <= 1 || s.accountId === teamId)
    .sort(lead)
    .map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      ...(s.id === wasPublished?.id ? { note: <span data-testid="netlify-was-published">Published here before</span> } : {})
    }));
  // The site the handover names, shown and not yet chosen: its Use this site leads, not Create site (#3070).
  const handedOver = leadsWithHandedOver(rows, bound);
  const typed = name ?? (rows.some((r) => r.id === wasPublished?.id) ? '' : netlifySiteNameTyped(siteName));
  const address = netlifySiteName(typed);
  // Another account no longer added (#3082): its form closes, with nothing typed kept, and focus goes back to what opened it.
  const stopAdding = () => (setToken(''), setTokenProblem(''), setTokenFirst(false), cancelAdding(who, root.current));
  /** Replacing a refused token called off: its form closes, with nothing typed kept, and focus goes back to Replace token. */
  const stopReplacing = () => {
    setReplacing(false);
    setToken('');
    setTokenProblem('');
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.host-panel-refused .btn-primary')?.focus());
  };
  // Refused, whether a publish or a read of the sites found it: said in the head with what fixes it, the same either way.
  const refusedShown = refused || (connected && !who.adding && listProblem?.code === 'auth-rejected');
  // What a list read said, when it isn't that refusal, which the head and its cause already say.
  const sayList = listProblem && listProblem.code !== 'auth-rejected' ? listProblem : null;
  // Check again, and what it found when it found nothing changed: said, so a check that changed nothing is not silent.
  const [rechecked, setRechecked] = useState('');
  const checking = useRef(false);
  const checkAgain = () => {
    if (off || loading) return;
    setRechecked('');
    checking.current = true;
    wantFocus.current = 'site';
    void load(true);
  };
  useEffect(() => {
    if (!checking.current || loading) return;
    checking.current = false;
    // Said only from what this check found: a check that failed for another reason says its own problem instead.
    if (refusedShown && listProblem?.code === 'auth-rejected')
      setRechecked(`Checked again: Netlify still refuses the saved ${method === 'oauth' ? 'sign-in' : 'token'}.`);
  });
  useEffect(() => setRechecked(''), [connectionId]);
  const accountName = who.account ? (accountLabels(who.accounts).get(who.account.id) ?? who.account.name) : undefined;

  return (
    <div className="host-panel" ref={root} data-testid="publish-netlify">
      <HostHead
        mark={<HeadMark provider="netlify" />}
        title="Netlify"
        statusTestId="netlify-account"
        connected={connected}
        refused={refusedShown}
        status={
          !connected
            ? 'Not connected'
            : refusedShown
              ? refusedStatus('Netlify', method, accountName)
              : who.accounts.length > 1
                ? connectedAs(who)
                : user || teamNames
                  ? `Connected as ${user || teamNames}`
                  : who.account
                    ? connectedAs(who)
                    : 'Connected'
        }
        detail={
          // How it was connected, only where the host offers two ways to (#2866); not once it is refused.
          method &&
          signIn &&
          !refusedShown && (
            <span className="faint" data-testid="netlify-method">
              {connectedHow(method)}
            </span>
          )
        }
      >
        {/* Not while another account is being added: Cancel beside the form is the way out of that. */}
        {connected && !who.adding && (
          <button type="button" className="btn btn-ghost" aria-disabled={off || undefined} onClick={() => void disconnect()}>
            {working === 'disconnect' ? (method === 'oauth' ? 'Signing out…' : 'Disconnecting…') : disconnectLabel(method)}
          </button>
        )}
      </HostHead>
      {warning && <HostProblem>{warning.message}</HostProblem>}
      {warning?.revokeUrl && <HostLink url={warning.revokeUrl}>Open authorized applications in Netlify</HostLink>}

      {/* One account: adding another is setup that waits until after the site (#2866), at the foot. */}
      {connected && (who.accounts.length > 1 || who.adding) && (
        <HostAccounts
          provider="netlify"
          host={who}
          boundId={binding?.connectionId}
          disabled={off}
          signIn={signIn}
          headingId={`${ids}-connect`}
          replacing={replacing}
          add={false}
        />
      )}
      {/* A refused token is replaced by another token for that account; a sign-in is always another connection. */}
      {(!connected || (who.adding && !replacing)) && signIn && (
        <HostSignIn
          provider="netlify"
          notice={connection.browserSignInNotice}
          disabled={off}
          secondary={tokenFirst}
          onSignedIn={signedIn}
          onWaiting={(w) => (setSigningIn(w), w && setTokenFirst(false))}
          onUseToken={() => (setTokenFirst(true), (wantFocus.current = 'steps'))}
          onCancel={who.adding && !replacing ? stopAdding : undefined}
        />
      )}
      {(!connected || replacing || who.adding) && (!signIn || tokenFirst || replacing) && (
        <HostTokenForm
          inputId={`${ids}-token`}
          hintId={`${ids}-token-hint`}
          labelledBy={`${ids}-connect`}
          label="Personal access token"
          intro={
            replacing
              ? replaceIntro('Netlify', 'personal access token', accountName)
              : who.adding
                ? undefined
                : signIn
                  ? 'Or connect with a personal access token instead, in three steps.'
                  : 'Connect your Netlify account in three steps. A token lets SiteOrigin Builder publish there for you.'
          }
          input={
            <input
              ref={tokenField}
              id={`${ids}-token`}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste the token here"
              readOnly={off || signingIn}
              value={token}
              aria-invalid={!!tokenProblem || undefined}
              aria-describedby={[...(tokenProblem ? [`${ids}-token-problem`] : []), `${ids}-token-hint`].join(' ')}
              onChange={(e) => (setToken(e.target.value), tokenProblem && e.target.value.trim() && setTokenProblem(''))}
            />
          }
          testing={working === 'connect'}
          submitDisabled={off || signingIn}
          secondary={signIn && !tokenFirst && !replacing}
          problem={tokenProblem ? <HostProblem id={`${ids}-token-problem`}>{tokenProblem}</HostProblem> : null}
          token={<HostLink url={NETLIFY_TOKEN_URL}>Create a token in Netlify</HostLink>}
          tokenNote="Choose New access token, give it a description and an expiration, then Generate token and copy it."
          // Another account added, or a refused token replaced: two steps, as there is an account already (#3082).
          account={replacing || who.adding ? undefined : <HostSignUp provider="netlify" />}
          onCancel={replacing ? stopReplacing : who.adding ? stopAdding : undefined}
          cancelDisabled={off || signingIn}
          onSubmit={(e) => void connect(e)}
        />
      )}

      {connected && !who.adding && !replacing && (
        <>
          {/* A refusal is said in the head (#3073), its cause once under it, with what fixes it first. */}
          {refusedShown && (
            <HostBlocked
              tone="refused"
              testId="netlify-refused"
              actions={
                // A refused sign-in is signed in again: the same Netlify user keeps this connection (#2633). A browser
                // sign-in is never replaced by a token.
                method === 'oauth' && signIn ? (
                  <HostSignIn
                    provider="netlify"
                    label="Sign in again"
                    notice={connection.browserSignInNotice}
                    disabled={off}
                    onSignedIn={signedIn}
                    onWaiting={setSigningIn}
                    beside={
                      <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                        <RefreshCw size={13} aria-hidden /> Check again
                      </button>
                    }
                  />
                ) : (
                  <span className="host-panel-actions host-panel-refused">
                    {method !== 'oauth' && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        aria-disabled={off || undefined}
                        onClick={() => {
                          if (off) return;
                          setNote('');
                          setRechecked('');
                          setReplacing(true);
                          wantFocus.current = 'steps';
                        }}
                      >
                        Replace token
                      </button>
                    )}
                    <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                      <RefreshCw size={13} aria-hidden /> Check again
                    </button>
                  </span>
                )
              }
            >
              {refusedCause('Netlify', method, signIn)}
            </HostBlocked>
          )}
          {teams.length > 1 && !refusedShown && (
            <div className="field host-panel-account">
              <label htmlFor={`${ids}-team`}>Team</label>
              <select id={`${ids}-team`} className="select" disabled={off} value={teamId} onChange={(e) => setTeam(e.target.value)}>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {/* What a list read said, when it isn't the refusal said above. */}
          {sayList && (
            <div className="host-panel-failure">
              <HostProblem>{sayList.message}</HostProblem>
              <div className="host-panel-actions">
                <button type="button" className="btn" aria-disabled={off || loading || undefined} onClick={checkAgain}>
                  <RefreshCw size={13} aria-hidden /> Check again
                </button>
              </div>
            </div>
          )}
          {teams.length > 0 && !refusedShown && (
            <form
              className="host-panel-create"
              aria-labelledby={`${ids}-new`}
              onSubmit={(e) => void create(e)}
              noValidate
              {...ignoreHeldKey}
            >
              <div className="field">
                <label htmlFor={`${ids}-name`} id={`${ids}-new`}>
                  Your website’s address
                </label>
                <div className="host-panel-row">
                  <span className="host-panel-affix">
                    <input
                      ref={nameField}
                      id={`${ids}-name`}
                      className="input"
                      autoComplete="off"
                      spellCheck={false}
                      readOnly={off || readOnly}
                      value={typed}
                      aria-invalid={!!createProblem || undefined}
                      aria-describedby={[...(createProblem ? [`${ids}-create-problem`] : []), `${ids}-suffix`, `${ids}-name-hint`].join(
                        ' '
                      )}
                      onChange={typeName}
                      onCompositionStart={() => void (composing.current = true)}
                      onCompositionEnd={(e) => {
                        composing.current = false;
                        nameFrom(e.currentTarget);
                      }}
                    />
                    <span className="host-panel-suffix" id={`${ids}-suffix`}>
                      .netlify.app
                    </span>
                  </span>
                  <button
                    type="submit"
                    className={`btn${sites && !bound && !asking && !handedOver ? ' btn-primary' : ''}`}
                    aria-disabled={off || loading || readOnly || undefined}
                  >
                    {working === 'create' ? 'Creating…' : 'Create site'}
                  </button>
                </div>
                {createProblem && <HostProblem id={`${ids}-create-problem`}>{createProblem}</HostProblem>}
                <span className="field-hint" id={`${ids}-name-hint`}>
                  {readOnly ? (
                    'This website is open read-only, so no site can be chosen for it.'
                  ) : address && address !== typed.trim() ? (
                    // Said only where Netlify will make it differ from what was typed.
                    <>
                      Free address from Netlify:{' '}
                      <bdi dir="ltr" data-testid="netlify-new-address">
                        {address}.netlify.app
                      </bdi>
                      . {CREATE_THEN_PUBLISH}
                    </>
                  ) : (
                    `Free address from Netlify. Leave it empty and Netlify chooses one. ${CREATE_THEN_PUBLISH}`
                  )}
                </span>
              </div>
            </form>
          )}
          {sites && !refusedShown && (
            <>
              <HostSiteList
                headId={`${ids}-sites`}
                host={teams.length > 1 ? `Netlify in ${teams.find((t) => t.id === teamId)?.name ?? 'this team'}` : 'Netlify'}
                hostName="Netlify"
                rows={rows}
                boundId={bound}
                open={!!gone?.deleted}
                onUse={(id) => void choose(id)}
                disabled={off || readOnly || !!asking}
                empty={
                  !teams.length
                    ? 'This token reaches no Netlify team. Connect one from an account that belongs to a team.'
                    : teams.length > 1
                      ? 'This team has no sites yet.'
                      : 'This account has no sites yet.'
                }
                onRefresh={checkAgain}
                refreshDisabled={off || loading}
                testId="netlify-sites"
              />
              {useProblem && <HostProblem>{useProblem}</HostProblem>}
              {publishedHere && !wasPublished && (
                <p className="host-panel-text" data-testid="netlify-published-missing">
                  This website was published to {publishedHere.siteName} on Netlify
                  {publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the sites this
                  token reaches. You may need to be invited to the account that holds it.
                </p>
              )}
              {bound && !sites.some((s) => s.id === bound) && (
                <p className="field-hint publish-netlify-missing">
                  Netlify no longer lists {binding!.siteName} for this token. Choose another site.
                </p>
              )}
            </>
          )}
        </>
      )}
      {/* Testing a token is shown on its button: only announced here. That it worked is shown by the head. Above the
          foot, with what it is about. */}
      <HostStatus
        busy={loading ? 'Reading your Netlify sites…' : undefined}
        said={(refusedShown && !replacing ? rechecked : '') || (!refusedShown && !replacing ? note : undefined)}
        quiet={
          working === 'connect'
            ? 'Testing the token with Netlify…'
            : working === 'create'
              ? 'Creating the site…'
              : verified && connected && !refusedShown && !listProblem
                ? `${verified} Connected${user ? ` as ${user}` : ''}.`
                : undefined
        }
      />
      {connected && !replacing && !refusedShown && !asking && !who.adding && (
        <HostAccounts provider="netlify" host={who} boundId={binding?.connectionId} disabled={off} signIn={signIn} picker={false} />
      )}
    </div>
  );
}
