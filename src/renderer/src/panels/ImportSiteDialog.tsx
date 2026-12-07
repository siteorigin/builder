import { useId, useRef, useState } from 'react';
import { Network } from 'lucide-react';
import type { ContentImportResult, ContentImportTarget, ImportSiteChoice } from '@shared/api';
import { api, getState, setState, useStore } from '../store';
import { Modal, Spinner } from '../components/ui';
import { cancelPostRead, postReadProgressText, withPostRead } from '../lib/post-read';
import './ImportDialog.css';

/**
 * Choose a site (#3710): a backup or database dump (#4438) of a whole WordPress network holds every one of its sites,
 * and Import reads one at a time, as a backup of that site alone. The author picks one by its name and address, and its review takes this
 * dialog's place once it has been read. A site that can't be read says why here, and another can be chosen; picking
 * another site later is another import.
 */
export function ImportSiteDialog({
  id,
  opening,
  choice,
  target,
  opener
}: {
  id: number;
  opening: string;
  choice: ImportSiteChoice;
  target: ContentImportTarget;
  opener?: HTMLElement | null;
}) {
  const uid = useId();
  // The main site, until the author picks another.
  const [chosen, setChosen] = useState(() => (choice.sites.find((s) => s.main) ?? choice.sites[0])?.id ?? null);
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // The read under way, named for its progress and its Cancel (#3691).
  const request = useRef<string | null>(null);
  const progress = useStore((s) =>
    s.postRead && s.postRead.opening === opening && s.postRead.requestId === request.current ? s.postRead : null
  );
  const busy = useRef(false);
  /** Whether this dialog is still the one open, in the project it was opened in. */
  const mine = () => {
    const s = getState();
    return s.modal?.kind === 'import-site' && s.modal.id === id && s.snapshot?.workspaceKey === opening;
  };
  const close = () => {
    // Closes whatever project is open now: the choice was only ever its own opening's.
    const m = getState().modal;
    if (m?.kind !== 'import-site' || m.id !== id) return;
    // Its read goes with it, and the choice: nothing of the backup is kept.
    if (request.current && getState().postRead?.requestId === request.current) cancelPostRead();
    void api.project.cancelPostImport(choice.id);
    setState({ modal: null });
  };

  const read = async () => {
    if (busy.current || chosen === null || !mine() || getState().leaving) return;
    busy.current = true;
    setReading(true);
    setMessage(null);
    let r: ContentImportResult;
    // What the main process answered, even when the read was canceled as it came.
    let answered: ContentImportResult | undefined;
    try {
      r = (await withPostRead(opening, 'wordpress', async (requestId) => {
        request.current = requestId;
        return (answered = await api.project.chooseImportSite(opening, choice.id, chosen, requestId));
      })) ?? { ok: false };
    } catch (e) {
      r = { ok: false, message: `That site could not be read: ${(e as Error).message}` };
    } finally {
      busy.current = false;
      request.current = null;
    }
    const letGo = () => r.ok && r.kind === 'posts' && void api.project.cancelPostImport(r.preview.id);
    // Closed while it was read: its review is no one's.
    if (!mine()) return void letGo();
    setReading(false);
    // Canceled as the site's review came: that review used the choice up, and was let go of, so the dialog goes too.
    if (!r.ok && answered?.ok) return void setState({ modal: null });
    // Read while the project was being left: nothing goes on from it, though the author may stay. A site's review used
    // the choice up, so the dialog goes with it, and Import is chosen again.
    if (getState().leaving) {
      letGo();
      if (r.ok) setState({ modal: null });
      return;
    }
    if (!r.ok) return void (r.message && setMessage(r.message));
    // The site's review takes the dialog's place in one change, and gives focus back to what opened Import when it closes.
    if (r.kind === 'posts') setState({ modal: { kind: 'post-import', opening, preview: r.preview, target, opener: opener ?? null } });
    else setMessage(`${choice.source} could not be read.`);
  };

  const noteId = `${uid}-note`;
  return (
    <Modal
      title="Choose a site"
      icon={<Network aria-hidden="true" />}
      onClose={close}
      describedBy={noteId}
      footer={
        <>
          {progress ? (
            <button
              className="btn"
              data-testid="import-site-cancel-read"
              onClick={cancelPostRead}
              aria-label={`Cancel reading ${progress.name}`}
            >
              Cancel reading
            </button>
          ) : (
            <button className="btn" onClick={close} disabled={reading}>
              Cancel
            </button>
          )}
          <button
            className="btn btn-primary"
            data-testid="import-site-read"
            disabled={reading || chosen === null}
            onClick={() => void read()}
          >
            {reading ? 'Reading…' : 'Read this site'}
          </button>
        </>
      }
    >
      <p className="import-dialog-where" id={noteId}>
        {choice.source} is a {choice.dump ? 'database dump' : 'backup'} of a WordPress network of{' '}
        {choice.sites.length === 1 ? 'one site' : `${choice.sites.length.toLocaleString('en-US')} sites`}. Import brings one site at a time:
        choose the one to import.
      </p>
      <fieldset className="import-sites" disabled={reading}>
        <legend className="sr-only">Site to import</legend>
        {choice.sites.map((site) => {
          // Each site by its name, its address and whether it is the main site said after it.
          const at = `${uid}-site-${site.id}`;
          const notes = [site.main ? `${at}-main` : '', site.address ? `${at}-address` : ''].filter(Boolean).join(' ');
          return (
            <label
              key={site.id}
              className="page-dialog-option import-site"
              data-chosen={chosen === site.id || undefined}
              data-testid="import-site"
            >
              <span className="import-site-head">
                <input
                  type="radio"
                  name={`${uid}-site`}
                  value={site.id}
                  checked={chosen === site.id}
                  aria-labelledby={`${at}-name`}
                  aria-describedby={notes || undefined}
                  onChange={() => setChosen(site.id)}
                />
                <span className="import-site-name" id={`${at}-name`}>
                  {site.name || `Site ${site.id}`}
                </span>
                {site.main && (
                  <span className="import-site-main" id={`${at}-main`}>
                    Main site
                  </span>
                )}
              </span>
              {site.address && (
                <span className="page-dialog-option-note import-site-address" id={`${at}-address`}>
                  {site.address}
                </span>
              )}
            </label>
          );
        })}
      </fieldset>
      {reading && (
        <p className="import-site-progress" role="status">
          <Spinner decorative /> {progress ? `${postReadProgressText(progress.progress, progress.kind)}…` : 'Reading…'}
        </p>
      )}
      {message && (
        <div className="field-error import-dialog-message" role="alert" data-testid="import-site-message">
          {message}
        </div>
      )}
    </Modal>
  );
}
