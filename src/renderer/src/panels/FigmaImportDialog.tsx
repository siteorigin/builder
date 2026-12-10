import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, FileJson, Import, KeyRound } from 'lucide-react';
import { FIGMA_COPY_LINK, FIGMA_TOKEN_HELP_URL, figmaTokenProblem, parseFigmaLink } from '@shared/figma-link';
import { api } from '../store';
import { Field, Modal, Spinner } from '../components/ui';
import { importFigma, importFigmaLink } from '../lib/figma-insert';
import { isImeComposing } from '../lib/ime';
import './FigmaImportDialog.css';

/** The saved token as the dialog knows it: being asked, saved, not saved, or unreadable (with why). */
type TokenState = { state: 'asking' } | { state: 'saved' } | { state: 'none' } | { state: 'failed'; message: string };

/**
 * Insert's Import from Figma (#5377, #5378): paste a frame's link and it is fetched from Figma with the author's
 * personal access token, saved on this computer for every project (never in one), then inserted where a section goes
 * now. A saved export of the frame can be chosen instead. What went wrong is said beside what fixes it, and the dialog
 * stays; once a frame is planned it closes, and the import says what came in beside its Undo.
 */
export function FigmaImportDialog({
  link: initial,
  onClose
}: {
  link: string;
  /** Given the link typed, kept for the next time. */ onClose: (link: string) => void;
}) {
  const id = useId();
  const [link, setLink] = useState(initial);
  const [token, setToken] = useState<TokenState>({ state: 'asking' });
  const [replacing, setReplacing] = useState(false);
  const [tokenText, setTokenText] = useState('');
  const [busy, setBusy] = useState<'token' | 'fetch' | null>(null);
  const [linkError, setLinkError] = useState('');
  const [tokenError, setTokenError] = useState('');
  const [failed, setFailed] = useState('');
  // What the live region says: the outcome of a step, once.
  const [said, setSaid] = useState('');
  const linkRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  /** The submission under way: closing the dialog, or another submission, makes its answer no one's. */
  const submission = useRef(0);
  const open = useRef(true);
  useEffect(
    () => () => {
      open.current = false;
      submission.current++;
    },
    []
  );
  useEffect(() => {
    void api.figma
      .tokenStatus()
      .catch(() => ({ ok: false as const, message: 'Your saved Figma credentials couldn’t be read.' }))
      .then((r) => open.current && setToken(r.ok ? { state: r.saved ? 'saved' : 'none' } : { state: 'failed', message: r.message }));
  }, []);

  const close = () => onClose(link);
  // The token field shows when none is saved, when the saved one is being replaced, and when it can't be read.
  const askToken = token.state === 'none' || token.state === 'failed' || replacing;

  const saveToken = async (): Promise<boolean> => {
    const problem = figmaTokenProblem(tokenText);
    if (problem) {
      setTokenError(problem);
      tokenRef.current?.focus();
      return false;
    }
    setBusy('token');
    const r = await api.figma
      .setToken(tokenText)
      .catch(() => ({ ok: false as const, message: 'The Figma token couldn’t be saved. Try again.' }));
    if (!open.current) return false;
    setBusy(null);
    if (!r.ok || !r.saved) {
      setTokenError(r.ok ? 'The Figma token couldn’t be saved. Try again.' : r.message);
      tokenRef.current?.focus();
      return false;
    }
    setToken({ state: 'saved' });
    setReplacing(false);
    setTokenText('');
    setTokenError('');
    return true;
  };

  const removeToken = async () => {
    if (busy) return;
    setBusy('token');
    const r = await api.figma
      .setToken(null)
      .catch(() => ({ ok: false as const, message: 'The Figma token couldn’t be removed. Try again.' }));
    if (!open.current) return;
    setBusy(null);
    if (!r.ok) return void setFailed(r.message);
    setToken({ state: r.saved ? 'saved' : 'none' });
    setReplacing(false);
    setSaid('The Figma token was removed from this computer.');
  };

  const run = async () => {
    if (busy || token.state === 'asking') return;
    setFailed('');
    setLinkError('');
    const parsed = parseFigmaLink(link);
    if (!parsed.ok) {
      setLinkError(parsed.message);
      setSaid(parsed.message);
      linkRef.current?.focus();
      return;
    }
    // A token typed is saved first, so it is there for the next import too.
    if (askToken && !(await saveToken())) return;
    const mine = ++submission.current;
    setBusy('fetch');
    setSaid('Fetching the frame from Figma.');
    const r = await importFigmaLink(link, { current: () => submission.current === mine, ready: close });
    if (submission.current !== mine || !open.current || r.ok) return;
    setBusy(null);
    if (r.problem === 'gone') return;
    setSaid(r.message);
    if (r.problem === 'token') {
      // The token is what to fix: offer its field, whatever was saved.
      setReplacing(true);
      setTokenError(r.message);
      requestAnimationFrame(() => tokenRef.current?.focus());
      return;
    }
    if (r.problem === 'link' || r.problem === 'file' || r.problem === 'frame') {
      setLinkError(r.message);
      linkRef.current?.focus();
      return;
    }
    setFailed(r.message);
  };

  // The saved export, as before links: the dialog gives way to the system's chooser.
  const chooseFile = () => {
    close();
    void importFigma();
  };

  return (
    <Modal
      title="Import from Figma"
      icon={<Import />}
      onClose={close}
      // Over a link typed, or a fetch under way: only Cancel, Escape or the close button end it.
      dismissOnBackdrop={!link && !busy}
      footer={
        <>
          <span className="figma-import-foot">
            {busy === 'fetch' ? (
              <>
                <Spinner decorative />
                Fetching the frame from Figma…
              </>
            ) : (
              <button type="button" className="btn btn-ghost figma-import-file" onClick={chooseFile} disabled={!!busy}>
                <FileJson aria-hidden="true" />
                Choose a saved JSON file…
              </button>
            )}
          </span>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void run()} disabled={!!busy || token.state === 'asking' || !link.trim()}>
            Import
          </button>
        </>
      }
    >
      <div
        className="figma-import"
        // Return in either field imports, as the button does.
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || isImeComposing(e) || !(e.target instanceof HTMLInputElement)) return;
          e.preventDefault();
          void run();
        }}
      >
        <Field label="Frame link" hint={FIGMA_COPY_LINK} error={linkError || undefined} controlId={`${id}-link`}>
          <input
            id={`${id}-link`}
            ref={linkRef}
            className="input"
            type="url"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            placeholder="https://www.figma.com/design/…?node-id=…"
            value={link}
            readOnly={busy === 'fetch'}
            aria-invalid={linkError ? true : undefined}
            onChange={(e) => {
              setLink(e.target.value);
              setLinkError('');
              setFailed('');
            }}
          />
        </Field>
        {askToken ? (
          <Field
            label="Figma access token"
            action={
              <button type="button" className="link-btn figma-import-help" onClick={() => void api.app.openExternal(FIGMA_TOKEN_HELP_URL)}>
                How to make one <ExternalLink aria-hidden="true" />
              </button>
            }
            hint="Make a personal access token in Figma that may read file content. It’s saved on this computer for every project, never in a project’s files."
            error={tokenError || (token.state === 'failed' ? token.message : undefined)}
            controlId={`${id}-token`}
          >
            <input
              id={`${id}-token`}
              ref={tokenRef}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={replacing ? 'Paste a new token to replace the saved one' : 'figd_…'}
              value={tokenText}
              readOnly={!!busy}
              aria-invalid={tokenError ? true : undefined}
              onChange={(e) => {
                setTokenText(e.target.value);
                setTokenError('');
              }}
            />
          </Field>
        ) : (
          token.state === 'saved' && (
            <div className="figma-import-token">
              <KeyRound aria-hidden="true" />
              <span className="figma-import-token-text">Your Figma access token is saved on this computer.</span>
              <button type="button" className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => setReplacing(true)}>
                Replace
              </button>
              <button type="button" className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => void removeToken()}>
                Remove
              </button>
            </div>
          )
        )}
        {replacing && token.state === 'saved' && (
          <button
            type="button"
            className="link-btn figma-import-keep"
            disabled={!!busy}
            onClick={() => (setReplacing(false), setTokenText(''), setTokenError(''))}
          >
            Keep the saved token
          </button>
        )}
        {failed && <p className="field-error figma-import-failed">{failed}</p>}
        <span className="sr-only" role="status" aria-atomic="true">
          {said}
        </span>
      </div>
    </Modal>
  );
}
