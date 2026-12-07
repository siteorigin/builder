/**
 * The request tester and the environment variables of the project's own API endpoints (#1481), shared by the API
 * endpoints panel in Site settings and the code workspace (#3056): requests sent to the running preview, with the
 * status, time taken and answer (JSON laid out) shown; and the variables endpoints read, declared by name with a value
 * kept on this computer only. Values are typed here and never shown again: the main process keeps them in the
 * project's .env, which no export or saved version carries (main/project/endpoint-env.ts).
 */
import './EndpointsPanel.css';
import { useEffect, useId, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, CircleHelp, Eraser, Info, Trash2 } from 'lucide-react';
import {
  ENDPOINT_METHODS,
  endpointAnswers,
  exampleAddress,
  parseHeaderLines,
  shownBody,
  type EndpointMethod,
  type EndpointResponse
} from '@shared/endpoints';
import {
  envNameProblem,
  envValueProblem,
  isPublicEnvName,
  PUBLIC_ENV_PREFIX,
  type EndpointEnvironment,
  type EndpointVariableChange,
  type EnvVariable
} from '@shared/endpoint-env';
import { secretEnvName } from '@shared/sources';
import { credentialsChanged, onCredentialsChanged } from '../lib/credentials';
import { api, confirmDialog, setState, useStore } from '../store';
import { ENDPOINTS_SHOWN } from '../lib/site-settings';
import { CodeArea, Facts, Field } from '../components/ui';
import { Tooltip } from '../components/Tooltip';

/** A route as a first address to test: its parameters (`[id]`, `[...rest]`) left for the author to fill in. */
const testPath = (route: string) => route;

/**
 * Whether an endpoint exporting `methods` answers `method` with a handler of its own: one named for it, a `fallback`,
 * or, for HEAD, its GET (as SvelteKit answers one). Any method, when no handler could be read from its text.
 */
const answers = (methods: readonly string[], method: EndpointMethod) =>
  !methods.length || methods.includes(method) || methods.includes('fallback') || (method === 'HEAD' && methods.includes('GET'));

/**
 * The method to test an endpoint with: the one wanted when the endpoint answers it, else the first handler it exports.
 */
function testMethod(wanted: EndpointMethod, methods: readonly string[]): EndpointMethod {
  if (answers(methods, wanted)) return wanted;
  return ENDPOINT_METHODS.find((m) => methods.includes(m)) ?? wanted;
}

/**
 * What the author has set up to send to one endpoint, kept while the panel is open (#3044). `handlers` is the
 * endpoint's handler list when `method` was chosen: once the endpoint's handlers change, the method is checked again.
 */
interface TestDraft {
  method: EndpointMethod;
  handlers: string;
  path: string;
  headers: string;
  body: string;
}

/** A body's size as the status line says it. */
function size(text: string, truncated: boolean): string {
  if (truncated) return 'over 1 MB';
  const n = new TextEncoder().encode(text).length;
  return n < 1000 ? `${n} B` : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB` : `${(n / 1_000_000).toFixed(1)} MB`;
}

/** Send a request to the preview and show what came back. */
/**
 * `target`: what is tested, when more than its route says (the code workspace's file): a request under way, and the
 * answer shown, go when it changes, as they do when the route does. What was typed is kept by route. `labelId`: its
 * heading's id, fixed in Site settings; its own otherwise. `heading`: false where a tab already names it (the code
 * workspace), which keeps it for assistive technology only. `unsaved`: the endpoint's code has changes not saved yet, which
 * a request does not run.
 */
export function EndpointTester({
  opening,
  route,
  target,
  methods,
  previewReady,
  labelId: fixedId,
  heading = true,
  unsaved = false
}: {
  opening: string;
  route: string;
  target?: string;
  methods: string[];
  previewReady: boolean;
  labelId?: string;
  heading?: boolean;
  unsaved?: boolean;
}) {
  // Why nothing can be sent yet: the preview on its way, or not running at all.
  const starting = useStore((s) => s.runtime.state === 'starting' || s.runtime.state === 'preparing' || s.runtime.state === 'idle');
  // Its heading's id: fixed in Site settings, its own in the code workspace, so both can be shown at once.
  const ownId = useId();
  const labelId = fixedId ?? ownId;
  const [drafts, setDrafts] = useState<Record<string, TestDraft>>({});
  const handlers = methods.join(' ');
  /** An endpoint's draft for its handlers as they are now: new, or its method checked again once they changed. */
  const settle = (d: TestDraft | undefined): TestDraft =>
    d && d.handlers === handlers
      ? d
      : {
          method: testMethod(d?.method ?? 'GET', methods),
          handlers,
          path: d?.path ?? testPath(route),
          headers: d?.headers ?? 'content-type: application/json',
          body: d?.body ?? ''
        };
  const { method, path, headers, body } = settle(drafts[route]);
  // Kept as checked, so a method picked when the handlers changed stays when they change again.
  useEffect(() => {
    setDrafts((d) => (d[route]?.handlers === handlers ? d : { ...d, [route]: settle(d[route]) }));
  }, [route, handlers]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (change: Partial<TestDraft>) => setDrafts((d) => ({ ...d, [route]: { ...settle(d[route]), ...change } }));
  const setMethod = (m: EndpointMethod) => edit({ method: m, handlers });
  const setPath = (p: string) => (setRefused(false), edit({ path: p }));
  const setHeaders = (h: string) => edit({ headers: h });
  const setBody = (b: string) => edit({ body: b });
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<EndpointResponse | null>(null);
  // The request the answer shown was sent as, said beside it: what is typed may have changed since.
  const [asked, setAsked] = useState('');
  // Send pressed while the address still has a part in brackets: the address is marked, and nothing is sent.
  const [refused, setRefused] = useState(false);
  // Stop pressed: what is said in the answer's place is the author's own doing, not a failure.
  const [stopped, setStopped] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  // Focus goes to the address once its refusal shows, so the refusal is what is read there.
  useEffect(() => {
    if (refused) address.current?.focus();
  }, [refused]);
  const current = useRef(opening);
  current.current = opening;
  // Each request's number: an answer to one sent before another endpoint was chosen, or another request, is dropped.
  const sent = useRef(0);
  // The number of this tester's own request still under way, or 0: only that one is ever called off from here, by the
  // id it was sent with, so moving between endpoints, or closing, never stops a request another tester sent (#3056).
  const waiting = useRef(0);
  // Its own id, never the fixed heading id, so a tester opened again never reuses an earlier one's request ids.
  const requestId = (n: number) => `${ownId}-${n}`;
  const callOff = () => {
    if (!waiting.current) return;
    const id = requestId(waiting.current);
    waiting.current = 0;
    void api.project.stopEndpointRequest(id).catch(() => undefined);
  };
  // Another endpoint chosen: its route is what is tested next.
  useEffect(() => {
    // A request still under way is for the endpoint left behind: it is called off.
    callOff();
    sent.current++;
    setAnswer(null);
    setSending(false);
    setRefused(false);
  }, [route, target]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closed with a request under way (the code workspace shut, the project closed): nobody waits for its answer.
  useEffect(() => () => callOff(), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Stop pressed: the request is called off, and whatever answer it still gets is dropped. */
  const stop = () => {
    callOff();
    sent.current++;
    setSending(false);
    setStopped(true);
    setAnswer({ ok: false, message: 'The request was stopped.' });
  };
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const send = async () => {
    setSending(true);
    setStopped(false);
    setAnswer(null);
    setAsked(`${method} ${path.trim()}`);
    const at = opening;
    const asked = ++sent.current;
    waiting.current = asked;
    const r = await api.project
      .sendEndpointRequest(
        { method, path: path.trim(), headers: parseHeaderLines(headers), ...(hasBody && body ? { body } : {}) },
        at,
        requestId(asked)
      )
      .catch((e: unknown): EndpointResponse => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    if (waiting.current === asked) waiting.current = 0;
    if (current.current !== at || sent.current !== asked) return;
    setSending(false);
    setAnswer(r);
  };
  const shown = answer?.ok ? shownBody(answer.body, answer.headers) : null;
  // An address with parameters (`/api/appointments/[id]`) is tested at one it answers, its parts filled in.
  const unfilled = /\[[^\]/]*\]/.test(path.split('?', 1)[0]);
  const hintId = `${labelId}-path-hint`;
  /** Send, from the button, Enter in the address, or Cmd/Ctrl+Enter anywhere in the request; refused at the address while a part is in brackets. */
  const trySend = () => {
    if (sending || !previewReady || !path.trim()) return;
    if (unfilled) {
      // Again while already refused: said again, as a fresh alert.
      setRefused(false);
      requestAnimationFrame(() => setRefused(true));
      return;
    }
    void send();
  };
  // The methods the endpoint answers first; the rest apart, each answered 405 Method Not Allowed. Only while the address
  // is one this endpoint answers: typed to go elsewhere, what answers it is not known here, so no method is set apart.
  const aimed = endpointAnswers(route, path.trim().split(/[?#]/, 1)[0]);
  const handles = (m: EndpointMethod) => !aimed || answers(methods, m);
  const unhandled = ENDPOINT_METHODS.filter((m) => !handles(m));
  const option = (m: EndpointMethod) => (
    <option key={m} value={m}>
      {m}
    </option>
  );
  return (
    <div
      className="ep-tester"
      role="group"
      aria-labelledby={labelId}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.defaultPrevented) return;
        e.preventDefault();
        trySend();
      }}
    >
      <div className={heading ? 'ss-group-label' : 'sr-only'} id={labelId}>
        Test a request
      </div>
      {/* Method, address and Send on one line, as every request tool has them; Stop takes Send's place while it waits. */}
      <form
        className="ep-request"
        onSubmit={(e) => {
          e.preventDefault();
          trySend();
        }}
      >
        <select
          className="select ep-method"
          aria-label="Method"
          value={method}
          onChange={(e) => setMethod(e.target.value as EndpointMethod)}
        >
          {unhandled.length ? (
            <>
              <optgroup label="Handled">{ENDPOINT_METHODS.filter(handles).map(option)}</optgroup>
              <optgroup label="No handler">{unhandled.map(option)}</optgroup>
            </>
          ) : (
            ENDPOINT_METHODS.map(option)
          )}
        </select>
        {/* The address and Send stay together, so a narrow pane never leaves Send on a line of its own. */}
        <span className="ep-target">
          <input
            ref={address}
            className="input code ep-path"
            dir="ltr"
            aria-label="Address and query"
            value={path}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            placeholder="/api/search?q=chairs"
            aria-describedby={unfilled ? hintId : undefined}
            aria-invalid={(refused && unfilled) || undefined}
            onChange={(e) => setPath(e.target.value)}
          />
          {/* Keyed apart, so Stop is never the same button turned Send under the click that stopped it, which would send
              again as the click finishes. */}
          {sending ? (
            <button key="stop" type="button" className="btn ep-send" onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              key="send"
              type="submit"
              className="btn btn-primary ep-send"
              disabled={!previewReady || !path.trim()}
              aria-keyshortcuts="Meta+Enter Control+Enter"
            >
              Send
            </button>
          )}
        </span>
      </form>
      {/* The hint, until Send is pressed with a part still in brackets: then the same words are the address's refusal. */}
      {unfilled &&
        (refused ? (
          <p key="refused" className="ep-path-hint field-error" id={hintId} role="alert">
            Replace each part in brackets with a value to test, as <code>{exampleAddress(route)}</code>.
          </p>
        ) : (
          <p key="hint" className="faint ep-path-hint" id={hintId}>
            Replace each part in brackets with a value to test, as <code>{exampleAddress(route)}</code>.
          </p>
        ))}
      {!handles(method) && (
        <p className="faint ep-line">
          {route} has no {method} handler, so expect 405 Method Not Allowed.
        </p>
      )}
      {unsaved && (
        <p className="ep-note ep-unsaved" role="note">
          <Info aria-hidden="true" />
          <span>Requests run the saved code: save your changes to test them.</span>
        </p>
      )}
      {!previewReady && (
        <p className="faint ep-line">{starting ? 'The preview is starting…' : 'The preview isn’t running, so requests can’t be sent.'}</p>
      )}
      <Field label="Headers" hint="One per line, as Name: value.">
        <CodeArea className="ep-headers-text" rows={3} value={headers} onChange={(e) => setHeaders(e.target.value)} />
      </Field>
      {hasBody && (
        <Field
          label="Body"
          hint={
            <span className="code-example">
              For example, <code>{'{ "q": "chairs" }'}</code>
            </span>
          }
        >
          <CodeArea className="ep-body-text" rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
      )}
      {/* The short result alone is announced; the answer's headers and body follow it, outside the live region. */}
      <div className="ep-result" aria-live="polite">
        {sending ? (
          <p className="faint ep-line">Waiting for the answer…</p>
        ) : answer && !answer.ok ? (
          <p className={stopped ? 'faint ep-line' : 'ep-error field-error'}>{answer.message}</p>
        ) : answer?.ok ? (
          <div className="ep-status">
            <span className={`ep-code${answer.status >= 500 ? ' is-error' : ''}`}>
              {answer.status >= 500 && <CircleAlert aria-hidden="true" />}
              {answer.status} {answer.statusText}
            </span>
            <Facts className="ep-meta">
              {`${answer.ms} ms`}
              {size(answer.body, answer.truncated)}
              {shown?.json ? 'JSON' : ''}
            </Facts>
            <code className="ep-asked" title={asked}>
              {asked}
            </code>
          </div>
        ) : null}
      </div>
      {answer?.ok && (
        <div className="ep-answer">
          <details className="ep-headers">
            <summary>Response headers ({answer.headers.length})</summary>
            <pre className="ep-pre" tabIndex={0} aria-label="Response headers">
              {answer.headers.map(([n, v]) => `${n}: ${v}`).join('\n')}
            </pre>
          </details>
          <pre className="ep-pre ep-body" tabIndex={0} aria-label="Response body">
            {shown?.text || <span className="faint">(empty body)</span>}
          </pre>
          {answer.truncated && <p className="faint ep-line">Only the first 1 MB of the answer is shown.</p>}
        </div>
      )}
    </div>
  );
}

/**
 * Sent when a variable is changed from one copy of the variables (Site settings, the code workspace), with that copy's
 * id: the others read them again, so none keeps showing what was there before (#3056).
 */
const ENV_CHANGED = 'siteorigin:endpoint-env-changed';

/** How many variables there are, and how many declared ones still need a value on this computer. */
export interface VariableTally {
  total: number;
  unset: number;
}

/** The endpoints' environment variables: declared by name, each with a value kept on this computer or not. */
/**
 * `publishLink`: Publish to web as a link to the Publish dialog. Off where opening it would replace a dialog with
 * unsaved work in it (the code workspace), where it is named only. `labelId`: its heading's id, fixed in Site settings;
 * its own otherwise. `heading`: false where a card or a tab already names it (Site settings' Environment variables, the
 * code workspace), which keeps it for assistive technology only. `onTally`: told what the variables come to, for a
 * closed card to say.
 */
export function EndpointVariables({
  opening,
  readOnly,
  onDeclared,
  onTally,
  publishLink = true,
  labelId: fixedId,
  heading = true,
  readAgain = 0
}: {
  opening: string;
  readOnly: boolean;
  onDeclared?: (names: string[] | null) => void;
  onTally?: (tally: VariableTally | null) => void;
  publishLink?: boolean;
  labelId?: string;
  heading?: boolean;
  /** Read again each time it changes (the code workspace's tab chosen, #3056), as for Chat's way here. */ readAgain?: number;
}) {
  const ownId = useId();
  const labelId = fixedId ?? ownId;
  const root = useRef<HTMLDivElement>(null);
  const [env, setEnv] = useState<EndpointEnvironment | null>(null);
  // The names an endpoint may import, each time they change: none checked while the project keeps its own declarations.
  const declaredKey = env?.declarations === 'managed' ? JSON.stringify(env.variables.filter((v) => v.declared).map((v) => v.name)) : null;
  useEffect(() => {
    onDeclared?.(declaredKey === null ? null : (JSON.parse(declaredKey) as string[]));
  }, [declaredKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const tallyKey = env ? `${env.variables.length} ${env.variables.filter((v) => v.declared && !v.local).length}` : '';
  useEffect(() => {
    const [total, unset] = tallyKey.split(' ').map(Number);
    onTally?.(tallyKey ? { total, unset } : null);
  }, [tallyKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // What went wrong, said where it was asked: under the add form ('add'), under a variable's row (its name), or at the foot.
  // Each one numbered, so the same refusal twice is a new alert, said again.
  const [problem, setProblem] = useState<{ text: string; at: string | null; n: number } | null>(null);
  const refusals = useRef(0);
  const setError = (text: string | null, at: string | null = null) =>
    setProblem(text === null ? null : { text, at, n: ++refusals.current });
  // Focus goes to the field refused, once its alert is there: the add form's name or value, or a row's value (typed, or
  // the source secret it comes from). A write that failed with nothing to correct ('add-form', the foot) leaves focus.
  useEffect(() => {
    const at = problem?.at;
    if (!at || at === 'add-form') return;
    const box = root.current;
    const row = `[data-var="${CSS.escape(at)}"] .ep-var-edit`;
    const field =
      at === 'add'
        ? box?.querySelector<HTMLElement>('.ep-var-add .ep-var-field-name input')
        : at === 'add-value'
          ? box?.querySelector<HTMLElement>('.ep-var-add input[type="password"]')
          : (box?.querySelector<HTMLElement>(`${row} input`) ?? box?.querySelector<HTMLElement>(`${row} select`));
    field?.focus();
  }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where focus was as a change began. A change can take the control pressed away (Declare, Clear, Remove) or hold it
  // disabled while it runs: once it is done, focus that has fallen to the page goes back to the control, else to its
  // row's next action, else to the row beside one removed, else to the add form.
  const held = useRef<{ el: HTMLElement | null; name: string | null; near: string | null } | null>(null);
  const [settled, setSettled] = useState(0);
  const hold = (name: string | null) => {
    const box = root.current;
    const at = document.activeElement instanceof HTMLElement && box?.contains(document.activeElement) ? document.activeElement : null;
    const row =
      at?.closest<HTMLElement>('[data-var]') ?? (name ? box?.querySelector<HTMLElement>(`[data-var="${CSS.escape(name)}"]`) : null);
    const near = row ? ((row.nextElementSibling ?? row.previousElementSibling)?.getAttribute('data-var') ?? null) : null;
    held.current = { el: at, name: row?.dataset.var ?? name, near };
  };
  useEffect(() => {
    const h = held.current;
    held.current = null;
    const box = root.current;
    const now = document.activeElement;
    if (!h || !box || (now && now !== document.body)) return;
    const usable = (el: Element | null | undefined) =>
      el instanceof HTMLElement && el.isConnected && !el.matches(':disabled') ? el : null;
    const row = (n: string | null) => (n ? box.querySelector<HTMLElement>(`[data-var="${CSS.escape(n)}"]`) : null);
    const action = (n: string | null) => row(n)?.querySelector('.ep-var-value, .ep-var-actions button');
    (usable(h.el) ?? usable(action(h.name)) ?? usable(action(h.near)) ?? usable(box.querySelector('.ep-var-add input')))?.focus();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  /** The source secret whose value a variable is given, in place of a value typed (#3045): '' for a typed one. */
  const [editFrom, setEditFrom] = useState('');
  const [addFrom, setAddFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef(opening);
  current.current = opening;
  // Each read or change of the environment in turn: only the latest one's answer is shown, so a slow first read can
  // never take back a variable declared since, nor bring back the mark on an endpoint that imports it (#3050).
  const asked = useRef(0);
  // A change or reload of the author's under way: Chat's read waits for it, then reads again, so neither answer is lost.
  const writing = useRef(0);
  const readLater = useRef(false);
  const readNow = useRef<() => void>(() => undefined);
  const wrote = () => {
    if (--writing.current || !readLater.current) return;
    readLater.current = false;
    // Once the author's own answer has been shown, never before it.
    setTimeout(() => {
      // Another change of the author's started meanwhile: the read waits for that one too.
      if (writing.current) readLater.current = true;
      else readNow.current();
    }, 0);
  };
  useEffect(() => {
    const read = () => {
      const at = opening;
      const n = ++asked.current;
      void api.project
        .endpointEnvironment(at)
        .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }))
        .then((r) => {
          if (current.current !== at || asked.current !== n) return;
          if (r.ok) setEnv(r.environment);
          else setError(r.message);
        });
    };
    readNow.current = read;
    read();
    // Read again as Chat brings the author here (#3062): a variable the AI declared since shows, to be given its value.
    const shown = () => {
      if (writing.current) readLater.current = true;
      else read();
    };
    // Changed from another copy: read again here too, after a change of this one's own under way.
    const changed = (e: Event) => (e as CustomEvent<string>).detail !== ownId && shown();
    window.addEventListener(ENDPOINTS_SHOWN, shown);
    window.addEventListener(ENV_CHANGED, changed);
    // And as a source secret is linked to a variable, or kept apart from it, in Connect external source (#3045).
    const off = onCredentialsChanged((origin) => origin !== asked && shown());
    return () => {
      window.removeEventListener(ENDPOINTS_SHOWN, shown);
      window.removeEventListener(ENV_CHANGED, changed);
      off();
    };
  }, [opening]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The external sources' secrets beside the variables (#3045): those with values of their own, and those sharing a variable's. */
  const own = env?.sourceSecrets?.own ?? [];
  const linked = env?.sourceSecrets?.linked ?? [];
  const usedBy = (name: string) => linked.filter((l) => l.env === name).map((l) => l.name);
  const names = (list: string[]) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]);
  const stopsSigningIn = (name: string) => {
    const used = usedBy(name);
    return used.length
      ? ` The source secret${used.length > 1 ? 's' : ''} ${names(used)} sign${used.length > 1 ? '' : 's'} in with its value: ${used.length > 1 ? 'their sources' : 'its source'} can’t sync until ${name} has a value again.`
      : '';
  };
  // Linked to a variable no longer here: the source cannot sign in until it is again.
  const gone = linked.filter((l) => !env?.variables.some((v) => v.name === l.env));
  // Asked to read again: after a change of the author's under way, never in its place (its answer would be dropped).
  useEffect(() => {
    if (!readAgain) return;
    if (writing.current) readLater.current = true;
    else readNow.current();
  }, [readAgain]);
  const reload = async () => {
    hold(null);
    try {
      await reloadNow();
    } finally {
      setSettled((n) => n + 1);
    }
  };
  const reloadNow = async () => {
    setBusy(true);
    const at = opening;
    const n = ++asked.current;
    writing.current++;
    const r = await api.project
      .reloadEndpointEnvironment(at)
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        wrote();
        setBusy(false);
      });
    if (current.current !== at) return;
    if (r.ok) {
      if (asked.current === n) setEnv(r.environment);
      setError(null);
    } else setError(r.message);
  };
  /** Make a change, any refusal said at `at` (see `problem`). */
  const change = async (c: EndpointVariableChange, at: string | null = c.name) => {
    hold(c.name);
    try {
      return await changeNow(c, at);
    } finally {
      setSettled((n) => n + 1);
    }
  };
  const changeNow = async (c: EndpointVariableChange, at: string | null): Promise<boolean> => {
    setBusy(true);
    const opened = opening;
    const n = ++asked.current;
    writing.current++;
    const r = await api.project
      .changeEndpointVariable(c, opened)
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        wrote();
        setBusy(false);
      });
    if (current.current !== opened) return false;
    if (!r.ok) {
      setError(r.message, at);
      // Part of it may have been made (a value given, its secret not linked): what is there now is read again, once
      // no other change of the author's is under way.
      if (writing.current) readLater.current = true;
      else readNow.current();
      return false;
    }
    if (asked.current === n) setEnv(r.environment);
    setError(null);
    window.dispatchEvent(new CustomEvent(ENV_CHANGED, { detail: ownId }));
    // Connect external source shows which secrets share a variable, and whether they can sign in with it.
    credentialsChanged(asked);
    return true;
  };
  const addFromOwn = own.includes(addFrom) ? addFrom : '';
  const add = async () => {
    const n = name.trim() || (addFromOwn ? secretEnvName(addFromOwn) : '');
    const badName = envNameProblem(n);
    if (badName) return setError(badName, 'add');
    const badValue = !addFromOwn && value ? envValueProblem(value) : null;
    if (badValue) return setError(badValue, 'add-value');
    // Never a variable's value replaced by adding it again: that is its own Change value, which says what it replaces.
    const there = env?.variables.find((v) => v.name === n);
    if (addFromOwn && there)
      return setError(
        `${n} is already a variable here: give it ${addFromOwn}’s value with its ${there.local ? 'Change value' : 'Set value'} instead.`,
        'add'
      );
    // Refused by the write itself, nothing in a field to correct: said under the form, the fields left unmarked.
    if (await change({ name: n, declare: true, ...(addFromOwn ? { fromSourceSecret: addFromOwn } : value ? { value } : {}) }, 'add-form')) {
      setName('');
      setValue('');
      setAddFrom('');
    }
  };
  /** Close a variable's value form, what was typed in it gone, focus going back to the button that opened it. */
  const closeEdit = (name: string) => {
    setEditing(null);
    setEditValue('');
    setEditFrom('');
    if (problem?.at === name) setError(null);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-var="${CSS.escape(name)}"] .ep-var-value`)?.focus());
  };
  // Private and public apart (#3041): a public value goes to every visitor, so the two are never mistaken for each other.
  // Declarations of the developer's own decide that for themselves, whatever the names, so theirs are one list.
  const groups: Array<{ kind: 'private' | 'public' | 'own'; label: string; note: string; variables: EnvVariable[] }> =
    env?.declarations === 'own'
      ? [{ kind: 'own', label: 'Variables', note: 'your project’s declarations say which are public', variables: env.variables }]
      : [
          {
            kind: 'private',
            label: 'Private',
            note: 'endpoints only, never sent to the browser',
            variables: env?.variables.filter((v) => !isPublicEnvName(v.name)) ?? []
          },
          {
            kind: 'public',
            label: 'Public',
            note: 'sent to every visitor’s browser, never a secret',
            variables: env?.variables.filter((v) => isPublicEnvName(v.name)) ?? []
          }
        ];
  const refusalId = useId();
  const refusal = (at: string | null) =>
    problem && problem.at === at ? (
      <p key={problem.n} className="ep-error field-error" role="alert" id={refusalId}>
        {problem.text}
      </p>
    ) : null;
  const row = (v: EnvVariable) => {
    const used = usedBy(v.name);
    const from = own.includes(editFrom) ? editFrom : '';
    const open = editing === v.name && !readOnly;
    // What it needs next is its one button with an edge: Declare, or Set value; a value it has is changed from a quiet one.
    const next = !v.declared || !v.local;
    const State = !v.declared ? CircleHelp : v.local ? CircleCheck : CircleDashed;
    return (
      <li key={v.name} className={`ep-var${open ? ' is-editing' : ''}`} data-var={v.name}>
        <div className="ep-var-main">
          <code className="ep-var-name">{v.name}</code>
          <span className={`ep-var-state${v.declared && !v.local ? ' is-unset' : ''}`}>
            <State aria-hidden="true" />
            {!v.declared ? 'In .env, not declared' : v.local ? 'Set on this computer' : 'Not set on this computer'}
          </span>
          {used.length > 0 && (
            <span className="ep-var-state ep-var-shared">{`Shared with source secret${used.length > 1 ? 's' : ''} ${names(used)}`}</span>
          )}
        </div>
        {!readOnly && (
          <span className="ep-var-actions">
            {!v.declared && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change({ name: v.name, declare: true })}>
                Declare
              </button>
            )}
            {/* Declared first, then given its value; gone while its own form is open, whose Cancel stands in for it. */}
            {v.declared && !open && (
              <button
                type="button"
                className={`btn btn-sm ep-var-value${next ? '' : ' btn-ghost'}`}
                disabled={busy}
                onClick={() => {
                  setEditing(v.name);
                  setEditValue('');
                  setEditFrom('');
                  if (problem?.at && problem.at !== 'add' && problem.at !== 'add-value') setError(null);
                }}
                aria-expanded={false}
              >
                {v.local ? 'Change value' : 'Set value'}
              </button>
            )}
            {/* Only a declared variable's value is cleared on its own: one only in .env goes whole, by Remove. A row with
                nothing to clear keeps the place, so every row's actions line up. */}
            {!(v.local && v.declared) && <span className="ep-var-slot" aria-hidden="true" />}
            {v.local && v.declared && (
              <Tooltip label="Clear value">
                <button
                  type="button"
                  className="icon-btn md"
                  disabled={busy}
                  aria-label={`Clear value of ${v.name}`}
                  onClick={() =>
                    void (
                      used.length
                        ? confirmDialog({
                            title: `Clear ${v.name}’s value?`,
                            body: `Its value on this computer goes.${stopsSigningIn(v.name)}`,
                            subject: v.name,
                            confirmLabel: 'Clear value',
                            tone: 'caution'
                          })
                        : Promise.resolve(true)
                    ).then((ok) => ok === true && change({ name: v.name, value: null }))
                  }
                >
                  <Eraser aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            <Tooltip label="Remove">
              <button
                type="button"
                className="icon-btn md"
                disabled={busy}
                aria-label={`Remove ${v.name}`}
                onClick={() =>
                  void confirmDialog({
                    title: `Remove ${v.name}?`,
                    body: v.declared
                      ? `Its declaration goes, and so does its value on this computer. Code that reads it gets nothing.${stopsSigningIn(v.name)}`
                      : `Its line in .env goes, and with it its value on this computer.${stopsSigningIn(v.name)}`,
                    subject: v.name,
                    confirmLabel: 'Remove',
                    tone: 'caution'
                  }).then((ok) => ok === true && change({ name: v.name, declare: false, value: null }))
                }
              >
                <Trash2 aria-hidden="true" />
              </button>
            </Tooltip>
          </span>
        )}
        {open && (
          <form
            className="ep-var-edit"
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              closeEdit(v.name);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const done = (ok: boolean) => ok && closeEdit(v.name);
              if (from) return void change({ name: v.name, fromSourceSecret: from }).then(done);
              const refused = envValueProblem(editValue);
              if (refused) return setError(refused, v.name);
              void change({ name: v.name, value: editValue }).then(done);
            }}
          >
            {own.length > 0 && (
              <select
                className="select"
                aria-label={`Where ${v.name}’s value comes from`}
                aria-invalid={(!!from && problem?.at === v.name) || undefined}
                aria-describedby={from && problem?.at === v.name ? refusalId : undefined}
                value={from}
                autoFocus
                onChange={(e) => setEditFrom(e.target.value)}
              >
                <option value="">A value typed here</option>
                {own.map((s) => (
                  <option key={s} value={s}>
                    {`Source secret ${s}`}
                  </option>
                ))}
              </select>
            )}
            {!from && (
              <input
                className="input"
                type="password"
                autoComplete="off"
                autoFocus={own.length === 0}
                aria-label={`Value of ${v.name}`}
                aria-invalid={problem?.at === v.name || undefined}
                aria-describedby={problem?.at === v.name ? refusalId : undefined}
                value={editValue}
                onChange={(e) => (setEditValue(e.target.value), problem?.at === v.name && setError(null))}
              />
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save value
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => closeEdit(v.name)}>
              Cancel
            </button>
            {from ? (
              <p className="faint ep-var-hint">{`${v.name} is given ${from}’s value, kept once, here: ${from} then signs in with ${v.name}’s value, and changing it changes both.`}</p>
            ) : (
              used.length > 0 && (
                <p className="faint ep-var-hint">{`${names(used)} sign${used.length > 1 ? '' : 's'} in with this value too: changing it here changes it for ${used.length > 1 ? 'their sources' : 'its source'}.`}</p>
              )
            )}
          </form>
        )}
        {refusal(v.name)}
      </li>
    );
  };
  // Said of a name being typed, beside the value it would be given; a project of its own declarations is told above.
  const publicNoteId = useId();
  const nameId = useId();
  const fromId = useId();
  const valueId = useId();
  const addingPublic = env?.declarations === 'managed' && isPublicEnvName(name.trim()) && !envNameProblem(name.trim());
  const ready = !!name.trim() || !!addFromOwn;
  return (
    <div ref={root} className="ep-env" role="group" aria-labelledby={labelId}>
      {/* Its name, for the group; where a card or tab title already shows it, for assistive technology alone. */}
      <div className={heading ? 'ss-group-label' : 'sr-only'} id={labelId} tabIndex={-1}>
        Environment variables
      </div>
      <p className="ep-intro">
        Values stay in <code>.env</code> on this computer, for the preview, and are never saved in versions. Endpoints read a private one
        with <code>import {'{ NAME }'} from '$app/env/private'</code>; any code reads a public one with{' '}
        <code>import {'{ PUBLIC_NAME }'} from '$app/env/public'</code>.
      </p>
      {env?.declarations === 'own' && (
        <p className="ep-note" role="note">
          <Info aria-hidden="true" />
          <span>
            Your project declares its variables itself, in <code>src/env.js</code> or <code>src/env.ts</code>: declare new ones there too.
            Its declarations say which are public, and a public one’s value reaches browsers, in the preview too. A static website exported
            or published from here has the values of those named <code>{PUBLIC_ENV_PREFIX}…</code> built in from <code>.env</code>.
          </span>
        </p>
      )}
      {env === null && !problem && <p className="faint ep-line">Reading the variables…</p>}
      {env && env.variables.length === 0 && (
        <p className="faint ep-line">No variables yet. Add one below, such as an API key an endpoint sends on.</p>
      )}
      {groups.map(
        (g) =>
          g.variables.length > 0 && (
            <div key={g.kind} className="ep-var-group" data-testid={`ep-vars-${g.kind}`}>
              <div className="ep-var-group-label">
                {g.label} <span className="ep-var-group-note">({g.note})</span>
              </div>
              <ul className="ep-vars" aria-label={`${g.label} environment variables`}>
                {g.variables.map(row)}
              </ul>
            </div>
          )
      )}
      {gone.map((l) => (
        <p key={l.name} className="ep-note" role="note">
          <Info aria-hidden="true" />
          <span>
            The source secret <code>{l.name}</code> shares the value of <code>{l.env}</code>, which this project no longer has: its source
            can’t sync until <code>{l.env}</code> is added again with a value, or it is given a value of its own in Connect external source.
          </span>
        </p>
      ))}
      {!readOnly && (
        <form
          className="ep-var-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <div className="ep-var-field ep-var-field-name">
            <label htmlFor={nameId}>Variable name</label>
            <input
              id={nameId}
              className="input code"
              placeholder={addFromOwn ? secretEnvName(addFromOwn) : 'SEARCH_API_KEY'}
              spellCheck={false}
              aria-invalid={problem?.at === 'add' || undefined}
              aria-describedby={problem?.at === 'add' ? refusalId : undefined}
              value={name}
              onChange={(e) => (setError(null), setName(e.target.value))}
            />
          </div>
          {own.length > 0 && (
            <div className="ep-var-field">
              <label htmlFor={fromId}>Where its value comes from</label>
              <select id={fromId} className="select" value={addFromOwn} onChange={(e) => (setError(null), setAddFrom(e.target.value))}>
                <option value="">A value typed here</option>
                {own.map((s) => (
                  <option key={s} value={s}>
                    {`Source secret ${s}`}
                  </option>
                ))}
              </select>
            </div>
          )}
          {!addFromOwn && (
            <div className="ep-var-field">
              <label htmlFor={valueId}>Value (optional)</label>
              <input
                id={valueId}
                className="input"
                type="password"
                autoComplete="off"
                aria-invalid={problem?.at === 'add-value' || undefined}
                aria-describedby={
                  [addingPublic ? publicNoteId : '', problem?.at === 'add-value' ? refusalId : ''].filter(Boolean).join(' ') || undefined
                }
                value={value}
                onChange={(e) => (problem?.at === 'add-value' && setError(null), setValue(e.target.value))}
              />
            </div>
          )}
          <button type="submit" className={`btn${ready ? ' btn-primary' : ''}`} disabled={busy}>
            Add variable
          </button>
          {addingPublic && (
            <p id={publicNoteId} className="ep-note ep-var-public-note" role="note" data-testid="ep-var-public-note">
              <Info aria-hidden="true" />
              <span>
                {name.trim()} is public: its value is sent to every visitor’s browser and built into a static website. Never put a secret in
                it.
              </span>
            </p>
          )}
          {refusal('add') ?? refusal('add-value') ?? refusal('add-form')}
        </form>
      )}
      {refusal(null)}
      <div className="ep-foot-row">
        <p className="faint ep-foot">
          Changing a variable here starts the preview again, so endpoints read the new value. Edited <code>.env</code> yourself? Start it
          again to read it.
        </p>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reload()}>
          Restart preview
        </button>
      </div>
      <p className="faint ep-foot">
        Publishing: a static website has its public values built in. A site with a server reads them where it runs, so set them on its host
        in{' '}
        {publishLink ? (
          <button
            type="button"
            className="link-btn"
            data-testid="ep-env-publish"
            onClick={() => setState({ modal: { kind: 'export', tab: 'publish' } })}
          >
            Publish to web
          </button>
        ) : (
          'Publish to web'
        )}
        , or in the environment of a Node.js server you export.
      </p>
    </div>
  );
}
