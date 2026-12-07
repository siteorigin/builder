/**
 * The project's own API endpoints, in Site settings with Developer mode on (#1481): its `+server.js` and `+server.ts`
 * files listed by route, made under /api/, edited and saved, and sent test requests against the running preview,
 * with the status, time taken and answer (JSON laid out) shown; and the environment variables they read, declared by
 * name with a value kept on this computer only. Values are typed here and never shown again: the main process keeps
 * them in the project's .env, which no export or saved version carries (main/project/endpoint-env.ts).
 */
import './EndpointsPanel.css';
import { useEffect, useRef, useState } from 'react';
import { newEndpointProblem, newEndpointRoute, type EndpointFile, type EndpointLanguage } from '@shared/endpoints';
import { runsOnNode } from '@shared/deploy-target';
import { api, confirmDialog, markDraft, useStore } from '../store';
import { CodeEditor } from '../components/CodeEditor';
import { Field } from '../components/ui';
import { ENDPOINTS_SHOWN, openSiteSettings, SITE_TYPE_CONTROL } from '../lib/site-settings';
import { ENDPOINT_CODE_DRAFT, trackApply } from '../lib/pending';
import { EndpointTester, EndpointVariables } from './EndpointTools';
import { RecoveredCodeOffer, useCodeCopy } from '../components/RecoveredCode';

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
  // Unsaved source kept for a crash (#3838), and taken back as this endpoint is read again after one. Not while another
  // endpoint is being read to take its place (the editor is locked then): nothing is put back into one about to go.
  const kept = useCodeCopy({
    key: open && !pending ? `code:endpoint:${open.file}` : null,
    label: open ? `Edit ${open.file}` : '',
    saved: open?.saved ?? null,
    edit: open?.text ?? null,
    restore: (text) => setOpen((o) => (o ? { ...o, text } : o)),
    revert: () => setOpen((o) => (o ? { ...o, text: o.saved } : o))
  });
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
  const mayLeave = async () =>
    !saving &&
    !deleting &&
    (!open ||
      !dirty ||
      (await confirmDialog({
        title: 'Discard your changes?',
        body: `Your changes to ${open.file} have not been saved.`,
        subject: open.file,
        confirmLabel: 'Discard changes',
        stayLabel: 'Keep editing',
        tone: 'caution'
      })) === true);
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
    const saved = api.project
      .saveEndpoint(draft.file, draft.text, draft.hash, at)
      .catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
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
      body: `The endpoint ${selected?.route ?? draft.file} stops answering in the preview and is left out of the website the next time it is published.${dirty ? ' Your unsaved changes to it go too.' : ''} Folders under src/routes/api it leaves empty are deleted with it.`,
      subject: draft.file,
      confirmLabel: 'Delete endpoint',
      cancelLabel: 'Keep it',
      tone: 'danger'
    });
    if (ok !== true || shownNow.current?.file !== draft.file) return;
    setDeleting(true);
    const at = opening;
    const deleted = api.project
      .deleteEndpoint(draft.file, draft.hash, at)
      .catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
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
    if (!route)
      return setNewError(
        newEndpointProblem(newRoute.startsWith('/api/') ? newRoute : `/api/${newRoute.replace(/^\/+/, '')}`) ??
          'Enter an address, such as /api/search.'
      );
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
      const r = await api.project
        .createEndpoint(route, newLanguage, at)
        .catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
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
      setOpen({
        file: r.endpoint.file,
        endpoint: r.endpoint,
        language: r.endpoint.language,
        saved: r.text ?? '',
        text: r.text ?? '',
        hash: r.hash
      });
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
        Your site’s own API endpoints: <code>+server.js</code> and <code>+server.ts</code> files in <code>src/routes</code>. They run on the
        server, in the preview as you edit and on the published site.
      </p>
      {!node && shown.length > 0 && (
        <p className="ep-note" role="note">
          This site is set to Static site, which can’t run endpoints. Publish to web publishes it with a server for them by itself; to
          export it as a Node.js server,{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => void openSiteSettings(null, { section: 'site-deployment', control: SITE_TYPE_CONTROL })}
          >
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
              <button
                type="button"
                className={`ep-item${open?.file === ep.file ? ' is-open' : ''}`}
                aria-current={open?.file === ep.file || undefined}
                disabled={creating}
                onClick={() => void openFile(ep)}
              >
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
          <Field label="New endpoint" hint="A part in brackets is a parameter, as /api/appointments/[id]." error={newError ?? undefined}>
            <input
              ref={newRouteInput}
              id="ep-new-route"
              className="input"
              value={newRoute}
              disabled={creating}
              placeholder="/api/search"
              spellCheck={false}
              onChange={(e) => (setNewError(null), setNewRoute(e.target.value))}
            />
          </Field>
          <div className="ep-new-row">
            <select
              className="select"
              aria-label="Language"
              value={newLanguage}
              disabled={creating}
              onChange={(e) => setNewLanguage(e.target.value as EndpointLanguage)}
            >
              <option value="ts">TypeScript</option>
              <option value="js">JavaScript</option>
            </select>
            <button type="submit" className="btn" disabled={creating}>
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
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={saving || deleting || creating}
                  aria-label={`Delete ${open.file}`}
                  onClick={() => void remove()}
                >
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!dirty || saving || deleting || creating}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
                </button>
              </span>
            )}
          </div>
          <CodeEditor
            key={open.file}
            value={open.text}
            language={open.language === 'ts' ? 'typescript' : 'javascript'}
            check={(text) => checkEndpoint(text, open.language)}
            checkKey={JSON.stringify(declared)}
            label={`${open.file} source`}
            height="320px"
            readOnly={readOnly}
            locked={saving || deleting || creating || !!pending}
            onChange={(text) => setOpen((o) => (o ? { ...o, text } : o))}
            onSave={() => void save()}
            saveHint={dirty ? 'saves' : null}
            inDialog={false}
            wrapScope="endpoint"
          />
          {kept.offer && (
            <RecoveredCodeOffer
              offer={kept.offer}
              onUse={kept.use}
              onDiscard={kept.discard}
              busy={saving || deleting || creating || !!pending}
            />
          )}
        </div>
      )}
      {message && (
        <p className={message.tone === 'error' ? 'ep-error' : 'ep-saved faint'} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
      <EndpointTester
        key={opening}
        labelId="ep-tester-label"
        opening={opening}
        route={tested?.route ?? '/api/'}
        methods={tested?.methods ?? []}
        previewReady={previewReady}
      />
      <EndpointVariables key={`env-${opening}`} labelId="ep-env-label" opening={opening} readOnly={readOnly} onDeclared={setDeclared} />
    </div>
  );
}
