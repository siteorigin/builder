/**
 * The author's own web server on the Publish to web tab (#2659, #2660): a folder reached over SFTP or FTPS, chosen with
 * its server, user name, password or private key, the folder (picked from the server's own folders, starting at the
 * account's home, with public_html suggested), and the Public URL visitors reach it at. The server's identity is asked
 * about at its first connection, browsing or Test and connect, and the identity accepted is kept with the target. Test
 * and connect (#3161) signs in and checks the folder takes files before anything is saved, so a refused password or a
 * folder that isn't there is said under the button rather than at the first publish; a folder whose parent is there is
 * offered to be made (#3293). The password or key
 * goes to the main process once, as the target is saved, and is never shown again or sent back: the panel keeps it
 * only while it is being typed. Once the target is saved, Site details › Public URL is set to the address given, as an
 * edit that can be undone, so the website is built for where it is served; a save that is refused changes neither. Publishing, the server's identity to accept, a website
 * already in the folder, and the receipt are the shell's (PublishPanel). Test and connect also finds out what the
 * server can run (#3336): the host report it gives is kept as the target is saved (WebServerHostReport), and offered
 * here while the form is shown with the saved target, and on the target's card once where it publishes is settled.
 *
 * A site with a server goes to a Node.js app the author set up in cPanel's Setup Node.js App (#3339), or one the first
 * publish sets up over SSH where the server's Node.js selector can (#3341): the form asks for the app's folder (its
 * Application root) and the address it is reached at, says how cPanel must start it, and never offers to make the
 * folder, which cPanel or the first publish makes with the app. Each way of publishing keeps its own target; the other
 * way's server and sign-in fill in a new one's form.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, CircleAlert, Folder, FolderOpen, FolderPlus, Server, ShieldCheck } from 'lucide-react';
import { WEB_SERVER_DEFAULT_PORTS, WEB_SERVER_PROTOCOL_LABELS, webServerHost, webServerPortField, webServerPortOnProtocol, webServerPublicUrl, type WebServerBindingRequest, type WebServerBrowseRequest, type WebServerIdentityShown, type WebServerProtocol } from '@shared/hosting';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { WEB_SERVER_STARTUP_FILE, webServerAppSetupValues, webServerNodeUnavailableMessage } from '@shared/web-server-app';
import { checkPublicUrl, checkSiteUrl } from '@shared/public-url';
import { api, applyOps, getState, useStore } from '../store';
import { Segmented, Spinner } from '../components/ui';
import { HostMark } from '../components/HostMark';
import type { HostPanelProps } from './PublishPanel';
import { Tooltip } from '../components/Tooltip';
import { rememberHostReport, rememberNodeApps, useNodeAppsUnavailable, WebServerHostReport } from './WebServerHostReport';
import { WebServerAppSetupSteps } from './WebServerAppSetup';
import './WebServerPanel.css';

/** What the form holds: the password, key and passphrase only until it is saved. */
interface Draft {
  protocol: WebServerProtocol;
  host: string;
  port: string;
  username: string;
  folder: string;
  /** A full site's: its app's folder as cPanel names it, when the connection sees it as another (an FTP account limited to it); empty, the folder. */
  appRoot: string;
  publicUrl: string;
  auth: 'password' | 'key';
  password: string;
  privateKey: string;
  passphrase: string;
}

/** The fields that say which server, and who signs in there: a change to any of them makes a browse under way stale. */
const CONNECTION_FIELDS: ReadonlyArray<keyof Draft> = ['protocol', 'host', 'port', 'username', 'auth', 'password', 'privateKey', 'passphrase'];

/** The folder the website is served from on cPanel hosting, suggested when the account's home has it. */
export const SUGGESTED_FOLDER = 'public_html';

/** The folder above `dir`, as the target writes folders (`.` the account's home); null at the top. */
export function parentFolder(dir: string): string | null {
  if (dir === '.' || dir === '/') return null;
  const at = dir.lastIndexOf('/');
  if (at < 0) return '.';
  return at === 0 ? '/' : dir.slice(0, at);
}

/** Folder `name` in `dir`. */
export const childFolder = (dir: string, name: string): string => (dir === '.' ? name : dir === '/' ? `/${name}` : `${dir}/${name}`);

/** Where `dir` is, as the author reads it: from the account's home, or as it is for an absolute folder. */
export const folderTrail = (dir: string): string => (dir === '.' ? 'Home' : dir.startsWith('/') ? dir : `Home / ${dir.split('/').join(' / ')}`);

/** What browsing the server's folders is showing. */
type Browse =
  | { status: 'loading'; directory: string }
  | { status: 'list'; directory: string; folders: string[]; truncated: boolean }
  | { status: 'trust'; directory: string; identity: WebServerIdentityShown; message: string }
  | { status: 'error'; directory: string; message: string };

/** A subfolder of `folder` to try a new site in, beside the one there, and its address under `url`. */
export function subfolderOf(folder: string, url: string, name = 'new-site'): { folder: string; publicUrl: string } {
  const base = folder === '.' ? '' : folder === '/' ? '/' : folder.replace(/\/+$/, '');
  return { folder: base === '/' ? `/${name}` : base ? `${base}/${name}` : name, publicUrl: `${url.replace(/\/+$/, '')}/${name}` };
}

/** A full site's app folder as cPanel names it, as the form holds it (#3343): given apart, or else the folder the connection sees. */
const appRootOf = (d: Pick<Draft, 'folder' | 'appRoot'>): string => (d.appRoot.trim() || d.folder.trim()).replace(/\/+$/, '');

export function WebServerPanel({ binding, bindings, mode, disabled, refresh, hold, setWorking, subfolder, subfolderTaken }: HostPanelProps) {
  const ids = useId();
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const siteUrl = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  // This way of publishing's own target (a static site's folder, or a full site's Node.js app, #3339): never the other way's.
  const own = bindings[mode] ?? (binding?.mode === mode ? binding : null);
  const server = own?.server ?? null;
  // The other way's server and sign-in, which a new target here starts from: the same account usually has both.
  const kin = server ? null : (bindings[mode === 'full' ? 'static' : 'full']?.server ?? null);
  const known = server ?? kin;
  const app = mode === 'full';
  const fresh = (): Draft => ({
    protocol: known?.protocol ?? 'ftps',
    host: known?.host ?? '',
    // A default port is left empty, to follow the protocol (#3288).
    port: known ? webServerPortField(known.protocol, known.port) : '',
    username: known?.username ?? '',
    // A new target's folder is chosen (Browse…) or typed: none is assumed, as not every host serves from public_html.
    folder: server ? (server.folder === '.' ? '' : server.folder) : '',
    appRoot: own?.app && own.app.root !== server?.folder ? own.app.root : '',
    publicUrl: server?.publicUrl ?? (checkPublicUrl(siteUrl).ok ? siteUrl : ''),
    auth: known?.auth ?? 'password',
    password: '',
    privateKey: '',
    passphrase: ''
  });
  const [editing, setEditing] = useState(!server);
  const [draft, setDraft] = useState<Draft>(fresh);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [browse, setBrowse] = useState<Browse | null>(null);
  /** The identity the author accepted, browsing or testing, for the server it was shown by: sent with the save to be kept. */
  const [accepted, setAccepted] = useState<{ endpoint: string; fingerprint: string } | null>(null);
  /**
   * The identity Test and connect was shown, for the author's word before it signs in (#3161); `make`, the account and
   * folder (folderKey) the author had asked to be made when it was shown.
   */
  const [challenge, setChallenge] = useState<{ endpoint: string; identity: WebServerIdentityShown; message: string; make?: string } | null>(null);
  /** The folder Test and connect found missing and can make (#3293), for the account and folder it was said of. */
  const [offer, setOffer] = useState<{ endpoint: string; username: string; folder: string; message: string } | null>(null);
  /**
   * The folder a subfolder is asked for in, beside a website already there (#2659): a new folder in it is made by Test
   * and connect (#3161). Any other folder that isn't on the server is asked about first (`offer`), as it may be a slip.
   */
  const [newIn, setNewIn] = useState<string | null>(null);
  /** Counts each browse, and each change that makes one under way stale: only the latest one's answer is shown. */
  const browseGen = useRef(0);
  const mounted = useRef(true);
  const hostRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // A target chosen or changed elsewhere (another window, a folder adopted) is shown as it is now; so is the other way's.
  const boundKey = `${mode}:${server ? `${own!.id}:${server.protocol}:${server.port}:${server.auth}:${server.trustedFingerprint ?? ''}` : ''}`;
  /** The way of publishing the form was last shown for. */
  const shownMode = useRef(mode);
  useEffect(() => {
    closeBrowse();
    setAccepted(null);
    setOffer(null);
    setNewIn(null);
    // Another way of publishing (#3339): its own target's form, never what was typed or said for the other way's.
    const otherWay = shownMode.current !== mode;
    shownMode.current = mode;
    if (otherWay) {
      setChallenge(null);
      setProblem('');
      setNote('');
    }
    if (!server) {
      if (otherWay) setDraft(fresh());
      return setEditing(true);
    }
    setEditing(false);
    setDraft(fresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundKey]);
  // Asked to try the site in a subfolder first (an old site is in the folder): the form opens on one, to confirm.
  // Taken once, whether the panel was showing when it was asked or opens for it.
  useEffect(() => {
    // A Node.js app's folder is the app's own: there is no subfolder to try it in.
    if (!subfolder || !server || app) return;
    subfolderTaken?.();
    closeBrowse();
    setDraft({ ...fresh(), ...subfolderOf(server.folder, server.publicUrl) });
    setOffer(null);
    setNewIn(server.folder);
    setEditing(true);
    setProblem('');
    setNote('Choose a subfolder the old site doesn’t use, and the address it is reached at. Save changes makes the subfolder on the server. Then publish to try the new site there.');
    requestAnimationFrame(() => folderRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subfolder]);

  const off = disabled || saving || readOnly;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    // Another server or sign-in: what was being browsed is of the one before. The identity Test and connect was shown is
    // the server's, so it stays asked while the password is corrected, and goes once another server is typed.
    if (CONNECTION_FIELDS.includes(key)) closeBrowse();
    // A missing folder was offered to be made for the server, sign-in and folder as they were.
    if (CONNECTION_FIELDS.includes(key) || key === 'folder') {
      setOffer(null);
      setChallenge((c) => (c?.make ? { ...c, make: undefined } : c));
    }
    setDraft((d) => ({
      ...d,
      [key]: value,
      ...(key === 'protocol' ? { port: webServerPortOnProtocol(d.port, d.protocol, value as WebServerProtocol) } : {}),
      ...(key === 'protocol' && value === 'ftps' ? { auth: 'password' as const } : {})
    }));
  };
  const closeBrowse = () => {
    browseGen.current++;
    setBrowse(null);
  };
  const portOf = (d: Draft) => (d.port.trim() ? Number(d.port.trim()) : WEB_SERVER_DEFAULT_PORTS[d.protocol]);
  const endpointOf = (d: Draft) => `${d.protocol}://${d.host.trim().toLowerCase()}:${portOf(d)}`;
  const folderKey = (d: Draft) => `${d.username.trim()}\n${d.folder.trim()}`;
  const acceptedNow = accepted && accepted.endpoint === endpointOf(draft) ? accepted.fingerprint : undefined;
  /** List `directory` on the server as the form says how to reach it, with the identity the author accepted there. */
  const openFolder = async (directory: string, fingerprint = acceptedNow) => {
    if (off) return;
    // Browsing asks about the server's identity itself: one question at a time.
    setChallenge(null);
    setOffer(null);
    const gen = ++browseGen.current;
    const opening = getState().snapshot?.workspaceKey;
    const d = draft;
    setProblem('');
    setBrowse({ status: 'loading', directory });
    const request: WebServerBrowseRequest = {
      mode,
      protocol: d.protocol,
      host: d.host,
      ...(d.port.trim() ? { port: Number(d.port.trim()) } : {}),
      username: d.username.trim(),
      auth: d.auth,
      ...(d.auth === 'password' ? (d.password ? { password: d.password } : {}) : d.privateKey ? { privateKey: d.privateKey, ...(d.passphrase ? { passphrase: d.passphrase } : {}) } : {}),
      directory,
      ...(fingerprint ? { trustedFingerprint: fingerprint } : {})
    };
    const current = () => mounted.current && gen === browseGen.current && getState().snapshot?.workspaceKey === opening;
    try {
      const r = await api.project.hostingBrowseWebServer(request);
      if (!current()) return;
      if (r.ok) {
        if (fingerprint) setAccepted({ endpoint: endpointOf(d), fingerprint });
        setBrowse({ status: 'list', directory: r.directory, folders: r.folders, truncated: r.truncated });
      } else if (r.code === 'untrusted-server' && 'identity' in r) setBrowse({ status: 'trust', directory, identity: r.identity, message: r.message });
      else setBrowse({ status: 'error', directory, message: r.message });
    } catch (x) {
      if (current()) setBrowse({ status: 'error', directory, message: (x as Error).message || 'The server’s folders could not be listed.' });
    }
  };
  const chooseFolder = (directory: string) => {
    closeBrowse();
    setDraft((d) => ({ ...d, folder: directory }));
    requestAnimationFrame(() => folderRef.current?.focus());
  };
  // The same user on the same server signing in the same way keeps its password or key, over SFTP or FTPS and at any
  // port (#3294): those change only how Builder connects.
  // The other way's is kept for the very same sign-in alone (#3339), as the main process keeps it.
  const keepsCredential = !!known && draft.auth === known.auth && webServerHost(draft.host) === known.host && draft.username.trim() === known.username && (!!server || (draft.protocol === known.protocol && portOf(draft) === known.port));

  /**
   * Test and connect, then save: with `trusted`, the identity the author just accepted for the server it showed; with
   * `make`, the folder it was refused as missing is made first, at the author's word.
   */
  const save = async (e?: FormEvent, trusted?: string, make = false) => {
    e?.preventDefault();
    // A browse on its way may be the one that signs in with the identity just accepted: saved once it answers.
    if (off || browse?.status === 'loading') return;
    setChallenge(null);
    setOffer(null);
    if (!server && !draft.folder.trim()) {
      setProblem(app ? 'Enter the app’s folder, as cPanel’s Setup Node.js App shows its Application root. Browse… lists the folders in your account.' : 'Choose the folder the website goes in. Browse… lists the folders in your account.');
      requestAnimationFrame(() => folderRef.current?.focus());
      return;
    }
    // The project the form was saved in: an answer that comes once another is open changes nothing of that one.
    const opening = getState().snapshot?.workspaceKey;
    const url = checkPublicUrl(draft.publicUrl);
    if (!url.ok || !url.url) return setProblem(url.ok ? `Enter the address visitors reach the ${app ? 'app' : 'folder'} at, starting with https://.` : url.message);
    const port = draft.port.trim() ? Number(draft.port.trim()) : undefined;
    const fingerprint = trusted ?? acceptedNow;
    // A new subfolder of the folder a subfolder was asked for in, on the same server: made when it isn't there.
    // Never an app's: cPanel makes its folder with the app.
    const makeFolder = !app && (make || (!!server && newIn !== null && endpointOf(draft) === endpointOf(fresh()) && draft.username.trim() === server.username && parentFolder(draft.folder.trim().replace(/\/+$/, '')) === newIn));
    const request: WebServerBindingRequest = {
      mode,
      protocol: draft.protocol,
      host: draft.host,
      ...(port !== undefined ? { port } : {}),
      username: draft.username.trim(),
      folder: draft.folder,
      // The app's folder as cPanel names it: the one this connection sees, unless an FTP account limited to it sees it as another (#3343).
      ...(app ? { appRoot: appRootOf(draft) } : {}),
      publicUrl: url.url,
      auth: draft.auth,
      ...(draft.auth === 'password' ? (draft.password ? { password: draft.password } : {}) : draft.privateKey ? { privateKey: draft.privateKey, ...(draft.passphrase ? { passphrase: draft.passphrase } : {}) } : {}),
      ...(fingerprint ? { trustedFingerprint: fingerprint } : {}),
      ...(makeFolder ? { makeFolder: true as const } : {})
    };
    const endpoint = endpointOf(draft);
    closeBrowse();
    const release = hold();
    // Web server stays the host shown until the save lands, so what it comes to (or why it failed) is said.
    setWorking(true);
    setSaving(true);
    setProblem('');
    setNote('');
    try {
      const r = await api.project.hostingSetWebServer(request);
      if (!r.ok) {
        // A server found to run no Node.js apps (#3343): said here while the form names its account, and on the card of a
        // full site's target already there.
        // Said by the form's own note for that account alone, so it goes once another account is typed.
        if ('hostReport' in r) {
          rememberNodeApps({ protocol: request.protocol, host: webServerHost(request.host) ?? request.host, port: request.port ?? WEB_SERVER_DEFAULT_PORTS[request.protocol], username: request.username }, opening, r.hostReport);
          return void refresh();
        }
        if (!mounted.current) return;
        // A server whose identity the author hasn't accepted: nothing was sent to it, and nothing saved.
        if (r.code === 'untrusted-server' && 'identity' in r) return void setChallenge({ endpoint, identity: r.identity, message: r.message, ...(make ? { make: folderKey(draft) } : {}) });
        // The folder isn't there and can be made: asked about, for this account and folder alone.
        // Never an app's folder, which cPanel makes: its message is said as any other.
        if (!app && 'canMakeFolder' in r && getState().snapshot?.workspaceKey === opening) return void setOffer({ endpoint, username: draft.username.trim(), folder: draft.folder.trim(), message: r.message });
        return void setProblem(r.message);
      }
      // What the server can run, for the target saved: shown on its card, whether or not this form is still there.
      rememberHostReport(r.binding, opening, r.hostReport);
      // Saved: the password or key is the main process's alone now.
      if (mounted.current) {
        setDraft((d) => ({ ...d, password: '', privateKey: '', passphrase: '' }));
        setEditing(false);
        setNewIn(null);
        closeBrowse();
      }
      // A website already in the folder is the first publish's to ask about, with what it would replace.
      const existing = r.existingSite ? (app ? ' The app’s folder already holds an app of its own: publishing asks before replacing it.' : ' The folder already holds a website: publishing asks before replacing it, and can try the new site in a subfolder instead.') : '';
      if (existing && mounted.current) setNote(`Connected.${existing}`);
      // The website is built for where it is served: Site details › Public URL follows the address the target was saved
      // with, as an edit. One that can't be made is said; the publish then stops until they match.
      const own = checkSiteUrl(siteUrl);
      if ((!own.ok || own.url !== url.url) && getState().snapshot?.workspaceKey === opening) {
        const done = await applyOps([{ type: 'site.update', baseUrl: url.url }], 'Set the Public URL');
        if (mounted.current)
          setNote(
            (!done
              ? `The web server was saved, but the website’s address could not be set to ${url.url}. Set it under Site details › Public URL before publishing.`
              : own.ok && own.url
                ? `Search and sharing links now use ${url.url} (they used ${own.url}). Undo puts it back.`
                : `Search and sharing links now use ${url.url}.`) + existing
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


  // Shown only while the form names the account and folder it was said of.
  const offered = offer && offer.endpoint === endpointOf(draft) && offer.username === draft.username.trim() && offer.folder === draft.folder.trim() ? offer : null;

  // The app as the form names it (#3343): the values cPanel's Setup Node.js App takes for it, once its folder and address are ones it takes.
  const setupValues = app ? webServerAppSetupValues({ root: appRootOf(draft), startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION }, webServerPublicUrl(draft.publicUrl)) : null;
  // The account the form names, when a host report found it runs no Node.js apps: a site with a server can't go there.
  const noNode = useNodeAppsUnavailable(app && webServerHost(draft.host) && draft.username.trim() ? { protocol: draft.protocol, host: webServerHost(draft.host)!, port: draft.port.trim() ? Number(draft.port.trim()) : WEB_SERVER_DEFAULT_PORTS[draft.protocol], username: draft.username.trim() } : null);

  const shownProblem = problem ? (
    <p className="web-server-problem" id={`${ids}-problem`} role="alert">
      <CircleAlert size={13} aria-hidden /> <span>{problem}</span>
    </p>
  ) : null;

  return (
    <div className="web-server-host" role="group" aria-labelledby={`${ids}-title`} data-testid="web-server-host">
      {/* Before a server is set, the destination's own line above says what it is: the head names one once it is set. */}
      {!server && (
        <strong className="sr-only" id={`${ids}-title`}>
          Your own web server
        </strong>
      )}
      {server && (
        <div className="web-server-head">
          <HostMark provider="web-server" decorative className="host-panel-mark" />
          <span className="web-server-head-text">
            <strong id={`${ids}-title`}>Your own web server</strong>
            <span>{`${WEB_SERVER_PROTOCOL_LABELS[server.protocol]} to ${server.username}@${server.host}${server.port === WEB_SERVER_DEFAULT_PORTS[server.protocol] ? '' : `:${server.port}`}, ${app ? `Node.js app in ${own?.app?.root ?? server.folder}` : `folder ${server.folder}`}`}</span>
          </span>
          {server && !editing && (
            <button type="button" className="btn" aria-disabled={off || undefined} onClick={() => !off && (closeBrowse(), setAccepted(null), setChallenge(null), setOffer(null), setNewIn(null), setDraft(fresh()), setEditing(true), setNote(''), requestAnimationFrame(() => hostRef.current?.focus()))}>
              Change
            </button>
          )}
        </div>
      )}
      {app && !server && !noNode && (
        <p className="web-server-note" data-testid="web-server-app-note">
          A site with a server goes to a Node.js app. Where your account can run commands over SFTP and has CloudLinux’s Node.js selector, Builder sets up the app the first time you publish. Otherwise, set it up first in cPanel’s Setup Node.js App, with Node.js {NODE_SERVER_MIN_VERSION} or newer and its Application startup file set to {WEB_SERVER_STARTUP_FILE}. Builder uploads the site into the app’s folder and restarts the app each time you publish.
        </p>
      )}
      {note && (
        <p className="web-server-note" role="status" data-testid="web-server-note">
          {note}
        </p>
      )}
      {own && !editing && <WebServerHostReport binding={own} />}
      {editing && (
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
            <span className="field-hint">Most cPanel hosting uses FTPS (FTP with encryption): sign in with your cPanel FTP account, on port 21. SFTP needs SSH turned on for the account, usually on port 22. Plain FTP isn’t used: it sends the password unencrypted.</span>
          </div>
          <div className="web-server-row">
            <div className="field web-server-grow">
              <label htmlFor={`${ids}-host`}>Server</label>
              <input ref={hostRef} id={`${ids}-host`} className="input" autoComplete="off" spellCheck={false} placeholder={draft.protocol === 'ftps' ? 'ftp.example.com' : 'example.com'} value={draft.host} readOnly={off} onChange={(e) => set('host', e.target.value)} />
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
          <span className="field-hint">Kept on this computer, outside your website’s files, for this folder alone. It is never shown again.</span>
          <div className="field">
            <label htmlFor={`${ids}-folder`}>{app ? 'App folder' : 'Folder'}</label>
            <div className="web-server-row">
              <input ref={folderRef} id={`${ids}-folder`} className="input web-server-grow" autoComplete="off" spellCheck={false} placeholder={app ? 'apps/mysite' : 'Choose a folder'} value={draft.folder} readOnly={off} onChange={(e) => set('folder', e.target.value)} />
              <button type="button" className="btn" aria-disabled={off || browse?.status === 'loading' || undefined} aria-expanded={!!browse} aria-controls={`${ids}-browser`} onClick={() => (browse ? closeBrowse() : void openFolder('.'))}>
                <FolderOpen size={13} aria-hidden /> {browse ? 'Close folders' : 'Browse…'}
              </button>
            </div>
            <span className="field-hint">
              {app
                ? `The app’s Application root in cPanel’s Setup Node.js App, inside your home folder, or a new folder for Builder to set the app up in. Its Application startup file must be ${WEB_SERVER_STARTUP_FILE}. Browse signs in and lists the folders in your account’s home.`
                : 'Where the website is served from, usually public_html. Browse signs in and lists the folders in your account’s home.'}
            </span>
            {browse && <FolderBrowser id={`${ids}-browser`} browse={browse} off={off} app={app} rootElsewhere={!!draft.appRoot.trim()} open={(dir) => void openFolder(dir)} trust={(fp) => void openFolder(browse.directory, fp)} choose={chooseFolder} close={closeBrowse} />}
          </div>
          {app && (
            <div className="field">
              <label htmlFor={`${ids}-root`}>Application root in cPanel (if different)</label>
              <input id={`${ids}-root`} className="input" autoComplete="off" spellCheck={false} placeholder={draft.folder.trim() || 'apps/mysite'} value={draft.appRoot} readOnly={off} onChange={(e) => set('appRoot', e.target.value)} />
              <span className="field-hint">Leave it empty when you sign in with your cPanel account’s own user name. An FTP account limited to the app’s folder sees that folder as /: enter the Application root cPanel shows for it instead.</span>
            </div>
          )}
          <div className="field">
            <label htmlFor={`${ids}-url`}>Website address</label>
            <input id={`${ids}-url`} className="input" type="url" autoComplete="off" spellCheck={false} placeholder="https://example.com" value={draft.publicUrl} readOnly={off} onChange={(e) => set('publicUrl', e.target.value)} />
            <span className="field-hint">{app ? 'The address visitors reach the app at: its domain and Application URL in cPanel. Search and sharing links use it.' : 'The address visitors reach that folder at. Search and sharing links use it.'}</span>
          </div>
          {/* The app is set up in cPanel before Test and connect finds its folder (#3343): the values it takes, as typed above. */}
          {app && noNode && (
            <p className="web-server-problem" role="alert" data-testid="web-server-app-unavailable">
              <CircleAlert size={13} aria-hidden /> <span>{`${webServerNodeUnavailableMessage(noNode)} ${server ? 'Save changes' : 'Test and connect'} checks it again.`}</span>
            </p>
          )}
          {app && !noNode && setupValues && (
            <div className="web-server-app-setup" data-testid="web-server-app-setup-draft">
              <p>
                <strong>Set up the app in cPanel first.</strong> Then Test and connect finds its folder.
              </p>
              <WebServerAppSetupSteps values={setupValues} />
            </div>
          )}
          <div className="web-server-actions">
            <button type="submit" className="btn btn-primary" aria-disabled={off || browse?.status === 'loading' || undefined} aria-describedby={problem ? `${ids}-problem` : undefined}>
              <Server size={13} aria-hidden /> {saving ? 'Connecting…' : server ? 'Save changes' : 'Test and connect'}
            </button>
            {server && (
              <button type="button" className="btn" aria-disabled={saving || undefined} onClick={() => !saving && (setEditing(false), closeBrowse(), setAccepted(null), setChallenge(null), setOffer(null), setNewIn(null), setDraft(fresh()), setProblem(''), setNote(''))}>
                Cancel
              </button>
            )}
          </div>
          {challenge && challenge.endpoint === endpointOf(draft) && (
            <TrustPrompt
              identity={challenge.identity}
              message={challenge.message}
              off={off}
              trust={() => {
                if (browse?.status === 'loading') return;
                setAccepted({ endpoint: challenge.endpoint, fingerprint: challenge.identity.fingerprint });
                void save(undefined, challenge.identity.fingerprint, challenge.make === folderKey(draft));
              }}
              close={() => setChallenge(null)}
            />
          )}
          {offered && !app && (
            <div className="web-server-trust" role="alert" data-testid="web-server-make-folder">
              <span id={`${ids}-offer`}>{offered.message}</span>
              <div className="web-server-actions">
                <button
                  type="button"
                  className="btn"
                  aria-describedby={`${ids}-offer`}
                  aria-disabled={off || browse?.status === 'loading' || undefined}
                  onClick={() => {
                    if (off || browse?.status === 'loading') return;
                    // The offer goes as it is taken up: focus stays in the form, on the folder it was about.
                    folderRef.current?.focus();
                    void save(undefined, undefined, true);
                  }}
                >
                  <FolderPlus size={13} aria-hidden /> Make it and connect
                </button>
              </div>
            </div>
          )}
        </form>
      )}
      {shownProblem}
      <span className="web-server-status" role="status">
        {saving && (
          <>
            <Spinner decorative /> Signing in and checking the folder…
          </>
        )}
      </span>
    </div>
  );
}

/**
 * A server whose identity Builder hasn't seen (or that shows another one), met browsing or by Test and connect: the
 * fingerprint to check, and the author's word before the password is sent.
 */
function TrustPrompt({ identity, message, off, trust, close }: { identity: WebServerIdentityShown; message: string; off: boolean; trust(): void; close(): void }) {
  return (
    <div className="web-server-trust" role="alert" data-testid="web-server-trust">
      <strong>{identity.changed ? 'The server’s identity has changed.' : 'Check the server’s identity before signing in.'}</strong>
      <span>{message}</span>
      <span>
        {identity.kind === 'host-key' ? 'Host key fingerprint' : 'Certificate fingerprint'}: <code data-testid="web-server-fingerprint">{identity.fingerprint}</code>
      </span>
      <div className="web-server-actions">
        <button type="button" className="btn btn-primary" aria-disabled={off || undefined} onClick={() => !off && trust()}>
          <ShieldCheck size={13} aria-hidden /> Trust this server
        </button>
        <button type="button" className="btn" onClick={close}>
          Close
        </button>
      </div>
    </div>
  );
}

/**
 * The server's folders, one folder at a time (#2660): its subfolders to open, the folder above, and the button that
 * picks the one shown. At the account's home, public_html (where cPanel serves a website from) is suggested. A server
 * whose identity Builder hasn't seen asks for the author's word first, with the fingerprint to check.
 */
function FolderBrowser({ id, browse, off, app = false, rootElsewhere = false, open, trust, choose, close }: { id: string; browse: Browse; off: boolean; /** Choosing a Node.js app's folder (#3339): never the home folder, and public_html is not suggested. */ app?: boolean; /** The app's folder as cPanel names it is given apart (#3343): an FTP account limited to the app's folder has it as its home. */ rootElsewhere?: boolean; open(dir: string): void; trust(fingerprint: string): void; choose(dir: string): void; close(): void }) {
  const dir = browse.directory;
  const up = parentFolder(dir);
  const trail = folderTrail(dir);
  const suggested = !app && browse.status === 'list' && dir === '.' && browse.folders.includes(SUGGESTED_FOLDER);
  // An app's folder is one inside the home folder, as cPanel's Setup Node.js App makes it, unless the account is limited to it.
  const choosable = !(app && !rootElsewhere && (dir === '.' || dir === '/'));
  return (
    <div className="web-server-browser" id={id} role="group" aria-label="Folders on the server" data-testid="web-server-browser" aria-busy={browse.status === 'loading' || undefined}>
      {browse.status === 'trust' ? (
        <TrustPrompt identity={browse.identity} message={browse.message} off={off} trust={() => trust(browse.identity.fingerprint)} close={close} />
      ) : (
        <>
          <div className="web-server-browser-head">
            <Tooltip label="Up one folder">
              <button type="button" className="btn" aria-label="Up one folder" aria-disabled={off || up === null || browse.status === 'loading' || undefined} onClick={() => !off && up !== null && browse.status !== 'loading' && open(up)}>
                <ArrowUp size={13} aria-hidden />
              </button>
            </Tooltip>
            <span className="web-server-trail" data-testid="web-server-trail">
              {trail}
            </span>
          </div>
          {browse.status === 'loading' ? (
            <span className="web-server-status" role="status">
              <Spinner decorative /> Looking at the server’s folders…
            </span>
          ) : browse.status === 'error' ? (
            <p className="web-server-problem" role="alert" data-testid="web-server-browse-problem">
              <CircleAlert size={13} aria-hidden /> <span>{browse.message}</span>
            </p>
          ) : (
            <>
              {suggested && <p className="web-server-note">cPanel serves your website from public_html.</p>}
              {browse.folders.length ? (
                <ul className="web-server-folders" data-testid="web-server-folders">
                  {browse.folders.map((name) => (
                    <li key={name}>
                      <button type="button" className="web-server-folder" aria-disabled={off || undefined} onClick={() => !off && open(childFolder(dir, name))}>
                        <Folder size={13} aria-hidden /> <span>{name}</span>
                        {suggested && name === SUGGESTED_FOLDER && <span className="web-server-suggested">Suggested</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="web-server-note">No folders here.</p>
              )}
              {browse.truncated && <p className="web-server-note">Only the first {browse.folders.length} folders are shown. Type the folder’s path if it isn’t listed.</p>}
            </>
          )}
          <div className="web-server-actions">
            {choosable && (
              <button type="button" className="btn btn-primary" aria-disabled={off || browse.status !== 'list' || undefined} onClick={() => !off && browse.status === 'list' && choose(dir)}>
                Use {dir === '.' ? 'the home folder' : dir.split('/').filter(Boolean).pop() ?? dir}
              </button>
            )}
            <button type="button" className="btn" onClick={close}>
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
}
