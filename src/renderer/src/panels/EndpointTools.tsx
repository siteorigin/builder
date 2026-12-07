/**
 * The request tester and the environment variables of the project's own API endpoints (#1481), shared by the API
 * endpoints panel in Site settings and the code workspace (#3056): requests sent to the running preview, with the
 * status, time taken and answer (JSON laid out) shown; and the variables endpoints read, declared by name with a value
 * kept on this computer only. Values are typed here and never shown again: the main process keeps them in the
 * project's .env, which no export or saved version carries (main/project/endpoint-env.ts).
 */
import './EndpointsPanel.css';
import { useEffect, useId, useRef, useState } from 'react';
import {
  ENDPOINT_METHODS,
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
import { api, confirmDialog, setState } from '../store';
import { ENDPOINTS_SHOWN } from '../lib/site-settings';
import { CodeArea, Field } from '../components/ui';

/** A route as a first address to test: its parameters (`[id]`, `[...rest]`) left for the author to fill in. */
const testPath = (route: string) => route;

/**
 * The method to test an endpoint with: the one wanted when the endpoint exports a handler for it (or a `fallback`, or
 * no handler could be read from its text), else the first handler it exports.
 */
function testMethod(wanted: EndpointMethod, methods: readonly string[]): EndpointMethod {
  if (!methods.length || methods.includes(wanted) || methods.includes('fallback')) return wanted;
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

/** Send a request to the preview and show what came back. */
/**
 * `target`: what is tested, when more than its route says (the code workspace's file): a request under way, and the
 * answer shown, go when it changes, as they do when the route does. What was typed is kept by route. `labelId`: its
 * heading's id, fixed in Site settings; its own otherwise.
 */
export function EndpointTester({
  opening,
  route,
  target,
  methods,
  previewReady,
  labelId: fixedId
}: {
  opening: string;
  route: string;
  target?: string;
  methods: string[];
  previewReady: boolean;
  labelId?: string;
}) {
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
  const setPath = (p: string) => edit({ path: p });
  const setHeaders = (h: string) => edit({ headers: h });
  const setBody = (b: string) => edit({ body: b });
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<EndpointResponse | null>(null);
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
  }, [route, target]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closed with a request under way (the code workspace shut, the project closed): nobody waits for its answer.
  useEffect(() => () => callOff(), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Stop pressed: the request is called off, and whatever answer it still gets is dropped. */
  const stop = () => {
    callOff();
    sent.current++;
    setSending(false);
    setAnswer({ ok: false, message: 'The request was stopped.' });
  };
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const send = async () => {
    setSending(true);
    setAnswer(null);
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
  return (
    <div className="ep-tester" role="group" aria-labelledby={labelId}>
      <div className="ss-group-label" id={labelId}>
        Test a request
      </div>
      <div className="ep-request">
        <select
          className="select ep-method"
          aria-label="Method"
          value={method}
          onChange={(e) => setMethod(e.target.value as EndpointMethod)}
        >
          {ENDPOINT_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
              {methods.length && !methods.includes(m) && !methods.includes('fallback') ? ' (no handler)' : ''}
            </option>
          ))}
        </select>
        <input
          className="input code ep-path"
          aria-label="Address and query"
          value={path}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          placeholder="/api/search?q=chairs"
          aria-describedby={unfilled ? hintId : undefined}
          onChange={(e) => setPath(e.target.value)}
        />
      </div>
      {unfilled && (
        <p className="faint ep-path-hint" id={hintId}>
          Replace each part in brackets with a value to test, as {exampleAddress(route)}.
        </p>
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
      <div className="ep-send">
        {!previewReady && <span className="faint">The preview is starting…</span>}
        {sending ? (
          <button type="button" className="btn btn-sm" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn-sm btn-primary" disabled={!previewReady || !path.trim()} onClick={() => void send()}>
            Send
          </button>
        )}
      </div>
      <div aria-live="polite">
        {sending ? (
          <p className="faint">Waiting for the answer…</p>
        ) : answer && !answer.ok ? (
          <p className="ep-error" role="alert">
            {answer.message}
          </p>
        ) : answer?.ok ? (
          <div className="ep-answer">
            <div className="ep-status">
              <span className={`ep-code ${answer.status >= 500 ? 'is-error' : answer.status >= 400 ? 'is-warning' : 'is-ok'}`}>
                {answer.status} {answer.statusText}
              </span>
              <span className="faint">{answer.ms} ms</span>
              {shown?.json && <span className="faint">JSON</span>}
            </div>
            <details className="ep-headers">
              <summary>Response headers ({answer.headers.length})</summary>
              <pre className="ep-pre">{answer.headers.map(([n, v]) => `${n}: ${v}`).join('\n')}</pre>
            </details>
            <pre className="ep-pre ep-body" tabIndex={0} aria-label="Response body">
              {shown?.text || <span className="faint">(empty body)</span>}
            </pre>
            {answer.truncated && <p className="faint">Only the first 1 MB of the answer is shown.</p>}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Sent when a variable is changed from one copy of the variables (Site settings, the code workspace), with that copy's
 * id: the others read them again, so none keeps showing what was there before (#3056).
 */
const ENV_CHANGED = 'siteorigin:endpoint-env-changed';

/** The endpoints' environment variables: declared by name, each with a value kept on this computer or not. */
/**
 * `publishLink`: Publish to web as a link to the Publish dialog. Off where opening it would replace a dialog with
 * unsaved work in it (the code workspace), where it is named only. `labelId`: its heading's id, fixed where a link
 * lands on it (Site settings, #3062); its own otherwise.
 */
export function EndpointVariables({
  opening,
  readOnly,
  onDeclared,
  publishLink = true,
  labelId: fixedId,
  readAgain = 0
}: {
  opening: string;
  readOnly: boolean;
  onDeclared?: (names: string[] | null) => void;
  publishLink?: boolean;
  labelId?: string;
  /** Read again each time it changes (the code workspace's tab chosen, #3056), as for Chat's way here. */ readAgain?: number;
}) {
  const ownId = useId();
  const labelId = fixedId ?? ownId;
  const [env, setEnv] = useState<EndpointEnvironment | null>(null);
  // The names an endpoint may import, each time they change: none checked while the project keeps its own declarations.
  const declaredKey = env?.declarations === 'managed' ? JSON.stringify(env.variables.filter((v) => v.declared).map((v) => v.name)) : null;
  useEffect(() => {
    onDeclared?.(declaredKey === null ? null : (JSON.parse(declaredKey) as string[]));
  }, [declaredKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState<string | null>(null);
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
  const change = async (c: EndpointVariableChange) => {
    setBusy(true);
    const at = opening;
    const n = ++asked.current;
    writing.current++;
    const r = await api.project
      .changeEndpointVariable(c, at)
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        wrote();
        setBusy(false);
      });
    if (current.current !== at) return false;
    if (!r.ok) {
      setError(r.message);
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
    const problem = envNameProblem(n) ?? (!addFromOwn && value ? envValueProblem(value) : null);
    if (problem) return setError(problem);
    // Never a variable's value replaced by adding it again: that is its own Change value, which says what it replaces.
    const there = env?.variables.find((v) => v.name === n);
    if (addFromOwn && there)
      return setError(
        `${n} is already a variable here: give it ${addFromOwn}’s value with its ${there.local ? 'Change value' : 'Set value'} instead.`
      );
    if (await change({ name: n, declare: true, ...(addFromOwn ? { fromSourceSecret: addFromOwn } : value ? { value } : {}) })) {
      setName('');
      setValue('');
      setAddFrom('');
    }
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
  const row = (v: EnvVariable) => {
    const used = usedBy(v.name);
    const from = own.includes(editFrom) ? editFrom : '';
    return (
      <li key={v.name} className="ep-var">
        <code className="ep-var-name">{v.name}</code>
        <span className="faint ep-var-state">
          {!v.declared ? 'In .env, not declared' : v.local ? 'Set on this computer' : 'Not set on this computer'}
        </span>
        {used.length > 0 && (
          <span className="faint ep-var-state ep-var-shared">{`Shared with source secret${used.length > 1 ? 's' : ''} ${names(used)}`}</span>
        )}
        {!readOnly && (
          <span className="ep-var-actions">
            {!v.declared && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change({ name: v.name, declare: true })}>
                Declare
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => (setEditing(editing === v.name ? null : v.name), setEditValue(''), setEditFrom(''))}
              aria-expanded={editing === v.name}
            >
              {v.local ? 'Change value' : 'Set value'}
            </button>
            {v.local && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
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
                Clear value
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              aria-label={`Remove ${v.name}`}
              onClick={() =>
                void confirmDialog({
                  title: `Remove ${v.name}?`,
                  body: `Its declaration goes, and so does its value on this computer. Code that reads it gets nothing.${stopsSigningIn(v.name)}`,
                  subject: v.name,
                  confirmLabel: 'Remove',
                  tone: 'caution'
                }).then((ok) => ok === true && change({ name: v.name, declare: false, value: null }))
              }
            >
              Remove
            </button>
          </span>
        )}
        {editing === v.name && !readOnly && (
          <form
            className="ep-var-edit"
            onSubmit={(e) => {
              e.preventDefault();
              if (from) return void change({ name: v.name, fromSourceSecret: from }).then((ok) => ok && setEditing(null));
              const problem = envValueProblem(editValue);
              if (problem) return setError(problem);
              void change({ name: v.name, value: editValue }).then((ok) => ok && setEditing(null));
            }}
          >
            {own.length > 0 && (
              <select
                className="select"
                aria-label={`Where ${v.name}’s value comes from`}
                value={from}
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
                aria-label={`Value of ${v.name}`}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
              />
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save value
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
      </li>
    );
  };
  // Said of a name being typed, beside the value it would be given; a project of its own declarations is told above.
  const publicNoteId = useId();
  const addingPublic = env?.declarations === 'managed' && isPublicEnvName(name.trim()) && !envNameProblem(name.trim());
  return (
    <div className="ep-env" role="group" aria-labelledby={labelId}>
      {/* Focusable for Chat's way here (#3062), so the author lands at the variables, not out of the tab order. */}
      <div className="ss-group-label" id={labelId} tabIndex={-1}>
        Environment variables
      </div>
      <p className="ep-intro">
        A private variable is read only by endpoints, with <code>import {'{ NAME }'} from '$app/env/private'</code>, and never reaches the
        browser. A public one, named <code>{PUBLIC_ENV_PREFIX}…</code>, is read by any of the site’s code, components included, with{' '}
        <code>import {'{ PUBLIC_NAME }'} from '$app/env/public'</code>: its value is sent to every visitor, so never make a secret public.
        Values typed here stay in <code>.env</code> on this computer, for the preview: they are never saved in versions. A static website
        has its public ones built in when it is exported or published from here. A site with a server reads them where it runs: set them on
        its host in{' '}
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
      {env?.declarations === 'own' && (
        <p className="ep-note" role="note">
          Your project declares its variables itself (<code>src/env.js</code> or <code>src/env.ts</code>), so SiteOrigin Builder leaves the
          declarations as they are: declare new variables there too. They decide which variables are public: a public one’s value is sent to
          browsers, in the preview too. A static website exported or published from here has the values of those named{' '}
          <code>{PUBLIC_ENV_PREFIX}…</code> built in from <code>.env</code>.
        </p>
      )}
      {groups.map(
        (g) =>
          g.variables.length > 0 && (
            <div key={g.kind} className="ep-var-group" data-testid={`ep-vars-${g.kind}`}>
              <div className="ep-var-group-label">
                {g.label} <span className="faint">· {g.note}</span>
              </div>
              <ul className="ep-vars" aria-label={`${g.label} environment variables`}>
                {g.variables.map(row)}
              </ul>
            </div>
          )
      )}
      {gone.map((l) => (
        <p key={l.name} className="ep-note" role="note">
          The source secret <code>{l.name}</code> shares the value of <code>{l.env}</code>, which this project no longer has: its source
          can’t sync until <code>{l.env}</code> is added again with a value, or it is given a value of its own in Connect external source.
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
          <input
            className="input"
            aria-label="Variable name"
            placeholder={addFromOwn ? secretEnvName(addFromOwn) : 'SEARCH_API_KEY'}
            spellCheck={false}
            value={name}
            onChange={(e) => (setError(null), setName(e.target.value))}
          />
          {own.length > 0 && (
            <select
              className="select"
              aria-label="Where its value comes from"
              value={addFromOwn}
              onChange={(e) => (setError(null), setAddFrom(e.target.value))}
            >
              <option value="">A value typed here</option>
              {own.map((s) => (
                <option key={s} value={s}>
                  {`Source secret ${s}`}
                </option>
              ))}
            </select>
          )}
          {!addFromOwn && (
            <input
              className="input"
              type="password"
              autoComplete="off"
              aria-label="Value on this computer (optional)"
              aria-describedby={addingPublic ? publicNoteId : undefined}
              placeholder="Value (optional)"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <button type="submit" className="btn" disabled={busy || (!name.trim() && !addFromOwn)}>
            Add variable
          </button>
          {addingPublic && (
            <p id={publicNoteId} className="ep-note ep-var-public-note" role="note" data-testid="ep-var-public-note">
              {name.trim()} is public: its value is sent to every visitor’s browser and built into a static website. Never put a secret in
              it.
            </p>
          )}
        </form>
      )}
      {error && (
        <p className="ep-error" role="alert">
          {error}
        </p>
      )}
      <div className="ep-foot-row">
        <p className="faint ep-foot">
          Changing a variable here starts the preview again, so endpoints read the new value. Edited .env yourself? Start it again to read
          it.
        </p>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reload()}>
          Restart preview
        </button>
      </div>
    </div>
  );
}
