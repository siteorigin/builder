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
import { RefreshCw } from 'lucide-react';
import {
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  HOSTING_PUBLISH_MODES,
  PAGES_NAME_RE,
  pagesProjectName,
  sameConnection,
  withConnection,
  WORKER_NAME_RE,
  workerName,
  accountLabels,
  type HostingAccount,
  type HostingBinding,
  type HostingConnectionMethod,
  type HostingConnectResult,
  namesInWords,
  type HostingPermissionNeed,
  type HostingPublishMode,
  type HostingSignInFeature,
  type HostingSite
} from '@shared/hosting';
import { typedCloudflareSite } from '@shared/hosting-address';
import { handoverPublication, publishedSiteIn } from '@shared/handover-note';
import { api, getState, useStore } from '../store';
import { goneFromList } from '../lib/hosting-run';
import { HostSignUp } from '../components/HostPlan';
import { ignoreHeldKey } from '../components/ui';
import { cancelAdding, confirmDisconnect, disconnectNames, HostAccounts, useHostAccount } from '../components/HostAccounts';
import { disconnectLabel, HostAllowMore, HostSignIn, useSignOutWarning } from '../components/HostSignIn';
import { Disclosure } from '../components/Disclosure';
import {
  connectedHow,
  focusTokenSteps,
  HeadMark,
  HostBlocked,
  HostHead,
  HostLink,
  HostProblem,
  HostStatus,
  HostTokenForm,
  refusedCause,
  refusedStatus,
  replaceIntro
} from './HostPanelParts';
import { CREATE_THEN_PUBLISH, HostSiteList, leadsWithHandedOver } from './HostPanelParts';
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
  /** What the controls call one, and several: in the author's words (a static site's is their website). */
  one: string;
  many: string;
  permission: string;
  /** What a browser sign-in is asked to allow for it (#2637), and that permission as Cloudflare's consent page names it. */
  feature: HostingSignInFeature;
  scope: string;
  nameOf(name: string): string;
  nameOk: RegExp;
  /** `subdomain`: the account's workers.dev subdomain, where it has one. */
  where(slug: string, subdomain?: string): string;
  make: string;
}

export const CLOUDFLARE_KINDS: Record<HostingPublishMode, Kind> = {
  static: {
    kind: 'pages',
    product: 'Cloudflare Pages',
    one: 'site',
    many: 'sites',
    permission: CLOUDFLARE_PAGES_PERMISSION,
    feature: 'pages',
    scope: 'Pages Write',
    nameOf: pagesProjectName,
    nameOk: PAGES_NAME_RE,
    where: (slug) => `https://${slug}.pages.dev`,
    make: 'Make site'
  },
  full: {
    kind: 'worker',
    product: 'Cloudflare Workers',
    one: 'Worker',
    many: 'Workers',
    permission: CLOUDFLARE_WORKERS_PERMISSION,
    feature: 'workers',
    scope: 'Workers Scripts Write',
    nameOf: workerName,
    nameOk: WORKER_NAME_RE,
    where: (slug, subdomain) => `https://${slug}.${subdomain ?? '<your-subdomain>'}.workers.dev`,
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
    connect: 'Testing the token with Cloudflare…',
    list: `Reading the ${k.many}…`,
    create: `Making the ${k.one}…`,
    choose: `Choosing the ${k.one}…`,
    disconnect: method === 'oauth' ? 'Signing out…' : 'Disconnecting…'
  })[busy];

const said = (r: unknown, fallback: string): string => {
  const message = (r as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
};

export function CloudflarePanel({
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
  setWorking,
  asking,
  gone: goneTarget,
  settleGone
}: HostPanelProps) {
  // A project open read-only takes no target, so none is made for it either; the connection is the user's own.
  const readOnly = useStore((st) => !!st.snapshot?.readOnly);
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
  // Cloudflare's API Tokens opened from a missing permission: Check again is what is left to do.
  const [editOpened, setEditOpened] = useState(false);
  // The problem making a site came to, said under its name rather than at the foot, while it is the problem shown.
  const [createSaid, setCreateSaid] = useState<string | null>(null);
  // What testing a token found, said once it worked, until another action.
  const [verified, setVerified] = useState('');
  // Cloudflare refused what the token may do (a permission it lacks): the token's page is offered with the problem.
  const [refusedHere, setRefusedHere] = useState(false);
  // The saved token a read of the sites found refused: held until a read takes it, or another token is shown, so a
  // replacement being tested or called off still shows it refused.
  const [listRefused, setListRefused] = useState(false);
  // What a browser sign-in lacks for what was just asked (#2637): allowed from beside the problem, on the same connection.
  const [needed, setNeeded] = useState<{ need: HostingPermissionNeed; said: string } | null>(null);
  // What the sign-in listed lacks for each kind it may not use (#2637): none for a kind its account's role refuses.
  const [listedNeeds, setListedNeeds] = useState<HostingPermissionNeed[]>([]);
  // A new token for the account Cloudflare refused for a publish, in place of the saved one (#3073).
  const [replacing, setReplacing] = useState(false);
  /** What the last token tried for another account said, until it is added or called off (#3082). */
  const addSaid = useRef<string | null>(null);
  const fail = (r: unknown, fallback: string) => {
    setProblem(said(r, fallback));
    const code = (r as { code?: unknown } | null)?.code;
    setRefusedHere(code === 'auth-rejected');
    const need = code === 'permission-required' ? (r as { permission?: HostingPermissionNeed }).permission : undefined;
    // Kept with the words it came with: shown only while they are, so another problem never carries it.
    setNeeded(need ? { need, said: said(r, fallback) } : null);
  };
  // The new target's name: the site's own until one is typed.
  const [name, setName] = useState<string | null>(null);
  const siteName = useStore((st) => st.snapshot?.state.site.name ?? '');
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
  // The Cloudflare accounts each saved token reaches, by the token's connection, or that it could not be read (#3080):
  // the one picker lists every account they reach, each once.
  const [reach, setReach] = useState<Record<string, HostingAccount[] | 'failed'>>({});
  const reachNow = useRef(reach);
  reachNow.current = reach;
  // The token chosen for an account several reach, in place of the one picked for it (the project's, else the newest).
  const [tokenFor, setTokenFor] = useState<Record<string, string>>({});
  // Each token's latest read of what it reaches: an answer to an older one (before a later read, or before the token was
  // connected again in its own place) is dropped, whichever way it was asked.
  const reachReads = useRef(new Map<string, number>());
  const readReach = (cid: string): (() => boolean) => {
    const n = (reachReads.current.get(cid) ?? 0) + 1;
    reachReads.current.set(cid, n);
    return () => reachReads.current.get(cid) === n;
  };
  const connected = !!connectionId || accepted;
  // How the account shown was connected: as the dialog read it, or as connecting said it until the dialog reads it.
  const [methodSaid, setMethodSaid] = useState<HostingConnectionMethod | null>(null);
  useEffect(() => setMethodSaid(null), [connection]);
  const method = connected ? (who.account?.method ?? methodSaid) : null;
  // A sign-in through the browser waiting for it (#2636), and whether it could not be had, making the token the way in.
  const [signingIn, setSigningIn] = useState(false);
  const [tokenFirst, setTokenFirst] = useState(false);
  const signIn = !!connection.browserSignIn;
  // What a sign-out left at Cloudflare (the app maybe still listed, or the revocation unconfirmed): said until
  // Cloudflare is next connected or a later sign-out says its own, whichever way of publishing or host is shown meanwhile.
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
    // Into the steps just opened: the one to do next, making the token.
    focusTokenSteps(root.current, field);
  });
  const refusedRef = useRef(setRefused);
  refusedRef.current = setRefused;
  const setRefusedNow = useCallback((is: boolean, m?: HostingPublishMode) => refusedRef.current(is, m), []);
  // The target of the way the website goes out, as a list read is answered.
  // Each way of publishing's target at Cloudflare, as a list read is answered.
  const boundNow = useRef(bindings);
  boundNow.current = bindings;
  const bindingNow = useRef(binding);
  bindingNow.current = binding;
  // A publish found Cloudflare no longer has the target (#3073): the report a list read since says it of, once one is read.
  const goneAsked = useRef<string | null>(null);
  const settleGoneNow = useRef(settleGone);
  settleGoneNow.current = settleGone;
  const connectedNow = useRef(connected);
  connectedNow.current = connected;
  // Each time a publish of the way shown is held as refused: a list asked before it says nothing of it (#3073).
  const refusals = useRef(0);
  const wasRefused = useRef<Record<HostingPublishMode, boolean>>({ static: false, full: false });
  if (refusedHost && !wasRefused.current[mode]) refusals.current++;
  wasRefused.current[mode] = refusedHost;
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
    setName(null);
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
    const refusalsSeen = refusals.current;
    // Asked since a publish found the target gone: the target this read is of, as it was asked.
    const asked = goneAsked.current;
    const askedOf = bindingNow.current;
    // A token being connected stays the panel's business until it is answered.
    setBusy((b) => (b === null || b === 'list' ? 'list' : b));
    setProblem('');
    setRefusedHere(false);
    const token = connectionNow.current;
    const latest = token ? readReach(token) : () => false;
    try {
      const r = await api.project.hostingListSites('cloudflare', token);
      // What the token reaches is kept even when the panel has moved on to another token meanwhile: the picker lists it.
      // Asked with none named (a token just connected, before the dialog reads it again): the token the answer names.
      const of = token ?? (r.ok ? r.connectionId : undefined);
      // One asked with none named counts only while it is the latest read: a token connected again since under the same
      // ID (#4428) may reach more than it did.
      if (of && (token ? latest() && (!r.ok || (r.connectionId ?? token) === token) : n === lists.current && (readReach(of), true)))
        setReach((x) => ({ ...x, [of]: r.ok ? r.accounts : 'failed' }));
      if (n !== lists.current) return;
      // Forgotten meanwhile (by another window, say): the panel no longer counts the token it accepted.
      if (!r.ok && r.code === 'not-connected') setAccepted(false);
      listFailed.current = !r.ok;
      if (!r.ok) {
        setProblem(said(r, 'Cloudflare’s sites could not be read.'));
        setRefusedHere(r.code === 'auth-rejected');
        // Only a refusal says so: a read that failed otherwise leaves what the last one found.
        if (r.code === 'auth-rejected') setListRefused(true);
        return;
      }
      setListRefused(false);
      rowsWith.current = new Map(r.sites.map((s) => [rowKey(s), r.connectionId]));
      setListedNeeds(r.permissions ?? []);
      setAccounts(r.accounts);
      setListedWith(r.connectionId);
      // Read with the token again (after its permissions were changed at Cloudflare, say): a publish of either way may
      // try it again, unless Cloudflare still says the token may not use that way's target's kind in its account (the
      // effect below then holds it).
      // Only for targets that publish with the account listed (#2653): another account's say nothing of them.
      // Never a refusal held since the read was asked: Cloudflare refused the token after it.
      if (refusals.current === refusalsSeen)
        for (const m of HOSTING_PUBLISH_MODES)
          if (boundNow.current[m]?.connectionId === r.connectionId && !deniedFor(r.accounts, boundNow.current[m])) setRefusedNow(false, m);
      // Read since a publish found the target gone: this list says whether it was deleted, unless the token may not read
      // that kind of target in its account.
      const deleted = asked && askedOf && goneAsked.current === asked ? goneFromList(askedOf, r) : null;
      if (asked && askedOf && deleted !== null) {
        goneAsked.current = null;
        settleGoneNow.current?.(asked, deleted, askedOf.id);
      }
      // Both kinds are kept: the way the website goes out picks which are shown.
      setSites(r.sites.filter((s) => s.kind === 'pages' || s.kind === 'worker'));
    } catch {
      if (token && latest()) setReach((x) => ({ ...x, [token]: 'failed' }));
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
      // The account chosen stays through a switch of token: the picker switches to the token that reaches it (#3080).
      if (!connected) setAccountId('');
      setBusy((b) => (b === 'list' ? null : b));
    }
    if (connected && (!was.connected || switched || unread)) void list();
  }, [connected, connectionId, list]);

  // A publish found the target gone (#3073): the projects are read again, and that read says whether it was deleted.
  const goneReport = goneTarget?.report;
  useEffect(() => {
    goneAsked.current = goneReport ?? null;
    if (goneReport && connectedNow.current) void list();
  }, [goneReport, list]);
  // A publish refused or found its target gone: the account it publishes with is the one shown, with what it can do,
  // once for each stop (another chosen since is the author's).
  const stopped = refusedHost || goneReport ? `${refusedHost ? (binding?.id ?? '') : ''} ${goneReport ?? ''}` : '';
  useEffect(() => {
    if (!stopped) return;
    who.choose('');
    // And the target's own account of those the token reads.
    setAccountId('');
  }, [stopped]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another account shown: a token typed to replace one is not that account's.
  useEffect(() => setReplacing(false), [connectionId]);
  // With several tokens saved, what each of the others reaches is read too, once each, so the one picker lists every
  // account (#3080). A token gone is dropped from it; an answer for a set of tokens since changed is dropped.
  const tokens = who.accounts.map((a) => a.id).join(' ');
  const surveys = useRef(0);
  useEffect(() => {
    const n = ++surveys.current;
    const ids = tokens ? tokens.split(' ') : [];
    setReach((x) =>
      Object.keys(x).every((k) => ids.includes(k)) ? x : Object.fromEntries(Object.entries(x).filter(([k]) => ids.includes(k)))
    );
    setTokenFor((x) =>
      Object.values(x).every((k) => ids.includes(k)) ? x : Object.fromEntries(Object.entries(x).filter(([, k]) => ids.includes(k)))
    );
    if (ids.length < 2) return;
    for (const cid of ids) {
      // The token shown is read by the panel's own list.
      if (cid === connectionNow.current || reachNow.current[cid]) continue;
      const latest = readReach(cid);
      void api.project.hostingListSites('cloudflare', cid).then(
        (r) => n === surveys.current && latest() && setReach((x) => ({ ...x, [cid]: r.ok ? r.accounts : 'failed' })),
        () => n === surveys.current && latest() && setReach((x) => ({ ...x, [cid]: 'failed' }))
      );
    }
  }, [tokens]);
  useEffect(
    () => () => {
      surveys.current++;
    },
    []
  );

  // Where the handover note says the project was published (#2655): shown first, or said to be missing.
  const handover = useStore((s) => s.snapshot?.state.handover);
  const published = handoverPublication(handover);
  const publishedHere = published?.provider === 'cloudflare' && published.kind === k.kind ? published : null;
  const wasPublished =
    publishedHere && sites && accounts
      ? publishedSiteIn(publishedHere, 'cloudflare', sites, new Map(accounts.map((a) => [a.id, a.name])))
      : null;
  // The account shown: the one chosen here, else the target's, else the one that holds the published site, else the first.
  const reachable = (a: string) => !!accounts?.some((x) => x.id === a);
  const account = reachable(accountId)
    ? accountId
    : binding && reachable(binding.accountId)
      ? binding.accountId
      : wasPublished
        ? wasPublished.accountId
        : (accounts?.[0]?.id ?? '');
  const shownSites = (sites ?? [])
    .filter((s) => s.accountId === account && s.kind === k.kind)
    .sort((a, b) => Number(b === wasPublished) - Number(a === wasPublished));
  // Offered as the address it will be: the site's name made into one (letters, digits and hyphens), unless the site the
  // handover names is shown: that one is to be used instead (#3070).
  const typed = name ?? (wasPublished && shownSites.includes(wasPublished) ? '' : k.nameOf(siteName));
  // The target only with the connection it was listed with: one chosen with a connection since removed is chosen again.
  // Never one a publish found gone (#3073): it is not where Publish goes.
  const bound = (s: HostingSite) =>
    !goneTarget &&
    !!binding &&
    binding.kind === k.kind &&
    binding.mode === mode &&
    binding.accountId === s.accountId &&
    binding.siteId === s.id &&
    sameConnection(binding.connectionId, rowsWith.current.get(rowKey(s)));
  const siteRows = shownSites.map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    ...(s === wasPublished ? { note: <span data-testid="cloudflare-was-published">Published here before</span> } : {})
  }));
  const boundId = shownSites.find(bound)?.id ?? '';
  // The token may not use this kind in the account shown: what to add to it is said in place of its list.
  // A token that reaches no account at all may publish nothing: held like one that lacks the permission in its account.
  const noAccount = !!accounts && accounts.length === 0 && listedWith === connectionId;
  const denied = noAccount || !!accounts?.find((a) => a.id === account)?.denied?.includes(k.kind);
  // What the sign-in listed lacks for the kind shown, when that is why it is denied: allowed by signing in again.
  const kindNeed =
    listedWith === connectionId ? listedNeeds.find((n) => n.feature === k.feature && n.connectionId === connectionId) : undefined;
  // The site the handover names, shown and not yet chosen: its Use this site leads, not Create site (#3070).
  const handedOver = !denied && sites !== null && leadsWithHandedOver(siteRows, boundId);
  // Nor in an account a target of either way is bound in: a publish of that way waits, rather than build for a refusal
  // Cloudflare already gave, whichever way and host are shown by then.
  // Only a target that publishes with the account shown (#2653): another account's token says nothing of it.
  const withShown = (b: HostingBinding | null) =>
    b && connectionId && b.connectionId === connectionId && listedWith === connectionId ? b : null;
  const staticDenied = deniedFor(accounts, withShown(bindings.static));
  const fullDenied = deniedFor(accounts, withShown(bindings.full));
  const refused = refusedHost && !!binding && !!connectionId && binding.connectionId === connectionId;
  // Refused for a publish, rather than held while the token may not use the target's kind in its account (whose note
  // says what to add): said in the account row, with what fixes it. The target's account, not the one shown.
  const refusedRow = refused && !accounts?.find((a) => a.id === binding.accountId)?.denied?.includes(binding.kind);
  useEffect(() => {
    if (staticDenied) setRefusedNow(true, 'static');
    if (fullDenied) setRefusedNow(true, 'full');
  }, [staticDenied, fullDenied, setRefusedNow]);
  const workersSubdomain = accounts?.find((a) => a.id === account)?.workersSubdomain;
  // A whole address is no name (#6846): nothing is made of one, and the hint says what to enter instead.
  const entered = typedCloudflareSite(typed, k.kind, workersSubdomain);
  // The address of a site listed, whose name may not be the one in it: chosen, rather than another made.
  const listedAlready = entered.is === 'free' && shownSites.some((s) => s.url && new URL(s.url).hostname === entered.host);
  const slug = entered.is === 'name' ? k.nameOf(typed) : '';
  const anyBusy = disabled || !!busy;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    const field = tokenRef.current;
    // A sign-in waiting for the browser is called off with Cancel first: the two never race to be kept.
    if (anyBusy || signingIn || !field) return;
    const token = field.value.trim();
    // The token is never kept here, sent or not.
    field.value = '';
    // What a token tried for another account says (#3082): Cancel takes it away with the form.
    const adding = who.adding && !replacing;
    const say = (message: string) => (adding && (addSaid.current = message), message);
    if (!token) {
      setProblem(say('Paste the API token you made in Cloudflare, then test it.'));
      field.focus();
      return;
    }
    const n = ++acts.current;
    setBusy('connect');
    setProblem('');
    setRefusedHere(false);
    let read = false;
    try {
      // A token replacing a refused one takes that account's place; any other is another account's, beside it.
      const r = await api.project.hostingConnect('cloudflare', token, replacing ? connectionNow.current : undefined);
      // A token refused connects nothing, so what the last sign-out left to do at Cloudflare stays said (#4427).
      if (r.ok) {
        setWarning(null);
        kept(r);
      }
      if (n !== acts.current) return;
      if (!r.ok) {
        fail(r, say(said(r, 'Cloudflare could not be connected.')));
        wantFocus.current = true;
      } else {
        addSaid.current = null;
        read = accept(r);
        setVerified('The token works.');
        wantFocus.current = true;
      }
    } catch {
      if (n === acts.current) setProblem(say('Cloudflare could not be connected.'));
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
    setReplacing(false);
    setListRefused(false);
    // A token connected again in its own place (a refused one replaced): what was read of it before is not this one's.
    if (r.connectionId) {
      readReach(r.connectionId);
      setReach(({ [r.connectionId!]: _, ...rest }) => rest);
    }
    // Only the account the target publishes with: another account's token clears no refusal of it.
    if (!r.connectionId) setRefused(false);
    else for (const m of HOSTING_PUBLISH_MODES) if (bindings[m]?.connectionId === r.connectionId) setRefused(false, m);
    void refresh();
  };

  /** That connection shown here, the one the panel works with now: whether its projects are for the caller to read. */
  const accept = (r: Extract<HostingConnectResult, { ok: true }>): boolean => {
    // Another account's connection: shown once the dialog reads it, beside those connected before.
    const another = !!connectionNow.current && r.connectionId !== connectionNow.current;
    if (r.connectionId) who.choose(r.connectionId);
    // Another account's token opens on its own accounts, not the one chosen with the token before.
    if (another) setAccountId('');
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
    setWarning(null);
    setRefusedHere(false);
    setNeeded(null);
    kept(r);
    if (accept(r)) void list();
    setVerified('Signed in.');
    wantFocus.current = true;
  };

  // A read still on its way is no reason to keep the token: Disconnect drops it.
  const canDisconnect = !disabled && (!busy || busy === 'list');
  const canDisconnectNow = useRef(canDisconnect);
  canDisconnectNow.current = canDisconnect;
  const disconnect = async () => {
    if (!canDisconnect) return;
    // Asked first (#3080): projects that publish with the account then ask for another. The token asked about is the
    // one forgotten, whatever is shown by the answer.
    const gone = connectionNow.current;
    // Every account the token reaches goes with it: all of them are named.
    const { name: goneName, several } = disconnectNames(
      gone ? reachOf(gone) : undefined,
      who.account ? accountLabels(who.accounts).get(who.account.id) : undefined
    );
    // Anything done meanwhile (a sign-in landing, the panel going) is newer than the question: it is not acted on.
    const asked = acts.current;
    if (!(await confirmDisconnect('cloudflare', gone, goneName, method, several)) || acts.current !== asked) return;
    // Nor once another token is shown, or a publish or another change began, while the question was open.
    if (connectionNow.current !== gone || !canDisconnectNow.current) return;
    // Nothing read with the token being forgotten lands after this.
    const n = ++acts.current;
    lists.current++;
    setBusy('disconnect');
    setVerified('');
    setProblem('');
    setRefusedHere(false);
    // Publish waits until the dialog shows the connections as they are now: the target's account may be the one gone.
    const release = hold();
    let reread: Promise<void> | null = null;
    try {
      const r = await api.project.hostingDisconnect('cloudflare', gone);
      if (r.ok) reread = refresh();
      // Said whatever became of this panel meanwhile, naming the account, as another may be shown next: the author may
      // still have the app to remove at Cloudflare.
      if (r.ok && r.warning) setWarning({ message: goneName ? `${goneName}: ${r.warning}` : r.warning, revokeUrl: r.revokeUrl });
      // Only that account: another still connected is shown next.
      if (r.ok && gone) {
        who.forget(gone);
        setReach(({ [gone]: _, ...rest }) => rest);
      }
      if (r.ok) who.choose('');
      if (n !== acts.current) return;
      if (!r.ok) setProblem(said(r, 'Cloudflare could not be disconnected.'));
      else {
        setAccepted(false);
        setReplacing(false);
        wantFocus.current = true;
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
    if (anyBusy || readOnly || bound(site)) return;
    const at = workspace();
    const n = ++acts.current;
    setBusy('choose');
    setVerified('');
    setProblem('');
    setRefusedHere(false);
    setMade(null);
    try {
      // Chosen for the way the website goes out, which Cloudflare keeps in this kind: the other way's target stays.
      const r = await setTarget({
        provider: 'cloudflare',
        accountId: site.accountId,
        kind: k.kind,
        siteId: site.id,
        siteName: site.name,
        mode,
        ...(accounts?.find((a) => a.id === site.accountId)?.name
          ? { accountName: accounts.find((a) => a.id === site.accountId)!.name }
          : {}),
        ...withConnection(rowsWith.current.get(rowKey(site)))
      });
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
    if (anyBusy || !account || readOnly) return;
    if (!slug || !k.nameOk.test(slug)) {
      const message =
        entered.is === 'name' ? `Give the ${k.one} a name with letters or numbers in it.` : 'Enter a name here, not a whole address.';
      setProblem(message);
      setCreateSaid(message);
      setRefusedHere(false);
      document.getElementById(`${id}-name`)?.focus();
      return;
    }
    const n = ++acts.current;
    setBusy('create');
    setProblem('');
    setRefusedHere(false);
    setMade(null);
    // The kind asked for, whatever the way of publishing is by the time Cloudflare answers.
    const asked = k;
    // Publish waits from the moment the project is asked for until it is chosen: it would go to the target being replaced.
    const release = hold();
    try {
      const r = await api.project.hostingCreateSite('cloudflare', account, slug, asked.kind, connectionNow.current);
      // Chosen later with the connection it was made with.
      if (r.ok) rowsWith.current.set(rowKey(r.site), r.connectionId);
      // Made at Cloudflare: listed while the panel is here, even when a later action means nothing else is said of it.
      // A Pages project and a Worker may share a name: only the one of the same kind is replaced.
      if (r.ok && connectedNow.current)
        setSites((all) =>
          all ? [...all.filter((s) => !(s.accountId === r.site.accountId && s.kind === r.site.kind && s.id === r.site.id)), r.site] : all
        );
      if (n !== acts.current) return;
      if (!r.ok) {
        fail(r, `The ${asked.one} could not be made.`);
        setCreateSaid(said(r, `The ${asked.one} could not be made.`));
        // Back to the name it refused, unless the author has moved on.
        if (
          !document.activeElement ||
          document.activeElement === document.body ||
          (document.activeElement as HTMLElement).matches('.host-panel-create button')
        )
          document.getElementById(`${id}-name`)?.focus();
        return;
      }
      setName('');
      setMade({ name: r.site.name, kind: asked.kind });
      // Made to publish to: chosen at once, for the way it was made for.
      setBusy('choose');
      const chosen = await setTarget({
        provider: 'cloudflare',
        accountId: r.site.accountId,
        kind: asked.kind,
        siteId: r.site.id,
        siteName: r.site.name,
        mode,
        ...(accounts?.find((a) => a.id === r.site.accountId)?.name
          ? { accountName: accounts.find((a) => a.id === r.site.accountId)!.name }
          : {}),
        ...withConnection(r.connectionId)
      });
      if (n === acts.current && !chosen.ok && chosen.code !== 'live-elsewhere')
        fail(
          chosen,
          `Cloudflare made ${r.site.name}, but it could not be chosen. Choose it under Use a site already on Cloudflare to try again.`
        );
      else if (n === acts.current) setMade(null);
    } catch {
      if (n === acts.current) {
        setProblem(`The ${asked.one} could not be made.`);
        setCreateSaid(`The ${asked.one} could not be made.`);
      }
    } finally {
      release();
      if (n === acts.current) setBusy(null);
    }
  };

  const accountName = accounts?.find((a) => a.id === account)?.name;

  // The one picker (#3080): every account the saved tokens reach, each once, oldest token's first. What the token shown
  // reaches is its latest listing's, once there is one.
  const reachOf = (cid: string): HostingAccount[] | 'failed' | undefined => (cid === listedWith && accounts ? accounts : reach[cid]);
  const tokenLabels = accountLabels(who.accounts);
  const everyAccount: HostingAccount[] = [];
  const add = (r: HostingAccount[] | 'failed' | undefined) => {
    if (Array.isArray(r)) for (const a of r) if (!everyAccount.some((x) => x.id === a.id)) everyAccount.push(a);
  };
  for (const t of who.accounts) add(reachOf(t.id));
  // A token just accepted, before the dialog reads the connections again, reaches what it listed.
  if (accounts && !who.accounts.some((t) => t.id === listedWith)) add(accounts);
  /** The tokens that reach the Cloudflare account `acc`, oldest first. */
  const reaching = (acc: string): string[] =>
    who.accounts
      .filter((t) => {
        const r = reachOf(t.id);
        return Array.isArray(r) && r.some((a) => a.id === acc);
      })
      .map((t) => t.id);
  /** The token an account is used with: the one chosen for it, else the one this project publishes to it with, else the newest that reaches it. */
  const tokenOf = (acc: string): string | undefined => {
    const ts = reaching(acc);
    if (tokenFor[acc] && ts.includes(tokenFor[acc])) return tokenFor[acc];
    // This way of publishing's target first, then the other way's: the project publishes to the account with either.
    for (const b of [binding, ...HOSTING_PUBLISH_MODES.map((m) => bindings[m])])
      if (b?.provider === 'cloudflare' && b.accountId === acc && ts.includes(b.connectionId)) return b.connectionId;
    return ts.at(-1);
  };
  // A token none of whose accounts is known (it couldn't be read, or the one shown is still being read) is listed by its
  // own name, so its problem, Try again and Disconnect can still be reached.
  const unknownTokens = who.accounts.filter((t) => {
    const r = reachOf(t.id);
    return Array.isArray(r) ? r.length === 0 : r === 'failed' || t.id === connectionId;
  });
  const knownShown = connectionId ? reachOf(connectionId) : undefined;
  const pickedValue =
    account ||
    (Array.isArray(knownShown)
      ? (knownShown.find((a) => a.id === accountId) ?? knownShown.find((a) => a.id === binding?.accountId) ?? knownShown[0])?.id
      : undefined) ||
    `token:${connectionId ?? ''}`;
  // With several tokens, shown even when they reach one account between them: the token used, and the others, are said under it.
  const pickerShown = everyAccount.length + unknownTokens.length > 1 || who.accounts.length > 1;
  /** Another account, or a token none of whose accounts is known, chosen in the picker: its token is the one shown. */
  const pick = (value: string) => {
    setMade(null);
    if (value.startsWith('token:')) {
      who.choose(value.slice('token:'.length));
      setAccountId('');
      return;
    }
    const t = tokenOf(value);
    if (t && t !== connectionId) who.choose(t);
    setAccountId(value);
  };
  // The other tokens that reach the account shown, which it can be used with instead.
  const alsoReach = account ? reaching(account).filter((t) => t !== connectionId) : [];
  const useToken = (t: string) => {
    if (!account) return;
    setTokenFor((x) => ({ ...x, [account]: t }));
    setMade(null);
    who.choose(t);
    setAccountId(account);
  };

  // Where focus goes once the control that had it is gone: after a token is accepted, the first project to use, else
  // the new project's name, else Try again, once the projects are read; after a refusal or a disconnect, the token.
  const root = useRef<HTMLDivElement>(null);
  const wantFocus = useRef(false);
  // Gone, or still on the Test and connect that just ran (held, it stays): either way, focus is moved on.
  const lost = () =>
    !document.activeElement ||
    document.activeElement === document.body ||
    !root.current?.contains(document.activeElement) ||
    !(document.activeElement as HTMLElement).offsetParent ||
    (document.activeElement as HTMLElement).matches('.host-panel-test');
  useEffect(() => {
    if (!wantFocus.current || busy || (connected && sites === null && !problem)) return;
    wantFocus.current = false;
    if (!lost()) return;
    const q = (sel: string) => root.current?.querySelector<HTMLElement>(sel) ?? null;
    // Connected: what holds a publish, else the site the handover names, else the new site's name, else the first site.
    const to =
      tokenRef.current && (!connected || who.adding || replacing)
        ? tokenRef.current
        : connected
          ? (q('.host-panel-blocked .btn-primary, .host-panel-blocked button') ??
            q('.host-panel-sites button.btn-primary:not([aria-disabled="true"])') ??
            q('.host-panel-create input') ??
            q('.host-panel-sites button:not([aria-disabled="true"]), .host-panel-actions button'))
          : (tokenRef.current ?? q('.host-sign-in button'));
    to?.focus();
  });

  // Another account no longer added (#3082): its form closes, and focus goes back to what opened it. What its token's
  // test said goes with it, unless something since said otherwise (a read of the account still shown, say).
  const stopAdding = () => {
    const mine = addSaid.current;
    addSaid.current = null;
    if (mine !== null) (setProblem((p) => (p === mine ? '' : p)), setRefusedHere(false));
    setTokenFirst(false);
    cancelAdding(who, root.current);
  };

  // Check again, and what it found when it found nothing changed: said, so a check that changed nothing is not silent.
  const [rechecked, setRechecked] = useState('');
  const checking = useRef(false);
  const checkAgain = () => {
    setRechecked('');
    checking.current = true;
    wantFocus.current = true;
    void list();
  };
  useEffect(() => {
    if (!checking.current || busy) return;
    checking.current = false;
    // Said only from what this check found: a check that failed for another reason says its own problem instead.
    if (refusedShown && refusedHere)
      setRechecked(`Checked again: Cloudflare still refuses the saved ${method === 'oauth' ? 'sign-in' : 'token'}.`);
    else if (denied && !problem) {
      setRechecked(
        noAccount
          ? 'Checked again: the token still reaches no Cloudflare account.'
          : `Checked again: the ${method === 'oauth' ? 'sign-in' : 'token'} still can’t publish ${k.many} in ${accountName ?? 'this account'}.`
      );
      setEditOpened(false);
    }
  });
  useEffect(() => (setRechecked(''), setListRefused(false)), [connectionId]);
  useEffect(() => setRechecked(''), [account, mode]);
  // Adding another account starts clean: nothing said of the one shown is said of the token about to be pasted.
  useEffect(() => {
    if (who.adding) (setProblem(''), setCreateSaid(null));
  }, [who.adding]); // eslint-disable-line react-hooks/exhaustive-deps
  // Refused, whether a publish or a read of the sites found it: said in the head with what fixes it, the same either way.
  const refusedShown = refusedRow || (connected && listRefused && !who.adding);
  // A problem making the site is said under its name, as long as it is the problem shown.
  const nameProblem = !!problem && problem === createSaid;
  /** Replacing a refused token called off: its form closes, and focus goes back to Replace token. */
  const stopReplacing = () => {
    setReplacing(false);
    setProblem('');
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.host-panel-refused .btn-primary')?.focus());
  };

  return (
    <div className="host-panel" data-testid="host-panel-cloudflare" ref={root}>
      <HostHead
        mark={<HeadMark provider="cloudflare" />}
        title={k.product}
        statusTestId="cloudflare-connection"
        connected={connected}
        refused={refusedShown}
        status={
          !connected
            ? 'Not connected'
            : refusedShown
              ? refusedStatus('Cloudflare', method, accountName)
              : everyAccount.length > 1
                ? `Connected to ${everyAccount.length} accounts`
                : accountName
                  ? `Connected to ${accountName}`
                  : 'Connected'
        }
        detail={
          // How it was connected, only where the host offers two ways to (#2866); not once it is refused.
          method &&
          signIn &&
          !refusedShown &&
          who.accounts.every((a) => a.method === method) && (
            <span className="faint" data-testid="cloudflare-method">
              {connectedHow(method)}
            </span>
          )
        }
      >
        {connected && !who.adding && (
          <button type="button" className="btn btn-ghost" aria-disabled={!canDisconnect || undefined} onClick={() => void disconnect()}>
            {disconnectLabel(method)}
          </button>
        )}
      </HostHead>

      {/* One account: adding another is setup that waits until after the site (#2866), at the foot. */}
      {connected && who.adding && (
        <HostAccounts
          provider="cloudflare"
          host={who}
          boundId={binding?.connectionId}
          disabled={anyBusy}
          signIn={signIn}
          picker={false}
          headingId={`${id}-connect`}
        />
      )}
      {(!connected || who.adding) && signIn && (
        <HostSignIn
          provider="cloudflare"
          disabled={anyBusy}
          secondary={tokenFirst}
          request={{ features: [k.feature] }}
          onSignedIn={signedIn}
          onWaiting={(w) => (setSigningIn(w), w && setTokenFirst(false))}
          onUseToken={() => (setTokenFirst(true), (focusToken.current = true))}
          onCancel={who.adding ? stopAdding : undefined}
        />
      )}
      {!connected || who.adding || replacing ? (
        signIn && !tokenFirst && !replacing ? null : (
          <HostTokenForm
            inputId={`${id}-token`}
            hintId={`${id}-token-hint`}
            labelledBy={`${id}-connect`}
            label="API token"
            intro={
              replacing
                ? replaceIntro('Cloudflare', 'API token', accountName)
                : who.adding
                  ? undefined
                  : signIn
                    ? 'Or connect with an API token instead, in three steps.'
                    : 'Connect your Cloudflare account in three steps. A token lets SiteOrigin Studio publish there for you.'
            }
            more={
              <Disclosure className="host-panel-more" summary="Which permissions it needs">
                <p className="host-panel-text">
                  <strong>{k.permission}</strong>, for the account to publish to.
                  {mode === 'static' && (
                    <>
                      {' '}
                      To use your own domain with its DNS on Cloudflare, it also needs <strong>
                        {CLOUDFLARE_DOMAIN_PERMISSIONS[0]}
                      </strong>{' '}
                      and <strong>{CLOUDFLARE_DOMAIN_PERMISSIONS[1]}</strong>. Otherwise leave these out.
                    </>
                  )}
                </p>
              </Disclosure>
            }
            input={
              <input
                ref={tokenRef}
                id={`${id}-token`}
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token here"
                readOnly={!!busy || signingIn}
                aria-invalid={(!!problem && (!connected || who.adding || replacing)) || undefined}
                aria-describedby={[...(problem ? [`${id}-problem`] : []), `${id}-token-hint`].join(' ')}
                onChange={(e) => problem && e.target.value.trim() && setProblem('')}
              />
            }
            testing={busy === 'connect'}
            submitDisabled={anyBusy || signingIn}
            secondary={signIn && !tokenFirst && !replacing}
            problem={
              problem ? (
                <HostProblem id={`${id}-problem`} testId="cloudflare-problem">
                  {problem}
                </HostProblem>
              ) : null
            }
            token={<HostLink url={CLOUDFLARE_TOKEN_TEMPLATE_URL}>Create an API token in Cloudflare</HostLink>}
            tokenNote="It opens with the permissions it needs filled in. Create it, then copy the token Cloudflare shows."
            // Another account added, or a refused token replaced: two steps, as there is an account already (#3082).
            account={who.adding || replacing ? undefined : <HostSignUp provider="cloudflare" />}
            onCancel={replacing ? stopReplacing : who.adding ? stopAdding : undefined}
            cancelDisabled={anyBusy || signingIn}
            onSubmit={(e) => void connect(e)}
          />
        )
      ) : (
        <>
          {pickerShown && (
            <div className="field host-panel-account">
              <label htmlFor={`${id}-account`}>Cloudflare account</label>
              <select
                id={`${id}-account`}
                className="select"
                data-testid="cloudflare-account-select"
                value={pickedValue}
                disabled={anyBusy}
                aria-describedby={who.accounts.length > 1 ? `${id}-token-used` : undefined}
                onChange={(e) => pick(e.target.value)}
              >
                {everyAccount.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
                {unknownTokens.map((t) => (
                  <option key={t.id} value={`token:${t.id}`}>
                    {tokenLabels.get(t.id) ?? t.name}
                    {reachOf(t.id) === 'failed' ? ' (couldn’t be read)' : ''}
                  </option>
                ))}
              </select>
              {who.accounts.length > 1 && connectionId && (
                <span className="field-hint" id={`${id}-token-used`} data-testid="cloudflare-token-used">
                  Uses the {method === 'oauth' ? 'sign-in' : 'token'} for {tokenLabels.get(connectionId) ?? who.account?.name}
                  {connectionId === binding?.connectionId ? ', which this website publishes with' : ''}.
                  {alsoReach.map((t) => (
                    <span key={t}>
                      {' '}
                      <button
                        type="button"
                        className="link-btn"
                        aria-disabled={anyBusy || undefined}
                        onClick={() => !anyBusy && useToken(t)}
                      >
                        Use the token for {tokenLabels.get(t)} instead
                      </button>
                    </span>
                  ))}
                </span>
              )}
            </div>
          )}
          {publishedHere && sites && !wasPublished && (
            <p className="host-panel-text faint" data-testid="cloudflare-published-missing">
              This website was published to {publishedHere.siteName} on Cloudflare
              {publishedHere.accountName ? `, in the account ${publishedHere.accountName}` : ''}, but it isn’t among the {k.many} this token
              reaches. You may need to be invited to the account that holds it.
            </p>
          )}
          {account && !denied && !refusedShown && (
            <form className="host-panel-create" onSubmit={(e) => void create(e)} noValidate {...ignoreHeldKey}>
              <div className="field">
                <label htmlFor={`${id}-name`}>Your website’s address</label>
                <div className="host-panel-row">
                  {mode === 'static' ? (
                    <span className="host-panel-affix">
                      <input
                        id={`${id}-name`}
                        className="input"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={300}
                        value={typed}
                        readOnly={!!busy}
                        aria-invalid={nameProblem || undefined}
                        aria-describedby={`${nameProblem ? `${id}-name-problem ` : ''}${entered.is === 'name' ? `${id}-suffix ` : ''}${id}-name-hint`}
                        onChange={(e) => (
                          setName(e.target.value),
                          nameProblem && e.target.value.trim() && (setProblem(''), setCreateSaid(null))
                        )}
                      />
                      {entered.is === 'name' && (
                        <span className="host-panel-suffix" id={`${id}-suffix`}>
                          .pages.dev
                        </span>
                      )}
                    </span>
                  ) : (
                    <input
                      id={`${id}-name`}
                      className="input"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={300}
                      value={typed}
                      readOnly={!!busy}
                      aria-invalid={nameProblem || undefined}
                      aria-describedby={`${nameProblem ? `${id}-name-problem ` : ''}${id}-name-hint`}
                      onChange={(e) => (
                        setName(e.target.value),
                        nameProblem && e.target.value.trim() && (setProblem(''), setCreateSaid(null))
                      )}
                    />
                  )}
                  <button
                    type="submit"
                    className={`btn${!binding && !readOnly && !asking && !handedOver ? ' btn-primary' : ''}`}
                    aria-disabled={anyBusy || readOnly || !slug || undefined}
                  >
                    Create site
                  </button>
                </div>
                {nameProblem && (
                  <HostProblem id={`${id}-name-problem`} testId="cloudflare-problem">
                    {problem}
                  </HostProblem>
                )}
                <span className="field-hint" id={`${id}-name-hint`} data-testid="cloudflare-slug">
                  {readOnly ? (
                    'This website is open read-only, so no site can be made or chosen for it.'
                  ) : listedAlready ? (
                    'You already have a site at this address. Choose it from the list below.'
                  ) : entered.is === 'free' ? (
                    <>
                      Enter only the name, without the rest of the address.{' '}
                      <button
                        type="button"
                        className="link-btn"
                        aria-disabled={anyBusy || undefined}
                        onClick={() => {
                          if (anyBusy) return;
                          setName(entered.name);
                          if (nameProblem) (setProblem(''), setCreateSaid(null));
                          document.getElementById(`${id}-name`)?.focus();
                        }}
                      >
                        Use {entered.name}
                      </button>
                    </>
                  ) : entered.is === 'domain' ? (
                    'This looks like your own domain. Enter a name for the site first. After you publish to it, you can add your domain here.'
                  ) : entered.is === 'address' ? (
                    'Enter only a name, not a whole address. Lowercase letters, numbers and hyphens.'
                  ) : typed.trim() ? (
                    slug ? (
                      mode === 'full' ? (
                        <>
                          It will be made as <code>{slug}</code>, served at <bdi dir="ltr">{k.where(slug, workersSubdomain)}</bdi> once it
                          is first published.
                        </>
                      ) : (
                        <>
                          {typed.trim() === slug ? (
                            `Free address from Cloudflare. ${CREATE_THEN_PUBLISH}`
                          ) : (
                            <>
                              Free address from Cloudflare: <bdi dir="ltr">{k.where(slug)}</bdi>. {CREATE_THEN_PUBLISH}
                            </>
                          )}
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
            </form>
          )}
          {refusedShown ? null : denied && method === 'oauth' && connectionId ? (
            // Connected, but held: what fixes it is the primary, with Check again once it is fixed.
            <HostBlocked
              testId="cloudflare-permission"
              actions={
                <>
                  {kindNeed && <HostAllowMore provider="cloudflare" need={kindNeed} disabled={anyBusy} onAllowed={signedIn} primary />}
                  <button type="button" className="btn" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && checkAgain()}>
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </>
              }
            >
              {kindNeed ? (
                <>
                  This sign-in can’t publish {k.many}
                  {accountName ? ` in ${accountName}` : ''} yet. Allow <strong>{namesInWords(kindNeed.permissions)}</strong> to publish
                  them.
                </>
              ) : (
                <>
                  Cloudflare doesn’t let this sign-in publish {k.many}
                  {accountName ? ` in ${accountName}` : ''}: your role in the account may not allow it. Sign in with an account that can, or
                  ask the account’s owner.
                </>
              )}
            </HostBlocked>
          ) : denied ? (
            <HostBlocked
              testId="cloudflare-permission"
              actions={
                <>
                  {/* Once Cloudflare is open, checking again is what is left to do: the accent, and the focus, move to it. */}
                  <HostLink
                    url={CLOUDFLARE_TOKEN_URL}
                    emphasis={!editOpened}
                    disabled={anyBusy}
                    onOpened={() => (
                      setEditOpened(true),
                      requestAnimationFrame(() =>
                        root.current?.querySelector<HTMLElement>('.host-panel-blocked .host-panel-check')?.focus()
                      )
                    )}
                  >
                    Open API Tokens in Cloudflare
                  </HostLink>
                  <button
                    type="button"
                    className={editOpened ? 'btn btn-primary host-panel-check' : 'btn host-panel-check'}
                    aria-disabled={anyBusy || undefined}
                    onClick={() => !anyBusy && checkAgain()}
                  >
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </>
              }
            >
              {noAccount ? (
                <>
                  This API token reaches no Cloudflare account. In Cloudflare, edit it so its Account Resources include the account to
                  publish to, with the <strong>{k.permission}</strong> permission, then select Check again.
                </>
              ) : (
                <>
                  This API token can’t publish {k.many}
                  {accountName ? ` in ${accountName}` : ''}. In Cloudflare, edit it to add the <strong>{k.permission}</strong> permission
                  for this account, then select Check again.
                </>
              )}
            </HostBlocked>
          ) : sites === null ? (
            // Read once on connecting: one that failed keeps the way to read them again beside what it said.
            problem && !busy && !refusedShown ? (
              <div className="host-panel-actions">
                <button type="button" className="btn" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && checkAgain()}>
                  <RefreshCw size={13} aria-hidden /> Check again
                </button>
              </div>
            ) : null
          ) : (
            <HostSiteList
              headId={`${id}-projects`}
              host={`Cloudflare${accountName && everyAccount.length > 1 ? ` in ${accountName}` : ''}`}
              hostName="Cloudflare"
              rows={siteRows}
              boundId={boundId}
              onUse={(sid) => {
                const s = shownSites.find((x) => x.id === sid);
                if (s) void chooseSite(s);
              }}
              disabled={anyBusy || readOnly || !!asking}
              empty={<span data-testid="cloudflare-no-projects">This account has no {k.many} yet.</span>}
              onRefresh={checkAgain}
              refreshDisabled={anyBusy}
              testId="cloudflare-projects"
              open={!!goneTarget?.deleted}
            />
          )}
          {made && !problem && (
            <p className="host-panel-text" role="status" data-testid="cloudflare-made">
              Made <strong>{made}</strong>. Choose it under Use a site already on Cloudflare to publish there.
            </p>
          )}
          {problem && !nameProblem && !(refusedShown && refusedHere) && <HostProblem testId="cloudflare-problem">{problem}</HostProblem>}
          {problem && needed && needed.said === problem && needed.need.connectionId === connectionId && (
            <HostAllowMore provider="cloudflare" need={needed.need} disabled={anyBusy} onAllowed={signedIn} />
          )}
          {problem && refusedHere && !refusedShown && (
            <div className="host-connect-links">
              <HostLink url={CLOUDFLARE_TOKEN_URL}>Open API Tokens in Cloudflare</HostLink>
            </div>
          )}
          {/* A publish's refusal is said in the head (#3073), its cause once under it, with what fixes it first. */}
          {refusedShown && (
            <HostBlocked
              tone="refused"
              testId="cloudflare-refused"
              actions={
                <span className="host-panel-actions host-panel-refused">
                  {/* A browser sign-in is never replaced by a token: signed in again instead, which keeps this connection. */}
                  {method === 'oauth' && signIn && (
                    <HostSignIn
                      provider="cloudflare"
                      label="Sign in again"
                      disabled={anyBusy}
                      request={{ features: [k.feature], connectionId }}
                      onSignedIn={signedIn}
                      onWaiting={setSigningIn}
                    />
                  )}
                  {method !== 'oauth' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-disabled={anyBusy || undefined}
                      onClick={() => {
                        if (anyBusy) return;
                        setProblem('');
                        setCreateSaid(null);
                        setRechecked('');
                        setReplacing(true);
                        focusToken.current = true;
                      }}
                    >
                      Replace token
                    </button>
                  )}
                  <button type="button" className="btn" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && checkAgain()}>
                    <RefreshCw size={13} aria-hidden /> Check again
                  </button>
                </span>
              }
            >
              {refusedCause('Cloudflare', method, signIn)}
            </HostBlocked>
          )}
        </>
      )}
      {/* Testing a token is shown on its button: only announced here. That it worked is shown by the head. Above the
          foot, with what it is about. */}
      <HostStatus
        busy={busy && busy !== 'connect' ? busyText(busy, k, method) : undefined}
        said={rechecked || undefined}
        quiet={
          busy === 'connect'
            ? busyText(busy, k, method)
            : verified && connected && !busy && !denied && !refusedShown && !problem
              ? `${verified} Connected${accountName ? ` to ${accountName}` : ''}.`
              : undefined
        }
      />
      {/* A refused token being replaced is that account's: no other is added meanwhile. */}
      {connected && !replacing && !refusedShown && !asking && !who.adding && (
        <HostAccounts provider="cloudflare" host={who} boundId={binding?.connectionId} disabled={anyBusy} signIn={signIn} picker={false} />
      )}
      {warning && <HostProblem testId="cloudflare-sign-out-warning">{warning.message}</HostProblem>}
      {warning?.revokeUrl && <HostLink url={warning.revokeUrl}>Open Connected Applications in Cloudflare</HostLink>}
    </div>
  );
}
