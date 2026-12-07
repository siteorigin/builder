import { useEffect, useId, useRef, useState } from 'react';
import { Network } from 'lucide-react';
import type { ContentImportResult, ContentImportTarget, ImportSiteChoice } from '@shared/api';
import { api, getState, setState, useStore } from '../store';
import { Modal, Spinner } from '../components/ui';
import { cancelPostRead, postReadProgressText, withPostRead } from '../lib/post-read';
import { enterToggles } from './ImportReview';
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
  // The site being read, or the last one read: named in the progress and in what went wrong, since a long list can
  // scroll the chosen card out of view.
  const [readName, setReadName] = useState('');
  /** A site as the dialog names it: by its name, and its address too when another site has the same name. */
  const siteName = (siteId: string) => {
    const site = choice.sites.find((x) => x.id === siteId);
    const named = (x: (typeof choice.sites)[number]) => x.name || `Site ${x.id}`;
    if (!site) return '';
    const twins = choice.sites.filter((x) => named(x) === named(site)).length > 1;
    return twins && site.address ? `${named(site)} (${site.address})` : named(site);
  };
  // The read under way, named for its progress and its Cancel (#3691).
  const request = useRef<string | null>(null);
  const progress = useStore((s) =>
    s.postRead && s.postRead.opening === opening && s.postRead.requestId === request.current ? s.postRead : null
  );
  const busy = useRef(false);
  // Where focus goes when a read ends with the dialog still open (failed or cancelled): the action to try again.
  const readButton = useRef<HTMLButtonElement>(null);
  // What is happening, or went wrong, above the sites: brought into view when it changes, however far the list scrolled.
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reading || message) said.current?.scrollIntoView({ block: 'nearest' });
  }, [reading, message]);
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
    setReadName(siteName(chosen));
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
    // Failed or cancelled, the dialog stays: focus goes back to reading the site again, once it can be pressed.
    if (!r.ok) {
      requestAnimationFrame(() => readButton.current?.focus());
      return void (r.message && setMessage(r.message));
    }
    // The site's review takes the dialog's place in one change, and gives focus back to what opened Import when it closes.
    if (r.kind === 'posts') setState({ modal: { kind: 'post-import', opening, preview: r.preview, target, opener: opener ?? null } });
    else setMessage(`“${choice.source}” could not be read.`);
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
          {/* Always the way out: closing lets the read and the backup go. Stopping the read alone is beside its progress. */}
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            ref={readButton}
            data-testid="import-site-read"
            disabled={reading || chosen === null}
            onClick={() => void read()}
          >
            {reading ? 'Reading…' : 'Read this site'}
          </button>
        </>
      }
    >
      {/* Read first: the dialog opens here, not on a site a stray Enter would read. */}
      <p className="import-dialog-where" id={noteId} tabIndex={-1} data-autofocus>
        “{choice.source}” is a {choice.dump ? 'database dump' : 'backup'} of a WordPress network of{' '}
        {choice.sites.length === 1 ? 'one site' : `${choice.sites.length.toLocaleString('en-US')} sites`}. Import brings one site at a time:
        choose one to read, and you see what it holds before anything is imported.
      </p>
      {/* A read starting, said once in a region that is there before it starts (WCAG 4.1.3). */}
      <span className="sr-only" role="status" aria-live="polite">
        {reading ? `Reading “${readName}”…` : ''}
      </span>
      {/* What is happening, and what went wrong, above the sites: never below a long list of them. */}
      <div ref={said}>
        {reading && (
          <div className="import-site-progress">
            <p>
              <Spinner decorative /> Reading “{readName}”…
            </p>
            {/* How far it has got, read with the dialog rather than announced at every step. */}
            {progress && (
              <>
                <p className="import-site-progress-step">{postReadProgressText(progress.progress, progress.kind)}…</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="import-site-cancel-read"
                  onClick={cancelPostRead}
                  aria-label={`Cancel reading ${progress.name}`}
                >
                  Cancel reading
                </button>
              </>
            )}
          </div>
        )}
        {message && (
          <div className="field-error import-dialog-message import-site-message" role="alert" data-testid="import-site-message">
            {readName && <b>{readName}: </b>}
            {message}
          </div>
        )}
      </div>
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
                  onKeyDown={(e) => enterToggles(e, () => setChosen(site.id))}
                />
                <span className="import-site-name" id={`${at}-name`}>
                  {site.name || `Site ${site.id}`}
                </span>
                {site.main && (
                  <span className="badge import-site-main" id={`${at}-main`}>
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
    </Modal>
  );
}
