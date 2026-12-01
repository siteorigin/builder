/**
 * The accounts connected to one host (#2653): a freelancer's own and each client's, each by the name the host gives
 * it, with the one a host's controls list sites for, Connect another account, and Disconnect for the account shown.
 * Each host's panel (Cloudflare, Netlify, Vercel) shows them above its own controls, and lists, makes and chooses
 * sites with the account chosen here, so a site chosen names that account's connection.
 */
import { useId, useState } from 'react';
import { Info } from 'lucide-react';
import { accountLabels, anotherAccountSignInNote, connectedAccount, type HostingBinding, type HostingConnectedAccount, type HostingConnection, type HostingProviderId } from '@shared/hosting';

export interface HostAccount {
  /** Every account connected to the host, oldest first. */
  accounts: HostingConnectedAccount[];
  /** The account the host's controls work with: the one chosen, else the project's target's, else the latest. */
  account: HostingConnectedAccount | undefined;
  choose(id: string): void;
  /** An account disconnected here: never shown or used again, though the host's connection is not read again yet. */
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
  const accounts = connection.accounts.filter((a) => !gone.includes(a.id));
  const shown = { accounts };
  const account = connectedAccount(shown, chosen || undefined) ?? connectedAccount(shown, binding?.connectionId) ?? accounts.at(-1);
  return { accounts, account, choose: setChosen, forget: (id) => setGone((g) => [...g, id]), adding: adding && !!account, setAdding };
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
}

export function HostAccounts({ provider, host, boundId, disabled, onChoose, signIn = false }: Props) {
  const id = useId();
  const { accounts, account, adding } = host;
  if (!account) return null;
  const labels = accountLabels(accounts);
  // A browser sign-in to a host the browser is already signed in to gets that same account again (#2636): said wherever
  // the card offers one, or one of the accounts was signed in that way.
  const signedIn = signIn || accounts.some((a) => a.method === 'oauth');
  return (
    <div className="host-accounts" data-testid="host-accounts">
      {accounts.length > 1 && (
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
      {!adding ? (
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
            requestAnimationFrame(() => panel?.querySelector<HTMLElement>('.host-sign-in button, .host-panel-form input')?.focus());
          }}
        >
          {/* What the author does: another account is added by pasting its token (or, where offered, signing in). */}
          {signIn ? 'Add another account' : 'Paste a token for another account'}
        </button>
      ) : (
        <div className="host-accounts-adding">
          <span className="field-hint" id={`${id}-adding`}>
            {signIn ? 'Sign in or paste a token for the other account below.' : 'Paste a token for the other account below.'} {accounts.length === 1 ? `${labels.get(account.id)} stays connected.` : 'The accounts connected now stay connected.'}
          </span>
          {signedIn && (
            <p className="field-hint host-accounts-signin" data-testid="host-account-signin">
              <Info size={12} aria-hidden /> {anotherAccountSignInNote(provider)}
            </p>
          )}
          {/* Held while a change is under way: a sign-in waiting for the browser is called off with its own Cancel, whose answer the card still takes. */}
          <button type="button" className="link-btn" aria-describedby={`${id}-adding`} aria-disabled={disabled || undefined} onClick={() => !disabled && (host.setAdding(false), requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="host-account-add"]')?.focus()))}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** Who the account shown is, for a host's head line. */
export const connectedAs = (host: HostAccount): string => {
  const a = host.account;
  if (!a) return 'Not connected.';
  const name = accountLabels(host.accounts).get(a.id) ?? a.name;
  return host.accounts.length > 1 ? `Connected as ${name} · ${host.accounts.length} accounts` : `Connected as ${name}`;
};
