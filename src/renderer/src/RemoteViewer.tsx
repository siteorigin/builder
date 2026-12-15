import './RemoteViewer.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, Hourglass, LogOut, MessageSquare, Radio, RefreshCw } from 'lucide-react';
import type { GuestNotes, LiveNote } from '@shared/live/notes';
import { NOTE_TEXT_MAX, notesChecklist } from '@shared/live/note-text';
import { MAX_VIEWPORT_WIDTH, MIN_VIEWPORT_WIDTH } from '@shared/live/limits';
import { externalLink } from '@shared/links';
import { readablePath } from '@shared/routes';
import { api, getState, keepUnsent, memoryRelease, setState, toast, useStore } from './store';
import { readsProject } from '@shared/live/roles';
import { acceptMessage, newSessionId, postToFrame } from '@shared/bridge';
import { confirmOpenExternal } from './lib/open-external';
import { admittedRemote, confirmLeaveLive, LOCAL_PROJECT_COMMANDS } from './lib/remote-session';
import { remotePill } from './lib/remote-view';
import { openDialogs, Spinner } from './components/ui';
import { copyText } from './lib/live-host';
import { takeHandedPaths } from './lib/folder-handoff';
import { SettingsModal } from './components/AppSettings';
import { HelpReader } from './components/StudioHelp';
import type { HelpHere } from './lib/help-destinations';

/** Studio Help in another computer's live session (#5812): a section about the project says it is done on that computer. */
const VIEWER_HELP: HelpHere = { surface: 'viewer' };

/**
 * A guest's window while it is let into another computer's live session with no editor of the host's project open
 * (#4324): always as a viewer, which is never sent the project's documents, and for anyone else while the project is
 * on its way. It shows the host's preview through this computer's loopback server, as the browser viewer does, with
 * the session's standing and Leave above it and the project's pinned notes beside it, to read and to leave.
 */
export function RemoteViewer() {
  const remote = useStore(admittedRemote);
  const modal = useStore((s) => s.modal);
  // The page the preview shows, as its bridge last said: a note left now is on it.
  const [path, setPath] = useState<string | null>(null);
  // Whether the preview goes where the host goes, as the browser viewer's does by default.
  const [follow, setFollow] = useState(true);
  // The memory the host's project left in this renderer, once the editor closed it, is given back while this stands.
  useEffect(() => memoryRelease.stands(), []);
  useEffect(() => {
    const onCmd = (e: Event) => {
      if (openDialogs.length) return;
      const cmd = (e as CustomEvent).detail;
      if (cmd === 'close-project') void confirmLeaveLive();
      else if (LOCAL_PROJECT_COMMANDS.has(cmd))
        toast('Leave the live session first: a project of your own opens once you have left.', 'info');
      else if (cmd === 'settings') setState({ modal: { kind: 'settings' } });
      else if (cmd === 'studio-help') setState({ modal: { kind: 'help' } });
    };
    window.addEventListener('builder-command', onCmd);
    // A folder handed to the app (#4563) opens a project of this computer's: never over the host's.
    const offPaths = takeHandedPaths(() => {
      if (openDialogs.length) return false;
      toast('Leave the live session first: a project of your own opens once you have left.', 'info');
      return true;
    });
    // A File menu command chosen while no screen could take it is sent again now that this one can.
    api.menuReady();
    return () => {
      window.removeEventListener('builder-command', onCmd);
      offPaths();
    };
  }, []);
  if (!remote) return null;
  return (
    <div className="remote-viewer">
      <ViewerBar follow={follow} onFollow={setFollow} />
      {readsProject(remote.role) && (
        // Made more than a viewer: the editor opens the host's project once it has come (lib/remote-session.ts).
        <div className="remote-viewer-banner" role="status">
          {remote.tooLarge ? (
            <>
              <CircleAlert aria-hidden="true" />
              The host’s project is too large to share in a live session, so it can’t be opened here. You can go on following its preview.
            </>
          ) : (
            <>
              <Spinner decorative />
              Opening {remote.projectName}…
            </>
          )}
        </div>
      )}
      <div className="remote-viewer-body">
        <ViewerPreview key={remote.joinId} follow={follow} onPath={setPath} />
        <ViewerNotes key={`notes-${remote.joinId}`} joinId={remote.joinId} projectName={remote.projectName} path={path} />
      </div>
      {modal?.kind === 'settings' && <SettingsModal />}
      {modal?.kind === 'help' && <HelpReader start={modal.ref} here={VIEWER_HELP} />}
    </div>
  );
}

/** The session's standing (as the toolbar's pill says it in the editor), whether to follow the host, and Leave session. */
function ViewerBar({ follow, onFollow }: { follow: boolean; onFollow: (follow: boolean) => void }) {
  const remote = useStore(admittedRemote)!;
  const [, tick] = useState(0);
  const pill = remotePill(remote);
  // The time left is redrawn each minute.
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const Glyph = pill.kind === 'reconnecting' ? RefreshCw : pill.kind === 'away' ? Hourglass : Radio;
  return (
    <header className="remote-viewer-bar drag">
      <h1 className="remote-viewer-title ellipsis">{remote.projectName}</h1>
      <div className="remote-session no-drag">
        <span className={`remote-pill ${pill.kind}`}>
          <Glyph aria-hidden="true" className="remote-glyph" />
          <span className="ellipsis">{pill.text}</span>
        </span>
        <span className="sr-only" role="status">
          {pill.announce}
        </span>
        <label className="remote-viewer-follow">
          <input type="checkbox" checked={follow} onChange={(e) => onFollow(e.target.checked)} />
          Follow the host
        </label>
        <button type="button" className="btn btn-sm remote-leave" onClick={() => void confirmLeaveLive()}>
          <LogOut aria-hidden="true" />
          Leave session
        </button>
      </div>
    </header>
  );
}

/** A name for each loading of the preview's page, as its bridge reports under (the frame's own name). */
const newSession = newSessionId;
/** How long a loaded page has to say it is ready before it is shown as it is. */
const REVEAL_MS = 1500;
/** The page an address is for, as the preview's bridge names it (shownPath). */
const pathOf = (address: string) => readablePath(new URL(address).pathname);

/** The address `path` has in the preview at `base`: only a path within it, never another site's. */
export function viewerAddress(base: string, path: string | null): string {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return base;
  try {
    const at = new URL(path, base);
    return at.origin === new URL(base).origin ? at.href : base;
  } catch {
    return base;
  }
}

/** What the host's preview is doing, when it cannot be shown: null when it can. */
export function viewerProblem(remote: {
  hostRuntime: string | null;
  previewProblem: string | null;
  previewUrl: string | null;
}): string | null {
  if (remote.previewProblem) return remote.previewProblem;
  if (remote.hostRuntime === 'error') return 'The host’s preview has a problem. It shows again once the host fixes it.';
  if (remote.hostRuntime === 'unavailable') return 'The host’s project has no preview that can be shared.';
  return null;
}

/**
 * The host's preview, followed as the host changes it: each change loads the page shown again, as the editor does.
 * While following, it goes to each page the host goes to; the viewer's own clicks take it elsewhere until the host moves.
 */
function ViewerPreview({ follow, onPath }: { follow: boolean; onPath: (path: string | null) => void }) {
  const remote = useStore(admittedRemote)!;
  const reloadSeq = useStore((s) => s.remoteReload.seq);
  const hostPath = useStore((s) => (s.remotePresence?.joinId === remote.joinId ? (s.remotePresence.host?.previewPath ?? null) : null));
  const frame = useRef<HTMLIFrameElement>(null);
  const [session, setSession] = useState(newSession);
  // The page the frame was last on, as its bridge said: a reload shows the same page. It opens where the host is.
  const path = useRef<string | null>(follow ? hostPath : null);
  const [loaded, setLoaded] = useState(false);
  // A page that never says it is ready (one the preview could not serve, with no bridge on it) is shown anyway: by a
  // timer for that frame's load alone, given up once it says so or another frame takes its place.
  const reveal = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unreveal = () => {
    if (reveal.current) clearTimeout(reveal.current);
    reveal.current = null;
  };
  useEffect(() => unreveal, []);
  const problem = viewerProblem(remote);
  const base = problem ? null : remote.previewUrl;
  const origin = useMemo(() => {
    try {
      return base ? new URL(base).origin : null;
    } catch {
      return null;
    }
  }, [base]);
  // The address each load starts at, fixed for it: where the visitor goes within it is the frame's own, so following a
  // link is never loaded a second time (or loses what its address holds beyond the path).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const src = useMemo(() => (base ? viewerAddress(base, path.current) : null), [session, base]);
  // The first frame already loads the current preview, including any reload sent before this view opened.
  const seenReload = useRef(reloadSeq);
  useEffect(() => {
    if (seenReload.current === reloadSeq) return;
    seenReload.current = reloadSeq;
    if (reloadSeq) setSession(newSession());
  }, [reloadSeq]);
  // The host moved to another page (or following was turned back on): the frame goes there.
  useEffect(() => {
    if (!follow || !hostPath || hostPath === path.current) return;
    path.current = hostPath;
    setSession(newSession());
  }, [follow, hostPath]);
  // A frame taking another's place is loading the page it is sent to: a note left before it says so is on that one. It
  // is hidden before it is painted, whatever the frame before it showed.
  useLayoutEffect(() => {
    setLoaded(false);
    unreveal();
    onPath(src ? pathOf(src) : path.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, base]);
  useEffect(() => {
    if (!origin) return;
    const onMessage = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session);
      if (!m) return;
      const p = m.payload as Record<string, unknown>;
      switch (m.type) {
        case 'ready':
          // The page is the visitor's: links are followed and nothing is selected (the bridge's preview mode).
          postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' });
          unreveal();
          setLoaded(true);
          if (typeof p.path === 'string') path.current = p.path.slice(0, 2000);
          onPath(path.current);
          break;
        case 'navigated':
          if (typeof p.path === 'string') path.current = p.path.slice(0, 2000);
          onPath(path.current);
          break;
        case 'externalLink': {
          const link = externalLink(p.href);
          if (link) confirmOpenExternal(link);
          else toast('This link can’t be opened from the preview.', 'error');
          break;
        }
        case 'download': {
          const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'the document';
          toast(`Visitors download ${name} from this link. The preview doesn’t download files.`, 'info');
          break;
        }
        case 'openFile': {
          const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'the file';
          toast(`Visitors open ${name} from this link. The preview shows pages, so it stays here.`, 'info');
          break;
        }
        case 'feed':
          toast('Visitors open the site’s RSS feed from this link. The preview shows pages, so it stays here.', 'info');
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, session, onPath]);
  return (
    <main className="remote-viewer-stage" aria-label={`Preview of ${remote.projectName}`}>
      {problem ? (
        <div className="remote-viewer-note" role="status">
          <CircleAlert aria-hidden="true" />
          <p>{problem}</p>
        </div>
      ) : src ? (
        <>
          <iframe
            key={session}
            ref={frame}
            name={session}
            title={`Preview of ${remote.projectName}`}
            className={loaded ? 'shown' : undefined}
            src={src}
            sandbox="allow-scripts allow-same-origin allow-forms"
            onLoad={() => {
              unreveal();
              reveal.current = setTimeout(() => setLoaded(true), REVEAL_MS);
            }}
          />
          {!loaded && (
            <div className="remote-viewer-loading" aria-hidden="true">
              <Spinner large decorative />
            </div>
          )}
        </>
      ) : (
        <div className="remote-viewer-note" role="status">
          <Spinner decorative />
          <p>Waiting for the host’s preview…</p>
        </div>
      )}
    </main>
  );
}

/** How long a note's text is, as the host counts it: in characters, not UTF-16 units. */
const noteLength = (text: string) => [...text.trim()].length;

/** The project's pinned notes, read and left as a viewer may (#770): open ones first, then the resolved, folded. */
function ViewerNotes({ joinId, projectName, path }: { joinId: string; projectName: string; path: string | null }) {
  const [notes, setNotes] = useState<GuestNotes | null>(null);
  const [text, setText] = useState('');
  // The page a note is on is the one it was begun on, wherever the preview (following the host) goes meanwhile.
  const [begunOn, setBegunOn] = useState<string | null>(null);
  const notePath = begunOn ?? path;
  const [sending, setSending] = useState(false);
  // A note not sent when the window gives way (the editor opening, the session ending) is kept to copy; one on its way
  // then may have reached the host, and is said to.
  const unsent = useRef({ text: '', projectName, sending: false });
  unsent.current = { text, projectName, sending };
  useEffect(
    () => () => {
      const { text: left, projectName: name, sending: onItsWay } = unsent.current;
      const r = getState().remote;
      if (!left.trim() || (r.phase === 'idle' && r.ended?.reason === 'left')) return;
      const why = r.phase === 'idle' ? (r.ended?.message ?? 'The live session ended.') : 'The host let you edit, so this note wasn’t sent.';
      keepUnsent([{ label: 'Note', text: left.trim(), ...(onItsWay ? { uncertain: true } : {}) }], why, name);
    },
    []
  );
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const fieldId = useId();
  useEffect(() => {
    let live = true;
    void api.remote
      .notes(joinId)
      .then((read) => live && read && setNotes(read))
      .catch(() => undefined);
    const off = api.on('remote:notes', (changed) => {
      if (changed.joinId === joinId) setNotes(changed.notes);
    });
    return () => {
      live = false;
      off();
    };
  }, [joinId]);
  const open = notes?.notes.filter((n) => !n.resolved) ?? [];
  const done = notes?.notes.filter((n) => n.resolved) ?? [];
  const allowed = notes?.guestNotes !== false;
  const length = noteLength(text);
  const place = (n: LiveNote) => (notes && Object.hasOwn(notes.places, n.id) ? notes.places[n.id] : null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (sending || !notePath) return;
    if (!length) return setError('Write something in the note first.');
    if (length > NOTE_TEXT_MAX) return setError(`Keep a note to ${NOTE_TEXT_MAX} characters.`);
    setError(null);
    setSending(true);
    const stage = document.querySelector('.remote-viewer-stage');
    const width = Math.round(stage?.clientWidth ?? 0);
    const result = await api.remote
      .addNote(joinId, {
        text: text.trim(),
        previewPath: notePath,
        ...(width >= MIN_VIEWPORT_WIDTH && width <= MAX_VIEWPORT_WIDTH ? { viewportWidth: width } : {})
      })
      .catch(() => ({ ok: false as const, message: 'The note could not be sent.' }));
    setSending(false);
    if (!result.ok) return setError(result.message);
    setText('');
    setBegunOn(null);
    setSaid('Note sent to the host.');
    if (result.notes) setNotes((was) => ({ ...result.notes!, places: was?.places ?? {}, paths: was?.paths ?? {} }));
  };

  return (
    <aside className="remote-viewer-notes" aria-labelledby={`${fieldId}-title`}>
      <h2 id={`${fieldId}-title`}>
        <MessageSquare aria-hidden="true" />
        Notes
      </h2>
      <span className="sr-only" role="status">
        {said}
      </span>
      <ul className="remote-viewer-note-list">
        {!notes ? (
          <li className="muted">Reading the notes…</li>
        ) : open.length ? (
          open.map((n) => <NoteItem key={n.id} note={n} place={place(n)} />)
        ) : (
          <li className="muted">No open notes yet.</li>
        )}
      </ul>
      {done.length > 0 && (
        <details className="remote-viewer-done">
          <summary>Resolved ({done.length})</summary>
          <ul className="remote-viewer-note-list">
            {done.map((n) => (
              <NoteItem key={n.id} note={n} place={place(n)} />
            ))}
          </ul>
        </details>
      )}
      {notes && notes.notes.length > 0 && (
        <button
          type="button"
          className="btn btn-sm btn-ghost remote-viewer-note-copy"
          onClick={() =>
            // Said by the toast alone, so a screen reader hears it once.
            void copyText(notesChecklist(notes.notes, place)).then((ok) =>
              toast(ok ? 'Copied the notes.' : 'Couldn’t copy the notes.', ok ? 'info' : 'error')
            )
          }
        >
          Copy notes as text
        </button>
      )}
      {allowed ? (
        <form className="remote-viewer-note-form" noValidate onSubmit={(e) => void send(e)}>
          <label htmlFor={fieldId}>{notePath ? `Leave a note on this page (${notePath})` : 'Leave a note on this page'}</label>
          <textarea
            id={fieldId}
            className="input"
            rows={3}
            value={text}
            readOnly={sending}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setBegunOn(e.target.value.trim() ? (begunOn ?? path) : null);
              setError(null);
              setSaid('');
            }}
          />
          {error && (
            <p className="remote-viewer-error" role="alert">
              {error}
            </p>
          )}
          <div className="remote-viewer-note-actions">
            <span className="muted" data-over={length > NOTE_TEXT_MAX}>
              {length}/{NOTE_TEXT_MAX}
            </span>
            <button type="submit" className="btn btn-primary btn-sm" disabled={sending || !notePath || !length}>
              {sending ? 'Sending…' : 'Send note'}
            </button>
          </div>
        </form>
      ) : (
        <p className="muted">The host has turned off notes from guests.</p>
      )}
    </aside>
  );
}

function NoteItem({ note, place }: { note: LiveNote; place: string | null }) {
  return (
    <li className="remote-viewer-note-item">
      <p>{note.text}</p>
      <span className="muted">
        {note.authorName}
        {place ? `, ${place}` : ''}
      </span>
    </li>
  );
}
