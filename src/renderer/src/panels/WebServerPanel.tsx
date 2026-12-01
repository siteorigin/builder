/**
 * The author's own web server on the Publish to web tab (#2659): a folder reached over SFTP or FTPS, chosen with its
 * server, user name, password or private key, the folder, and the Public URL visitors reach it at. The password or key
 * goes to the main process once, as the target is saved, and is never shown again or sent back: the panel keeps it
 * only while it is being typed. Once the target is saved, Site details › Public URL is set to the address given, as an
 * edit that can be undone, so the website is built for where it is served; a save that is refused changes neither. Publishing, the server's identity to accept, a website
 * already in the folder, and the receipt are the shell's (PublishPanel).
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, Server } from 'lucide-react';
import { WEB_SERVER_DEFAULT_PORTS, WEB_SERVER_PROTOCOL_LABELS, type WebServerBindingRequest, type WebServerProtocol } from '@shared/hosting';
import { checkPublicUrl } from '@shared/public-url';
import { api, applyOps, getState, useStore } from '../store';
import { Segmented, Spinner } from '../components/ui';
import { HostMark } from '../components/HostMark';
import type { HostPanelProps } from './PublishPanel';
import './WebServerPanel.css';

/** What the form holds: the password, key and passphrase only until it is saved. */
interface Draft {
  protocol: WebServerProtocol;
  host: string;
  port: string;
  username: string;
  folder: string;
  publicUrl: string;
  auth: 'password' | 'key';
  password: string;
  privateKey: string;
  passphrase: string;
}

/** A subfolder of `folder` to try a new site in, beside the one there, and its address under `url`. */
export function subfolderOf(folder: string, url: string, name = 'new-site'): { folder: string; publicUrl: string } {
  const base = folder === '.' ? '' : folder === '/' ? '/' : folder.replace(/\/+$/, '');
  return { folder: base === '/' ? `/${name}` : base ? `${base}/${name}` : name, publicUrl: `${url.replace(/\/+$/, '')}/${name}` };
}

export function WebServerPanel({ binding, mode, disabled, refresh, hold, setWorking, subfolder, subfolderTaken }: HostPanelProps) {
  const ids = useId();
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const siteUrl = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  const server = binding?.server ?? null;
  const fresh = (): Draft => ({
    protocol: server?.protocol ?? 'sftp',
    host: server?.host ?? '',
    port: server ? String(server.port) : '',
    username: server?.username ?? '',
    folder: server ? (server.folder === '.' ? '' : server.folder) : 'public_html',
    publicUrl: server?.publicUrl ?? (checkPublicUrl(siteUrl).ok ? siteUrl : ''),
    auth: server?.auth ?? 'password',
    password: '',
    privateKey: '',
    passphrase: ''
  });
  const [editing, setEditing] = useState(!server);
  const [draft, setDraft] = useState<Draft>(fresh);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const mounted = useRef(true);
  const hostRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // A target chosen or changed elsewhere (another window, a folder adopted) is shown as it is now.
  const boundKey = server ? `${binding!.id}:${server.trustedFingerprint ?? ''}` : '';
  useEffect(() => {
    if (!server) return setEditing(true);
    setEditing(false);
    setDraft(fresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundKey]);
  // Asked to try the site in a subfolder first (an old site is in the folder): the form opens on one, to confirm.
  // Taken once, whether the panel was showing when it was asked or opens for it.
  useEffect(() => {
    if (!subfolder || !server) return;
    subfolderTaken?.();
    setDraft({ ...fresh(), ...subfolderOf(server.folder, server.publicUrl) });
    setEditing(true);
    setProblem('');
    setNote('Choose a subfolder the old site doesn’t use, and the address it is reached at. Then publish to try the new site there.');
    requestAnimationFrame(() => folderRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subfolder]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value, ...(key === 'protocol' && value === 'ftps' ? { auth: 'password' as const } : {}) }));
  const off = disabled || saving || readOnly;
  const keepsCredential = !!server && draft.auth === server.auth && draft.protocol === server.protocol && draft.host.trim().toLowerCase() === server.host && (draft.port.trim() || String(WEB_SERVER_DEFAULT_PORTS[draft.protocol])) === String(server.port) && draft.username === server.username;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (off) return;
    // The project the form was saved in: an answer that comes once another is open changes nothing of that one.
    const opening = getState().snapshot?.workspaceKey;
    const url = checkPublicUrl(draft.publicUrl);
    if (!url.ok || !url.url) return setProblem(url.ok ? 'Enter the address visitors reach the folder at, starting with https://.' : url.message);
    const port = draft.port.trim() ? Number(draft.port.trim()) : undefined;
    const request: WebServerBindingRequest = {
      protocol: draft.protocol,
      host: draft.host,
      ...(port !== undefined ? { port } : {}),
      username: draft.username.trim(),
      folder: draft.folder,
      publicUrl: url.url,
      auth: draft.auth,
      ...(draft.auth === 'password' ? (draft.password ? { password: draft.password } : {}) : draft.privateKey ? { privateKey: draft.privateKey, ...(draft.passphrase ? { passphrase: draft.passphrase } : {}) } : {})
    };
    const release = hold();
    // Web server stays the host shown until the save lands, so what it comes to (or why it failed) is said.
    setWorking(true);
    setSaving(true);
    setProblem('');
    setNote('');
    try {
      const r = await api.project.hostingSetWebServer(request);
      if (!r.ok) return void (mounted.current && setProblem(r.message));
      // Saved: the password or key is the main process's alone now.
      if (mounted.current) {
        setDraft((d) => ({ ...d, password: '', privateKey: '', passphrase: '' }));
        setEditing(false);
      }
      // The website is built for where it is served: Site details › Public URL follows the address the target was saved
      // with, as an edit. One that can't be made is said; the publish then stops until they match.
      const own = checkPublicUrl(siteUrl);
      if ((!own.ok || own.url !== url.url) && getState().snapshot?.workspaceKey === opening) {
        const done = await applyOps([{ type: 'site.update', baseUrl: url.url }], 'Set the Public URL');
        if (mounted.current)
          setNote(
            !done
              ? `The web server was saved, but Site details › Public URL could not be set to ${url.url}. Set it there before publishing.`
              : own.ok && own.url
                ? `Site details › Public URL is now ${url.url} (it was ${own.url}). Undo puts it back.`
                : `Site details › Public URL is now ${url.url}.`
          );
      }
      await refresh();
    } catch (x) {
      if (mounted.current) setProblem((x as Error).message || 'The web server could not be saved.');
    } finally {
      release();
      setWorking(false);
      if (mounted.current) setSaving(false);
    }
  };

  const shownProblem = problem ? (
    <p className="web-server-problem" id={`${ids}-problem`} role="alert">
      <CircleAlert size={13} aria-hidden /> <span>{problem}</span>
    </p>
  ) : null;

  return (
    <div className="web-server-host" role="group" aria-labelledby={`${ids}-title`} data-testid="web-server-host">
      <div className="web-server-head">
        <HostMark provider="web-server" decorative className="host-panel-mark" />
        <span className="web-server-head-text">
          <strong id={`${ids}-title`}>Your web server</strong>
          <span>{server ? `${WEB_SERVER_PROTOCOL_LABELS[server.protocol]} to ${server.username}@${server.host}${server.port === WEB_SERVER_DEFAULT_PORTS[server.protocol] ? '' : `:${server.port}`}, folder ${server.folder}` : 'Hosting you already have, such as cPanel, reached over SFTP or FTPS.'}</span>
        </span>
        {server && !editing && (
          <button type="button" className="btn btn-sm" aria-disabled={off || undefined} onClick={() => !off && (setDraft(fresh()), setEditing(true), setNote(''), requestAnimationFrame(() => hostRef.current?.focus()))}>
            Change
          </button>
        )}
      </div>
      {mode === 'full' && <p className="web-server-note">A web server takes a static site from SiteOrigin Builder. Choose Static site above to publish there.</p>}
      {note && (
        <p className="web-server-note" role="status" data-testid="web-server-note">
          {note}
        </p>
      )}
      {editing && mode === 'static' && (
        <form className="web-server-form" onSubmit={(e) => void save(e)} noValidate data-testid="web-server-form">
          <div className="field">
            <span className="field-label" id={`${ids}-protocol`}>
              Connect with
            </span>
            <Segmented
              radio
              labelledBy={`${ids}-protocol`}
              value={draft.protocol}
              onChange={(v) => !off && set('protocol', v)}
              options={[
                { value: 'sftp', label: 'SFTP' },
                { value: 'ftps', label: 'FTPS' }
              ]}
            />
            <span className="field-hint">FTPS is FTP with encryption, which cPanel hosting usually offers. SFTP needs SSH turned on. Plain FTP isn’t used: it sends the password unencrypted.</span>
          </div>
          <div className="web-server-row">
            <div className="field web-server-grow">
              <label htmlFor={`${ids}-host`}>Server</label>
              <input ref={hostRef} id={`${ids}-host`} className="input" autoComplete="off" spellCheck={false} placeholder="ftp.example.com" value={draft.host} readOnly={off} onChange={(e) => set('host', e.target.value)} />
            </div>
            <div className="field web-server-port">
              <label htmlFor={`${ids}-port`}>Port</label>
              <input id={`${ids}-port`} className="input" inputMode="numeric" autoComplete="off" placeholder={String(WEB_SERVER_DEFAULT_PORTS[draft.protocol])} value={draft.port} readOnly={off} onChange={(e) => set('port', e.target.value.replace(/[^\d]/g, '').slice(0, 5))} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${ids}-user`}>User name</label>
            <input id={`${ids}-user`} className="input" autoComplete="off" spellCheck={false} value={draft.username} readOnly={off} onChange={(e) => set('username', e.target.value)} />
          </div>
          {draft.protocol === 'sftp' && (
            <div className="field">
              <span className="field-label" id={`${ids}-auth`}>
                Sign in with
              </span>
              <Segmented
                radio
                labelledBy={`${ids}-auth`}
                value={draft.auth}
                onChange={(v) => !off && set('auth', v)}
                options={[
                  { value: 'password', label: 'Password' },
                  { value: 'key', label: 'Private key' }
                ]}
              />
            </div>
          )}
          {draft.auth === 'password' ? (
            <div className="field">
              <label htmlFor={`${ids}-password`}>Password</label>
              <input id={`${ids}-password`} className="input" type="password" autoComplete="off" spellCheck={false} value={draft.password} readOnly={off} placeholder={keepsCredential ? 'Saved: leave empty to keep it' : ''} onChange={(e) => set('password', e.target.value)} />
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor={`${ids}-key`}>Private key</label>
                <textarea id={`${ids}-key`} className="input web-server-key" autoComplete="off" spellCheck={false} rows={4} value={draft.privateKey} readOnly={off} placeholder={keepsCredential ? 'Saved: leave empty to keep it' : '-----BEGIN OPENSSH PRIVATE KEY-----'} onChange={(e) => set('privateKey', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor={`${ids}-passphrase`}>Passphrase (if the key has one)</label>
                <input id={`${ids}-passphrase`} className="input" type="password" autoComplete="off" spellCheck={false} value={draft.passphrase} readOnly={off} onChange={(e) => set('passphrase', e.target.value)} />
              </div>
            </>
          )}
          <span className="field-hint">Kept on this computer, outside the project, for this folder alone. It is never shown again.</span>
          <div className="field">
            <label htmlFor={`${ids}-folder`}>Folder</label>
            <input ref={folderRef} id={`${ids}-folder`} className="input" autoComplete="off" spellCheck={false} placeholder="public_html" value={draft.folder} readOnly={off} onChange={(e) => set('folder', e.target.value)} />
            <span className="field-hint">Where the website is served from, usually public_html. Builder only ever deletes files it put there.</span>
          </div>
          <div className="field">
            <label htmlFor={`${ids}-url`}>Public URL</label>
            <input id={`${ids}-url`} className="input" type="url" autoComplete="off" spellCheck={false} placeholder="https://example.com" value={draft.publicUrl} readOnly={off} onChange={(e) => set('publicUrl', e.target.value)} />
            <span className="field-hint">The address visitors reach that folder at. Site details › Public URL is set to it.</span>
          </div>
          <div className="web-server-actions">
            <button type="submit" className="btn btn-sm btn-primary" aria-disabled={off || undefined} aria-describedby={problem ? `${ids}-problem` : undefined}>
              <Server size={13} aria-hidden /> {server ? 'Save changes' : 'Use this server'}
            </button>
            {server && (
              <button type="button" className="btn btn-sm" aria-disabled={saving || undefined} onClick={() => !saving && (setEditing(false), setDraft(fresh()), setProblem(''), setNote(''))}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {shownProblem}
      <span className="web-server-status" role="status">
        {saving && (
          <>
            <Spinner decorative /> Saving the web server…
          </>
        )}
      </span>
    </div>
  );
}
