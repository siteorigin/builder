import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import {
  ClipboardPaste,
  CodeXml,
  Eye,
  FileDown,
  FileText,
  FolderOpen,
  Frame,
  Globe,
  ImageDown,
  LayoutList,
  LockKeyhole,
  Palette,
  Plug
} from 'lucide-react';
import {
  MAX_IMPORT_URL,
  type BackupPasswordAsk,
  type ContentImportResult,
  type ContentImportSource,
  type ContentImportTarget,
  type ImportElsewhere,
  type ImportOffer,
  type ImportSiteChoice
} from '@shared/api';
import type { ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID, collectionKind, importBlogName, importDestination } from '@shared/collections';
import { SOURCE_ADAPTERS, sourceOfCollection } from '@shared/sources';
import type { ImportPlatform, ImportPlatformId, ImportRoute, RouteWay } from '@shared/import-routes';
import { importOffer, type ImportFormat } from '@pipeline/content-import';
import { api, getState, setState, useStore, type ImportTool, type Modal as StoreModal } from '../store';
import { Modal, Spinner, dialogOpener } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { ImportRoutes, type RouteAction, type RouteHere } from '../components/ImportRoutes';
import { cancelPostRead, postReadProgressText, withPostRead } from '../lib/post-read';
import { openImportTool } from '../lib/actions';
import { viewChoice } from '../lib/workspace';
import { canConnect, connectDraft, rememberConnect } from '../lib/connect-pending';
import './ImportDialog.css';

/**
 * Import (#3695): the one dialog every import of content starts from, wherever it was asked for (File › Import…, Content's
 * header, its empty state, a collection's options, Pages' options, the assistant). The author drops or chooses a file or
 * a folder; the main process tells what it is from what it holds and reads it, and its own review takes the dialog's
 * place: a WordPress export, database dump or backup, a folder of Markdown posts, or a plain website's folder (#4562), the
 * posts review, a spreadsheet or JSON file of records the records review. Anything else is named in the dialog, which
 * stays for another try, with the way on when it belongs elsewhere. Where it was opened only suggests where what it
 * reads goes. A backup protected by a password asks for it here (#3709), whichever plugin made it: the password is
 * typed into the field and sent with the try, never kept by the editor.
 *
 * Beside the drop area, every platform an author may be moving from (#5458, shared/import-routes): each opens to how
 * what is there comes across, a one-time copy or a connected collection, with the thing to do about it here. Under it,
 * the narrower tools that bring in design and pictures, opened where they live.
 */

/** Each Import dialog's own number: a read that ends after its dialog closed, or another took its place, shows nothing. */
let dialogs = 0;

/**
 * Open Import for `target` in the project open as `opening`, unless the project has gone, is open read-only, or another
 * dialog is open. Whoever opens it saves the entry being written first, so it captures `opener`, what focus goes back
 * to, as Import is asked for: by the time it opens, a menu it was chosen in has gone.
 */
export function openImport(
  target: ContentImportTarget,
  opening: string,
  opener: HTMLElement | null = dialogOpener(),
  password?: BackupPasswordAsk,
  platform?: ImportPlatformId,
  /**
   * The dialog Import takes the place of in the same update (Studio Help handing over to it, #5812), which must be the
   * one open still. Without it, no dialog may be open.
   */
  replacing?: StoreModal
): boolean {
  const s = getState();
  const inTheWay = replacing ? s.modal !== replacing : !!s.modal;
  if (s.snapshot?.workspaceKey !== opening || s.snapshot.readOnly || s.leaving || inTheWay) return false;
  setState({
    modal: { kind: 'import', id: ++dialogs, opening, target, opener, ...(password ? { password } : {}), ...(platform ? { platform } : {}) }
  });
  return true;
}

/** Import for the whole site: its pages into the site's, posts into the blog, a published page by its address. */
const SITE: ContentImportTarget = { collectionId: null, pages: true };

/**
 * Show network backup `choice`'s sites (#3710) in place of whatever dialog is open, for its site's review to import
 * into `target`, focus going back to `opener` once it closes.
 */
export function openSiteChoice(opening: string, choice: ImportSiteChoice, target: ContentImportTarget, opener: HTMLElement | null): void {
  setState({ modal: { kind: 'import-site', id: ++dialogs, opening, choice, target, opener } });
}

/**
 * Where what Import reads goes, as the dialog says first: the collection, and where a WordPress site's pages go when
 * they go somewhere else.
 */
function destination(state: ProjectState, target: ContentImportTarget, formats: ImportFormat[]): string {
  const posts = importBlogName(state);
  // Posts are said only while the blog can take them: otherwise its note says why not.
  if (target.pages)
    return formats.includes('markdown')
      ? `What you import goes into the site’s pages, and any posts into ${posts}.`
      : 'What you import goes into the site’s pages.';
  // Into the blog, whatever it is called, a WordPress export's pages come too (#4200): said here, as nothing else says it.
  const pages =
    formats.includes('wordpress') && importDestination(state, target.collectionId).pages
      ? ', and any WordPress pages into the site’s pages'
      : '';
  if (target.collectionId === null || target.collectionId === POSTS_COLLECTION_ID) return `What you import goes into ${posts}${pages}.`;
  const c = Object.hasOwn(state.collections, target.collectionId) ? state.collections[target.collectionId] : undefined;
  return c ? `What you import goes into ${c.settings.name}${pages}.` : 'The collection Import was opened for is no longer in the project.';
}

/** What the drop area reads here, said under its lead: the formats, in a sentence. */
function takes(formats: ImportFormat[], target: ContentImportTarget, state: ProjectState): string {
  // A collection of records takes a WordPress site's posts as its records too (#6142).
  if (formats.includes('records'))
    return formats.includes('wordpress')
      ? 'A spreadsheet (.csv) or JSON file, a row for each entry, or a WordPress export, database dump or backup.'
      : 'A spreadsheet (.csv) or JSON file, a row for each entry.';
  const kinds = [
    formats.includes('wordpress') && 'a WordPress export, database dump or backup',
    formats.includes('markdown') && 'a folder of Markdown posts',
    formats.includes('static-site') && 'a website’s folder or ZIP file'
  ].filter((k): k is string => !!k);
  if (!kinds.length) return '';
  // A comma before the last "or" when a kind has an "or" of its own, so "dump or backup, or a folder" reads as two.
  const serial = kinds.length > 2 || kinds.some((k) => k.includes(' or '));
  const list = kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')}${serial ? ',' : ''} or ${kinds[kinds.length - 1]}`;
  const said = `${list[0].toUpperCase()}${list.slice(1)}.`;
  // An export's pages come only with an import into the blog (#1847): any other says so, and where they do come.
  return formats.includes('wordpress') && !importDestination(state, target.pages ? null : target.collectionId).pages
    ? `${said} An export’s pages are left out here: Import… for the whole site brings them in.`
    : said;
}

/**
 * The collections a source can be connected to now: empty, and not connected already; with `articles`, only those whose
 * entries are articles (a blog's posts or pages), for a source whose entries are.
 */
function connectable(state: ProjectState, articles: boolean): { id: string; name: string }[] {
  return Object.values(state.collections)
    .filter((c) => canConnect(state, c.settings.id, articles))
    .map((c) => ({ id: c.settings.id, name: c.settings.name }));
}

/** Why collection `id` (named `name`) can't be connected to `p`: the wrong kind, already connected, or not empty. */
function connectBlocked(state: ProjectState, id: string, name: string, p: ImportPlatform, articles: boolean): string {
  const c = state.collections[id];
  if (articles && collectionKind(c.settings) === 'structured')
    return `${p.name} connects to a collection of articles: ${name} holds records.`;
  if (c.settings.sourceId !== undefined || sourceOfCollection(state, id)) return `${name} is already connected to a source.`;
  return `${name} already has entries: a connection fills an empty collection.`;
}

/** The collections of records a spreadsheet or JSON file can be imported into now. */
function recordCollections(state: ProjectState): { id: string; name: string }[] {
  return Object.values(state.collections)
    .filter((c) => collectionKind(c.settings) === 'structured' && !importOffer(state, { collectionId: c.settings.id }).refused)
    .map((c) => ({ id: c.settings.id, name: c.settings.name }));
}

/** At most this many collections are offered as buttons; more, and Content is where one is chosen. */
const OFFERED = 3;

/** The narrower tools Import lists, each an action opened where it lives (#5458): `where`, the panel it opens in, or
 *  none for a dialog of its own (a Webflow section or HTML pasted, #6828). */
type Tool = ImportTool | 'webflow-paste' | 'html-paste';
const TOOLS: { tool: Tool; name: string; where?: string; icon: ReactNode }[] = [
  { tool: 'figma', name: 'Import a Figma frame', where: 'Insert', icon: <Frame aria-hidden="true" /> },
  { tool: 'webflow-paste', name: 'Paste a Webflow section', icon: <ClipboardPaste aria-hidden="true" /> },
  { tool: 'html-paste', name: 'Paste HTML', icon: <CodeXml aria-hidden="true" /> },
  { tool: 'tokens', name: 'Import design tokens', where: 'Site styles', icon: <Palette aria-hidden="true" /> },
  { tool: 'picture-url', name: 'Import pictures by address', where: 'Assets', icon: <ImageDown aria-hidden="true" /> }
];

/**
 * A web page's address as it is fetched (#5395): one written without its scheme (`example.com/about`) is given https://,
 * as a browser's address bar reads it. One with a scheme of its own is left for the main process to judge.
 */
export function pageAddress(typed: string): string {
  const t = typed.trim();
  // `example.com:8080/about` is a host and its port, not a scheme.
  if (!t || /^[a-z][a-z\d+.-]*:(?!\d)/i.test(t)) return t;
  return t.startsWith('//') ? `https:${t}` : `https://${t}`;
}

/** Whether a drag carries files from the desktop, rather than text or a link. */
const fileDrag = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function ImportDialog({
  id,
  opening,
  target,
  opener: asked,
  password: askedFirst,
  platform,
  way,
  first
}: {
  id: number;
  opening: string;
  target: ContentImportTarget;
  opener?: HTMLElement | null;
  password?: BackupPasswordAsk;
  platform?: ImportPlatformId;
  way?: RouteWay;
  first?: { path: string };
}) {
  const state = useStore((s) => (s.snapshot?.workspaceKey === opening ? s.snapshot.state : null));
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // What to do next, offered beside what the message says (#5458): import it somewhere else, or try another way here.
  // Set and cleared with the message, so a later try never shows an earlier one's.
  const [next, setNext] = useState<{ elsewhere?: ImportElsewhere; offers?: ImportOffer[] } | null>(null);
  const focusNext = useRef(false);
  const nextRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusNext.current || !next) return;
    focusNext.current = false;
    nextRow.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [next]);
  const say = (text: string | null, then?: { elsewhere?: ImportElsewhere; offers?: ImportOffer[] }) => {
    setMessage(text);
    setNext(text && then && (then.elsewhere || then.offers?.length) ? then : null);
  };
  const urlField = useRef<HTMLInputElement>(null);
  // A file or folder another Import read and found belongs here: read as this one opens.
  const readNow = useRef<((source: ContentImportSource) => void) | null>(null);
  useEffect(() => {
    if (first) readNow.current?.(first);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A backup asking for its password (#3709), and whether anything is typed in the field: never what.
  const [locked, setLocked] = useState<BackupPasswordAsk | null>(askedFirst ?? null);
  const [typed, setTyped] = useState(false);
  // Whether the password is shown as it is typed, to check a long one: never kept, and hidden again for the next ask.
  const [shown, setShown] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  // A published page's address (#5395), offered only for the site's pages: kept in the field after a try, to fix.
  const [address, setAddress] = useState('');
  const chooseFile = useRef<HTMLButtonElement>(null);
  /** Cancel was chosen: focus goes to Choose a file once the read it ended has settled. */
  const refocus = useRef(false);
  const formId = useId();
  // Its own, while it asks: let go of when the dialog goes, however it goes.
  const asking = useRef<string | null>(askedFirst?.id ?? null);
  asking.current = locked?.id ?? null;
  useEffect(() => () => void (asking.current && api.project.forgetBackupPassword(asking.current)), []);
  // The field has focus as it is asked, and again after each wrong try; Choose a file has it once Cancel leaves the prompt.
  useEffect(() => {
    if (locked && !reading) passwordField.current?.focus();
    else if (!locked && !reading && refocus.current) {
      refocus.current = false;
      chooseFile.current?.focus();
    }
  }, [locked, reading]);
  const [over, setOver] = useState(false);
  // The read under way, named for its progress and its Cancel (#3691), and how far it has got once it first reports.
  const request = useRef<string | null>(null);
  const progress = useStore((s) =>
    s.postRead && s.postRead.opening === opening && s.postRead.requestId === request.current ? s.postRead : null
  );
  // Entered and left once for each element a drag crosses inside the drop area: the area is left at zero.
  const depth = useRef(0);
  // One file or folder read at a time, claimed before the read is asked for.
  const busy = useRef(false);
  // What asked for Import, or what has focus as it opens: the review that takes its place gives focus back to it too.
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null && typeof document !== 'undefined') opener.current = asked ?? dialogOpener();
  /** Whether this dialog is still the one open, in the project it was opened in. */
  const mine = () => {
    const s = getState();
    return s.modal?.kind === 'import' && s.modal.id === id && s.snapshot?.workspaceKey === opening;
  };
  /** Whether it may go on: still open, and the project not being left (the author may yet choose to stay). */
  const still = () => mine() && !getState().leaving;
  const close = () => {
    if (!still()) return;
    // Its read goes with it, not only its review once read.
    if (request.current && getState().postRead?.requestId === request.current) cancelPostRead();
    setState({ modal: null });
  };
  if (!state) return null;
  const offer = importOffer(state, target);
  // A folder is chosen for Markdown posts or a website: a collection of records takes a file alone.
  const folders = offer.formats.includes('markdown') || offer.formats.includes('static-site');

  /** Read `source`, or with `unlock` the backup asking for its password with the one given (#3709). */
  const read = async (source: ContentImportSource | null, unlock?: { id: string; password: string }) => {
    if (busy.current || offer.refused || !still()) return;
    busy.current = true;
    setReading(true);
    // What the last try said stays until this one says otherwise: a chooser cancelled from its next steps leaves them.
    // The chooser asked with, which loses focus while it is disabled: it has it back once the read is done.
    const from =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.closest('.import-drop, .import-url, .import-route-acts, .import-dialog-recover')
        ? document.activeElement
        : null;
    let r: ContentImportResult;
    try {
      // How far a read of posts has got shows here and in the status bar, with a Cancel (#3691). Cancelled: nothing
      // more to say, and the dialog stays for another try.
      r = (await withPostRead(
        opening,
        source && 'url' in source ? 'web-page' : source && 'choose' in source && source.choose === 'folder' ? 'markdown' : 'wordpress',
        (requestId) => {
          request.current = requestId;
          return unlock
            ? api.project.unlockBackup(opening, unlock.id, unlock.password, requestId)
            : api.project.reviewContentImport(opening, target, source!, requestId);
        }
      )) ?? { ok: false };
    } catch (e) {
      r = { ok: false, message: `That could not be read: ${(e as Error).message}` };
    } finally {
      busy.current = false;
      request.current = null;
    }
    const letGo = () => r.ok && r.kind !== 'records' && void api.project.cancelPostImport(r.kind === 'posts' ? r.preview.id : r.choice.id);
    // Closed, or replaced, while it was read: its review is no one's (a newer one is never let go of by this).
    if (!mine()) return void letGo();
    setReading(false);
    // A backup the author stopped asking about (Choose another file) as it was unlocked: let go of, and not reviewed.
    if (unlock && asking.current !== unlock.id) return void letGo();
    requestAnimationFrame(() => {
      // Back to the chooser asked with; after a drop (no chooser), to Choose a file, rather than to nothing.
      const to = from?.isConnected ? from : chooseFile.current;
      if (to && !(to as HTMLButtonElement).disabled && (document.activeElement === document.body || !document.activeElement)) to.focus();
    });
    // Read while the project was being left: nothing goes on from it, though the author may stay, and try again.
    if (getState().leaving) {
      // A backup unlocked meanwhile has used up its ask: it is let go of with what it read, and asks no more.
      if (unlock && r.ok) {
        refocus.current = true;
        setLocked(null);
      }
      return void letGo();
    }
    // A backup with a password asks for it (again, when the last was wrong); cancelled, it still asks.
    if (!r.ok && r.password) {
      say(null);
      return void setLocked(r.password);
    }
    if (!r.ok && !r.message && unlock) return;
    // Anything else ends the asking: what it says is about the backup, which is let go of there. Focus goes to choosing
    // a file, where the field was.
    if (unlock) {
      refocus.current = true;
      setLocked(null);
    }
    if (!r.ok) {
      if (!r.message) return;
      // Read with no chooser (a drop, or what another Import handed over): its next steps take focus once shown.
      focusNext.current = !from && !!(r.elsewhere || r.offers?.length);
      say(r.message, { elsewhere: r.elsewhere, offers: r.offers });
      return;
    }
    // The review takes the dialog's place in one change, and gives focus back to what opened Import when it closes.
    if (r.kind === 'posts') setState({ modal: { kind: 'post-import', opening, preview: r.preview, target, opener: opener.current } });
    // A backup of a WordPress network (#3710): its site is chosen first.
    else if (r.kind === 'sites') openSiteChoice(opening, r.choice, target, opener.current);
    else setState({ modal: { kind: 'record-import', id, opening, collectionId: r.collectionId, table: r.table, opener: opener.current } });
  };

  readNow.current = (source) => void read(source);

  /**
   * Import somewhere else instead (#5458): this dialog gives way to one for `to`, which reads `path` first if given, or
   * opens at `platform`, its row open and focused, so the author lands where they were going.
   */
  const moveTo = (to: ContentImportTarget, then: { path?: string; platform?: ImportPlatformId; way?: RouteWay } = {}) => {
    if (busy.current || !still()) return;
    setState({
      modal: {
        kind: 'import',
        id: ++dialogs,
        opening,
        target: to,
        opener: opener.current,
        ...(then.path ? { first: { path: then.path } } : {}),
        ...(then.platform && !then.path ? { platform: then.platform, ...(then.way ? { way: then.way } : {}) } : {})
      }
    });
  };
  /** Content, where collections are made and connected: Import gives way to it. */
  const openContent = (): boolean => {
    if (!still()) return false;
    // Any service a connection was waiting for is let go of: only the route that names one (contentFor) keeps it.
    setState({ modal: null, pendingConnect: null, ...viewChoice(getState(), 'posts') });
    return true;
  };
  /** A collection's Source settings, for `platform`'s kind of source when it has one: Import gives way to them. */
  const connect = (collectionId: string, p: ImportPlatform, adapter: string | undefined) => {
    if (busy.current || !still()) return;
    const draft = adapter ? connectDraft(state, collectionId, p.name, adapter) : undefined;
    setState({ modal: { kind: 'source-settings', collectionId, opening, ...(draft ? { draft } : {}) }, pendingConnect: null });
  };
  /** One of the narrower tools, where it lives: Import gives way to it. */
  const openTool = (tool: Tool) => {
    if (busy.current || !still()) return;
    if (tool === 'webflow-paste') setState({ modal: { kind: 'webflow-paste', opener: opener.current } });
    else if (tool === 'html-paste') setState({ modal: { kind: 'webflow-paste', source: 'html', opener: opener.current } });
    else openImportTool(tool);
  };

  const blog = importBlogName(state);
  const can = (f: ImportFormat) => offer.formats.includes(f);
  const choose = (what: 'file' | 'folder', label?: string): RouteAction[] => [
    {
      label: label ?? (what === 'folder' ? 'Choose the folder…' : 'Choose the file…'),
      icon: what === 'folder' ? <FolderOpen aria-hidden="true" /> : <FileText aria-hidden="true" />,
      disabled: reading,
      run: () => void read({ choose: what })
    }
  ];
  const contentLink = { label: 'Open Content', icon: <LayoutList aria-hidden="true" />, run: openContent };
  /**
   * Content, for a connection to `p` that a collection made or chosen there takes (#6235): the service is remembered, so
   * that collection's Connect external source… opens at it.
   */
  const contentFor = (p: ImportPlatform, adapter: string | undefined, articles: boolean) =>
    adapter
      ? {
          ...contentLink,
          run: () => {
            if (!openContent()) return;
            rememberConnect({ opening, name: p.name, adapter, articles });
          }
        }
      : contentLink;
  /**
   * A route this Import can't take, said with where it goes: from a collection, Import for the whole site, open at the
   * platform; for the whole site already, what holds it back, and Content, where that is settled.
   */
  const instead = (note: string, p: ImportPlatform, r: ImportRoute): RouteHere =>
    target.pages
      ? { note: offer.note ?? `${note} The site can’t take it now.`, actions: [contentLink] }
      : {
          note,
          actions: [
            {
              label: 'Import into the site instead',
              icon: <FileDown aria-hidden="true" />,
              disabled: reading,
              run: () => moveTo(SITE, { platform: p.id, way: r.way })
            }
          ]
        };
  // The collection Import was opened for, when it is one.
  const own = target.pages ? null : (target.collectionId ?? POSTS_COLLECTION_ID);
  const ownName = own && Object.hasOwn(state.collections, own) ? state.collections[own].settings.name : null;
  /** What each platform's way in offers here: the thing to do, or where it is done instead and the way there. */
  const here = (r: ImportRoute, p: ImportPlatform): RouteHere => {
    if (offer.refused) return {};
    switch (r.way) {
      case 'wordpress-file':
        return can('wordpress')
          ? { actions: choose('file') }
          : instead(`It is imported into the site: its pages as the site’s pages, and its posts into ${blog}.`, p, r);
      case 'markdown-folder':
        return can('markdown') ? { actions: choose('folder') } : instead(`Its posts are imported into ${blog}.`, p, r);
      case 'site-folder':
        if (!can('static-site')) return instead('Its pages are imported as pages of the site.', p, r);
        // Its folder or its ZIP file, as the route says it comes.
        return {
          actions: [
            ...(r.chooses !== 'file' ? choose('folder') : []),
            ...(r.chooses !== 'folder' ? choose('file', 'Choose the ZIP file…') : [])
          ]
        };
      case 'page-address':
        return target.pages
          ? { actions: [{ label: 'Enter its address', icon: <Globe aria-hidden="true" />, run: () => urlField.current?.focus() }] }
          : instead('It comes in as a new draft page of the site.', p, r);
      case 'records-file': {
        if (can('records')) return { actions: choose('file') };
        const into = recordCollections(state);
        if (!into.length) return { note: 'Make a collection of records for it in Content first.', actions: [contentLink] };
        return {
          actions: [
            ...into.slice(0, OFFERED).map((c) => ({
              label: `Import into ${c.name}…`,
              icon: <FileDown aria-hidden="true" />,
              disabled: reading,
              run: () => moveTo({ collectionId: c.id }, { platform: p.id, way: r.way })
            })),
            ...(into.length > OFFERED ? [contentLink] : [])
          ]
        };
      }
      case 'connect': {
        const adapter = r.adapter && Object.hasOwn(SOURCE_ADAPTERS, r.adapter) ? r.adapter : undefined;
        const free = connectable(state, !!r.articles);
        // The collection Import was opened for, when it can take the connection; else every one that can.
        const mine = own ? free.find((c) => c.id === own) : undefined;
        const to = mine ? [mine] : free;
        const label = (name: string) => (adapter ? `Connect ${name} to ${p.name}…` : `Connect ${name}…`);
        // Why the collection Import was opened for can't take it, when it can't: first, what it is the wrong kind for.
        const why = ownName && !mine ? connectBlocked(state, own!, ownName, p, !!r.articles) : undefined;
        if (!to.length)
          return {
            note: `${why ?? 'A connection fills an empty collection.'} Make ${r.articles ? 'a collection of articles' : 'one'} in Content, then choose ${adapter ? `Connect to ${p.name}…` : 'Connect external source…'} there.`,
            actions: [contentFor(p, adapter, !!r.articles)]
          };
        return {
          ...(why ? { note: why } : {}),
          actions: [
            ...to.slice(0, OFFERED).map((c) => ({
              label: label(c.name),
              icon: <Plug aria-hidden="true" />,
              disabled: reading,
              run: () => connect(c.id, p, adapter)
            })),
            ...(to.length > OFFERED ? [contentFor(p, adapter, !!r.articles)] : [])
          ]
        };
      }
      case 'webflow-paste':
        return {
          actions: [
            {
              label: 'Paste a Webflow section…',
              icon: <ClipboardPaste aria-hidden="true" />,
              disabled: reading,
              run: () => openTool('webflow-paste')
            }
          ]
        };
    }
  };

  /** Try the password typed: taken out of the field as it is sent, so it is never in the dialog after. */
  const tryPassword = (e: FormEvent) => {
    e.preventDefault();
    const field = passwordField.current;
    if (!locked || !field || busy.current) return;
    const password = field.value;
    field.value = '';
    setTyped(false);
    setShown(false);
    if (!password) return void field.focus();
    // The last try's "wrong" belongs to that try: a cancelled one says nothing about this password.
    if (locked.wrong) setLocked({ ...locked, wrong: false });
    void read(null, { id: locked.id, password });
  };
  /** Ask no more: the backup is let go of, and the dialog is back to choosing a file. */
  const stopAsking = () => {
    if (!locked) return;
    if (request.current && getState().postRead?.requestId === request.current) cancelPostRead();
    void api.project.forgetBackupPassword(locked.id);
    setLocked(null);
    setTyped(false);
    setShown(false);
    // Focus goes to choosing a file, where the prompt was, rather than to nothing: once it can be chosen again.
    refocus.current = true;
  };

  const onDragEnter = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    depth.current++;
    // Lit only where a drop would be read.
    if (!reading && !offer.refused) setOver(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = reading || offer.refused ? 'none' : 'copy';
  };
  const onDragLeave = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setOver(false);
  };
  const onDrop = (e: DragEvent) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    if (busy.current || offer.refused) return;
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (files.length > 1) return say(folders ? 'Drop one file or folder at a time.' : 'Drop one file at a time.');
    const path = api.pathForFile(files[0]);
    if (!path)
      return say(`That can’t be imported from here. Drop a ${folders ? 'file or folder' : 'file'} from this computer, or choose one.`);
    void read({ path });
  };

  /** Fetch and read the published page whose address is typed (#5395), the field showing it as it is fetched. */
  const readPage = (e: FormEvent) => {
    e.preventDefault();
    const url = pageAddress(address);
    if (!url || busy.current) return;
    if (url !== address) setAddress(url);
    void read({ url });
  };

  const noteId = `import-dialog-note-${id}`;
  const pageField = target.pages && !offer.refused && !locked;
  const caption = offer.refused ? '' : takes(offer.formats, target, state);
  // The collections of records a file read here can go into instead, when that is what it was.
  const recordInto = next?.elsewhere?.to === 'records' ? recordCollections(state) : [];
  const where = (
    // Where it goes, read first: the dialog opens here, not on a chooser a stray Enter would open.
    // A platform asked for by name takes the first focus instead (ImportRoutes).
    <p className="import-dialog-where" id={noteId} {...(locked ? {} : { tabIndex: -1, ...(platform ? {} : { 'data-autofocus': true }) })}>
      {destination(state, target, offer.formats)}
      {!locked && !offer.refused && ' You see what it holds before anything is imported.'}
    </p>
  );
  return (
    <Modal
      title="Import"
      icon={<FileDown aria-hidden="true" />}
      onClose={close}
      describedBy={noteId}
      opener={opener.current}
      wide={!locked}
      footer={
        locked ? (
          <>
            {/* Back to choosing a file: the backup is let go of. Cancel closes Import, as everywhere. */}
            <button type="button" className="btn" data-testid="import-password-back" onClick={stopAsking}>
              Choose another file
            </button>
            <span className="spacer" />
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" form={`${formId}-form`} className="btn btn-primary" disabled={reading || !typed}>
              {reading ? 'Reading…' : 'Read backup'}
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
        )
      }
    >
      {/* A read starting, said once in a region that is there before it starts (WCAG 4.1.3). */}
      <span className="sr-only" role="status" aria-live="polite">
        {reading ? (locked ? 'Checking the password…' : 'Reading…') : ''}
      </span>
      {locked ? (
        <>
          {where}
          <form
            id={`${formId}-form`}
            className="import-password"
            data-testid="import-password"
            onSubmit={tryPassword}
            aria-labelledby={`${formId}-lead`}
          >
            <p className="import-password-lead" id={`${formId}-lead`}>
              <LockKeyhole aria-hidden="true" />
              <span>
                <b>“{locked.name}” is protected by a password.</b> Enter it to read the backup: you see what it holds before anything is
                imported.
              </span>
            </p>
            <div className="field">
              <label className="field-label" htmlFor={`${formId}-password`}>
                Backup password
              </label>
              <div className="row">
                <input
                  ref={passwordField}
                  id={`${formId}-password`}
                  className="input grow"
                  type={shown ? 'text' : 'password'}
                  autoComplete="off"
                  maxLength={4096}
                  spellCheck={false}
                  readOnly={reading}
                  // Wrong until the next try is read: the edge and its error line go together.
                  aria-invalid={(locked.wrong && !reading) || undefined}
                  aria-describedby={locked.wrong && !reading ? `${formId}-wrong` : undefined}
                  onInput={(e) => setTyped(!!e.currentTarget.value)}
                />
                <Tooltip label={shown ? 'Hide password' : 'Show password'}>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-pressed={shown}
                    aria-label="Show password"
                    disabled={reading}
                    onClick={() => setShown((v) => !v)}
                  >
                    <Eye aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
              {locked.wrong && !reading && (
                <div className="field-error" id={`${formId}-wrong`} role="alert" data-testid="import-password-wrong">
                  That isn’t the backup’s password. Check it, then try again.
                </div>
              )}
            </div>
            {reading && (
              <div className="import-password-reading">
                <p className="import-drop-lead">
                  <Spinner decorative /> {progress ? 'Reading the backup…' : 'Checking the password…'}
                </p>
                {/* How far it has got, read with the dialog rather than announced at every step (WCAG 4.1.3). */}
                {progress && (
                  <>
                    <p className="import-drop-progress">{postReadProgressText(progress.progress, progress.kind)}…</p>
                    <button type="button" className="btn btn-sm" onClick={cancelPostRead} aria-label={`Cancel reading ${progress.name}`}>
                      Cancel reading
                    </button>
                  </>
                )}
              </div>
            )}
          </form>
        </>
      ) : (
        <div className="import-dialog-grid">
          <div className="import-dialog-main">
            {where}
            <div
              className={`import-drop${over && !reading && !offer.refused ? ' over' : ''}${reading ? ' reading' : ''}`}
              data-testid="import-drop"
              onDragEnter={onDragEnter}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              {reading ? (
                <>
                  <p className="import-drop-lead">
                    <Spinner decorative /> Reading…
                  </p>
                  {/* How far it has got, read with the dialog rather than announced at every step (WCAG 4.1.3). */}
                  {progress && (
                    <p className="import-drop-progress" data-testid="import-read-progress">
                      {postReadProgressText(progress.progress, progress.kind)}…
                    </p>
                  )}
                </>
              ) : (
                <div className="import-drop-text">
                  <p className="import-drop-lead">
                    {offer.refused
                      ? 'Nothing can be imported here now.'
                      : folders
                        ? 'Drop a file or folder here, or choose one.'
                        : 'Drop a file here, or choose one.'}
                  </p>
                  {/* What it reads, told apart by what it holds: where to get each is under its platform. */}
                  {caption && (
                    <p className="import-drop-takes" data-testid="import-takes">
                      {caption}
                    </p>
                  )}
                </div>
              )}
              <div className="import-drop-actions">
                {progress && (
                  <button
                    className="btn btn-sm"
                    data-testid="import-cancel-read"
                    onClick={cancelPostRead}
                    aria-label={`Cancel reading ${progress.name}`}
                  >
                    Cancel reading
                  </button>
                )}
                <button
                  ref={chooseFile}
                  className="btn btn-sm"
                  disabled={reading || offer.refused}
                  onClick={() => void read({ choose: 'file' })}
                >
                  <FileText aria-hidden="true" /> Choose a file…
                </button>
                {folders && (
                  <button className="btn btn-sm" disabled={reading || offer.refused} onClick={() => void read({ choose: 'folder' })}>
                    <FolderOpen aria-hidden="true" /> Choose a folder…
                  </button>
                )}
              </div>
            </div>
            {message && (
              <div className="field-error import-dialog-message" role="alert" data-testid="import-message">
                {message}
              </div>
            )}
            {/* What to do next, one step away: another way to read it here (the page's address is the field below), or
                Import where it goes, which reads what was chosen again when it can be read there. Kept while a chooser is
                open from it, so one cancelled leaves them, with focus back on the one used. */}
            {message && next && (
              <div className="import-dialog-recover" data-testid="import-next" ref={nextRow}>
                {next.offers?.map((o) => (
                  <button
                    key={o}
                    type="button"
                    className="btn btn-sm"
                    disabled={reading}
                    onClick={() => void read({ choose: o === 'folder' ? 'folder' : 'file' })}
                  >
                    {o === 'folder' ? <FolderOpen aria-hidden="true" /> : <FileText aria-hidden="true" />}
                    {o === 'folder' ? 'Choose the website’s folder…' : 'Choose its ZIP file…'}
                  </button>
                ))}
                {next.elsewhere?.to === 'site' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={reading}
                    onClick={() => moveTo(SITE, next.elsewhere?.path ? { path: next.elsewhere.path } : { platform: 'website' })}
                  >
                    <FileDown aria-hidden="true" /> {next.elsewhere.path ? 'Open it in the site’s Import' : 'Import into the site instead'}
                  </button>
                )}
                {next.elsewhere?.to === 'records' &&
                  recordInto.slice(0, OFFERED).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="btn btn-sm"
                      disabled={reading}
                      onClick={() => moveTo({ collectionId: c.id }, { path: next.elsewhere?.path })}
                    >
                      <FileDown aria-hidden="true" /> Import it into {c.name}
                    </button>
                  ))}
                {/* None that can take it now (each refused), or more than are offered: Content, where one is chosen or made. */}
                {next.elsewhere?.to === 'records' && (!recordInto.length || recordInto.length > OFFERED) && (
                  <button type="button" className="btn btn-sm" disabled={reading} onClick={() => openContent()}>
                    <LayoutList aria-hidden="true" /> Open Content
                  </button>
                )}
              </div>
            )}
            {pageField && (
              <form className="import-url" data-testid="import-url" onSubmit={readPage}>
                <label className="field-label" htmlFor={`${formId}-url`}>
                  Or a published page’s address
                </label>
                <div className="row">
                  <input
                    ref={urlField}
                    id={`${formId}-url`}
                    className="input grow"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={MAX_IMPORT_URL}
                    placeholder="https://example.com/about"
                    aria-describedby={`${formId}-url-hint`}
                    value={address}
                    readOnly={reading}
                    onChange={(e) => setAddress(e.target.value)}
                  />
                  <button type="submit" className="btn" disabled={reading || !address.trim()}>
                    <Globe aria-hidden="true" /> Read page
                  </button>
                </div>
                <p className="field-hint" id={`${formId}-url-hint`}>
                  Its text, links and pictures come in as a new draft page.
                </p>
              </form>
            )}
            {offer.note && <p className="import-dialog-note">{offer.note}</p>}
          </div>
          <ImportRoutes className="import-dialog-routes" here={here} open={platform ?? null} focus={!!platform} way={way} />
          {/* The narrower ways in (#5458), each a tool of its own where what it brings is used: found here, opened there,
              in the Import for the whole site (a collection's takes only its entries). After the platforms in reading
              order; under the drop area while there are two columns. */}
          {target.pages && (
            <section className="import-tools" aria-labelledby={`${formId}-tools`}>
              <h3 className="import-section-title" id={`${formId}-tools`}>
                Design and pictures
              </h3>
              <ul className="import-tools-list">
                {TOOLS.map((t) => (
                  <li key={t.tool}>
                    <button
                      type="button"
                      className="import-tool"
                      data-tool={t.tool}
                      aria-haspopup="dialog"
                      disabled={reading}
                      onClick={() => openTool(t.tool)}
                    >
                      {t.icon}
                      <span className="import-tool-name">{t.name}…</span>
                      {t.where && <span className="import-tool-where">in {t.where}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}
