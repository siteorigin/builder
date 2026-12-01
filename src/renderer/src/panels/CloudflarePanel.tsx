/**
 * Cloudflare's controls in the Publish dialog's Publish to web tab (#2499): connecting an API token, choosing the
 * account and the target the website goes to (or making one), and disconnecting. A static site goes to a Pages
 * project, a full site to a Worker (#2530): the controls list, make and choose the kind the way the website goes out
 * takes, and the project keeps the target of each way apart. Publishing, its stages and its receipt are the tab's own
 * (PublishPanel.tsx), the same for every host.
 *
 * Where the main process has Cloudflare's browser sign-in switched on, signing in through the browser is the main way
 * to connect, with the token beside it (#2636).
 *
 * The token goes to the main process once, to connect, and is never kept here: the field is emptied as it is sent.
 * Every answer is checked against the read it answers, the project the dialog is on and the connection it was asked
 * with: one that comes back after a later read, another project or a disconnect changes nothing.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, ExternalLink, RefreshCw } from 'lucide-react';
import { CLOUDFLARE_TOKEN_TEMPLATE_URL, HOSTING_PUBLISH_MODES, PAGES_NAME_RE, pagesProjectName, sameConnection, withConnection, WORKER_NAME_RE, workerName, accountLabels, type HostingAccount, type HostingBinding, type HostingConnectionMethod, type HostingConnectResult, type HostingPublishMode, type HostingSite } from '@shared/hosting';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { api, getState, useStore } from '../store';
import { Spinner } from '../components/ui';
import { HostMark } from '../components/HostMark';
import { HostSignUp } from '../components/HostPlan';
import { connectedAs, HostAccounts, useHostAccount } from '../components/HostAccounts';
import { connectionMethodText, disconnectLabel, HostSignIn, useSignOutWarning } from '../components/HostSignIn';
import type { HostPanelProps } from './PublishPanel';

/** Where the author's Cloudflare API tokens are listed and edited. */
export const CLOUDFLARE_TOKEN_URL = 'https://dash.cloudflare.com/profile/api-tokens';
/** The permission a token needs to publish a static website to a Pages project. */
export const CLOUDFLARE_PAGES_PERMISSION = 'Account › Cloudflare Pages › Edit';
/** What a token also needs for the app to find a custom domain's zone and add its DNS record there (#2646). */
export const CLOUDFLARE_DOMAIN_PERMISSIONS = ['Zone › Zone › Read', 'Zone › DNS › Edit'] as const;
/** The permission a token needs to publish a full site to a Worker. */
export const CLOUDFLARE_WORKERS_PERMISSION = 'Account › Workers Scripts › Edit';

type Busy = 'connect' | 'list' | 'create' | 'choose' | 'disconnect';

/** Cloudflare's target for each way of publishing, and how the controls name it, make its name and say where it is served. */
interface Kind {
  kind: 'pages' | 'worker';
  product: string;
  one: string;
  many: string;
  permission: string;
  nameOf(name: string): string;
  nameOk: RegExp;
  where(slug: string): string;
  make: string;
}

export const CLOUDFLARE_KINDS: Record<HostingPublishMode, Kind> = {
  static: {
    kind: 'pages',
    product: 'Cloudflare Pages',
    one: 'Pages project',
    many: 'Pages projects',
    permission: CLOUDFLARE_PAGES_PERMISSION,
    nameOf: pagesProjectName,
    nameOk: PAGES_NAME_RE,
    where: (slug) => `https://${slug}.pages.dev`,
    make: 'Make project'
  },
  full: {
    kind: 'worker',
    product: 'Cloudflare Workers',
    one: 'Worker',
    many: 'Workers',
    permission: CLOUDFLARE_WORKERS_PERMISSION,
    nameOf: workerName,
    nameOk: WORKER_NAME_RE,
    where: (slug) => `https://${slug}.<your-subdomain>.workers.dev`,
    make: 'Make Worker'
  }
};

/** Whether `accounts` say the token may not use `b`'s kind of target in its account: one they leave out it may use nothing in. */
const deniedFor = (accounts: readonly HostingAccount[] | null, b: HostingBinding | null): boolean => {
  const at = b && b.provider === 'cloudflare' && accounts ? accounts.find((a) => a.id === b.accountId) : undefined;
  return !!b && b.provider === 'cloudflare' && !!accounts && (!at || !!at.denied?.includes(b.kind));
};

/** A site's key among those listed: a Pages project and a Worker may share a name. */
const rowKey = (s: HostingSite): string => `${s.accountId} ${s.kind} ${s.id}`;

const busyText = (busy: Busy, k: Kind, method: HostingConnectionMethod | null): string =>
  ({
    connect: 'Checking the token with Cloudflare…',
    list: `Reading the ${k.many}…`,
    create: `Making the ${k.one}…`,
    choose: `Choosing the ${k.one}…`,
    disconnect: method === 'oauth' ? 'Signing out…' : 'Disconnecting…'
  })[busy];

const said = (r: unknown, fallback: string): string => {
  const message = (r as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
};

export function CloudflarePanel({ connection, binding, bindings, mode, disabled, refresh, setTarget, hold, refused: refusedHost, setRefused, setWorking }: HostPanelProps) {
  const k = CLOUDFLARE_KINDS[mode];
  const id = useId();
  const tokenRef = useRef<HTMLInputElement>(null);
  const [accounts, setAccounts] = useState<HostingAccount[] | null>(null);
  // The connection the accounts shown were read with: another's say nothing of the account shown now (#2653).
  const [listedWith, setListedWith] = useState<string | undefined>(undefined);
  const [sites, setSites] = useState<HostingSite[] | null>(null);
  const [accountId, setAccountId] = useState<string>('');
  const [busy, setBusy] = useState<Busy | null>(null);
  const [problem, setProblem] = useState('');
  // Cloudflare refused what the token may do (a permission it lacks): the token's page is offered with the problem.
  const [refusedHere, setRefusedHere] = useState(false);
  const fail = (r: unknown, fallback: string) => {
    setProblem(said(r, fallback));
    setRefusedHere((r as { code?: unknown } | null)?.code === 'auth-rejected');
  };
  const [name, setName] = useState('');
  // The target just made, and its kind, said until another action (and only while that kind is shown): it is chosen like any other.
  const [madeAs, setMade] = useState<{ name: string; kind: Kind['kind'] } | null>(null);
  const made = madeAs?.kind === k.kind ? madeAs.name : '';
  // Each list read's number: an answer to one asked before a later read, a disconnect or the panel going is dropped.
  const lists = useRef(0);
  /** The connection each site shown was listed or made with, by account, kind and site: the one it publishes with once chosen. */
  const rowsWith = useRef(new Map<string, string>());
  // Each action's number (connect, choose, make, disconnect): only the latest one's answer is said here.
  const acts = useRef(0);
  // A token Cloudflare accepted, before the dialog has read the connection again: connected from here on, so no
  // second token can be sent meanwhile and its projects are read with the token the main process now keeps.
  const [accepted, setAccepted] = useState(false);
  // The connected account the targets are listed, made and chosen with (#2653).
  const who = useHostAccount(connection, binding);
  const connectionId = who.account?.id;
  const connectionNow = useRef(connectionId);
  connectionNow.current = connectionId;
  const connected = !!connectionId || accepted;
  // How the account shown was connected: as the dialog read it, or as connecting said it until the dialog reads it.
  const [methodSaid, setMethodSaid] = useState<HostingConnectionMethod | null>(null);
  useEffect(() => setMethodSaid(null), [connection]);
  const method = connected ? (who.account?.method ?? methodSaid) : null;
  // A sign-in through the browser waiting for it (#2636), and whether it could not be had, making the token the way in.
  const [signingIn, setSigningIn] = useState(false);
  const [tokenFirst, setTokenFirst] = useState(false);
  const signIn = !!connection.browserSignIn;
  // Signed out here, but Cloudflare could not be told to revoke the sign-in: said until the next connection change,
  // whichever way of publishing or host is shown meanwhile.
  const [warning, setWarning] = useSignOutWarning('cloudflare');
  // Publish waits while the browser is open: a publish to Cloudflare under way when the browser comes back would make
  // the main process refuse to keep the sign-in.
  const holdRef = useRef(hold);
  holdRef.current = hold;
  useEffect(() => (signingIn ? holdRef.current() : undefined), [signingIn]);
  // The token field, once the sign-in that held it has ended: focused when it can take the focus.
  const focusToken = useRef(false);
  useEffect(() => {
    const field = tokenRef.current;
    if (!focusToken.current || !field || field.matches(':disabled')) return;
    focusToken.current = false;
    field.focus();
  });
  const refusedRef = useRef(setRefused);
  refusedRef.current = setRefused;
  const setRefusedNow = useCallback((is: boolean, m?: HostingPublishMode) => refusedRef.current(is, m), []);
  // The target of the way the website goes out, as a list read is answered.
  // Each way of publishing's target at Cloudflare, as a list read is answered.
  const boundNow = useRef(bindings);
  boundNow.current = bindings;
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
  // The other way of publishing chosen (the dialog holds it while a target is chosen or made here; an undo elsewhere may
  // not): the name typed and what was said were of the other kind, and the account shown is the new target's own.
  const firstMode = useRef(true);
  useEffect(() => {
    if (firstMode.current) return void (firstMode.current = false);
    setName('');
    setProblem('');
    setRefusedHere(false);
    setAccountId('');
    // Made in the account shown before, which may no longer be.
    setMade(null);
  }, [mode]);

  // A target being chosen or made: the dialog holds the way of publishing and the host shown until it lands, so it is
  // the target of the way it was asked for and its answer is not lost.
  const tell = useRef(setWorking);
  tell.current = setWorking;
  // A sign-in waiting for the browser, or a sign-out, keeps Cloudflare shown, so its card is there for the answer.
  const working = busy === 'choose' || busy === 'create' || busy === 'disconnect' || signingIn;
  useEffect(() => {
    tell.current(working);
    return () => tell.current(false);
  }, [working]);

  // Once the dialog says connected, it alone says so: a disconnect elsewhere then shows here.
  useEffect(() => {
    if (connection.connected) setAccepted(false);
  }, [connection.connected]);

  // Whether the last read of the projects came to nothing, so the account it is for is read again once known.
  const listFailed = useRef(false);
  /** Read the account's Pages projects and Workers, in place of any read still on its way. */
  const list = useCallback(async () => {
    const n = ++lists.current;
    // A token being connected stays the panel's business until it is answered.
    setBusy((b) => (b === null || b === 'list' ? 'list' : b));
    setProblem('');
    setRefusedHere(false);
    try {
      const r = await api.project.hostingListSites('cloudflare', connectionNow.current);
      if (n !== lists.current) return;
      // Forgotten meanwhile (by another window, say): the panel no longer counts the token it accepted.
      if (!r.ok && r.code === 'not-connected') setAccepted(false);
      listFailed.current = !r.ok;
      if (!r.ok) {
        setProblem(said(r, 'Cloudflare’s sites could not be read.'));
        setRefusedHere(r.code === 'auth-rejected');
        return;
      }
      rowsWith.current = new Map(r.sites.map((s) => [rowKey(s), r.connectionId]));
      setAccounts(r.accounts);
      setListedWith(r.connectionId);
      // Read with the token again (after its permissions were changed at Cloudflare, say): a publish of either way may
      // try it again, unless Cloudflare still says the token may not use that way's target's kind in its account (the
      // effect below then holds it).
      // Only for targets that publish with the account listed (#2653): another account's say nothing of them.
      for (const m of HOSTING_PUBLISH_MODES) if (boundNow.current[m]?.connectionId === r.connectionId && !deniedFor(r.accounts, boundNow.current[m])) setRefusedNow(false, m);
      // Both kinds are kept: the way the website goes out picks which are shown.
      setSites(r.sites.filter((s) => s.kind === 'pages' || s.kind === 'worker'));
    } catch {
      if (n === lists.current) {
        listFailed.current = true;
        setProblem('Cloudflare’s sites could not be read.');
      }
    } finally {
      if (n === lists.current) setBusy((b) => (b === 'list' ? null : b));
    }
  }, []);

  // Connected: its projects are read, and again for each other account chosen. Not connected (or disconnected
  // elsewhere): nothing of the last token's is kept, nor another account's once one is chosen (#2653).
  const readFor = useRef<{ connected: boolean; id: string | undefined }>({ connected: false, id: undefined });
  useEffect(() => {
    const was = readFor.current;
    readFor.current = { connected, id: connectionId };
    // A token just accepted, now read back as the account it connected, is the same account: read again only when the
    // read made before it was known could not be answered (with several accounts connected, none is guessed).
    const switched = was.id !== undefined && was.id !== connectionId;
    const unread = was.id === undefined && connectionId !== undefined && listFailed.current;
    if (!connected || switched) {
      lists.current++;
      setAccounts(null);
      setSites(null);
      setAccountId('');
      setBusy((b) => (b === 'list' ? null : b));
    }
    if (connected && (!was.connected || switched || unread)) void list();
  }, [connected, connectionId, list]);

  // Where the handover note says the project was published (#2655): shown first, or said to be missing.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'cloudflare' && published.kind === k.kind ? published : null;
  const wasPublished = publishedHere && sites && accounts ? publishedSiteIn(publishedHere, 'cloudflare', sites, new Map(accounts.map((a) => [a.id, a.name]))) : null;
  // The account shown: the one chosen here, else the target's, else the one that holds the published site, else the first.
  const reachable = (a: string) => !!accounts?.some((x) => x.id === a);
  const account = reachable(accountId) ? accountId : binding && reachable(binding.accountId) ? binding.accountId : wasPublished ? wasPublished.accountId : (accounts?.[0]?.id ?? '');
  const shownSites = (sites ?? []).filter((s) => s.accountId === account && s.kind === k.kind).sort((a, b) => Number(b === wasPublished) - Number(a === wasPublished));
  // The target only with the connection it was listed with: one chosen with a connection since removed is chosen again.
  const bound = (s: HostingSite) => !!binding && binding.kind === k.kind && binding.mode === mode && binding.accountId === s.accountId && binding.siteId === s.id && sameConnection(binding.connectionId, rowsWith.current.get(rowKey(s)));
  // The token may not use this kind in the account shown: what to add to it is said in place of its list.
  const denied = !!accounts?.find((a) => a.id === account)?.denied?.includes(k.kind);
  // Nor in an account a target of either way is bound in: a publish of that way waits, rather than build for a refusal
  // Cloudflare already gave, whichever way and host are shown by then.
  // Only a target that publishes with the account shown (#2653): another account's token says nothing of it.
  const withShown = (b: HostingBinding | null) => (b && connectionId && b.connectionId === connectionId && listedWith === connectionId ? b : null);
  const staticDenied = deniedFor(accounts, withShown(bindings.static));
  const fullDenied = deniedFor(accounts, withShown(bindings.full));
  const refused = refusedHost && !!binding && !!connectionId && binding.connectionId === connectionId;
  useEffect(() => {
    if (staticDenied) setRefusedNow(true, 'static');
    if (fullDenied) setRefusedNow(true, 'full');
  }, [staticDenied, fullDenied, setRefusedNow]);
  const slug = k.nameOf(name);
  const anyBusy = disabled || !!busy;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    const field = tokenRef.current;
    // A sign-in waiting for the browser is called off with Cancel first: the two never race to be kept.
    if (anyBusy || signingIn || !field) return;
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
    setWarning('');
    setRefusedHere(false);
    let read = false;
    try {
      const r = await api.project.hostingConnect('cloudflare', token);
      if (r.ok) kept(r);
      if (n !== acts.current) return;
      if (!r.ok) fail(r, 'Cloudflare could not be connected.');
      else read = accept(r);
    } catch {
      if (n === acts.current) setProblem('Cloudflare could not be connected.');
    } finally {
      if (n === acts.current) setBusy((b) => (b === 'connect' ? null : b));
    }
    if (read) void list();
  };

  /**
   * A connection the main process kept, from a token or a sign-in: the dialog reads the connection again whatever became
   * of this panel meanwhile, and a token connected again in place of one a publish found refused lets the site be
   * published to again.
   */
  const kept = (r: Extract<HostingConnectResult, { ok: true }>) => {
    // Only the account the target publishes with: another account's token clears no refusal of it.
    if (!r.connectionId) setRefused(false);
    else for (const m of HOSTING_PUBLISH_MODES) if (bindings[m]?.connectionId === r.connectionId) setRefused(false, m);
    refresh();
  };

  /** That connection shown here, the one the panel works with now: whether its projects are for the caller to read. */
  const accept = (r: Extract<HostingConnectResult, { ok: true }>): boolean => {
    // Another account's connection: shown once the dialog reads it, beside those connected before.
    const another = !!connectionNow.current && r.connectionId !== connectionNow.current;
    if (r.connectionId) who.choose(r.connectionId);
    who.setAdding(false);
    if (!another) {
      setAccounts(r.accounts);
      setListedWith(r.connectionId);
    }
    setAccepted(true);
    setMethodSaid(r.connection.accounts.find((a) => a.id === r.connectionId)?.method ?? null);
    setTokenFirst(false);
    // Already counted as connected (by a token connected meanwhile): its projects are read again with this one, in
    // place of any read made with the other.
    return connectedNow.current && !another;
  };

  /** Signed in through the browser: kept by the main process, so shown here as a token Cloudflare accepted is. */
  const signedIn = (r: Extract<HostingConnectResult, { ok: true }>) => {
    // Whatever was asked here meanwhile, the connection is the one now kept.
    acts.current++;
    setProblem('');
    setWarning('');
    setRefusedHere(false);
    kept(r);
    if (accept(r)) void list();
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
    setWarning('');
    setRefusedHere(false);
    // Publish waits until the dialog shows the connections as they are now: the target's account may be the one gone.
    const release = hold();
    let reread: Promise<void> | null = null;
    try {
      const gone = connectionNow.current;
      const goneName = who.account ? accountLabels(who.accounts).get(who.account.id) : undefined;
      const r = await api.project.hostingDisconnect('cloudflare', gone);
      if (r.ok) reread = refresh();
      // Said whatever became of this panel meanwhile, naming the account, as another may be shown next: the author must
      // still revoke the app's access to it at Cloudflare.
      if (r.ok && r.warning) setWarning(goneName ? `${goneName}: ${r.warning}` : r.warning);
      // Only that account: another still connected is shown next.
      if (r.ok && gone) who.forget(gone);
      if (r.ok) who.choose('');
      if (n !== acts.current) return;
      if (!r.ok) setProblem(said(r, 'Cloudflare could not be disconnected.'));
      else {
        setAccepted(false);
        setMade(null);
        setAccounts(null);
        setSites(null);
        setAccountId('');
      }
    } catch {
      if (n === acts.current) setProblem('Cloudflare could not be disconnected.');
    } finally {
      if (n === acts.current) setBusy(null);
      void (reread ?? Promise.resolve()).finally(release);
    }
  };

  /** Make `site` the target of the project the dialog is on. */
  const chooseSite = async (site: HostingSite) => {
    if (anyBusy || bound(site)) return;
    const at = workspace();
    const n = ++acts.current;
    setBusy('choose');
    setProblem('');
    setRefusedHere(false);
    setMade(null);
    try {
      // Chosen for the way the website goes out, which Cloudflare keeps in this kind: the other way's target stays.
      const r = await setTarget({ provider: 'cloudflare', accountId: site.accountId, kind: k.kind, siteId: site.id, siteName: site.name, mode, ...(accounts?.find((a) => a.id === site.accountId)?.name ? { accountName: accounts.find((a) => a.id === site.accountId)!.name } : {}), ...withConnection(rowsWith.current.get(rowKey(site))) });
      // A target serving what this project did not put there is asked about above the hosts (#2656), not said as a problem.
      if (n === acts.current && workspace() === at && !r.ok && r.code !== 'live-elsewhere') fail(r, `The ${k.one} could not be chosen.`);
    } catch {
      if (n === acts.current) setProblem(`The ${k.one} could not be chosen.`);
    } finally {
      if (n === acts.current) setBusy(null);
    }
  };

  /** Make a Pages project or a Worker, the kind the way the website goes out takes, in the account shown: listed, to be chosen. */
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (anyBusy || !account) return;
    if (!slug || !k.nameOk.test(slug)) {
      setProblem(`Give the ${k.one} a name with letters or numbers in it.`);
      setRefusedHere(false);
      return;
    }
    const n = ++acts.current;
    setBusy('create');
    setProblem('');
    setRefusedHere(false);
    setMade(null);
    // The kind asked for, whatever the way of publishing is by the time Cloudflare answers.
    const asked = k;
    try {
      const r = await api.project.hostingCreateSite('cloudflare', account, slug, asked.kind, connectionNow.current);
      // Chosen later with the connection it was made with.
      if (r.ok) rowsWith.current.set(rowKey(r.site), r.connectionId);
      // Made at Cloudflare: listed while the panel is here, even when a later action means nothing else is said of it.
      // A Pages project and a Worker may share a name: only the one of the same kind is replaced.
      if (r.ok && connectedNow.current) setSites((all) => (all ? [...all.filter((s) => !(s.accountId === r.site.accountId && s.kind === r.site.kind && s.id === r.site.id)), r.site] : all));
      if (n !== acts.current) return;
      if (!r.ok) {
        fail(r, `The ${asked.one} could not be made.`);
        return;
      }
      setName('');
      setMade({ name: r.site.name, kind: asked.kind });
    } catch {
      if (n === acts.current) setProblem(`The ${asked.one} could not be made.`);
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
          <strong>{k.product}</strong>
          <span className="faint" data-testid="cloudflare-connection">
            {!connected ? 'Not connected.' : who.accounts.length > 1 ? `${connectedAs(who)}.` : accountName ? (accounts && accounts.length > 1 ? `Connected · ${accounts.length} accounts` : `Connected to ${accountName}`) : 'Connected.'}
          </span>
          {method && (
            <span className="faint" data-testid="cloudflare-method">
              {connectionMethodText(method)}
            </span>
          )}
        </span>
        {connected && (
          <button type="button" className="btn btn-sm btn-ghost" aria-disabled={!canDisconnect || undefined} onClick={() => void disconnect()}>
            {disconnectLabel(method)}
          </button>
        )}
      </div>

      {connected && <HostAccounts provider="cloudflare" host={who} boundId={binding?.connectionId} disabled={anyBusy} signIn={signIn} />}
      {(!connected || who.adding) && signIn && <HostSignIn provider="cloudflare" disabled={anyBusy} secondary={tokenFirst} onSignedIn={signedIn} onWaiting={setSigningIn} onUseToken={() => (setTokenFirst(true), (focusToken.current = true))} />}
      {!connected || who.adding ? (
        <form className="host-panel-form" onSubmit={(e) => void connect(e)} noValidate aria-labelledby={`${id}-connect`}>
          <p className="host-panel-text" id={`${id}-connect`}>
            {signIn ? 'Or connect' : 'Connect'} a Cloudflare API token to publish this website {mode === 'full' ? 'as a full site to a Cloudflare Worker' : 'to a Cloudflare Pages project'}. Make a token with the <strong>{k.permission}</strong> permission for the account to publish to.{mode === 'static' && (
              <>
                {' '}
                For custom domains whose DNS is on Cloudflare, also give it <strong>{CLOUDFLARE_DOMAIN_PERMISSIONS[0]}</strong> and <strong>{CLOUDFLARE_DOMAIN_PERMISSIONS[1]}</strong> for their zones.
              </>
            )}
          </p>
          <fieldset disabled={!!busy || signingIn} className="host-panel-fields">
            <div className="field">
              <label htmlFor={`${id}-token`}>API token</label>
              <input ref={tokenRef} id={`${id}-token`} className="input" type="password" autoComplete="off" spellCheck={false} aria-describedby={`${id}-token-hint`} />
              <span className="field-hint" id={`${id}-token-hint`}>
                The token is kept on this computer, outside the project, and is never shown again.
              </span>
            </div>
            <div className="host-panel-actions">
              <button type="submit" className={signIn && !tokenFirst ? 'btn btn-sm' : 'btn btn-sm btn-primary'} aria-disabled={anyBusy || undefined}>
                Connect
              </button>
              {/* A new token, with every permission publishing needs filled in (#2632). */}
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api.app.openExternal(CLOUDFLARE_TOKEN_TEMPLATE_URL)}>
                <ExternalLink size={13} aria-hidden /> Create an API token
              </button>
              <HostSignUp provider="cloudflare" />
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
                  setMade(null);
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
            <h4 id={`${id}-projects`}>
              {k.many}
              {accountName && accounts && accounts.length > 1 ? ` in ${accountName}` : ''}
            </h4>
            <button type="button" className="btn btn-sm btn-ghost" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && void list()}>
              <RefreshCw size={13} aria-hidden /> Refresh
            </button>
          </div>
          {publishedHere && sites && !wasPublished && (
            <p className="host-panel-text faint" data-testid="cloudflare-published-missing">
              This project was published to {publishedHere.siteName} on Cloudflare{publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the projects this token reaches. You may need to be invited to the account that holds it.
            </p>
          )}
          {sites === null ? (
            busy === 'list' && <p className="host-panel-text faint">Reading the {k.many}…</p>
          ) : denied ? (
            <div className="host-panel-text" role="note" data-testid="cloudflare-permission">
              <p>
                This API token can’t use {k.many}{accountName ? ` in ${accountName}` : ''}. Edit the token in Cloudflare to add the <strong>{k.permission}</strong> permission for this account, then select Refresh.
              </p>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api.app.openExternal(CLOUDFLARE_TOKEN_URL)}>
                <ExternalLink size={13} aria-hidden /> Open API tokens in Cloudflare
              </button>
            </div>
          ) : shownSites.length === 0 ? (
            <p className="host-panel-text faint" data-testid="cloudflare-no-projects">
              This account has no {k.many} yet. Make one below.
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
          {account && !denied && (
            <form className="host-panel-create" onSubmit={(e) => void create(e)} noValidate>
              <div className="field">
                <label htmlFor={`${id}-name`}>New {k.one}</label>
                <input id={`${id}-name`} className="input" autoComplete="off" spellCheck={false} maxLength={100} value={name} disabled={!!busy} aria-describedby={`${id}-name-hint`} onChange={(e) => setName(e.target.value)} />
                <span className="field-hint" id={`${id}-name-hint`} data-testid="cloudflare-slug">
                  {name.trim() ? (
                    slug ? (
                      mode === 'full' ? (
                        <>
                          It will be made as <code>{slug}</code>, served at <bdi dir="ltr">{k.where(slug)}</bdi> once it is first published.
                        </>
                      ) : (
                        <>
                          It will be made as <code>{slug}</code>, at <bdi dir="ltr">{k.where(slug)}</bdi> unless Cloudflare gives it another address.
                        </>
                      )
                    ) : (
                      'Use letters or numbers in the name.'
                    )
                  ) : (
                    'Lowercase letters, numbers and hyphens.'
                  )}
                </span>
              </div>
              <div className="host-panel-actions">
                <button type="submit" className="btn btn-sm" aria-disabled={anyBusy || !slug || undefined}>
                  {k.make}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {warning && (
        <p className="host-panel-problem" role="alert" data-testid="cloudflare-sign-out-warning">
          <CircleAlert size={12} aria-hidden /> {warning}
        </p>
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
      {connected && ((problem && refusedHere) || (refused && !problem && !denied)) && (
        <div className="host-panel-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api.app.openExternal(CLOUDFLARE_TOKEN_URL)}>
            <ExternalLink size={13} aria-hidden /> Open API tokens in Cloudflare
          </button>
        </div>
      )}
      <span className="host-panel-status" role="status">
        {busy && (
          <>
            <Spinner decorative /> {busyText(busy, k, method)}
          </>
        )}
      </span>
    </div>
  );
}
