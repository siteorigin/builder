import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Info, Link } from 'lucide-react';
import { MAX_URL_IMAGES, type UrlImage } from '@shared/api';
import { newId } from '@shared/ids';
import { api } from '../store';
import { Field, Modal, Spinner } from '../components/ui';
import { plural } from '../lib/storage';
import { shortcutLabel } from '../lib/shortcut-keys';
import './UrlImportDialog.css';

/**
 * The addresses in the field, one a line, and why each that could not be imported was not. Coming back after an import,
 * how many images it added, and the addresses past the limit that were left for the next go.
 */
export interface UrlImportDraft {
  text: string;
  problems: Array<{ url: string; problem: string }>;
  added?: number;
  waiting?: string[];
}

/**
 * A line as it is sent: one written without its scheme (`example.com/logo.png`, `//cdn.example.com/a.png`) is given
 * https://, the way a browser's address bar reads it. Anything with a scheme of its own is left for the downloader to
 * judge.
 */
const withScheme = (line: string) => {
  const t = line.trim();
  // `example.com:8080/a.png` is a host and its port, not a scheme.
  if (!t || /^[a-z][a-z\d+.-]*:(?!\d)/i.test(t)) return t;
  if (t.startsWith('//')) return `https:${t}`;
  return /^[^\s/?#]+\.[a-z]{2,}(?:[/?#:]|$)/i.test(t) ? `https://${t}` : t;
};

/** The addresses typed, as they are sent: one a line, each once. */
const addressesIn = (text: string) => [...new Set(text.split(/\r?\n/).map(withScheme).filter(Boolean))];

/**
 * Import images from the web by address (#3283). The main process downloads them; what arrived goes on to the ordinary
 * import (`onDownloaded`, given the addresses as typed and why each that failed did, which calls `release` once it is
 * done with the files); with none, the dialog stays and says why, address by address, each tied to its line.
 * Closing the dialog calls the download off; Stop calls it off and keeps the addresses here.
 */
export function UrlImportDialog({
  draft,
  onClose,
  onDownloaded
}: {
  draft: UrlImportDraft;
  /** Given the addresses in the field, kept for the next time it opens. */ onClose: (text: string) => void;
  onDownloaded: (paths: string[], draft: UrlImportDraft, release: () => void) => void;
}) {
  const [text, setText] = useState(draft.text);
  const [problems, setProblems] = useState(draft.problems);
  const [added, setAdded] = useState(draft.added ?? 0);
  // Past the limit, the addresses not sent with the last go.
  const [held, setHeld] = useState(draft.waiting ?? []);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  // What the live region says: the outcome of a run, once, never each keystroke.
  const [said, setSaid] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  /** The download this dialog is waiting for: released if it closes first. */
  const batch = useRef<string | null>(null);
  const previous = useRef<UrlImportDraft['problems'] | null>(null);
  const release = (id: string) => void api.project.releasePastedImages(id).catch(() => undefined);
  useEffect(
    () => () => {
      if (batch.current) release(batch.current);
      batch.current = null;
    },
    []
  );
  // Back after an import: what it added, what it did not, and what is still to go, said once the region is in place.
  useEffect(() => {
    const n = draft.problems.length;
    const later = draft.waiting?.length ?? 0;
    const parts = [
      draft.added ? `Added ${plural(draft.added, 'image', 'images')}.` : '',
      n ? `${plural(n, 'address', 'addresses')} couldn’t be imported.` : '',
      later ? `${plural(later, 'address hasn’t', 'addresses haven’t')} been tried yet.` : ''
    ];
    setSaid(parts.filter(Boolean).join(' '));
  }, []);

  const urls = addressesIn(text);
  const over = urls.length > MAX_URL_IMAGES;
  const lines = text.split(/\r?\n/);
  // A problem goes with its address: one edited or taken out is no longer the one that failed. In the field's order.
  const lineOf = (url: string) => lines.findIndex((l) => withScheme(l) === url);
  const shown = problems
    .filter((p) => urls.includes(p.url))
    .map((p) => ({ ...p, line: lineOf(p.url) }))
    .sort((a, b) => a.line - b.line);
  const retry = shown.length > 0 && shown.length === urls.length;
  // Held back by the limit, still in the field, and not since tried (nor being tried now).
  const waiting = busy ? 0 : held.filter((u) => urls.includes(u) && !shown.some((p) => p.url === u)).length;

  /** Put the cursor on an address's line, selected, so it can be fixed by typing or removed with Delete. */
  const selectLine = (line: number) => {
    const el = area.current;
    if (!el || line < 0) return;
    const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    el.focus();
    el.scrollIntoView({ block: 'nearest' });
    el.setSelectionRange(start, start + lines[line].length);
    const height = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.scrollTop = Math.max(0, line * height - el.clientHeight / 2 + height);
    el.scrollLeft = 0;
  };

  const run = async () => {
    if (busy) return;
    // Lines written without a scheme are given one in the field too, and a line repeated is kept once, so each problem
    // names the one line it belongs to.
    const seen = new Set<string>();
    const fixed = text
      .split(/\r?\n/)
      .flatMap((l) => {
        const u = withScheme(l);
        if (!u) return [];
        if (seen.has(u)) return [];
        seen.add(u);
        return [u];
      })
      .join('\n');
    // Past the limit, addresses not yet tried go before ones that failed, so a retry never starves the rest.
    const failedBefore = new Set(problems.map((p) => p.url));
    const listed = addressesIn(fixed);
    const all = [...listed.filter((u) => !failedBefore.has(u)), ...listed.filter((u) => failedBefore.has(u))];
    if (!all.length) return;
    const sent = all.slice(0, MAX_URL_IMAGES);
    const waiting = all.slice(MAX_URL_IMAGES);
    if (fixed !== text) setText(fixed);
    // What Stop, or a go that could not start, puts back: the problems on screen before it. What was added stays.
    previous.current = problems;
    const id = newId('download');
    batch.current = id;
    setBusy(true);
    setProblems([]);
    setFailed('');
    setSaid(`Downloading ${plural(sent.length, 'image', 'images')}.`);
    // The button pressed is about to be disabled: the focus waits in the field, where Escape still reaches the dialog.
    // Anywhere else (Close, a row), it stays.
    if ((document.activeElement as HTMLElement | null)?.matches('.modal-foot .btn-primary, body')) area.current?.focus();
    let got: UrlImage[] | null = null;
    let why = 'Another import is still running. Try again once it’s done.';
    try {
      got = await api.project.downloadImages(id, sent);
    } catch (e) {
      // Without Electron's wrapping of a failed call, which says nothing to the author.
      why = `The images couldn’t be downloaded: ${(e as Error).message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')}`;
    }
    // Closed or stopped meanwhile: the download was called off, and nothing is imported.
    if (batch.current !== id) return;
    batch.current = null;
    const paths = (got ?? []).flatMap((g) => ('path' in g ? [g.path] : []));
    const bad = (got ?? []).flatMap((g) => ('problem' in g ? [g] : []));
    if (paths.length) return onDownloaded(paths, { text: fixed, problems: bad, added, waiting }, () => release(id));
    release(id);
    setBusy(false);
    if (got) setHeld(waiting);
    // A go that could not start leaves things as they were, and says why.
    setProblems(got ? bad : (previous.current ?? []));
    if (!got) setFailed(why);
    const later = waiting.length ? ` ${plural(waiting.length, 'address hasn’t', 'addresses haven’t')} been tried yet.` : '';
    setSaid(
      !got
        ? why
        : sent.length === 1 && bad.length === 1
          ? `The image couldn’t be imported. ${bad[0].problem}`
          : `${bad.length} of ${sent.length} addresses couldn’t be imported.${later}`
    );
    // Back to the field, unless the author has gone on to something else meanwhile.
    const at = document.activeElement;
    if (!at || at === document.body || at === area.current) area.current?.focus();
  };

  // ⌘↩ imports from anywhere in the dialog: the field, a problem row the author went to, or the footer's buttons.
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const dialog = area.current?.closest<HTMLElement>('[role="dialog"]');
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      void latest.current();
    };
    dialog?.addEventListener('keydown', onKey);
    return () => dialog?.removeEventListener('keydown', onKey);
  }, []);

  /** Call the download off and stay, with the addresses as they were. */
  const stop = () => {
    if (batch.current) release(batch.current);
    batch.current = null;
    setBusy(false);
    if (previous.current) setProblems(previous.current);
    setSaid('Download stopped.');
    area.current?.focus();
  };

  const sending = Math.min(urls.length, MAX_URL_IMAGES);
  const hint = busy
    ? 'Each address can take up to 30 seconds. Stop keeps your addresses here.'
    : over
      ? `Up to ${MAX_URL_IMAGES} at a time: ${MAX_URL_IMAGES} go now, and the other ${urls.length - MAX_URL_IMAGES} stay here to import next.`
      : `Paste public image addresses, one per line, up to ${MAX_URL_IMAGES} at a time. Each image (JPEG, PNG, WebP, GIF, AVIF, SVG or HEIC) is copied into this project.`;
  // One address: its reason is the field's error. Several: the error counts them, and the list under it says which.
  const error = shown.length
    ? urls.length === 1
      ? shown[0].problem
      : `${plural(shown.length, 'address', 'addresses')} couldn’t be imported. Select ${shown.length === 1 ? 'it' : 'one'} below to go to its line.`
    : undefined;
  // While it downloads, the button keeps its words, drawn unavailable; what is happening is said beside it, in ink that reads.
  const label = over
    ? `Import ${MAX_URL_IMAGES} now`
    : retry
      ? 'Try again'
      : urls.length > 1
        ? `Import ${plural(urls.length, 'image', 'images')}`
        : 'Import image';

  return (
    <Modal
      title="Import from URL"
      icon={<Link />}
      onClose={() => onClose(text)}
      // Over addresses typed, or a download under way: only Cancel, Escape or the close button end it.
      dismissOnBackdrop={!text && !busy}
      footer={
        <>
          {busy ? (
            <span className="url-import-foot url-import-busy">
              <Spinner decorative />
              Downloading {plural(sending, 'image', 'images')}…
            </span>
          ) : (
            <span className="url-import-foot">
              {urls.length > 0 && `${shortcutLabel('⌘↩', api.platform)} to ${retry ? 'try again' : 'import'}`}
            </span>
          )}
          {busy ? (
            <button className="btn" onClick={stop}>
              Stop
            </button>
          ) : (
            // Once images are in, nothing here takes them back: the button only closes.
            <button className="btn" onClick={() => onClose(text)}>
              {added > 0 ? 'Close' : 'Cancel'}
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void run()} disabled={busy || !urls.length}>
            {label}
          </button>
        </>
      }
    >
      <div className="url-import">
        {(added > 0 || waiting > 0) && (
          <p className="url-import-added" data-testid="url-import-added">
            {added > 0 ? <Check aria-hidden="true" /> : <Info aria-hidden="true" />}
            {[
              added > 0 ? `Added ${plural(added, 'image', 'images')} to Assets.` : '',
              waiting > 0 ? `${plural(waiting, 'address', 'addresses')} below ${waiting === 1 ? 'hasn’t' : 'haven’t'} been tried yet.` : ''
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
        <Field
          label="Image addresses"
          extra={
            urls.length > 1 ? (
              <span className={`url-import-count${over ? ' over' : ''}`}>{plural(urls.length, 'address', 'addresses')}</span>
            ) : undefined
          }
          hint={hint}
          error={error}
        >
          <textarea
            ref={area}
            // Named by the label alone: the count beside it changes as lines are typed.
            aria-label="Image addresses"
            className="textarea url-import-text"
            rows={5}
            wrap="off"
            spellCheck={false}
            autoFocus
            placeholder={'https://example.com/logo.png\nhttps://example.com/team-photo.jpg'}
            value={text}
            readOnly={busy}
            onChange={(e) => {
              setText(e.target.value);
              setFailed('');
            }}
          />
        </Field>
        {/* Said by the status region below, once, politely: the author can simply try again. */}
        {failed && <p className="field-error url-import-failed">{failed}</p>}
        {urls.length > 1 && shown.length > 0 && (
          <ul className="url-import-problems" data-testid="url-import-problems" aria-label="Addresses that couldn’t be imported">
            {shown.map((p) => (
              <li key={p.url}>
                <button type="button" className="url-import-problem" onClick={() => selectLine(p.line)}>
                  <CircleAlert aria-hidden="true" />
                  <span className="url-import-line">
                    Line {p.line + 1}
                    <span className="sr-only">, </span>
                  </span>
                  <span className="url-import-address">
                    {p.url}
                    <span className="sr-only">: </span>
                  </span>
                  <span className="url-import-reason">{p.problem}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <span className="sr-only" role="status" aria-atomic="true">
          {said}
        </span>
      </div>
    </Modal>
  );
}
