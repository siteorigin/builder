import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import type { InterruptedUnpack } from '@shared/api';
import { api, errorText, toast } from '../store';
import { savedAt } from '../lib/versions';
import { PathReadout } from './ProjectDialogs';
import { Facts, Modal, Spinner } from './ui';

const trashName = () => (api.platform === 'win32' ? 'Recycle Bin' : 'Trash');
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * What unpackings of project ZIP files left when the app was stopped before they were done (#6451), and the call that
 * reads it again. Readings are numbered, so one that comes back late never replaces a newer one.
 */
export function useInterruptedUnpacks(): [InterruptedUnpack[], () => Promise<void>] {
  const [left, setLeft] = useState<InterruptedUnpack[]>([]);
  const reads = useRef(0);
  const reload = useCallback(async () => {
    const read = ++reads.current;
    try {
      const list = await api.projects.interruptedUnpacks();
      // Anything but a list (a reply that carries none) leaves Welcome as it is.
      if (read === reads.current && Array.isArray(list)) setLeft(list);
    } catch {
      // One that can't be read says nothing: Welcome stays as it is.
    }
  }, []);
  return [left, reload];
}

/** Welcome's notice that an unpacking was interrupted, in the side rail: it opens the dialog that says what it left. */
export function InterruptedUnpacksNotice({ left, disabled, onOpen }: { left: InterruptedUnpack[]; disabled: boolean; onOpen: () => void }) {
  if (!left.length) return null;
  return (
    <button type="button" className="welcome-dev-themes no-drag" aria-haspopup="dialog" disabled={disabled} onClick={onOpen}>
      <CircleAlert className="welcome-packs-icon" aria-hidden="true" />
      <span>
        {left.length === 1 ? (
          <>
            <strong>Unpacking {left[0].name} was interrupted.</strong> See what it left
          </>
        ) : (
          <>
            <strong>{left.length} unpackings were interrupted.</strong> See what they left
          </>
        )}
      </span>
    </button>
  );
}

/** One folder an unpacking left, or made since: what it is, where it is, and a way to look at it. */
function LeftFolder({ label, help, path }: { label: string; help: string; path: string }) {
  return (
    <div className="path-group">
      <div className="unpack-left-label">
        <div className="field-label">{label}</div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label={`Show in folder: ${label}`}
          onClick={() => void api.projects.reveal(path)}
        >
          Show in folder
        </button>
      </div>
      <PathReadout path={path} />
      <p className="unpack-left-help">{help}</p>
    </div>
  );
}

/**
 * What each interrupted unpacking left, folder by folder, and which folder is the project to use: a copy that was
 * finished after all, or one unpacked since. Clear takes away the unfinished files and the empty folder, which the main
 * process does only while nothing was added to them; Leave as is keeps them and takes them off this list.
 */
export function InterruptedUnpacksModal({
  left,
  busy,
  setBusy,
  reload,
  onClose,
  onOpenProject
}: {
  left: InterruptedUnpack[];
  /** The one being cleared, or left as it is: Welcome's, so it still says so when the dialog is closed and opened again. */
  busy: string | null;
  setBusy: (id: string | null) => void;
  reload: () => Promise<void>;
  onClose: () => void;
  onOpenProject: (dir: string) => void;
}) {
  const [problems, setProblems] = useState<Record<string, string>>({});
  // Closing never waits for a clear: the disk it is on may have stopped answering. One that fails then is a notice.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  // The last of them has gone (cleared, or cleared by hand while this was open): there is nothing more to say.
  const none = left.length === 0;
  useEffect(() => {
    if (!none) return;
    onClose();
    // The notice that opened this has gone with it, so focus goes to the first thing in its rail.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body)
        document.querySelector<HTMLElement>('.welcome-action')?.focus();
    });
  }, [none, onClose]);
  if (none) return null;
  const run = async (u: InterruptedUnpack, work: () => Promise<{ ok: true } | { ok: false; message: string }>, done?: string) => {
    if (busy) return;
    setBusy(u.id);
    setProblems(({ [u.id]: _gone, ...rest }) => rest);
    const r = await work().catch((e: unknown) => ({ ok: false as const, message: errorText(e) }));
    if (!r.ok && !shown.current) toast(r.message, 'error');
    else if (!r.ok) setProblems((p) => ({ ...p, [u.id]: r.message }));
    else if (done) toast(done);
    await reload();
    setBusy(null);
  };
  const clear = (u: InterruptedUnpack) => run(u, () => api.projects.clearUnpack(u.id), `Cleared what unpacking ${u.name} left.`);
  const leave = (u: InterruptedUnpack) => run(u, () => api.projects.dismissUnpack(u.id).then(() => ({ ok: true as const })));
  return (
    <Modal
      title="Interrupted unpacking"
      describedBy="unpack-left-intro"
      icon={<CircleAlert />}
      onClose={onClose}
      footer={
        <button type="button" className="btn" data-autofocus onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="unpack-left">
        <p id="unpack-left-intro">
          SiteOrigin Studio was stopped while it was making a working copy from {left.length === 1 ? 'a ZIP file' : 'these ZIP files'}. The
          ZIP {left.length === 1 ? 'file wasn’t' : 'files weren’t'} changed.
        </p>
        {left.map((u) => (
          <section key={u.id} className="unpack-left-item" aria-labelledby={`unpack-left-${u.id}`}>
            <div>
              <h3 id={`unpack-left-${u.id}`}>{u.name}</h3>
              <p className="unpack-left-help">
                <Facts>
                  <>From {fileName(u.zip)}</>
                  {savedAt(u.at)}
                </Facts>
              </p>
            </div>
            {u.finished && <LeftFolder label="Finished copy" path={u.finished} help="This copy is whole. Open it to use it." />}
            {u.copy && (
              <LeftFolder label="Working copy" path={u.copy} help="Unpacked since, from start to finish. This is the one to use." />
            )}
            {u.files && (
              <LeftFolder
                label="Unfinished files"
                path={u.files}
                help="A hidden folder that was never made into a project. Don’t work in it."
              />
            )}
            {u.empty && <LeftFolder label="Empty folder" path={u.empty} help="Made for the copy, which never got there." />}
            {!u.finished && !u.copy && <p className="unpack-left-help">To get a working copy, open the ZIP file again.</p>}
            {problems[u.id] && (
              <p className="field-error" role="alert">
                {problems[u.id]}
              </p>
            )}
            <div className="unpack-left-actions">
              {(u.files || u.empty) && (
                <p className="unpack-left-help">
                  {u.files && u.empty
                    ? `Clear moves the unfinished files to the ${trashName()} and removes the empty folder.`
                    : u.files
                      ? `Clear moves the unfinished files to the ${trashName()}.`
                      : 'Clear removes the empty folder.'}
                </p>
              )}
              <button
                type="button"
                className="btn"
                aria-label={`Leave as is: ${u.name}`}
                disabled={busy !== null}
                onClick={() => void leave(u)}
              >
                Leave as is
              </button>
              {u.finished ? (
                <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => onOpenProject(u.finished!)}>
                  Open project
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  aria-label={`Clear what unpacking ${u.name} left`}
                  disabled={busy !== null}
                  onClick={() => void clear(u)}
                >
                  {busy === u.id && <Spinner decorative />}
                  Clear
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
