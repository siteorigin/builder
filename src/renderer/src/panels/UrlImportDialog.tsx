import { useEffect, useRef, useState } from 'react';
import { Link } from 'lucide-react';
import { MAX_URL_IMAGES, type UrlImage } from '@shared/api';
import { newId } from '@shared/ids';
import { api } from '../store';
import { Field, Modal, Spinner } from '../components/ui';
import { plural } from '../lib/storage';
import './UrlImportDialog.css';

/** The addresses in the field, one a line, and why each that could not be imported was not. */
export interface UrlImportDraft {
  text: string;
  problems: Array<{ url: string; problem: string }>;
}

/** The addresses typed: one a line, each once. */
const addressesIn = (text: string) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];

/**
 * Import images from the web by address (#3283). The main process downloads them; what arrived goes on to the ordinary
 * import (`onDownloaded`, given the addresses as typed and why each that failed did, which calls `release` once it is
 * done with the files); with none, the dialog stays and says why.
 * Closing the dialog calls the download off.
 */
export function UrlImportDialog({ draft, onClose, onDownloaded }: { draft: UrlImportDraft; onClose: () => void; onDownloaded: (paths: string[], draft: UrlImportDraft, release: () => void) => void }) {
  const [text, setText] = useState(draft.text);
  const [problems, setProblems] = useState(draft.problems);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  /** The download this dialog is waiting for: released if it closes first. */
  const batch = useRef<string | null>(null);
  const release = (id: string) => void api.project.releasePastedImages(id).catch(() => undefined);
  useEffect(
    () => () => {
      if (batch.current) release(batch.current);
      batch.current = null;
    },
    []
  );
  const urls = addressesIn(text);
  const over = urls.length > MAX_URL_IMAGES;
  // A problem goes with its address: one edited or taken out is no longer the one that failed.
  const shown = problems.filter((p) => urls.includes(p.url));

  const run = async () => {
    if (busy || !urls.length || over) return;
    const id = newId('download');
    batch.current = id;
    setBusy(true);
    setProblems([]);
    setFailed('');
    let got: UrlImage[] | null = null;
    let why = 'Other images are still being added. Try again once they are done.';
    try {
      got = await api.project.downloadImages(id, urls);
    } catch (e) {
      why = `The images couldn’t be downloaded: ${(e as Error).message}`;
    }
    // Closed meanwhile: the download was called off, and nothing is imported.
    if (batch.current !== id) return;
    batch.current = null;
    const paths = (got ?? []).flatMap((g) => ('path' in g ? [g.path] : []));
    const bad = (got ?? []).flatMap((g) => ('problem' in g ? [g] : []));
    if (paths.length) return onDownloaded(paths, { text, problems: bad }, () => release(id));
    release(id);
    setBusy(false);
    setProblems(bad);
    if (!got) setFailed(why);
    area.current?.focus();
  };

  const error = over ? (
    <div role="alert">Import at most {MAX_URL_IMAGES} images at a time.</div>
  ) : failed || shown.length ? (
    <div role="alert" className="url-import-problems" data-testid="url-import-problems">
      {failed && <p>{failed}</p>}
      {shown.map((p) => (
        <p key={p.url}>
          {urls.length > 1 && <b>{p.url}</b>}
          {p.problem}
        </p>
      ))}
    </div>
  ) : undefined;

  return (
    <Modal
      title="Import from URL"
      icon={<Link />}
      onClose={onClose}
      // Over addresses typed, or a download under way: only Cancel, Escape or the close button end it.
      dismissOnBackdrop={!text && !busy}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void run()} disabled={busy || !urls.length || over}>
            {busy ? (
              <>
                <Spinner decorative /> Downloading…
              </>
            ) : urls.length > 1 ? (
              `Import ${plural(urls.length, 'image', 'images')}`
            ) : (
              'Import image'
            )}
          </button>
        </>
      }
    >
      <Field label="Image addresses" hint="One web address on each line. Each image is copied into this project." error={error}>
        <textarea
          ref={area}
          className="textarea url-import-text"
          rows={5}
          wrap="off"
          spellCheck={false}
          autoFocus
          placeholder="https://example.com/logo.png"
          value={text}
          readOnly={busy}
          onChange={(e) => {
            setText(e.target.value);
            setFailed('');
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
            e.preventDefault();
            void run();
          }}
        />
      </Field>
      <span className="sr-only" role="status">
        {busy ? 'Downloading images' : ''}
      </span>
    </Modal>
  );
}
