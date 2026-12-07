/**
 * A full site's environment variables on its host (#2526), in the Publish to web tab: each variable the site's code
 * reads (src/env-names.json), whether the host has it, and the way to set it there, to a value the author types or the
 * one the project's .env holds on this computer, one variable at a time and only when asked, and the way to remove one
 * the host has, once the author confirms it (#3202). A value is never shown once typed, and never comes back from the
 * main process: only whether each is set. A publish with one missing asks first (confirmMissing). Variables set or
 * removed from the dialog stay so whatever a publish comes to, and the dialog says which.
 *
 * A web server's Node.js app (#3342) has its variables set through the server's Node.js selector, where SiteOrigin
 * Builder sets the app up, and the app restarted after each change. Where it can't, the section names each variable the
 * site's code reads and says where the author sets it instead: in cPanel's Setup Node.js App, or here once the first
 * publish has set the app up.
 *
 * A static website reads no variable from its host: it has its public ones (#3041, names starting with PUBLIC_) built in
 * from .env on this computer as it is published. Its review is of those alone, here (`review: 'local'`): whether .env
 * gives each a value, and a publish with one missing asks first in the same way. They are set in API endpoints.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CircleCheck, Ellipsis, TriangleAlert } from 'lucide-react';
import {
  connectedAccount,
  ENV_VALUE_WARNING_TEXT,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  type HostingEnvSetup,
  type HostingEnvValueWarning,
  type HostingEnvVariable,
  type HostingPermissionNeed,
  type HostingProviderId,
  type HostingPublishMode,
  type HostingRemoveEnvResult,
  type HostingSetEnvRequest
} from '@shared/hosting';
import { isPublicEnvName } from '@shared/endpoint-env';
import { api, confirmDialog, useStore, withdrawConfirm } from '../store';
import { siteSectionShown } from '../lib/site-settings';
import type { HostingState } from './PublishPanel';
import { Tooltip } from '../components/Tooltip';
import { Disclosure } from '../components/Disclosure';
import { HostAllowMore } from '../components/HostSignIn';
import { Spinner, useMenu } from '../components/ui';
import { HostProblem, HostStatus } from './HostPanelParts';
import { readInFlight, type EnvReadFlight } from './env-reads';

/** Where a variable is set, as the dialog says it. */
export type EnvPlace = 'host' | 'local' | 'none';
export const envPlace = (v: Pick<HostingEnvVariable, 'host' | 'local'>): EnvPlace => (v.host ? 'host' : v.local ? 'local' : 'none');
export function envPlaceText(place: EnvPlace, host: string): string {
  return place === 'host' ? `Set on ${host}` : place === 'local' ? `Not on ${host} yet` : 'Not set anywhere';
}

/** A host's problem said beside its own Try again: the words the host's message ends with to say so are left out. */
const withoutTryAgain = (message: string): string => message.replace(/\s*Try again\.?$/, '');

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The publish warning for variables the host doesn't have: its title. */
export const missingTitle = (names: readonly string[], host: string): string =>
  names.length === 1 ? `${names[0]} isn’t set on ${host}` : `${names.length} variables aren’t set on ${host}`;

const was = (names: readonly string[]) => (names.length === 1 ? 'was' : 'were');
const stays = (names: readonly string[]) => (names.length === 1 ? 'stays' : 'stay');

/**
 * What the dialog says of the variables set on the host from it, and those removed from it (#3202), which a publish that
 * fails or is canceled leaves as they are.
 */
export function changedText(names: readonly string[], host: string, removed: readonly string[] = []): string {
  const set = names.length ? `${listNames(names)} ${was(names)} set on ${host} from this dialog, and ${stays(names)} as set.` : '';
  const gone = removed.length
    ? `${listNames(removed)} ${was(removed)} removed from ${host} from this dialog, and ${stays(removed)} removed.`
    : '';
  return [set, gone].filter(Boolean).join(' ');
}
/** The same, after a publish that didn't go live: the variables aren't put back, and a host may already serve them. */
export function keptText(names: readonly string[], host: string, removed: readonly string[] = []): string {
  const what = !removed.length ? 'set' : !names.length ? 'removed' : 'changed';
  const set = names.length ? `${listNames(names)} ${stays(names)} as set on ${host}` : '';
  const gone = removed.length ? `${listNames(removed)} ${stays(removed)} removed from ${host}` : '';
  return `The variables ${what} from this dialog aren’t undone: ${[set, gone].filter(Boolean).join(', and ')}.`;
}

/** When removing a variable reaches the live site, as the confirmation says it: a Worker is deployed again at once, and a web server's app restarted (#3342). */
export const removedWhen = (provider: HostingProviderId | undefined, host: string): string =>
  provider === 'cloudflare'
    ? 'Cloudflare deploys the Worker again without it straight away.'
    : provider === 'web-server'
      ? 'SiteOrigin Builder restarts the app without it straight away.'
      : `The live site stops getting it from ${host} the next time it is published.`;

/** When replacing a variable's value reaches the live site, as the confirmation says it, the way `removedWhen` does. */
export const replacedWhen = (provider: HostingProviderId | undefined, host: string): string =>
  provider === 'cloudflare'
    ? 'Cloudflare deploys the Worker again with the new value straight away.'
    : provider === 'web-server'
      ? 'SiteOrigin Builder restarts the app with the new value straight away.'
      : `The live site gets the new value from ${host} the next time it is published.`;

/** A host as the variables section names it: a web server by what it is to the author (#3342). */
export const envHostName = (provider: HostingProviderId): string =>
  provider === 'web-server' ? 'your web server' : HOSTING_PROVIDER_LABELS[provider];

/** The same at the start of a sentence. */
const startOf = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The app's own words for a host they don't name ("the host"), with its name: the section knows which host it is. */
export const hostNamed = (message: string, host: string): string =>
  message.replace(/^The host\b/, startOf(host)).replace(/\bthe host\b/g, host);

/** Words that name variables, each name set as the rows set it, so it reads as the same name. */
function NamedText({ text, names }: { text: string; names: readonly string[] }) {
  const known = names.filter(Boolean);
  if (!known.length) return <>{text}</>;
  const pattern = new RegExp(`\\b(${known.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`);
  return (
    <>
      {text.split(pattern).map((part, i) =>
        i % 2 ? (
          <code key={i} className="publish-env-inline-name">
            {part}
          </code>
        ) : (
          part
        )
      )}
    </>
  );
}

/** What the risk of each kind of development value is, as the question before sending one says it (#3203). */
const ENV_VALUE_RISK: Record<HostingEnvValueWarning, string> = {
  'test-key':
    'Payments and other calls the live site makes with a test key aren’t real, so it may seem to work while nothing is charged or sent.',
  sandbox: 'The live site would make its calls to the provider’s sandbox, not to your live account.',
  local: 'An address on this computer can’t be reached from the host, so an endpoint that uses it will fail on the live site.'
};

/**
 * What setting a variable came to: `sent`, the host has it; `failed`, it said why (in `failures`); `enter-value`, the
 * author chose to enter a value instead of sending the one in .env; `stopped`, nothing was asked or sent.
 */
export type EnvSetOutcome = 'sent' | 'failed' | 'enter-value' | 'stopped';

/**
 * Where the target's variables are reviewed: on its host, for a full site at a connected host that can read and set
 * them; on this computer, for a static website's public variables, which it has built in from .env here (#3041).
 */
export type EnvReview = 'host' | 'local';

/** Whether a variable is one the target would go out without, as `review` reads them. */
export const envMissing = (review: EnvReview, v: Pick<HostingEnvVariable, 'host' | 'local'>): boolean =>
  review === 'host' ? !v.host : !v.local;

export interface HostingEnvState {
  /** The target's variables can be reviewed from here: `review` says where. */
  active: boolean;
  review: EnvReview | null;
  host: string;
  /** The variables as last read: null until read, or when they couldn't be. A local review's are never on the host. */
  variables: HostingEnvVariable[] | null;
  /**
   * Where the host can't be asked about them (a web server's app, #3342): the names the site's code reads, and where the
   * author sets them instead. Null otherwise.
   */
  setup: { at: HostingEnvSetup; names: string[] } | null;
  /** The host the target is at, for what is said of it there. */
  provider: HostingProviderId | undefined;
  /** Why they couldn't be read. */
  problem: string;
  /** Read again at the author's word (Try again), and not answered yet. */
  reading?: boolean;
  /**
   * A read of them under way, whatever asked for it (#4729): the window coming back into focus, a change made here, a
   * publish's own check. What the rows say is the last read's until it answers, so they say it is being checked.
   */
  checking?: boolean;
  /** What a browser sign-in lacks to read them (#2637), when that is why. */
  need: HostingPermissionNeed | null;
  /** The variable being set on, or removed from (`removing`), the host now. */
  saving: string | null;
  removing: boolean;
  /** The variables set on the host from this dialog, for this target, in the order they were set. */
  changed: string[];
  /** The variables removed from the host from this dialog, for this target: each one's last change from it. */
  removed: string[];
  /** What setting each variable last came to, when it failed: the host's remedy where its adapter gave one. */
  failures: Record<string, string>;
  /** Each variable's word that its change is saved but may not be in use yet (a web server's app not restarted, #3342). */
  notices: Record<string, string>;
  /** The one variable whose value is being typed: one field is open at a time. */
  editing: string | null;
  /** Open (`on`) or close the field for `name`; closing another's leaves it as it is. */
  setEditing(name: string, on: boolean): void;
  /** Whether the open field for `name` holds a value not sent yet, so a publish can say it went without it. */
  noteDraft(name: string, typed: boolean): void;
  refresh(): void;
  /**
   * Set one variable on the host. A value sent from .env that looks like one for development (#3203) is sent only once
   * the author says to send it anyway; they may choose to enter a different value instead.
   */
  set(request: { name: string } & ({ source: 'entered'; value: string } | { source: 'local' })): Promise<EnvSetOutcome>;
  /** Ask the author to confirm removing `name` from the host, then remove it: true once the host no longer has it. */
  remove(name: string): Promise<boolean>;
  /** Forget what the last change of `name` came to: the author is giving it another value, so it is no longer what the field holds. */
  clearFailure(name: string): void;
  /**
   * Asked just before a publish, once its edits are saved: read again, and if the host lacks any variable, ask the
   * author whether to go ahead. True to publish.
   */
  confirmMissing(bindingId: string): Promise<boolean>;
}

/** Where `binding`'s variables can be reviewed from here, the way the website goes out being `mode`, or null when nowhere. */
function reviewable(
  hosting: Pick<HostingState, 'connections' | 'refused'>,
  binding: HostingBinding | null,
  mode: HostingPublishMode
): EnvReview | null {
  if (!binding || binding.mode !== mode) return null;
  // A static website's public variables are this computer's, whatever its host can do (#3041).
  if (mode === 'static') return 'local';
  const c = hosting.connections?.find((x) => x.provider === binding.provider);
  // A web server's app is signed in to with the password or key kept for its target, not an account (#3342).
  const connected = binding.provider === 'web-server' ? !!binding.server : !!connectedAccount(c, binding.connectionId);
  return c?.available && connected && !hosting.refused.includes(binding.provider) && c.capabilities.targets[binding.kind]?.env
    ? 'host'
    : null;
}

/** What reading the variables comes to, the host's or this computer's, in one shape: the names alone where the host can't be asked. */
type EnvRead =
  | { ok: true; variables: HostingEnvVariable[] }
  | { ok: true; setup: HostingEnvSetup; names: string[] }
  | { ok: false; message?: string; code?: string; permission?: HostingPermissionNeed };

/** The variables of the target `at` names (`opening` and binding), read where `review` says. */
async function readEnv(review: EnvReview, at: string): Promise<EnvRead | null> {
  const opening = at.slice(0, at.indexOf('\n'));
  const bindingId = at.slice(at.indexOf('\n') + 1);
  try {
    if (review === 'host') return await api.project.hostingEnv(bindingId);
    const r = await api.project.publicEnv(opening);
    return r.ok ? { ok: true, variables: r.variables.map((v) => ({ name: v.name, host: false, local: v.local })) } : r;
  } catch {
    return null;
  }
}

let warnings = 0;

/**
 * The open project's variables on its target (`hosting.binding`), for the dialog opened on `opening`. Everything that
 * comes back is checked against the project and target it was asked for: an answer for another, or one asked before
 * a variable was set since, changes nothing here.
 */
export function useHostingEnv(opening: string | undefined, hosting: HostingState, mode: HostingPublishMode): HostingEnvState {
  const binding = hosting.binding;
  const review = reviewable(hosting, binding, mode);
  const active = review !== null;
  // Read again from the start when the review moves from the host to this computer, or back.
  const key = review && opening && binding ? `${opening}\n${binding.id}` : '';
  // A web server's sign-in, accepted identity or app changed under the same target (#3342): FTPS in place of SFTP, say.
  // What was read over the one before is another connection's, so it is read again from the start.
  const connection = binding?.server ? JSON.stringify([binding.server, binding.app ?? null]) : '';
  const reviewNow = useRef(review);
  reviewNow.current = review;
  // What the variables set from this dialog are kept for: the project and its target, whether or not they can be read
  // now (a token refused since, say), so a publish's outcome can still name them.
  const scope = opening && binding ? `${opening}\n${binding.id}` : '';
  const host = binding ? envHostName(binding.provider) : '';
  const provider = binding?.provider;
  const [variables, setVariables] = useState<HostingEnvVariable[] | null>(null);
  const [setup, setSetup] = useState<HostingEnvState['setup']>(null);
  // The variables as last read, for a question answered after a read since.
  const latest = useRef(variables);
  latest.current = variables;
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  // The number of the read under way, or 0: each read clears only its own, so one overtaken by a later read leaves that
  // one's mark (#4729).
  const [checking, setChecking] = useState(0);
  const startChecking = useCallback((n: number) => setChecking(n), []);
  const doneChecking = useCallback((n: number) => setChecking((c) => (c === n ? 0 : c)), []);
  const [need, setNeed] = useState<HostingPermissionNeed | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  // Each variable's last change from this dialog: set, or removed.
  const [changed, setChanged] = useState<{ key: string; names: string[]; removed: string[] }>({ key: '', names: [], removed: [] });
  const [failures, setFailures] = useState<Record<string, string>>({});
  const clearFailure = useCallback((name: string) => setFailures(({ [name]: _gone, ...rest }) => rest), []);
  // Each row's word that its change is saved but the app may not have restarted (a web server's, #3342): taken back
  // once a later change restarts the app, as that runs every variable saved before it too.
  // Said beside the row as a note, not a failure: the value was saved.
  const [notices, setNotices] = useState<Record<string, string>>({});
  const restartSaid = useCallback((name: string, notice: string | undefined) => {
    if (notice) setNotices((n) => ({ ...n, [name]: notice }));
    else setNotices({});
  }, []);
  const [editing, setEditingName] = useState<string | null>(null);
  const setEditing = useCallback((name: string, on: boolean) => setEditingName((now) => (on ? name : now === name ? null : now)), []);
  // The variable whose open field holds a value not sent yet, and the one that did as a publish started: the publish's
  // question names it, as the field closes when it starts.
  const draft = useRef<string | null>(null);
  const draftAtPublish = useRef<string | null>(null);
  const noteDraft = useCallback((name: string, typed: boolean) => {
    if (typed) draft.current = name;
    else if (draft.current === name) draft.current = null;
  }, []);
  // Before the rows close their fields for it (theirs is a passive effect).
  useLayoutEffect(() => {
    if (hosting.busy) draftAtPublish.current = draft.current;
  }, [hosting.busy]);
  const live = useRef(key);
  live.current = key;
  const scoped = useRef(scope);
  scoped.current = scope;
  // False once the dialog goes: a read or a question still on its way then asks nothing.
  // Marked as the dialog's layout goes, before an answer still on its way can be read as one for a dialog still there.
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const stopping = useRef(hosting.stopping);
  stopping.current = hosting.stopping;
  // A target being chosen in place of this one: nothing is sent to the one going.
  const held = useRef(hosting.held);
  held.current = hosting.held;
  // Each read's number: one asked before a later read, or before a variable was set since, is dropped.
  const reads = useRef(0);
  // The refresh still on its way, so a further trigger for the same target and connection joins it (#4242).
  const flight = useRef<EnvReadFlight | null>(null);
  const connectionNow = useRef(connection);
  connectionNow.current = connection;
  const savingNow = useRef<string | null>(null);
  const busy = useRef(hosting.busy);
  busy.current = hosting.busy;
  // The publish warning on screen, taken back unanswered when the dialog goes or the target changes.
  const asking = useRef<string | null>(null);
  // The same, for a removal being confirmed.
  const askingRemove = useRef<string | null>(null);
  // The question about a development value in .env (#3203), taken back the same way, or as a publish starts.
  const valueAsking = useRef<string | null>(null);

  const apply = useCallback((at: string, n: number, r: EnvRead | null) => {
    if (n !== reads.current || live.current !== at) return false;
    if (r?.ok === true && 'setup' in r && Array.isArray(r.names)) {
      setVariables(null);
      setSetup({ at: r.setup, names: r.names });
      setProblem('');
      setNeed(null);
      // No app of the site's there to hold them (a web server's deleted in cPanel, #4729): nothing set or removed from
      // here is said to stay so. Where the host can't be asked at all (cPanel), nothing was found either way.
      if (r.setup === 'publish-first') setChanged((c) => (c.key === at ? { key: at, names: [], removed: [] } : c));
    } else if (r?.ok === true && 'variables' in r && Array.isArray(r.variables)) {
      const read = r.variables;
      setVariables(read);
      setSetup(null);
      setProblem('');
      setNeed(null);
      // What was set or removed from here and the host has otherwise now (changed outside SiteOrigin Builder, #4729)
      // is no longer said to stay so. One the read doesn't list is left as it is.
      const has = (name: string, host: boolean) => read.some((v) => v.name === name && v.host === host);
      setChanged((c) =>
        c.key === at && (c.names.some((name) => has(name, false)) || c.removed.some((name) => has(name, true)))
          ? { key: at, names: c.names.filter((name) => !has(name, false)), removed: c.removed.filter((name) => !has(name, true)) }
          : c
      );
    } else {
      setProblem(
        (r && !r.ok && typeof r.message === 'string' && r.message) ||
          (reviewNow.current === 'local'
            ? 'The site’s public variables could not be read.'
            : 'The variables on the host could not be read.')
      );
      setNeed(r && !r.ok && r.code === 'permission-required' && r.permission ? r.permission : null);
    }
    return true;
  }, []);

  const refresh = useCallback(
    (joining = false) => {
      const at = live.current;
      // Not while a publish checks them itself: its read is the one its warning goes by.
      if (!at || busy.current) return;
      const kind = reviewNow.current;
      if (!kind) return;
      // A trigger nobody asked for (the window regaining focus) joins a read already on its way for this target and
      // connection (#4242): a second one would sign in to the host again while the first is still running. A request
      // (Try again, a change made here, a restart) always reads afresh.
      const sig = `${kind}\n${at}\n${connectionNow.current}`;
      if (joining && readInFlight(flight.current, reads.current, sig, Date.now())) return;
      const n = ++reads.current;
      const mine = { sig, n, at: Date.now() };
      flight.current = mine;
      if (!joining) setReading(true);
      startChecking(n);
      void readEnv(kind, at).then((r) => {
        if (flight.current === mine) flight.current = null;
        if (n === reads.current) setReading(false);
        doneChecking(n);
        return apply(at, n, r);
      });
    },
    [apply, startChecking, doneChecking]
  );

  // A new target or project starts again: nothing it said of another is kept.
  useEffect(() => {
    setChecking(0);
    setVariables(null);
    setSetup(null);
    setProblem('');
    setFailures({});
    setNotices({});
    setEditingName(null);
    if (key) refresh();
    return () => void reads.current++;
  }, [key, review, refresh, connection]);

  // Read again as the app comes back into focus: the .env edited in another editor, or the host's own settings.
  useEffect(() => {
    if (!key) return;
    const again = () => {
      if (!savingNow.current && !busy.current) refresh(true);
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [key, refresh]);

  // Asked for again while open (#4729), as a dialog opened afresh reads them: afresh, never joining a read that may
  // have been asked before. A change being made or a publish reads them itself once it is done.
  const askedAgain = useStore((s) => s.publishAskedAgain);
  const askedSeen = useRef(askedAgain);
  useEffect(() => {
    if (askedAgain === askedSeen.current) return;
    askedSeen.current = askedAgain;
    if (key && !savingNow.current && !busy.current) refresh();
  }, [askedAgain, key, refresh]);

  const set = useCallback(
    async (request: { name: string } & ({ source: 'entered'; value: string } | { source: 'local' })): Promise<EnvSetOutcome> => {
      const at = live.current;
      const within = scoped.current;
      // Only a host's variables are set from here: a static website's are set in API endpoints.
      if (!at || reviewNow.current !== 'host' || savingNow.current || busy.current) return 'stopped';
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const { name } = request;
      savingNow.current = name;
      setSaving(name);
      setFailures(({ [name]: _gone, ...rest }) => rest);
      setNotices(({ [name]: _gone, ...rest }) => rest);
      // A read still on its way was asked before this: it would bring the variable as it was.
      reads.current++;
      // Still the dialog, target and moment it was asked in: nothing is asked or sent once any of them goes.
      const here = () => mounted.current && live.current === at && !busy.current && !stopping.current && !held.current;
      try {
        let asked: HostingSetEnvRequest =
          request.source === 'entered'
            ? { bindingId, name, source: 'entered', value: request.value }
            : { bindingId, name, source: 'local' };
        for (;;) {
          const r = await api.project
            .hostingSetEnv(asked)
            .catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be set on the host.` }));
          // A value in .env that looks like one for development: nothing was sent, and the author says whether to send it.
          if (!r.ok && r.code === 'dev-value' && asked.source === 'local') {
            if (!here()) return 'stopped';
            const said = Object.hasOwn(ENV_VALUE_WARNING_TEXT, r.warning) ? ENV_VALUE_WARNING_TEXT[r.warning] : null;
            const ask = `publish-env-value-${++warnings}`;
            valueAsking.current = ask;
            const answer = await confirmDialog({
              title: said ? `${name} ${said}` : r.message,
              body: `The value of ${name} in .env on this computer may be meant for development, not the live site. Send it to ${host} anyway, or enter a different value for ${host} to use.`,
              subject: name,
              details: said ? [{ kind: 'risk', text: ENV_VALUE_RISK[r.warning] }] : [],
              confirmLabel: 'Send anyway',
              cancelLabel: 'Enter a different value',
              tone: 'caution',
              icon: 'warning',
              key: ask
            });
            if (valueAsking.current === ask) valueAsking.current = null;
            if (!here()) return 'stopped';
            if (answer !== true) return answer === false ? 'enter-value' : 'stopped';
            asked = { bindingId, name, source: 'local', allow: r.confirm };
            // A read asked while the question was open would bring the variable as it was.
            reads.current++;
            continue;
          }
          // Set on the target, whatever the dialog shows now: it is said for as long as that target is the project's.
          if (r.ok && mounted.current)
            setChanged((c) => {
              const names = c.key === within ? c.names : [];
              return {
                key: within,
                names: names.includes(name) ? names : [...names, name],
                removed: c.key === within ? c.removed.filter((n) => n !== name) : []
              };
            });
          // One the host may or may not have set is no longer said to stay removed.
          if (!r.ok && r.code === 'outcome-unknown' && mounted.current)
            setChanged((c) => (c.key === within ? { ...c, removed: c.removed.filter((n) => n !== name) } : c));
          if (live.current !== at) return 'stopped';
          if (r.ok) {
            setVariables((now) => now?.map((v) => (v.name === name ? { ...v, host: true } : v)) ?? now);
            // Set, but maybe not in use yet (a web server's app whose restart wasn't confirmed): what to do about it.
            restartSaid(name, r.notice);
          } else setFailures((f) => ({ ...f, [name]: r.message || `${name} could not be set on ${host}.` }));
          // What the host has now, whatever came of it: one that may or may not have taken the value says so itself.
          refresh();
          return r.ok ? 'sent' : 'failed';
        }
      } finally {
        if (savingNow.current === name) {
          savingNow.current = null;
          setSaving(null);
        }
      }
    },
    [refresh, host, restartSaid]
  );

  const remove = useCallback(
    async (name: string): Promise<boolean> => {
      const at = live.current;
      const within = scoped.current;
      // Only a host's variables are removed from here: a static website's are this computer's, set in API endpoints.
      if (!at || reviewNow.current !== 'host' || savingNow.current || busy.current || askingRemove.current) return false;
      const variable = latest.current?.find((v) => v.name === name);
      if (!variable?.host) return false;
      const ask = `publish-env-remove-${++warnings}`;
      askingRemove.current = ask;
      const answer = await confirmDialog({
        title: `Remove ${name} from ${host}?`,
        body: `Live endpoints that read ${name} may stop working until it is set again.`,
        subject: name,
        details: [
          { kind: 'risk', text: removedWhen(provider, host) },
          { kind: 'final', text: `SiteOrigin Builder doesn’t keep its value: to put it back, set it again.` },
          ...(variable.local ? [{ kind: 'keep' as const, text: `Its value in .env on this computer stays as it is.` }] : [])
        ],
        confirmLabel: 'Remove variable',
        cancelLabel: 'Cancel',
        tone: 'danger',
        icon: 'delete',
        key: ask
      });
      if (askingRemove.current === ask) askingRemove.current = null;
      // Answered for this target, with nothing else under way since, and the host still having it as last read:
      // anything else asks nothing of the host.
      if (
        answer !== true ||
        !mounted.current ||
        live.current !== at ||
        reviewNow.current !== 'host' ||
        savingNow.current ||
        busy.current ||
        stopping.current
      )
        return false;
      if (!latest.current?.some((v) => v.name === name && v.host)) return false;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      savingNow.current = name;
      setSaving(name);
      setRemoving(true);
      setFailures(({ [name]: _gone, ...rest }) => rest);
      // A read still on its way was asked before this: it would bring the variable as it was.
      reads.current++;
      try {
        const r: HostingRemoveEnvResult = await api.project
          .hostingRemoveEnv({ bindingId, name })
          .catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be removed from the host.` }));
        if (r.ok && mounted.current)
          setChanged((c) => {
            const removed = c.key === within ? c.removed : [];
            return {
              key: within,
              names: c.key === within ? c.names.filter((n) => n !== name) : [],
              removed: removed.includes(name) ? removed : [...removed, name]
            };
          });
        // One the host may or may not have removed is no longer said to stay as set.
        if (!r.ok && r.code === 'outcome-unknown' && mounted.current)
          setChanged((c) => (c.key === within ? { ...c, names: c.names.filter((n) => n !== name) } : c));
        if (live.current !== at) return false;
        if (r.ok) {
          setVariables((now) => now?.map((v) => (v.name === name ? { ...v, host: false } : v)) ?? now);
          restartSaid(name, r.notice);
        } else setFailures((f) => ({ ...f, [name]: r.message || `${name} could not be removed from ${host}.` }));
        // What the host has now, whatever came of it.
        refresh();
        return r.ok;
      } finally {
        if (savingNow.current === name) {
          savingNow.current = null;
          setSaving(null);
          setRemoving(false);
        }
      }
    },
    [refresh, host, provider, restartSaid]
  );

  const confirmMissing = useCallback(
    async (bindingId: string): Promise<boolean> => {
      const at = live.current;
      const kind = reviewNow.current;
      // Nothing to review: a host that can't read them here, or a target that isn't this one (main refuses it).
      if (!at || !kind) return true;
      if (at.slice(at.indexOf('\n') + 1) !== bindingId) return false;
      // A value typed in a field as the publish started was never sent: said, so going ahead without it is a choice.
      const unsent = draftAtPublish.current;
      draftAtPublish.current = null;
      // Only this read's answer decides; one overtaken by another read is asked again, once.
      let r: EnvRead | null = null;
      for (let tries = 0; tries < 2; tries++) {
        const n = ++reads.current;
        startChecking(n);
        r = await readEnv(kind, at);
        doneChecking(n);
        if (apply(at, n, r)) break;
        r = null;
        if (!mounted.current || stopping.current || live.current !== at) break;
      }
      // Called off, closed, or another target meanwhile: nothing is asked, and nothing goes out.
      if (!mounted.current || stopping.current || live.current !== at || reviewNow.current !== kind) return false;
      // Names alone, where the host can't be asked (#3342): the section says where to set them, and nothing could be checked to ask about.
      if (r?.ok && 'setup' in r) return true;
      const ask = `publish-env-${++warnings}`;
      asking.current = ask;
      if (kind === 'local') return confirmLocal(r, ask, () => live.current === at);
      if (!r || !r.ok) {
        const answer = await confirmDialog({
          title: `${startOf(host)} couldn’t say which variables are set`,
          body: `${(r && r.message) || 'The variables on the host could not be read.'} Publish anyway, or check them first.`,
          details: [{ kind: 'risk', text: 'Code that reads a variable the host doesn’t have may fail on the live site.' }],
          confirmLabel: 'Publish anyway',
          cancelLabel: 'Check variables',
          tone: 'caution',
          icon: 'warning',
          key: ask
        });
        return answer === true && live.current === at;
      }
      const read = 'variables' in r ? r.variables : [];
      const missing = read.filter((v) => envMissing('host', v)).map((v) => v.name);
      const typed = unsent && read.some((v) => v.name === unsent) ? unsent : null;
      if (!missing.length && !typed) return true;
      if (!missing.length && typed) {
        // Set on the host already: the new value typed for it is what didn't go.
        const answer = await confirmDialog({
          title: `The new value for ${typed} wasn’t saved`,
          body: `It was typed but not saved on ${host}, so ${host} still has the value it had. Publish with that one, or go back and save the new one first.`,
          subject: typed,
          details: [{ kind: 'note', text: 'Typed values aren’t kept once publishing starts: enter it again to save it.' }],
          confirmLabel: 'Publish anyway',
          cancelLabel: 'Review variables',
          tone: 'caution',
          icon: 'warning',
          key: ask
        });
        return answer === true && live.current === at;
      }
      const answer = await confirmDialog({
        title: missingTitle(missing, host),
        body: `The site’s code reads ${missing.length === 1 ? 'it' : 'them'}, so code that uses ${missing.length === 1 ? 'it' : 'one'} may fail on the live site until ${missing.length === 1 ? 'it is' : 'they are'} set.`,
        subject: missing.join(', '),
        details: [
          ...(typed && missing.includes(typed)
            ? [{ kind: 'note' as const, text: `The value typed for ${typed} wasn’t saved, so it wasn’t sent.` }]
            : []),
          {
            kind: 'note',
            text: `Set ${missing.length === 1 ? 'it' : 'them'} under Variables on ${host} in Publish to web, then publish. Or publish now and set ${missing.length === 1 ? 'it' : 'them'} later.`
          }
        ],
        confirmLabel: 'Publish anyway',
        cancelLabel: 'Review variables',
        tone: 'caution',
        icon: 'warning',
        key: ask
      });
      return answer === true && live.current === at;
    },
    [apply, host, startChecking, doneChecking]
  );

  // A question still open when the dialog goes, or the target changes, is taken back unanswered.
  useEffect(
    () => () => {
      if (asking.current) withdrawConfirm(asking.current);
      asking.current = null;
      if (askingRemove.current) withdrawConfirm(askingRemove.current);
      askingRemove.current = null;
    },
    [key]
  );
  // So is one about a value in .env, and as a publish starts or is called off, or another target is being chosen.
  useEffect(
    () => () => {
      if (valueAsking.current) withdrawConfirm(valueAsking.current);
      valueAsking.current = null;
    },
    [key, hosting.busy, hosting.stopping, hosting.held]
  );

  const ours = !!scope && changed.key === scope;
  return {
    reading: active && reading,
    checking: active && checking !== 0,
    active,
    review,
    host,
    provider,
    variables: active ? variables : null,
    setup: active ? setup : null,
    problem: active ? problem : '',
    need: active && problem ? need : null,
    saving,
    removing: !!saving && removing,
    changed: ours ? changed.names : [],
    removed: ours ? changed.removed : [],
    failures: active ? failures : {},
    notices: active ? notices : {},
    editing: active ? editing : null,
    setEditing,
    noteDraft,
    refresh,
    set,
    remove,
    clearFailure,
    confirmMissing
  };
}

/** Where a static website's public variables are set, said so it can be found: API endpoints shows with Developer mode on. */
const endpointsPlace = (shown: boolean): string =>
  shown ? 'Site settings › API endpoints' : 'Site settings › API endpoints, with Developer mode on';

/**
 * Before a static website is published (#3041): its public variables as just read (`r`), and if .env on this computer
 * gives one no value, whether the author goes ahead. True to publish while `still()` holds. Ones that couldn't be read
 * ask nothing: the build reads them again from the same .env, and says why it can't if it still can't, so going ahead
 * anyway is no choice to offer; the dialog's section says what went wrong meanwhile.
 */
async function confirmLocal(r: EnvRead | null, key: string, still: () => boolean): Promise<boolean> {
  if (!r || !r.ok || !('variables' in r)) return still();
  const missing = r.variables.filter((v) => envMissing('local', v)).map((v) => v.name);
  if (!missing.length) return true;
  const one = missing.length === 1;
  const answer = await confirmDialog({
    title: localMissingTitle(missing),
    body: `The site’s code reads ${one ? 'it' : 'them'} in the browser, and a static website has ${one ? 'it' : 'them'} built in from .env on this computer, so the website would go out without ${one ? 'it' : 'them'}.`,
    subject: missing.join(', '),
    details: [
      {
        kind: 'note',
        text: `Set ${one ? 'it' : 'them'} in ${endpointsPlace(siteSectionShown('site-endpoints'))}, then publish. Or publish now, and publish again once ${one ? 'it is' : 'they are'} set.`
      }
    ],
    confirmLabel: 'Publish anyway',
    cancelLabel: 'Review variables',
    tone: 'caution',
    icon: 'warning',
    key
  });
  return answer === true && still();
}

/** The publish warning for a static website's public variables with no value on this computer: its title. */
export const localMissingTitle = (names: readonly string[]): string =>
  names.length === 1 ? `${names[0]} has no value on this computer` : `${names.length} public variables have no value on this computer`;

/**
 * Where a variable is set, in words with their mark: a value the host lacks is what to look for, so it is drawn louder.
 * While the host is being read again (`checking`, #4729), the last read's answer may be gone, so it says that instead.
 */
function EnvPlaceLine({ place, host, also, checking }: { place: EnvPlace; host: string; also?: string; checking?: boolean }) {
  if (checking)
    return (
      <span className="publish-env-place is-checking" data-testid="publish-env-place">
        <Spinner decorative />
        <span>Checking…</span>
      </span>
    );
  return (
    <span className={`publish-env-place is-${place}`} data-testid="publish-env-place">
      {place === 'host' ? <CircleCheck aria-hidden /> : <TriangleAlert aria-hidden />}
      <span>
        {envPlaceText(place, host)}
        {also && <span className="faint"> and {also}</span>}
      </span>
    </span>
  );
}

/**
 * One variable: where it is set, and what can be done about it. One the host lacks shows how to give it one (send the
 * value in .env, or type one); one the host has keeps replacing and removing it in a menu, so the rows that need
 * something are the ones with buttons.
 */
function EnvRow({
  variable,
  env,
  disabled,
  held = false
}: {
  variable: HostingEnvVariable;
  env: HostingEnvState;
  disabled: boolean;
  /** The host couldn't be read just now: an open field keeps what is typed, and nothing is sent until it can. */
  held?: boolean;
}) {
  const ids = useId();
  // One field open at a time, across the rows: opening another closes this one.
  const editing = env.editing === variable.name;
  const { setEditing: setOpen, noteDraft } = env;
  const setEditing = (on: boolean) => setOpen(variable.name, on);
  const [value, setValue] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const place = envPlace(variable);
  const saving = env.saving === variable.name && !env.removing;
  const removing = env.saving === variable.name && env.removing;
  const off = disabled || held || !!env.saving;
  // The row's buttons are beside it: the host's own "Try again." would only repeat them. Said with the host's name.
  const failure = env.failures[variable.name] ? hostNamed(withoutTryAgain(env.failures[variable.name]), env.host) : '';
  // Saved, but maybe not in use yet: a note, not a failure.
  const notice = failure ? '' : (env.notices[variable.name] ?? '');
  // What the row's last change came to, announced (its words don't change when the same variable is set again).
  const [said, setSaid] = useState('');
  // The row's own control that keeps the focus when another goes: Set value where the host lacks it, its menu where it has it.
  const opener = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const reopen = useRef(false);
  const menu = useMenu();
  // Nothing typed is kept once the row closes, and it closes as a publish starts: the field is never left holding it.
  useEffect(() => {
    if (!editing) {
      setValue('');
      if (reopen.current) opener.current?.focus();
      reopen.current = false;
    } else field.current?.focus();
  }, [editing]);
  // A publish starting closes it; another row's change being saved only holds it, with what is typed, until it is done.
  useEffect(() => {
    if (disabled && !saving && !env.saving) setOpen(variable.name, false);
  }, [disabled, saving, env.saving, setOpen, variable.name]);
  // Whether a value typed here is still to be sent, for a publish to say so.
  useEffect(() => {
    noteDraft(variable.name, editing && !!value);
    return () => noteDraft(variable.name, false);
  }, [editing, value, noteDraft, variable.name]);
  /** Close the field; given up on (Cancel, Escape), what its last save came to goes with it. */
  const close = (cancelled = false) => {
    reopen.current = true;
    if (cancelled) env.clearFailure(variable.name);
    setEditing(false);
  };
  // Focus that went with a button the row no longer has while it worked (sent, failed, removed) comes back to the row:
  // to Send again after a send that failed, else to the row's own control.
  const sendButton = useRef<HTMLButtonElement>(null);
  // While the row works, its buttons give way to what it is doing: focus that was on them waits there meanwhile.
  const working = useRef<HTMLSpanElement>(null);
  const busyNow = env.saving === variable.name;
  useLayoutEffect(() => {
    if (!busyNow || editing) return;
    const at = document.activeElement;
    if (!at || at === document.body || item.current?.contains(at)) working.current?.focus();
  }, [busyNow, editing]);
  const keepFocus = (again = false, frames = 4) =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && !item.current?.contains(at)) return;
      const to = again && sendButton.current ? sendButton.current : opener.current;
      // The row's control may not be drawn yet when the host's answer lands first: asked again on the next frames.
      if (to) to.focus();
      else if (frames > 0) keepFocus(again, frames - 1);
    });
  /** Open the field for a value: what the last change came to no longer stands for what is typed there. */
  const edit = () => {
    if (off) return;
    env.clearFailure(variable.name);
    setSaid('');
    setEditing(true);
  };
  /** A value the host has is replaced only once the author says so, whichever way it is given. */
  const replaceAsk = useRef<string | null>(null);
  const replacing = (from: string) => {
    const ask = `publish-env-replace-${variable.name}-${++warnings}`;
    replaceAsk.current = ask;
    return confirmDialog({
      title: `Replace ${variable.name} on ${env.host}?`,
      body: `Its value on ${env.host} is replaced with ${from}.`,
      subject: variable.name,
      details: [
        { kind: 'risk', text: replacedWhen(env.provider, env.host) },
        { kind: 'final', text: `SiteOrigin Builder doesn’t keep the value it replaces.` }
      ],
      confirmLabel: 'Replace value',
      cancelLabel: 'Cancel',
      tone: 'caution',
      icon: 'warning',
      key: ask
    }).then((answer) => {
      if (replaceAsk.current === ask) replaceAsk.current = null;
      return answer === true;
    });
  };
  // Still being asked as a publish starts, or the row goes: taken back unanswered, as the section's own questions are.
  useEffect(() => {
    if (!disabled || !replaceAsk.current) return;
    withdrawConfirm(replaceAsk.current);
    replaceAsk.current = null;
  }, [disabled]);
  useEffect(
    () => () => {
      if (replaceAsk.current) withdrawConfirm(replaceAsk.current);
    },
    []
  );
  const save = async () => {
    if (off || !value) return;
    if (variable.host && !(await replacing('the one you entered'))) return;
    setSaid('');
    // Kept, hidden, until the host has it: a failed send leaves it there to send again.
    const outcome = await env.set({ name: variable.name, source: 'entered', value });
    if (outcome === 'sent') {
      setSaid(`${variable.name} set on ${env.host}.`);
      close();
    } else if (outcome === 'failed') requestAnimationFrame(() => field.current?.focus());
  };
  // A value in .env sent only when asked; one the author would rather not send opens the field for another (#3203). One
  // the host already has is replaced only once the author says so.
  const sendLocal = async () => {
    if (off) return;
    if (variable.host && !(await replacing('the one in .env on this computer'))) return;
    setSaid('');
    const outcome = await env.set({ name: variable.name, source: 'local' });
    if (outcome === 'enter-value') setEditing(true);
    else {
      if (outcome === 'sent') setSaid(`${variable.name} set on ${env.host}.`);
      keepFocus(outcome !== 'sent');
    }
  };
  const remove = () => {
    if (off) return;
    setSaid('');
    void env.remove(variable.name).then((removed) => {
      if (removed) setSaid(`${variable.name} removed from ${env.host}.`);
      keepFocus();
    });
  };
  const replaceItems = () => [
    ...(variable.local
      ? [
          {
            label: 'Replace with the value in .env',
            ariaLabel: `Replace ${variable.name} with the value in .env on this computer`,
            disabled: off,
            onSelect: () => void sendLocal()
          }
        ]
      : []),
    { label: 'Enter a new value…', ariaLabel: `Enter a new value for ${variable.name}`, disabled: off, onSelect: edit },
    { separator: true },
    {
      label: `Remove from ${env.host}…`,
      ariaLabel: `Remove ${variable.name} from ${env.host}`,
      danger: true,
      disabled: off,
      onSelect: remove
    }
  ];
  const busyWord = removing ? 'Removing…' : saving ? 'Saving…' : '';
  return (
    <li
      ref={item}
      className="publish-env-row"
      data-testid="publish-env-row"
      data-name={variable.name}
      data-place={place}
      data-checking={env.checking || undefined}
      data-missing={envMissing('host', variable) || undefined}
    >
      <div className="publish-env-head">
        <div className="publish-env-what">
          <span className="publish-env-title">
            <code className="publish-env-name" id={`${ids}-name`}>
              {variable.name}
            </code>
            {isPublicEnvName(variable.name) && <PublicTag />}
          </span>
          <EnvPlaceLine
            place={place}
            host={env.host}
            checking={env.checking}
            also={place === 'host' && variable.local ? 'in .env' : place === 'local' ? 'in .env' : undefined}
          />
        </div>
        {!editing && (
          <span className="publish-env-actions">
            {/* Each names the variable after its own words (Label in Name): "Send from .env MAILER_API_KEY". */}
            {!busyWord && place === 'local' && (
              <button
                ref={sendButton}
                type="button"
                id={`${ids}-send`}
                className="btn"
                aria-labelledby={`${ids}-send ${ids}-name`}
                aria-describedby={failure ? `${ids}-failure` : undefined}
                aria-disabled={off || undefined}
                onClick={() => void sendLocal()}
              >
                Send from .env
              </button>
            )}
            {!busyWord && place !== 'host' && (
              <button
                ref={opener}
                type="button"
                id={`${ids}-set`}
                className="btn"
                aria-labelledby={`${ids}-set ${ids}-name`}
                aria-describedby={failure ? `${ids}-failure` : undefined}
                aria-disabled={off || undefined}
                onClick={edit}
              >
                Set value
              </button>
            )}
            {!busyWord && place === 'host' && (
              <Tooltip label="Replace or remove">
                <button
                  ref={opener}
                  type="button"
                  className="icon-btn sm publish-env-more"
                  data-testid="publish-env-more"
                  {...menu.triggerProps(`env-${variable.name}`)}
                  aria-label={`Change ${variable.name} on ${env.host}`}
                  aria-describedby={failure ? `${ids}-failure` : undefined}
                  aria-disabled={off || undefined}
                  onClick={(e) => !off && menu.openAt(e.currentTarget, replaceItems(), variable.name)}
                  // Down opens it on its first item, Up on its last, as a menu button does.
                  onKeyDown={(e) => {
                    if (off || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
                    e.preventDefault();
                    menu.openAt(e.currentTarget, replaceItems(), variable.name, { focusLast: e.key === 'ArrowUp' });
                  }}
                >
                  <Ellipsis aria-hidden />
                </button>
              </Tooltip>
            )}
          </span>
        )}
        {/* Always there, so what it says next is announced: what the row is doing, then what it came to. Shown while it works
            (unless its own field's Save says so), and read out otherwise. */}
        <span className="publish-env-busy" role="status" ref={working} tabIndex={-1}>
          {busyWord ? (
            editing ? (
              <span className="sr-only">{busyWord}</span>
            ) : (
              <>
                <Spinner decorative /> {busyWord}
              </>
            )
          ) : said ? (
            <span className="sr-only">{said}</span>
          ) : null}
        </span>
      </div>
      {menu.node}
      {editing && (
        <form
          className="publish-env-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          // From the field or either button: Escape closes the field, not the dialog.
          onKeyDown={(e) => e.key === 'Escape' && !saving && (e.stopPropagation(), close(true))}
        >
          <label htmlFor={`${ids}-value`}>
            {variable.host ? 'New value' : 'Value'} for <code>{variable.name}</code> on {env.host}
          </label>
          <div className="host-panel-row">
            <input
              ref={field}
              id={`${ids}-value`}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              readOnly={off}
              value={value}
              aria-invalid={!!failure || undefined}
              aria-describedby={failure ? `${ids}-failure` : undefined}
              onChange={(e) => (setValue(e.target.value), failure && env.clearFailure(variable.name))}
            />
            {/* Both words are laid out, one hidden, so the button keeps its width as it says it is saving. */}
            <button
              type="submit"
              className="btn host-panel-test"
              aria-disabled={off || !value || undefined}
              aria-busy={saving || undefined}
            >
              <span className={saving ? 'is-hidden' : undefined}>{`Save on ${env.host}`}</span>
              <span className={saving ? undefined : 'is-hidden'}>
                <Spinner decorative /> Saving…
              </span>
            </button>
            <button
              type="button"
              className="btn host-panel-cancel"
              aria-disabled={saving || undefined}
              onClick={() => !saving && close(true)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {failure && (
        <HostProblem id={`${ids}-failure`} testId="publish-env-failure">
          <NamedText text={failure} names={[variable.name]} />
        </HostProblem>
      )}
      {notice && (
        <p className="publish-env-notice" role="status" data-testid="publish-env-notice">
          <TriangleAlert aria-hidden />
          <span>
            <NamedText text={notice} names={[variable.name]} />
          </span>
        </p>
      )}
    </li>
  );
}

/** Where the author sets the variables of a web server's app SiteOrigin Builder can't set them on (#3342). */
function SetupIntro({ at }: { at: HostingEnvSetup }) {
  return at === 'cpanel' ? (
    <p className="publish-env-intro" data-testid="publish-env-setup">
      The site’s code reads these. SiteOrigin Builder can’t set them on this server: add each one under the app in cPanel’s{' '}
      <strong>Setup Node.js App</strong>, then restart the app there.
    </p>
  ) : (
    <p className="publish-env-intro" data-testid="publish-env-setup">
      The site’s code reads these. SiteOrigin Builder sets them on the app once it has published the site to it: publish the site, then set
      them here.
    </p>
  );
}

/** Said beside a public variable's name: its value goes to every visitor's browser (#3041). */
function PublicTag() {
  return (
    // Its visible word names it; the bubble, and a screen reader's description, say what that means.
    <Tooltip state="Its value is sent to every visitor’s browser">
      <span className="publish-env-public">Public</span>
    </Tooltip>
  );
}

/** One of a static website's public variables: whether .env on this computer gives it the value the website is built with. */
function LocalEnvRow({ variable }: { variable: HostingEnvVariable }) {
  const missing = envMissing('local', variable);
  return (
    <li
      className="publish-env-row"
      data-testid="publish-env-row"
      data-name={variable.name}
      data-place={missing ? 'none' : 'local'}
      data-missing={missing || undefined}
    >
      <div className="publish-env-head">
        <div className="publish-env-what">
          <span className="publish-env-title">
            <code className="publish-env-name">{variable.name}</code>
          </span>
          <span className={`publish-env-place is-${missing ? 'none' : 'host'}`} data-testid="publish-env-place">
            {missing ? <TriangleAlert aria-hidden /> : <CircleCheck aria-hidden />}
            <span>{missing ? 'No value on this computer' : 'Set on this computer'}</span>
          </span>
        </div>
      </div>
    </li>
  );
}

/**
 * The variables section of the target: a full site's at a host that can read and set them, or a static website's
 * public variables, which it has built in from this computer (#3041), shown only when it has some.
 */
export function PublishEnvSection({ env, disabled }: { env: HostingEnvState; disabled: boolean }) {
  const titleId = useId();
  const endpointsShown = useStore((s) => siteSectionShown('site-endpoints', s));
  // Read again from Try again: once that read answers, Try again is gone, and the focus that was on it goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const retried = useRef(false);
  useEffect(() => {
    if (env.reading || !retried.current) return;
    retried.current = false;
    const at = document.activeElement;
    // Back to the field still open with what was typed, else the heading. A read that found none takes the section away:
    // focus goes to the target's own Publish instead.
    if (!env.problem && (!at || at === document.body))
      (
        heading.current?.parentElement?.querySelector<HTMLElement>('.publish-env-form input') ??
        heading.current ??
        document.querySelector<HTMLElement>('.publish-target .publish-go, .publish-go')
      )?.focus();
  }, [env.reading, env.problem]);
  if (!env.active) return null;
  const { variables, host } = env;
  // One line, whatever the host said: its own words, then Try again, which says it is reading while it does.
  const tryAgain = (
    <HostProblem testId="publish-env-problem">
      {hostNamed(withoutTryAgain(env.problem), host)}{' '}
      <button
        type="button"
        className="link-btn"
        aria-disabled={disabled || env.reading || undefined}
        onClick={() => !disabled && !env.reading && ((retried.current = true), env.refresh())}
      >
        {env.reading ? 'Trying again…' : 'Try again'}
      </button>
    </HostProblem>
  );
  if (env.review === 'local') {
    // A static website with no public variables, or not read yet, has nothing to say here.
    if (!env.problem && !variables?.length) return null;
    const noValue = variables?.filter((v) => envMissing('local', v)).length ?? 0;
    const total = variables?.length ?? 0;
    return (
      <section className="publish-env" aria-labelledby={titleId} data-testid="publish-env" data-review="local">
        <h4 id={titleId} ref={heading} tabIndex={-1}>
          Public variables
        </h4>
        <p className="publish-env-intro">
          {total === 1 ? 'The site’s code reads this one in the browser' : 'The site’s code reads these in the browser'}
          {noValue > 0 ? (
            <>
              :{' '}
              <strong>
                {total === 1
                  ? 'it has no value'
                  : noValue === total
                    ? 'none has a value'
                    : noValue === 1
                      ? 'one has no value'
                      : `${noValue} have no value`}
              </strong>{' '}
              on this computer. Set {noValue === 1 ? 'it' : 'them'} in{' '}
              <span className="publish-env-place-name">{endpointsPlace(endpointsShown)}</span>, then publish.
            </>
          ) : (
            <>
              . Change {total === 1 ? 'it' : 'them'} in <span className="publish-env-place-name">{endpointsPlace(endpointsShown)}</span>.
            </>
          )}
        </p>
        <Disclosure className="publish-env-how" summary="How public variables work" testId="publish-env-how">
          <p className="publish-env-intro">
            A static website has them built in from .env on this computer as it is published, so every visitor’s browser gets their values.
          </p>
        </Disclosure>
        {env.problem ? (
          tryAgain
        ) : (
          <ul className="publish-env-list">
            {variables!.map((v) => (
              <LocalEnvRow key={v.name} variable={v} />
            ))}
          </ul>
        )}
      </section>
    );
  }
  const setup = env.setup;
  const read = setup ? setup.names : variables;
  // What the host lacks: said once above the rows, so how much there is to do is read before the rows are.
  const lacking = variables?.filter((v) => !v.host).length ?? 0;
  const said = env.changed.length > 0 || env.removed.length > 0;
  // A field open as the host couldn't be read: it stays, with what is typed, held until Try again reads them.
  const holding = !!env.problem && !!variables && !!env.editing && variables.some((v) => v.name === env.editing);
  // The site's code reads none: nothing to set, so nothing to explain, on any host (#3515).
  if (!env.problem && read && !read.length && !said) return null;
  return (
    <section className="publish-env" aria-labelledby={titleId} data-testid="publish-env" data-setup={setup?.at}>
      <h4 id={titleId} ref={heading} tabIndex={-1}>
        Variables on {host}
      </h4>
      {setup
        ? setup.names.length > 0 && <SetupIntro at={setup.at} />
        : // Not beside a problem: rows kept from an earlier read may be out of date.
          !env.problem &&
          !!variables?.length && (
            <>
              {/* What the last read found may be gone (#4729): while the host is read again, that is what is said. */}
              {env.checking ? (
                <p className="publish-env-intro" data-testid="publish-env-checking">
                  <HostStatus busy={`Checking ${host}…`} />
                </p>
              ) : (
                <p className="publish-env-intro">
                  {variables.length === 1 ? 'The site’s code reads this one' : 'The site’s code reads these'}
                  {lacking > 0 ? (
                    <>
                      :{' '}
                      <strong>
                        {variables.length === 1
                          ? 'it isn’t'
                          : lacking === variables.length
                            ? 'none are'
                            : lacking === 1
                              ? 'one isn’t'
                              : `${lacking} aren’t`}
                      </strong>{' '}
                      on {host} yet
                    </>
                  ) : (
                    <>
                      : <strong>{variables.length === 1 ? 'it is set' : 'all are set'}</strong> on {host}
                    </>
                  )}
                  . Values stay hidden once entered.
                </p>
              )}
              <Disclosure className="publish-env-how" summary="How variables work" testId="publish-env-how">
                <p className="publish-env-intro">
                  SiteOrigin Builder only says where each one is set
                  {env.provider === 'web-server' ? ', and restarts the app after each change so the live site uses it' : ''}. A value in
                  .env on this computer goes to {host} only when you send it. A public one’s value is sent to every visitor’s browser.
                </p>
              </Disclosure>
            </>
          )}
      {env.problem && (
        <>
          {tryAgain}
          {env.need && env.provider && (
            <HostAllowMore key={env.problem} provider={env.provider} need={env.need} disabled={disabled} onAllowed={() => env.refresh()} />
          )}
        </>
      )}
      {env.problem && !holding ? null : setup ? (
        setup.names.length > 0 && (
          <ul className="publish-env-list">
            {setup.names.map((name) => (
              <li key={name} className="publish-env-row" data-testid="publish-env-row" data-name={name}>
                <div className="publish-env-head">
                  <code className="publish-env-name">{name}</code>
                  {isPublicEnvName(name) && <PublicTag />}
                </div>
              </li>
            ))}
          </ul>
        )
      ) : !variables ? (
        <HostStatus busy={`Checking ${host}…`} />
      ) : (
        variables.length > 0 && (
          <ul className="publish-env-list">
            {(holding ? variables.filter((v) => v.name === env.editing) : variables).map((v) => (
              <EnvRow key={v.name} variable={v} env={env} disabled={disabled} held={holding} />
            ))}
          </ul>
        )
      )}
      {/* Not while the host is read again: that is what is being checked (#4729). */}
      {(env.changed.length > 0 || env.removed.length > 0) && !env.checking && (
        <p className="publish-env-changed" role="status" data-testid="publish-env-changed">
          <NamedText text={changedText(env.changed, host, env.removed)} names={[...env.changed, ...env.removed]} />
        </p>
      )}
    </section>
  );
}
