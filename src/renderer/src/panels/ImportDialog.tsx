import { useRef, useState, type DragEvent } from 'react';
import { FileDown, FileText, FolderOpen } from 'lucide-react';
import type { ContentImportResult, ContentImportSource, ContentImportTarget, ImportSiteChoice } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID } from '@shared/collections';
import { importOffer, type ImportFormat } from '@pipeline/content-import';
import { api, getState, setState, useStore } from '../store';
import { Modal, Spinner, dialogOpener } from '../components/ui';
import { cancelPostRead, postReadProgressText, withPostRead } from '../lib/post-read';
import './ImportDialog.css';

/**
 * Import (#3695): the one dialog every import of content starts from, wherever it was asked for (Content's header,
 * its empty state, a collection's options, Pages' options, the assistant). The author drops or chooses a file or a
 * folder; the main process tells what it is from what it holds and reads it, and its own review takes the dialog's
 * place: a WordPress export, database dump or backup, or a folder of Markdown posts, the posts review, a spreadsheet or JSON file of records the
 * records review. Anything else is named in the dialog, which stays for another try. Where it was opened only suggests
 * where what it reads goes.
 */

/** Each Import dialog's own number: a read that ends after its dialog closed, or another took its place, shows nothing. */
let dialogs = 0;

/**
 * Open Import for `target` in the project open as `opening`, unless the project has gone, is open read-only, or another
 * dialog is open. Whoever opens it saves the entry being written first, so it captures `opener`, what focus goes back
 * to, as Import is asked for: by the time it opens, a menu it was chosen in has gone.
 */
export function openImport(target: ContentImportTarget, opening: string, opener: HTMLElement | null = dialogOpener()): boolean {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening || s.snapshot.readOnly || s.leaving || s.modal) return false;
  setState({ modal: { kind: 'import', id: ++dialogs, opening, target, opener } });
  return true;
}

/**
 * Show network backup `choice`'s sites (#3710) in place of whatever dialog is open, for its site's review to import
 * into `target`, focus going back to `opener` once it closes.
 */
export function openSiteChoice(opening: string, choice: ImportSiteChoice, target: ContentImportTarget, opener: HTMLElement | null): void {
  setState({ modal: { kind: 'import-site', id: ++dialogs, opening, choice, target, opener } });
}

/** What Posts is called in `state`: its own name once the project has it. */
const postsName = (state: ProjectState) => (Object.hasOwn(state.collections, POSTS_COLLECTION_ID) ? state.collections[POSTS_COLLECTION_ID].settings.name : 'Posts');

/** Where what Import reads goes, as the dialog says under its title. */
function destination(state: ProjectState, target: ContentImportTarget): string {
  if (target.pages) return `Into the site’s pages, with any posts into ${postsName(state)}`;
  if (target.collectionId === null) return `Into ${postsName(state)}`;
  const c = Object.hasOwn(state.collections, target.collectionId) ? state.collections[target.collectionId] : undefined;
  return c ? `Into ${c.settings.name}` : 'Into a collection that is no longer in the project';
}

/** Each format as the dialog lists it: its name and where to get it. */
function formatLine(f: ImportFormat, target: ContentImportTarget, state: ProjectState): { name: string; how: string } {
  if (f === 'wordpress') {
    const pages = target.pages || target.collectionId === null || target.collectionId === POSTS_COLLECTION_ID ? ' Its pages come in as pages of the site.' : '';
    return { name: 'A WordPress export, database dump or backup', how: `In WordPress: Tools → Export; or the site’s database dump (.sql or .sql.gz) from its host or a backup plugin.${pages} For its pictures, put the site’s uploads folder beside it, or an export and its uploads in one ZIP file; or choose a backup that holds them instead: Duplicator’s (.zip or .daf) or All-in-One WP Migration’s (.wpress).` };
  }
  if (f === 'markdown') return { name: 'A folder of Markdown posts', how: `Jekyll, Hugo, Eleventy or Astro posts, with their pictures.${target.pages ? ` They come in as posts in ${postsName(state)}.` : ''}` };
  return { name: 'A spreadsheet (.csv) or JSON file', how: 'A row for each entry: new ones are added, and those already here skipped or updated.' };
}

/** Whether a drag carries files from the desktop, rather than text or a link. */
const fileDrag = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function ImportDialog({ id, opening, target, opener: asked }: { id: number; opening: string; target: ContentImportTarget; opener?: HTMLElement | null }) {
  const state = useStore((s) => (s.snapshot?.workspaceKey === opening ? s.snapshot.state : null));
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  // The read under way, named for its progress and its Cancel (#3691), and how far it has got once it first reports.
  const request = useRef<string | null>(null);
  const progress = useStore((s) => (s.postRead && s.postRead.opening === opening && s.postRead.requestId === request.current ? s.postRead : null));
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

  const read = async (source: ContentImportSource) => {
    if (busy.current || offer.refused || !still()) return;
    busy.current = true;
    setReading(true);
    setMessage(null);
    // The chooser asked with, which loses focus while it is disabled: it has it back once the read is done.
    const from = document.activeElement instanceof HTMLElement && document.activeElement.closest('.import-drop') ? document.activeElement : null;
    let r: ContentImportResult;
    try {
      // How far a read of posts has got shows here and in the status bar, with a Cancel (#3691). Cancelled: nothing
      // more to say, and the dialog stays for another try.
      r =
        (await withPostRead(opening, 'choose' in source && source.choose === 'folder' ? 'markdown' : 'wordpress', (requestId) => {
          request.current = requestId;
          return api.project.reviewContentImport(opening, target, source, requestId);
        })) ?? { ok: false };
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
    requestAnimationFrame(() => {
      if (from?.isConnected && !(from as HTMLButtonElement).disabled && (document.activeElement === document.body || !document.activeElement)) from.focus();
    });
    // Read while the project was being left: nothing goes on from it, though the author may stay, and try again.
    if (getState().leaving) return void letGo();
    if (!r.ok) return void (r.message && setMessage(r.message));
    // The review takes the dialog's place in one change, and gives focus back to what opened Import when it closes.
    if (r.kind === 'posts') setState({ modal: { kind: 'post-import', opening, preview: r.preview, target, opener: opener.current } });
    // A backup of a WordPress network (#3710): its site is chosen first.
    else if (r.kind === 'sites') openSiteChoice(opening, r.choice, target, opener.current);
    else setState({ modal: { kind: 'record-import', id, opening, collectionId: r.collectionId, table: r.table, opener: opener.current } });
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
    if (files.length > 1) return setMessage('Drop one file or folder at a time.');
    const path = api.pathForFile(files[0]);
    if (!path) return setMessage('That can’t be imported from here. Drop a file or folder from this computer, or choose one.');
    void read({ path });
  };

  const noteId = `import-dialog-note-${id}`;
  return (
    <Modal title="Import" icon={<FileDown aria-hidden="true" />} onClose={close} describedBy={noteId} opener={opener.current}>
      <p className="import-dialog-where" id={noteId}>
        {destination(state, target)}
      </p>
      <div className={`import-drop${over && !reading && !offer.refused ? ' over' : ''}${reading ? ' reading' : ''}`} data-testid="import-drop" onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        {reading ? (
          <>
            <p className="import-drop-lead" role="status">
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
          <p className="import-drop-lead">{offer.refused ? 'Nothing can be imported here now.' : 'Drop a file or folder here, or choose one.'}</p>
        )}
        <div className="import-drop-actions">
          {progress && (
            <button className="btn btn-sm" data-testid="import-cancel-read" onClick={cancelPostRead} aria-label={`Cancel reading ${progress.name}`}>
              Cancel
            </button>
          )}
          <button className="btn btn-sm" disabled={reading || offer.refused} onClick={() => void read({ choose: 'file' })}>
            <FileText aria-hidden="true" /> Choose a file…
          </button>
          <button className="btn btn-sm" disabled={reading || offer.refused} onClick={() => void read({ choose: 'folder' })}>
            <FolderOpen aria-hidden="true" /> Choose a folder…
          </button>
        </div>
      </div>
      {message && (
        <div className="field-error import-dialog-message" role="alert" data-testid="import-message">
          {message}
        </div>
      )}
      {offer.note && <p className="import-dialog-note">{offer.note}</p>}
      {offer.formats.length > 0 && (
        <>
          <h3 className="import-dialog-takes">Import takes</h3>
          <ul className="import-dialog-formats">
            {offer.formats.map((f) => {
              const line = formatLine(f, target, state);
              return (
                <li key={f}>
                  <b>{line.name}</b>
                  <span>{line.how}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Modal>
  );
}
