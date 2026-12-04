/**
 * Signing in to a host through the system browser from its card in Publish to web (#2636): the card's main way to
 * connect when the main process says the host's browser sign-in is switched on (`HostingConnection.browserSignIn`),
 * with the card's pasted token kept beside it. While the browser is open the card says sign-in is waiting and offers
 * Cancel; where the browser leg cannot start (every loopback port taken, the host's sign-in service out of reach) it
 * says so and points at the token instead. Nothing secret ever reaches the renderer: the main process keeps the
 * sign-in, and the card is told only that it connected and to which accounts.
 *
 * A sign-in still waiting when the card goes (the dialog closed, another host or project shown) is called off, so no
 * listener is left waiting for a browser no card is watching.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert } from 'lucide-react';
import { HOSTING_PROVIDER_LABELS, namesInWords, type HostingConnectionMethod, type HostingConnectResult, type HostingPermissionNeed, type HostingProviderId, type HostingSignInRequest } from '@shared/hosting';
import { api } from '../store';
import { Spinner } from './ui';

/** How a card says its connection was made: through the browser, or with a pasted token. */
export const connectionMethodText = (method: HostingConnectionMethod | null | undefined): string => (method === 'oauth' ? 'Signed in through your browser' : method === 'token' ? 'Connected with an API token' : '');

/** What a sign-out the host was not told of left to say: `revokeUrl` is the host's page where the access is ended. */
export interface SignOutWarning {
  message: string;
  revokeUrl?: string;
}

// What signing out of each host said when the host could not be told to revoke the sign-in: kept here rather than by its
// card, so the author still reads it after showing another host, or reopening the dialog, until they next connect.
const signOutWarnings = new Map<HostingProviderId, SignOutWarning>();
const warningWatchers = new Set<() => void>();
const watchWarnings = (watcher: () => void) => {
  warningWatchers.add(watcher);
  return () => void warningWatchers.delete(watcher);
};

/**
 * The warning a host's card shows after a sign-out the host could not be told of, kept for the card's next drawing too.
 * Setting it works after the card has gone (a sign-out that answered after the dialog closed), and a card drawn since
 * shows it as it arrives; null clears it.
 */
export function useSignOutWarning(provider: HostingProviderId): [SignOutWarning | null, (warning: SignOutWarning | null) => void] {
  const warning = useSyncExternalStore(watchWarnings, () => signOutWarnings.get(provider) ?? null);
  const set = useCallback(
    (w: SignOutWarning | null) => {
      if (w) signOutWarnings.set(provider, w);
      else signOutWarnings.delete(provider);
      warningWatchers.forEach((watcher) => watcher());
    },
    [provider]
  );
  return [warning, set];
}

/** What a host's disconnect control is called: a browser sign-in is signed out of, a token disconnected. */
export const disconnectLabel = (method: HostingConnectionMethod | null | undefined): string => (method === 'oauth' ? 'Sign out' : 'Disconnect');

export interface HostSignInProps {
  provider: HostingProviderId;
  /** The card is changing something else (or the dialog holds it): no sign-in is started meanwhile. */
  disabled: boolean;
  /** The token is the way in now (sign-in could not be had): the sign-in is offered beside it, no longer first. */
  secondary?: boolean;
  /** Signed in and kept by the main process: what it said, as a connected token says it. */
  onSignedIn(r: Extract<HostingConnectResult, { ok: true }>): void;
  /** Whether a sign-in is waiting for the browser, for the card to say nothing else of connecting meanwhile. */
  onWaiting?(waiting: boolean): void;
  /** The browser leg could not start, or the sign-in failed: the card's token is the way to connect now. */
  onUseToken?(): void;
  /** Another account is being added and its token form isn't shown yet: Cancel stops adding it (#3082). */
  onCancel?(): void;
  /**
   * What the sign-in is for (#2637): the features the host is asked to allow, and the connection that is signed in
   * again to allow more, in its place. The main process turns features into the host's own permissions.
   */
  request?: HostingSignInRequest;
  /** The button's words, when it is not signing in for the first time (allowing more, say). */
  label?: string;
  /** What signing in gives away beyond publishing (`HostingConnection.browserSignInNotice`): said before the browser is opened. */
  notice?: string;
}

export function HostSignIn({ provider, disabled, secondary, onSignedIn, onWaiting, onUseToken, onCancel, request, label: buttonLabel, notice }: HostSignInProps) {
  const noticeId = useId();
  const label = HOSTING_PROVIDER_LABELS[provider];
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState('');
  // Another sign-in holds the browser (one started in another window, or one this card called off still winding down):
  // the author may call it off from here.
  const [other, setOther] = useState(false);
  // Each sign-in's number: the answer to one the card no longer waits on (called off, or the card gone) says nothing.
  const runs = useRef(0);
  const waitingNow = useRef(false);
  const callbacks = useRef({ onSignedIn, onWaiting, onUseToken });
  callbacks.current = { onSignedIn, onWaiting, onUseToken };
  const setWaitingBoth = (is: boolean) => {
    waitingNow.current = is;
    setWaiting(is);
    callbacks.current.onWaiting?.(is);
  };

  // The card going while the browser is open: the sign-in is called off, and its answer comes to nothing here.
  useEffect(
    () => () => {
      runs.current++;
      if (waitingNow.current) {
        waitingNow.current = false;
        callbacks.current.onWaiting?.(false);
        void api.project.hostingSignInCancel().catch(() => undefined);
      }
    },
    []
  );

  const start = async () => {
    if (disabled || waitingNow.current) return;
    const n = ++runs.current;
    setProblem('');
    setOther(false);
    setWaitingBoth(true);
    try {
      const r = await api.project.hostingSignIn(provider, request);
      if (n !== runs.current) return;
      setWaitingBoth(false);
      if (r.ok) return callbacks.current.onSignedIn(r);
      // Called off here, or by a token connected or a sign-out meanwhile: nothing more to say, nor of a Cancel retried.
      if (r.code === 'cancelled') return setProblem('');
      setProblem(r.message);
      if (r.code === 'busy') setOther(true);
      // Allowing more on a connection that stays as it was: a token is no answer to that.
      else if (!request?.connectionId) callbacks.current.onUseToken?.();
    } catch {
      if (n !== runs.current) return;
      setWaitingBoth(false);
      setProblem(`The sign-in to ${label} could not be started. ${request?.connectionId ? 'Try again.' : 'Connect with an API token instead.'}`);
      callbacks.current.onUseToken?.();
    }
  };

  const cancel = () => {
    if (!waitingNow.current) return;
    // Its answer (cancelled, or connected when the browser came back first) ends the wait.
    const n = runs.current;
    api.project.hostingSignInCancel().catch(() => {
      if (n === runs.current && waitingNow.current) setProblem(`The sign-in to ${label} could not be called off. Try Cancel again.`);
    });
  };

  /** Call off the other sign-in holding the browser, so this card's can be started. */
  const cancelOther = () => {
    setOther(false);
    setProblem('');
    void api.project.hostingSignInCancel().catch(() => undefined);
  };

  return (
    <div className="host-sign-in" data-testid={`${provider}-sign-in`}>
      {waiting ? (
        <div className="host-sign-in-waiting" role="status">
          <Spinner decorative />
          <span>Waiting for you to sign in to {label} in your browser…</span>
          <button type="button" className="btn btn-ghost" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="host-panel-actions">
          <button type="button" className={secondary ? 'btn' : 'btn btn-primary'} aria-disabled={disabled || undefined} aria-describedby={notice ? noticeId : undefined} onClick={() => void start()}>
            {buttonLabel ?? `Sign in with ${label}`}
          </button>
          <span className="host-sign-in-hint">Opens {label} in your browser.</span>
          {/* Signing in leads; the token steps are shown only once asked for (#2866). */}
          {!secondary && onUseToken && (
            <button type="button" className="link-btn host-sign-in-token" aria-disabled={disabled || undefined} onClick={() => !disabled && onUseToken()}>
              Paste a token instead
            </button>
          )}
          {/* Beside the action it calls off; once the token form is shown, its Cancel is beside Test and connect. */}
          {!secondary && onCancel && (
            <button type="button" className="btn btn-ghost" aria-disabled={disabled || undefined} onClick={() => !disabled && onCancel()}>
              Cancel
            </button>
          )}
        </div>
      )}
      {notice && (
        <p className="host-sign-in-hint" id={noticeId} data-testid={`${provider}-sign-in-notice`}>
          {notice}
        </p>
      )}
      {problem && (
        <p className="host-panel-problem" role="alert" data-testid={`${provider}-sign-in-problem`}>
          <CircleAlert size={12} aria-hidden /> {problem}
        </p>
      )}
      {other && !waiting && (
        <div className="host-panel-actions">
          <button type="button" className="btn btn-ghost" onClick={cancelOther}>
            Cancel the other sign-in
          </button>
        </div>
      )}
    </div>
  );
}

export interface HostAllowMoreProps {
  provider: HostingProviderId;
  /** What the sign-in lacks, as the main process said it: the feature, its permissions in the host's words, and the connection. */
  need: HostingPermissionNeed;
  disabled: boolean;
  /** Signed in again on the same connection, now allowing it. */
  onAllowed?(r: Extract<HostingConnectResult, { ok: true }>): void;
  /** Said in place of the action once it is allowed, when the author has something to do again (add the domain, say). */
  done?: string;
}

/**
 * Allowing what a browser sign-in lacks (#2637): signs in again on the same connection, asking for what it has and the
 * feature's permissions, with the sign-in's own waiting and Cancel. The connection keeps its ID, and stays as it was
 * when the author does not allow them.
 */
export function HostAllowMore({ provider, need, disabled, onAllowed, done }: HostAllowMoreProps) {
  const [allowed, setAllowed] = useState(false);
  if (allowed && done)
    return (
      <p className="host-panel-text" role="status" data-testid={`${provider}-allowed`}>
        {done}
      </p>
    );
  return (
    <HostSignIn
      provider={provider}
      disabled={disabled}
      secondary
      request={{ features: [need.feature], connectionId: need.connectionId }}
      label={`Allow ${namesInWords(need.permissions)}`}
      onSignedIn={(r) => {
        setAllowed(true);
        onAllowed?.(r);
      }}
    />
  );
}
