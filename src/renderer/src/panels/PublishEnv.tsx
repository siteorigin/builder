/**
 * A full site's environment variables on its host (#2526), in the Publish to web tab: each variable the site's endpoints
 * read (src/env-names.json), whether the host has it, and the way to set it there, to a value the author types or the
 * one the project's .env holds on this computer, one variable at a time and only when asked. A value is never shown
 * once typed, and never comes back from the main process: only whether each is set. A publish with one missing asks
 * first (confirmMissing). Variables set from the dialog stay set whatever a publish comes to, and the dialog says which.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { connectedAccount, HOSTING_PROVIDER_LABELS, type HostingBinding, type HostingEnvVariable, type HostingPublishMode, type HostingSetEnvRequest } from '@shared/hosting';
import { api, confirmDialog, withdrawConfirm } from '../store';
import type { HostingState } from './PublishPanel';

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
export const missingTitle = (names: readonly string[], host: string): string => (names.length === 1 ? `${names[0]} isn’t set on ${host}` : `${names.length} variables aren’t set on ${host}`);

/** What the dialog says of the variables set on the host from it, which a publish that fails or is canceled leaves set. */
export const changedText = (names: readonly string[], host: string): string => `${listNames(names)} ${names.length === 1 ? 'was' : 'were'} set on ${host} from this dialog, and ${names.length === 1 ? 'stays' : 'stay'} as set.`;
/** The same, after a publish that didn't go live: the variables aren't put back, and a host may already serve them. */
export const keptText = (names: readonly string[], host: string): string => `The variables set from this dialog aren’t undone: ${listNames(names)} ${names.length === 1 ? 'stays' : 'stay'} as set on ${host}.`;

export interface HostingEnvState {
  /** The target is a full site's, at a connected host that can read and set its variables: the review applies. */
  active: boolean;
  host: string;
  /** The variables as last read: null until read, or when they couldn't be. */
  variables: HostingEnvVariable[] | null;
  /** Why they couldn't be read. */
  problem: string;
  /** The variable being set on the host now. */
  saving: string | null;
  /** The variables set on the host from this dialog, for this target, in the order they were set. */
  changed: string[];
  /** What setting each variable last came to, when it failed: the host's remedy where its adapter gave one. */
  failures: Record<string, string>;
  refresh(): void;
  set(request: { name: string } & ({ source: 'entered'; value: string } | { source: 'local' })): Promise<boolean>;
  /**
   * Asked just before a publish, once its edits are saved: read again, and if the host lacks any variable, ask the
   * author whether to go ahead. True to publish.
   */
  confirmMissing(bindingId: string): Promise<boolean>;
}

/** Whether `binding` is one whose variables can be reviewed from here, the way the website goes out being `mode`. */
function reviewable(hosting: Pick<HostingState, 'connections' | 'refused'>, binding: HostingBinding | null, mode: HostingPublishMode): boolean {
  if (!binding || mode !== 'full' || binding.mode !== 'full') return false;
  const c = hosting.connections?.find((x) => x.provider === binding.provider);
  return !!c?.available && !!connectedAccount(c, binding.connectionId) && !hosting.refused.includes(binding.provider) && !!c.capabilities.targets[binding.kind]?.env;
}

let warnings = 0;

/**
 * The open project's variables on its target (`hosting.binding`), for the dialog opened on `opening`. Everything that
 * comes back is checked against the project and target it was asked for: an answer for another, or one asked before
 * a variable was set since, changes nothing here.
 */
export function useHostingEnv(opening: string | undefined, hosting: HostingState, mode: HostingPublishMode): HostingEnvState {
  const binding = hosting.binding;
  const active = reviewable(hosting, binding, mode);
  const key = active && opening && binding ? `${opening}\n${binding.id}` : '';
  // What the variables set from this dialog are kept for: the project and its target, whether or not they can be read
  // now (a token refused since, say), so a publish's outcome can still name them.
  const scope = opening && binding ? `${opening}\n${binding.id}` : '';
  const host = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  const [variables, setVariables] = useState<HostingEnvVariable[] | null>(null);
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [changed, setChanged] = useState<{ key: string; names: string[] }>({ key: '', names: [] });
  const [failures, setFailures] = useState<Record<string, string>>({});
  const live = useRef(key);
  live.current = key;
  const scoped = useRef(scope);
  scoped.current = scope;
  // False once the dialog goes: a read or a question still on its way then asks nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const stopping = useRef(hosting.stopping);
  stopping.current = hosting.stopping;
  // Each read's number: one asked before a later read, or before a variable was set since, is dropped.
  const reads = useRef(0);
  const savingNow = useRef<string | null>(null);
  const busy = useRef(hosting.busy);
  busy.current = hosting.busy;
  // The publish warning on screen, taken back unanswered when the dialog goes or the target changes.
  const asking = useRef<string | null>(null);

  const apply = useCallback((at: string, n: number, r: Awaited<ReturnType<typeof api.project.hostingEnv>> | null) => {
    if (n !== reads.current || live.current !== at) return false;
    if (r?.ok === true && Array.isArray(r.variables)) {
      setVariables(r.variables);
      setProblem('');
    } else setProblem((r && !r.ok && typeof r.message === 'string' && r.message) || 'The variables on the host could not be read.');
    return true;
  }, []);

  const refresh = useCallback(() => {
    const at = live.current;
    // Not while a publish checks them itself: its read is the one its warning goes by.
    if (!at || busy.current) return;
    const bindingId = at.slice(at.indexOf('\n') + 1);
    const n = ++reads.current;
    void api.project
      .hostingEnv(bindingId)
      .catch(() => null)
      .then((r) => apply(at, n, r));
  }, [apply]);

  // A new target or project starts again: nothing it said of another is kept.
  useEffect(() => {
    setVariables(null);
    setProblem('');
    setFailures({});
    if (key) refresh();
    return () => void reads.current++;
  }, [key, refresh]);

  // Read again as the app comes back into focus: the .env edited in another editor, or the host's own settings.
  useEffect(() => {
    if (!key) return;
    const again = () => {
      if (!savingNow.current && !busy.current) refresh();
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [key, refresh]);

  const set = useCallback(
    async (request: { name: string } & ({ source: 'entered'; value: string } | { source: 'local' })): Promise<boolean> => {
      const at = live.current;
      const within = scoped.current;
      if (!at || savingNow.current || busy.current) return false;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const { name } = request;
      savingNow.current = name;
      setSaving(name);
      setFailures(({ [name]: _gone, ...rest }) => rest);
      // A read still on its way was asked before this: it would bring the variable as it was.
      reads.current++;
      try {
        const asked: HostingSetEnvRequest = request.source === 'entered' ? { bindingId, name, source: 'entered', value: request.value } : { bindingId, name, source: 'local' };
        const r = await api.project.hostingSetEnv(asked).catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be set on the host.` }));
        // Set on the target, whatever the dialog shows now: it is said for as long as that target is the project's.
        if (r.ok && mounted.current)
          setChanged((c) => {
            const names = c.key === within ? c.names : [];
            return { key: within, names: names.includes(name) ? names : [...names, name] };
          });
        if (live.current !== at) return false;
        if (r.ok) setVariables((now) => now?.map((v) => (v.name === name ? { ...v, host: true } : v)) ?? now);
        else setFailures((f) => ({ ...f, [name]: r.message || `${name} could not be set on the host.` }));
        // What the host has now, whatever came of it: one that may or may not have taken the value says so itself.
        refresh();
        return r.ok;
      } finally {
        if (savingNow.current === name) {
          savingNow.current = null;
          setSaving(null);
        }
      }
    },
    [refresh]
  );

  const confirmMissing = useCallback(
    async (bindingId: string): Promise<boolean> => {
      const at = live.current;
      // Nothing to review: a host that can't read them here, or a full site's target that isn't this one (main refuses it).
      if (!at) return true;
      if (at.slice(at.indexOf('\n') + 1) !== bindingId) return false;
      // Only this read's answer decides; one overtaken by another read is asked again, once.
      let r: Awaited<ReturnType<typeof api.project.hostingEnv>> | null = null;
      for (let tries = 0; tries < 2; tries++) {
        const n = ++reads.current;
        r = await api.project.hostingEnv(bindingId).catch(() => null);
        if (apply(at, n, r)) break;
        r = null;
        if (!mounted.current || stopping.current || live.current !== at) break;
      }
      // Called off, closed, or another target meanwhile: nothing is asked, and nothing goes out.
      if (!mounted.current || stopping.current || live.current !== at) return false;
      const ask = `publish-env-${++warnings}`;
      asking.current = ask;
      if (!r || !r.ok) {
        const answer = await confirmDialog({
          title: `${host} couldn’t say which variables are set`,
          body: `${(r && r.message) || 'The variables on the host could not be read.'} Publish anyway, or check them first.`,
          details: [{ kind: 'risk', text: 'An endpoint that reads a variable the host doesn’t have may fail on the live site.' }],
          confirmLabel: 'Publish anyway',
          cancelLabel: 'Check variables',
          tone: 'caution',
          icon: 'warning',
          key: ask
        });
        return answer === true && live.current === at;
      }
      const missing = r.variables.filter((v) => !v.host).map((v) => v.name);
      if (!missing.length) return true;
      const answer = await confirmDialog({
        title: missingTitle(missing, host),
        body: `The site’s endpoints read ${missing.length === 1 ? 'it' : 'them'}, so an endpoint that uses ${missing.length === 1 ? 'it' : 'one'} may fail on the live site until ${missing.length === 1 ? 'it is' : 'they are'} set.`,
        subject: missing.join(', '),
        details: [{ kind: 'note', text: `Set ${missing.length === 1 ? 'it' : 'them'} under Variables on ${host} in Publish to web, then publish. Or publish now and set ${missing.length === 1 ? 'it' : 'them'} later.` }],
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
    },
    [key]
  );

  return { active, host, variables: active ? variables : null, problem: active ? problem : '', saving, changed: scope && changed.key === scope ? changed.names : [], failures: active ? failures : {}, refresh, set, confirmMissing };
}

/** One variable: where it is set, and setting it on the host. */
function EnvRow({ variable, env, disabled }: { variable: HostingEnvVariable; env: HostingEnvState; disabled: boolean }) {
  const ids = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const place = envPlace(variable);
  const saving = env.saving === variable.name;
  const off = disabled || !!env.saving;
  const failure = env.failures[variable.name];
  const opener = useRef<HTMLButtonElement>(null);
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
    if (await env.set({ name: variable.name, source: 'entered', value: typed })) close();
  };
  return (
    <li className="publish-env-row" data-testid="publish-env-row" data-name={variable.name} data-place={place}>
      <div className="publish-env-head">
        <code className="publish-env-name">{variable.name}</code>
        <span className={`publish-env-place is-${place}`} data-testid="publish-env-place">
          {place === 'host' ? <CircleCheck size={13} aria-hidden /> : place === 'local' ? <Info size={13} aria-hidden /> : <CircleAlert size={13} aria-hidden />}
          {envPlaceText(place, env.host)}
          {place === 'host' && variable.local && <span className="faint"> · also in .env on this computer</span>}
        </span>
        <span className="publish-env-actions">
          {variable.local && !editing && (
            <button type="button" className="btn btn-sm" aria-label={`${variable.host ? 'Replace' : 'Send'} ${variable.name} from this computer’s .env`} aria-disabled={off || undefined} onClick={() => !off && void env.set({ name: variable.name, source: 'local' })}>
              {saving ? 'Sending…' : variable.host ? 'Replace with this computer’s' : 'Send from this computer'}
            </button>
          )}
          {!editing && (
            <button ref={opener} type="button" className="btn btn-sm" aria-label={`${variable.host ? 'Replace' : 'Set'} the value of ${variable.name}`} aria-disabled={off || undefined} onClick={() => !off && setEditing(true)}>
              {variable.host ? 'Replace value' : 'Set value'}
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
          <input ref={field} id={`${ids}-value`} className="input" type="password" autoComplete="off" spellCheck={false} placeholder={`Value for ${variable.name}`} readOnly={off} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && !saving && (e.stopPropagation(), close())} />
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

/** The variables section of the target, for a full site at a host that can read and set them. */
export function PublishEnvSection({ env, disabled }: { env: HostingEnvState; disabled: boolean }) {
  const titleId = useId();
  if (!env.active) return null;
  const { variables, host } = env;
  return (
    <section className="publish-env" aria-labelledby={titleId} data-testid="publish-env">
      <h4 id={titleId}>Variables on {host}</h4>
      <p className="publish-env-intro">The site’s endpoints read these. Values stay hidden once entered: SiteOrigin Builder only says where each one is set. A value in .env on this computer goes to {host} only when you send it.</p>
      {env.problem ? (
        <p className="publish-env-problem" role="alert">
          <CircleAlert size={13} aria-hidden /> <span>{env.problem}</span>{' '}
          <button type="button" className="link-btn" aria-disabled={disabled || undefined} onClick={() => !disabled && env.refresh()}>
            Try again
          </button>
        </p>
      ) : !variables ? (
        <p className="publish-env-intro">Checking {host}…</p>
      ) : !variables.length ? (
        <p className="publish-env-intro">The site’s endpoints read no variables.</p>
      ) : (
        <ul className="publish-env-list">
          {variables.map((v) => (
            <EnvRow key={v.name} variable={v} env={env} disabled={disabled} />
          ))}
        </ul>
      )}
      {env.changed.length > 0 && (
        <p className="publish-env-changed" role="status" data-testid="publish-env-changed">
          {changedText(env.changed, host)}
        </p>
      )}
    </section>
  );
}
