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
import { ArrowUp, ChevronRight, Folder, FolderOpen, FolderPlus, ShieldCheck, TriangleAlert } from 'lucide-react';
import {
  WEB_SERVER_DEFAULT_PORTS,
  WEB_SERVER_PROTOCOL_LABELS,
  webServerHost,
  webServerPortField,
  webServerPortOnProtocol,
  webServerAddressProblem,
  webServerPublicUrl,
  type WebServerBindingRequest,
  type WebServerBrowseRequest,
  type WebServerIdentityShown,
  type WebServerProtocol
} from '@shared/hosting';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import {
  WEB_SERVER_STARTUP_FILE,
  webServerAppSetupValues,
  webServerNodeUnavailableMessage,
  type WebServerHostReport as WebServerHostReportData
} from '@shared/web-server-app';
import { checkPublicUrl, checkSiteUrl } from '@shared/public-url';
import { api, applyOps, getState, useStore } from '../store';
import { CodeArea, Segmented, Spinner } from '../components/ui';
import type { HostPanelProps } from './PublishPanel';
import { HostHead, HostProblem, TOKEN_KEPT } from './HostPanelParts';
import { CopyText } from '../components/CopyText';
import { Disclosure } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';
import {
  HostReportCopy,
  rememberHostReport,
  rememberNodeApps,
  rememberSaveNote,
  useNodeAppsUnavailable,
  WebServerHostReport,
  WebServerNote
} from './WebServerHostReport';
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
const CONNECTION_FIELDS: ReadonlyArray<keyof Draft> = [
  'protocol',
  'host',
  'port',
  'username',
  'auth',
  'password',
  'privateKey',
  'passphrase'
];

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
export const folderTrail = (dir: string): string =>
  dir === '.' ? 'Home' : dir.startsWith('/') ? dir : `Home / ${dir.split('/').join(' / ')}`;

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

export function WebServerPanel({
  binding,
  bindings,
  mode,
  disabled,
  refresh,
  hold,
  setWorking,
  subfolder,
  subfolderTaken,
  changeAddress,
  changeAddressTaken
}: HostPanelProps) {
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
    folder: server ? server.folder : '',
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
  /** The host report found before the test stopped at `problem` (#4241): shown with that message alone. */
  const [problemReport, setProblemReport] = useState<{ message: string; report: WebServerHostReportData } | null>(null);
  /** The server refused the sign-in (#3161): said at the sign-in fields rather than under the button. */
  const [refused, setRefused] = useState(false);
  // The saved password or key was the one refused: it is no longer offered as kept, and a new one is asked for.
  const [savedRefused, setSavedRefused] = useState(false);
  /** A value the form can tell is missing or wrong before asking the server: said at its field, which is focused. */
  const [fieldProblem, setFieldProblem] = useState<{
    field: 'host' | 'port' | 'username' | 'credential' | 'folder' | 'url';
    message: string;
  } | null>(null);
  const [note, setNote] = useState('');
  const [browse, setBrowse] = useState<Browse | null>(null);
  /** The identity the author accepted, browsing or testing, for the server it was shown by: sent with the save to be kept. */
  const [accepted, setAccepted] = useState<{ endpoint: string; fingerprint: string } | null>(null);
  /**
   * The identity Test and connect was shown, for the author's word before it signs in (#3161); `make`, the account and
   * folder (folderKey) the author had asked to be made when it was shown.
   */
  const [challenge, setChallenge] = useState<{ endpoint: string; identity: WebServerIdentityShown; message: string; make?: string } | null>(
    null
  );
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
  const credentialRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const portRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const offerRef = useRef<HTMLDivElement>(null);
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
      setRefused(false);
      setFieldProblem(null);
      setNote('');
    }
    if (!server) {
      if (otherWay) setDraft(fresh());
      return setEditing(true);
    }
    setEditing(false);
    setSavedRefused(false);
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
    setNote(
      'Choose a subfolder the old site doesn’t use, and the address it is reached at. Save changes makes the subfolder on the server. Then publish to try the new site there.'
    );
    requestAnimationFrame(() => folderRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subfolder]);

  // Asked to change the folder's address from Publish (#4728): the form opens on Website address, saying why when the
  // saved one is a stand-in. Taken once, as a subfolder is.
  useEffect(() => {
    if (!changeAddress || !server) return;
    changeAddressTaken?.();
    // Nothing asked of an earlier attempt (an identity shown, a folder to make) stays to answer.
    reset();
    setEditing(true);
    setProblem('');
    setNote('');
    const stand = webServerAddressProblem(server.publicUrl, app);
    setFieldProblem(stand ? { field: 'url', message: stand } : null);
    setUrlAsked((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeAddress]);
  // Focused once the form it opens is drawn: the field isn't there until then.
  const [urlAsked, setUrlAsked] = useState(0);
  useEffect(() => {
    if (urlAsked) urlRef.current?.focus();
  }, [urlAsked]);

  // Saved or cancelled, the form that held focus goes: focus comes back to Change, when it is still shown and focus
  // was left with nowhere to be.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current && !editing)
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) changeRef.current?.focus();
      });
    wasEditing.current = editing;
  }, [editing]);

  const off = disabled || saving || readOnly;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    // Another server or sign-in: what was being browsed is of the one before. The identity Test and connect was shown is
    // the server's, so it stays asked while the password is corrected, and goes once another server is typed.
    if (CONNECTION_FIELDS.includes(key)) {
      closeBrowse();
      setRefused(false);
    }
    if (
      fieldProblem &&
      fieldProblem.field ===
        (key === 'publicUrl' ? 'url' : key === 'password' || key === 'privateKey' || key === 'auth' ? 'credential' : key)
    )
      setFieldProblem(null);
    // Another protocol has its own port and sign-in: what was said of them is of the one before.
    if (key === 'protocol' && (fieldProblem?.field === 'port' || fieldProblem?.field === 'credential')) setFieldProblem(null);
    // What the last try said is of the values as they were.
    setProblem('');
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
  /**
   * What the form can tell is missing or wrong in how to reach the server and who signs in, before asking it: Browse…
   * and Test and connect both check it first. Said at the field, which is focused; true when the form can go on.
   */
  const connectionReady = (): boolean => {
    const portText = draft.port.trim();
    const noCredential = !keepsCredential && !typedCredential;
    const wrong: {
      field: 'host' | 'port' | 'username' | 'credential';
      message: string;
      ref: { current: HTMLInputElement | HTMLTextAreaElement | null };
    } | null = !draft.host.trim()
      ? {
          field: 'host',
          message: `Enter the server’s address, such as ${draft.protocol === 'ftps' ? 'ftp.example.com' : 'example.com'}.`,
          ref: hostRef
        }
      : portText && (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535)
        ? {
            field: 'port',
            message: `Enter a port from 1 to 65535, or leave it empty for ${WEB_SERVER_DEFAULT_PORTS[draft.protocol]}.`,
            ref: portRef
          }
        : !draft.username.trim()
          ? { field: 'username', message: 'Enter the user name you sign in with.', ref: userRef }
          : noCredential
            ? {
                field: 'credential',
                message: draft.auth === 'password' ? 'Enter the password for this account.' : 'Paste the private key for this account.',
                ref: credentialRef
              }
            : null;
    if (!wrong) return true;
    setProblem('');
    setFieldProblem({ field: wrong.field, message: wrong.message });
    requestAnimationFrame(() => wrong.ref.current?.focus());
    return false;
  };
  /** List `directory` on the server as the form says how to reach it, with the identity the author accepted there. */
  const openFolder = async (directory: string, fingerprint = acceptedNow) => {
    if (off) return;
    setFieldProblem((f) => (f?.field === 'url' ? f : null));
    if (!connectionReady()) return;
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
      ...(d.auth === 'password'
        ? d.password
          ? { password: d.password }
          : {}
        : d.privateKey
          ? { privateKey: d.privateKey, ...(d.passphrase ? { passphrase: d.passphrase } : {}) }
          : {}),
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
      } else if (r.code === 'untrusted-server' && 'identity' in r)
        setBrowse({ status: 'trust', directory, identity: r.identity, message: r.message });
      else if (r.code === 'auth-rejected') {
        // A refused sign-in is the sign-in fields' to say, as Test and connect says it: the folders close, the credential is focused.
        setBrowse(null);
        setRefused(true);
        if (keepsCredential && !typedCredential) setSavedRefused(true);
        requestAnimationFrame(() => credentialRef.current?.focus());
      } else setBrowse({ status: 'error', directory, message: r.message });
    } catch (x) {
      if (current())
        setBrowse({ status: 'error', directory, message: (x as Error).message || 'The server’s folders could not be listed.' });
    }
  };
  const chooseFolder = (directory: string) => {
    closeBrowse();
    // Chosen as if typed: a folder said to be missing is there now.
    setFieldProblem((f) => (f?.field === 'folder' ? null : f));
    setDraft((d) => ({ ...d, folder: directory }));
    requestAnimationFrame(() => folderRef.current?.focus());
  };
  // The same user on the same server signing in the same way keeps its password or key, over SFTP or FTPS and at any
  // port (#3294): those change only how Builder connects.
  // The other way's is kept for the very same sign-in alone (#3339), as the main process keeps it.
  const typedCredential = draft.auth === 'password' ? !!draft.password : !!draft.privateKey.trim();
  const keepsCredential =
    !savedRefused &&
    !!known &&
    draft.auth === known.auth &&
    webServerHost(draft.host) === known.host &&
    draft.username.trim() === known.username &&
    (!!server || (draft.protocol === known.protocol && portOf(draft) === known.port));

  /**
   * Test and connect, then save: with `trusted`, the identity the author just accepted for the server it showed; with
   * `make`, the folder it was refused as missing is made first, at the author's word.
   */
  const save = async (e?: FormEvent, trusted?: string, make = false) => {
    e?.preventDefault();
    // A browse on its way may be the one that signs in with the identity just accepted: saved once it answers.
    if (off || browse?.status === 'loading') return;
    // While the form asks something of its own (the server's identity, a folder to make), Enter or the demoted button
    // answers none of it: the question's own answer takes the focus, in view, to be given or the question closed first.
    // The folders merely open ask nothing: they close, and the form is tested as it is.
    if (e && questioned) {
      const form = e.currentTarget as HTMLElement;
      // The question itself, before the folders it may be asked inside (the server's identity, met browsing).
      const at = ['web-server-trust', 'web-server-make-folder', 'web-server-browser']
        .map((id) => form.querySelector<HTMLElement>(`[data-testid="${id}"]`))
        .find(Boolean);
      const answer = at?.querySelector<HTMLElement>('.btn-primary') ?? at;
      answer?.focus();
      answer?.scrollIntoView({ block: 'nearest' });
      return;
    }
    setChallenge(null);
    setOffer(null);
    setFieldProblem(null);
    // What the form can tell is missing, in the order it is filled in: said at the field, which is focused.
    if (!connectionReady()) return;
    if (!draft.folder.trim()) {
      setProblem('');
      setFieldProblem({
        field: 'folder',
        message: app
          ? 'Enter the app’s folder, as cPanel’s Setup Node.js App shows its Application root. Browse… lists the folders in your account.'
          : 'Choose the folder the website goes in. Browse… lists the folders in your account.'
      });
      requestAnimationFrame(() => folderRef.current?.focus());
      return;
    }
    // The project the form was saved in: an answer that comes once another is open changes nothing of that one.
    const opening = getState().snapshot?.workspaceKey;
    const url = checkPublicUrl(draft.publicUrl);
    // A placeholder or local address is never one a folder publishes at (#4728): refused here, as a port is.
    const stand = url.ok && url.url ? webServerAddressProblem(url.url, app) : null;
    if (!url.ok || !url.url || stand) {
      setProblem('');
      setFieldProblem({
        field: 'url',
        message: !url.ok
          ? url.message
          : (stand ?? `Enter the address visitors reach the ${app ? 'app' : 'folder'} at, starting with https://.`)
      });
      return void requestAnimationFrame(() => urlRef.current?.focus());
    }
    const port = draft.port.trim() ? Number(draft.port.trim()) : undefined;
    const fingerprint = trusted ?? acceptedNow;
    // A new subfolder of the folder a subfolder was asked for in, on the same server: made when it isn't there.
    // Never an app's: cPanel makes its folder with the app.
    const makeFolder =
      !app &&
      (make ||
        (!!server &&
          newIn !== null &&
          endpointOf(draft) === endpointOf(fresh()) &&
          draft.username.trim() === server.username &&
          parentFolder(draft.folder.trim().replace(/\/+$/, '')) === newIn));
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
      ...(draft.auth === 'password'
        ? draft.password
          ? { password: draft.password }
          : {}
        : draft.privateKey
          ? { privateKey: draft.privateKey, ...(draft.passphrase ? { passphrase: draft.passphrase } : {}) }
          : {}),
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
    setProblemReport(null);
    setRefused(false);
    setNote('');
    try {
      const r = await api.project.hostingSetWebServer(request);
      if (!r.ok) {
        // A server found to run no Node.js apps (#3343): said here while the form names its account, and on the card of a
        // full site's target already there.
        // Said by the form's own note for that account alone, so it goes once another account is typed.
        if ('hostReport' in r && r.code !== 'unsupported-target') {
          // Stopped at the folder with what the server runs found: the error, with the host report to copy beside it.
          if (!mounted.current) return;
          setProblem(r.message);
          return void setProblemReport({ message: r.message, report: r.hostReport });
        }
        if ('hostReport' in r) {
          rememberNodeApps(
            {
              protocol: request.protocol,
              host: webServerHost(request.host) ?? request.host,
              port: request.port ?? WEB_SERVER_DEFAULT_PORTS[request.protocol],
              username: request.username
            },
            opening,
            r.hostReport
          );
          return void refresh();
        }
        if (!mounted.current) return;
        // A server whose identity the author hasn't accepted: nothing was sent to it, and nothing saved.
        if (r.code === 'untrusted-server' && 'identity' in r)
          return void setChallenge({ endpoint, identity: r.identity, message: r.message, ...(make ? { make: folderKey(draft) } : {}) });
        // The folder isn't there and can be made: asked about, for this account and folder alone.
        // Never an app's folder, which cPanel makes: its message is said as any other.
        if (!app && 'canMakeFolder' in r && getState().snapshot?.workspaceKey === opening)
          return void setOffer({ endpoint, username: draft.username.trim(), folder: draft.folder.trim(), message: r.message });
        // A refused sign-in is said at the fields it is about, and the password (or key) is focused to be corrected.
        if (r.code === 'auth-rejected') {
          setRefused(true);
          if (keepsCredential && !typedCredential) setSavedRefused(true);
          return void requestAnimationFrame(() => credentialRef.current?.focus());
        }
        return void setProblem(r.message);
      }
      // What the server can run, for the target saved: shown on its card, whether or not this form is still there.
      rememberHostReport(r.binding, opening, r.hostReport);
      // Saved: the password or key is the main process's alone now, and the one saved is the one that works.
      if (mounted.current) {
        setDraft((d) => ({ ...d, password: '', privateKey: '', passphrase: '' }));
        setEditing(false);
        setSavedRefused(false);
        setNewIn(null);
        closeBrowse();
      }
      // A website already in the folder is the first publish's to ask about, with what it would replace.
      const existing = r.existingSite
        ? app
          ? '\nThe app’s folder already holds an app of its own: publishing asks before replacing it.'
          : '\nThe folder already holds a website: publishing asks before replacing it, and can try the new site in a subfolder instead.'
        : '';
      let said = existing.trim();
      // The website is built for where it is served: Site details › Public URL follows the address the target was saved
      // with, as an edit. One that can't be made is said; the publish then stops until they match.
      const own = checkSiteUrl(siteUrl);
      if ((!own.ok || own.url !== url.url) && getState().snapshot?.workspaceKey === opening) {
        const done = await applyOps([{ type: 'site.update', baseUrl: url.url }], 'Set the Public URL');
        said =
          (!done
            ? `The web server was saved, but the website’s address could not be set to ${url.url}. Set it under Site details › Public URL before publishing.`
            : own.ok && own.url
              ? `Search and sharing links now use ${url.url} (they used ${own.url}). Undo puts it back.`
              : `Search and sharing links now use ${url.url}.`) + existing;
      }
      // Said here while the form's panel is open, and on the target's card, which is what shows once a first target is saved.
      if (mounted.current) setNote(said);
      rememberSaveNote(r.binding, opening, said);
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
  const offered =
    offer && offer.endpoint === endpointOf(draft) && offer.username === draft.username.trim() && offer.folder === draft.folder.trim()
      ? offer
      : null;
  // A question the form asks after Test and connect appears above the button that was pressed: focus goes to it, so the
  // next Tab reaches its answer rather than passing it by.
  useEffect(() => {
    if (offer) requestAnimationFrame(() => offerRef.current?.focus());
  }, [offer]);

  // The app as the form names it (#3343): the values cPanel's Setup Node.js App takes for it, once its folder and address are ones it takes.
  const setupValues = app
    ? webServerAppSetupValues(
        { root: appRootOf(draft), startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION },
        webServerPublicUrl(draft.publicUrl)
      )
    : null;
  // The account the form names, when a host report found it runs no Node.js apps: a site with a server can't go there.
  const noNode = useNodeAppsUnavailable(
    app && webServerHost(draft.host) && draft.username.trim()
      ? {
          protocol: draft.protocol,
          host: webServerHost(draft.host)!,
          port: draft.port.trim() ? Number(draft.port.trim()) : WEB_SERVER_DEFAULT_PORTS[draft.protocol],
          username: draft.username.trim()
        }
      : null
  );

  const shownProblem = problem ? <HostProblem id={`${ids}-problem`}>{problem}</HostProblem> : null;
  const shownProblemReport = problem && problemReport?.message === problem ? <HostReportCopy report={problemReport.report} /> : null;
  // A refused sign-in, said at the sign-in fields with what to check (WCAG 3.3.1, 3.3.3).
  const secret = draft.auth === 'key' ? 'key' : 'password';
  const refusedText = `The server refused this user name or ${secret}. Check both with your host.${draft.auth === 'key' ? ' The key must be one added to this account.' : ''}`;
  const described = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ') || undefined;
  // While the form asks something of its own (the server's identity, a folder to make), that question holds the one primary action.
  const asked =
    !!(challenge && challenge.endpoint === endpointOf(draft)) ||
    (!!offered && !app) ||
    (!!browse && browse.status !== 'loading' && browse.status !== 'error');
  // Of those, the ones waiting on an answer: the folders listed are only open.
  const questioned = asked && browse?.status !== 'list';
  // Test and connect is what to do next once there is something to test, as on every host's form (host-panel-test): before
  // that, and after the server refused what is there, the fields are.
  const ready =
    !!draft.host.trim() &&
    !!draft.username.trim() &&
    (typedCredential || keepsCredential) &&
    !!draft.folder.trim() &&
    !!draft.publicUrl.trim();
  // The identity Test and connect was shown, while the form still names that server: asked, and answered or closed first.
  const challenged = challenge && challenge.endpoint === endpointOf(draft) ? challenge : null;
  const urlInput = (
    <input
      ref={urlRef}
      id={`${ids}-url`}
      className="input"
      type="url"
      autoComplete="off"
      spellCheck={false}
      placeholder="https://www.yourbusiness.com"
      value={draft.publicUrl}
      readOnly={off}
      aria-invalid={fieldProblem?.field === 'url' || undefined}
      aria-describedby={described(fieldProblem?.field === 'url' && `${ids}-url-problem`, `${ids}-url-hint`)}
      onChange={(e) => set('publicUrl', e.target.value)}
    />
  );
  const submitLabel = server ? 'Save changes' : 'Test and connect';
  const submitButtons = (
    <>
      {/* Both words are laid out, one hidden, so the button keeps its width as it says it is working (host-panel-test). */}
      <button
        ref={submitRef}
        type="submit"
        className={
          !asked && !refused && !fieldProblem && !(app && noNode) && (ready || saving)
            ? 'btn btn-primary host-panel-test'
            : 'btn host-panel-test'
        }
        aria-disabled={off || browse?.status === 'loading' || undefined}
        aria-busy={saving || undefined}
        aria-describedby={described(problem && `${ids}-problem`, !!(app && noNode) && `${ids}-no-node`, `${ids}-submit-note`)}
      >
        <span className={saving ? 'is-hidden' : undefined}>{submitLabel}</span>
        <span className={saving ? undefined : 'is-hidden'}>
          <Spinner decorative /> {server ? 'Saving…' : 'Testing…'}
        </span>
      </button>
      {server && (
        <button
          type="button"
          className="btn host-panel-cancel"
          aria-disabled={saving || undefined}
          onClick={() => !saving && (setEditing(false), reset(), setProblem(''), setNote(''))}
        >
          Cancel
        </button>
      )}
    </>
  );
  // What the button does, and in its place while it works what it is doing: one cell, so the form keeps its height.
  const submitFoot = (
    <span className="web-server-submit-foot">
      <span
        className={saving ? 'field-hint web-server-submit-note is-hidden' : 'field-hint web-server-submit-note'}
        id={`${ids}-submit-note`}
      >
        {app
          ? `${submitLabel} signs in and checks the server can run the app, then saves.`
          : `${submitLabel} signs in and checks the folder takes a file, then saves.`}{' '}
        {server ? 'The live website doesn’t change until you publish.' : 'Nothing is published yet.'}
      </span>
      <span className="web-server-status field-hint" role="status">
        {saving && 'Signing in and checking the folder…'}
      </span>
    </span>
  );
  const reset = () => (
    closeBrowse(),
    setAccepted(null),
    setChallenge(null),
    setOffer(null),
    setNewIn(null),
    setDraft(fresh()),
    setRefused(false),
    setSavedRefused(false),
    setFieldProblem(null)
  );
  /** Folders closed from inside the browser: focus goes back to the button that opened it. */
  const closeFolders = () => {
    closeBrowse();
    requestAnimationFrame(() => browseRef.current?.focus());
  };

  return (
    <div className="web-server-host" role="group" aria-labelledby={`${ids}-title`} data-testid="web-server-host">
      {/* Connected, the head every destination has (HostHead): as whom, and where, with Change beside it. While the form is
          open it says what the saved connection is no longer: the form is what it will be. */}
      <HostHead
        title="Your own web server"
        titleId={`${ids}-title`}
        connected={!!server && !editing}
        status={server ? `Connected as ${server.username}` : 'Not connected'}
        statusTestId="web-server-state"
        detail={
          server && (
            <span className="faint" data-testid="web-server-summary">
              {`${WEB_SERVER_PROTOCOL_LABELS[server.protocol]} to ${server.host}${server.port === WEB_SERVER_DEFAULT_PORTS[server.protocol] ? '' : `:${server.port}`}, ${app ? `Node.js app in ${own?.app?.root ?? server.folder}` : server.folder === '.' ? 'the home folder' : `folder ${server.folder}`}`}
            </span>
          )
        }
      >
        {server && !editing && (
          <button
            ref={changeRef}
            type="button"
            className="btn btn-ghost"
            aria-disabled={off || undefined}
            onClick={() => !off && (reset(), setEditing(true), setNote(''), requestAnimationFrame(() => hostRef.current?.focus()))}
          >
            Change
          </button>
        )}
      </HostHead>
      {app && !server && !noNode && (
        <p className="web-server-note" data-testid="web-server-app-note">
          A site with a server goes to a Node.js app, which Builder restarts each time you publish. Over SFTP, where your account can run
          commands and has CloudLinux’s Node.js selector, Builder sets the app up itself; otherwise create it first in cPanel’s Setup
          Node.js App, with Node.js {NODE_SERVER_MIN_VERSION} or newer.
        </p>
      )}
      {/* One line each: what the save set, then what the first publish will ask. */}
      {note && <WebServerNote text={note} testId="web-server-note" />}
      {own && !editing && <WebServerHostReport binding={own} />}
      {editing && (
        <form
          className="web-server-form"
          onSubmit={(e) => void save(e)}
          // Escape closes what the form has open (the folders, the identity to check, the folder to make) before the dialog.
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || saving) return;
            if (browse) (e.stopPropagation(), closeFolders());
            else if (challenged) (e.stopPropagation(), setChallenge(null), submitRef.current?.focus());
            else if (offered) (e.stopPropagation(), setOffer(null), folderRef.current?.focus());
          }}
          noValidate
          data-testid="web-server-form"
        >
          {/* Three groups, in the order the author fills them in: how to reach the server, who signs in, where the site goes. */}
          <fieldset className="web-server-group">
            <legend className="web-server-legend" id={`${ids}-protocol`}>
              Connection
            </legend>
            <div className="field">
              <Segmented
                radio
                labelledBy={`${ids}-protocol`}
                describedBy={`${ids}-protocol-hint`}
                value={draft.protocol}
                onChange={(v) => !off && set('protocol', v)}
                options={[
                  { value: 'ftps', label: 'FTPS' },
                  { value: 'sftp', label: 'SFTP' }
                ]}
              />
              <span className="field-hint" id={`${ids}-protocol-hint`}>
                {draft.protocol === 'ftps'
                  ? 'Encrypted FTP, used by most cPanel hosting. Your host’s welcome email lists the server.'
                  : app
                    ? 'Needs SSH access turned on for your account. With it, Builder can set the Node.js app up itself.'
                    : 'Needs SSH access turned on for your account. Most cPanel hosting uses FTPS instead.'}{' '}
                {/* Port's own description: its placeholder already shows the default. */}
                <span className="sr-only" id={`${ids}-port-hint`}>
                  Leave Port empty for {WEB_SERVER_DEFAULT_PORTS[draft.protocol]}.
                </span>
              </span>
            </div>
            <div className="web-server-row">
              <div className="field web-server-grow">
                <label htmlFor={`${ids}-host`}>Server</label>
                <input
                  ref={hostRef}
                  id={`${ids}-host`}
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={draft.protocol === 'ftps' ? 'ftp.example.com' : 'example.com'}
                  value={draft.host}
                  readOnly={off}
                  aria-invalid={fieldProblem?.field === 'host' || undefined}
                  aria-describedby={fieldProblem?.field === 'host' ? `${ids}-host-problem` : undefined}
                  onChange={(e) => set('host', e.target.value)}
                />
                {fieldProblem?.field === 'host' && (
                  <p className="field-error" id={`${ids}-host-problem`} role="alert">
                    {fieldProblem.message}
                  </p>
                )}
              </div>
              <div className="field web-server-port">
                <label htmlFor={`${ids}-port`}>Port</label>
                <input
                  ref={portRef}
                  id={`${ids}-port`}
                  className="input"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={String(WEB_SERVER_DEFAULT_PORTS[draft.protocol])}
                  value={draft.port}
                  readOnly={off}
                  aria-invalid={fieldProblem?.field === 'port' || undefined}
                  aria-describedby={described(fieldProblem?.field === 'port' && `${ids}-port-problem`, `${ids}-port-hint`)}
                  onChange={(e) => set('port', e.target.value)}
                />
              </div>
            </div>
            {/* Under the row, as the Port field is too narrow to say it in. */}
            {fieldProblem?.field === 'port' && (
              <p className="field-error" id={`${ids}-port-problem`} role="alert">
                {fieldProblem.message}
              </p>
            )}
          </fieldset>
          <fieldset className={`web-server-group${draft.auth === 'password' ? ' is-paired' : ''}`}>
            <legend className="web-server-legend" id={`${ids}-auth`}>
              Sign in
            </legend>
            {draft.protocol === 'sftp' && (
              <div className="field">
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
            <div className="field web-server-half">
              <label htmlFor={`${ids}-user`}>User name</label>
              <input
                ref={userRef}
                id={`${ids}-user`}
                className="input"
                autoComplete="off"
                spellCheck={false}
                value={draft.username}
                readOnly={off}
                aria-invalid={refused || fieldProblem?.field === 'username' || undefined}
                aria-describedby={described(
                  refused && `${ids}-refused`,
                  fieldProblem?.field === 'username' && `${ids}-user-problem`,
                  draft.protocol === 'ftps' && `${ids}-user-hint`
                )}
                onChange={(e) => set('username', e.target.value)}
              />
            </div>
            {draft.auth === 'password' ? (
              <div className="field web-server-half">
                <label htmlFor={`${ids}-password`}>Password</label>
                <input
                  ref={credentialRef}
                  id={`${ids}-password`}
                  className="input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.password}
                  readOnly={off}
                  placeholder={keepsCredential && !refused ? 'Saved: leave empty to keep it' : ''}
                  aria-invalid={refused || fieldProblem?.field === 'credential' || undefined}
                  aria-describedby={described(
                    refused && `${ids}-refused`,
                    fieldProblem?.field === 'credential' && `${ids}-credential-problem`,
                    `${ids}-kept`
                  )}
                  onChange={(e) => set('password', e.target.value)}
                />
              </div>
            ) : (
              <>
                <div className="field">
                  <label htmlFor={`${ids}-key`}>Private key</label>
                  <CodeArea
                    ref={credentialRef}
                    id={`${ids}-key`}
                    className="web-server-key"
                    rows={4}
                    value={draft.privateKey}
                    readOnly={off}
                    // An example of the key's first line, so the empty field never reads as holding the gutter's 1.
                    placeholder={keepsCredential && !refused ? 'Saved: leave empty to keep it' : '-----BEGIN OPENSSH PRIVATE KEY-----'}
                    aria-invalid={refused || fieldProblem?.field === 'credential' || undefined}
                    aria-describedby={described(
                      refused && `${ids}-refused`,
                      fieldProblem?.field === 'credential' && `${ids}-credential-problem`,
                      `${ids}-key-hint`,
                      `${ids}-kept`
                    )}
                    onChange={(e) => set('privateKey', e.target.value)}
                  />
                  {refused && (
                    <p className="field-error" id={`${ids}-refused`} role="alert" data-testid="web-server-refused">
                      {refusedText}
                    </p>
                  )}
                  {fieldProblem?.field === 'credential' && (
                    <p className="field-error" id={`${ids}-credential-problem`} role="alert">
                      {fieldProblem.message}
                    </p>
                  )}
                  <span className="field-hint" id={`${ids}-key-hint`}>
                    Paste the whole key, including its BEGIN and END lines.
                  </span>
                </div>
                <div className="field">
                  <label htmlFor={`${ids}-passphrase`}>Passphrase</label>
                  <input
                    id={`${ids}-passphrase`}
                    className="input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.passphrase}
                    readOnly={off}
                    placeholder={keepsCredential && !refused && !draft.privateKey.trim() ? 'Saved with the key' : ''}
                    aria-describedby={`${ids}-passphrase-hint ${ids}-kept`}
                    onChange={(e) => set('passphrase', e.target.value)}
                  />
                  <span className="field-hint" id={`${ids}-passphrase-hint`}>
                    {keepsCredential && !refused && !draft.privateKey.trim()
                      ? 'Kept with the saved key: enter one only with a new key.'
                      : 'Leave it empty if the key has none.'}
                  </span>
                </div>
              </>
            )}
            {/* Under the pair, a full row rather than a column's half, so a line of it doesn't wrap at every few words. */}
            {fieldProblem?.field === 'username' && (
              <p className="field-error" id={`${ids}-user-problem`} role="alert">
                {fieldProblem.message}
              </p>
            )}
            {fieldProblem?.field === 'credential' && draft.auth === 'password' && (
              <p className="field-error" id={`${ids}-credential-problem`} role="alert">
                {fieldProblem.message}
              </p>
            )}
            {/* Under both fields, as either may be what is wrong: a full row rather than the Password column's half. */}
            {refused && draft.auth === 'password' && (
              <p className="field-error" id={`${ids}-refused`} role="alert" data-testid="web-server-refused">
                {refusedText}
              </p>
            )}
            {/* Outside the field, so after the pair it keeps a full row instead of making the User name column tall. */}
            {draft.protocol === 'ftps' && (
              <span className="field-hint" id={`${ids}-user-hint`}>
                Your cPanel user name, or a cPanel FTP account’s full name, such as name@example.com.
              </span>
            )}
            <span className="field-hint web-server-kept" id={`${ids}-kept`}>
              {TOKEN_KEPT}
            </span>
          </fieldset>
          <fieldset className="web-server-group">
            <legend className="web-server-legend">{app ? 'Where the app goes' : 'Where the website goes'}</legend>
            <div className="field">
              <label htmlFor={`${ids}-folder`}>{app ? 'App folder' : 'Folder'}</label>
              <div className="web-server-row">
                <input
                  ref={folderRef}
                  id={`${ids}-folder`}
                  className="input web-server-grow"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={app ? 'apps/mysite' : 'Choose a folder'}
                  value={draft.folder}
                  readOnly={off}
                  aria-invalid={fieldProblem?.field === 'folder' || undefined}
                  aria-describedby={described(fieldProblem?.field === 'folder' && `${ids}-folder-problem`, `${ids}-folder-hint`)}
                  onChange={(e) => set('folder', e.target.value)}
                />
                <button
                  ref={browseRef}
                  type="button"
                  className="btn"
                  aria-disabled={off || undefined}
                  aria-expanded={!!browse}
                  aria-controls={`${ids}-browser`}
                  onClick={() => (browse ? closeBrowse() : void openFolder('.'))}
                >
                  <FolderOpen size={13} aria-hidden /> Browse…
                </button>
              </div>
              {fieldProblem?.field === 'folder' && (
                <p className="field-error" id={`${ids}-folder-problem`} role="alert">
                  {fieldProblem.message}
                </p>
              )}
              <span className="field-hint" id={`${ids}-folder-hint`}>
                {app
                  ? draft.protocol === 'sftp'
                    ? 'The app’s Application root in cPanel’s Setup Node.js App, or a new folder for Builder to set the app up in.'
                    : 'The app’s Application root in cPanel’s Setup Node.js App.'
                  : draft.folder.trim() === '.'
                    ? 'The account’s home folder, written as a dot.'
                    : 'Where the website is served from, usually public_html.'}
                {browse ? '' : ' Browse… signs in to list them.'}
              </span>
              {browse && (
                <FolderBrowser
                  id={`${ids}-browser`}
                  browse={browse}
                  off={off}
                  app={app}
                  rootElsewhere={!!draft.appRoot.trim()}
                  open={(dir) => void openFolder(dir)}
                  trust={(fp) => void openFolder(browse.directory, fp)}
                  choose={chooseFolder}
                  close={closeFolders}
                />
              )}
              {/* Mounted for as long as the form is, outside the browser's busy region, so each step of browsing is announced. */}
              <span className="sr-only" role="status" data-testid="web-server-browse-said">
                {browse?.status === 'loading'
                  ? 'Looking at the server’s folders…'
                  : browse?.status === 'trust' && !browse.identity.changed
                    ? 'Check the server’s identity before signing in.'
                    : browse?.status === 'list'
                      ? `${folderTrail(browse.directory)}: ${browse.folders.length === 1 ? '1 folder' : `${browse.folders.length} folders`}`
                      : ''}
              </span>
              {/* What Test and connect met at the server: its identity to check, asked where browsing asks it. */}
              {challenged && (
                <TrustPrompt
                  className="web-server-callout"
                  focusOnMount
                  identity={challenged.identity}
                  message={challenged.message}
                  off={off}
                  trust={() => {
                    if (browse?.status === 'loading') return;
                    setAccepted({ endpoint: challenged.endpoint, fingerprint: challenged.identity.fingerprint });
                    // The prompt goes as it is answered: focus waits on the button whose test it was part of.
                    submitRef.current?.focus();
                    void save(undefined, challenged.identity.fingerprint, challenged.make === folderKey(draft));
                  }}
                  close={() => (setChallenge(null), submitRef.current?.focus())}
                />
              )}
              {offered && !app && (
                <div
                  ref={offerRef}
                  tabIndex={-1}
                  className="web-server-callout"
                  role="group"
                  aria-labelledby={`${ids}-offer`}
                  data-testid="web-server-make-folder"
                >
                  <span id={`${ids}-offer`}>{offered.message}</span>
                  <div className="web-server-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-describedby={`${ids}-offer`}
                      aria-disabled={off || browse?.status === 'loading' || undefined}
                      onClick={() => {
                        if (off || browse?.status === 'loading') return;
                        // The offer goes as it is taken up: focus stays in the form, on the folder it was about.
                        folderRef.current?.focus();
                        void save(undefined, undefined, true);
                      }}
                    >
                      <FolderPlus size={13} aria-hidden /> {server ? 'Make it and save' : 'Make it and connect'}
                    </button>
                    <button type="button" className="btn" onClick={() => (setOffer(null), folderRef.current?.focus())}>
                      Change the folder
                    </button>
                  </div>
                </div>
              )}
            </div>
            {/* Only for an FTP account limited to the app's folder: folded until it is, or until it has a value. */}
            {app && (draft.protocol === 'ftps' || !!draft.appRoot.trim()) && (
              <Disclosure
                className="host-panel-more"
                summary="FTP account limited to the app’s folder?"
                open={!!draft.appRoot.trim() || undefined}
                testId="web-server-root-more"
              >
                <div className="field">
                  <label htmlFor={`${ids}-root`}>Application root in cPanel</label>
                  <input
                    id={`${ids}-root`}
                    className="input"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="apps/mysite"
                    value={draft.appRoot}
                    readOnly={off}
                    aria-describedby={`${ids}-root-hint`}
                    onChange={(e) => set('appRoot', e.target.value)}
                  />
                  <span className="field-hint" id={`${ids}-root-hint`}>
                    Such an account sees the app’s folder as /. Enter the Application root cPanel shows for the app.
                  </span>
                </div>
              </Disclosure>
            )}
            <div className="field">
              <label htmlFor={`${ids}-url`}>Website address</label>
              {/* The last field has the form's action beside it, as each host's token field has Test and connect (#3429).
                  A site with a server's app is set up in cPanel first, so there the action comes after that, below. */}
              {app ? (
                urlInput
              ) : (
                <div className="host-panel-row web-server-submit-row">
                  {urlInput}
                  {submitButtons}
                </div>
              )}
              {fieldProblem?.field === 'url' && (
                <p className="field-error" id={`${ids}-url-problem`} role="alert">
                  {fieldProblem.message}
                </p>
              )}
              {!app && shownProblem}
              {!app && shownProblemReport}
              <span className="field-hint" id={`${ids}-url-hint`}>
                {app
                  ? 'The https:// address visitors reach the app at: its domain and Application URL in cPanel. Search and sharing links use it.'
                  : 'The https:// address visitors reach that folder at. Search and sharing links use it.'}
              </span>
              {!app && submitFoot}
            </div>
          </fieldset>
          {/* The app is set up in cPanel before Test and connect finds its folder (#3343): the values it takes, as typed above,
              before the button that needs it. */}
          {app && noNode && (
            <div className="web-server-app-unavailable">
              <HostProblem id={`${ids}-no-node`} testId="web-server-app-unavailable">
                {`${webServerNodeUnavailableMessage(noNode.reason)} ${
                  draft.protocol === 'sftp'
                    ? `${server ? 'Save changes' : 'Test and connect'} checks it again.`
                    : 'Only a connection over SFTP can check it again.'
                }`}
              </HostProblem>
              <HostReportCopy report={noNode.report} />
            </div>
          )}
          {app && !noNode && setupValues && (
            <div className="web-server-app-setup" data-testid="web-server-app-setup-draft">
              {draft.protocol === 'ftps' ? (
                <>
                  <p>
                    <strong>Before you connect, create the app in cPanel.</strong> Test and connect then finds its folder.
                  </p>
                  <WebServerAppSetupSteps values={setupValues} />
                </>
              ) : (
                // Over SFTP Builder sets the app up itself: cPanel's steps are the way round, folded until wanted.
                <Disclosure summary="Set the app up in cPanel instead">
                  <WebServerAppSetupSteps values={setupValues} />
                </Disclosure>
              )}
            </div>
          )}
          {app && (
            <div className="web-server-app-submit">
              <div className="host-panel-actions">{submitButtons}</div>
              {shownProblem}
              {shownProblemReport}
              {submitFoot}
            </div>
          )}
        </form>
      )}
      {!editing && shownProblem}
      {!editing && shownProblemReport}
    </div>
  );
}

/**
 * A server whose identity Builder hasn't seen (or that shows another one), met browsing or by Test and connect: the
 * fingerprint to check, and the author's word before the password is sent.
 */
function TrustPrompt({
  identity,
  message,
  off,
  trust,
  close,
  className,
  focusOnMount = false
}: {
  identity: WebServerIdentityShown;
  message: string;
  off: boolean;
  trust(): void;
  close(): void;
  className?: string;
  /** Asked after Test and connect, above the button pressed: focus comes to it. */ focusOnMount?: boolean;
}) {
  // A first meeting is a setup step; an identity that changed since it was trusted may be someone in between, so it is a
  // warning, and trusting it is never the accented, first action (the safe one is).
  const changed = !!identity.changed;
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (focusOnMount) requestAnimationFrame(() => ref.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity.fingerprint]);
  return (
    <div
      ref={ref}
      tabIndex={focusOnMount ? -1 : undefined}
      className={`web-server-trust${changed ? ' is-changed' : ''}${className ? ` ${className}` : ''}`}
      role={changed ? 'alert' : 'group'}
      aria-labelledby={titleId}
      data-testid="web-server-trust"
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
    >
      <strong className="web-server-trust-title" id={titleId}>
        {changed && <TriangleAlert size={14} aria-hidden />}
        {changed ? 'The server’s identity has changed.' : 'Check the server’s identity before signing in.'}
      </strong>
      <span>{message}</span>
      <span className="web-server-trust-help" id={`${titleId}-help`}>
        {changed
          ? 'Ask your host, through its help desk or a number you already have, for the server’s fingerprint. Trust the new identity only if it matches the one below. Your sign-in isn’t sent until you do.'
          : 'Trust it only if it matches the fingerprint your host gives, in a welcome email or its help pages. If you can’t find one, choose Don’t connect and ask your host. Your sign-in isn’t sent until you trust the server.'}
      </span>
      <span className="web-server-fingerprint">
        <span>{identity.kind === 'host-key' ? 'Host key fingerprint' : 'Certificate fingerprint'}</span>
        <span className="web-server-fingerprint-value">
          <code data-testid="web-server-fingerprint">{identity.fingerprint}</code>
          <CopyText
            text={identity.fingerprint}
            what={identity.kind === 'host-key' ? 'Host key fingerprint' : 'Certificate fingerprint'}
            compact
          />
        </span>
      </span>
      <div className="web-server-actions">
        {changed ? (
          <>
            <button type="button" className="btn btn-primary" onClick={close}>
              Don’t connect
            </button>
            <button type="button" className="btn" aria-disabled={off || undefined} onClick={() => !off && trust()}>
              <ShieldCheck size={13} aria-hidden /> Trust the new identity
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary"
              aria-describedby={`${titleId}-help`}
              aria-disabled={off || undefined}
              onClick={() => !off && trust()}
            >
              <ShieldCheck size={13} aria-hidden /> Trust this server
            </button>
            <button type="button" className="btn" onClick={close}>
              Don’t connect
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The server's folders, one folder at a time (#2660): its subfolders to open, the folder above, and the button that
 * picks the one shown. At the account's home, public_html (where cPanel serves a website from) is suggested. A server
 * whose identity Builder hasn't seen asks for the author's word first, with the fingerprint to check.
 */
function FolderBrowser({
  id,
  browse,
  off,
  app = false,
  rootElsewhere = false,
  open,
  trust,
  choose,
  close
}: {
  id: string;
  browse: Browse;
  off: boolean;
  /** Choosing a Node.js app's folder (#3339): never the home folder, and public_html is not suggested. */ app?: boolean;
  /** The app's folder as cPanel names it is given apart (#3343): an FTP account limited to the app's folder has it as its home. */ rootElsewhere?: boolean;
  open(dir: string): void;
  trust(fingerprint: string): void;
  choose(dir: string): void;
  close(): void;
}) {
  const dir = browse.directory;
  const up = parentFolder(dir);
  const trail = folderTrail(dir);
  const suggested = !app && browse.status === 'list' && dir === '.' && browse.folders.includes(SUGGESTED_FOLDER);
  // An app's folder is one inside the home folder, as cPanel's Setup Node.js App makes it, unless the account is limited to it.
  const choosable = !(app && !rootElsewhere && (dir === '.' || dir === '/'));
  const ref = useRef<HTMLDivElement>(null);
  // Opening a folder, or trusting the server, takes away the button that was pressed: once the browser has its answer,
  // focus that was lost with it comes back to the browser rather than to the top of the dialog.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) ref.current?.focus();
  }, [browse.status, dir]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="web-server-browser"
      id={id}
      role="group"
      aria-label="Folders on the server"
      data-testid="web-server-browser"
      aria-busy={browse.status === 'loading' || undefined}
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
    >
      {browse.status === 'trust' ? (
        <TrustPrompt
          focusOnMount
          identity={browse.identity}
          message={browse.message}
          off={off}
          trust={() => trust(browse.identity.fingerprint)}
          close={close}
        />
      ) : (
        <>
          <div className="web-server-browser-head">
            <Tooltip label="Up one folder">
              <button
                type="button"
                className="btn"
                aria-label="Up one folder"
                aria-disabled={off || up === null || browse.status === 'loading' || undefined}
                onClick={() => !off && up !== null && browse.status !== 'loading' && open(up)}
              >
                <ArrowUp size={13} aria-hidden />
              </button>
            </Tooltip>
            <span className="web-server-trail" data-testid="web-server-trail">
              {trail}
            </span>
          </div>
          {browse.status === 'loading' ? (
            <span className="web-server-status">
              <Spinner decorative /> Looking at the server’s folders…
            </span>
          ) : browse.status === 'error' ? (
            <HostProblem testId="web-server-browse-problem">
              {browse.message}{' '}
              <button type="button" className="link-btn" aria-disabled={off || undefined} onClick={() => !off && open(dir)}>
                Try again
              </button>
            </HostProblem>
          ) : (
            <>
              {suggested && <p className="web-server-note">cPanel serves your main domain’s website from public_html.</p>}
              {browse.folders.length ? (
                <ul className="web-server-folders" data-testid="web-server-folders">
                  {browse.folders.map((name) => (
                    <li key={name}>
                      <button
                        type="button"
                        className="web-server-folder"
                        aria-disabled={off || undefined}
                        onClick={() => !off && open(childFolder(dir, name))}
                      >
                        <Folder size={13} aria-hidden /> <span>{name}</span>
                        {suggested && name === SUGGESTED_FOLDER && <span className="web-server-suggested">Suggested</span>}
                        <ChevronRight size={13} aria-hidden className="web-server-folder-go" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="web-server-note">No folders here.</p>
              )}
              {!choosable && (
                <p className="web-server-note">
                  {browse.folders.length
                    ? 'Open the app’s folder to choose it, or close this and type a new folder’s path.'
                    : 'Close this and type the app’s folder, such as apps/my-site.'}
                </p>
              )}
              {browse.truncated && (
                <p className="web-server-note">
                  Only the first {browse.folders.length} folders are shown. Type the folder’s path if it isn’t listed.
                </p>
              )}
            </>
          )}
          <div className="web-server-actions">
            {/* At the home folder with public_html there, the folder suggested is the one action, and the home folder a quiet other. */}
            {suggested && (
              <button
                type="button"
                className="btn btn-primary"
                aria-disabled={off || undefined}
                onClick={() => !off && choose(childFolder(dir, SUGGESTED_FOLDER))}
              >
                Use {SUGGESTED_FOLDER}
              </button>
            )}
            {choosable && browse.status === 'list' && (
              <button
                type="button"
                className={suggested ? 'btn' : 'btn btn-primary'}
                aria-disabled={off || browse.status !== 'list' || undefined}
                onClick={() => !off && browse.status === 'list' && choose(dir)}
              >
                Use {dir === '.' ? 'the home folder' : (dir.split('/').filter(Boolean).pop() ?? dir)}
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
