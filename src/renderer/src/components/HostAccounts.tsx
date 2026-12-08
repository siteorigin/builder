/**
 * The accounts connected to one host (#2653): a freelancer's own and each client's, each by the name the host gives
 * it, with the one a host's controls list sites for, Connect another account, and Disconnect for the account shown.
 * Each host's panel (Cloudflare, Netlify, Vercel) shows them above its own controls, and lists, makes and chooses
 * sites with the account chosen here, so a site chosen names that account's connection.
 */
import { useEffect, useId, useState } from 'react';
import { Info } from 'lucide-react';
import {
  accountLabels,
  anotherAccountSignInNote,
  connectedAccount,
  HOSTING_PROVIDER_LABELS,
  namesInWords,
  type HostingAccount,
  type HostingBinding,
  type HostingConnectedAccount,
  type HostingConnection,
  type HostingConnectionMethod,
  type HostingProviderId
} from '@shared/hosting';
import { api, confirmDialog } from '../store';
import { disconnectLabel } from './HostSignIn';

export interface HostAccount {
  /** Every account connected to the host, oldest first. */
  accounts: HostingConnectedAccount[];
  /** The account the host's controls work with: the one chosen, else the project's target's, else the latest. */
  account: HostingConnectedAccount | undefined;
  choose(id: string): void;
  /**
   * An account disconnected here: not shown or used until the host's connection is read again without it, or it is
   * chosen again, connected once more under the same ID (#4428).
   */
  forget(id: string): void;
  /** Connect another account is open: the host's token form shows, though an account is connected. */
  adding: boolean;
  setAdding(adding: boolean): void;
}

/** Which of `connection`'s accounts a host's controls work with, and whether another is being connected. */
export function useHostAccount(connection: HostingConnection, binding: Pick<HostingBinding, 'connectionId'> | null): HostAccount {
  const [chosen, setChosen] = useState('');
  const [adding, setAdding] = useState(false);
  const [gone, setGone] = useState<readonly string[]>([]);
  // Read back without one disconnected here, the connection says it is gone: one connected again later under the same
  // ID (#4428) is shown once more.
  const listed = connection.accounts.map((a) => a.id).join(' ');
  useEffect(() => {
    const ids = listed.split(' ');
    if (gone.some((id) => !ids.includes(id))) setGone((g) => g.filter((id) => ids.includes(id)));
  }, [listed, gone]);
  const accounts = connection.accounts.filter((a) => !gone.includes(a.id));
  const shown = { accounts };
  const account = connectedAccount(shown, chosen || undefined) ?? connectedAccount(shown, binding?.connectionId) ?? accounts.at(-1);
  const choose = (id: string) => {
    setChosen(id);
    // Chosen once it is connected again: shown, before the connection is read again.
    if (id) setGone((g) => (g.includes(id) ? g.filter((x) => x !== id) : g));
  };
  return { accounts, account, choose, forget: (id) => setGone((g) => [...g, id]), adding: adding && !!account, setAdding };
}

interface Props {
  provider: HostingProviderId;
  host: HostAccount;
  /** The connection the project's target publishes with, marked in the list. */
  boundId: string | undefined;
  /** Nothing may change: a publish, an export or a change of the host's own is under way. */
  disabled: boolean;
  /** Another account was chosen: the host's controls read its sites. */
  onChoose?(id: string): void;
  /** The host's card offers to sign in through the browser for another account (#2636), beside pasting a token. */
  signIn?: boolean;
  /**
   * Whether the connections are chosen here. Cloudflare's card chooses an account among all its tokens reach instead,
   * and only the way to connect another is shown here (#3080).
   */
  picker?: boolean;
  /** The id of the heading said while another account is added: the host's token form below is named by it (#3082). */
  headingId?: string;
  /** A refused token is being replaced: that account's, so no other is added meanwhile, though another may be chosen. */
  replacing?: boolean;
}

/** The heading said while another account is added to `provider` (#3082). */
export const addAccountHeading = (provider: HostingProviderId): string => `Add another ${HOSTING_PROVIDER_LABELS[provider]} account`;

/**
 * Stop adding another account (#3082): the form closes, and focus goes back to what opened it, in the same host's card.
 * With one account that is at the card's foot, with more under its head, so it is found once the card is drawn again.
 */
export function cancelAdding(host: HostAccount, from: Element | null | undefined): void {
  const panel = from?.closest('.host-panel');
  host.setAdding(false);
  requestAnimationFrame(() => panel?.querySelector<HTMLElement>('[data-testid="host-account-add"]')?.focus());
}

export function HostAccounts({
  provider,
  host,
  boundId,
  disabled,
  onChoose,
  signIn = false,
  picker = true,
  add = true,
  headingId,
  replacing = false
}: Props & {
  /** Add another account offered here: left out beside a picker at the top, as it waits at the foot (#3082). */ add?: boolean;
}) {
  const id = useId();
  const { accounts, account, adding } = host;
  if (!account) return null;
  const labels = accountLabels(accounts);
  // A browser sign-in to a host the browser is already signed in to gets that same account again (#2636): said wherever
  // the card offers one, or one of the accounts was signed in that way.
  const signedIn = signIn || accounts.some((a) => a.method === 'oauth');
  return (
    <div className="host-accounts" data-testid="host-accounts">
      {picker && accounts.length > 1 && (
        <div className="field host-accounts-field">
          <label htmlFor={`${id}-account`}>Connected account</label>
          <select
            id={`${id}-account`}
            className="select"
            data-testid="host-account-select"
            value={account.id}
            disabled={disabled || adding}
            onChange={(e) => {
              host.choose(e.target.value);
              onChoose?.(e.target.value);
            }}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {labels.get(a.id)}
                {a.id === boundId ? ' (this website publishes with it)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}
      {replacing || (!adding && !add) ? null : !adding ? (
        <button
          type="button"
          className="link-btn host-accounts-add"
          data-testid="host-account-add"
          aria-disabled={disabled || undefined}
          onClick={(e) => {
            if (disabled) return;
            const panel = e.currentTarget.closest('.host-panel');
            host.setAdding(true);
            // Into what opened: the browser sign-in where there is one, else the token field.
            requestAnimationFrame(() =>
              (
                panel?.querySelector<HTMLElement>('.host-sign-in button') ??
                panel?.querySelector<HTMLElement>('.host-panel-form .host-step-go.btn-primary') ??
                panel?.querySelector<HTMLElement>('.host-panel-form input')
              )?.focus()
            );
          }}
        >
          Add another account
        </button>
      ) : (
        // One heading for adding another account: the steps under it say how, with Cancel beside their action (#3082).
        <div className="host-accounts-adding">
          <p className="host-accounts-heading" id={headingId}>
            {addAccountHeading(provider)}
          </p>
          {signedIn && (
            <p className="field-hint host-accounts-signin" data-testid="host-account-signin">
              <Info size={12} aria-hidden /> <span>{anotherAccountSignInNote(provider)}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Who the account shown is, for a host's head line: never a count of the connections, which a host's own accounts are not (#3080). */
export const connectedAs = (host: HostAccount): string => {
  const a = host.account;
  if (!a) return 'Not connected.';
  return `Connected as ${accountLabels(host.accounts).get(a.id) ?? a.name}`;
};

/**
 * What Disconnect says before it forgets a connection (#3080): its projects keep their site, and ask for an account
 * unless the same one is connected again (#4428). `several`: the connection reaches more than one account, all named.
 */
export const disconnectQuestion = (several = false): string =>
  several
    ? 'Projects that publish with these accounts will ask for another account the next time you publish them, unless you connect them again.'
    : 'Projects that publish with this account will ask for another account the next time you publish them, unless you connect it again.';

/**
 * What Disconnect calls the connection it asks about: `listed`, its account's name as listed, or every account it reaches
 * when that is more than one (`reach`, as last read of a Cloudflare token), since all of them go with it (#4428).
 */
export function disconnectNames(
  reach: readonly Pick<HostingAccount, 'name'>[] | 'failed' | undefined,
  listed: string | undefined
): { name: string | undefined; several: boolean } {
  const several = Array.isArray(reach) && reach.length > 1;
  return { name: several ? namesInWords(reach.map((a) => a.name)) : listed, several };
}

/** How long Disconnect waits to learn which recent projects publish with the connection before it asks without them. */
const USERS_WAIT_MS = 1500;

let asking = false;

/**
 * Ask before forgetting the connection `connectionId` names at `provider` (#3080), naming the recent projects that
 * publish with it where the app knows them. `name` names every account it reaches, `several` when that is more than one
 * (#4428). Whether the author said to go ahead: Cancel, Escape, or a question already open (a second click) all say no.
 */
export async function confirmDisconnect(
  provider: HostingProviderId,
  connectionId: string | undefined,
  name: string | undefined,
  method: HostingConnectionMethod | null | undefined,
  several = false,
  {
    usersOf = (p, id) => api.project.hostingConnectionUsers(p, id),
    note,
    still = () => true
  }: {
    /** Where the recent projects are asked: App settings asks this computer whatever project is shown. */
    usersOf?: (provider: HostingProviderId, connectionId: string) => Promise<string[]>;
    /** Something more the author should know before they answer. */
    note?: string;
    /** Whether what asked is still on screen: gone while the projects were looked for, nothing is asked. */
    still?: () => boolean;
  } = {}
): Promise<boolean> {
  if (asking) return false;
  asking = true;
  try {
    const users = connectionId
      ? await Promise.race([
          Promise.resolve()
            .then(() => usersOf(provider, connectionId))
            .then((u) => (Array.isArray(u) ? u.filter((n): n is string => typeof n === 'string' && !!n) : []))
            .catch(() => [] as string[]),
          new Promise<string[]>((r) => setTimeout(() => r([]), USERS_WAIT_MS))
        ])
      : [];
    if (!still()) return false;
    const label = disconnectLabel(method);
    const what = name ?? HOSTING_PROVIDER_LABELS[provider];
    const details = [
      ...(note ? [{ kind: 'risk' as const, text: note }] : []),
      ...(users.length
        ? [
            {
              kind: 'risk' as const,
              text: `${users.length === 1 ? 'A recent project publishes' : 'Recent projects publish'} with it: ${users.join(', ')}.`
            }
          ]
        : [])
    ];
    const answer = await confirmDialog({
      title: method === 'oauth' ? `Sign out of ${what}?` : `Disconnect ${what}?`,
      body: disconnectQuestion(several),
      confirmLabel: label,
      cancelLabel: 'Cancel',
      tone: 'caution',
      icon: 'key',
      ...(details.length ? { details } : {})
    });
    return answer === true;
  } finally {
    asking = false;
  }
}
