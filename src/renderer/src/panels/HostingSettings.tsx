/**
 * App settings → Hosting (#4186): every Cloudflare, Netlify and Vercel account connected on this computer, which any
 * project can publish with, and Disconnect for each, with no project open. Accounts are connected in a project's Publish
 * dialog. A web server is no account here: each project keeps the sign-in for its own folder.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  accountLabels,
  CLOUD_HOSTING_PROVIDERS,
  HOSTING_PROVIDER_LABELS,
  type CloudHostingProviderId,
  type HostingAccount,
  type HostingConnectedAccount,
  type HostingConnection
} from '@shared/hosting';
import { confirmDisconnect, disconnectNames } from '../components/HostAccounts';
import { HostMark } from '../components/HostMark';
import { disconnectLabel, useSignOutWarning } from '../components/HostSignIn';
import { Spinner } from '../components/ui';
import { holdTargetChange, targetChanges } from '../lib/target-changes';
import { api, toast, useStore } from '../store';
import { isRemoteOpening } from '@shared/remote-snapshot';

/**
 * This computer's own hosting connections, whichever project is shown: as a guest in a live session `api.project` is the
 * host's, which answers nothing about accounts, and App settings is about this computer.
 */
const here = () => window.builder.project;

/** The host's page where the author ends what a sign-out leaves there, as its link is worded. */
const REVOKE_LINKS: Partial<Record<CloudHostingProviderId, string>> = {
  cloudflare: 'Open Connected Applications in Cloudflare',
  netlify: 'Open authorized applications in Netlify'
};

/** How long Disconnect waits to learn what a Cloudflare connection reaches before it asks by the saved name alone. */
const REACH_WAIT_MS = 5000;

/** The accounts a Cloudflare connection reaches, or why Cloudflare did not say. */
type Reach = HostingAccount[] | { problem: string };

const NO_ANSWER: Reach = { problem: 'Cloudflare couldn’t say which accounts this reaches.' };

type Read = { connections: HostingConnection[] } | { problem: string };

/**
 * A connection as its row and its question call it: every account it reaches when that is more than one, since all of
 * them go with it, else its saved name. `listed` is that name as numbered among the saved ones. Nothing of another
 * connection's answer goes into it, so it never changes under an open question: two reaching the same accounts are told
 * apart by their saved name, put first, or by its number.
 */
function connectionName(account: HostingConnectedAccount, listed: string, reached: Reach | undefined) {
  const own = (r: HostingAccount) => Number(r.name === account.name);
  const { name, several } = disconnectNames(Array.isArray(reached) ? [...reached].sort((a, b) => own(b) - own(a)) : undefined, listed);
  return { name: several ? `${name}${listed.slice(account.name.length)}` : listed, several };
}

/** What signing out of `provider` left to do there, kept as its Publish panel keeps it, so either says it. */
function LeftAtHost({ provider }: { provider: CloudHostingProviderId }) {
  const [warning] = useSignOutWarning(provider);
  return (
    // Always there, so a screen reader hears it arrive.
    <div role="status">
      {warning && (
        <div className="settings-hosting-left" data-testid={`settings-hosting-left-${provider}`}>
          <p className="field-hint">{warning.message}</p>
          {warning.revokeUrl && REVOKE_LINKS[provider] && (
            <button type="button" className="link-btn" onClick={() => void api.app.openExternal(warning.revokeUrl!)}>
              {REVOKE_LINKS[provider]} <ExternalLink size={12} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * `onOpenPublish` closes Settings and opens the Publish dialog in its place, offered while a project of this computer's
 * own is open for editing behind it (#5249): there, accounts are connected in that project's Publish, not after opening one.
 */
export function HostingSettings({ onOpenPublish }: { onOpenPublish?: () => void } = {}) {
  const publishable = useStore(
    (s) =>
      s.screen === 'editor' && !!s.snapshot && !s.snapshot.readOnly && !isRemoteOpening(s.snapshot.workspaceKey) && !s.leaving
  );
  const [read, setRead] = useState<Read | null>(null);
  const [reach, setReach] = useState<Record<string, Reach>>({});
  // One at a time: the row being asked about or forgotten, by its connection's ID.
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  // Said once an account is gone, which takes its row with it.
  const [said, setSaid] = useState('');
  // Disconnected here: what Cloudflare said of one while it was kept is no news once the author has let it go.
  const letGo = useRef(new Set<string>());
  const mounted = useRef(false);
  const reads = useRef(0);
  const asked = useRef(new Map<string, Promise<Reach>>());
  const panel = useRef<HTMLDivElement>(null);
  const warnings = {
    cloudflare: useSignOutWarning('cloudflare')[1],
    netlify: useSignOutWarning('netlify')[1],
    vercel: useSignOutWarning('vercel')[1]
  };

  const readStatus = useCallback(async (): Promise<Read | null> => {
    const n = ++reads.current;
    const next: Read = await Promise.resolve()
      .then(() => here().hostingStatus())
      .then(
        (s) => (s.ok ? { connections: s.connections } : { problem: s.message }),
        () => ({ problem: 'The hosting accounts could not be read.' })
      );
    if (!mounted.current || n !== reads.current) return null;
    setRead(next);
    return next;
  }, []);

  /** What `id` reaches, asked of Cloudflare once while this is shown: a token is named after only one of its accounts. */
  const reachOf = useCallback(
    (id: string): Promise<Reach> => {
      const known = asked.current.get(id);
      if (known) return known;
      const answer = Promise.resolve()
        .then(() => here().hostingListSites('cloudflare', id))
        .then(
          // None named is no answer either: the saved name stands.
          (r): Reach => (!r.ok ? { problem: r.message } : r.accounts.length ? r.accounts : NO_ANSWER),
          (): Reach => NO_ANSWER
        );
      asked.current.set(id, answer);
      void answer.then((r) => {
        if (!mounted.current) return;
        setReach((x) => ({ ...x, [id]: r }));
        // Asking renews a sign-in, and one Cloudflare refuses to renew is forgotten: read again rather than list it still.
        if (!Array.isArray(r)) void readStatus();
      });
      return answer;
    },
    [readStatus]
  );

  const refresh = useCallback(async () => {
    const next = await readStatus();
    if (next && 'connections' in next)
      for (const a of next.connections.find((c) => c.provider === 'cloudflare')?.accounts ?? []) void reachOf(a.id);
  }, [readStatus, reachOf]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    // A disconnect still under way as this opens is read again once it lands.
    if (targetChanges.size)
      void Promise.all(targetChanges).then(() => {
        if (mounted.current) void refresh();
      });
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  /** `listed`: the connection's saved name, as numbered among the host's. */
  const disconnect = async (provider: CloudHostingProviderId, account: HostingConnectedAccount, listed: string) => {
    if (busy !== null) return;
    setBusy(account.id);
    setFailed(null);
    setSaid('');
    const host = HOSTING_PROVIDER_LABELS[provider];
    // Said wherever the author has gone: left here, the account is still connected and nothing would say why.
    const fail = (message: string) => {
      if (mounted.current) setFailed({ id: account.id, message });
      else toast(message, 'error');
    };
    try {
      const reached =
        provider === 'cloudflare'
          ? await Promise.race([reachOf(account.id), new Promise<Reach>((resolve) => setTimeout(() => resolve(NO_ANSWER), REACH_WAIT_MS))])
          : undefined;
      if (!mounted.current) return;
      const { name, several } = connectionName(account, listed, reached);
      const yes = await confirmDisconnect(provider, account.id, name, account.method, several, {
        usersOf: (p, id) => here().hostingConnectionUsers(p, id),
        still: () => mounted.current,
        ...(reached && !Array.isArray(reached)
          ? { note: 'Cloudflare couldn’t say which accounts this reaches. Any others it reaches are disconnected with it.' }
          : {})
      });
      // Closed while the question was open: nothing is forgotten behind the author's back.
      if (!yes || !mounted.current) return;
      const release = holdTargetChange();
      try {
        const r = await here().hostingDisconnect(provider, account.id);
        if (!r.ok) return fail(r.message);
        letGo.current.add(account.id);
        // Said whether or not this is still shown: the author may have the app to remove at the host.
        if (r.warning) warnings[provider]({ message: `${name}: ${r.warning}`, revokeUrl: r.revokeUrl });
        if (!mounted.current) return;
        await refresh();
        if (!mounted.current) return;
        setSaid(`${name} is no longer connected.`);
        // The row is gone, and its button with it: focus that went with them goes to the list, not where it was moved to.
        requestAnimationFrame(() => {
          if (!document.activeElement || document.activeElement === document.body) panel.current?.focus();
        });
      } finally {
        release();
      }
    } catch {
      fail(`${host} could not be disconnected.`);
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const connected =
    read && 'connections' in read
      ? CLOUD_HOSTING_PROVIDERS.flatMap((provider) => {
          const accounts = read.connections.find((c) => c.provider === provider)?.accounts ?? [];
          return accounts.length ? [{ provider, accounts }] : [];
        })
      : null;

  const kept = read && 'connections' in read ? read.connections.flatMap((c) => c.accounts.map((a) => a.id)) : null;
  // Why a connection asked about is no longer kept: a sign-in Cloudflare ended, found as its accounts were asked for.
  const ended = kept
    ? [
        ...new Set(
          Object.entries(reach).flatMap(([id, r]) => (Array.isArray(r) || kept.includes(id) || letGo.current.has(id) ? [] : [r.problem]))
        )
      ]
    : [];

  return (
    <div className="settings-hosting" ref={panel} tabIndex={-1} data-testid="settings-hosting">
      <p className="field-hint settings-hosting-intro">
        Hosting accounts are saved on this computer, and any project can publish with them.
      </p>
      <span className="sr-only" role="status">
        {said}
      </span>
      {ended.map((why) => (
        <p key={why} className="field-hint settings-hosting-intro" role="status">
          {why}
        </p>
      ))}
      {!read ? (
        <span className="field-hint settings-git-status" role="status">
          <Spinner decorative /> Reading your accounts…
        </span>
      ) : 'problem' in read ? (
        <div className="settings-hosting-problem">
          <span className="field-error" role="alert">
            {read.problem}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => (setRead(null), void refresh())}>
            Try again
          </button>
        </div>
      ) : !connected!.length ? (
        publishable && onOpenPublish ? (
          <div className="settings-hosting-none">
            <p className="settings-aside" data-testid="settings-hosting-none">
              No hosting accounts are connected. Connect one in this project’s Publish dialog.
            </p>
            <button type="button" className="btn btn-sm" onClick={onOpenPublish}>
              Open Publish…
            </button>
          </div>
        ) : (
          <p className="settings-aside" data-testid="settings-hosting-none">
            No hosting accounts are connected. To connect one, open a project and choose Publish.
          </p>
        )
      ) : (
        connected!.map(({ provider, accounts }) => {
          const labels = accountLabels(accounts);
          const host = HOSTING_PROVIDER_LABELS[provider];
          return (
            <section key={provider} aria-labelledby={`settings-hosting-${provider}`}>
              <h3 className="settings-group-title" id={`settings-hosting-${provider}`}>
                <HostMark provider={provider} size={14} decorative /> {host}
              </h3>
              <ul className="settings-group settings-hosting-list">
                {accounts.map((account) => {
                  const reached = provider === 'cloudflare' ? reach[account.id] : undefined;
                  const listed = labels.get(account.id) ?? account.name;
                  const label = disconnectLabel(account.method);
                  const { name } = connectionName(account, listed, reached);
                  return (
                    <li key={account.id} className="settings-row settings-hosting-account" data-testid="settings-hosting-account">
                      <div className="settings-hosting-text">
                        <span className="settings-row-label">{name}</span>
                        <span className="field-hint">
                          {account.method === 'oauth' ? 'Signed in through the browser' : 'Connected with an API token'}
                        </span>
                        {provider === 'cloudflare' && reached === undefined && (
                          <span className="field-hint settings-git-status">
                            <Spinner decorative /> Checking which accounts it reaches…
                          </span>
                        )}
                        {reached && !Array.isArray(reached) && (
                          <span className="field-hint">{reached.problem} Only the account it was saved under is named.</span>
                        )}
                        {failed?.id === account.id && (
                          <span className="field-error" role="alert">
                            {failed.message}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`${label === 'Sign out' ? 'Sign out of' : label} ${name} at ${host}`}
                        aria-disabled={busy !== null || undefined}
                        onClick={() => void disconnect(provider, account, listed)}
                      >
                        {busy === account.id && <Spinner decorative />}
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
      {/* Kept under the list: the last account of a host may be the one that left something there. */}
      {CLOUD_HOSTING_PROVIDERS.map((p) => (
        <LeftAtHost key={p} provider={p} />
      ))}
    </div>
  );
}
