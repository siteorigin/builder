import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileAudio,
  FileImage,
  FileVideo,
  Folder,
  FolderPlus,
  MoreHorizontal,
  PencilLine,
  RefreshCw,
  Replace,
  Trash2,
  Unplug,
  Upload
} from 'lucide-react';
import {
  mediaHostNameProblem,
  mediaHostPreviewKind,
  type MediaHostConnection,
  type MediaHostFile,
  type MediaHostListing
} from '@shared/media-hosts';
import { api, confirmDialog, toast } from '../../store';
import { Facts, Spinner, useMenu, type MenuItem } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { formatBytes, plural } from '../../lib/storage';
import { folderCrumbs, hostedPickProblem, NO_PUBLIC_ADDRESS, uploadCountProblem, type HostedPickKind } from '../../lib/media-host-rules';
import { folderChanged, onFolderChanged } from '../../lib/media-hosts';
import { HostedPreview } from './HostedPreview';
import './MediaHosts.css';

const KIND_ICONS = { image: FileImage, video: FileVideo, audio: FileAudio };

/** What a file's line says about it: its size, and when it last changed when the host says. */
const facts = (f: MediaHostFile) => [formatBytes(f.size), f.modified !== null ? new Date(f.modified).toLocaleDateString() : ''];

/**
 * A connected media host's files (#4644), a folder at a time: breadcrumbs back to the top, New folder, Upload (or drop
 * up to 100 files anywhere on it), and for each file its preview, Copy and Open public address, inline Rename, Replace
 * in place and Delete. In a field's picker (`pick`) it browses and previews alone, and Use puts a file in the field.
 *
 * A folder's list is shown only while it is still the folder asked for, at the same opening and connection: an answer
 * overtaken by another folder (A, then B, then A again) is dropped.
 */
export function HostedMedia({
  opening,
  connection,
  readOnly,
  pick,
  onRemoved
}: {
  opening: string;
  connection: MediaHostConnection;
  /** Why files may not be changed now (a read-only project), or null. */
  readOnly: string | null;
  /** In a field's picker: what the field plays, and what Use does with the file. */
  pick?: { kind: HostedPickKind; onPick: (file: MediaHostFile) => void };
  /** After the connector is removed: which one, at which opening. */
  onRemoved?: (removed: { opening: string; id: string; label: string }) => void;
}) {
  const [folder, setFolder] = useState('');
  const [listing, setListing] = useState<MediaHostListing | null>(null);
  const [loading, setLoading] = useState(true);
  // Each name typed in place, and each change under way, is its own (`n`): one that finishes late never ends a newer one.
  const [renaming, setRenaming] = useState<{ key: string; n: number; problem: string | null } | null>(null);
  const [making, setMaking] = useState<{ n: number; problem: string | null } | null>(null);
  const [working, setWorking] = useState<{ n: number; text: string } | null>(null);
  const counter = useRef(0);
  // The edits whose name is on its way: Enter again meanwhile sends nothing more.
  const sending = useRef(new Set<number>());
  const begin = (text: string) => {
    const n = ++counter.current;
    setWorking({ n, text });
    return n;
  };
  const end = (n: number) => setWorking((w) => (w?.n === n ? null : w));
  const [previewing, setPreviewing] = useState<MediaHostFile | null>(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const menu = useMenu();
  const manage = !pick;
  const changeable = manage && !readOnly;

  // Which list is the one to show: bumped by every list asked for, and by leaving this connection or opening.
  const turn = useRef(0);
  const where = useRef({ opening, id: connection.id, folder });
  where.current = { opening, id: connection.id, folder };
  const here = (at: { opening: string; id: string; folder?: string }) =>
    where.current.opening === at.opening && where.current.id === at.id && (at.folder === undefined || where.current.folder === at.folder);

  const load = useCallback(
    (to: string) => {
      const mine = ++turn.current;
      setLoading(true);
      void api.project
        .mediaHostList({ id: connection.id, folder: to }, opening)
        .catch((e: Error) => ({ ok: false as const, message: e.message }))
        .then((r) => {
          if (mine !== turn.current) return;
          setLoading(false);
          setListing(r ?? { ok: false, message: 'The folder could not be listed.' });
        });
    },
    [connection.id, opening]
  );

  // Another connection or opening starts at the top.
  useEffect(() => {
    setFolder('');
    setRenaming(null);
    setMaking(null);
    setPreviewing(null);
    depth.current = 0;
    setOver(false);
  }, [connection.id, opening]);
  useEffect(() => {
    setListing(null);
    setRenaming(null);
    setMaking(null);
    load(folder);
  }, [folder, load]);
  useEffect(
    () => () => {
      turn.current++;
    },
    []
  );

  /**
   * Once a change made in a folder is done, whichever view shows that folder lists it again: this one, or another opened
   * on it meanwhile (the author left for another host and came back).
   */
  const after = (at: { opening: string; id: string; folder: string }) => folderChanged(at);
  const loadNow = useRef(load);
  loadNow.current = load;
  useEffect(() => onFolderChanged((at) => here(at) && loadNow.current(at.folder)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (files?: File[]) => {
    if (!changeable) return;
    if (files) {
      const problem = uploadCountProblem(files.length);
      if (problem) return toast(problem, 'error');
      if (!files.length) return;
    }
    const at = { opening, id: connection.id, folder };
    const n = begin(files ? `Uploading ${plural(files.length, 'file', 'files')}…` : 'Uploading…');
    const r = await api.project
      .mediaHostUpload({ id: connection.id, folder, ...(files ? { files } : {}) }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    end(n);
    if (!r.ok) {
      if (!('canceled' in r && r.canceled)) toast(r.message, 'error');
      return;
    }
    const failed = r.results.filter((x) => !x.ok);
    const done = r.results.length - failed.length;
    if (failed.length)
      toast(
        [
          done ? `${plural(done, 'file was', 'files were')} uploaded.` : '',
          ...failed.slice(0, 3).map((x) => ('message' in x ? x.message : '')),
          failed.length > 3 ? `${failed.length - 3} more could not be uploaded.` : ''
        ]
          .filter(Boolean)
          .join(' '),
        'error'
      );
    else if (done) toast(`${plural(done, 'file', 'files')} uploaded to ${connection.label}.`);
    after(at);
  };

  /** Whether edit `n` is still the one shown, read as the state is now. */
  const makingNow = useRef(making);
  makingNow.current = making;
  const renamingNow = useRef(renaming);
  renamingNow.current = renaming;
  // Once this view is gone (another source shown), a failure can only be said as a toast.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const makeFolder = async (edit: number, name: string) => {
    if (sending.current.has(edit)) return;
    const problem = mediaHostNameProblem(name);
    if (problem) return setMaking({ n: edit, problem });
    const at = { opening, id: connection.id, folder };
    const n = begin('Making the folder…');
    sending.current.add(edit);
    const r = await api.project
      .mediaHostCreateFolder({ id: connection.id, folder, name }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    sending.current.delete(edit);
    end(n);
    const mine = (m: typeof making) => m?.n === edit;
    if (!r.ok) {
      // Said where it was typed while that is still open here; otherwise said all the same.
      if (!shown.current || !here(at) || !mine(makingNow.current)) return toast(r.message, 'error');
      return setMaking((m) => (mine(m) ? { n: edit, problem: r.message } : m));
    }
    setMaking((m) => (mine(m) ? null : m));
    after(at);
  };

  const rename = async (file: MediaHostFile, edit: number, name: string) => {
    const mine = (e: typeof renaming) => e?.n === edit;
    if (sending.current.has(edit)) return;
    if (name === file.name) return setRenaming((e) => (mine(e) ? null : e));
    const problem = mediaHostNameProblem(name);
    if (problem) return setRenaming({ key: file.key, n: edit, problem });
    const at = { opening, id: connection.id, folder };
    const n = begin(`Renaming ${file.name}…`);
    sending.current.add(edit);
    const r = await api.project
      .mediaHostRename({ id: connection.id, key: file.key, name }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    sending.current.delete(edit);
    end(n);
    if (r.ok) setRenaming((e) => (mine(e) ? null : e));
    else if (shown.current && here(at) && mine(renamingNow.current))
      setRenaming((e) => (mine(e) ? { key: file.key, n: edit, problem: r.message } : e));
    else toast(r.message, 'error');
    // Listed again either way: a rename that copied but could not remove the old name leaves both.
    after(at);
  };

  const replace = async (file: MediaHostFile) => {
    const at = { opening, id: connection.id, folder };
    const n = begin(`Replacing ${file.name}…`);
    const r = await api.project
      .mediaHostReplace({ id: connection.id, key: file.key }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    end(n);
    if (!r.ok) {
      if (r.message !== 'Canceled.') toast(r.message, 'error');
      return;
    }
    toast(`${file.name} was replaced. Its address is the same, so pages using it show the new file.`);
    after(at);
  };

  const remove = async (file: MediaHostFile) => {
    const at = { opening, id: connection.id, folder };
    const ok = await confirmDialog({
      title: 'Delete this file?',
      body: `It’s removed from ${connection.label}.`,
      subject: file.name,
      confirmLabel: 'Delete',
      tone: 'danger',
      icon: 'delete',
      details: [
        { kind: 'lose', text: 'Pages that use its address can no longer show it.' },
        { kind: 'final', text: 'This can’t be undone.' }
      ]
    });
    if (!ok || !here({ opening: at.opening, id: at.id })) return;
    const n = begin(`Deleting ${file.name}…`);
    const r = await api.project
      .mediaHostDelete({ id: connection.id, key: file.key }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    end(n);
    if (!r.ok) toast(r.message, 'error');
    after(at);
  };

  const disconnect = async () => {
    const ok = await confirmDialog({
      title: 'Remove this connector?',
      body: 'This project stops showing the bucket or zone in Assets.',
      subject: connection.label,
      confirmLabel: 'Remove connector',
      tone: 'caution',
      icon: 'delete',
      details: [
        { kind: 'keep', text: 'Every file stays where it is, and pages using their addresses keep working.' },
        { kind: 'undo', text: 'Add the connector again to manage the files here.' }
      ]
    });
    if (!ok || !here({ opening, id: connection.id })) return;
    const r = await api.project
      .mediaHostRemove({ id: connection.id }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    if (!r.ok) return toast(r.message, 'error');
    onRemoved?.({ opening, id: connection.id, label: connection.label });
  };

  const copyAddress = (file: MediaHostFile) => {
    if (!file.url) return;
    void (navigator.clipboard?.writeText(file.url) ?? Promise.reject(new Error('No clipboard'))).then(
      () => toast(`The address of ${file.name} was copied.`),
      () => toast('The address couldn’t be copied.', 'error')
    );
  };

  const fileMenu = (file: MediaHostFile, el: HTMLElement) => {
    const noAddress = file.url ? undefined : NO_PUBLIC_ADDRESS;
    const items: MenuItem[] = [
      ...(mediaHostPreviewKind(file.name) ? [{ label: 'Preview', icon: <Eye />, onSelect: () => setPreviewing(file) }] : []),
      { label: 'Copy public address', icon: <Copy />, disabled: !file.url, description: noAddress, onSelect: () => copyAddress(file) },
      {
        label: 'Open in browser',
        icon: <ExternalLink />,
        disabled: !file.url,
        description: noAddress,
        onSelect: () => file.url && void api.app.openExternal(file.url)
      },
      ...(manage
        ? [
            { separator: true },
            {
              label: 'Rename',
              icon: <PencilLine />,
              disabled: !!readOnly,
              description: readOnly ?? 'Its address changes: pages using the old one stop showing it.',
              onSelect: () => setRenaming({ key: file.key, n: ++counter.current, problem: null })
            },
            {
              label: 'Replace…',
              icon: <Replace />,
              disabled: !!readOnly,
              description: readOnly ?? 'With another file of its type, at the same address.',
              onSelect: () => void replace(file)
            },
            { separator: true },
            {
              label: 'Delete…',
              icon: <Trash2 />,
              danger: true,
              disabled: !!readOnly,
              description: readOnly ?? undefined,
              onSelect: () => void remove(file)
            }
          ]
        : [])
    ];
    menu.openAt(el, items, `${file.name} actions`);
  };

  const hostMenu = (el: HTMLElement) =>
    menu.openAt(
      el,
      [
        { label: 'Refresh', icon: <RefreshCw />, onSelect: () => load(folder) },
        { separator: true },
        {
          label: 'Remove connector…',
          icon: <Unplug />,
          danger: true,
          disabled: !!readOnly,
          description: readOnly ?? undefined,
          onSelect: () => void disconnect()
        }
      ],
      `${connection.label} actions`
    );

  // Files dropped anywhere on the host upload into the folder shown.
  // Only files over the host itself: a dialog opened from it (a preview) is portalled elsewhere in the page, but React
  // still bubbles its events here, and a file dropped on a preview is no upload.
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files') && e.currentTarget.contains(e.target as Node);
  const dropProps = changeable
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current++;
          setOver(true);
        },
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        },
        onDragLeave: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (!depth.current) setOver(false);
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          depth.current = 0;
          setOver(false);
          void upload([...e.dataTransfer.files]);
        }
      }
    : {};

  const crumbs = folderCrumbs(folder);
  const list = listing?.ok ? listing : null;
  let body: ReactNode;
  if (!listing) body = <p className="mh-note">{loading ? <Spinner /> : null}</p>;
  else if (!listing.ok)
    body = (
      <div className="mh-note" role="alert">
        <p>{listing.message}</p>
        <button type="button" className="btn btn-sm" onClick={() => load(folder)}>
          Try again
        </button>
      </div>
    );
  else if (!list!.folders.length && !list!.files.length && !making)
    body = (
      <p className="mh-note" data-testid="mh-empty">
        {folder ? 'This folder is empty.' : `${connection.label} is empty.`}
        {changeable ? ' Upload files, or drop them here.' : ''}
      </p>
    );
  else
    body = (
      <ul className="mh-list" aria-label={`Files in ${crumbs.at(-1)?.name ?? connection.label}`} data-testid="mh-list">
        {making && (
          <li className="mh-row mh-editing">
            <Folder aria-hidden="true" />
            <NameInput
              label="New folder name"
              start=""
              problem={making.problem}
              onDone={(name) => (name === null ? setMaking(null) : void makeFolder(making.n, name))}
            />
          </li>
        )}
        {list!.folders.map((f) => (
          <li key={f.key} className="mh-row">
            <button type="button" className="mh-open" onClick={() => setFolder(f.key)} data-testid="mh-folder">
              <Folder aria-hidden="true" />
              <span className="mh-name">{f.name}</span>
            </button>
          </li>
        ))}
        {list!.files.map((f) => {
          const kind = mediaHostPreviewKind(f.name);
          const Icon = kind ? KIND_ICONS[kind] : FileIcon;
          if (renaming?.key === f.key)
            return (
              <li key={f.key} className="mh-row mh-editing">
                <Icon aria-hidden="true" />
                <NameInput
                  label={`New name for ${f.name}`}
                  start={f.name}
                  problem={renaming.problem}
                  onDone={(name) => (name === null ? setRenaming(null) : void rename(f, renaming.n, name))}
                />
              </li>
            );
          const problem = pick ? hostedPickProblem(f, pick.kind) : null;
          return (
            <li key={f.key} className="mh-row" data-testid="mh-file">
              <button
                type="button"
                className="mh-open"
                // Managing, the file opens in its preview; picking, it is used, once it is one the field plays.
                onClick={() => (pick ? !problem && pick.onPick(f) : kind && setPreviewing(f))}
                aria-disabled={(pick ? !!problem : !kind) || undefined}
              >
                <Icon aria-hidden="true" />
                <span className="mh-name">{f.name}</span>
                <Facts className="mh-facts">{pick && problem ? [problem] : facts(f)}</Facts>
              </button>
              {pick && kind && (
                <Tooltip label="Preview">
                  <button type="button" className="icon-btn sm" aria-label={`Preview ${f.name}`} onClick={() => setPreviewing(f)}>
                    <Eye />
                  </button>
                </Tooltip>
              )}
              {pick ? (
                <button type="button" className="btn btn-sm" disabled={!!problem} onClick={() => pick.onPick(f)} data-testid="mh-use">
                  Use
                </button>
              ) : (
                <Tooltip label="Actions">
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Actions for ${f.name}`}
                    {...menu.triggerProps(f.key)}
                    onClick={(e) => fileMenu(f, e.currentTarget)}
                    data-testid="mh-file-menu"
                  >
                    <MoreHorizontal />
                  </button>
                </Tooltip>
              )}
            </li>
          );
        })}
      </ul>
    );

  return (
    <div className={`mh-host${over ? ' over' : ''}`} {...dropProps} data-testid="mh-host">
      <div className="mh-tools">
        <nav className="mh-crumbs" aria-label="Folders">
          <ol>
            <li>
              <button type="button" className="link-btn" onClick={() => setFolder('')} aria-current={folder ? undefined : 'location'}>
                {connection.label}
              </button>
            </li>
            {crumbs.map((c, i) => (
              <li key={c.key}>
                <ChevronRight aria-hidden="true" />
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setFolder(c.key)}
                  aria-current={i === crumbs.length - 1 ? 'location' : undefined}
                >
                  {c.name}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        {manage && (
          <>
            <Tooltip label="New folder" state={readOnly ?? undefined}>
              <button
                type="button"
                className="icon-btn md"
                aria-label="New folder"
                disabled={!changeable || !list}
                onClick={() => setMaking({ n: ++counter.current, problem: null })}
                data-testid="mh-new-folder"
              >
                <FolderPlus />
              </button>
            </Tooltip>
            <Tooltip label="Upload" state={readOnly ?? 'Choose up to 100 files, or drop them here'}>
              <button
                type="button"
                className="icon-btn md"
                aria-label="Upload"
                disabled={!changeable || !!working}
                onClick={() => void upload()}
                data-testid="mh-upload"
              >
                <Upload />
              </button>
            </Tooltip>
            <Tooltip label="More">
              <button
                type="button"
                className="icon-btn md"
                aria-label={`More for ${connection.label}`}
                {...menu.triggerProps('host')}
                onClick={(e) => hostMenu(e.currentTarget)}
                data-testid="mh-host-menu"
              >
                <MoreHorizontal />
              </button>
            </Tooltip>
          </>
        )}
        {pick && (
          <Tooltip label="Refresh">
            <button type="button" className="icon-btn md" aria-label="Refresh" onClick={() => load(folder)}>
              <RefreshCw />
            </button>
          </Tooltip>
        )}
      </div>
      {(working || (loading && listing)) && (
        <p className="mh-working" role="status">
          <Spinner decorative /> {working?.text ?? 'Loading…'}
        </p>
      )}
      <div className="mh-body">{body}</div>
      {list?.truncated && (
        <p className="mh-note mh-cut" data-testid="mh-truncated">
          Showing the first {(list.folders.length + list.files.length).toLocaleString()} items of this folder. Open a folder inside it, or
          use the host’s own dashboard to see the rest.
        </p>
      )}
      {over && (
        <div className="asset-drop-overlay" aria-hidden="true">
          <div>
            <Upload />
            <b>Drop to upload</b>
            <span>Up to 100 files, into {crumbs.at(-1)?.name ?? connection.label}</span>
          </div>
        </div>
      )}
      {menu.node}
      {previewing && <HostedPreview opening={opening} connection={connection} file={previewing} onClose={() => setPreviewing(null)} />}
    </div>
  );
}

/** A name typed in place: Enter keeps it, Escape leaves it as it was, and so does leaving it unchanged. */
function NameInput({
  label,
  start,
  problem,
  onDone
}: {
  label: string;
  start: string;
  problem: string | null;
  onDone: (name: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // The name before its extension is selected, as a file manager does.
    const dot = start.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : start.length);
  }, [start]);
  const id = `mh-name-${label.replace(/\W+/g, '-')}`;
  return (
    <span className="mh-name-edit">
      <input
        ref={ref}
        className="input sm"
        aria-label={label}
        defaultValue={start}
        aria-invalid={!!problem || undefined}
        aria-describedby={problem ? id : undefined}
        data-testid="mh-name-input"
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onDone(e.currentTarget.value.trim() === '' && !start ? null : e.currentTarget.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDone(null);
          }
        }}
        onBlur={(e) => {
          const v = e.currentTarget.value;
          if (v === start || (!start && !v.trim())) onDone(null);
        }}
      />
      {problem && (
        <span className="field-error" id={id} role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}
