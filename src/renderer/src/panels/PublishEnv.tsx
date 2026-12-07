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
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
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
import { readInFlight, type EnvReadFlight } from './env-reads';

/** Where a variable is set, as the dialog says it. */
export type EnvPlace = 'host' | 'local' | 'none';
export const envPlace = (v: Pick<HostingEnvVariable, 'host' | 'local'>): EnvPlace => (v.host ? 'host' : v.local ? 'local' : 'none');
export function envPlaceText(place: EnvPlace, host: string): string {
  return place === 'host' ? `Set on ${host}` : place === 'local' ? 'Set only on this computer' : 'Not set anywhere';
}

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

/** A host as the variables section names it: a web server by what it is to the author (#3342). */
export const envHostName = (provider: HostingProviderId): string =>
  provider === 'web-server' ? 'your web server' : HOSTING_PROVIDER_LABELS[provider];

/** The same at the start of a sentence. */
const startOf = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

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
  refresh(): void;
  /**
   * Set one variable on the host. A value sent from .env that looks like one for development (#3203) is sent only once
   * the author says to send it anyway; they may choose to enter a different value instead.
   */
  set(request: { name: string } & ({ source: 'entered'; value: string } | { source: 'local' })): Promise<EnvSetOutcome>;
  /** Ask the author to confirm removing `name` from the host, then remove it: true once the host no longer has it. */
  remove(name: string): Promise<boolean>;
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
  const [need, setNeed] = useState<HostingPermissionNeed | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  // Each variable's last change from this dialog: set, or removed.
  const [changed, setChanged] = useState<{ key: string; names: string[]; removed: string[] }>({ key: '', names: [], removed: [] });
  const [failures, setFailures] = useState<Record<string, string>>({});
  // Each row's word that its change is saved but the app may not have restarted (a web server's, #3342): taken back
  // once a later change restarts the app, as that runs every variable saved before it too.
  const notices = useRef(new Map<string, string>());
  const restartSaid = useCallback((name: string, notice: string | undefined) => {
    if (notice) {
      notices.current.set(name, notice);
      setFailures((f) => ({ ...f, [name]: notice }));
      return;
    }
    const said = new Map(notices.current);
    notices.current.clear();
    if (said.size) setFailures((f) => Object.fromEntries(Object.entries(f).filter(([n, text]) => said.get(n) !== text)));
  }, []);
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
    } else if (r?.ok === true && 'variables' in r && Array.isArray(r.variables)) {
      setVariables(r.variables);
      setSetup(null);
      setProblem('');
      setNeed(null);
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
      void readEnv(kind, at).then((r) => {
        if (flight.current === mine) flight.current = null;
        return apply(at, n, r);
      });
    },
    [apply]
  );

  // A new target or project starts again: nothing it said of another is kept.
  useEffect(() => {
    setVariables(null);
    setSetup(null);
    setProblem('');
    setFailures({});
    notices.current.clear();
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
          } else setFailures((f) => ({ ...f, [name]: r.message || `${name} could not be set on the host.` }));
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
        } else setFailures((f) => ({ ...f, [name]: r.message || `${name} could not be removed from the host.` }));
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
      // Only this read's answer decides; one overtaken by another read is asked again, once.
      let r: EnvRead | null = null;
      for (let tries = 0; tries < 2; tries++) {
        const n = ++reads.current;
        r = await readEnv(kind, at);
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
      const missing = ('variables' in r ? r.variables : []).filter((v) => envMissing('host', v)).map((v) => v.name);
      if (!missing.length) return true;
      const answer = await confirmDialog({
        title: missingTitle(missing, host),
        body: `The site’s code reads ${missing.length === 1 ? 'it' : 'them'}, so code that uses ${missing.length === 1 ? 'it' : 'one'} may fail on the live site until ${missing.length === 1 ? 'it is' : 'they are'} set.`,
        subject: missing.join(', '),
        details: [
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
    [apply, host]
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
    refresh,
    set,
    remove,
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

/** One variable: where it is set, setting it on the host, and removing it from there. */
function EnvRow({ variable, env, disabled }: { variable: HostingEnvVariable; env: HostingEnvState; disabled: boolean }) {
  const ids = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const place = envPlace(variable);
  const saving = env.saving === variable.name && !env.removing;
  const removing = env.saving === variable.name && env.removing;
  const off = disabled || !!env.saving;
  const failure = env.failures[variable.name];
  const opener = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const reopen = useRef(false);
  // Nothing typed is kept once the row closes, and it closes as a publish starts: the field is never left holding it.
  useEffect(() => {
    if (!editing) {
      setValue('');
      if (reopen.current) opener.current?.focus();
      reopen.current = false;
    } else field.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (disabled && !saving) setEditing(false);
  }, [disabled, saving]);
  const close = () => {
    reopen.current = true;
    setEditing(false);
  };
  const save = async () => {
    if (off || !value) return;
    const typed = value;
    // Off the screen before it is sent: a value is never shown once entered.
    setValue('');
    if ((await env.set({ name: variable.name, source: 'entered', value: typed })) === 'sent') close();
  };
  // A value in .env sent only when asked; one the author would rather not send opens the field for another (#3203).
  const sendLocal = async () => {
    if (off) return;
    if ((await env.set({ name: variable.name, source: 'local' })) === 'enter-value') setEditing(true);
  };
  return (
    <li
      ref={item}
      className="publish-env-row"
      data-testid="publish-env-row"
      data-name={variable.name}
      data-place={place}
      data-missing={envMissing('host', variable) || undefined}
    >
      <div className="publish-env-head">
        <code className="publish-env-name">{variable.name}</code>
        {isPublicEnvName(variable.name) && <PublicTag />}
        <span className={`publish-env-place is-${place}`} data-testid="publish-env-place">
          {place === 'host' ? (
            <CircleCheck size={13} aria-hidden />
          ) : place === 'local' ? (
            <Info size={13} aria-hidden />
          ) : (
            <CircleAlert size={13} aria-hidden />
          )}
          {envPlaceText(place, env.host)}
          {place === 'host' && variable.local && <span className="faint"> · also in .env on this computer</span>}
        </span>
        <span className="publish-env-actions">
          {variable.local && !editing && (
            <button
              type="button"
              className="btn"
              aria-label={`${variable.host ? 'Replace' : 'Send'} ${variable.name} from this computer’s .env`}
              aria-disabled={off || undefined}
              onClick={() => void sendLocal()}
            >
              {saving ? 'Sending…' : variable.host ? 'Replace with this computer’s' : 'Send from this computer'}
            </button>
          )}
          {!editing && (
            <button
              ref={opener}
              type="button"
              className="btn"
              aria-label={`${variable.host ? 'Replace' : 'Set'} the value of ${variable.name}`}
              aria-disabled={off || undefined}
              onClick={() => !off && setEditing(true)}
            >
              {variable.host ? 'Replace value' : 'Set value'}
            </button>
          )}
          {/* Only a variable the host has; asked first, and its row keeps the focus once the button goes. */}
          {(variable.host || removing) && !editing && (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="publish-env-remove"
              aria-label={`Remove ${variable.name} from ${env.host}`}
              aria-disabled={off || undefined}
              onClick={() =>
                !off &&
                void env.remove(variable.name).then((ok) => {
                  // Only where the focus was on the row, or went with its button: never from where the author moved it.
                  const at = document.activeElement;
                  if (ok && (!at || at === document.body || item.current?.contains(at))) opener.current?.focus();
                })
              }
            >
              {removing ? 'Removing…' : 'Remove'}
            </button>
          )}
        </span>
      </div>
      {editing && (
        <form
          className="publish-env-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="sr-only" htmlFor={`${ids}-value`}>
            {`Value for ${variable.name} on ${env.host}`}
          </label>
          <input
            ref={field}
            id={`${ids}-value`}
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={`Value for ${variable.name}`}
            readOnly={off}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && !saving && (e.stopPropagation(), close())}
          />
          <span className="publish-env-form-actions">
            <button type="submit" className="btn btn-primary" aria-disabled={off || !value || undefined}>
              {saving ? 'Saving…' : `Save on ${env.host}`}
            </button>
            <button type="button" className="btn btn-ghost" aria-disabled={saving || undefined} onClick={() => !saving && close()}>
              Cancel
            </button>
          </span>
        </form>
      )}
      {failure && (
        <span className="publish-env-failure" role="alert" data-testid="publish-env-failure">
          <CircleAlert size={13} aria-hidden /> {failure}
        </span>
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
        <code className="publish-env-name">{variable.name}</code>
        <span className={`publish-env-place is-${missing ? 'none' : 'host'}`} data-testid="publish-env-place">
          {missing ? <CircleAlert size={13} aria-hidden /> : <CircleCheck size={13} aria-hidden />}
          {missing ? 'No value on this computer' : 'Set on this computer'}
        </span>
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
  if (!env.active) return null;
  const { variables, host } = env;
  if (env.review === 'local') {
    // A static website with no public variables, or not read yet, has nothing to say here.
    if (!env.problem && !variables?.length) return null;
    return (
      <section className="publish-env" aria-labelledby={titleId} data-testid="publish-env" data-review="local">
        <h4 id={titleId}>Public variables</h4>
        <p className="publish-env-intro">
          The site’s code reads these in the browser. A static website has them built in from .env on this computer as it is published, so
          every visitor gets their values. Set them in {endpointsPlace(endpointsShown)}, then publish again to change them.
        </p>
        {env.problem ? (
          <p className="publish-env-problem" role="alert">
            <CircleAlert size={13} aria-hidden /> <span>{env.problem}</span>{' '}
            <button type="button" className="link-btn" aria-disabled={disabled || undefined} onClick={() => !disabled && env.refresh()}>
              Try again
            </button>
          </p>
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
  const said = env.changed.length > 0 || env.removed.length > 0;
  // The site's code reads none: nothing to set, so nothing to explain, on any host (#3515).
  if (!env.problem && read && !read.length && !said) return null;
  return (
    <section className="publish-env" aria-labelledby={titleId} data-testid="publish-env" data-setup={setup?.at}>
      <h4 id={titleId}>Variables on {host}</h4>
      {setup
        ? setup.names.length > 0 && <SetupIntro at={setup.at} />
        : // Not beside a problem: rows kept from an earlier read may be out of date.
          !env.problem &&
          !!variables?.length && (
            <>
              <p className="publish-env-intro">The site’s code reads these. Values stay hidden once entered.</p>
              <Disclosure className="publish-env-how" summary="How variables work" testId="publish-env-how">
                <p className="publish-env-intro">
                  SiteOrigin Builder only says where each one is set
                  {env.provider === 'web-server' ? ', and restarts the app after each change so the live site uses it' : ''}. A value in
                  .env on this computer goes to {host} only when you send it. A public one’s value is sent to every visitor’s browser.
                </p>
              </Disclosure>
            </>
          )}
      {env.problem ? (
        <>
          <p className="publish-env-problem" role="alert">
            <CircleAlert size={13} aria-hidden /> <span>{env.problem}</span>{' '}
            <button type="button" className="link-btn" aria-disabled={disabled || undefined} onClick={() => !disabled && env.refresh()}>
              Try again
            </button>
          </p>
          {env.need && env.provider && (
            <HostAllowMore key={env.problem} provider={env.provider} need={env.need} disabled={disabled} onAllowed={() => env.refresh()} />
          )}
        </>
      ) : setup ? (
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
        <p className="publish-env-intro">Checking {host}…</p>
      ) : (
        variables.length > 0 && (
          <ul className="publish-env-list">
            {variables.map((v) => (
              <EnvRow key={v.name} variable={v} env={env} disabled={disabled} />
            ))}
          </ul>
        )
      )}
      {(env.changed.length > 0 || env.removed.length > 0) && (
        <p className="publish-env-changed" role="status" data-testid="publish-env-changed">
          {changedText(env.changed, host, env.removed)}
        </p>
      )}
    </section>
  );
}
