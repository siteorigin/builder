import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Eye, FileDown, FileText, FolderOpen, Globe, LockKeyhole } from 'lucide-react';
import {
  MAX_IMPORT_URL,
  type BackupPasswordAsk,
  type ContentImportResult,
  type ContentImportSource,
  type ContentImportTarget,
  type ImportSiteChoice
} from '@shared/api';
import type { ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID, importBlogName, importDestination } from '@shared/collections';
import { WORDPRESS_SOURCE_NAME, WORDPRESS_SOURCE_PICTURES, WORDPRESS_SOURCE_WHERE } from '@shared/wordpress-sources';
import { importOffer, type ImportFormat } from '@pipeline/content-import';
import { api, getState, setState, useStore } from '../store';
import { Modal, Spinner, dialogOpener } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { cancelPostRead, postReadProgressText, withPostRead } from '../lib/post-read';
import './ImportDialog.css';

/**
 * Import (#3695): the one dialog every import of content starts from, wherever it was asked for (Content's header,
 * its empty state, a collection's options, Pages' options, the assistant). The author drops or chooses a file or a
 * folder; the main process tells what it is from what it holds and reads it, and its own review takes the dialog's
 * place: a WordPress export, database dump or backup, a folder of Markdown posts, or a plain website's folder (#4562), the posts review, a spreadsheet or JSON file of records the
 * records review. Anything else is named in the dialog, which stays for another try. Where it was opened only suggests
 * where what it reads goes. A backup protected by a password asks for it here (#3709), whichever plugin made it: the
 * password is typed into the field and sent with the try, never kept by the editor.
 */

/** Each Import dialog's own number: a read that ends after its dialog closed, or another took its place, shows nothing. */
let dialogs = 0;

/**
 * Open Import for `target` in the project open as `opening`, unless the project has gone, is open read-only, or another
 * dialog is open. Whoever opens it saves the entry being written first, so it captures `opener`, what focus goes back
 * to, as Import is asked for: by the time it opens, a menu it was chosen in has gone.
 */
export function openImport(
  target: ContentImportTarget,
  opening: string,
  opener: HTMLElement | null = dialogOpener(),
  password?: BackupPasswordAsk
): boolean {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening || s.snapshot.readOnly || s.leaving || s.modal) return false;
  setState({ modal: { kind: 'import', id: ++dialogs, opening, target, opener, ...(password ? { password } : {}) } });
  return true;
}

/**
 * Show network backup `choice`'s sites (#3710) in place of whatever dialog is open, for its site's review to import
 * into `target`, focus going back to `opener` once it closes.
 */
export function openSiteChoice(opening: string, choice: ImportSiteChoice, target: ContentImportTarget, opener: HTMLElement | null): void {
  setState({ modal: { kind: 'import-site', id: ++dialogs, opening, choice, target, opener } });
}

/**
 * Where what Import reads goes, as the dialog says first: the collection, and where a WordPress site's pages go when
 * they go somewhere else.
 */
function destination(state: ProjectState, target: ContentImportTarget, formats: ImportFormat[]): string {
  const posts = importBlogName(state);
  if (target.pages) return `What you import goes into the site’s pages, and any posts into ${posts}.`;
  if (target.collectionId === null || target.collectionId === POSTS_COLLECTION_ID)
    return `What you import goes into ${posts}${formats.includes('wordpress') && importDestination(state, target.collectionId).pages ? ', and any WordPress pages into the site’s pages' : ''}.`;
  const c = Object.hasOwn(state.collections, target.collectionId) ? state.collections[target.collectionId] : undefined;
  return c ? `What you import goes into ${c.settings.name}.` : 'The collection Import was opened for is no longer in the project.';
}

/** Each format as the dialog lists it: its name, where to get it, and (for WordPress) how its pictures come too. */
function formatLine(f: ImportFormat, target: ContentImportTarget, state: ProjectState): { name: string; how: string[] } {
  if (f === 'wordpress') {
    // An export's pages come only with an import into the blog (#1847): any other says so, and where they do come.
    const pages = importDestination(state, target.pages ? null : target.collectionId).pages
      ? 'Its pages come in as pages of the site.'
      : `Its pages are left out here: File › Import… or Import… in Pages’ options brings them in as pages of the site, with its posts into ${importBlogName(state)}.`;
    return { name: WORDPRESS_SOURCE_NAME, how: [WORDPRESS_SOURCE_WHERE, pages, WORDPRESS_SOURCE_PICTURES] };
  }
  if (f === 'markdown')
    return {
      name: 'A folder of Markdown posts',
      how: [
        `Jekyll, Hugo, Eleventy or Astro posts, with their pictures.${target.pages ? ` They come in as posts in ${importBlogName(state)}.` : ''}`
      ]
    };
  if (f === 'static-site')
    return {
      name: 'A website’s folder or ZIP file',
      how: [
        'Plain HTML pages (its index.html and the pages beside it), with their pictures, come in as pages of the site. Its stylesheets are kept in Assets.',
        'A ZIP file, such as a Webflow code export, is extracted for the review and needn’t be unpacked first.'
      ]
    };
  return {
    name: 'A spreadsheet (.csv) or JSON file',
    how: ['A row for each entry: new ones are added, and those already here skipped or updated.']
  };
}

/**
 * A web page's address as it is fetched (#5395): one written without its scheme (`example.com/about`) is given https://,
 * as a browser's address bar reads it. One with a scheme of its own is left for the main process to judge.
 */
export function pageAddress(typed: string): string {
  const t = typed.trim();
  // `example.com:8080/about` is a host and its port, not a scheme.
  if (!t || /^[a-z][a-z\d+.-]*:(?!\d)/i.test(t)) return t;
  return t.startsWith('//') ? `https:${t}` : `https://${t}`;
}

/** Whether a drag carries files from the desktop, rather than text or a link. */
const fileDrag = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function ImportDialog({
  id,
  opening,
  target,
  opener: asked,
  password: askedFirst
}: {
  id: number;
  opening: string;
  target: ContentImportTarget;
  opener?: HTMLElement | null;
  password?: BackupPasswordAsk;
}) {
  const state = useStore((s) => (s.snapshot?.workspaceKey === opening ? s.snapshot.state : null));
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A backup asking for its password (#3709), and whether anything is typed in the field: never what.
  const [locked, setLocked] = useState<BackupPasswordAsk | null>(askedFirst ?? null);
  const [typed, setTyped] = useState(false);
  // Whether the password is shown as it is typed, to check a long one: never kept, and hidden again for the next ask.
  const [shown, setShown] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  // A published page's address (#5395), offered only for the site's pages: kept in the field after a try, to fix.
  const [address, setAddress] = useState('');
  const chooseFile = useRef<HTMLButtonElement>(null);
  /** Cancel was chosen: focus goes to Choose a file once the read it ended has settled. */
  const refocus = useRef(false);
  const formId = useId();
  // Its own, while it asks: let go of when the dialog goes, however it goes.
  const asking = useRef<string | null>(askedFirst?.id ?? null);
  asking.current = locked?.id ?? null;
  useEffect(() => () => void (asking.current && api.project.forgetBackupPassword(asking.current)), []);
  // The field has focus as it is asked, and again after each wrong try; Choose a file has it once Cancel leaves the prompt.
  useEffect(() => {
    if (locked && !reading) passwordField.current?.focus();
    else if (!locked && !reading && refocus.current) {
      refocus.current = false;
      chooseFile.current?.focus();
    }
  }, [locked, reading]);
  const [over, setOver] = useState(false);
  // The read under way, named for its progress and its Cancel (#3691), and how far it has got once it first reports.
  const request = useRef<string | null>(null);
  const progress = useStore((s) =>
    s.postRead && s.postRead.opening === opening && s.postRead.requestId === request.current ? s.postRead : null
  );
  // Entered and left once for each element a drag crosses inside the drop area: the area is left at zero.
  const depth = useRef(0);
  // One file or folder read at a time, claimed before the read is asked for.
  const busy = useRef(false);
  // What asked for Import, or what has focus as it opens: the review that takes its place gives focus back to it too.
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null && typeof document !== 'undefined') opener.current = asked ?? dialogOpener();
  /** Whether this dialog is still the one open, in the project it was opened in. */
  const mine = () => {
    const s = getState();
    return s.modal?.kind === 'import' && s.modal.id === id && s.snapshot?.workspaceKey === opening;
  };
  /** Whether it may go on: still open, and the project not being left (the author may yet choose to stay). */
  const still = () => mine() && !getState().leaving;
  const close = () => {
    if (!still()) return;
    // Its read goes with it, not only its review once read.
    if (request.current && getState().postRead?.requestId === request.current) cancelPostRead();
    setState({ modal: null });
  };
  if (!state) return null;
  const offer = importOffer(state, target);
  // A folder is chosen only for Markdown posts: a collection of records takes a file alone.
  const folders = offer.formats.includes('markdown');

  /** Read `source`, or with `unlock` the backup asking for its password with the one given (#3709). */
  const read = async (source: ContentImportSource | null, unlock?: { id: string; password: string }) => {
    if (busy.current || offer.refused || !still()) return;
    busy.current = true;
    setReading(true);
    setMessage(null);
    // The chooser asked with, which loses focus while it is disabled: it has it back once the read is done.
    const from =
      document.activeElement instanceof HTMLElement && document.activeElement.closest('.import-drop, .import-url')
        ? document.activeElement
        : null;
    let r: ContentImportResult;
    try {
      // How far a read of posts has got shows here and in the status bar, with a Cancel (#3691). Cancelled: nothing
      // more to say, and the dialog stays for another try.
      r = (await withPostRead(
        opening,
        source && 'url' in source ? 'web-page' : source && 'choose' in source && source.choose === 'folder' ? 'markdown' : 'wordpress',
        (requestId) => {
          request.current = requestId;
          return unlock
            ? api.project.unlockBackup(opening, unlock.id, unlock.password, requestId)
            : api.project.reviewContentImport(opening, target, source!, requestId);
        }
      )) ?? { ok: false };
    } catch (e) {
      r = { ok: false, message: `That could not be read: ${(e as Error).message}` };
    } finally {
      busy.current = false;
      request.current = null;
    }
    const letGo = () => r.ok && r.kind !== 'records' && void api.project.cancelPostImport(r.kind === 'posts' ? r.preview.id : r.choice.id);
    // Closed, or replaced, while it was read: its review is no one's (a newer one is never let go of by this).
    if (!mine()) return void letGo();
    setReading(false);
    // A backup the author stopped asking about (Choose another file) as it was unlocked: let go of, and not reviewed.
    if (unlock && asking.current !== unlock.id) return void letGo();
    requestAnimationFrame(() => {
      // Back to the chooser asked with; after a drop (no chooser), to Choose a file, rather than to nothing.
      const to = from?.isConnected ? from : chooseFile.current;
      if (to && !(to as HTMLButtonElement).disabled && (document.activeElement === document.body || !document.activeElement)) to.focus();
    });
    // Read while the project was being left: nothing goes on from it, though the author may stay, and try again.
    if (getState().leaving) {
      // A backup unlocked meanwhile has used up its ask: it is let go of with what it read, and asks no more.
      if (unlock && r.ok) {
        refocus.current = true;
        setLocked(null);
      }
      return void letGo();
    }
    // A backup with a password asks for it (again, when the last was wrong); cancelled, it still asks.
    if (!r.ok && r.password) return void setLocked(r.password);
    if (!r.ok && !r.message && unlock) return;
    // Anything else ends the asking: what it says is about the backup, which is let go of there. Focus goes to choosing
    // a file, where the field was.
    if (unlock) {
      refocus.current = true;
      setLocked(null);
    }
    if (!r.ok) return void (r.message && setMessage(r.message));
    // The review takes the dialog's place in one change, and gives focus back to what opened Import when it closes.
    if (r.kind === 'posts') setState({ modal: { kind: 'post-import', opening, preview: r.preview, target, opener: opener.current } });
    // A backup of a WordPress network (#3710): its site is chosen first.
    else if (r.kind === 'sites') openSiteChoice(opening, r.choice, target, opener.current);
    else setState({ modal: { kind: 'record-import', id, opening, collectionId: r.collectionId, table: r.table, opener: opener.current } });
  };

  /** Try the password typed: taken out of the field as it is sent, so it is never in the dialog after. */
  const tryPassword = (e: FormEvent) => {
    e.preventDefault();
    const field = passwordField.current;
    if (!locked || !field || busy.current) return;
    const password = field.value;
    field.value = '';
    setTyped(false);
    setShown(false);
    if (!password) return void field.focus();
    // The last try's "wrong" belongs to that try: a cancelled one says nothing about this password.
    if (locked.wrong) setLocked({ ...locked, wrong: false });
    void read(null, { id: locked.id, password });
  };
  /** Ask no more: the backup is let go of, and the dialog is back to choosing a file. */
  const stopAsking = () => {
    if (!locked) return;
    if (request.current && getState().postRead?.requestId === request.current) cancelPostRead();
    void api.project.forgetBackupPassword(locked.id);
    setLocked(null);
    setTyped(false);
    setShown(false);
    // Focus goes to choosing a file, where the prompt was, rather than to nothing: once it can be chosen again.
    refocus.current = true;
  };

  const onDragEnter = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    depth.current++;
    // Lit only where a drop would be read.
    if (!reading && !offer.refused) setOver(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = reading || offer.refused ? 'none' : 'copy';
  };
  const onDragLeave = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setOver(false);
  };
  const onDrop = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    if (busy.current || offer.refused) return;
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (files.length > 1) return setMessage(folders ? 'Drop one file or folder at a time.' : 'Drop one file at a time.');
    const path = api.pathForFile(files[0]);
    if (!path)
      return setMessage(
        `That can’t be imported from here. Drop a ${folders ? 'file or folder' : 'file'} from this computer, or choose one.`
      );
    void read({ path });
  };

  /** Fetch and read the published page whose address is typed (#5395), the field showing it as it is fetched. */
  const readPage = (e: FormEvent) => {
    e.preventDefault();
    const url = pageAddress(address);
    if (!url || busy.current) return;
    if (url !== address) setAddress(url);
    void read({ url });
  };

  const noteId = `import-dialog-note-${id}`;
  const pageField = target.pages && !offer.refused && !locked;
  return (
    <Modal
      title="Import"
      icon={<FileDown aria-hidden="true" />}
      onClose={close}
      describedBy={noteId}
      opener={opener.current}
      footer={
        locked ? (
          <>
            {/* Back to choosing a file: the backup is let go of. Cancel closes Import, as everywhere. */}
            <button type="button" className="btn" data-testid="import-password-back" onClick={stopAsking}>
              Choose another file
            </button>
            <span className="spacer" />
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" form={`${formId}-form`} className="btn btn-primary" disabled={reading || !typed}>
              {reading ? 'Reading…' : 'Read backup'}
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
        )
      }
    >
      {/* A read starting, said once in a region that is there before it starts (WCAG 4.1.3). */}
      <span className="sr-only" role="status" aria-live="polite">
        {reading ? (locked ? 'Checking the password…' : 'Reading…') : ''}
      </span>
      {/* Where it goes, read first: the dialog opens here, not on a chooser a stray Enter would open. */}
      <p className="import-dialog-where" id={noteId} {...(locked ? {} : { tabIndex: -1, 'data-autofocus': true })}>
        {destination(state, target, offer.formats)}
        {!locked && !offer.refused && ' You see what it holds before anything is imported.'}
      </p>
      {locked ? (
        <form
          id={`${formId}-form`}
          className="import-password"
          data-testid="import-password"
          onSubmit={tryPassword}
          aria-labelledby={`${formId}-lead`}
        >
          <p className="import-password-lead" id={`${formId}-lead`}>
            <LockKeyhole aria-hidden="true" />
            <span>
              <b>“{locked.name}” is protected by a password.</b> Enter it to read the backup: you see what it holds before anything is
              imported.
            </span>
          </p>
          <div className="field">
            <label className="field-label" htmlFor={`${formId}-password`}>
              Backup password
            </label>
            <div className="row">
              <input
                ref={passwordField}
                id={`${formId}-password`}
                className="input grow"
                type={shown ? 'text' : 'password'}
                autoComplete="off"
                maxLength={4096}
                spellCheck={false}
                readOnly={reading}
                // Wrong until the next try is read: the edge and its error line go together.
                aria-invalid={(locked.wrong && !reading) || undefined}
                aria-describedby={locked.wrong && !reading ? `${formId}-wrong` : undefined}
                onInput={(e) => setTyped(!!e.currentTarget.value)}
              />
              <Tooltip label={shown ? 'Hide password' : 'Show password'}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={shown}
                  aria-label="Show password"
                  disabled={reading}
                  onClick={() => setShown((v) => !v)}
                >
                  <Eye aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
            {locked.wrong && !reading && (
              <div className="field-error" id={`${formId}-wrong`} role="alert" data-testid="import-password-wrong">
                That isn’t the backup’s password. Check it, then try again.
              </div>
            )}
          </div>
          {reading && (
            <div className="import-password-reading">
              <p className="import-drop-lead">
                <Spinner decorative /> {progress ? 'Reading the backup…' : 'Checking the password…'}
              </p>
              {/* How far it has got, read with the dialog rather than announced at every step (WCAG 4.1.3). */}
              {progress && (
                <>
                  <p className="import-drop-progress">{postReadProgressText(progress.progress, progress.kind)}…</p>
                  <button type="button" className="btn btn-sm" onClick={cancelPostRead} aria-label={`Cancel reading ${progress.name}`}>
                    Cancel reading
                  </button>
                </>
              )}
            </div>
          )}
        </form>
      ) : (
        <div
          className={`import-drop${over && !reading && !offer.refused ? ' over' : ''}${reading ? ' reading' : ''}`}
          data-testid="import-drop"
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {reading ? (
            <>
              <p className="import-drop-lead">
                <Spinner decorative /> Reading…
              </p>
              {/* How far it has got, read with the dialog rather than announced at every step (WCAG 4.1.3). */}
              {progress && (
                <p className="import-drop-progress" data-testid="import-read-progress">
                  {postReadProgressText(progress.progress, progress.kind)}…
                </p>
              )}
            </>
          ) : (
            <p className="import-drop-lead">
              {offer.refused
                ? 'Nothing can be imported here now.'
                : folders
                  ? 'Drop a file or folder here, or choose one.'
                  : 'Drop a file here, or choose one.'}
            </p>
          )}
          <div className="import-drop-actions">
            {progress && (
              <button
                className="btn btn-sm"
                data-testid="import-cancel-read"
                onClick={cancelPostRead}
                aria-label={`Cancel reading ${progress.name}`}
              >
                Cancel reading
              </button>
            )}
            <button
              ref={chooseFile}
              className="btn btn-sm"
              disabled={reading || offer.refused}
              onClick={() => void read({ choose: 'file' })}
            >
              <FileText aria-hidden="true" /> Choose a file…
            </button>
            {folders && (
              <button className="btn btn-sm" disabled={reading || offer.refused} onClick={() => void read({ choose: 'folder' })}>
                <FolderOpen aria-hidden="true" /> Choose a folder…
              </button>
            )}
          </div>
        </div>
      )}
      {pageField && (
        <form className="import-url" data-testid="import-url" onSubmit={readPage}>
          <label className="field-label" htmlFor={`${formId}-url`}>
            Or a published page’s address
          </label>
          <div className="row">
            <input
              id={`${formId}-url`}
              className="input grow"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_IMPORT_URL}
              placeholder="https://example.com/about"
              aria-describedby={`${formId}-url-hint`}
              value={address}
              readOnly={reading}
              onChange={(e) => setAddress(e.target.value)}
            />
            <button type="submit" className="btn btn-sm" disabled={reading || !address.trim()}>
              <Globe aria-hidden="true" /> Read page
            </button>
          </div>
          <p className="field-hint" id={`${formId}-url-hint`}>
            Its text, links and pictures come in as a new draft page, from a site with no export of its own (Framer, for one). A page whose
            content appears only once JavaScript runs can’t be read.
          </p>
        </form>
      )}
      {message && (
        <div className="field-error import-dialog-message" role="alert" data-testid="import-message">
          {message}
        </div>
      )}
      {offer.note && <p className="import-dialog-note">{offer.note}</p>}
      {/* What it takes, while a file is to be chosen: asking for a password, the file is chosen. */}
      {offer.formats.length > 0 && !locked && (
        <>
          <h3 className="import-dialog-takes">Import takes</h3>
          <ul className="import-dialog-formats">
            {offer.formats.map((f) => {
              const line = formatLine(f, target, state);
              return (
                <li key={f}>
                  <b>{line.name}</b>
                  {line.how.map((h, i) => (
                    <span key={i}>{h}</span>
                  ))}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Modal>
  );
}
