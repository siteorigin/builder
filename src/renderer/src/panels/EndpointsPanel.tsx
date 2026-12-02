/**
 * The project's own API endpoints, in Site settings with Developer mode on (#1481): its `+server.js` and `+server.ts`
 * files listed by route, made under /api/, edited and saved, and sent test requests against the running preview,
 * with the status, time taken and answer (JSON laid out) shown; and the environment variables they read, declared by
 * name with a value kept on this computer only. Values are typed here and never shown again: the main process keeps
 * them in the project's .env, which no export or saved version carries (main/project/endpoint-env.ts).
 */
import './EndpointsPanel.css';
import { useEffect, useRef, useState } from 'react';
import { ENDPOINT_METHODS, newEndpointProblem, newEndpointRoute, parseHeaderLines, shownBody, type EndpointFile, type EndpointLanguage, type EndpointMethod, type EndpointResponse } from '@shared/endpoints';
import { envNameProblem, envValueProblem, type EndpointEnvironment } from '@shared/endpoint-env';
import { runsOnNode } from '@shared/deploy-target';
import { api, confirmDialog, markDraft, setState, useStore } from '../store';
import { CodeEditor } from '../components/CodeEditor';
import { Field } from '../components/ui';
import { ENDPOINTS_SHOWN, openSiteSettings, SITE_TYPE_CONTROL } from '../lib/site-settings';
import { ENDPOINT_CODE_DRAFT, trackApply } from '../lib/pending';

/** An endpoint open in the editor: the text as saved (`saved`, `hash`) and as edited (`text`). */
interface Open {
  file: string;
  /** The endpoint as listed when it was opened, for the tester while the list has yet to show it. */
  endpoint: EndpointFile;
  language: EndpointLanguage;
  saved: string;
  text: string;
  hash: string;
}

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

export function EndpointsPanel() {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const node = useStore((s) => (s.snapshot ? runsOnNode(s.snapshot.state.site) : false));
  const previewReady = useStore((s) => s.runtime.state === 'ready');
  const [endpoints, setEndpoints] = useState<EndpointFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Where focus goes once the endpoint open is deleted, its editor gone.
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [newRoute, setNewRoute] = useState('');
  const [newLanguage, setNewLanguage] = useState<EndpointLanguage>('ts');
  const [newError, setNewError] = useState<string | null>(null);
  // A new endpoint being made: the form, the list and the endpoint open wait for it (#3044).
  const [creating, setCreating] = useState(false);
  const creatingNow = useRef(false);
  const newRouteInput = useRef<HTMLInputElement>(null);
  // Focus was on the form when it went busy, so it goes back there once it is free again.
  const refocusNew = useRef(false);
  useEffect(() => {
    if (creating || !refocusNew.current) return;
    refocusNew.current = false;
    newRouteInput.current?.focus();
  }, [creating]);
  // An endpoint chosen whose file is still being read. The tester moves to it at once, so nothing typed into the
  // tester meanwhile is replaced when the file arrives (#3044); the editor holds the endpoint open until then.
  const [pending, setPending] = useState<EndpointFile | null>(null);
  // The names the project declares, while the panel keeps its declarations: what an endpoint open may import from
  // $app/env/private (#3050). Null until they are read, or when the project declares its variables itself.
  const [declared, setDeclared] = useState<string[] | null>(null);
  const checkEndpoint = (text: string, language: EndpointLanguage) => api.project.checkEndpoint(text, language, declared);
  const dirty = !!open && open.text !== open.saved;
  useEffect(() => {
    markDraft(ENDPOINT_CODE_DRAFT, dirty);
    return () => markDraft(ENDPOINT_CODE_DRAFT, false);
  }, [dirty]);
  // Anything answered for an earlier opening is dropped, and so is a file read the author has since moved on from.
  const current = useRef(opening);
  current.current = opening;
  const reading = useRef(0);
  /** Call off the file read under way: its answer is dropped, and the tester goes back to the endpoint open. */
  const cancelRead = () => {
    reading.current++;
    setPending(null);
  };
  // Each list read's number: one answered after a later one started is dropped, so a slow read never brings back an
  // endpoint deleted since.
  const listing = useRef(0);
  const shownNow = useRef(open);
  shownNow.current = open;
  const failed = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const refresh = async () => {
    const at = opening;
    const asked = ++listing.current;
    const r = await api.project.listEndpoints(at).catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
    if (current.current !== at || listing.current !== asked) return;
    if (r.ok) {
      setEndpoints(r.endpoints);
      setListError(null);
    } else setListError(r.message);
  };
  /** Whether unsaved changes may go, asking first when there are some. */
  const mayLeave = async () => !saving && !deleting && (!open || !dirty || (await confirmDialog({ title: 'Discard your changes?', body: `Your changes to ${open.file} have not been saved.`, subject: open.file, confirmLabel: 'Discard changes', stayLabel: 'Keep editing', tone: 'caution' })) === true);
  useEffect(() => {
    void refresh();
    // An endpoint added or removed in another editor shows when the author comes back to the app.
    const back = () => void refresh();
    window.addEventListener('focus', back);
    // As Chat brings the author here, an endpoint the AI made or deleted since shows too (#3062).
    window.addEventListener(ENDPOINTS_SHOWN, back);
    return () => {
      window.removeEventListener('focus', back);
      window.removeEventListener(ENDPOINTS_SHOWN, back);
    };
  }, [opening]); // eslint-disable-line react-hooks/exhaustive-deps

  const openFile = async (ep: EndpointFile) => {
    if (creatingNow.current || !(await mayLeave())) return;
    const at = opening;
    const asked = ++reading.current;
    setPending(ep);
    const r = await api.project.readEndpoint(ep.file, at).catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
    if (current.current !== at || reading.current !== asked) return;
    // Unread, the tester goes back to the endpoint still open; what was typed for this one waits for the next try.
    setPending(null);
    if (!r.ok) return setMessage({ text: r.message, tone: 'error' });
    setOpen({ file: ep.file, endpoint: ep, language: ep.language, saved: r.text, text: r.text, hash: r.hash });
    setMessage(null);
  };

  const save = async () => {
    if (!open || saving || deleting || creatingNow.current) return;
    setSaving(true);
    const at = opening;
    const draft = open;
    const saved = api.project.saveEndpoint(draft.file, draft.text, draft.hash, at).catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
    trackApply(saved);
    const r = await saved;
    setSaving(false);
    if (current.current !== at) return;
    if (!r.ok) return setMessage({ text: r.message, tone: 'error' });
    // What was typed while it saved stays unsaved.
    setOpen((o) => (o && o.file === draft.file ? { ...o, saved: draft.text, hash: r.hash } : o));
    setMessage({ text: `Saved ${open.file}. The preview runs the new code at once.`, tone: 'info' });
    void refresh();
  };

  /**
   * Delete the endpoint open, once the author says so (#2141): only while its file still holds what was opened, so a
   * change made in another editor since is never lost unseen. Unsaved changes go with it, as the question says.
   */
  const remove = async () => {
    if (!open || saving || deleting || creatingNow.current) return;
    const draft = open;
    const ok = await confirmDialog({
      title: `Delete ${draft.file}?`,
      body: `The endpoint ${selected?.route ?? draft.file} stops answering in the preview and is left out of the next export.${dirty ? ' Your unsaved changes to it go too.' : ''} Folders under src/routes/api it leaves empty are deleted with it.`,
      subject: draft.file,
      confirmLabel: 'Delete endpoint',
      cancelLabel: 'Keep it',
      tone: 'danger'
    });
    if (ok !== true || shownNow.current?.file !== draft.file) return;
    setDeleting(true);
    const at = opening;
    const deleted = api.project.deleteEndpoint(draft.file, draft.hash, at).catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
    trackApply(deleted);
    const r = await deleted;
    setDeleting(false);
    if (current.current !== at) return;
    if (!r.ok) return setMessage({ text: r.message, tone: 'error' });
    // An endpoint opened while it was deleted stays open.
    if (shownNow.current?.file === draft.file) {
      cancelRead();
      // Focus leaves with the editor only when it was there: a field the author moved to meanwhile keeps it.
      const at = document.activeElement;
      const inEditor = !at || at === document.body || !!at.closest('.ep-editor');
      setOpen(null);
      if (inEditor) refreshButton.current?.focus();
    }
    // Gone from the list at once, so the tester never moves to it again while the list is read.
    setEndpoints((list) => list?.filter((e) => e.file !== draft.file) ?? list);
    setMessage({ text: `Deleted ${draft.file}.`, tone: 'info' });
    void refresh();
  };

  const create = async () => {
    // One at a time: a second submit while one is made (Enter again, a double click) sends nothing.
    if (creatingNow.current) return;
    const route = newEndpointRoute(newRoute);
    if (!route) return setNewError(newEndpointProblem(newRoute.startsWith('/api/') ? newRoute : `/api/${newRoute.replace(/^\/+/, '')}`) ?? 'Enter an address, such as /api/search.');
    // Held from before the question about unsaved changes, so a second submit can't ask it again.
    const fromForm = !!document.activeElement?.closest('.ep-new');
    creatingNow.current = true;
    setCreating(true);
    try {
      if (!(await mayLeave())) return;
      setMessage({ text: `Making ${route}…`, tone: 'info' });
      const at = opening;
      cancelRead();
      const asked = reading.current;
      const r = await api.project.createEndpoint(route, newLanguage, at).catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
      if (current.current !== at) return;
      if (!r.ok) {
        setMessage(null);
        return setNewError(r.message);
      }
      setNewRoute('');
      setNewError(null);
      void refresh();
      // The new endpoint is made once the preview runs it, which can take a moment; the list and the endpoint open
      // wait for it meanwhile, so it opens, and the tester moves to it, without waiting for the list to be read.
      if (reading.current !== asked) return setMessage({ text: `Made ${r.endpoint.file}. Open it from the list.`, tone: 'info' });
      setOpen({ file: r.endpoint.file, endpoint: r.endpoint, language: r.endpoint.language, saved: r.text ?? '', text: r.text ?? '', hash: r.hash });
      setMessage({ text: `Made ${r.endpoint.file}.`, tone: 'info' });
    } finally {
      const at = document.activeElement;
      refocusNew.current = fromForm && (!at || at === document.body);
      creatingNow.current = false;
      setCreating(false);
    }
  };

  const shown = endpoints ?? [];
  const selected = open ? shown.find((e) => e.file === open.file) : undefined;
  // The endpoint tested, with its handlers as the list last read them (found by route when its file was replaced).
  const listed = (ep: EndpointFile) => shown.find((e) => e.file === ep.file) ?? shown.find((e) => e.route === ep.route) ?? ep;
  const chosen = pending ?? open?.endpoint;
  const tested = chosen ? listed(chosen) : shown[0];
  return (
    <div className="ep-panel">
      <p className="ep-intro">
        Your site’s own API endpoints: <code>+server.js</code> and <code>+server.ts</code> files in <code>src/routes</code>. They run on the server, in the preview as you edit and on the
        published site.
      </p>
      {!node && shown.length > 0 && (
        <p className="ep-note" role="note">
          This site is set to Static site, which can’t run endpoints. Publish to web publishes it with a server for them by itself; to export it as a Node.js server,{' '}
          <button type="button" className="link-btn" onClick={() => void openSiteSettings(null, { section: 'site-deployment', control: SITE_TYPE_CONTROL })}>
            choose Site with server
          </button>{' '}
          under Deployment in Site settings. Or add <code>export const prerender = true</code> to one that answers the same every time.
        </p>
      )}
      {listError ? (
        <p className="ep-error" role="alert">
          {listError}
        </p>
      ) : endpoints === null ? (
        <p className="faint">Looking for endpoints…</p>
      ) : shown.length === 0 ? (
        <p className="faint">This project has no endpoints yet.</p>
      ) : (
        <ul className="ep-list" aria-label="Endpoints">
          {shown.map((ep) => (
            <li key={ep.file}>
              <button type="button" className={`ep-item${open?.file === ep.file ? ' is-open' : ''}`} aria-current={open?.file === ep.file || undefined} disabled={creating} onClick={() => void openFile(ep)}>
                <span className="ep-route">{ep.route}</span>
                <span className="ep-methods">{ep.methods.length ? ep.methods.join(' ') : 'no handlers found'}</span>
                <span className="ep-file faint">{ep.file}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button ref={refreshButton} type="button" className="btn btn-sm ep-refresh" onClick={() => void refresh()}>
        Refresh list
      </button>
      {!readOnly && (
        <form
          className="ep-new"
          aria-busy={creating || undefined}
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Field label="New endpoint" error={newError ?? undefined}>
            <input ref={newRouteInput} id="ep-new-route" className="input" value={newRoute} disabled={creating} placeholder="/api/search" spellCheck={false} onChange={(e) => (setNewError(null), setNewRoute(e.target.value))} />
          </Field>
          <div className="ep-new-row">
            <select className="select" aria-label="Language" value={newLanguage} disabled={creating} onChange={(e) => setNewLanguage(e.target.value as EndpointLanguage)}>
              <option value="ts">TypeScript</option>
              <option value="js">JavaScript</option>
            </select>
            <button type="submit" className="btn btn-sm" disabled={creating}>
              {creating ? 'Adding…' : 'Add endpoint'}
            </button>
          </div>
        </form>
      )}
      {open && (
        <div className="ep-editor">
          <div className="ep-editor-head">
            <code className="ep-editor-file">{open.file}</code>
            {!readOnly && (
              <span className="ep-editor-actions">
                <button type="button" className="btn btn-sm" disabled={saving || deleting || creating} aria-label={`Delete ${open.file}`} onClick={() => void remove()}>
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
                <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || saving || deleting || creating} onClick={() => void save()}>
                  {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
                </button>
              </span>
            )}
          </div>
          <CodeEditor key={open.file} value={open.text} language={open.language === 'ts' ? 'typescript' : 'javascript'} check={(text) => checkEndpoint(text, open.language)} checkKey={JSON.stringify(declared)} label={`${open.file} source`} height="320px" readOnly={readOnly} locked={saving || deleting || creating || !!pending} onChange={(text) => setOpen((o) => (o ? { ...o, text } : o))} onSave={() => void save()} saveHint={dirty ? 'saves' : null} inDialog={false} />
        </div>
      )}
      {message && (
        <p className={message.tone === 'error' ? 'ep-error' : 'ep-saved faint'} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
      <EndpointTester key={opening} opening={opening} route={tested?.route ?? '/api/'} methods={tested?.methods ?? []} previewReady={previewReady} />
      <EndpointVariables key={`env-${opening}`} opening={opening} readOnly={readOnly} onDeclared={setDeclared} />
    </div>
  );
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
function EndpointTester({ opening, route, methods, previewReady }: { opening: string; route: string; methods: string[]; previewReady: boolean }) {
  const [drafts, setDrafts] = useState<Record<string, TestDraft>>({});
  const handlers = methods.join(' ');
  /** An endpoint's draft for its handlers as they are now: new, or its method checked again once they changed. */
  const settle = (d: TestDraft | undefined): TestDraft =>
    d && d.handlers === handlers ? d : { method: testMethod(d?.method ?? 'GET', methods), handlers, path: d?.path ?? testPath(route), headers: d?.headers ?? 'content-type: application/json', body: d?.body ?? '' };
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
  // Another endpoint chosen: its route is what is tested next.
  useEffect(() => {
    // A request still under way is for the endpoint left behind: it is called off.
    if (sent.current) void api.project.stopEndpointRequest().catch(() => undefined);
    sent.current++;
    setAnswer(null);
    setSending(false);
  }, [route]);
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const send = async () => {
    setSending(true);
    setAnswer(null);
    const at = opening;
    const asked = ++sent.current;
    const r = await api.project
      .sendEndpointRequest({ method, path: path.trim(), headers: parseHeaderLines(headers), ...(hasBody && body ? { body } : {}) }, at)
      .catch((e: unknown): EndpointResponse => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    if (current.current !== at || sent.current !== asked) return;
    setSending(false);
    setAnswer(r);
  };
  const shown = answer?.ok ? shownBody(answer.body, answer.headers) : null;
  return (
    <div className="ep-tester" role="group" aria-labelledby="ep-tester-label">
      <div className="ss-group-label" id="ep-tester-label">
        Test a request
      </div>
      <div className="ep-request">
        <select className="select ep-method" aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value as EndpointMethod)}>
          {ENDPOINT_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
              {methods.length && !methods.includes(m) && !methods.includes('fallback') ? ' (no handler)' : ''}
            </option>
          ))}
        </select>
        <input className="input ep-path" aria-label="Address and query" value={path} spellCheck={false} placeholder="/api/search?q=chairs" onChange={(e) => setPath(e.target.value)} />
      </div>
      <Field label="Headers" hint="One per line, as Name: value.">
        <textarea id="ep-headers" className="textarea ep-text" rows={2} spellCheck={false} value={headers} onChange={(e) => setHeaders(e.target.value)} />
      </Field>
      {hasBody && (
        <Field label="Body">
          <textarea id="ep-body" className="textarea ep-text" rows={4} spellCheck={false} value={body} placeholder={'{ "q": "chairs" }'} onChange={(e) => setBody(e.target.value)} />
        </Field>
      )}
      <div className="ep-send">
        {!previewReady && <span className="faint">The preview is starting…</span>}
        {sending ? (
          <button type="button" className="btn btn-sm" onClick={() => void api.project.stopEndpointRequest().catch(() => undefined)}>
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

/** The endpoints' environment variables: declared by name, each with a value kept on this computer or not. */
function EndpointVariables({ opening, readOnly, onDeclared }: { opening: string; readOnly: boolean; onDeclared: (names: string[] | null) => void }) {
  const [env, setEnv] = useState<EndpointEnvironment | null>(null);
  // The names an endpoint may import, each time they change: none checked while the project keeps its own declarations.
  const declaredKey = env?.declarations === 'managed' ? JSON.stringify(env.variables.filter((v) => v.declared).map((v) => v.name)) : null;
  useEffect(() => {
    onDeclared(declaredKey === null ? null : (JSON.parse(declaredKey) as string[]));
  }, [declaredKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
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
    window.addEventListener(ENDPOINTS_SHOWN, shown);
    return () => window.removeEventListener(ENDPOINTS_SHOWN, shown);
  }, [opening]);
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
  const change = async (c: { name: string; declare?: boolean; value?: string | null }) => {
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
      return false;
    }
    if (asked.current === n) setEnv(r.environment);
    setError(null);
    return true;
  };
  const add = async () => {
    const n = name.trim();
    const problem = envNameProblem(n) ?? (value ? envValueProblem(value) : null);
    if (problem) return setError(problem);
    if (await change({ name: n, declare: true, ...(value ? { value } : {}) })) {
      setName('');
      setValue('');
    }
  };
  return (
    <div className="ep-env" role="group" aria-labelledby="ep-env-label">
      {/* Focusable for Chat's way here (#3062), so the author lands at the variables, not out of the tab order. */}
      <div className="ss-group-label" id="ep-env-label" tabIndex={-1}>
        Environment variables
      </div>
      <p className="ep-intro">
        Read in an endpoint with <code>import {'{ NAME }'} from '$app/env/private'</code>. Values typed here stay in <code>.env</code> on this computer, for the preview: they are never exported or
        saved in versions. A site with a server reads them where it runs: set them on its host in{' '}
        <button type="button" className="link-btn" data-testid="ep-env-publish" onClick={() => setState({ modal: { kind: 'export', tab: 'publish' } })}>
          Publish to web
        </button>
        , or in the environment of a Node.js server you export.
      </p>
      {env?.declarations === 'own' && (
        <p className="ep-note" role="note">
          Your project declares its variables itself (<code>src/env.js</code> or <code>src/env.ts</code>), so SiteOrigin Builder leaves the declarations as they are: declare new variables there too. They decide which variables are public: a public one’s value is sent to browsers, in the preview too.
        </p>
      )}
      {env && env.variables.length > 0 && (
        <ul className="ep-vars" aria-label="Environment variables">
          {env.variables.map((v) => (
            <li key={v.name} className="ep-var">
              <code className="ep-var-name">{v.name}</code>
              <span className="faint ep-var-state">{!v.declared ? 'In .env, not declared' : v.local ? 'Set on this computer' : 'Not set on this computer'}</span>
              {!readOnly && (
                <span className="ep-var-actions">
                  {!v.declared && (
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change({ name: v.name, declare: true })}>
                      Declare
                    </button>
                  )}
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => (setEditing(editing === v.name ? null : v.name), setEditValue(''))} aria-expanded={editing === v.name}>
                    {v.local ? 'Change value' : 'Set value'}
                  </button>
                  {v.local && (
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void change({ name: v.name, value: null })}>
                      Clear value
                    </button>
                  )}
                  <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Remove ${v.name}`} onClick={() => void confirmDialog({ title: `Remove ${v.name}?`, body: 'Its declaration goes, and so does its value on this computer. Endpoints that read it get nothing.', subject: v.name, confirmLabel: 'Remove', tone: 'caution' }).then((ok) => ok === true && change({ name: v.name, declare: false, value: null }))}>
                    Remove
                  </button>
                </span>
              )}
              {editing === v.name && (
                <form
                  className="ep-var-edit"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const problem = envValueProblem(editValue);
                    if (problem) return setError(problem);
                    void change({ name: v.name, value: editValue }).then((ok) => ok && setEditing(null));
                  }}
                >
                  <input className="input" type="password" autoComplete="off" aria-label={`Value of ${v.name}`} value={editValue} onChange={(e) => setEditValue(e.target.value)} />
                  <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
                    Save value
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <form
          className="ep-var-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input className="input" aria-label="Variable name" placeholder="SEARCH_API_KEY" spellCheck={false} value={name} onChange={(e) => (setError(null), setName(e.target.value))} />
          <input className="input" type="password" autoComplete="off" aria-label="Value on this computer (optional)" placeholder="Value (optional)" value={value} onChange={(e) => setValue(e.target.value)} />
          <button type="submit" className="btn btn-sm" disabled={busy || !name.trim()}>
            Add variable
          </button>
        </form>
      )}
      {error && (
        <p className="ep-error" role="alert">
          {error}
        </p>
      )}
      <div className="ep-foot-row">
        <p className="faint ep-foot">Changing a variable here starts the preview again, so endpoints read the new value. Edited .env yourself? Start it again to read it.</p>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reload()}>
          Restart preview
        </button>
      </div>
    </div>
  );
}
