/**
 * The project's own API endpoints, in Site settings with Developer mode on (#1481): its `+server.js` and `+server.ts`
 * files listed by route, made under /api/, edited and saved, and sent test requests against the running preview,
 * with the status, time taken and answer (JSON laid out) shown; and the environment variables they read, declared by
 * name with a value kept on this computer only. Values are typed here and never shown again: the main process keeps
 * them in the project's .env, which no export or saved version carries (main/project/endpoint-env.ts).
 */
import './EndpointsPanel.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { newEndpointProblem, newEndpointRoute, type EndpointFile, type EndpointLanguage } from '@shared/endpoints';
import { runsOnNode } from '@shared/deploy-target';
import { api, confirmDialog, markDraft, useStore } from '../store';
import { CodeEditor } from '../components/CodeEditor';
import { Field } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { ENDPOINTS_SHOWN, openSiteSettings, SITE_TYPE_CONTROL } from '../lib/site-settings';
import { ENDPOINT_CODE_DRAFT, trackApply } from '../lib/pending';
import { EndpointTester, EndpointVariables, type VariableTally } from './EndpointTools';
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

/**
 * The panel's two parts, for a host that gives each a card of its own (Site settings): the endpoints (the list, the
 * one open and its request tester) and their environment variables, with what each comes to for a closed card to say.
 */
export interface EndpointParts {
  endpoints: ReactNode;
  variables: ReactNode;
  /** How many endpoints there are, once they have been listed. */
  count: number | null;
  tally: VariableTally | null;
}

/** `frame`: lays the two parts out; without one they are shown one after the other, the variables last. */
export function EndpointsPanel({ frame }: { frame?: (parts: EndpointParts) => ReactNode }) {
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
  // Each refusal's number: the same refusal twice is a new alert, said again.
  const [refusals, setRefusals] = useState(0);
  // New endpoint's form, opened from the list's head (always there while the project has none).
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  // A new endpoint being made: the form, the list and the endpoint open wait for it (#3044).
  const [creating, setCreating] = useState(false);
  const creatingNow = useRef(false);
  const newRouteInput = useRef<HTMLInputElement>(null);
  // Focus was on the form when it went busy, so it goes back there once it is free again: to the address after a
  // refusal, to the new endpoint's code once it is made and open.
  const refocusNew = useRef<'form' | 'code' | null>(null);
  useEffect(() => {
    const to = refocusNew.current;
    if (creating || !to) return;
    refocusNew.current = null;
    if (to === 'form') return newRouteInput.current?.focus();
    requestAnimationFrame(() => (editor.current?.querySelector<HTMLElement>('.cm-content') ?? addButton.current)?.focus());
  }, [creating]);
  // A refusal's alert is in place before focus goes back to the address, so the address is read with it.
  useEffect(() => {
    if (refusals) newRouteInput.current?.focus();
  }, [refusals]);
  // An endpoint chosen whose file is still being read. The tester moves to it at once, so nothing typed into the
  // tester meanwhile is replaced when the file arrives (#3044); the editor holds the endpoint open until then.
  const [pending, setPending] = useState<EndpointFile | null>(null);
  // The names the project declares, while the panel keeps its declarations: what an endpoint open may import from
  // $app/env/private (#3050). Null until they are read, or when the project declares its variables itself.
  const [declared, setDeclared] = useState<string[] | null>(null);
  const [tally, setTally] = useState<VariableTally | null>(null);
  // An endpoint just opened from the list, or made: its code is brought into view once it shows, under the list.
  const editor = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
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
    reveal.current = true;
    setOpen({ file: ep.file, endpoint: ep, language: ep.language, saved: r.text, text: r.text, hash: r.hash });
    setMessage(null);
  };
  useEffect(() => {
    if (!reveal.current || !open) return;
    reveal.current = false;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    editor.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [open?.file]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save pressed from its button, which gives way to the Saved status once it is done: focus goes on to the code, or
  // back to Save if it failed, unless the author has moved it somewhere else meanwhile.
  const refocusSave = useRef<'code' | 'save' | null>(null);
  useEffect(() => {
    const to = refocusSave.current;
    if (saving || !to) return;
    refocusSave.current = null;
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest('.ep-save')) return;
    requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>(to === 'code' ? '.cm-content' : 'button.ep-save')?.focus());
  }, [saving]);
  const save = async () => {
    if (!open || saving || deleting || creatingNow.current) return;
    const fromButton = !!document.activeElement?.closest('.ep-save');
    setSaving(true);
    const at = opening;
    const draft = open;
    const saved = api.project
      .saveEndpoint(draft.file, draft.text, draft.hash, at)
      .catch((e: unknown) => ({ ok: false as const, message: failed(e) }));
    trackApply(saved);
    const r = await saved;
    refocusSave.current = fromButton ? (r.ok ? 'code' : 'save') : null;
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
    if (!route) {
      setNewError(
        newEndpointProblem(newRoute.startsWith('/api/') ? newRoute : `/api/${newRoute.replace(/^\/+/, '')}`) ??
          'Enter an address, such as /api/search.'
      );
      setRefusals((n) => n + 1);
      return;
    }
    // Held from before the question about unsaved changes, so a second submit can't ask it again.
    const fromForm = !!document.activeElement?.closest('.ep-new');
    creatingNow.current = true;
    setCreating(true);
    let made = false;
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
        setRefusals((n) => n + 1);
        return setNewError(r.message);
      }
      made = true;
      // Made: the form closes, its work done, and the new endpoint's code is where focus goes.
      setAdding(false);
      setNewRoute('');
      setNewError(null);
      void refresh();
      // The new endpoint is made once the preview runs it, which can take a moment; the list and the endpoint open
      // wait for it meanwhile, so it opens, and the tester moves to it, without waiting for the list to be read.
      if (reading.current !== asked) return setMessage({ text: `Made ${r.endpoint.file}. Open it from the list.`, tone: 'info' });
      reveal.current = true;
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
      refocusNew.current = fromForm && (!at || at === document.body || !!at.closest('.ep-new')) ? (made ? 'code' : 'form') : null;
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
  const variables = (
    <EndpointVariables
      key={`env-${opening}`}
      // In Site settings the card's own head is #ep-env-label (Chat's landing, #3062); the group keeps a label of its own.
      labelId={frame ? 'ep-env-group-label' : 'ep-env-label'}
      opening={opening}
      readOnly={readOnly}
      heading={!frame}
      onDeclared={setDeclared}
      onTally={setTally}
    />
  );
  /** Close New endpoint's form, focus going back to the button that opened it. */
  const closeNew = () => {
    setAdding(false);
    setNewError(null);
    setNewRoute('');
    requestAnimationFrame(() => addButton.current?.focus());
  };
  // Open while asked for, and on its own while there is nothing listed to open instead.
  const formShown = !readOnly && (adding || (endpoints !== null && shown.length === 0));
  const messageLine = message && (
    <p
      className={message.tone === 'error' ? 'ep-error field-error' : 'ep-saved faint'}
      role={message.tone === 'error' ? 'alert' : 'status'}
    >
      {message.text}
    </p>
  );
  const body = (
    <>
      <p className="ep-intro">
        Your site’s own server code: <code>+server.js</code> and <code>+server.ts</code> files under <code>src/routes</code>, run in the
        preview and on the published site.
      </p>
      {/* The list leads: how many, the way to add one, and Refresh. */}
      <div className="ep-list-head">
        <span className="ep-list-label">
          {shown.length ? (shown.length === 1 ? '1 endpoint' : `${shown.length} endpoints`) : 'Endpoints'}
        </span>
        <span className="ep-list-actions">
          {/* Gone while its form is open: the form's own label and Cancel stand in for it. */}
          {!readOnly && !formShown && (
            <button
              ref={addButton}
              type="button"
              className="btn btn-sm"
              onClick={() => (setAdding(true), requestAnimationFrame(() => newRouteInput.current?.focus()))}
            >
              <Plus aria-hidden="true" />
              New endpoint
            </button>
          )}
          <Tooltip label="Refresh list">
            <button ref={refreshButton} type="button" className="icon-btn md" onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" />
              <span className="sr-only">Refresh list</span>
            </button>
          </Tooltip>
        </span>
      </div>
      {/* None yet: said first, the form to make one under it, as the variables' card has its own. */}
      {!listError && endpoints !== null && shown.length === 0 && (
        <p className="faint ep-line ep-empty">
          No endpoints yet. Name one below, such as <code>/api/contact</code> for a contact form, and it opens here to edit and test.
        </p>
      )}
      {formShown && (
        <form
          id="ep-new"
          className="ep-new"
          aria-busy={creating || undefined}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !shown.length || creating) return;
            e.preventDefault();
            e.stopPropagation();
            closeNew();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          {/* The address, its language and Add on one line; what the address may hold, or why it was refused, under it. */}
          <Field
            label="New endpoint"
            controlId="ep-new-route"
            hint={
              <>
                A part in brackets is a parameter, as <code>/api/appointments/[id]</code>.
              </>
            }
            error={
              newError ? (
                <span key={refusals} role="alert">
                  {newError}
                </span>
              ) : undefined
            }
          >
            <div className="ep-new-row">
              <input
                ref={newRouteInput}
                id="ep-new-route"
                className="input code"
                value={newRoute}
                disabled={creating}
                placeholder="/api/search"
                spellCheck={false}
                aria-describedby="ep-new-route-note"
                aria-invalid={!!newError || undefined}
                onChange={(e) => (setNewError(null), setNewRoute(e.target.value))}
              />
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
              <button type="submit" className={`btn${newRoute.trim() ? ' btn-primary' : ''}`} disabled={creating}>
                {creating ? 'Adding…' : 'Add endpoint'}
              </button>
              {shown.length > 0 && (
                <button type="button" className="btn btn-ghost" disabled={creating} onClick={closeNew}>
                  Cancel
                </button>
              )}
            </div>
          </Field>
        </form>
      )}
      {listError ? (
        <p className="ep-error field-error" role="alert">
          {listError}
        </p>
      ) : endpoints === null ? (
        <p className="faint ep-line">Looking for endpoints…</p>
      ) : shown.length === 0 ? null : (
        <ul className="ep-list" aria-label="Endpoints">
          {shown.map((ep) => (
            <li key={ep.file}>
              <button
                type="button"
                className={`ep-item${open?.file === ep.file ? ' is-open' : ''}`}
                aria-current={open?.file === ep.file || undefined}
                aria-busy={pending?.file === ep.file || undefined}
                disabled={creating}
                onClick={() => void openFile(ep)}
              >
                <span className="ep-route">{ep.route}</span>
                <span className="ep-methods">
                  {pending?.file === ep.file ? (
                    <span className="faint">Opening…</span>
                  ) : ep.methods.length ? (
                    ep.methods.map((m) => (
                      <span key={m} className="badge">
                        {m}
                      </span>
                    ))
                  ) : (
                    <span className="faint">no handlers found</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="ep-editor" ref={editor}>
          <div className="ep-editor-head">
            <div className="ep-editor-title">
              <code className="ep-editor-route">{(selected ?? open.endpoint).route}</code>
              <code className="ep-editor-file">{open.file}</code>
            </div>
            {!readOnly && (
              <span className="ep-editor-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={saving || deleting || creating}
                  aria-label={`Delete ${open.file}`}
                  onClick={() => void remove()}
                >
                  <Trash2 aria-hidden="true" />
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
                {/* Save while there is something to save; otherwise a plain status in its place, not a dead button. */}
                {dirty || saving ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary ep-save"
                    disabled={saving || deleting || creating}
                    onClick={() => void save()}
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                ) : (
                  <span className="ep-save ep-save-state">
                    <Check aria-hidden="true" />
                    Saved
                  </span>
                )}
              </span>
            )}
          </div>
          {/* What Save or Delete answered, beside them rather than past the code. */}
          {messageLine}
          <CodeEditor
            key={open.file}
            value={open.text}
            language={open.language === 'ts' ? 'typescript' : 'javascript'}
            check={(text) => checkEndpoint(text, open.language)}
            checkKey={JSON.stringify(declared)}
            label={`${open.file} source`}
            completeFor={open.file}
            height="320px"
            readOnly={readOnly}
            locked={saving || deleting || creating || !!pending}
            onChange={(text) => {
              setOpen((o) => (o ? { ...o, text } : o));
              // "Saved …" no longer says what the code is once it changes again.
              setMessage((m) => (m?.tone === 'info' ? null : m));
            }}
            onSave={() => void save()}
            saveHint={dirty ? 'saves' : null}
            inDialog={false}
            wrapScope="endpoint"
            chat={{ path: open.file }}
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
      {!open && messageLine}
      {/* Nothing to test until there is an endpoint. */}
      {tested && (
        <EndpointTester
          key={opening}
          labelId="ep-tester-label"
          opening={opening}
          route={tested.route}
          methods={tested.methods}
          previewReady={previewReady}
          unsaved={dirty && !pending && !!open && tested.file === open.file}
        />
      )}
      {/* A static site's own exception, at the card's foot: Deployment's Site type says the general rule. */}
      {!node && shown.length > 0 && (
        <p className="faint ep-foot ep-export-note">
          Export files: a static site can’t run these endpoints. Set its{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => void openSiteSettings(null, { section: 'site-deployment', control: SITE_TYPE_CONTROL })}
          >
            Site type
          </button>{' '}
          to Site with server, or add <code>export const prerender = true</code> to a GET endpoint that always answers the same, so its
          answer is saved as a file. Publish to web runs them either way.
        </p>
      )}
    </>
  );
  if (!frame)
    return (
      <div className="ep-panel">
        {body}
        {variables}
      </div>
    );
  return frame({ endpoints: <div className="ep-panel">{body}</div>, variables, count: endpoints?.length ?? null, tally });
}
