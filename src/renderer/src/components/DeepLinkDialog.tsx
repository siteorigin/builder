import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FolderGit2, FolderOpen, TriangleAlert } from 'lucide-react';
import type { DeepLinkOutcome, DeepLinkPrompt } from '@shared/deep-link';
import { endLinkPrompt, linkPrompt, openLinked, watchLinkPrompt } from '../lib/deep-links';
import { api, errorText, toast } from '../store';
import { PathReadout } from './ProjectDialogs';
import { Modal, Spinner } from './ui';
import './DeepLinkDialog.css';

/**
 * The question a siteorigin://open link puts (#4578), over Welcome or the editor: what it would open, exactly, and
 * where, before anything of it happens. Cancel has the focus, so a key still held or a click already on its way does
 * nothing, and choosing it spawns nothing and makes no folder. A repository's clone shows here while it runs, with
 * Cancel to stop it; the project then opens as Open Project opens one, its trust prompt included.
 */
export function DeepLinkDialog() {
  const prompt = useSyncExternalStore(watchLinkPrompt, linkPrompt);
  return prompt && prompt.kind !== 'refused' ? <LinkQuestion key={prompt.id} prompt={prompt} /> : null;
}

type AskedPrompt = Exclude<DeepLinkPrompt, { kind: 'refused' }>;

function LinkQuestion({ prompt }: { prompt: AskedPrompt }) {
  const [since, setSince] = useState<number | null>(null);
  const working = since !== null;
  const elapsed = useElapsed(since);
  const repo = prompt.kind === 'repo';
  // Cancel chosen while Confirm's answer is on its way: nothing is opened, even when the clone had just finished.
  const canceled = useRef(false);
  const cancel = () => {
    canceled.current = true;
    void api.app.answerDeepLink(prompt.id, 'cancel').catch(() => undefined);
    // While cloning, the clone's own answer closes the dialog once it has stopped and removed what it made.
    if (!working) endLinkPrompt(prompt.id);
  };
  const confirm = async () => {
    setSince(Date.now());
    let r: DeepLinkOutcome;
    try {
      r = await api.app.answerDeepLink(prompt.id, 'confirm');
    } catch (e) {
      r = { ok: false, message: `The link could not be opened: ${errorText(e)}` };
    }
    endLinkPrompt(prompt.id);
    if (canceled.current || (!r.ok && r.canceled)) {
      // Nothing is opened. A clone that finished just before Cancel reached it, or one whose files could not be
      // removed, is still on disk: said where.
      const kept = r.ok ? (repo ? r.dir : undefined) : r.kept;
      if (kept) toast(`The clone was canceled, but its files are still in ${kept}.`, 'info');
      return;
    }
    if (r.ok) openLinked(r.dir, r.page);
    else if (r.message) toast(r.message, 'error');
  };
  return (
    <Modal
      title={repo ? 'Clone and open this repository?' : 'Open this project folder?'}
      describedBy="deep-link-risk"
      icon={repo ? <FolderGit2 /> : <FolderOpen />}
      onClose={cancel}
      busy={working}
      onBusyEscape={cancel}
      footer={
        <>
          <span className="foot-note" role="status">
            {working && repo ? (
              <>
                <Spinner decorative />
                <span className="ellipsis">Cloning from {prompt.host}…</span>
                {elapsed && (
                  <span className="elapsed" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </>
            ) : null}
          </span>
          <button className="btn" data-autofocus onClick={cancel}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={working} onClick={() => void confirm()}>
            {repo ? 'Clone and open' : 'Open'}
          </button>
        </>
      }
    >
      <div className="deep-link-body">
        <div className="deep-link-risk" id="deep-link-risk">
          <TriangleAlert aria-hidden="true" />
          <p>
            {repo ? (
              <>
                <strong>A link asks to download this repository with Git</strong> and open the project in it. If you didn’t expect it, or
                don’t know the host, choose Cancel: nothing is downloaded.
              </>
            ) : (
              <>
                <strong>A link asks to open this folder on your computer.</strong> If you didn’t expect it, choose Cancel: nothing is
                opened.
              </>
            )}
          </p>
        </div>
        {prompt.kind === 'repo' ? (
          <dl className="deep-link-facts">
            <dt>Host</dt>
            <dd>
              <code dir="ltr">{prompt.host}</code>
            </dd>
            <dt>Repository</dt>
            <dd>
              <code dir="ltr">{prompt.url}</code>
            </dd>
            <dt>Branch</dt>
            <dd>{prompt.branch ? <code dir="ltr">{prompt.branch}</code> : 'The repository’s default'}</dd>
            {prompt.path && (
              <>
                <dt>Project in</dt>
                <dd>
                  <code dir="ltr">{prompt.path}</code>
                </dd>
              </>
            )}
            {prompt.page && (
              <>
                <dt>Page</dt>
                <dd>
                  <code dir="ltr">{prompt.page}</code>
                </dd>
              </>
            )}
            <dt>Clones into</dt>
            <dd>
              <PathReadout path={prompt.destination} />
            </dd>
          </dl>
        ) : (
          <div className="deep-link-folder">
            <span className="sr-only">Folder:</span>
            <PathReadout path={prompt.folder} />
          </div>
        )}
        <p className="deep-link-why">
          {repo
            ? 'Nothing in the repository runs until you trust the project, which you’re asked when it opens.'
            : 'A project not opened from this folder before runs nothing until you trust it, which you’re asked next.'}
        </p>
      </div>
    </Modal>
  );
}

/** Minutes and seconds since `since`, once a wait is long enough to be worth counting; null before that. */
function useElapsed(since: number | null, after = 5000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [since]);
  if (since === null || now - since < after) return null;
  const s = Math.floor((now - since) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
